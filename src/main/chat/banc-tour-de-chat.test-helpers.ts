import { vi } from 'vitest'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import type { RoleBinding } from '../profil/roles'
import { ConversationStore } from '../store/conversations'
import * as journal from '../runs/turn-journal'
import { ActiveChatTurns } from './active-chat-turns'
import {
  createRunPilotChat,
  type DirectChatRecovery,
  type RunPilotChatDeps
} from './run-pilot-chat'

/**
 * UN TOUR DE CHAT JOUÉ PAR LE VRAI CODE : fil, journal et reprise sont réels, seul le modèle est un double.
 * Le test qui s'en sert double `electron`, `../app/renderer-emit` et `../activity/conv-activity`.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- le type rendu est celui des doubles, déduit
export function bancTourDeChat(racine: string, roles: Record<string, unknown> = {}) {
  const conversations = new ConversationStore(() => 1234)
  const { id: fil } = conversations.create({ title: 'Banc', provider: 'codex' })
  const actifs = new ActiveChatTurns()
  const modele = vi.fn()
  const traces: unknown[] = []
  const lancer = createRunPilotChat({
    os: {
      waitUntilReady: async () => {},
      roles: { getBinding: () => ({ provider: 'codex', model: 'modele-du-role' }), ...roles },
      conversations,
      executionSupervisor: { currentSignal: () => undefined, currentSnapshot: () => undefined },
      runChatTurn: (_texte: string, _signal: AbortSignal, faire: () => unknown) => faire()
    },
    pilot: { chat: modele },
    bus: { catalog: () => [] },
    activeChatTurns: actifs,
    causalTrace: {
      preparerEcriture: () => undefined,
      nextSequence: () => traces.length,
      readConversationBestEffort: () => traces,
      append: (trace: unknown) => traces.push(trace)
    },
    pendingDirectives: new Map(),
    turnJournalRoot: racine,
    isolatedTestInstance: false,
    broadcast: () => undefined,
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: () => undefined,
    watchdogEngine: () => ({ notifyAppEvent: async () => {} })
  } as unknown as RunPilotChatDeps)

  /** Joue un tour ; `appel` est ce que fait le modèle, avec tous les arguments qu'il a reçus. */
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- le type rendu est celui des doubles, déduit
  async function jouer(
    demande: string,
    appel: (emettre: (evenement: PilotEvent) => void, recus: unknown[]) => void = () => undefined,
    options: { impose?: RoleBinding; reprise?: DirectChatRecovery } = {}
  ) {
    modele.mockImplementationOnce(async (...recus: unknown[]) =>
      appel(recus[1] as (evenement: PilotEvent) => void, recus)
    )
    const resultat = await lancer(
      undefined,
      [{ role: 'user', content: demande }],
      fil,
      options.impose,
      options.reprise
    )
    await journal.attendreEcrituresJournal()
    /** Le journal du tour, tel qu'un redémarrage le relirait. */
    const lignes = (): ReturnType<typeof journal.readTurnJournal> => {
      journal.flushTurnJournal(racine, fil, resultat.turnId)
      return journal.readTurnJournal(racine, fil, resultat.turnId)
    }
    return { resultat, lignes }
  }
  return { fil, actifs, conversations, jouer }
}
