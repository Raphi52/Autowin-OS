import { describe, expect, it, vi } from 'vitest'
import { AutowinOS } from '../app/os'
import { OUTCOME_LESSON_MARKER } from '../brain/outcome-learning-proposal'
import { CostAggregator } from '../dashboards/cost'
import { createDefaultHookBus } from '../hooks/default-gate-hooks'
import { RoleModelConfig } from '../profil/roles'
import { ProviderRegistry } from '../providers/registry'
import type { ExecutionEvidence, ProviderAdapter } from '../providers/types'
import { TrustLedger } from '../trust/ledger'
import { ExecutionSupervisor } from './execution-supervisor'
import {
  Orchestrator,
  type OrchestrationRunOptions,
  type WorkflowRunOverride
} from './orchestrator'
import { makeTestWorktrees } from './orchestrator.test-helpers'

const modification = 'Modifie le projet multi-modules et teste la correction'
const relecture = '/judge Relis le travail de tous les lots et vérifie leur cohérence'
const lecon =
  OUTCOME_LESSON_MARKER +
  JSON.stringify({
    outcome: 'success',
    type: 'lesson',
    title: 'Vérification',
    body: 'Rejouer les tests.',
    confidence: 'high',
    tags: [],
    scope: 'projet'
  })
const panel = ['juge-a', 'juge-b', 'juge-c'].map((model) => ({ provider: 'local', model }))
const chaine: WorkflowRunOverride = {
  explicit: true,
  graph: {
    entry: 'production',
    nodes: [
      { id: 'production', phase: 'build' },
      { id: 'intermediaire', phase: 'judge' },
      { id: 'controle', phase: 'clean' },
      { id: 'terminal', phase: 'judge' },
      { id: 'memoire', phase: 'learn' }
    ],
    edges: [
      { from: 'production', to: 'intermediaire', when: 'always' },
      { from: 'intermediaire', to: 'controle', when: 'green' },
      { from: 'controle', to: 'terminal', when: 'always' },
      { from: 'terminal', to: 'memoire', when: 'green' }
    ]
  }
}

function moteur(
  options: {
    parallele?: boolean
    echec?: boolean
    sansTest?: boolean
    code?: number
    verdict?: string
    avisRepris?: string
    workflow?: WorkflowRunOverride
  } = {}
) {
  const appels: string[] = []
  const preuves: ExecutionEvidence[] = [
    { type: 'file_change', kind: 'mutation', status: 'completed', ok: true, summary: 'édition' }
  ]
  if (!options.sansTest) {
    preuves.push({
      type: 'command_execution',
      kind: 'verification',
      status: 'completed',
      ok: true,
      summary: 'test'
    })
  }
  const fournisseur: ProviderAdapter = {
    id: 'local',
    supportsExecution: true,
    auth: async () => true,
    // eslint-disable-next-line require-yield
    async *send(messages, envoi) {
      const modele = envoi?.model ?? ''
      appels.push(modele)
      const juge = modele.startsWith('juge')
      const demande = String(messages.at(-1)?.content)
      if (options.echec && demande.includes('[sous-tâche source]'))
        throw new Error('source en échec')
      const texte = appels.length === 1 ? 'Correction testée.\n' + lecon : 'Contrôle terminé.'
      return {
        provider: this.id,
        systemInjected: Boolean(envoi?.system),
        text: juge ? (options.verdict ?? 'VALIDE') : texte,
        executionEvidence: juge ? [] : preuves
      }
    }
  }
  const verifier = vi.fn(async () => ({ exitCode: options.code ?? 0 }))
  const trust = new TrustLedger()
  const voter = vi.spyOn(trust, 'record')
  const decouper = vi.fn(async () =>
    options.parallele
      ? [
          { id: 'source', deps: [], prompt: 'Produis la source' },
          { id: 'libre', deps: [], prompt: 'Travail indépendant' },
          { id: 'aval', deps: ['source'], prompt: 'Utilise la source' }
        ]
      : []
  )
  const executionSupervisor = new ExecutionSupervisor()
  const choisirWorkflow = vi.fn(async () => options.workflow)
  const enregistrer = vi.fn()
  const orch = new Orchestrator({
    onPhaseCompleted: enregistrer,
    registry: new ProviderRegistry().register(fournisseur),
    roles: new RoleModelConfig({
      subagent: { provider: fournisseur.id, model: 'ouvrier' },
      judge: { provider: fournisseur.id, model: 'juge' }
    }),
    judgeFanOut: () => panel,
    currentExecutionQuote: () => executionSupervisor.currentQuote(),
    currentWorkflow: () => options.workflow,
    decompose: decouper,
    trust,
    cost: new CostAggregator(),
    executionWorkspace: 'C:\\base',
    worktrees: makeTestWorktrees('C:\\base'),
    verifyCmd: 'npm test',
    hooks: createDefaultHookBus(verifier)
  })
  // Entrée réelle du chat, sans démarrer Electron ni consulter le profil du poste.
  const os = Object.create(AutowinOS.prototype) as AutowinOS
  Object.assign(os, {
    executionSupervisor,
    // Le dossier a déjà ses copies de travail, comme le moteur ci-dessus.
    worktrees: makeTestWorktrees('C:\\base'),
    liveOrchestrationRunIds: new Set<string>(),
    poseConversationWorkflow: choisirWorkflow,
    orchestrateurPour: () => orch
  })
  const lancer = (jugementPlan?: OrchestrationRunOptions['jugementPlan'], tache = modification) => {
    const args: Parameters<AutowinOS['runTask']> = [tache]
    if (options.avisRepris) args[6] = [{ phase: 'judge', text: options.avisRepris }]
    args[17] = { jugementPlan }
    return os.runTask(...args)
  }
  return { lancer, appels, verifier, voter, decouper, choisirWorkflow, enregistrer }
}

