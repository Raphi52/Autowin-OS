import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { ClaudeCliAdapter } from './claude'
import { lancements, lancerClaude } from './claude-lance.test-helpers'
import { CodexAdapter } from './codex'
import { compteCodexDeTest } from './fixtures/compte-codex'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

let journaux = ''
beforeEach(() => {
  journaux = mkdtempSync(join(tmpdir(), 'fournisseurs-journaux-'))
  lancements.length = 0
})
afterEach(() => {
  vi.unstubAllEnvs()
  supprimerArbre(journaux)
})

/** Note, à l'annonce du journal, combien de processus étaient déjà partis. */
function guetterLeJournal() {
  const annonces: { jeton: string; chemin: string; dejaPartis: number }[] = []
  const onJournal = (jeton: string, chemin: string): void =>
    void annonces.push({ jeton, chemin, dejaPartis: lancements.length })
  return { annonces, onJournal }
}

describe('fournisseurs CLI — consoles Windows non interactives', () => {
  it('masque les contrôles et exécutions Claude', async () => {
    await new ClaudeCliAdapter({ bin: 'claude-test' }).auth()
    await lancerClaude()
    expect(lancements).toHaveLength(2)
    for (const { options } of lancements) expect(options.windowsHide).toBe(true)
  })
})

/*
 * L'app retrouve un agent survivant par son journal : annoncé après le départ du processus, une
 * coupure entre les deux perdrait l'agent.
 */
describe('le journal d’un appel est annoncé AVANT que son processus parte', () => {
  it('claude', async () => {
    const { annonces, onJournal } = guetterLeJournal()
    await lancerClaude({ onJournal }, { journaux })
    expect(annonces).toHaveLength(1)
    expect(annonces[0]).toMatchObject({ dejaPartis: 0, jeton: expect.stringMatching(/.+/) })
    expect(annonces[0]!.chemin.startsWith(journaux)).toBe(true)
    expect(lancements).toHaveLength(1)
  })

  it('codex', async () => {
    vi.stubEnv('CODEX_BIN', 'codex-fixture')
    vi.stubEnv('AUTOWIN_RUN_JOURNAL_ROOT', journaux)
    vi.stubEnv('AUTOWIN_DETACHED_RUNS', undefined)
    const { annonces, onJournal } = guetterLeJournal()
    const flux = new CodexAdapter().send([{ role: 'user', content: 'bonjour' }], {
      onJournal,
      execution: {
        cwd: process.cwd(),
        sandbox: 'read-only',
        agentEnv: { CODEX_HOME: compteCodexDeTest() }
      }
    })
    const lire = async (): Promise<void> => {
      while (!(await flux.next()).done);
    }
    // Le faux processus répond dans le format de Claude : l'appel échoue, une fois parti.
    await expect(lire()).rejects.toThrow()
    expect(annonces).toHaveLength(1)
    expect(annonces[0]).toMatchObject({ dejaPartis: 0, jeton: expect.stringMatching(/.+/) })
    expect(annonces[0]!.chemin.startsWith(journaux)).toBe(true)
    expect(lancements).toHaveLength(1)
  })
})
