/** État de la réponse, reconstitué du disque ou complété événement par événement. */
import {
  lireAutresPreuves,
  lireFichiersEcrits,
  lireTestsDuTerminal,
  reduceChatTurn,
  bornerJournalDActions,
  bornerLigneDAction,
  cibleEntiereDe,
  statutComplet,
  type ChatTurnEvent,
  type ChatTurnStatus
} from '../../../shared/chat-turn'
import { estLigneDAttente } from '../../../shared/attente-du-tour'
import { relireBlocsCodex } from '../../../shared/decodage-image-codex'
import { lireRecommandation } from '../../../shared/recommandation'
import {
  AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX,
  authoritativeOrchestrationClosureSpan,
  hasAuthoritativeDeliveredClosingBlock,
  isAuthoritativeOrchestrationClosureLine,
  isDeliveredOrchestrationOutcome,
  markdownCodeLineProtection,
  ORCHESTRATION_ALREADY_ISSUED_REFUSAL,
  reconcileClosedOrchestrationTextParts,
  removeAuthoritativeDeliveredClosingBlock,
  rewriteUnprotectedMarkdownLines,
  type OrchestrationOutcome
} from '../../../shared/orchestration-outcome'
import { langueCourante } from '../langue'
import { traduireChatFil } from '../textes-ecrans/chat-fil'
import type {
  AssistantPilotEvent,
  ChatPart,
  HydratedAssistantMessage,
  StoredAssistantMessage
} from './chat-view-types'

/**
 * Réconcilie l'état DÉRIVÉ des actions d'un tour terminé : une action sans résultat n'est pas
 * « en cours », elle est INTERROMPUE (le tour est clos, son issue ne viendra jamais). Sans ça,
 * l'indicateur « N action en cours » restait collé indéfiniment — y compris après un redémarrage.
 */
export function settleUnresolvedActions(parts: ChatPart[]): ChatPart[] {
  let changed = false
  const settled = parts.map((part) => {
    if (part.kind !== 'action' || part.ok !== undefined || part.interrupted) return part
    changed = true
    return { ...part, interrupted: true }
  })
  return changed ? settled : parts
}

/**
 * Impose l'invariant « un tour `done` n'a plus rien en cours » sur un message VIVANT.
 *
 * `hydrateStoredAssistant` le faisait deja a la relecture disque, mais pas la session vivante : les
 * trois sites qui closent un tour (annule, echoue, termine) posaient `done = true` en laissant les
 * actions sans resultat. Consequences constatees le 2026-07-30 : l'indicateur « N action en cours »
 * restait colle, et le bouton « Reprendre » n'apparaissait qu'apres un REDEMARRAGE de l'app — alors
 * que c'est precisement le moment ou l'on veut relancer.
 *
 * Rend le message TEL QUEL quand rien ne change : `patchLast` ecrit dans un etat React, une nouvelle
 * reference a chaque passe declencherait des rendus inutiles.
 */
export function settleIfDone(message: HydratedAssistantMessage): HydratedAssistantMessage {
  if (!message.done) return message
  const parts = settleUnresolvedActions(message.parts)
  return parts === message.parts ? message : { ...message, parts }
}

function duplicateAuthoritativeClosureIndex(line: string): number | undefined {
  let searchFrom = AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX.length
  while (searchFrom < line.length) {
    const index = line.indexOf(AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX, searchFrom)
    if (index < 0) return undefined
    const before = line[index - 1]
    const suffix = line.slice(index + AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX.length)
    if (/\s/u.test(before) && (suffix === '' || /^\s*[.;]/u.test(suffix))) return index
    searchFrom = index + AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX.length
  }
  return undefined
}

function withoutPersistedAuthoritativeClosure(line: string): string | undefined {
  let reconciled = line
  let changed = false
  for (;;) {
    const closure = authoritativeOrchestrationClosureSpan(reconciled)
    if (!closure) break
    const leadingDecorationOnly = isAuthoritativeOrchestrationClosureLine(reconciled)
    const before = (leadingDecorationOnly ? '' : reconciled.slice(0, closure.start))
      .replace(/\s*[,;:|·/—-]\s*$/u, '')
      .trimEnd()
    const after = reconciled
      .slice(closure.end)
      .replace(/^\s*(?:(?:\*\*|__|~~|\*|_)\s*)+/u, '')
      .replace(/^\s*[,;:|·/—-]\s*/u, '')
      .trimStart()
    reconciled = [before, after].filter(Boolean).join(' ')
    changed = true
  }
  if (!changed) return line
  const useful = reconciled.trim()
  return useful && !/^(?:\*\*|__|~~|\*|_)$/u.test(useful) ? useful : undefined
}