it.each(['lot', 'final'] as const)(
  'conserve le mode %s dès la première sauvegarde',
  async (mode) => {
    const { lancer, enregistrer } = moteur()
    await lancer(mode, mode === 'final' ? relecture : modification)
    expect(enregistrer).toHaveBeenCalled()
    for (const [etat] of enregistrer.mock.calls)
      expect(etat.runtimeSnapshot.jugementPlan).toBe(mode)
  }
)

describe.each([
  { parcours: 'séquentiel', parallele: false, workflow: chaine, ouvriers: 2 },
  { parcours: 'parallèle', parallele: true, workflow: undefined, ouvriers: 3 }
])('lot $parcours', (cas) => {
  it('rejoue le contrôle, conserve les preuves et ne produit aucun accord de juge', async () => {
    const { lancer, appels, verifier, voter } = moteur(cas)
    const r = await lancer('lot')
    expect(r.gateReasons).toEqual([])
    expect(r.valid).toBe(true)
    expect(r.gateBlocked).toBe(false)
    expect(r.quote?.allocation?.judgeMembers).toBe(0)
    expect(r.quote?.phases).toEqual(cas.parallele ? ['build'] : ['build', 'clean'])
    expect(r.quote?.allocation?.reservedMandatoryAgents).toBe(cas.parallele ? 1 : 2)
    expect(verifier).toHaveBeenCalledWith('npm test', 'C:\\base')
    expect(verifier).toHaveBeenCalledTimes(1)
    expect(appels).toEqual(Array(cas.ouvriers).fill('ouvrier'))
    expect(r.phaseOutputs.map((p) => p.phase)).toEqual(
      cas.parallele ? ['build', 'build', 'build'] : ['build', 'clean']
    )
    const preuves = r.phaseOutputs.flatMap((p) => p.executionEvidence ?? [])
    expect(preuves.filter((p) => p.kind === 'verification' && p.ok)).toHaveLength(cas.ouvriers)
    expect(r.trace.some((s) => s.step === 'judge')).toBe(false)
    expect(r.judgeText).toBeUndefined()
    expect(r.verdictDuJuge).toBeUndefined()
    expect(r.learningAttestations).toBeUndefined()
    expect(voter).not.toHaveBeenCalled()
  })

  it('bloque au rejeu rouge malgré les preuves annoncées', async () => {
    const { lancer, verifier, appels, voter } = moteur({ ...cas, code: 7 })
    const r = await lancer('lot')
    expect(verifier).toHaveBeenCalled()
    expect(r.gateReasons.join(' ')).toContain('exit 7')
    expect(r.gateBlocked).toBe(true)
    expect(r.valid).toBe(false)
    expect(appels).not.toContainEqual(expect.stringMatching(/^juge/))
    expect(voter).not.toHaveBeenCalled()
  })

  it('refuse une édition sans preuve de test, même avec un rejeu vert', async () => {
    const { lancer, appels } = moteur({ ...cas, sansTest: true })
    const r = await lancer('lot')
    expect(r.gateBlocked).toBe(true)
    expect(r.valid).toBe(false)
    expect(appels).not.toContainEqual(expect.stringMatching(/^juge/))
  })
})

