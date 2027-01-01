import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { controlesPoses, lancerClaude, lancerPar, optionDe } from './claude-lance.test-helpers'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

/** Le fichier de réglages dont l'écriture échoue, comme sur un disque plein. */
const disque = vi.hoisted(() => ({ refuse: undefined as string | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const reel = await original<typeof import('node:fs/promises')>()
  return {
    ...reel,
    writeFile: async (...args: Parameters<typeof reel.writeFile>) => {
      if (disque.refuse && String(args[0]).endsWith(disque.refuse)) throw new Error('disque plein')
      return reel.writeFile(...args)
    }
  }
})

/**
 * LES CONTRÔLES QU'UN APPEL CLAUDE EMPORTE VRAIMENT : le vrai `send` écrit ses réglages, on les lit à
 * l'instant du lancement. Chaque contrôle a son propre test ; ici, on vérifie qu'il est BRANCHÉ.
 */
const TESTS_NON_COMPTES = 'tests-non-comptes.mjs'
const GARDES = [
  'garde-git-destructeur.mjs',
  'garde-npm-modules.mjs',
  'garde-ecriture-hors-copie.mjs'
]
const nomme = (commandes: string[], script: string): boolean =>
  commandes.some((commande) => commande.includes(script))

const dossiers: string[] = []
afterEach(async () => {
  disque.refuse = undefined
  for (const dossier of dossiers.splice(0)) await supprimerArbre(dossier)
})
function lancerDansUnDossier(conversationId?: string): ReturnType<typeof lancerClaude> {
  const dossier = mkdtempSync(join(tmpdir(), 'claude-controles-'))
  dossiers.push(dossier)
  return lancerClaude({ workspaceCwd: dossier, ...(conversationId ? { conversationId } : {}) })
}

describe('claude — les contrôles posés au lancement', () => {
  it.each(Object.entries(lancerPar))(
    '%s : les trois gardes sont posées, dans l’ordre',
    async (_nom, lancer) => {
      const lancement = await lancer()
      const commandes = controlesPoses(lancement, 'PreToolUse', 'Bash')
      const rangs = GARDES.map((garde) => commandes.findIndex((c) => c.includes(garde)))
      expect(rangs).not.toContain(-1)
      expect([...rangs].sort((a, b) => a - b)).toEqual(rangs)
      // Un réglage qui nomme un script absent ne garde rien.
      expect(Object.keys(lancement.fichiers)).toEqual(expect.arrayContaining(GARDES))
    }
  )

  it('le script de garde écrit est celui que le démarrage redonne aux agents encore vivants', async () => {
    const { scriptDesGardesCourant } = await import('./claude')
    const { fichiers } = await lancerDansUnDossier()
    expect(fichiers['garde-git-destructeur.mjs']).toBe(scriptDesGardesCourant())
  })

  it('un tour de chat est prévenu d’un test non compté, réussi ou échoué ; sans fil, jamais', async () => {
    const chat = await lancerDansUnDossier('conv-7')
    const sansFil = await lancerDansUnDossier()
    for (const evenement of ['PostToolUse', 'PostToolUseFailure']) {
      expect(nomme(controlesPoses(chat, evenement, 'Bash'), TESTS_NON_COMPTES)).toBe(true)
      expect(nomme(controlesPoses(sansFil, evenement, 'Bash'), TESTS_NON_COMPTES)).toBe(false)
    }
    expect(chat.fichiers).toHaveProperty([TESTS_NON_COMPTES])
    expect(sansFil.fichiers).not.toHaveProperty([TESTS_NON_COMPTES])
  })

  it('la réservation du fil est écrite à côté du script de garde ; sans fil, aucune', async () => {
    const chat = await lancerDansUnDossier('conv-7')
    expect(JSON.parse(chat.fichiers['reservation.json']!)).toMatchObject({ fil: 'conv-7' })
    expect((await lancerDansUnDossier()).fichiers).not.toHaveProperty(['reservation.json'])
  })

  it('une réservation impossible à écrire ne retire pas les autres gardes', async () => {
    disque.refuse = 'reservation.json'
    const lancement = await lancerDansUnDossier('conv-7')
    expect(lancement.fichiers).not.toHaveProperty(['reservation.json'])
    expect(optionDe(lancement.args, '--settings')).toBeDefined()
    const commandes = controlesPoses(lancement, 'PreToolUse', 'Bash')
    for (const garde of GARDES) expect(nomme(commandes, garde)).toBe(true)
  })
})
