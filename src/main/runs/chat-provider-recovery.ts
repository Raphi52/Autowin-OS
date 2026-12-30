import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { CommandeDuTour, TourCoupe } from '../agent-pilot/appel-coupe'
import { masquerSortie } from '../providers/sortie-masquee'
import type { Attachment, SendResult } from '../providers/types'
import { guardAttachments } from '../ipc/ipc-guards'
import { decodeRoleBinding, nonEmptyString } from '../profil/role-store'
import { isReasoningEffort, type RoleBinding } from '../profil/roles'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import type { SilenceDuModele } from '../attentes/relancer-modele'
import {
  attacherEvidenceALErreur,
  evidenceDeLErreur
} from '../providers/evidence-portee-par-erreur'
import {
  recoverDetachedProviderResult,
  recoverDetachedQuotaRefusal,
  recoverDetachedSilence
} from './run-reattach'
import { survivableExitCode, survivableExitCodeAsync } from './stdout-journal'
import {
  isTurnFinished,
  listUnfinishedTurnsAsync,
  readTurnJournal,
  readTurnJournalByIdAsync,
  turnJournalPath,
  type TurnJournalEvent
} from './turn-journal'

/** Apres le plafond reel des appels directs (40 min), un journal muet sans recu est orphelin. */
const MAX_UNCERTIFIED_CHAT_RECOVERY_AGE_MS = REGLAGES_ATTENTES.repriseSansRecuMs

function providerJournalActivityAt(path: string, fallback: number): number {
  try {
    return Math.max(fallback, statSync(path).mtimeMs)
  } catch {
    return fallback
  }
}

/** Version non bloquante de `providerJournalActivityAt`, pour la boucle d'attente. */
async function providerJournalActivityAtAsync(path: string, fallback: number): Promise<number> {
  try {
    return Math.max(fallback, (await stat(path)).mtimeMs)
  } catch {
    return fallback
  }
}

export type RecoverableChatProviderExit =
  { kind: 'exit'; exitCode: number } | { kind: 'stale' } | { kind: 'aborted' }

/**
 * Attend un recu terminal tant que le journal progresse. La borne d'inactivite reste dans la boucle :
 * un appel recent au demarrage mais dont le producteur est mort ne peut donc pas bloquer le chat a vie.
 */
export async function waitForRecoverableChatProviderExit(
  journalPath: string,
  options: {
    signal: AbortSignal
    fallbackActivityAt?: number
    maxInactivityMs?: number
    pollMs?: number
    now?: () => number
    activityAt?: (path: string, fallback: number) => number | Promise<number>
    readExitCode?: (path: string) => number | undefined | Promise<number | undefined>
    wait?: (ms: number) => Promise<void>
  }
): Promise<RecoverableChatProviderExit> {
  const maxInactivityMs = options.maxInactivityMs ?? MAX_UNCERTIFIED_CHAT_RECOVERY_AGE_MS
  const pollMs = options.pollMs ?? 250
  const now = options.now ?? Date.now
  /*
   * LECTURES ASYNCHRONES : cette boucle tourne toutes les 250 ms tant qu'un tour de chat repris
   * attend son CLI. En synchrone (`readFileSync` du recu + `statSync` du journal), chaque lenteur
   * du disque gelait la fenetre — `gels.jsonl` 2026-10-11 : `readFileSync` du recu 3 129 ms dans
   * cette boucle (sous `ipc:os:conversations`), et `statSync` 1 019 ms dans
   * `providerJournalActivityAt`.
   */
  const activityAt = options.activityAt ?? providerJournalActivityAtAsync
  const readExitCode = options.readExitCode ?? survivableExitCodeAsync
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        timer.unref?.()
      }))

  while (!options.signal.aborted) {
    const exitCode = await readExitCode(journalPath)
    if (exitCode !== undefined) return { kind: 'exit', exitCode }
    if (
      now() - (await activityAt(journalPath, options.fallbackActivityAt ?? now())) >
      maxInactivityMs
    )
      return { kind: 'stale' }
    await wait(pollMs)
  }
  return { kind: 'aborted' }
}

