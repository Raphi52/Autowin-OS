import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { materializeChatArtifact } from '../store/chat-artifact-store'
import {
  lireAutresPreuves,
  lireFichiersEcrits,
  lireTestsDuTerminal,
  type ChatTurnEvent
} from '../../shared/chat-turn'
import { guardAttachments } from '../ipc/ipc-guards'
import { evenementResultatDurable } from './durable-result-event'

/** Le fil, le journal et l'écran doivent tous désigner le même fichier conservé. */
export function conserverArtefact(
  event: PilotEvent,
  conversationId: string | undefined,
  turnId: string
): PilotEvent {
  if (!conversationId || event.kind !== 'artifact' || !event.artifact) return event
  try {
    return { ...event, artifact: materializeChatArtifact(event.artifact, conversationId, turnId) }
  } catch (error) {
    return {
      kind: 'error',
      text: error instanceof Error ? error.message : 'Conservation de l’artefact impossible',
      iteration: event.iteration,
      at: event.at
    }
  }
}

export function preuveDuTerminal(event: PilotEvent): ChatTurnEvent | undefined {
  if (event.kind === 'tests-du-terminal') {
    const tests = lireTestsDuTerminal(event.data)
    const autresPreuves = lireAutresPreuves(event.autresPreuves)
    if (tests.length || autresPreuves)
      return {
        kind: 'tests-du-terminal',
        tests,
        at: event.at,
        ...(autresPreuves ? { autresPreuves } : {})
      }
  }
  if (event.kind === 'fichiers-ecrits') {
    const chemins = lireFichiersEcrits(event.data)
    // Une liste vide signifie qu'aucun fichier n'a changé. Une absence reste inconnue.
    if (chemins) return { kind: 'fichiers-ecrits', chemins }
  }
  return undefined
}

export function resultatAvecPieces(event: PilotEvent, identifiantParDefaut: string): ChatTurnEvent {
  return evenementResultatDurable(
    event,
    identifiantParDefaut,
    event.attachments?.length ? guardAttachments(event.attachments) : undefined
  )
}

/** Les pièces brutes ne servent qu'à la reprise. La copie du journal les garde. */
export function sansPiecesDeReprise(event: ChatTurnEvent): ChatTurnEvent {
  if (event.kind !== 'result' || !event.attachments?.length) return event
  const copie = { ...event }
  delete copie.attachments
  return copie
}
