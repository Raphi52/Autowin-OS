import { randomUUID } from 'node:crypto'
import {
  flattenChatParts,
  rangsEffacesParLeReset,
  reduceChatTurn,
  type ChatTurnEvent,
  type PersistedChatPart
} from '../../shared/chat-turn'
import {
  finishedRunNotice,
  hasFinishedRunNotice,
  hasInterruptionNotice,
  interruptionNotice,
  type FinishedRunOutcome
} from '../runs/run-interruption'
import { canonicalProjectPath, estCheminDeDossier } from '../../shared/project-path'
import type { OrigineTitre } from '../../shared/titre-automatique'
import type { Conversation, ConversationResume, Msg } from './conversations'
import type { TexteDesArchives } from './recherche-archives'

export interface ConversationChange {
  id: string
  conversation?: Conversation
  urgency: 'immediate' | 'checkpoint'
  journal?:
    | {
        op: 'append-messages'
        messages: Msg[]
        updatedAt: number
        /** Titre repris du message ajouté : le rejeu du journal doit le retrouver. */
        title?: string
        origineTitre?: OrigineTitre
      }
    | { op: 'turn-event'; turnId: string; event: ChatTurnEvent; updatedAt: number }
}

/**
 * L'identifiant déterministe d'un message qui n'en porte pas sur disque.
 *
 * UNE seule définition : `hydrate` l'alloue, et `hasUniqueMessageIds` (validateur disque) doit
 * dériver exactement le même id, sinon des conversations valides sont déclarées invalides.
 * `index` est l'index 0-based dans le tableau ; l'id est 1-based. Ne change pas d'un caractère.
 */
export function deterministicMessageId(conversationId: string, index: number): string {
  return `message-${conversationId}-${index + 1}`
}

export interface OptionsRelecture {
  resumableTurnIds?: ReadonlySet<string>
  /**
   * Appel de chat direct dont le CLI a survécu : posée pour les seuls tours restés `streaming`,
   * avec la conversation qui situe leur journal. Remplace un inventaire COMPLET des journaux
   * fait avant le chargement (8951 ms de gel, gels.jsonl 2026-09-26T09:30).
   */
  appelChatReprenable?: (conversationId: string, turnId: string) => boolean
  /**
   * Issue d'un run DÉJÀ TERMINÉ, lue dans son état persisté. Absente de `resumableTurnIds` pour
   * la raison inverse de l'interruption : plus rien ne reprend parce que tout est fini. Sans
   * elle, le fil annonçait « interrompu » sur un travail vert et publié, et n'en disait rien
   * d'autre — l'utilisateur ne voyait jamais le résultat.
   */
  finishedRunOutcome?: (turnId: string) => FinishedRunOutcome | undefined
}

function reprendreOuInterrompre(
  conversationId: string,
  message: Msg,
  options?: OptionsRelecture
): Msg {
  const runId = message.turnId
  if (
    runId &&
    (options?.resumableTurnIds?.has(runId) || options?.appelChatReprenable?.(conversationId, runId))
  )
    return message

  const interrupted: Msg = {
    ...message,
    status: 'interrupted' as const,
    // Une action sans résultat n'est pas « en cours » : le tour est clos, son issue ne
    // viendra jamais. C'est ce que lisent le fil ET le graphe d'exécution.
    parts: (message.parts ?? []).map((part) =>
      part.kind === 'action' && part.ok === undefined && !part.interrupted
        ? { ...part, interrupted: true }
        : part
    )
  }
  if (!runId) return interrupted
  // Le run est-il MORT avec l'app, ou est-il allé au bout pendant son absence ? Les deux
  // sortent de `resumableTurnIds` ; seul l'état persisté du run les distingue.
  const outcome = options?.finishedRunOutcome?.(runId)
  if (outcome && hasFinishedRunNotice(interrupted.content, outcome)) return interrupted
  if (!outcome && hasInterruptionNotice(interrupted.content, runId)) return interrupted
  const notice = outcome ? finishedRunNotice(outcome) : interruptionNotice(runId)
  const parts: PersistedChatPart[] = [...(interrupted.parts ?? []), { kind: 'text', text: notice }]
  return { ...interrupted, parts, content: flattenChatParts(parts) }
}

