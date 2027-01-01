/**
 * LE SCOUT EN DOUBLE D'UNE SÉLECTION, « le doublon enlève-le, ça c'est sûr ».
 *
 * Mesuré avant correction : 4 runs de sélection « Traite ENSEMBLE… » sur 43 rejouaient une phase
 * scout. Entrées qui tuent une correction fausse : les VRAIS workflows livrés (pas un graphe écrit
 * pour le test), un scout en ENTRÉE de graphe, un graphe fait du seul scout, et une demande qui
 * n'est PAS une sélection — elle doit garder son scout.
 */
import { describe, expect, it, vi } from 'vitest'
import { AutowinOS } from '../app/os'
import { DEFAULT_WORKFLOWS } from '../workflow/workflow-defaults'
import { graphOf } from '../workflow/workflow-profiles'
import { graphDefects, graphFromPhases, linearPhasesOf, type WorkflowGraph } from '../workflow/workflow-graph'
import { graphSansPhase, workflowSansScoutPourSelection } from './selection-sans-scout'
import { regimePhases } from '../orchestration/task-regime'
import type { WorkflowRunOverride } from '../orchestration/orchestrator'
import {
  redigerPromptCorrectionDirecte,
  redigerPromptWorkflowSelection
} from '../../renderer/src/components/veille-candidats-message'

const livre = (id: string): WorkflowGraph => {
  const profil = DEFAULT_WORKFLOWS.find((p) => p.id === id)
  const graphe = profil ? graphOf(profil) : undefined
  if (!graphe) throw new Error(`workflow livré « ${id} » introuvable`)
  return graphe
}

const SELECTION = redigerPromptWorkflowSelection([
  { titre: 'Journal permissif', type: 'fix', url: 'src/main/activity/ledger.ts:63' },
  { titre: 'Vue des coûts', type: 'new', url: 'src/main/index.ts:1' }
])

describe('graphSansPhase', () => {
  it('« Chantier Autowin » : think → frame, plus aucun scout, graphe toujours valide', () => {
    const avant = livre('chantier-autowin')
    const apres = graphSansPhase(avant, 'scout')!
    expect(apres.nodes.map((n) => n.phase)).toEqual(
      avant.nodes.map((n) => n.phase).filter((p) => p !== 'scout')
    )
    expect(apres.edges).toContainEqual({ from: 'think-1', to: 'frame-1', when: 'always' })
    expect(apres.edges.some((e) => e.from === 'scout-1' || e.to === 'scout-1')).toBe(false)
    // Le retour du juge vers le build, borné, survit tel quel.
    expect(apres.edges).toContainEqual({
      from: 'judge-1',
      to: 'build-1',
      when: 'red',
      maxTraversals: 2
    })
    expect(graphDefects(apres)).toEqual([])
  })

  it('« Exploration » : think → frame → learn → git', () => {
    expect(linearPhasesOf(graphSansPhase(livre('exploration'), 'scout')!)).toEqual([
      'think',
      'frame',
      'learn',
      'git'
    ])
  })

  it('un scout en ENTRÉE cède l’entrée à son successeur', () => {
    const apres = graphSansPhase(graphFromPhases(['scout', 'frame', 'build']), 'scout')!
    expect(apres.entry).toBe('frame-1')
    expect(linearPhasesOf(apres)).toEqual(['frame', 'build'])
  })

  it('un graphe fait du seul scout ne laisse rien à jouer', () => {
    expect(graphSansPhase(graphFromPhases(['scout']), 'scout')).toBeUndefined()
  })

  it('un graphe sans scout est rendu tel quel', () => {
    const feature = livre('feature')
    expect(graphSansPhase(feature, 'scout')).toBe(feature)
  })
})

