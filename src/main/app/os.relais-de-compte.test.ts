import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureClaudeActiveAccountId,
  configureClaudeCompteDuFil,
  configureClaudeComptes,
  configureClaudeNomDuCompte
} from '../providers/claude-accounts'
import { compte, refusClaude, UN_TOUR } from '../providers/fixtures/banc-de-relais'
import { encoderCheminCli } from '../store/historique-cli-copie'
import { configureAutowinAppDataBase } from './app-data'

const releve = vi.hoisted(() => vi.fn())
vi.mock('../modeles/quota-des-comptes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modeles/quota-des-comptes')>()),
  releverLesComptes: releve
}))

/**
 * LE NOYAU DONNE VRAIMENT SES COMPTES AU REGISTRE. Les tests du registre montent leurs propres relais :
 * un branchement oublié dans `os.ts` les laisserait verts, et l'application s'arrêterait comme avant.
 */
describe('noyau — un compte vide est relayé', () => {
  let racine: string

  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'aos-relais-'))
    configureAutowinAppDataBase(racine)
    configureClaudeActiveAccountId(() => 'perso')
    configureClaudeCompteDuFil(() => undefined)
    configureClaudeNomDuCompte((id) => `${id}@exemple.fr`)
    configureClaudeComptes(() =>
      ['perso', 'pro'].map((id) => ({
        id,
        nom: id,
        env: { CLAUDE_CONFIG_DIR: join(racine, id) }
      }))
    )
    releve.mockResolvedValue([compte('claude', 'perso', 10), compte('claude', 'pro', 20)])
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })
  afterEach(() => {
    configureClaudeActiveAccountId(() => undefined)
    configureClaudeNomDuCompte(() => undefined)
    configureClaudeComptes(() => [])
    configureAutowinAppDataBase(undefined)
    vi.restoreAllMocks()
  })

  it('le 2e compte relevé reçoit l’appel, avec sa session posée chez lui', async () => {
    const { AutowinOS } = await import('./os')
    const os = new AutowinOS()
    const comptes: (string | undefined)[] = []
    os.registry.register({
      id: 'claude',
      supportsExecution: true,
      auth: async () => true,
      // eslint-disable-next-line require-yield
      async *send(_messages, options = {}) {
        comptes.push(options.compteImpose)
        if (!options.compteImpose) throw refusClaude("You've hit your weekly limit")
        return { text: 'ok', provider: 'claude', systemInjected: false }
      }
    })
    const projet = encoderCheminCli(racine)
    mkdirSync(join(racine, 'perso', 'projects', projet), { recursive: true })
    writeFileSync(join(racine, 'perso', 'projects', projet, 's-1.jsonl'), 'tour 1')

    await expect(
      os.registry.send('claude', UN_TOUR, { workspaceCwd: racine, resumeSessionId: 's-1' })
    ).resolves.toMatchObject({ text: 'ok' })
    expect(comptes).toEqual([undefined, 'pro'])
    expect(existsSync(join(racine, 'pro', 'projects', projet, 's-1.jsonl'))).toBe(true)
  })
})