function relireAssistant(message: Msg, id: string, options?: OptionsRelecture): Msg {
  if (!message.parts) {
    return {
      ...message,
      status: 'completed' as const,
      parts: message.content ? [{ kind: 'text' as const, text: message.content }] : []
    }
  }
  if (message.status === 'streaming') return reprendreOuInterrompre(id, message, options)
  return { ...message, status: message.status ?? 'completed' }
}

/** Les identifiants sont uniques dans tout le corpus, les parents restent dans leur fil. */
function relireMessages(
  c: Conversation,
  usedMessageIds: Set<string>,
  options?: OptionsRelecture
): { messages: Msg[]; migrated: boolean } {
  let migrated = false
  let previousMessageId: string | undefined
  const seenMessageIds = new Set<string>()
  const messageIdRemap = new Map<string, string>()
  const messages = c.messages.map((sourceMessage, index) => {
    let message = sourceMessage
    const persistedMessageId = message.messageId ?? deterministicMessageId(c.id, index)
    let messageId = persistedMessageId
    if (usedMessageIds.has(messageId)) {
      migrated = true
      do {
        messageId = `message-${randomUUID()}`
      } while (usedMessageIds.has(messageId))
    }
    // Les premiers forks v3 regeneraient les IDs locaux mais laissaient parfois un parent venu
    // de la conversation source. Ce parent orphelin est une forme legacy migrable, pas une raison
    // de rendre tout le store illisible : on retablit alors la chaine locale deterministe.
    const mappedParentMessageId = message.parentMessageId
      ? (messageIdRemap.get(message.parentMessageId) ?? message.parentMessageId)
      : undefined
    const parentMessageId =
      mappedParentMessageId && seenMessageIds.has(mappedParentMessageId)
        ? mappedParentMessageId
        : previousMessageId
    if (
      !message.messageId ||
      message.messageId !== messageId ||
      message.parentMessageId !== parentMessageId
    ) {
      migrated = true
      message = { ...message, messageId, parentMessageId }
      if (!parentMessageId) delete message.parentMessageId
    }
    messageIdRemap.set(persistedMessageId, messageId)
    previousMessageId = messageId
    seenMessageIds.add(messageId)
    usedMessageIds.add(messageId)
    if (message.role !== 'assistant') return message
    if (!message.parts || message.status === 'streaming') migrated = true
    return relireAssistant(message, c.id, options)
  })
  return { messages, migrated }
}