it.each([
  { workflow: undefined, ouvriers: 2 },
  { workflow: { phases: ['build', 'clean'] }, ouvriers: 3 }
])(
  'nomme la sous-tâche en échec et celle omise en cascade ($ouvriers appels)',
  async ({ workflow, ouvriers }) => {
    const { lancer, appels } = moteur({ parallele: true, echec: true, workflow })
    const r = await lancer('lot')
    expect(r.failedTasks).toEqual(['source'])
    expect(r.skippedTasks).toEqual(['aval'])
    expect(r.gateReasons.join(' ')).toMatch(/« source ».*« aval »/)
    expect(r.gateBlocked).toBe(true)
    expect(r.valid).toBe(false)
    expect(appels).toEqual(Array(ouvriers).fill('ouvrier'))
  }
)

it('un /build de lot ne reprend pas un ancien avis et ne déclenche pas learn', async () => {
  const { lancer, appels, voter } = moteur({ avisRepris: 'VALIDE' })
  const r = await lancer('lot', '/build ' + modification)
  expect(appels).toEqual(['ouvrier'])
  expect(r.phaseOutputs.map((p) => p.phase)).toEqual(['build'])
  expect(r.valid).toBe(true)
  expect(r.judgeText).toBeUndefined()
  expect(r.learningAttestations).toBeUndefined()
  expect(voter).not.toHaveBeenCalled()
})

it('une demande de juge seul envoyée comme lot ne réussit pas sans travail à contrôler', async () => {
  const { lancer, appels } = moteur()
  const r = await lancer('lot', relecture)
  expect(appels).toEqual([])
  expect(r.gateReasons.join(' ')).toContain('Travail du lot à contrôler')
  expect(r.gateBlocked).toBe(true)
  expect(r.valid).toBe(false)
})

describe('jugement final du plan', () => {
  it.each([
    { verdict: 'VALIDE', accepte: true },
    { verdict: 'DEFAUT: manque un test\nOBJECTIONS:\n- MAJEUR: test absent.', accepte: false }
  ])('un seul juge sans découpage ni réparation — $verdict', async ({ verdict, accepte }) => {
    const { lancer, appels, decouper, voter, choisirWorkflow } = moteur({
      parallele: true,
      workflow: chaine,
      verdict
    })
    const r = await lancer('final', relecture)
    expect(appels).toEqual(['juge'])
    expect(choisirWorkflow).not.toHaveBeenCalled()
    expect(r.quote?.allocation?.judgeMembers).toBe(1)
    expect(decouper).not.toHaveBeenCalled()
    expect(voter).toHaveBeenCalledTimes(1)
    expect(r.phaseOutputs).toEqual([])
    expect(r.judgeText).toBe(verdict)
    expect(r.verdictDuJuge?.valide).toBe(accepte)
    expect(r.gateBlocked).toBe(!accepte)
    expect(r.valid).toBe(accepte)
  })

  it('un /judge hors plan garde ses trois juges', async () => {
    const { lancer, appels, choisirWorkflow } = moteur()
    await lancer(undefined, relecture)
    expect(choisirWorkflow).toHaveBeenCalledOnce()
    expect(appels).toEqual(panel.map((m) => m.model))
  })

  it('un ancien avis favorable ne remplace pas le juge du plan', async () => {
    const { lancer, appels } = moteur({ avisRepris: 'VALIDE', verdict: 'DEFAUT: incomplet' })
    const r = await lancer('final', relecture)
    expect(appels).toEqual(['juge'])
    expect(r.judgeText).toBe('DEFAUT: incomplet')
    expect(r.gateBlocked).toBe(true)
  })

  it('le mode final sans /judge garde le parcours ordinaire', async () => {
    const { lancer, appels } = moteur()
    await lancer('final')
    expect(appels).toEqual(['ouvrier', ...panel.map((m) => m.model)])
  })
})
