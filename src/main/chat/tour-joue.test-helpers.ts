import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import type { TraceEventV1 } from '../activity/trace-event'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import * as journal from '../runs/turn-journal'
import { ConversationStore } from '../store/conversations'
import { ActiveChatTurns } from './active-chat-turns'
import { createRunPilotChat, type RunPilotChatDeps } from './run-pilot-chat'

/**
 * UN TOUR DE CHAT JOUÉ DE BOUT EN BOUT : seuls le modèle et les sorties vers l'interface sont simulés.
 * Le fil, son journal et sa trace passent par le même chemin que dans l'app.
 */
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: {
    getPath: () => '',
    getAppPath: () => '',
    isPackaged: false,
    getVersion: () => '0.0.0',
    on: () => undefined
  }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: vi.fn() }))
vi.mock('../activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../activity/conv-activity')>()),
  appendConvActivity: vi.fn()
}))
vi.mock('../store/journal-saisie', () => ({ rattacherSaisieAuTour: vi.fn() }))
vi.mock('../scout/scout-memoire', () => ({ noterChoixScout: vi.fn() }))
vi.mock('../conversations/orientations-en-cours-app', () => ({ solderOrientationsDuFil: () => [] }))

type PreparationDuFil = (conversations: ConversationStore, id: string) => void

/** Joue un tour où le pilote émet `evenements`, et rend l'ordre des gestes faits sur la trace. */
export async function jouerUnTour(
  evenements: PilotEvent[],
  enPlus: Partial<RunPilotChatDeps> = {},
  demande = 'Bonjour',
  preparerLeFil: PreparationDuFil = () => undefined
): Promise<{ id: string; ok: boolean; trace: string[] }> {
  const racine = mkdtempSync(join(tmpdir(), 'tour-joue-'))
  const conversations = new ConversationStore(() => 1234)
  const { id } = conversations.create({ title: 'Tour', provider: 'codex' })
  preparerLeFil(conversations, id)
  const trace: string[] = []
  const ecrits: TraceEventV1[] = []
  try {
    const lancer = createRunPilotChat({
      os: {
        waitUntilReady: async () => {},
        roles: { getBinding: () => ({ provider: 'codex', model: 'test' }) },
        conversations,
        executionSupervisor: { currentSignal: () => undefined, currentSnapshot: () => undefined },
        runChatTurn: (_texte: string, _signal: AbortSignal, faire: () => unknown) => faire()
      },
      pilot: {
        chat: async (_historique: unknown, emettre: (e: PilotEvent) => void) =>
          evenements.forEach((evenement) => emettre(evenement))
      },
      bus: { catalog: () => [] },
      activeChatTurns: new ActiveChatTurns(),
      causalTrace: {
        preparerEcriture: async (fil: string) => void trace.push(`préparer ${fil}`),
        nextSequence: (fil: string) => {
          trace.push(`numéroter ${fil}`)
          return ecrits.length
        },
        readConversationBestEffort: () => ecrits,
        append: (evenement: TraceEventV1) => {
          trace.push(`écrire ${evenement.conversationId}`)
          ecrits.push(evenement)
        }
      },
      pendingDirectives: new Map(),
      turnJournalRoot: racine,
      isolatedTestInstance: false,
      broadcast: () => undefined,
      drainPendingDirectives: () => [],
      notifyWatchdogWorkflowIncident: () => undefined,
      watchdogEngine: () => undefined,
      ...enPlus
    } as unknown as RunPilotChatDeps)
    // L'interface n'envoie que le rôle et le texte de chaque message.
    const envoyes = conversations.messagesOf(id).map(({ role, content }) => ({ role, content }))
    const issue = await lancer(undefined, [...envoyes, { role: 'user', content: demande }], id)
    await journal.attendreEcrituresJournal()
    journal.flushTurnJournal(racine, id, issue.turnId)
    return { id, ok: issue.ok, trace }
  } finally {
    supprimerArbre(racine)
  }
}

/** Joue un tour sur `demande` et rend les arguments que le pilote a reçus. */
export async function argumentsDuPilote(
  demande: string,
  preparerLeFil?: PreparationDuFil
): Promise<unknown[]> {
  const chat = vi.fn(async (...recus: unknown[]) => {
    ;(recus[1] as (evenement: PilotEvent) => void)({ kind: 'done', text: 'Fini.' } as PilotEvent)
  })
  const pilot = { chat } as unknown as RunPilotChatDeps['pilot']
  await jouerUnTour([], { pilot }, demande, preparerLeFil)
  if (chat.mock.calls.length !== 1) throw new Error(`${chat.mock.calls.length} appel(s) au pilote`)
  return chat.mock.calls[0]
}
