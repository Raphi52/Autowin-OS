/**
 * UN VRAI TOUR DE CHAT, modèle simulé.
 *
 * Le fil, le journal, les dépenses, la trace et la diffusion passent par le même code que dans l'app ;
 * seuls le pilote (`chat`) et les sorties annexes sont remplacés. Un test qui s'en sert juge ce que le
 * tour FAIT, et ne rougit donc pas quand son code est réécrit sans changer d'effet.
 */
import './electron-simule.test-helpers'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi, type Mock } from 'vitest'
import type { TraceEventV1 } from '../activity/trace-event'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { emitToLiveWindows } from '../app/renderer-emit'
import { CostAggregator } from '../dashboards/cost'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { ExecutionUsageSnapshot } from '../orchestration/execution-supervisor'
import * as journal from '../runs/turn-journal'
import { ConversationStore } from '../store/conversations'
import { ActiveChatTurns } from './active-chat-turns'
import { createRunPilotChat, type RunPilotChatDeps } from './run-pilot-chat'

vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: vi.fn() }))
vi.mock('../store/journal-saisie', () => ({ rattacherSaisieAuTour: vi.fn() }))
vi.mock('../scout/scout-memoire', () => ({ noterChoixScout: vi.fn() }))

type Emettre = (evenement: PilotEvent) => void

/** Les arguments que le tour remet à `AgentPilot.chat`, nommés une fois pour toutes. */
export function argumentsDuPilote(appel: unknown[]): {
  messages: Array<Record<string, unknown>>
  maxIterations: number
  signal: AbortSignal
} {
  return {
    messages: appel[0] as Array<Record<string, unknown>>,
    maxIterations: appel[3] as number,
    signal: appel[5] as AbortSignal
  }
}

interface BancDuTour {
  lancer: ReturnType<typeof createRunPilotChat>
  /** Le pilote simulé : ce qu'il reçoit, et ce qu'il émet. */
  chat: Mock<(...appel: unknown[]) => Promise<void>>
  exec: Mock<(...appel: unknown[]) => Promise<{ ok: boolean; data: object }>>
  append: Mock<(evenement: TraceEventV1) => void>
  broadcast: Mock
  conversations: ConversationStore
  cost: CostAggregator
  fil: string
  pendingDirectives: Map<string, string[]>
  traces: TraceEventV1[]
  /** Le superviseur règle une dépense arrivée après la réponse. */
  reglerApresCoup(usage: ExecutionUsageSnapshot): void
  /** Un tour ordinaire : une demande, puis les évènements que rendrait le modèle. */
  jouer(
    demande: string,
    evenements?: PilotEvent[]
  ): ReturnType<ReturnType<typeof createRunPilotChat>>
  /** Ce que la fenêtre a reçu en direct, dans l'ordre. */
  diffuses(): Array<PilotEvent & { turnId: string }>
}

export function bancDuTour({
  isolee = false,
  usageSupervise = () => undefined
}: { isolee?: boolean; usageSupervise?: () => unknown } = {}): BancDuTour {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-tour-de-chat-'))
  let instant = 1000
  const conversations = new ConversationStore(() => instant++)
  const fil = conversations.create({ title: 'Banc', provider: 'claude' }).id
  const cost = new CostAggregator(100)
  const traces: TraceEventV1[] = []
  const append = vi.fn((evenement: TraceEventV1): void => void traces.push(evenement))
  const exec = vi.fn(async (..._appel: unknown[]) => ({ ok: true, data: {} }))
  const broadcast = vi.fn()
  const pendingDirectives = new Map<string, string[]>()
  let reglerApresCoup: (usage: ExecutionUsageSnapshot) => void
  const chat = vi.fn(async (...appel: unknown[]): Promise<void> => {
    ;(appel[1] as Emettre)({ kind: 'done', text: 'Fini.' })
  })
  vi.mocked(emitToLiveWindows).mockClear()
  const lancer = createRunPilotChat({
    os: {
      waitUntilReady: async () => {},
      roles: {
        getBinding: () => ({ provider: 'claude', model: 'modele-test' }),
        getCatalog: () => []
      },
      conversations,
      cost,
      executionSupervisor: { currentSignal: () => undefined, currentSnapshot: usageSupervise },
      runChatTurn: async (
        _texte: string,
        _signal: AbortSignal,
        faire: () => unknown,
        regler: (usage: ExecutionUsageSnapshot) => void
      ) => {
        reglerApresCoup = regler
        return faire()
      }
    },
    pilot: { chat },
    bus: { catalog: () => [], snapshot: () => ({}), snapshotForPrompt: async () => ({}), exec },
    activeChatTurns: new ActiveChatTurns(),
    causalTrace: {
      preparerEcriture: vi.fn(),
      nextSequence: () => traces.length,
      readConversationBestEffort: () => traces,
      append
    },
    scheduledTasks: { reconcileUsageForTurn: () => undefined },
    pendingDirectives,
    turnJournalRoot: racine,
    isolatedTestInstance: isolee,
    broadcast,
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: vi.fn(),
    watchdogEngine: () => undefined
  } as unknown as RunPilotChatDeps)
  onTestFinished(async () => {
    await journal.attendreEcrituresJournal()
    supprimerArbre(racine)
  })
  return {
    lancer,
    chat,
    exec,
    append,
    broadcast,
    conversations,
    cost,
    fil,
    pendingDirectives,
    traces,
    reglerApresCoup: (usage: ExecutionUsageSnapshot) => reglerApresCoup(usage),
    jouer(demande, evenements = [{ kind: 'done', text: 'Fini.' }]) {
      chat.mockImplementationOnce(async (...appel) => {
        for (const evenement of evenements) (appel[1] as Emettre)(evenement)
      })
      return lancer(undefined, [{ role: 'user', content: demande }], fil)
    },
    diffuses: () =>
      vi
        .mocked(emitToLiveWindows)
        .mock.calls.filter((appel) => appel[1] === 'pilot:event')
        .map((appel) => appel[2] as PilotEvent & { turnId: string })
  }
}
