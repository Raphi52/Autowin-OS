import type { ChatTurnRuntime } from './chat-turn'

// Avant 07b97c8b8, même les tours ouverts dans le chat n'avaient pas cette marque.
const DEBUT_MARQUE_CHAT = Date.parse('2026-11-02T01:54:21+01:00')

type MessageDuFil = {
  role: string
  ts?: number
  messageId?: string
  parentMessageId?: string
  runtime?: ChatTurnRuntime
}

/** Un texte libre de chat_send ne se reconnaît qu'à la réponse liée par beginTurn.
 * Un avis ou une orientation intercalés ne changent pas le parent de cette réponse. */
export function demandesHorsChat(messages: readonly MessageDuFil[]): Set<string> {
  const ids = new Set<string>()
  const anciens = new Set<string>()
  for (const m of messages) {
    if (m.role === 'user' && m.messageId && m.ts !== undefined && m.ts < DEBUT_MARQUE_CHAT)
      anciens.add(m.messageId)
    if (m.role !== 'assistant' || !m.parentMessageId || !m.runtime) continue
    if (m.runtime.ouvertDepuisLeChat) continue
    if (m.ts === undefined ? anciens.has(m.parentMessageId) : m.ts < DEBUT_MARQUE_CHAT) continue
    ids.add(m.parentMessageId)
  }
  return ids
}