/** Lien durable écrit avant le spawn d'un provider de chat direct. */
export interface RecoverableChatProviderCall {
  conversationId: string
  turnId: string
  provider: string
  token: string
  journalPath: string
  iteration: number
  attempt: number
  streamId: string
  requestId: string
  /** Le compte et le modèle réellement appelés, relais compris. Absents d'un ancien enregistrement. */
  compte?: string
  modele?: string
  /** Actions de CE résultat provider déjà acquittées avant un redémarrage ultérieur. */
  settledActions?: RecoveredChatActionResult[]
  /** Bornes du tour d'origine, a rejouer a l'identique apres un crash. */
  policy?: ChatExecutionPolicy
  /**
   * Réglage IMPOSÉ aux commandes du tour d'origine (tâche planifiée au modèle choisi, modèle du
   * fil), rejoué tel quel. ABSENT quand le tour suivait les rôles : la reprise n'en invente alors
   * aucun — voir {@link reglagesDeReprise}.
   */
  bindingFige?: RoleBinding
  /** Heure du premier événement du tour : `updatedAt` avance avec lui et ne dit pas quand il a commencé. */
  debutDuTour?: number
  updatedAt: number
}

export interface RecoveredChatActionResult {
  actionId: string
  name: string
  ok: boolean
  data?: unknown
  attachments?: Attachment[]
}

export interface ChatExecutionPolicy {
  readOnly: boolean
  maxIterations: number
}

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function chatExecutionPolicy(value: unknown): ChatExecutionPolicy | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as Record<string, unknown>
  if (
    typeof candidate.readOnly !== 'boolean' ||
    !Number.isSafeInteger(candidate.maxIterations) ||
    Number(candidate.maxIterations) < 1
  )
    return undefined
  return {
    readOnly: candidate.readOnly,
    maxIterations: Number(candidate.maxIterations)
  }
}

function providerLink(
  event: TurnJournalEvent,
  turn: { conversationId: string; turnId: string; updatedAt: number }
): RecoverableChatProviderCall | undefined {
  if (
    event.kind !== 'provider-journal' ||
    !nonEmptyString(event.provider) ||
    !nonEmptyString(event.token) ||
    !nonEmptyString(event.journalPath) ||
    !nonEmptyString(event.streamId) ||
    !nonEmptyString(event.requestId) ||
    !nonNegativeInteger(event.iteration) ||
    !nonNegativeInteger(event.attempt)
  ) {
    return undefined
  }
  const hasPersistedPolicy = Object.prototype.hasOwnProperty.call(event, 'policy')
  const policy = chatExecutionPolicy(event.policy)
  // Une policy absente appartient aux anciens chats directs. Une policy PRESENTE mais illisible
  // ne doit jamais tomber sur le pilote normal : on refuse cette reprise (fail-closed).
  if (hasPersistedPolicy && !policy) return undefined
  // Même règle pour le réglage imposé : illisible, il ne doit pas se transformer en « aucun gel ».
  const hasBindingFige = Object.prototype.hasOwnProperty.call(event, 'bindingFige')
  const bindingFige = hasBindingFige ? decodeRoleBinding(event.bindingFige) : undefined
  if (hasBindingFige && !bindingFige) return undefined
  return {
    ...turn,
    provider: event.provider,
    token: event.token,
    journalPath: event.journalPath,
    iteration: event.iteration,
    attempt: event.attempt,
    streamId: event.streamId,
    requestId: event.requestId,
    ...(nonEmptyString(event.compte) ? { compte: event.compte } : {}),
    ...(nonEmptyString(event.modele) ? { modele: event.modele } : {}),
    ...(policy ? { policy } : {}),
    ...(bindingFige ? { bindingFige } : {})
  }
}

