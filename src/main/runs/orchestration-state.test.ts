import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dependancesDuRun, noyauReel } from '../app/os-reel.test-helpers'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { jouerLaRepriseAuDemarrage, jouerLeDemarrage } from './reprise-au-demarrage.test-helpers'
import { compileExecutionQuote } from '../orchestration/execution-quote'
import { Orchestrator } from '../orchestration/orchestrator'
import {
  clearOrchestrationState,
  DatesDesCheckpoints,
  admitAutomaticResumeRuntime,
  admitLiveReattachment,
  electStartupOrchestrationResumes,
  loadOrchestrationStates,
  pickResumeForTask,
  pickOrchestrationsToResume,
  pickOrchestrationToResume,
  pointsDeRepriseVivantsSur,
  resolveResumableRuntime,
  saveOrchestrationAgentCheckpoint,
  saveOrchestrationState,
  suppressOrchestrationPipeline,
  type OrchestrationRunState
} from './orchestration-state'

/** Le disque réel, sauf un remplacement refusé à la demande : ce que fait un antivirus sous Windows. */
const remplacement = vi.hoisted(() => ({ refuse: false }))
vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  const renameSync = (depuis: string, vers: string): void => {
    if (remplacement.refuse) throw new Error('EPERM : remplacement refusé')
    reel.renameSync(depuis, vers)
  }
  return { ...reel, renameSync }
})

let root: string
const state = (runId: string, updatedAt: number, phases: string[]): OrchestrationRunState => ({
  runId,
  task: 'ajoute un bouton',
  phaseOutputs: phases.map((phase) => ({ phase: phase as never, text: `livrable ${phase}` })),
  startedAt: updatedAt - 1000,
  updatedAt
})

/** Un checkpoint encore en route est rendu pour toute racine : une racine vide dit quand il n'y en a plus. */
const checkpointsPoses = (donnees: string): Promise<void> =>
  attendreQue(() => loadOrchestrationStates(join(donnees, 'racine-vide')).length === 0)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orch-state-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  remplacement.refuse = false
  supprimerArbre(root)
})

/**
 * `sansMiseEnForme` et `corpsDeBloc` vivaient ici pour rendre les gardes textuels moins fragiles :
 * chercher un appel sans dependre de la facon dont Prettier l'avait coupe, borner un bloc par ses
 * accolades plutot que par un repere interieur. Deux rustines sur le SYMPTOME — le declencheur le
 * plus frequent — pas sur la nature du test : une assertion qui cherche une chaine ne prouve
 * toujours aucun comportement. Les gardes de la relance ont depuis ete remplaces par des tests qui
 * l'EXERCENT (`relaunch-resumable-run.test.ts`), et ces deux aides n'ont plus d'emploi ici.
 */