/** Le contexte Markdown traverse les actions. Une clôture citée dans du code reste du texte. */
function reviserTextes(
  parts: ChatPart[],
  textes: string[],
  reviserLigne: (ligne: string) => string | undefined,
  retirerBloc = false
): ChatPart[] {
  const protections = markdownCodeLineProtection(textes)
  let rang = 0
  let change = false
  const resultat = parts.flatMap((part): ChatPart[] => {
    if (part.kind !== 'text') return [part]
    const ligne = rewriteUnprotectedMarkdownLines(
      textes[rang] ?? part.text,
      protections[rang],
      reviserLigne
    )
    rang++
    const text = retirerBloc ? removeAuthoritativeDeliveredClosingBlock(ligne) : ligne
    if (text === part.text) return [part]
    change = true
    return text ? [{ ...part, text }] : []
  })
  return change ? resultat : parts
}

function textesDuTour(parts: ChatPart[]): string[] {
  return parts.flatMap((part) => (part.kind === 'text' ? [part.text] : []))
}

function removePersistedAuthoritativeClosures(parts: ChatPart[]): ChatPart[] {
  return reviserTextes(parts, textesDuTour(parts), withoutPersistedAuthoritativeClosure, true)
}

function clotureUnique(parts: ChatPart[], textes: string[], blocPresent: boolean): ChatPart[] {
  // Le bloc de clôture complet l'emporte sur toute ancienne phrase de synthèse.
  let clotureVue = blocPresent
  const resultat = reviserTextes(parts, textes, (ligne) => {
    if (!isAuthoritativeOrchestrationClosureLine(ligne)) return ligne
    if (clotureVue) return undefined
    clotureVue = true
    const doublon = duplicateAuthoritativeClosureIndex(ligne)
    return doublon === undefined ? ligne : ligne.slice(0, doublon).trimEnd() || undefined
  })
  if (clotureVue) return resultat
  return [
    ...resultat,
    {
      kind: 'text',
      text: 'Clôture Autowin : gate validé, RUN fermé green ; publication terminée.'
    }
  ]
}

function clotureDuTravail(parts: ChatPart[]): ChatPart[] {
  const actionIndex = parts.findLastIndex(
    (part) =>
      part.kind === 'action' &&
      part.name === 'orchestrate' &&
      !(part.ok === false && part.data === ORCHESTRATION_ALREADY_ISSUED_REFUSAL)
  )
  const action = parts[actionIndex]
  if (action?.kind !== 'action') return parts
  if (action.ok !== true || !action.data || typeof action.data !== 'object') {
    return removePersistedAuthoritativeClosures(parts)
  }

  const outcome = action.data as OrchestrationOutcome
  if (!isDeliveredOrchestrationOutcome(outcome)) return removePersistedAuthoritativeClosures(parts)

  // La correction des anciens rapports retire « Recommandé » et son paragraphe.
  // Une réponse avec sa propre fin ou ses suggestions doit rester celle que lit le mode auto.
  // Lire tout le tour : une citation peut traverser plusieurs actions.
  const textes = textesDuTour(parts)
  const lecture = lireRecommandation(textes.join('\n'))
  if (lecture.finExplicite || !lecture.formatHistorique) return parts
  const debut = parts.slice(0, actionIndex).filter((part) => part.kind === 'text').length
  const blocPresent = textes.some(
    (texte, i) => i >= debut && hasAuthoritativeDeliveredClosingBlock(texte)
  )
  const corriges = blocPresent
    ? textes
    : reconcileClosedOrchestrationTextParts(textes, outcome, debut)
  return clotureUnique(parts, corriges, blocPresent)
}

/** La clôture est identique à la réception du dernier événement et à la réouverture. */
function partiesDuTour(parts: ChatPart[], status: ChatTurnStatus): ChatPart[] {
  if (status === 'streaming') return parts
  const terminees = settleUnresolvedActions(parts)
  return status === 'completed'
    ? clotureDuTravail(terminees)
    : removePersistedAuthoritativeClosures(terminees)
}

function partiesRelues(message: StoredAssistantMessage): ChatPart[] {
  // Un tableau explicitement vide interdit le repli sur le contenu enrichi d'anciens fils.
  const parts =
    message.parts?.map((part) => ({ ...part })) ??
    (message.content ? [{ kind: 'text' as const, text: message.content }] : [])
  return parts
}