/**
 * CE QUE REJOUE LA REPRISE D'UN TOUR DE CHAT (2026-10-15) — deux réglages, chacun à sa place.
 *
 *  - `runtimeBinding` : le modèle et l'effort avec lesquels le tour d'origine répondait. Le CHAT
 *    repris continue avec eux (même modèle avant et après la coupure).
 *  - `bindingOverride` : le réglage IMPOSÉ aux commandes du tour (dont `orchestrate`), seulement
 *    s'il existait et qu'il a été journalisé.
 *
 * Défaut corrigé : la reprise passait le modèle du chat comme réglage imposé. L'orchestrateur le
 * prenait pour un run figé (`fige = Boolean(bindingOverride)`), donc toutes les étapes d'un run
 * lancé par un tour repris partaient à l'effort du chat et la règle « un effort par étape »
 * (`effortParDefautDeLEtape`) était sautée. Garde : `chat-provider-recovery.reglage-fige.test.ts`.
 */
export function reglagesDeReprise(
  call: Pick<RecoverableChatProviderCall, 'bindingFige'>,
  runtime: { provider: string; model?: string; reasoningEffort?: string } | undefined
): { bindingOverride?: RoleBinding; runtimeBinding?: RoleBinding } {
  const runtimeBinding: RoleBinding | undefined = runtime
    ? {
        provider: runtime.provider,
        ...(runtime.model ? { model: runtime.model } : {}),
        ...(isReasoningEffort(runtime.reasoningEffort)
          ? { reasoningEffort: runtime.reasoningEffort }
          : {})
      }
    : undefined
  return {
    ...(call.bindingFige ? { bindingOverride: call.bindingFige } : {}),
    ...(runtimeBinding ? { runtimeBinding } : {})
  }
}

/**
 * Ne considère que les tours sans clôture et prend leur DERNIER spawn : un premier essai peut avoir
 * échoué puis avoir été retenté. Rejouer l'ancien journal exécuterait une réponse obsolète.
 *
 * Analyse PURE d'un journal déjà lu : aucune E/S ici, pour que la question par tour (chargement,
 * synchrone) et l'inventaire complet (après `whenReady`, non bloquant) rendent le même verdict.
 */
function derniereReprisePossible(
  turn: { conversationId: string; turnId: string; updatedAt: number },
  events: readonly TurnJournalEvent[]
): RecoverableChatProviderCall | undefined {
  let latest: RecoverableChatProviderCall | undefined
  let commands = new Map<string, string>()
  let settledActions = new Map<string, RecoveredChatActionResult>()
  for (const event of events) {
    if (event.kind === 'provider-journal') {
      const candidate = providerLink(event, turn)
      // Ne jamais retomber sur un essai plus ancien : un journal provider plus recent corrompu
      // rend toute la chaine de reprise ambigue, donc le tour entier est refuse.
      if (!candidate) return undefined
      latest = candidate
      // Une action n'est causée que par le dernier appel provider. Le provider-journal suivant
      // ouvre une nouvelle frontière et rend les acquittements précédents hors périmètre.
      commands = new Map()
      settledActions = new Map()
      continue
    }
    if (!latest) continue
    if (event.kind === 'command' && nonEmptyString(event.actionId) && nonEmptyString(event.name)) {
      commands.set(event.actionId, event.name)
      continue
    }
    if (
      event.kind === 'result' &&
      nonEmptyString(event.actionId) &&
      nonEmptyString(event.name) &&
      typeof event.ok === 'boolean' &&
      commands.get(event.actionId) === event.name
    ) {
      let attachments: Attachment[] | undefined
      if (Object.prototype.hasOwnProperty.call(event, 'attachments')) {
        try {
          const guarded = guardAttachments(event.attachments)
          if (guarded.length > 0) attachments = guarded
        } catch {
          // Une piece jointe illisible rend l'acquittement incomplet. Refuser toute la chaine
          // evite de choisir arbitrairement entre la perdre et rejouer une action non idempotente.
          return undefined
        }
      }
      settledActions.set(event.actionId, {
        actionId: event.actionId,
        name: event.name,
        ok: event.ok,
        ...(Object.prototype.hasOwnProperty.call(event, 'data') ? { data: event.data } : {}),
        ...(attachments ? { attachments } : {})
      })
    }
  }
  if (!latest) return undefined
  const debutDuTour = events.find((e) => typeof e.at === 'number')?.at
  return {
    ...latest,
    ...(typeof debutDuTour === 'number' ? { debutDuTour } : {}),
    ...(settledActions.size > 0 ? { settledActions: [...settledActions.values()] } : {})
  }
}