describe('état reprenable d’orchestration (survie niveau 3)', () => {
  it('persiste puis relit un run, et l’efface à la clôture', () => {
    saveOrchestrationState(root, state('run-a-1', 1000, ['frame']))
    expect(loadOrchestrationStates(root).map((s) => s.runId)).toEqual(['run-a-1'])
    clearOrchestrationState(root, 'run-a-1')
    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it('persiste le modèle figé et le restaure au redémarrage', () => {
    saveOrchestrationState(root, {
      ...state('run-bound', 1000, ['frame']),
      bindingOverride: {
        provider: 'claude',
        model: 'claude-sonnet',
        reasoningEffort: 'high'
      }
    })

    expect(loadOrchestrationStates(root)[0].bindingOverride).toEqual({
      provider: 'claude',
      model: 'claude-sonnet',
      reasoningEffort: 'high'
    })
    // Que ce modele fige atteigne bien `runTask` est desormais EXERCE, pas relu :
    // relaunch-resumable-run.test.ts > « transmet a runTask le modele fige persiste ».
  })

  it('persiste puis restaure la topologie runtime complete du run', () => {
    const binding = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' as const }
    const runtimeSnapshot = {
      roles: {
        orchestrator: binding,
        subagent: binding,
        judge: binding,
        scout: binding
      },
      phaseFanOut: { scout: [binding], frame: [], terrain: [] },
      judgeFanOut: [binding]
    }
    saveOrchestrationState(root, {
      ...state('run-runtime', 1000, ['frame']),
      runtimeSnapshot
    })

    expect(loadOrchestrationStates(root)[0].runtimeSnapshot).toEqual(runtimeSnapshot)
  })

  it('isole les acquis du lot même si une demande hors plan utilise le même modèle', () => {
    const binding = { provider: 'codex', model: 'modele' }
    const commun = {
      roles: { orchestrator: binding, subagent: binding, judge: binding, scout: binding },
      phaseFanOut: {},
      judgeFanOut: []
    }
    const lot = {
      ...state('lot', 1000, ['build']),
      conversationId: 'fil',
      bindingOverride: binding,
      runtimeSnapshot: { ...commun, jugementPlan: 'lot' as const }
    }
    saveOrchestrationState(root, lot)
    const relu = loadOrchestrationStates(root)
    const demande = { task: lot.task, conversationId: 'fil', bindingOverride: binding, nowMs: 2000 }
    expect(pickResumeForTask(relu, { ...demande, runtimeSnapshot: commun })).toBeNull()
    expect(
      pickResumeForTask(relu, { ...demande, runtimeSnapshot: lot.runtimeSnapshot })?.runId
    ).toBe('lot')
  })

  it('ignore un runtimeSnapshot present mais structurellement invalide', () => {
    writeFileSync(
      join(root, 'invalid-runtime.json'),
      JSON.stringify({ ...state('invalid-runtime', 1000, ['frame']), runtimeSnapshot: {} }),
      'utf8'
    )

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it.each([
    ['modele vide', { model: '' }],
    ['provider non canonique', { provider: ' codex ', model: 'gpt-5.6-sol' }],
    ['modele non canonique', { provider: 'codex', model: ' gpt-5.6-sol ' }],
    ['effort inconnu', { reasoningEffort: 'turbo' }],
    ['override de phase vide', { phaseModel: { build: { model: '' } } }]
  ])('ignore un binding runtime invalide : %s', (_label, invalidBinding) => {
    const validBinding = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' }
    const runtimeSnapshot = {
      roles: {
        orchestrator: invalidBinding,
        subagent: validBinding,
        judge: validBinding,
        scout: validBinding
      },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }
    writeFileSync(
      join(root, `invalid-binding-${readdirSync(root).length}.json`),
      JSON.stringify({ ...state('invalid-binding', 1000, ['frame']), runtimeSnapshot }),
      'utf8'
    )

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it('ignore un executionQuote present mais structurellement invalide', () => {
    writeFileSync(
      join(root, 'invalid-quote.json'),
      JSON.stringify({ ...state('invalid-quote', 1000, ['frame']), executionQuote: {} }),
      'utf8'
    )

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it('conserve un executionQuote valide et rejette un usage incomplet', () => {
    saveOrchestrationState(root, {
      ...state('valid-quote', 1000, ['frame']),
      executionQuote: compileExecutionQuote('corrige le checkpoint')
    })
    writeFileSync(
      join(root, 'invalid-usage.json'),
      JSON.stringify({ ...state('invalid-usage', 2000, ['frame']), usage: {} }),
      'utf8'
    )

    expect(loadOrchestrationStates(root).map((entry) => entry.runId)).toEqual(['valid-quote'])
  })

  /** Allocation telle qu'un ANCIEN binaire l'a serialisee : `estimatedMax*`, pas `plannedMax*`. */
  const allocationLegacy = {
    phaseMembers: { frame: 1 },
    judgeMembers: 1,
    maxGreedyNodes: 1,
    reservedMandatoryAgents: 5,
    estimatedMaxAgents: 5,
    estimatedMaxCalls: 12
  }

  const ecrisEtatLegacy = (runId: string): void => {
    const brut = JSON.parse(
      JSON.stringify({
        ...state(runId, 3000, ['frame']),
        executionQuote: compileExecutionQuote('reprend le run en vol')
      })
    )
    brut.executionQuote.allocation = { ...allocationLegacy }
    writeFileSync(join(root, `${runId}.json`), JSON.stringify(brut), 'utf8')
  }

  it('un etat ecrit sous l ANCIEN nom (estimatedMax*) reste repris apres le renommage', () => {
    // Regret 9 : ces deux champs traversent une frontiere SERIALISEE. Un etat qui echoue la
    // validation est SILENCIEUSEMENT ignore (loadOrchestrationStates avale le fichier) : un
    // renommage nu perdrait, sans un message, tout run en vol au moment du basculement.
    ecrisEtatLegacy('run-legacy-alloc')

    const [relu] = loadOrchestrationStates(root)
    expect(relu?.runId).toBe('run-legacy-alloc')
    expect(relu?.executionQuote?.allocation?.plannedMaxAgents).toBe(5)
    expect(relu?.executionQuote?.allocation?.plannedMaxCalls).toBe(12)
  })

  it('un etat reecrit porte les DEUX noms — sinon une DESCENTE de version perd les runs en vol', () => {
    // Miroir TEMPORAIRE : le validateur d'AVANT exige `estimatedMax*`. Sans ce miroir, un retour
    // arriere du binaire fait echouer la validation et `loadOrchestrationStates` avale le fichier
    // sans un message — le defaut de la montee, applique a la descente.
    ecrisEtatLegacy('run-legacy-rewrite')

    const [relu] = loadOrchestrationStates(root)
    saveOrchestrationState(root, relu)
    const ecrit = readFileSync(join(root, 'run-legacy-rewrite.json'), 'utf8')
    expect(ecrit).toContain('plannedMaxAgents')
    expect(ecrit).toContain('estimatedMaxAgents')
    // `plannedMax*` reste la source de verite en LECTURE : le miroir ne fait que la recopier.
    const alloc = JSON.parse(ecrit).executionQuote.allocation
    expect([alloc.plannedMaxAgents, alloc.estimatedMaxAgents]).toEqual([5, 5])
    expect([alloc.plannedMaxCalls, alloc.estimatedMaxCalls]).toEqual([12, 12])
  })

  it('rejette une réservation active liée à une occurrence historique plutôt qu’à l’agent actif', () => {
    const usage = {
      quoteId: 'quote-reservations',
      startedCalls: 1,
      completedCalls: 0,
      failedCalls: 0,
      activeCalls: 1,
      activeReservationIds: ['reservation-historique'],
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      freshTokens: 0,
      knownCostUsd: null,
      unpricedCalls: 0,
      unmeteredCalls: 0,
      tokenCoverage: 'complete'
    }
    writeFileSync(
      join(root, 'invalid-reservations.json'),
      JSON.stringify({
        ...state('invalid-reservations', 1000, ['frame']),
        usage,
        agents: [
          { token: 'agent-actif', active: true, reservationId: 'reservation-active' },
          {
            token: 'agent-historique',
            active: false,
            reservationId: 'reservation-historique'
          }
        ]
      }),
      'utf8'
    )

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it('rejette une collection agents invalide avant le rattachement', () => {
    writeFileSync(
      join(root, 'invalid-agents.json'),
      JSON.stringify({ ...state('invalid-agents', 1000, ['frame']), agents: {} }),
      'utf8'
    )
    writeFileSync(
      join(root, 'invalid-agent-entry.json'),
      JSON.stringify({ ...state('invalid-agent-entry', 1000, ['frame']), agents: [{}] }),
      'utf8'
    )
    writeFileSync(
      join(root, 'invalid-agent-phase.json'),
      JSON.stringify({
        ...state('invalid-agent-phase', 1000, ['frame']),
        // `phase: 'inconnue'` ne prouvait plus rien : c'est desormais un identifiant de SKILL
        // parfaitement bien forme (un noeud de workflow peut en porter un). La garde porte sur la
        // FORME — elle refuse toujours ce qu'on voulait vraiment refuser : un chemin deguise.
        agents: [{ token: 'agent-1', phase: '../../evasion' }]
      }),
      'utf8'
    )
    writeFileSync(
      join(root, 'invalid-agent-active.json'),
      JSON.stringify({
        ...state('invalid-agent-active', 1000, ['frame']),
        agents: [{ token: 'agent-1', active: 'oui' }]
      }),
      'utf8'
    )
    writeFileSync(
      join(root, 'invalid-agent-fanout.json'),
      JSON.stringify({
        ...state('invalid-agent-fanout', 1000, ['frame']),
        agents: [{ token: 'agent-1', fanOut: 1 }]
      }),
      'utf8'
    )

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it.each([
    ['conversationId objet', { conversationId: {} }],
    ['conversationId vide', { conversationId: '   ' }],
    ['turnId tableau', { turnId: [] }],
    ['forkedFrom incomplet', { forkedFrom: {} }],
    [
      'forkedFrom date invalide',
      {
        forkedFrom: {
          checkpointId: 'checkpoint-1',
          runId: 'source-run',
          checkpointCreatedAt: 'jamais',
          contentHash: 'source-hash'
        }
      }
    ],
    ['runId traversal', { runId: '../escape' }],
    ['startedAt non numerique', { startedAt: 'hier' }],
    ['updatedAt nul', { updatedAt: null }]
  ])('ignore le checkpoint hostile : %s', (_label, mutation) => {
    writeFileSync(
      join(root, `hostile-${readdirSync(root).length}.json`),
      JSON.stringify({ ...state('hostile', 1000, ['frame']), ...mutation }),
      'utf8'
    )

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it('conserve tous les champs optionnels valides du schema checkpoint', () => {
    const complete = {
      ...state('complete-run', 1000, ['frame']),
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      forkedFrom: {
        checkpointId: 'checkpoint-1',
        runId: 'source-run',
        checkpointCreatedAt: '2026-08-08T16:00:00.000Z',
        contentHash: 'source-hash'
      },
      agents: [
        {
          token: 'agent-1',
          phase: 'frame' as const,
          active: true,
          fanOut: false,
          reservationId: 'reservation-tok-1',
          pid: 42,
          identity: 'pid:42',
          journalPath: 'run.jsonl',
          offset: 0
        }
      ]
    }
    saveOrchestrationState(root, complete)

    expect(loadOrchestrationStates(root)).toEqual([complete])
  })

  it('ignore un checkpoint dont le nom de fichier contredit le runId interne', () => {
    writeFileSync(join(root, 'foo.json'), JSON.stringify(state('bar', 1000, ['frame'])), 'utf8')

    expect(loadOrchestrationStates(root)).toEqual([])
  })

  it('reprend le snapshot persiste et migre explicitement un checkpoint historique', () => {
    const codex = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' as const }
    const current = {
      roles: { orchestrator: codex, subagent: codex, judge: codex, scout: codex },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }
    const claude = { provider: 'claude', model: 'claude-fable-5' }
    const persisted = {
      roles: { orchestrator: claude, subagent: claude, judge: claude, scout: claude },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }

    expect(
      resolveResumableRuntime(
        { ...state('new', 1, ['frame']), runtimeSnapshot: persisted },
        current
      )
    ).toEqual({ runtimeSnapshot: persisted, migratedLegacyCheckpoint: false })
    expect(resolveResumableRuntime(state('legacy', 1, ['frame']), current)).toEqual({
      runtimeSnapshot: current,
      migratedLegacyCheckpoint: true
    })
  })

  it('admet la meme identite pour la carte et le provider apres un changement Studio A vers B', async () => {
    const snapshot = (provider: string, model: string) => {
      const selected = { provider, model }
      return {
        roles: {
          orchestrator: selected,
          subagent: selected,
          judge: selected,
          scout: selected
        },
        phaseFanOut: { scout: [], frame: [], terrain: [] },
        judgeFanOut: []
      }
    }
    const persisted = snapshot('claude', 'claude-fable-5')
    const current = snapshot('codex', 'gpt-5.6-sol')
    const admission = admitAutomaticResumeRuntime(
      {
        ...state('run-restart-a-b', 1, ['frame']),
        turnId: 'turn-a',
        runtimeSnapshot: persisted
      },
      current,
      'turn-migration',
      persisted.roles.orchestrator
    )
    const calledProviders: string[] = []

    await admission.run(async (runtimeSnapshot) => {
      calledProviders.push(runtimeSnapshot.roles.judge.provider)
    })

    expect(admission).toMatchObject({
      turnId: 'turn-a',
      resumeExisting: true,
      turnBinding: persisted.roles.orchestrator,
      task: 'ajoute un bouton'
    })
    expect(calledProviders).toEqual(['claude'])
  })

  it('ouvre un nouveau tour legacy avec la meme identite que le provider admis', async () => {
    const codex = { provider: 'codex', model: 'gpt-5.6-sol' }
    const current = {
      roles: { orchestrator: codex, subagent: codex, judge: codex, scout: codex },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }
    const admission = admitAutomaticResumeRuntime(
      { ...state('legacy-restart', 1, ['frame']), turnId: 'turn-historique' },
      current,
      'turn-migration'
    )
    let provider = ''

    await admission.run(async (runtimeSnapshot) => {
      provider = runtimeSnapshot.roles.judge.provider
    })

    expect(admission).toMatchObject({
      turnId: 'turn-migration',
      resumeExisting: false,
      turnBinding: codex,
      task: '[Reprise automatique] ajoute un bouton'
    })
    expect(provider).toBe('codex')
  })

  it('ne réactive pas une carte dont l’identité contredit le snapshot de reprise', () => {
    const codex = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' as const }
    const runtimeSnapshot = {
      roles: { orchestrator: codex, subagent: codex, judge: codex, scout: codex },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }

    expect(
      admitAutomaticResumeRuntime(
        { ...state('known-relaunch', 1, ['frame']), turnId: 'turn-gemini', runtimeSnapshot },
        runtimeSnapshot,
        'turn-codex',
        { provider: 'gemini', model: 'gemini-2.5-pro' }
      )
    ).toMatchObject({
      resumeExisting: false,
      turnId: 'turn-codex',
      turnBinding: codex,
      task: '[Reprise automatique] ajoute un bouton'
    })
  })

  it('ne reactive jamais une ancienne carte Gemini pour un agent legacy encore vivant', () => {
    const admission = admitLiveReattachment(
      { ...state('legacy-live', 1, ['frame']), turnId: 'turn-gemini' },
      { provider: 'gemini', model: 'gemini-2.5-pro' },
      'turn-rattachement-inconnu'
    )

    expect(admission).toEqual({
      identityKnown: false,
      resumeExisting: false,
      turnId: 'turn-rattachement-inconnu',
      task: '[Rattachement — identité provider inconnue] ajoute un bouton'
    })
  })

  it('ouvre une carte conforme au snapshot si la carte historique porte une autre identite', () => {
    const codex = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' as const }
    const runtimeSnapshot = {
      roles: { orchestrator: codex, subagent: codex, judge: codex, scout: codex },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }

    expect(
      admitLiveReattachment(
        { ...state('known-live', 1, ['frame']), turnId: 'turn-gemini', runtimeSnapshot },
        { provider: 'gemini', model: 'gemini-2.5-pro' },
        'turn-codex'
      )
    ).toEqual({
      identityKnown: true,
      resumeExisting: false,
      turnId: 'turn-codex',
      turnBinding: codex,
      task: '[Rattachement automatique] ajoute un bouton'
    })
  })

  it('reprend le tour existant seulement si sa carte porte deja le snapshot du run vivant', () => {
    const codex = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' as const }
    const runtimeSnapshot = {
      roles: { orchestrator: codex, subagent: codex, judge: codex, scout: codex },
      phaseFanOut: { scout: [], frame: [], terrain: [] },
      judgeFanOut: []
    }

    expect(
      admitLiveReattachment(
        { ...state('known-live', 1, ['frame']), turnId: 'turn-codex', runtimeSnapshot },
        codex,
        'turn-inutile'
      )
    ).toMatchObject({
      identityKnown: true,
      resumeExisting: true,
      turnId: 'turn-codex',
      turnBinding: codex,
      task: 'ajoute un bouton'
    })
  })

  it('persiste le vrai tour Chat pour la reprise', () => {
    saveOrchestrationState(root, {
      ...state('run-turn', 1000, ['frame']),
      conversationId: 'conv-1',
      turnId: 'turn-chat-originel'
    })

    expect(loadOrchestrationStates(root)[0]).toMatchObject({
      conversationId: 'conv-1',
      turnId: 'turn-chat-originel'
    })
    // Le rattachement rouvre ce tour : voir « fait aussi passer le rattachement vivant… » plus bas.
    // L'ouverture du tour de RELANCE est exercee dans relaunch-resumable-run.test.ts
    // (« reprend le tour d origine quand son identite concorde, en ouvre un neuf sinon ») :
    // le texte ne montrait pas QUEL tour etait ouvert, le test comportemental si.
  })

  it('n’écrit pas de fichier temporaire résiduel (écriture atomique)', () => {
    saveOrchestrationState(root, state('run-a-1', 1000, ['frame']))
    saveOrchestrationState(root, state('run-a-1', 2000, ['frame', 'terrain']))
    expect(readdirSync(root)).toEqual(['run-a-1.json'])
    expect(loadOrchestrationStates(root)[0].phaseOutputs).toHaveLength(2)
  })

  it('remplace le JSON sans jamais le retirer d’abord : un remplacement refusé garde l’ancien', () => {
    saveOrchestrationState(root, state('run-a-1', 1000, ['frame']))
    remplacement.refuse = true
    expect(() => saveOrchestrationState(root, state('run-a-1', 2000, ['frame', 'build']))).toThrow(
      'remplacement refusé'
    )
    expect(loadOrchestrationStates(root)[0]).toMatchObject({ runId: 'run-a-1', updatedAt: 1000 })
  })

  it("persiste avec l'agent le snapshot actif deja reserve", () => {
    saveOrchestrationState(root, state('run-active', 1000, []))
    const usage = {
      quoteId: 'quote-active',
      startedAgents: 1,
      startedCalls: 1,
      completedCalls: 0,
      failedCalls: 0,
      activeCalls: 1,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      freshTokens: 0,
      knownCostUsd: null,
      unpricedCalls: 0,
      unmeteredCalls: 0,
      tokenCoverage: 'complete' as const
    }

    saveOrchestrationAgentCheckpoint(
      root,
      'run-active',
      [{ token: 'agent-1', pid: 4242 }],
      usage,
      2000
    )

    expect(loadOrchestrationStates(root)[0]).toMatchObject({
      agents: [{ token: 'agent-1', pid: 4242 }],
      usage: { startedAgents: 1, startedCalls: 1, activeCalls: 1 },
      updatedAt: 2000
    })
  })

  it('refuse une sauvegarde agent si le checkpoint courant a disparu', () => {
    expect(() =>
      saveOrchestrationAgentCheckpoint(
        root,
        'run-absent',
        [{ token: 'agent-non-lance' }],
        undefined,
        2000
      )
    ).toThrow('checkpoint orchestration absent')
  })

  it('le noyau note l’agent lancé avec la consommation du moment', async () => {
    const { os, donnees } = noyauReel()
    const dossier = join(donnees, 'run-state')
    saveOrchestrationState(dossier, state('run-active', 1000, []))
    const usage = {
      quoteId: 'quote-active',
      startedAgents: 1,
      startedCalls: 1,
      completedCalls: 0,
      failedCalls: 0,
      activeCalls: 1,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      freshTokens: 0,
      knownCostUsd: null,
      unpricedCalls: 0,
      unmeteredCalls: 0,
      tokenCoverage: 'complete' as const
    }
    vi.spyOn(os.executionSupervisor, 'currentSnapshot').mockReturnValue(usage)

    dependancesDuRun(os).onAgentsChanged?.('run-active', [{ token: 'agent-1', pid: 4242 }])
    await checkpointsPoses(donnees)

    expect(loadOrchestrationStates(dossier)[0]).toMatchObject({
      agents: [{ token: 'agent-1', pid: 4242 }],
      usage: { quoteId: 'quote-active', activeCalls: 1 }
    })
  })

  it('reprend le run le PLUS RÉCENT qui a déjà produit une phase', () => {
    saveOrchestrationState(root, state('run-a-1', 1000, ['frame']))
    saveOrchestrationState(root, state('run-a-2', 5000, ['frame', 'terrain']))
    saveOrchestrationState(root, state('run-a-3', 9000, [])) // aucun acquis → non reprenable
    expect(pickOrchestrationToResume(loadOrchestrationStates(root))?.runId).toBe('run-a-2')
  })

  it('reprend TOUS les runs éligibles en priorisant le travail déjà produit', () => {
    const paidOlder = { ...state('run-paid-old', 1000, ['frame']), task: 'tache payee A' }
    const paidNewer = { ...state('run-paid-new', 3000, ['frame']), task: 'tache payee B' }
    const neverStarted = { ...state('run-zero', 9000, []), task: 'tache neuve C' }
    const emptyOutput: OrchestrationRunState = {
      ...state('run-empty-output', 12000, []),
      phaseOutputs: [{ phase: 'frame' as never, text: '   ' }]
    }

    expect(
      pickOrchestrationsToResume([neverStarted, emptyOutput, paidOlder, paidNewer]).map(
        (candidate) => candidate.runId
      )
    ).toEqual(['run-paid-new', 'run-paid-old', 'run-zero'])
  })

  it('conserve un run interrompu pour diagnostic mais ne le reprend jamais', () => {
    const interrupted: OrchestrationRunState = {
      ...state('run-interrupted', 9000, ['frame']),
      conversationId: 'conv-interrupted',
      terminal: {
        status: 'interrupted',
        reason: 'provider disparu',
        decidedAt: 9000
      }
    }
    saveOrchestrationState(root, interrupted)
    const loaded = loadOrchestrationStates(root)

    expect(loaded).toHaveLength(1)
    expect(pickOrchestrationsToResume(loaded)).toEqual([])
    expect(
      pickResumeForTask(loaded, {
        task: 'ajoute un bouton',
        conversationId: 'conv-interrupted',
        nowMs: 9001
      })
    ).toBeNull()
  })

  /**
   * PEREMPTION — un checkpoint vieux de plusieurs jours n'est plus une reprise, c'est une hantise.
   *
   * Defaut vecu (2026-08-18) : la conversation « Arret inattendu du processus Autowin OS » se
   * rouvrait a CHAQUE demarrage. Cause lue dans `.autowin-data/.../run-state/` : deux orchestrations
   * du 17/08 00:08 et 00:15 (« fais en sorte que ca chiffre toujours ») n'avaient jamais ete
   * cloturees — le processus avait ete tue avant leur `finally` (le defaut `electron-vite --watch`,
   * cf. `dev-sans-watch.test.ts`). Au demarrage, `index.ts` reprend chaque checkpoint et ecrit dans
   * sa conversation, ce qui la ramene au premier plan. Dix checkpoints tra?naient ainsi, jusqu'a
   * 119 h d'age : repris sur un code qui avait change des dizaines de fois depuis.
   *
   * L'horloge est un PARAMETRE : sans elle, aucune peremption — la fonction reste pure et ne se met
   * pas a jeter des reprises legitimes toute seule.
   */
  it('ne reprend PAS un checkpoint plus vieux que la fenetre de peremption', () => {
    const now = 1_000_000_000_000
    const frais = { ...state('run-frais', now - 60 * 60 * 1000, ['frame']), task: 'hier soir' }
    const perime = {
      ...state('run-perime', now - 40 * 60 * 60 * 1000, ['frame']),
      task: 'avant-hier'
    }

    // Sans horloge : le comportement historique, les deux sont candidats.
    expect(pickOrchestrationsToResume([frais, perime]).map((s) => s.runId)).toEqual([
      'run-frais',
      'run-perime'
    ])
    // Avec horloge : seul le frais est repris.
    expect(pickOrchestrationsToResume([frais, perime], now).map((s) => s.runId)).toEqual([
      'run-frais'
    ])
  })

  /**
   * Le balayage des copies lit les points de reprise VIVANTS, à l'heure donnée. Un point périmé n'est
   * jamais rouvert au réveil : sa copie ne protège donc plus rien, et la garder ferait fuir le disque.
   */
  it('ne protège PAS la copie d’un point périmé : la reprise ne le rouvrira pas', () => {
    const now = 1_000_000_000_000
    saveOrchestrationState(root, { ...state('run-frais', now - 60 * 60 * 1000, ['frame']) })
    saveOrchestrationState(root, {
      ...state('run-perime', now - 40 * 60 * 60 * 1000, ['frame']),
      task: 'avant-hier'
    })

    expect([...pointsDeRepriseVivantsSur(root, now)]).toEqual(['run-frais'])
  })

  it('laisse passer une nuit — fermer le soir et rouvrir le matin reprend le run', () => {
    const now = 1_000_000_000_000
    // Entree discriminante : 14 h, le cas legitime le plus proche de la frontiere.
    const nuit = { ...state('run-nuit', now - 14 * 60 * 60 * 1000, ['frame']), task: 'hier 20h' }
    expect(pickOrchestrationsToResume([nuit], now).map((s) => s.runId)).toEqual(['run-nuit'])
  })

  it('la peremption ignore un run ENCORE ACTIF, quel que soit son age', () => {
    const now = 1_000_000_000_000
    // Un run dont des appels provider sont en vol ne doit jamais etre jete sur un critere de date :
    // son verrou est la seule chose qui empeche de le repayer en double.
    const actifAncien: OrchestrationRunState = {
      ...state('run-actif', now - 200 * 60 * 60 * 1000, ['frame']),
      usage: { activeCalls: 1 } as never
    }
    expect(pickOrchestrationsToResume([actifAncien], now).map((s) => s.runId)).toEqual([
      'run-actif'
    ])
  })

  it('elit un seul workflow pour deux checkpoints de la meme demande canonique', () => {
    const older: OrchestrationRunState = {
      ...state('run-duplicate-old', 1000, ['frame']),
      task: 'Corrig\u00e9 le bouton',
      conversationId: 'conv-duplicate'
    }
    const activeNewer: OrchestrationRunState = {
      ...state('run-duplicate-new', 2000, []),
      task: 'Corrige\u0301   le bouton',
      conversationId: 'conv-duplicate',
      usage: {
        quoteId: 'quote-duplicate',
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      }
    }

    const election = electStartupOrchestrationResumes([older, activeNewer])

    expect(election.elected.map((candidate) => candidate.runId)).toEqual(['run-duplicate-new'])
    expect(election.suppressed).toEqual([{ state: older, electedRunId: 'run-duplicate-new' }])
  })

  /** Deux runs de la même demande : le plus récent est élu, l'autre est le doublon. */
  const demandeEnDouble = (): OrchestrationRunState[] =>
    [1000, 2000].map((date) => ({
      ...state(date === 1000 ? 'run-doublon' : 'run-elu', date, ['frame']),
      conversationId: 'conv-double',
      turnId: 'tour-double'
    }))

  it.each(['relancer', 'ignorer', 'bloquer'] as const)(
    'ne remet jamais un checkpoint doublon dans la file de relance (fin observée : %s)',
    async (fin) => {
      const { gestes, attente } = await jouerLaRepriseAuDemarrage(demandeEnDouble(), {
        action: 'rattacher',
        fin
      })
      expect(attente).toHaveBeenCalledTimes(2)
      expect(gestes).not.toContain('relance run-doublon')
      // Son point de reprise ne part qu'avec la preuve de fin.
      expect(gestes.includes('point retiré run-doublon')).toBe(fin === 'relancer')
      // Le jumeau : le run élu, lui, repart.
      expect(gestes.includes('relance run-elu')).toBe(fin === 'relancer')
    }
  )

  it('ne reelit pas le doublon apres un second crash quand le workflow elu a disparu', () => {
    const suppressed: OrchestrationRunState = {
      ...state('run-suppressed-two-boots', 1000, []),
      conversationId: 'conv-two-boots',
      usage: {
        quoteId: 'quote-two-boots',
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      }
    }
    saveOrchestrationState(root, suppressed)
    suppressOrchestrationPipeline(root, suppressed.runId, 'run-elected-gone', 2000)

    const [persisted] = loadOrchestrationStates(root)
    const secondBoot = electStartupOrchestrationResumes([persisted])

    expect(persisted.resumeDisposition).toEqual({
      kind: 'superseded-duplicate',
      electedRunId: 'run-elected-gone',
      decidedAt: 2000
    })
    expect(secondBoot.elected).toEqual([])
    expect(secondBoot.suppressed).toEqual([{ state: persisted, electedRunId: 'run-elected-gone' }])
  })

  it('persiste les suppressions de pipeline avant de parcourir la file de demarrage', async () => {
    const { gestes } = await jouerLaRepriseAuDemarrage(demandeEnDouble(), { action: 'relancer' })
    expect(gestes.filter((geste) => geste.startsWith('doublon'))).toEqual([
      'doublon écarté run-doublon run-elu'
    ])
    expect(gestes[0]).toBe('doublon écarté run-doublon run-elu')
    expect(gestes).toContain('run examiné')
  })

  it.each([true, false])(
    'reserve la racine userData avant toute reprise automatique (app empaquetée : %s)',
    async (empaquetee) => {
      const avantLeVerrou = [
        'dossier créé racine',
        'chemin posé userData racine-reelle',
        'verrou demandé'
      ]
      // Une autre instance tient la racine : rien n'est écrit, aucun noyau, donc aucune reprise.
      expect(await jouerLeDemarrage({ verrou: false, empaquetee })).toEqual([
        ...avantLeVerrou,
        'arrêt'
      ])
      const premier = await jouerLeDemarrage({ verrou: true, empaquetee })
      expect(premier.slice(0, 3)).toEqual(avantLeVerrou)
      expect(premier).toEqual(
        expect.arrayContaining([
          'écriture : base racine',
          'écriture : dossiers racine',
          'écriture : mémoire racine-reelle/session-memory.json',
          'écriture : dépôts racine-reelle/remember-deposits.json'
        ])
      )
      expect(premier.at(-1)).toBe('noyau construit')
    }
  )

  it.each(['relancer', 'rattacher', 'bloquer'] as const)(
    'observe un doublon supprime sans ouvrir de tour ni publier de cloture (trouvé : %s)',
    async (action) => {
      const [doublon, elu] = demandeEnDouble()
      const { ouvrirUnTour, broadcast } = await jouerLaRepriseAuDemarrage([doublon!, elu!], {
        action
      })
      const tours = action === 'relancer' ? 0 : 1
      // Un seul tour au plus, celui du run élu.
      expect(ouvrirUnTour).toHaveBeenCalledTimes(tours)
      const clotures = broadcast.mock.calls
        .map(([evenement]) => evenement)
        .filter((evenement) => evenement.type === 'orchestrate-end')
      expect(clotures.map((evenement) => [evenement.runPath, evenement.status])).toEqual(
        action === 'bloquer' ? [['run-elu', 'red']] : []
      )
    }
  )

  it('ignore un état tronqué par un crash sans perdre les autres', () => {
    saveOrchestrationState(root, state('run-a-1', 1000, ['frame']))
    writeFileSync(join(root, 'run-corrompu.json'), '{"runId":"run-corrompu","task":', 'utf8')
    expect(loadOrchestrationStates(root).map((s) => s.runId)).toEqual(['run-a-1'])
  })

  it.each([
    ['sortie nulle', [null]],
    /**
     * `phase: 'unknown'` figurait ici comme cas hostile. Il ne l'est plus : un nœud peut porter
     * l'identifiant d'une SKILL du disque, et « unknown » en est une forme parfaitement valide.
     * La défense porte désormais sur la FORME de l'identifiant — ce qui refuse toujours ce qu'on
     * voulait vraiment refuser : un chemin déguisé en phase.
     */
    ['phase en forme de chemin', [{ phase: '../../evasion', text: 'livrable' }]],
    ['phase vide', [{ phase: '', text: 'livrable' }]],
    ['texte non chaîne', [{ phase: 'frame', text: 42 }]]
  ])('ignore un JSON valide mais structurellement hostile : %s', (_label, phaseOutputs) => {
    writeFileSync(
      join(root, 'run-structurellement-hostile.json'),
      JSON.stringify({
        runId: 'run-structurellement-hostile',
        task: 'reprendre sans planter',
        phaseOutputs,
        startedAt: 1,
        updatedAt: 2
      }),
      'utf8'
    )

    const loaded = loadOrchestrationStates(root)
    expect(loaded).toEqual([])
    expect(() => pickOrchestrationsToResume(loaded)).not.toThrow()
  })

  it('refuse un runId qui sortirait du dossier (traversée de chemin)', () => {
    expect(() => saveOrchestrationState(root, state('../evasion', 1000, ['frame']))).toThrow(
      /runId invalide/
    )
  })

  it('rien à reprendre → null (démarrage normal inchangé)', () => {
    expect(pickOrchestrationToResume([])).toBeNull()
    expect(pickOrchestrationToResume(loadOrchestrationStates(join(root, 'absent')))).toBeNull()
  })
})

describe('garde-fou acquis vide (constaté en réel)', () => {
  it('ne propose PAS de reprendre un run dont les phases n’ont aucun livrable', () => {
    // Cas observé : un run interrompu avait persisté `frame` avec 0 caractère. Le reprendre
    // ferait SAUTER frame sans avoir son travail → pire que de tout rejouer.
    const empty: OrchestrationRunState = {
      runId: 'run-vide-1',
      task: 'ajoute un bouton',
      phaseOutputs: [{ phase: 'frame' as never, text: '   ' }],
      startedAt: 1,
      updatedAt: 2
    }
    expect(pickOrchestrationToResume([empty])).toBeNull()
  })

  it('un run mort AVANT sa première phase reste reprenable (sinon la tâche est perdue)', () => {
    // Cas constaté : le run est tué pendant la phase 1 — la plus longue. Rien n'était persisté, donc
    // la reprise automatique n'avait aucune prise et il fallait retaper la demande. Aucune phase
    // enregistrée = rien à sauter : on relance simplement depuis le début.
    const neuf: OrchestrationRunState = {
      runId: 'run-tue-tot',
      task: 'trouve le composant concerné',
      phaseOutputs: [],
      startedAt: 1,
      updatedAt: 2
    }
    expect(pickOrchestrationToResume([neuf])?.runId).toBe('run-tue-tot')
  })

  it('reprend dès qu’au moins une phase porte un livrable réel', () => {
    const mixed: OrchestrationRunState = {
      runId: 'run-mixte-1',
      task: 'ajoute un bouton',
      phaseOutputs: [
        { phase: 'frame' as never, text: 'besoin cadré' },
        { phase: 'terrain' as never, text: '' }
      ],
      startedAt: 1,
      updatedAt: 2
    }
    expect(pickOrchestrationToResume([mixed])?.runId).toBe('run-mixte-1')
  })
})

describe('identité du modèle lors d’une reprise de conversation', () => {
  it('un pipeline supprime ne redevient pas un acquis, mais son appel actif reste un verrou', () => {
    const suppressed: OrchestrationRunState = {
      ...state('run-suppressed-manual', 1000, ['frame']),
      conversationId: 'conv-suppressed-manual',
      resumeDisposition: {
        kind: 'superseded-duplicate',
        electedRunId: 'run-elected-manual',
        decidedAt: 900
      }
    }
    const lookup = {
      task: suppressed.task,
      conversationId: suppressed.conversationId,
      nowMs: 1100
    }

    expect(pickResumeForTask([suppressed], lookup)).toBeNull()
    expect(
      pickResumeForTask(
        [
          {
            ...suppressed,
            usage: {
              quoteId: 'quote-suppressed-manual',
              startedAgents: 1,
              startedCalls: 1,
              completedCalls: 0,
              failedCalls: 0,
              activeCalls: 1,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              totalTokens: 0,
              freshTokens: 0,
              knownCostUsd: null,
              unpricedCalls: 0,
              unmeteredCalls: 0,
              tokenCoverage: 'complete'
            }
          }
        ],
        lookup
      )?.runId
    ).toBe('run-suppressed-manual')
  })

  it('un libelle Unicode decompose retrouve le verrou actif canonique', () => {
    const active: OrchestrationRunState = {
      ...state('run-active-unicode', 1000, []),
      task: 'Corrig\u00e9 le bouton',
      conversationId: 'conv-unicode',
      usage: {
        quoteId: 'quote-active-unicode',
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      }
    }

    expect(
      pickResumeForTask([active], {
        task: 'Corrige\u0301 le bouton',
        conversationId: 'conv-unicode',
        nowMs: 2000
      })?.runId
    ).toBe('run-active-unicode')
  })

  it('retourne aussi un checkpoint actif sans livrable pour verrouiller la relance identique', () => {
    const active: OrchestrationRunState = {
      ...state('run-active-empty', 1000, []),
      conversationId: 'conv-1',
      bindingOverride: { provider: 'claude', model: 'claude-fable-5' },
      usage: {
        quoteId: 'quote-active-empty',
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      }
    }

    expect(
      pickResumeForTask([active], {
        task: active.task,
        conversationId: 'conv-1',
        // Un verrou actif ne devient pas réessayable parce que le modèle a changé ou que le
        // checkpoint a vieilli : ce sont des critères de réutilisation de livrable, pas de sécurité.
        nowMs: 50 * 24 * 60 * 60_000,
        bindingOverride: { provider: 'codex', model: 'gpt-5.6-sol' }
      })?.runId
    ).toBe('run-active-empty')
  })

  it('priorise le verrou actif sur un livrable plus récent de la même tâche', () => {
    const active: OrchestrationRunState = {
      ...state('run-active-older', 1000, []),
      conversationId: 'conv-1',
      usage: {
        quoteId: 'quote-active-older',
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      }
    }
    const completed: OrchestrationRunState = {
      ...state('run-completed-newer', 2000, ['frame']),
      conversationId: 'conv-1'
    }

    expect(
      pickResumeForTask([active, completed], {
        task: active.task,
        conversationId: 'conv-1',
        nowMs: 2500
      })?.runId
    ).toBe('run-active-older')
  })

  it('ne réutilise pas un acquis produit par un autre modèle', () => {
    const saved: OrchestrationRunState = {
      ...state('run-claude', 1000, ['frame']),
      conversationId: 'conv-1',
      bindingOverride: { provider: 'claude', model: 'claude-sonnet' }
    }

    expect(
      pickResumeForTask([saved], {
        task: saved.task,
        conversationId: 'conv-1',
        nowMs: 1500,
        bindingOverride: { provider: 'codex', model: 'gpt-5.6-sol' }
      })
    ).toBeNull()
  })

  it('ne reutilise pas un acquis sans override si la topologie du run a change', () => {
    const binding = (provider: string, model: string) => ({ provider, model })
    const snapshot = (provider: string, model: string) => {
      const selected = binding(provider, model)
      return {
        roles: {
          orchestrator: selected,
          subagent: selected,
          judge: selected,
          scout: selected
        },
        phaseFanOut: { scout: [], frame: [], terrain: [] },
        judgeFanOut: []
      }
    }
    const saved: OrchestrationRunState = {
      ...state('run-claude-topology', 1000, ['frame']),
      conversationId: 'conv-1',
      runtimeSnapshot: snapshot('claude', 'claude-fable-5')
    }

    expect(
      pickResumeForTask([saved], {
        task: saved.task,
        conversationId: 'conv-1',
        nowMs: 1500,
        runtimeSnapshot: snapshot('codex', 'gpt-5.6-sol')
      })
    ).toBeNull()
  })
})

describe('admission de la reprise automatique au démarrage', () => {
  /**
   * Cote RELANCE, la topologie persistee est desormais EXERCEE et non plus relue :
   * relaunch-resumable-run.test.ts > « passe a runTask la topologie PERSISTEE du run, jamais celle
   * capturee au demarrage » distingue les deux topologies, ce qu'aucun `toContain` ne pouvait
   * faire. Reste ici la moitie qui vit dans `os.ts`, hors du module extrait.
   */
  it('persiste le snapshot avec l acquis a chaque phase terminee', async () => {
    const { os, donnees } = noyauReel()
    const runtimeSnapshot = os.captureOrchestrationRuntime()
    dependancesDuRun(os).onPhaseCompleted?.({
      runId: 'run-phase-1',
      task: 'ajoute un bouton',
      runtimeSnapshot,
      phaseOutputs: [{ phase: 'frame', text: 'livrable frame' }]
    })
    await checkpointsPoses(donnees)
    expect(loadOrchestrationStates(join(donnees, 'run-state'))[0]).toMatchObject({
      runId: 'run-phase-1',
      runtimeSnapshot,
      phaseOutputs: [{ phase: 'frame', text: 'livrable frame' }]
    })
  })

  const codex = { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'low' as const }
  /** Un run encore vivant, lancé avec `codex` ; `runtime` est ce que la carte de son tour affiche. */
  const rattacher = (runtime: unknown) =>
    jouerLaRepriseAuDemarrage(
      [
        {
          ...state('run-vivant', 1000, ['frame']),
          conversationId: 'conv-vivante',
          turnId: 'tour-origine',
          runtimeSnapshot: {
            roles: { orchestrator: codex, subagent: codex, judge: codex, scout: codex },
            phaseFanOut: { scout: [], frame: [], terrain: [] },
            judgeFanOut: []
          }
        }
      ],
      {
        action: 'rattacher',
        conversation: {
          messages: [{ role: 'assistant', turnId: 'tour-origine', runtime }]
        }
      }
    )

  it('fait aussi passer le rattachement vivant par une admission d’identité', async () => {
    const reconnu = await rattacher(codex)
    expect(reconnu.ouvrirUnTour.mock.calls[0]?.[0]).toMatchObject({
      turnId: 'tour-origine',
      runtime: codex,
      resumeExisting: true
    })
    expect(reconnu.gestes).toContain('tour ouvert ajoute un bouton')

    const autreModele = await rattacher({ provider: 'gemini', model: 'gemini-2.5-pro' })
    expect(autreModele.ouvrirUnTour.mock.calls[0]?.[0]).toMatchObject({
      turnId: 'tour-neuf',
      runtime: codex,
      resumeExisting: false
    })
    expect(autreModele.gestes).toContain('tour ouvert [Rattachement automatique] ajoute un bouton')
  })

  it('clôture le tour de rattachement inconnu avant d’ouvrir le tour de relance', async () => {
    const suite = (gestes: string[]): string[] =>
      gestes.filter((geste) => geste === 'tour clos' || geste.startsWith('relance'))
    const inconnu = await rattacher({ provider: 'gemini', model: 'gemini-2.5-pro' })
    expect(suite(inconnu.gestes)).toEqual(['tour clos', 'relance run-vivant'])
    // Le tour d'origine, lui, reste ouvert : c'est lui que la relance continue.
    expect(suite((await rattacher(codex)).gestes)).toEqual(['relance run-vivant'])
  })

  /**
   * LES TROIS GARDES QUI VIVAIENT ICI SONT PARTIS DANS relaunch-resumable-run.test.ts.
   *
   * Ils lisaient le TEXTE de `index.ts` — ordre des `indexOf`, `toContain('closeConvRun(')` — donc
   * ils prouvaient qu'une suite de caracteres etait presente, jamais qu'un effet se produisait. La
   * fonction gardee vit desormais dans son propre module et est APPELEE par ses tests :
   *  - « ne supprime le checkpoint qu apres le premier lifecycle admis » →
   *    « ne retire le checkpoint historique que si la relance a change d identite de run », qui
   *    exerce les DEUX branches de la comparaison au lieu de constater qu'elle est ecrite ;
   *  - « la reprise persiste sa trace dans le RUN.md » → « rattache le RUN.md AVANT de lancer
   *    runTask » + les deux tests succes/echec, qui verifient le chemin recu, les steps sauves et
   *    le statut de cloture ;
   *  - « repersiste un reglement tardif » → « repersiste un reglement tardif et rafraichit les
   *    vues », qui exige la diffusion reellement emise.
   * Chacun est accompagne d'un sabotage prouvant qu'il tombe quand l'effet disparait.
   */
})

/**
 * RATTACHEMENT. Un CLI détaché survit à la mort de l'app et continue d'écrire dans son journal.
 * Sans ces références persistées, l'app qui revient ne sait ni s'il vit encore, ni où lire ce qu'il
 * a produit pendant son absence — elle relance donc un travail déjà fait, ou attend un clic.
 */
describe('références d’agents — ce qui rend un run rattachable', () => {
  it('persiste provider, phase, état, jeton, pid, journal et offset à l’identique', () => {
    saveOrchestrationState(root, {
      runId: 'run-attach',
      task: 'longue tâche',
      phaseOutputs: [],
      agents: [
        {
          token: 'tok-1',
          provider: 'codex',
          phase: 'build',
          active: true,
          fanOut: false,
          reservationId: 'reservation-tok-1',
          pid: 4242,
          journalPath: 'C:/j/tok-1.stdout.jsonl',
          offset: 128
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const [relu] = loadOrchestrationStates(root)
    expect(relu.agents).toEqual([
      {
        token: 'tok-1',
        provider: 'codex',
        phase: 'build',
        active: true,
        fanOut: false,
        reservationId: 'reservation-tok-1',
        pid: 4242,
        journalPath: 'C:/j/tok-1.stdout.jsonl',
        offset: 128
      }
    ])
  })

  it('un run sans agent reste valide — tout run n’en lance pas', () => {
    saveOrchestrationState(root, {
      runId: 'run-sans-agent',
      task: 'tâche',
      phaseOutputs: [],
      startedAt: 1,
      updatedAt: 2
    })
    expect(loadOrchestrationStates(root)[0].agents).toBeUndefined()
  })
})

/**
 * LA PÉREMPTION DE 36 H DOIT TOMBER SUR UN RUN QUI ÉCHOUE À CHAQUE DÉMARRAGE (2026-11-05).
 *
 * Mesuré sur `run-49e50da90997-1` : `startedAt` = `updatedAt` = l'heure de la dernière
 * reprise ratée. L'écriture d'ouverture de chaque reprise (`orchestrator-run.ts`, avant la copie de
 * travail) datait le checkpoint de maintenant : refusée aussitôt, la reprise remettait l'horloge à
 * zéro, 33 démarrages de suite. L'entrée qui ferait échouer ces tests si la correction était fausse :
 * une reprise ouverte 20 h après la dernière activité, relue 37 h après elle.
 */
describe('dates d’un checkpoint : premier départ et dernière activité réelle', () => {
  const HEURE = 60 * 60 * 1000
  const T0 = 1_000_000_000
  const T1 = T0 + 2 * HEURE

  it('une reprise refusée aussitôt garde la date du checkpoint repris : la péremption finit par tomber', () => {
    const repris = { ...state('run-hante-1', T1, ['build']), startedAt: T0 }
    const dates = new DatesDesCheckpoints()
    dates.reprendre(repris)
    const ouverture = dates.pourEcriture('run-hante-1', T1 + 20 * HEURE)
    expect(ouverture).toEqual({ startedAt: T0, updatedAt: T1 })
    saveOrchestrationState(root, { ...repris, ...ouverture })
    expect(
      pickOrchestrationsToResume(loadOrchestrationStates(root), T1 + 37 * HEURE).map((s) => s.runId)
    ).toEqual([])
  })

  it('après l’ouverture, une écriture du run repris date de maintenant, départ inchangé', () => {
    const dates = new DatesDesCheckpoints()
    dates.reprendre({ runId: 'run-repris-1', startedAt: T0, updatedAt: T1 })
    dates.pourEcriture('run-repris-1', T1 + HEURE)
    expect(dates.pourEcriture('run-repris-1', T1 + 3 * HEURE)).toEqual({
      startedAt: T0,
      updatedAt: T1 + 3 * HEURE
    })
  })

  it('un run neuf garde son premier départ sur toutes ses écritures', () => {
    const dates = new DatesDesCheckpoints()
    expect(dates.pourEcriture('run-neuf-1', T0)).toEqual({ startedAt: T0, updatedAt: T0 })
    expect(dates.pourEcriture('run-neuf-1', T1)).toEqual({ startedAt: T0, updatedAt: T1 })
  })

  it('un run clos repart de son propre départ', () => {
    const dates = new DatesDesCheckpoints()
    dates.pourEcriture('run-clos-1', T0)
    dates.oublier('run-clos-1')
    expect(dates.pourEcriture('run-clos-1', T1)).toEqual({ startedAt: T1, updatedAt: T1 })
  })

  // Sans ce branchement, le noyau reviendrait à dater chaque écriture de maintenant.
  it('le noyau garde ces dates sur un run repris, et date de maintenant un run neuf', async () => {
    const { os, donnees } = noyauReel()
    const depart = Date.now() - 40 * HEURE
    const activite = Date.now() - 20 * HEURE
    const deps = dependancesDuRun(os)
    const phase = (runId: string): void =>
      deps.onPhaseCompleted?.({
        runId,
        task: 'ajoute un bouton',
        runtimeSnapshot: os.captureOrchestrationRuntime(),
        phaseOutputs: [{ phase: 'frame', text: 'livrable frame' }]
      })
    // Le premier geste du run repris est son écriture d'ouverture.
    const run = vi.spyOn(Orchestrator.prototype, 'run').mockImplementation(async () => {
      phase('run-repris-1')
      phase('run-neuf-1')
      return { result: '' } as never
    })
    const reprise = { runId: 'run-repris-1', startedAt: depart, updatedAt: activite }
    const avant = Date.now()
    const args = ['bonjour', ...Array(11).fill(undefined), reprise] as unknown
    await os.runTask(...(args as Parameters<typeof os.runTask>))
    await checkpointsPoses(donnees)
    expect(run).toHaveBeenCalledOnce()
    const ecrits = new Map(
      loadOrchestrationStates(join(donnees, 'run-state')).map((s) => [s.runId, s])
    )
    expect(ecrits.get('run-repris-1')).toMatchObject({ startedAt: depart, updatedAt: activite })
    expect(ecrits.get('run-neuf-1')!.startedAt).toBeGreaterThanOrEqual(avant)
  })
})
