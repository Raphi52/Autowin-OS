/**
 * Vécu le 31/12/2026 (conv-603) : des tests rouges pendant qu'une réparation tournait déjà. Le fil a reçu « relance
 * /git » pour un travail que le tour en cours allait renvoyer de lui-même. Git est simulé : ici, seule compte l'issue
 * rendue au fil.
 */
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { dossierDeCopieDeTache, racineDesCopiesDeTaches } from '../copies/chemins-de-copies'
import type { entrerLeTravailDeLaCopie } from '../copies/copie-de-tache'
import { publierTourDeChat } from './chat-turn-publication'

type Entree = Parameters<typeof entrerLeTravailDeLaCopie>[0]

vi.mock('../copies/copie-de-tache', async (original) => ({
  ...(await original<object>()),
  entrerLeTravailDeLaCopie: async ({ controler }: Entree) => ({
    ok: false,
    motif: 'controle-refuse',
    raison: await controler!('arbre', ['facture.txt'], 'contenu', false)
  })
}))
vi.mock('../git/copie-du-fil-a-jour', async (original) => ({
  ...(await original<object>()),
  recalerLaBaseSurLaCopie: async () => ({ fait: 'inchangee' })
}))
vi.mock('../git/photo-du-code', async (original) => ({
  ...(await original<object>()),
  lireLaBaseDuFil: async () => 'base'
}))
vi.mock('../orchestration/garder-un-essai', async (original) => ({
  ...(await original<object>()),
  arbreDeLaCopie: async () => 'arbre'
}))

const depot = resolve('depot-simule')
const dossierDeDonnees = resolve('donnees-simulees')
const copie = dossierDeCopieDeTache(racineDesCopiesDeTaches(dossierDeDonnees), 'conv-A')!

async function envoiAuxTestsRouges(tourPlusRecent?: () => boolean) {
  const issue = await publierTourDeChat({
    conversationId: 'conv-A',
    turnId: 'tour-A',
    request: 'Corrige la facture.',
    debut: { startedAt: 0, repo: copie, dirty: [] },
    traces: [],
    porte: { depot, dossierDeDonnees, publication: {} as never },
    runGit: async (args, cwd) => {
      if (args[0] === 'diff') return 'facture.txt\0'
      if (args[0] !== 'rev-parse') return ''
      const commun = join(depot, '.git')
      return cwd === copie ? [join(commun, 'worktrees', 'a'), commun, 'HEAD'].join('\n') : commun
    },
    ouvrirCopie: async () => ({ chemin: copie, fermer: async () => undefined }),
    typerAvantPublication: async () => ({ statut: 'sans-objet' }),
    verifierAvantPublication: async () => ({
      statut: 'echec',
      commande: 'npm test',
      detail: 'code de sortie 1',
      testsEnEchec: ['facture.test.ts']
    }),
    tourPlusRecent
  })
  return issue?.project
}

describe('des tests rouges à l’envoi d’un tour', () => {
  it('un tour plus récent travaille : l’envoi lui est laissé, sans refus à lire', async () => {
    expect(await envoiAuxTestsRouges(() => true)).toMatchObject({
      status: 'skipped',
      reason: 'tour-plus-recent'
    })
  })

  it.each([
    ['ce tour est le dernier', () => false],
    ['personne ne sait s’il y en a un', undefined]
  ])('%s : le refus est dit, avec le test rouge', async (_, tourPlusRecent) => {
    expect(await envoiAuxTestsRouges(tourPlusRecent)).toMatchObject({
      status: 'skipped',
      reason: 'tests-rouges',
      obstacles: { testsEnEchec: ['facture.test.ts'] }
    })
  })
})