/** Un ancien libellé de dossier devient une catégorie, sauf si l'utilisateur en a déjà choisi une. */
function relireMetadonnees(
  c: Conversation,
  messages: Msg[]
): { fil: Conversation; migrated: boolean } {
  const legacy = c as Conversation & Record<string, unknown>
  const hadBranches = legacy.rootBranchId !== undefined || legacy.branches !== undefined
  const rest: Record<string, unknown> = { ...legacy }
  delete rest.rootBranchId
  delete rest.activeBranchId
  delete rest.branches
  delete rest.authorityMode
  // Champ synthétique jamais lu, retiré du modèle : sans ce `delete` le spread le recopierait
  // indéfiniment depuis les vieux fichiers, et sa seule absence forcerait `migrated` à chaque
  // démarrage — donc une réécriture intégrale du snapshot à chaque lancement.
  const hadWorkspaceId = rest.workspaceId !== undefined
  delete rest.workspaceId
  // `category` n'a jamais ete qu'un DOUBLON EN ECRITURE de `provider` : le validateur disque a
  // toujours exige `provider` (`conversations-disk.ts` — `isConversation`), donc un fichier ou
  // `category` serait la seule source fait rejeter le store AVANT d'arriver ici. Aucun repli
  // `provider ?? category` n'est donc atteignable ; on se contente de cesser de le recopier.
  const legacyCategory = rest.category
  delete rest.category
  const provider = legacy.provider as string
  const ancienChemin = legacy.projectPath as string | undefined
  const libelleEgare =
    typeof ancienChemin === 'string' &&
    ancienChemin.trim().length > 0 &&
    !estCheminDeDossier(ancienChemin)
  const categorieLue = typeof rest.categorie === 'string' ? rest.categorie.trim() : ''
  const categorie = categorieLue || (libelleEgare ? (ancienChemin as string).trim() : '')
  if (categorie) rest.categorie = categorie
  else delete rest.categorie
  // Normalisation UNIQUE des chemins déjà écrits sous une forme non canonique : sans elle,
  // seules les écritures neuves seraient canoniques et l'ancien resterait dupliqué à vie.
  const canonicalPath = libelleEgare ? undefined : canonicalProjectPath(ancienChemin)
  const pathChanged = ancienChemin !== canonicalPath
  if (canonicalPath) rest.projectPath = canonicalPath
  else delete rest.projectPath
  const hydrated: Conversation = {
    ...(rest as unknown as Conversation),
    schemaVersion: 3 as const,
    provider,
    messages
  }
  const migrated =
    c.schemaVersion !== 3 ||
    hadWorkspaceId ||
    legacyCategory !== undefined ||
    pathChanged ||
    // Le libellé a changé de champ (ou a seulement été détouré) : le fichier doit être réécrit,
    // sinon la migration recommencerait à chaque démarrage sans jamais être enregistrée.
    legacy.categorie !== (categorie || undefined) ||
    legacy.authorityMode !== undefined ||
    hadBranches
  return { fil: hydrated, migrated }
}

/** Rétablit les fils dans l'ordre lu. Le plancher des identifiants survit aux suppressions. */
export function restaurerConversations(
  saved: readonly Conversation[],
  destination: Map<string, Conversation>,
  options?: OptionsRelecture
): { migrated: boolean; prochainId: number } {
  let max = 0
  let migrated = false
  const usedMessageIds = new Set<string>()
  for (const c of saved) {
    // NETTOYAGE (2026-09-23) : l'import automatique des sessions claude.exe (commit 99548336,
    // annulé par 103ef113) a créé chez CHAQUE utilisateur des fils portant `claudeExe`. On les
    // retire à la relecture ; `migrated` force la réécriture du fichier pour que ce soit définitif.
    if ((c as { claudeExe?: unknown }).claudeExe !== undefined) {
      migrated = true
      continue
    }
    const contenu = relireMessages(c, usedMessageIds, options)
    const { fil, migrated: filModifie } = relireMetadonnees(c, contenu.messages)
    if (contenu.migrated || filModifie) migrated = true
    destination.set(c.id, fil)
    const n = Number(c.id.replace(/^conv-/, ''))
    if (Number.isFinite(n) && n > max) max = n
  }
  return { migrated, prochainId: max + 1 }
}

/**
 * UN EFFACEMENT RECALE LES COUPURES DES CONSIGNES QUI SUIVENT (2026-10-31).
 *
 * La coupure compte des parts : retirer du texte AVANT elle la décale d'autant. Sans ce recalage,
 * 30 parts retirées laissaient une coupure à 51 sur une réponse de 50 parts, et l'écran remontait
 * toute la réponse au-dessus des consignes (`couperAuxConsignes`, ChatView.tsx).
 */