interface OptionsReprise {
  now?: number
  maxUncertifiedAgeMs?: number
}

/**
 * CE tour est-il un appel de chat à reprendre ? Question posée au CHARGEMENT, pour les seuls
 * messages restés « en cours » : elle ne lit que le journal de ce tour, jamais l'arborescence.
 *
 * fix-ok: gels.jsonl 2026-09-26T09:30, 8951 ms pendant « corps du module terminé » dont `openSync`
 * 3438 ms — l'inventaire COMPLET des journaux tournait là en synchrone, alors que l'hydratation
 * n'a besoin de la réponse que pour les tours restés `streaming` (zéro à deux en pratique).
 */
export function recoverableChatProviderCallForTurn(
  root: string,
  conversationId: string,
  turnId: string,
  options: OptionsReprise = {}
): RecoverableChatProviderCall | undefined {
  let updatedAt: number
  let events: TurnJournalEvent[]
  try {
    // Chemin, date et contenu sous le MÊME garde : cette question est posée PENDANT l'hydratation,
    // où une exception ferait écarter tout le store des conversations comme illisible. Un journal
    // illisible ne prouve aucun appel vivant — l'inventaire async le lit aussi comme vide.
    updatedAt = statSync(turnJournalPath(root, conversationId, turnId)).mtimeMs
    events = readTurnJournal(root, conversationId, turnId)
  } catch {
    return undefined
  }
  if (events.length === 0 || isTurnFinished(events)) return undefined
  const call = derniereReprisePossible({ conversationId, turnId, updatedAt }, events)
  if (!call) return undefined
  const now = options.now ?? Date.now()
  const maxUncertifiedAgeMs = options.maxUncertifiedAgeMs ?? MAX_UNCERTIFIED_CHAT_RECOVERY_AGE_MS
  const uncertifiedAndStale =
    survivableExitCode(call.journalPath) === undefined &&
    now - providerJournalActivityAt(call.journalPath, call.updatedAt) > maxUncertifiedAgeMs
  return uncertifiedAndStale ? undefined : call
}

/** La même question que `recoverableChatProviderCallForTurn`, sans E/S synchrone, avec la même garde. */
export async function recoverableChatProviderCallForTurnAsync(
  root: string,
  conversationId: string,
  turnId: string,
  options: OptionsReprise = {}
): Promise<RecoverableChatProviderCall | undefined> {
  let updatedAt: number
  let events: TurnJournalEvent[]
  try {
    updatedAt = (await stat(turnJournalPath(root, conversationId, turnId))).mtimeMs
    events = await readTurnJournalByIdAsync(root, conversationId, turnId)
  } catch {
    return undefined
  }
  if (events.length === 0 || isTurnFinished(events)) return undefined
  return appelEncoreReprenable({ conversationId, turnId, updatedAt }, events, options)
}

/** L'appel que ces événements laissent à reprendre, s'il est certifié ou encore récent. */
async function appelEncoreReprenable(
  turn: Parameters<typeof derniereReprisePossible>[0],
  events: TurnJournalEvent[],
  options: OptionsReprise
): Promise<RecoverableChatProviderCall | undefined> {
  const call = derniereReprisePossible(turn, events)
  if (!call || (await survivableExitCodeAsync(call.journalPath)) !== undefined) return call
  const muetDepuis =
    (options.now ?? Date.now()) -
    (await providerJournalActivityAtAsync(call.journalPath, call.updatedAt))
  return muetDepuis > (options.maxUncertifiedAgeMs ?? MAX_UNCERTIFIED_CHAT_RECOVERY_AGE_MS)
    ? undefined
    : call
}

/**
 * Tous les appels de chat à reprendre, les plus récents d'abord — SANS E/S synchrone.
 *
 * Remplace l'inventaire synchrone lancé au chargement du module (voir le fix-ok ci-dessus) : il
 * est désormais attendu par la boucle de reprise, après `whenReady`, fenêtre déjà ouverte.
 */
