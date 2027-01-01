import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutowinOS } from '../app/os'
import { noyauReel } from '../app/os-reel.test-helpers'
import {
  MARQUEUR_DEPOT_JETABLE,
  PREFIXE_FIXTURE_ORCHESTRATION
} from '../orchestration/fixture-orchestration'
import { Orchestrator, type WorkflowRunOverride } from '../orchestration/orchestrator'

/**
 * Le workflow d'un tour ne doit appartenir QU'À CE TOUR.
 *
 * Défaut visé : un champ partagé de l'instance portait le workflow, posé autour d'un run puis retiré
 * dans un `finally`. Deux conversations en même temps se l'écrasaient, et la fin de l'une effaçait
 * celui de l'autre. Ici deux demandes s'entrelacent vraiment dans le même noyau.
 */
afterEach(() => vi.restoreAllMocks())

const nomme = (name: string): WorkflowRunOverride => ({
  identity: { name, source: 'manuel' },
  instructionFor: () => undefined
})

/** Le noyau réel ; seul le travail de l'orchestrateur est remplacé, et retenu jusqu'à `finir`. */
function noyauRetenu(): {
  os: AutowinOS
  vus: () => Array<string | undefined>
  finir: (rang: number) => void
  partis: (combien: number) => Promise<void>
} {
  const { os } = noyauReel()
  const lances: Array<{ orchestrateur: Orchestrator; finir: () => void }> = []
  let annoncer = (): void => {}
  vi.spyOn(Orchestrator.prototype, 'run').mockImplementation(function (this: Orchestrator) {
    return new Promise((rendre) => {
      lances.push({ orchestrateur: this, finir: () => rendre({ result: '' } as never) })
      annoncer()
    })
  })
  return {
    os,
    vus: () => lances.map((l) => l.orchestrateur.deps.currentWorkflow?.()?.identity?.name),
    finir: (rang) => lances[rang]!.finir(),
    partis: async (combien) => {
      while (lances.length < combien) await new Promise<void>((suite) => (annoncer = suite))
    }
  }
}

const lancer = (
  os: AutowinOS,
  tache: string,
  fil: string,
  options: Parameters<AutowinOS['runTask']>[17] = {}
): Promise<unknown> =>
  os.runTask(
    tache,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fil,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [],
    undefined,
    options
  )

describe('isolation du workflow entre conversations', () => {
  it('deux demandes entrelacées gardent chacune leur workflow, même quand l’autre finit', async () => {
    const { os, vus, finir, partis } = noyauRetenu()
    // Le choix fait pour le fil : le modèle qui choisit est remplacé, sa pose reste la vraie.
    vi.spyOn(os as never, 'poseWorkflowDynamique').mockImplementation((async (
      _tache: string,
      fil: string
    ) => nomme(`choix de ${fil}`)) as never)
    const premiere = lancer(os, 'bonjour', 'conv-A')
    await partis(1)
    const seconde = lancer(os, 'bonsoir', 'conv-B')
    await partis(2)
    expect(vus()).toEqual(['choix de conv-A', 'choix de conv-B'])

    finir(0)
    await premiere
    expect(vus()).toEqual(['choix de conv-A', 'choix de conv-B'])
    finir(1)
    await seconde
  })

  it('un workflow imposé à une demande ne déborde pas sur la suivante', async () => {
    const { os, vus, finir, partis } = noyauRetenu()
    vi.spyOn(os as never, 'poseWorkflowDynamique').mockResolvedValue(undefined as never)
    const premiere = lancer(os, 'bonjour', 'conv-A', { workflowOverride: nomme('imposé') })
    await partis(1)
    const seconde = lancer(os, 'bonsoir', 'conv-B')
    await partis(2)
    expect(vus()).toEqual(['imposé', undefined])
    finir(0)
    finir(1)
    await Promise.all([premiere, seconde])
  })

  it('la relecture finale d’un plan de lots part sans workflow, ni choisi ni imposé', async () => {
    const { os, vus, finir, partis } = noyauRetenu()
    const choix = vi.spyOn(os as never, 'poseWorkflowDynamique')
    const relecture = lancer(os, '/judge relis le plan', 'conv-A', {
      jugementPlan: 'final',
      workflowOverride: nomme('imposé')
    })
    await partis(1)
    expect(vus()).toEqual([undefined])
    expect(choix).not.toHaveBeenCalled()
    finir(0)
    await relecture
  })

  /** Les réponses constantes des instances de test passent par une autre construction : même règle. */
  it('l’orchestrateur aux réponses constantes porte lui aussi le workflow de SON run', () => {
    const { os, travail } = noyauReel({ depot: true })
    writeFileSync(join(travail, MARQUEUR_DEPOT_JETABLE), '')
    const fabrique = os as unknown as {
      orchestrateurPour(w: WorkflowRunOverride, tache: string, dossier: string): Orchestrator
    }
    const arguments_ = process.argv
    process.argv = [...arguments_, '--isolated-test-instance']
    try {
      const batis = ['un', 'deux'].map((nom) =>
        fabrique.orchestrateurPour(nomme(nom), `${PREFIXE_FIXTURE_ORCHESTRATION} nominal`, travail)
      )
      // C'est bien la construction aux réponses constantes : son registre n'est pas celui de l'app.
      expect(batis.map((o) => o.deps.registry === os.registry)).toEqual([false, false])
      expect(batis.map((o) => o.deps.currentWorkflow?.()?.identity?.name)).toEqual(['un', 'deux'])
    } finally {
      process.argv = arguments_
    }
  })
})