function recalerLesCoupures(
  messages: readonly Msg[],
  reponse: Msg,
  effaces: readonly number[]
): void {
  if (effaces.length === 0) return
  for (let rang = messages.indexOf(reponse) + 1; rang < messages.length; rang += 1) {
    const consigne = messages[rang]
    if (consigne.role !== 'user' || !consigne.orientation) break
    const coupure = consigne.coupeLaReponse
    if (typeof coupure !== 'number') continue
    consigne.coupeLaReponse = coupure - effaces.filter((efface) => efface < coupure).length
  }
}

/** Le direct et le rejeu du journal visent tous deux le dernier assistant qui porte ce tour. */
export function reponseDuTour(messages: readonly Msg[], turnId: string): Msg | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index]
    if (candidate.role === 'assistant' && candidate.turnId === turnId) return candidate
  }
  return undefined
}

export function applyTurnEventToMessages(
  messages: readonly Msg[],
  turnId: string,
  event: ChatTurnEvent
): Msg | undefined {
  const message = reponseDuTour(messages, turnId)
  if (!message) return undefined
  if (event.kind === 'stream-reset')
    recalerLesCoupures(messages, message, rangsEffacesParLeReset(message.parts ?? [], event))
  const next = reduceChatTurn(
    {
      turnId,
      status: message.status ?? 'streaming',
      parts: message.parts ?? [],
      ...(message.runtime ? { runtime: message.runtime } : {}),
      ...(message.error ? { error: message.error } : {}),
      ...(message.reasoning ? { reasoning: message.reasoning } : {}),
      ...(message.lookDecode ? { lookDecode: message.lookDecode } : {}),
      ...(message.actionsLog?.length ? { actionsLog: message.actionsLog } : {}),
      ...(message.reasoningMs !== undefined ? { reasoningMs: message.reasoningMs } : {}),
      ...(message.testsDuTerminal?.length ? { testsDuTerminal: message.testsDuTerminal } : {}),
      ...(message.fichiersEcrits ? { fichiersEcrits: message.fichiersEcrits } : {}),
      ...(message.autresPreuves ? { autresPreuves: message.autresPreuves } : {}),
      ...(message.reponsesRemplacees?.length
        ? { reponsesRemplacees: message.reponsesRemplacees }
        : {})
    },
    event
  )
  message.status = next.status
  message.parts = next.parts
  message.content = flattenChatParts(next.parts)
  message.runtime = next.runtime
  message.error = next.error
  message.reasoning = next.reasoning
  message.actionsLog = next.actionsLog
  // Recopie CONDITIONNELLE : les messages des tours sans duree ne recoivent aucune cle de plus.
  if (next.reasoningMs !== undefined) message.reasoningMs = next.reasoningMs
  // Recopie CONDITIONNELLE aussi : un tour sans décodage d'image ne reçoit aucune clé de plus.
  // fix-ok: sans cette recopie, lookDecode n'est jamais écrit sur le message : la sortie du réducteur le perdrait.
  if (next.lookDecode !== undefined) message.lookDecode = next.lookDecode
  if (next.testsDuTerminal?.length) message.testsDuTerminal = next.testsDuTerminal
  // Une liste VIDE se recopie : elle dit « rien écrit », ce que l'absence ne dit pas.
  if (next.fichiersEcrits) message.fichiersEcrits = next.fichiersEcrits
  if (next.autresPreuves) message.autresPreuves = next.autresPreuves
  if (next.reponsesRemplacees?.length) message.reponsesRemplacees = next.reponsesRemplacees
  return message
}

/**
 * Un fil ARCHIVÉ tenu sans son historique complet : son résumé (`listResumes`), et ses messages réduits
 * à leur texte et à leur identité (`listAvecTexte`), qui suffisent à chercher et à lister. Le texte des
 * `parts` est déjà dans `content` (hydratation) : la structure reste à l'archive, `get` la rend.
 */
export interface FilArchive {
  resume: ConversationResume
  fil: Conversation
}

/** Où le `content` d'un message archivé se relit : la base du texte, le fil, le rang du message. */
const SOURCE_DU_TEXTE = Symbol('source-du-texte')
const RANG_DU_TEXTE = Symbol('rang-du-texte')