function activiteConservee(message: StoredAssistantMessage): Partial<HydratedAssistantMessage> {
  const { reasoning, lookDecode, actionsLog } = relireBlocsCodex(message)
  const testsDuTerminal = lireTestsDuTerminal(message.testsDuTerminal)
  const fichiersEcrits = lireFichiersEcrits(message.fichiersEcrits)
  const autresPreuves = lireAutresPreuves(message.autresPreuves)
  return {
    ...(reasoning ? { reasoning } : {}),
    ...(lookDecode ? { lookDecode } : {}),
    ...(actionsLog?.length
      ? { providerStatusLog: actionsLog, providerStatus: actionsLog.at(-1)! }
      : {}),
    ...(typeof message.reasoningMs === 'number' ? { reasoningMs: message.reasoningMs } : {}),
    ...(testsDuTerminal.length > 0 ? { testsDuTerminal } : {}),
    ...(fichiersEcrits ? { fichiersEcrits } : {}),
    ...(autresPreuves ? { autresPreuves } : {}),
    ...(message.reponsesRemplacees?.length
      ? { reponsesRemplacees: message.reponsesRemplacees }
      : {})
  }
}

export function hydrateStoredAssistant(message: StoredAssistantMessage): HydratedAssistantMessage {
  const status = message.status ?? (message.error ? 'failed' : 'completed')
  return {
    role: 'assistant',
    status,
    done: status !== 'streaming',
    parts: partiesDuTour(partiesRelues(message), status),
    ...(message.runtime?.tentativeCouncil && {
      tentativeCouncil: message.runtime.tentativeCouncil
    }),
    ...(message.turnId ? { turnId: message.turnId } : {}),
    // Un tour copié appartient toujours au journal du fil d'origine.
    ...(message.turnConversationId ? { turnConversationId: message.turnConversationId } : {}),
    ...(message.error ? { error: message.error } : {}),
    ...(typeof message.ts === 'number' ? { debutDuTour: message.ts } : {}),
    ...(message.repriseDuChantier ? { repriseDuChantier: message.repriseDuChantier } : {}),
    ...activiteConservee(message)
  }
}

/** Les anciens événements sans identifiant de résultat visent la dernière commande encore ouverte. */
function identifiantDuResultat(parts: ChatPart[], nom: string): string {
  const ouverte = parts.findLast(
    (part) => part.kind === 'action' && part.name === nom && part.ok === undefined
  )
  return (ouverte?.kind === 'action' ? ouverte.actionId : undefined) ?? `action:${parts.length}`
}

function evenementDAction(
  event: AssistantPilotEvent,
  parts: ChatPart[]
): ChatTurnEvent | undefined {
  const { kind, name, actionId, text } = event
  if (kind === 'command' && name) {
    return {
      kind,
      name,
      actionId: actionId ?? `action:${parts.length}`,
      args: event.args,
      ...heureDeReception(event)
    }
  }
  if (kind === 'result' && name) {
    return {
      kind,
      name,
      actionId: actionId ?? identifiantDuResultat(parts, name),
      ok: event.ok,
      data: event.data
    }
  }
  if (kind === 'action-progress' && actionId && text) return { kind: 'progress', actionId, text }
  if (kind === 'artifact' && event.artifact) return { kind, artifact: event.artifact }
  return undefined
}

function heureDeReception({ at }: AssistantPilotEvent): { at?: number } {
  return typeof at === 'number' ? { at } : {}
}

function evenementDeTexte(event: AssistantPilotEvent): ChatTurnEvent | undefined {
  const { kind, text, streamId } = event
  if (kind === 'stream-reset' && streamId) {
    return {
      kind,
      streamId,
      ...(event.conclusionSeule ? { conclusionSeule: true as const } : {}),
      ...(event.remplacee ? { remplacee: true as const } : {})
    }
  }
  if (!text) return undefined
  if (kind === 'reasoning' || kind === 'look-decode') return { kind, text }
  if (kind === 'delta' && streamId) return { kind, streamId, text, ...heureDeReception(event) }
  if (kind === 'think') {
    return {
      kind: 'delta',
      streamId: `fallback:${event.iteration ?? 0}`,
      text,
      ...heureDeReception(event)
    }
  }
  return undefined
}

