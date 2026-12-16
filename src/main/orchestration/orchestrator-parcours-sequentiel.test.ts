import { afterEach, describe, expect, it, vi } from 'vitest'
import { mesurerArchitecture } from '../../../scripts/mesurer-architecture.mjs'
import { CostAggregator } from '../dashboards/cost'
import { RoleModelConfig } from '../profil/roles'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import * as outils from '../skills/skill-node-mcp'
import { TrustLedger } from '../trust/ledger'
import type { WorkflowGraph } from '../workflow/workflow-graph'
import { budgetReparation, preparerReprise } from './orchestrator-parcours-sequentiel'
import { citationIntrouvableSurDisque } from './citation-sur-disque'
import { Orchestrator } from './orchestrator'
import { makeTestWorktrees } from './orchestrator.test-helpers'

afterEach(() => vi.restoreAllMocks())

it('le parcours, le contrôle de preuve et leurs appelants restent sans cycle', () => {
  const sources = [
    'orchestration/citation-sur-disque',
    'hooks/verify-replay-hook',
    'hooks/default-gate-hooks',
    'orchestration/orchestrator',
    'orchestration/orchestrator-contrats',
    'orchestration/orchestrator-parcours-glouton',
    'orchestration/orchestrator-parcours-sequentiel',
    'orchestration/orchestrator-run',
    'orchestration/task-mutation-classifier'
  ].map((nom) => 'src/main/' + nom + '.ts')
  expect(mesurerArchitecture(sources).cycles).toEqual([])
})

function scenario(surchargeAuRang?: number) {
  const arreter = vi.fn(async () => {})
  const configMcp = vi.fn(() => '{}')
  vi.spyOn(outils, 'demarrerServeurOutilsNoeudSkill').mockResolvedValue({
    arreter,
    configMcp,
    nomsExposes: () => [],
    url: '',
    jeton: '',
    port: 0
  })
  const appels: SendOptions[] = []
  const annulation = new AbortController()
  const provider: ProviderAdapter = {
    id: 'claude',
    supportsExecution: true,
    auth: async () => true,
    // eslint-disable-next-line require-yield
    async *send(
      _messages: Message[],
      options: SendOptions = {}
    ): AsyncGenerator<StreamChunk, SendResult, void> {
      appels.push(options)
      if (appels.length === surchargeAuRang) throw new Error('API Error: 529 Overloaded')
      return {
        text: appels.length === 1 ? 'analyse' : 'VALIDE',
        provider: 'claude',
        systemInjected: true
      }
    }
  }
  const workspace = 'C:\\workspace'
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(provider),
    roles: new RoleModelConfig({ subagent: { provider: 'claude' }, judge: { provider: 'claude' } }),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: workspace,
    sleep: async () => annulation.abort(new Error('arrêt pendant le délai')),
    worktrees: makeTestWorktrees(workspace),
    skillCommands: () => ({ exec: async () => ({ ok: true }) })
  })
  vi.spyOn(orch, 'effectivePhases').mockReturnValue(['think'])
  const lancer = (observer?: Parameters<typeof orch.run>[1]) =>
    orch.run('cadre les pistes', observer, undefined, undefined, annulation.signal)
  return { lancer, appels, annulation, arreter, configMcp, orch }
}

describe('durée de vie des outils du parcours', () => {
  it.each([1, 2])(
    "ne renvoie pas l'appel %i après annulation pendant le délai de surcharge",
    async (rang) => {
      const s = scenario(rang)
      await expect(s.lancer()).rejects.toThrow('arrêt pendant le délai')
      expect(s.appels).toHaveLength(rang)
      expect(s.arreter).toHaveBeenCalledTimes(1)
    }
  )

  it('ferme même si la préparation de la requête échoue après ouverture', async () => {
    const s = scenario()
    s.configMcp.mockImplementation(() => {
      throw new Error('configuration interrompue')
    })
    await expect(s.lancer()).rejects.toThrow('configuration interrompue')
    expect(s.appels).toHaveLength(0)
    expect(s.arreter).toHaveBeenCalledTimes(1)
    expect(s.orch.lecturesDeFondByRun.size).toBe(0)
  })

  it('ferme même si la transmission du résultat échoue après la réponse', async () => {
    const s = scenario()
    vi.spyOn(outils, 'lecturesDirectesDuBrain').mockImplementation(() => {
      throw new Error('observation interrompue')
    })
    await expect(s.lancer()).rejects.toThrow('observation interrompue')
    expect(s.appels).toHaveLength(1)
    expect(s.arreter).toHaveBeenCalledTimes(1)
  })

  it('une annulation après la réponse interdit tout nouvel appel, même si le modèle ignore le signal', async () => {
    const s = scenario()
    await expect(
      s.lancer((etape) => {
        if (etape.status === 'completed') s.annulation.abort(new Error('arrêt demandé'))
      })
    ).rejects.toThrow('arrêt demandé')
    expect(s.appels).toHaveLength(1)
    expect(s.arreter).toHaveBeenCalledTimes(1)
  })

  it('sans interruption, ferme une fois avant le jugement et livre le texte', async () => {
    const s = scenario()
    const resultat = await s.lancer()
    const fermeture = resultat.trace.findIndex((e) => e.detail?.includes('outils natifs fermes'))
    expect(fermeture).toBeGreaterThanOrEqual(0)
    expect(resultat.trace.findIndex((e) => e.step === 'judge')).toBeGreaterThan(fermeture)
    expect(resultat.valid, resultat.gateReasons.join(', ')).toBe(true)
    expect(resultat.result).toContain('analyse')
    expect(s.appels).toHaveLength(2)
    expect(s.arreter).toHaveBeenCalledTimes(1)
  })
})