interface SourceDuTexte {
  texte: TexteDesArchives
  id: string
  /** Unique à chaque archivage : la clé du cache de mots d'un fil ré-archivé ne resert jamais. */
  numero: number
}

let numeroDeSource = 0

/**
 * Clé du cache de mots (`motsMemoises`) : le texte lui-même pour un message en mémoire ; pour un message
 * archivé, son identité. Le texte relu de la base est une chaîne NEUVE à chaque lecture : en faire la clé
 * remettrait tout le texte des archives en mémoire, dans le cache.
 */
export function cleDesMots(message: Msg, contenu: string): string {
  const archive = message as Partial<MessageArchive>
  const source = archive[SOURCE_DU_TEXTE]
  return source ? `\u0000${source.numero}#${archive[RANG_DU_TEXTE]}` : contenu
}

type MessageArchive = Msg & { [SOURCE_DU_TEXTE]: SourceDuTexte; [RANG_DU_TEXTE]: number }

/**
 * `content` d'un message archivé : relu dans la base à CHAQUE lecture, jamais gardé. Une propriété propre et
 * énumérable, pour qu'une copie (`{ ...message }`, `structuredClone`, JSON) emporte bien le texte.
 */
const CONTENU_ARCHIVE: PropertyDescriptor = {
  enumerable: true,
  configurable: true,
  get(this: MessageArchive): string {
    const source = this[SOURCE_DU_TEXTE]
    return source.texte.lire(source.id, this[RANG_DU_TEXTE]) as string
  },
  // Ne devrait pas servir (version texte en lecture seule) ; si un lecteur écrit, il garde sa valeur.
  set(this: Msg, valeur: string) {
    Object.defineProperty(this, 'content', {
      value: valeur,
      enumerable: true,
      configurable: true,
      writable: true
    })
  }
}

/**
 * Un message sans sa mécanique de tour : `parts` (le texte y est déjà dans `content`), le raisonnement,
 * les journaux d'actions et de tests, les réponses remplacées. Aucun lecteur de la version texte ne les
 * lit ; ils pèsent l'essentiel du disque, et `get` les rend au fil relu. Avec une `source`, le texte
 * lui-même quitte la mémoire : `content` se relit dans la base.
 */
function messageLeger(message: Msg, source?: SourceDuTexte, rang = 0): Msg {
  const leger: Msg = { ...message }
  delete leger.parts
  delete leger.reponsesRemplacees
  delete leger.runtime
  delete leger.reasoning
  delete leger.lookDecode
  delete leger.actionsLog
  delete leger.testsDuTerminal
  delete leger.autresPreuves
  if (source) {
    const archive = leger as MessageArchive
    archive[SOURCE_DU_TEXTE] = source
    archive[RANG_DU_TEXTE] = rang
    Object.defineProperty(leger, 'content', CONTENU_ARCHIVE)
  }
  return leger
}

/** Les actifs sont figés à l'instant de l'indexation. Une archive, déjà figée, se lit à la demande. */
export function texteAIndexer(message: Msg): (string | Msg)[] {
  if (SOURCE_DU_TEXTE in message) return [message]
  return typeof message.content === 'string' ? [message.content] : []
}

export function filArchive(
  fil: Conversation,
  resume: ConversationResume,
  texte: TexteDesArchives
): FilArchive {
  const contenus = fil.messages.map((message) =>
    typeof message.content === 'string' ? message.content : undefined
  )
  // Base indisponible : le texte reste en mémoire, la recherche ne perd rien.
  const source = texte.ranger(fil.id, contenus)
    ? { texte, id: fil.id, numero: ++numeroDeSource }
    : undefined
  return {
    resume,
    fil: { ...fil, messages: fil.messages.map((m, rang) => messageLeger(m, source, rang)) }
  }
}