function evenementDuTour(event: AssistantPilotEvent, parts: ChatPart[]): ChatTurnEvent | undefined {
  switch (event.kind) {
    case 'done':
      return { kind: 'done' }
    case 'error':
      return {
        kind: 'failed',
        error: event.text ?? traduireChatFil('modele.erreurInconnue', langueCourante())
      }
    case 'cancellation':
      return { kind: 'cancelled' }
    case 'tests-du-terminal':
      return {
        kind: event.kind,
        tests: lireTestsDuTerminal(event.data),
        ...(event.autresPreuves ? { autresPreuves: event.autresPreuves } : {}),
        ...heureDeReception(event)
      }
    case 'fichiers-ecrits': {
      const chemins = lireFichiersEcrits(event.data)
      return chemins ? { kind: event.kind, chemins } : undefined
    }
    default:
      return evenementDeTexte(event) ?? evenementDAction(event, parts)
  }
}

function journalDuPilote(
  message: HydratedAssistantMessage,
  texte: string,
  data: unknown
): string[] {
  // L'en-tête garde le texte court. Le journal conserve la commande entière sans répéter les battements.
  if (estLigneDAttente(texte)) return message.providerStatusLog ?? []
  const ligne = bornerLigneDAction(statutComplet(texte, cibleEntiereDe(data)))
  const journal = message.providerStatusLog ?? []
  return bornerJournalDActions(journal.at(-1) === ligne ? journal : [...journal, ligne])
}

function reduireEvenementDuPilote(
  message: HydratedAssistantMessage,
  event: AssistantPilotEvent
): HydratedAssistantMessage {
  const turnId = message.turnId ?? event.turnId ?? 'pending'
  if (event.kind === 'provider-status' && event.text) {
    return {
      ...message,
      // L'attente d'avant le tour n'a pas d'identifiant : un faux ferait ignorer toute la réponse.
      turnId: message.turnId ?? event.turnId,
      providerStatus: event.text,
      providerStatusLog: journalDuPilote(message, event.text, event.data)
    }
  }
  if (event.kind === 'apercu' && event.text)
    return { ...message, turnId, apercu: (message.apercu ?? '') + event.text }

  const evenement = evenementDuTour(event, message.parts)
  if (!evenement) return message
  // Le même réducteur alimente le disque et la vue, y compris pour le raisonnement et les preuves.
  const courant = { ...message, turnId }
  const suivant = reduceChatTurn(courant, evenement)
  if (suivant === courant) return message
  const done = suivant.status !== 'streaming'
  const resultat: HydratedAssistantMessage = {
    ...message,
    ...suivant,
    done,
    parts: partiesDuTour(suivant.parts, suivant.status)
  }
  if (event.kind === 'done' && typeof event.usage?.costUsd === 'number')
    resultat.coutUsd = event.usage.costUsd
  // Object.assign doit aussi effacer l'aperçu dès l'arrivée de sa réponse.
  if (message.apercu !== undefined) {
    if (done) resultat.apercu = undefined
    else if (evenement.kind === 'delta')
      resultat.apercu = apercuApresLaReponse(message.apercu, evenement.text)
  }
  return resultat
}

/**
 * Ce qui reste de l'aperçu quand un texte de réponse arrive. Seule SA réponse l'efface : celle qui
 * commence comme lui (tout, ou le début s'il a déjà pris de l'avance). Un AUTRE texte — la ligne de
 * compréhension que l'app calcule en parallèle du modèle (`lectures-du-tour.ts`) — le laisse
 * intact : l'effacer retirait de la page en cours le texte déjà reçu.
 */
function apercuApresLaReponse(apercu: string, recu: string): string | undefined {
  const deja = apercu.trimStart()
  const reponse = recu.trimStart()
  if (reponse.startsWith(deja)) return undefined
  if (deja.startsWith(reponse)) return deja.slice(reponse.length) || undefined
  return apercu
}

/** Un événement étranger ne peut pas non plus fixer le début du rail. */
export function reduceAssistantPilotEvent(
  message: HydratedAssistantMessage,
  event: AssistantPilotEvent
): HydratedAssistantMessage {
  if (message.done && !message.turnId) return message
  if (message.turnId && event.turnId && message.turnId !== event.turnId) return message
  const suivant = reduireEvenementDuPilote(message, event)
  if (message.debutDuTour !== undefined || message.done || typeof event.at !== 'number')
    return suivant
  return { ...suivant, debutDuTour: event.at }
}

/** La bulle reste la même pour les lecteurs du fil, y compris entre deux événements du lot. */
export function fondreLotDEvenementsPilote(
  message: HydratedAssistantMessage,
  events: AssistantPilotEvent[]
): void {
  for (const event of events) Object.assign(message, reduceAssistantPilotEvent(message, event))
}