describe('workflowSansScoutPourSelection', () => {
  const chantier: WorkflowRunOverride = {
    explicit: true,
    identity: { name: 'Chantier Autowin', source: 'manuel' },
    graph: livre('chantier-autowin'),
    phases: ['scout', 'frame', 'build', 'clean']
  }

  it('une sélection garde le workflow choisi, son nom, son choix manuel — sans le scout', () => {
    const apres = workflowSansScoutPourSelection(chantier, SELECTION)!
    expect(apres.explicit).toBe(true)
    expect(apres.identity?.name).toBe('Chantier Autowin')
    expect(apres.graph?.nodes.some((n) => n.phase === 'scout')).toBe(false)
    expect(apres.phases).toEqual(['frame', 'build', 'clean'])
  })

  it('la correction directe (/build) est aussi une sélection', () => {
    const direct = redigerPromptCorrectionDirecte([{ titre: 'X', type: 'fix', url: 'src/a.ts:1' }])
    expect(workflowSansScoutPourSelection(chantier, direct)?.graph).not.toBe(chantier.graph)
  })

  it('une demande qui n’est PAS une sélection garde son scout', () => {
    expect(workflowSansScoutPourSelection(chantier, 'Refonds l’architecture du routeur')).toBe(
      chantier
    )
  })

  it('aucun workflow : rien à retirer', () => {
    expect(workflowSansScoutPourSelection(undefined, SELECTION)).toBeUndefined()
  })
})

describe('régime par défaut (aucun workflow sur le fil)', () => {
  it('une sélection en workflow complet ne commence plus par un scout', () => {
    expect(regimePhases(SELECTION)).toEqual(['frame', 'build', 'clean'])
  })

  it('une tâche critique ordinaire garde son scout', () => {
    expect(regimePhases('Refonds l’architecture du routeur de phases')).toEqual([
      'scout',
      'frame',
      'build',
      'clean'
    ])
  })
})

describe('branchement réel', () => {
  /** Le workflow que le moteur donne à l'orchestrateur, pour ce que le fil a choisi. */
  async function workflowDuRun(
    task: string,
    duFil: WorkflowRunOverride | undefined,
    impose?: WorkflowRunOverride
  ): Promise<WorkflowRunOverride | undefined> {
    const orchestrateurPour = vi.fn((_workflow?: WorkflowRunOverride) => ({
      run: async () => ({ result: '' })
    }))
    const noyau = Object.assign(Object.create(AutowinOS.prototype) as object, {
      waitUntilReady: async () => undefined,
      liveOrchestrationRunIds: new Set(),
      executionSupervisor: {
        run: (_quote: unknown, _signal: unknown, jouer: () => unknown) => jouer(),
        currentSignal: () => undefined,
        currentSnapshot: () => undefined
      },
      coordinateurDuDepot: () => ({}),
      poseConversationWorkflow: async () => duFil,
      orchestrateurPour
    }) as unknown as AutowinOS
    const options = impose ? { workflowOverride: impose } : {}
    const vides = Array<undefined>(16).fill(undefined) as []
    await noyau.runTask(task, ...vides, options as never)
    expect(orchestrateurPour).toHaveBeenCalledTimes(1)
    return orchestrateurPour.mock.calls[0][0]
  }

  it('le moteur retire le scout du workflow du fil, et de lui seul', async () => {
    // Plus de workflow imposé : le workflow actif de la vue est rendu par
    // `poseConversationWorkflow` comme valeur par défaut, donc filtré comme les autres.
    const duFil = { graph: livre('chantier-autowin') } as WorkflowRunOverride
    const attendu = workflowSansScoutPourSelection(duFil, SELECTION)
    expect(attendu).not.toEqual(duFil)
    expect(await workflowDuRun(SELECTION, duFil)).toEqual(attendu)
    // Jumeaux : une demande ordinaire garde son scout, un workflow choisi pour ce run passe tel quel.
    expect(await workflowDuRun('Refonds l’architecture du routeur', duFil)).toBe(duFil)
    const impose = { graph: livre('chantier-autowin') } as WorkflowRunOverride
    expect(await workflowDuRun(SELECTION, undefined, impose)).toBe(impose)
  })
})