export async function listRecoverableChatProviderCallsAsync(
  root: string,
  options: OptionsReprise = {}
): Promise<RecoverableChatProviderCall[]> {
  const calls: RecoverableChatProviderCall[] = []
  const now = options.now ?? Date.now()
  for (const { conversationId, turnId, updatedAt } of await listUnfinishedTurnsAsync(root)) {
    const events = await readTurnJournalByIdAsync(root, conversationId, turnId)
    // Le compteur `events` de l'inventaire n'est PAS recopié : il fuyait dans l'appel sans que
    // personne le lise, et rendait l'objet différent de celui de la question par tour.
    const call = await appelEncoreReprenable({ conversationId, turnId, updatedAt }, events, {
      ...options,
      now
    })
    if (call) calls.push(call)
  }
  return calls.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Texte de CE stream déjà rendu avant la mort du main, pour ne pas le dupliquer à la reprise. */
export function streamedPrefixForProviderCall(
  events: readonly TurnJournalEvent[],
  streamId: string
): string {
  let prefix = ''
  for (const event of events) {
    if (event.streamId !== streamId) continue
    if (event.kind === 'stream-reset') prefix = ''
    else if (event.kind === 'delta' && typeof event.text === 'string') prefix += event.text
  }
  return prefix
}

/**
 * Parse uniquement une sortie dont le relais a certifié `exit=0`. Aucune preuve terminale, sortie
 * rouge ou format incomplet => `undefined` : le contrôleur attend ou nomme l'échec, jamais il ne
 * fabrique un succès.
 */
export function recoverCompletedChatProviderCall(
  provider: string,
  journalPath: string
): SendResult | undefined {
  // Le chat pilote les actions avec des blocs `<cmd>` qui peuvent précéder le résultat terminal
  // Claude. Une orchestration, elle, ne veut que le livrable final : l'option reste donc locale à
  // cette reprise de chat.
  const recovered = recoverDetachedProviderResult(provider, journalPath, {
    includeAssistantText: true
  })
  if (!recovered) return undefined
  return {
    text: recovered.text,
    provider,
    systemInjected: true,
    ...(recovered.sessionId ? { sessionId: recovered.sessionId } : {}),
    ...(recovered.usage
      ? {
          usage: {
            ...recovered.usage,
            ...(recovered.costUsd === undefined ? {} : { costUsd: recovered.costUsd })
          }
        }
      : {}),
    ...(recovered.executionEvidence?.length
      ? { executionEvidence: recovered.executionEvidence }
      : {})
  }
}

/** Les commandes que le tour avait lancées, toutes réponses confondues, avec leur résultat s'il est arrivé. */
function commandesDuTour(events: readonly TurnJournalEvent[]): CommandeDuTour[] {
  const commandes: CommandeDuTour[] = []
  for (const { kind, actionId, name, args, ok, data } of events) {
    if (!nonEmptyString(actionId) || !nonEmptyString(name)) continue
    if (kind === 'command') {
      commandes.push({
        actionId,
        name,
        args: args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
      })
    } else if (kind === 'result') {
      const lancee = commandes.findLast((c) => c.actionId === actionId && c.name === name)
      if (lancee) lancee.issue = { ok: ok === true, data }
    }
  }
  return commandes
}

/**
 * Les captures que ces commandes avaient rendues : le journal du tour les garde en entier. Une ligne
 * illisible s'écarte sans bruit : il manque alors une capture, pas tout le tour.
 */
function capturesDesCommandes(events: readonly TurnJournalEvent[]): Attachment[] {
  return events.flatMap(({ kind, attachments }) => {
    if (kind !== 'result' || !attachments) return []
    try {
      return guardAttachments(attachments)
    } catch {
      return []
    }
  })
}

/** Le texte que les réponses précédentes du tour ont laissé au fil. */
function texteDesReponsesPrecedentes(
  events: readonly TurnJournalEvent[],
  iterationCoupee: number
): string {
  const flux = new Set(
    events.flatMap(({ kind, streamId }) =>
      kind === 'delta' &&
      nonEmptyString(streamId) &&
      Number.parseInt(streamId, 10) < iterationCoupee
        ? [streamId]
        : []
    )
  )
  return [...flux]
    .map((streamId) => streamedPrefixForProviderCall(events, streamId).trim())
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Cet appel a-t-il fini sur un compte vide ? Rend alors le refus, imputé au compte réellement appelé, et tout
 * ce dont la suite du tour a besoin pour repartir ailleurs. `undefined` : il a fini autrement.
 */
export function tourCoupeParLeQuota(
  call: RecoverableChatProviderCall,
  events: readonly TurnJournalEvent[],
  consignes: readonly string[] = []
): TourCoupe | undefined {
  const refus = recoverDetachedQuotaRefusal(call.provider, call.journalPath)
  return refus && tourCoupe(call, events, consignes, refus)
}

/** Son modèle s'est tu pendant l'absence de l'app, ou depuis : la même session reprend, une seule fois. */
export function tourCoupeParLeSilence(
  call: RecoverableChatProviderCall,
  events: readonly TurnJournalEvent[],
  consignes: readonly string[],
  silence: SilenceDuModele
): TourCoupe {
  const erreur = recoverDetachedSilence(call.provider, call.journalPath, silence)
  const avant = premierEssai(call, events)
  if (avant)
    attacherEvidenceALErreur(erreur, [
      ...(evidenceDeLErreur(avant) ?? []),
      ...(evidenceDeLErreur(erreur) ?? [])
    ])
  return {
    ...tourCoupe(call, events, consignes, { erreur, texte: erreur.texte, finiA: Date.now() }),
    affiche: streamedPrefixForProviderCall(events, call.streamId)
  }
}

/** Le silence qui a précédé cet appel, quand il en est déjà la relance. */
function premierEssai(
  call: RecoverableChatProviderCall,
  events: readonly TurnJournalEvent[]
): ReturnType<typeof recoverDetachedSilence> | undefined {
  const rang = events.findLastIndex((e) => e.kind === 'provider-journal' && e.token === call.token)
  const avant = events
    .slice(0, Math.max(0, rang))
    .findLast(
      (e) =>
        e.kind === 'provider-journal' &&
        e.streamId === call.streamId &&
        e.provider === call.provider
    )
  // Un compte vide laisse aussi un premier essai : le suivant a tout repris, il n'y a rien à recoller.
  if (!nonEmptyString(avant?.journalPath)) return undefined
  if (recoverDetachedQuotaRefusal(call.provider, avant.journalPath)) return undefined
  return recoverDetachedSilence(call.provider, avant.journalPath, {
    cause: 'modele-muet',
    silenceMs: 0,
    gestes: []
  })
}

/**
 * LA RELANCE N'A ÉCRIT QUE LA SUITE. L'app l'aurait recollée au début en direct ; fermée entre-temps, elle le
 * fait ici. Sans cela, la réponse ne commence plus par ce que le fil montre déjà, et elle est écartée.
 */
export function recollerLaRelance(
  call: RecoverableChatProviderCall,
  events: readonly TurnJournalEvent[],
  resultat: SendResult
): SendResult {
  const avant = premierEssai(call, events)
  if (!avant) return resultat
  const debut = avant.texte.trimEnd()
  const affiche = streamedPrefixForProviderCall(events, call.streamId)
  const preuves = [...(evidenceDeLErreur(avant) ?? []), ...(resultat.executionEvidence ?? [])]
  return {
    ...resultat,
    ...(debut && affiche.startsWith(debut)
      ? { text: `${debut}\n\n${resultat.text.trimStart()}` }
      : {}),
    ...(preuves.length ? { executionEvidence: preuves } : {})
  }
}

function tourCoupe(
  call: RecoverableChatProviderCall,
  events: readonly TurnJournalEvent[],
  consignes: readonly string[],
  coupure: Pick<TourCoupe, 'erreur' | 'texte' | 'finiA'>
): TourCoupe {
  return {
    ...coupure,
    // Écrite pendant l'absence de l'app, cette sortie n'a pas été masquée, et elle repart chez un modèle.
    texte: masquerSortie(coupure.texte),
    fournisseur: call.provider,
    compte: call.compte,
    modele: call.modele,
    dejaDit: texteDesReponsesPrecedentes(events, call.iteration),
    commandes: commandesDuTour(events),
    consignes,
    pieces: capturesDesCommandes(events)
  }
}