describe('acquis par visite', () => {
  it('rejoue chaque jugement une fois, dans son ordre, et laisse un texte vide à refaire', () => {
    const transition: { dernierVerdict: 'green' | 'red' } = { dernierVerdict: 'green' }
    const reprise = preparerReprise(
      [
        { phase: 'frame', text: ' ' },
        { phase: 'judge', text: 'DEFAUT: manque' },
        { phase: 'build', text: 'réparé' },
        { phase: 'judge', text: 'VALIDE' }
      ],
      undefined,
      transition
    )
    expect(reprise.dejaPayee('frame')).toBe(false)
    expect(reprise.dejaPayee('judge')).toBe(true)
    expect(transition.dernierVerdict).toBe('red')
    expect(reprise.verdictReprisDuTexteFinal()).toBe('VALIDE')
    expect(transition.dernierVerdict).toBe('green')
    expect(reprise.verdictReprisDuTexteFinal()).toBeUndefined()
    expect(reprise.dejaPayee('judge')).toBe(false)
  })

  it('un texte modifié après le jugement invalide celui-ci', () => {
    const reprise = preparerReprise(
      [
        { phase: 'judge', text: 'VALIDE' },
        { phase: 'build', text: 'nouveau texte' }
      ],
      undefined,
      { dernierVerdict: 'green' }
    )
    expect(reprise.verdictReprisDuTexteFinal()).toBeUndefined()
  })

  it.each(['lot', 'final'] as const)('ne récupère ni avis ni preuves du juge pour %s', (mode) => {
    const preuve = {
      type: 'command_execution',
      kind: 'verification',
      status: 'completed',
      ok: true,
      summary: 'test'
    } as const
    const reprise = preparerReprise(
      [
        { phase: 'build', text: 'code', executionEvidence: [preuve] },
        { phase: 'judge', text: 'VALIDE', executionEvidence: [preuve] },
        { phase: 'learn', text: 'note' }
      ],
      mode,
      { dernierVerdict: 'green' }
    )
    expect(reprise.phaseOutputs.map((s) => s.phase)).toEqual(['build'])
    expect(reprise.aggregatedEvidence).toEqual([preuve])
    expect(reprise.verdictReprisDuTexteFinal()).toBeUndefined()
  })
})

it('une citation locale doit désigner un fichier et une ligne, une adresse externe reste hors examen', () => {
  const fichier = 'orchestrator-parcours-sequentiel.test.ts'
  expect(citationIntrouvableSurDisque(__dirname, fichier, 1)).toBe(false)
  expect(citationIntrouvableSurDisque(__dirname, fichier, 999999)).toBe(true)
  expect(citationIntrouvableSurDisque(__dirname, '.')).toBe(true)
  expect(citationIntrouvableSurDisque(__dirname, 'absent-du-depot.ts')).toBe(true)
  expect(citationIntrouvableSurDisque(__dirname, '../hors-copie.ts')).toBe(false)
  expect(citationIntrouvableSurDisque(__dirname, __filename)).toBe(false)
})

describe('budget des réparations', () => {
  const graphe = {
    entry: 'b',
    nodes: [
      { id: 'b', phase: 'build' },
      { id: 'j', phase: 'judge' }
    ],
    edges: [{ from: 'b', to: 'j', when: 'always' }]
  } satisfies WorkflowGraph
  const limites = { maxRecoveries: 3, spendEnforcement: 'metering-only' } as const
  it('un graphe sans retour ne prend pas les réparations du devis', () => {
    const budget = budgetReparation('corrige le bug', graphe, limites, false)
    expect(budget.politique.reparations).toBe(0)
    expect(budget.PLAFOND_DUR).toBe(0)
    expect(budget.jusquAuVert).toBe(false)
  })
  it('avec un retour, la limite de dépense garde la priorité', () => {
    const avecRetour: WorkflowGraph = {
      ...graphe,
      edges: [...graphe.edges, { from: 'j', to: 'b', when: 'red', maxTraversals: 2 }]
    }
    const bloque = budgetReparation(
      'corrige le bug',
      avecRetour,
      { ...limites, spendEnforcement: 'blocking' },
      false
    )
    expect(bloque.politique.reparations).toBe(0)
    expect(bloque.jusquAuVert).toBe(false)
    const autorise = budgetReparation('corrige le bug', avecRetour, limites, false)
    expect(autorise.politique.reparations).toBe(2)
    expect(autorise.jusquAuVert).toBe(true)
  })
  it('sans graphe, la boucle bornée respecte le devis et garde son plafond', () => {
    const budget = budgetReparation('corrige le bug', undefined, limites, true)
    expect(budget.politique.reparations).toBe(3)
    expect(budget.jusquAuVert).toBe(false)
    expect(budget.PLAFOND_DUR).toBeGreaterThanOrEqual(3)
  })
})
