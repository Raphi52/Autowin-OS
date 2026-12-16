/**
 * Types PARTAGÉS de la vue Chat, extraits de `ChatView.tsx` (levier « découpe ») SANS aucun
 * changement de forme : les mêmes déclarations, à un autre endroit. `ChatView.tsx` les ré-exporte
 * pour que les importateurs existants (`RunEntry`, `CheckpointEntry`) ne bougent pas.
 */
import type { ChatPart, HydratedAssistantMessage } from './chat-view-model'
import type { TurnRuntimeIdentity } from './subagent-thread-from-trace'
import type { ChatArtifact } from '../../../shared/artifacts'
import type { PilotEventKind } from '../../../shared/pilot-events'
import type { EtatDeRepriseDuFil } from '../../../shared/reprise-quota'

export type Part = ChatPart

export interface AttachmentMeta {
  name: string
  mimeType: string
  size: number
  /** Miniature downscalée (data URL) pour les images — persistée, affichée dans le fil. */
  thumbnail?: string
  /** Original gardé uniquement dans le fil live, avant rechargement depuis le store. */
  content?: string
  /** Original durable matérialisé côté main après l’envoi. */
  artifact?: ChatArtifact
  turnId?: string
  /** L’écriture durable a échoué ; la miniature ne doit pas usurper l’original. */
  originalUnavailable?: boolean
}
export interface ChatAttachment extends AttachmentMeta {
  kind: 'text' | 'image' | 'file'
  content: string
}
export interface ComposerDraft {
  input: string
  attachments: ChatAttachment[]
  error: string | null
}
export type SendOptions = {
  keepComposerDraft?: boolean
  /** Envoi que l'utilisateur n'a PAS fait (mode auto, file, reprise) : garde sa position de lecture. */
  automatique?: boolean
  /**
   * SUITE PROPOSEE PAR L'AGENT ET RENVOYEE PAR LE MODE AUTO : l'etape suivante de CE fil. Elle ne
   * passe pas par le routeur de conversations. Mesure (2026-09-27 13:10:21.853) :
   * jugee « new-topic » a 0,92, elle est partie dans un fil neuf sans dossier de travail ni mode
   * auto — tour paye dans D:\Autowin, chaine arretee. `automatique` ne suffit pas a le dire : il
   * couvre aussi la file d'attente, ecrite par l'utilisateur.
   */
  suiteDuModeAuto?: boolean
  /** Une consigne de reprise reste écrite par l'agent, même quand le mode auto est éteint. */
  redemarrage?: 'auto' | 'simple'
  targetConversationId?: string
  /**
   * Reprises DÉJÀ faites après une surcharge du modèle (529) — voir shared/reprise-surcharge.ts.
   * Portée par l'option parce qu'elle doit survivre au fork : la conversation change, pas le compte.
   */
  repriseSurcharge?: number
  /** Un rejeu après surcharge ne transforme pas une suggestion automatique en frappe. */
  origineRejouee?: import('../../../shared/envoi-du-mode-auto').OrigineDeSaisie
  /** Pièces jointes IMPOSÉES (rejeu automatique) : le brouillon du composer n'est pas lu. */
  piecesJointesImposees?: ChatAttachment[]
}
export interface UserMsg {
  role: 'user'
  content: string
  attachments?: AttachmentMeta[]
  /**
   * Ce message a été ÉCRIT PENDANT un tour (orientation injectée), il ne REPOND à rien.
   *
   * Sans cette distinction, le verrou du bloc `ask` — « un message utilisateur postérieur EST la
   * réponse » — prenait toute orientation pour une réponse et fermait la question en affichant
   * « Répondu » (2026-09-01). Posé côté main par `enregistrerDirectiveDansLeFil`.
   */
  orientation?: boolean
  /** Heure d'écriture (ms epoch), montrée au survol à côté de « Toi ». */
  ts?: number
}
export type AsstMsg = HydratedAssistantMessage
export type Msg = (UserMsg | AsstMsg) & { messageId?: string }

export interface PilotEvent {
  conversationId?: string
  turnId?: string
  /**
   * Même vocabulaire que le main (`src/shared/pilot-events.ts`), plus recopié ici. Cette liste avait
   * dérivé : il lui manquait `reasoning` et `prompt-call`, que le main émet — et comme la réception
   * fait `raw as PilotEvent`, le renderer les ignorait en silence au lieu de ne pas compiler.
   */
  kind: PilotEventKind
  text?: string
  streamId?: string
  /** `stream-reset` : seulement le dernier passage du flux (`rangsEffacesParLeReset`). */
  conclusionSeule?: true
  /** `stream-reset` d'une relance : le texte retiré se garde replié dans le fil. */
  remplacee?: true
  actionId?: string
  iteration?: number
  name?: string
  args?: unknown
  ok?: boolean
  data?: unknown
  artifact?: ChatArtifact
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number }
}

export type Conv = {
  id: string
  title: string
  provider: string
  messages?: Array<{
    role: 'user' | 'assistant'
    content: string
    ts: number
    attachments?: AttachmentMeta[]
    messageId?: string
    parentMessageId?: string
    turnId?: string
    turnConversationId?: string
    status?: 'streaming' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
    runtime?: TurnRuntimeIdentity
    parts?: Part[]
    error?: string
    /**
     * Message ECRIT PENDANT un tour (orientation injectee) : il precise, il ne REPOND pas. Present
     * sur `Msg` cote store mais absent d'ICI, alors que la liste des conversations le lit deja
     * (ChatView : `find((m) => m.orientation !== true)`) — le controle de types etait rouge sur ce
     * point AVANT ce travail, dans le depot comme ici.
     */
    orientation?: boolean
  }>
  messageCount?: number
  /** Réponses en page React (interrupteur de la saisie, `Conversation.uiGenerative`). */
  uiGenerative?: boolean
  /**
   * Dernier message de L'UTILISATEUR, servi par la projection IPC. C'est la cle du tri « plus
   * recentes » : `updatedAt` bouge aussi sur une touche non-utilisateur (rangement, RUN.md, fork).
   */
  lastUserMessageAt?: number
  lastMessageRole?: 'user' | 'assistant'
  lastAssistantStatus?: 'streaming' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  /**
   * Le dernier tour pose une question a choix restee ouverte. Servi par la projection IPC
   * (`ConversationSummary.lastAssistantAsksUser`) — il etait absent de CE type, si bien que la
   * pastille `asking` ne pouvait jamais s'allumer dans la liste.
   */
  lastAssistantAsksUser?: boolean
  /**
   * Un tour est encore en cours quelque part dans le fil, pas forcément le dernier. Servi par la
   * projection IPC (`ConversationSummary.hasStreamingTurn`) : c'est lui qui garde le spinner d'un
   * run rattaché au redémarrage quand un tour de chat plus récent est déjà terminé.
   */
  hasStreamingTurn?: boolean
  /** Repère visuel posé à la main sur cette conversation (voir `Conversation.surlignee`). */
  surlignee?: boolean
  /** Statut manuel : `true` = marquée inactive (voir `Conversation.inactive`). */
  inactive?: boolean
  /** Fil privé pour le village commun : tanuki sans titre (voir `Conversation.prive`). */
  prive?: boolean
  /** Compte Claude retenu pour CETTE conversation (voir `Conversation.claudeAccountId`). */
  claudeAccountId?: string
  /** Modele retenu pour CETTE conversation (voir `Conversation.modeleChoisi`). Absent = defaut. */
  modeleChoisi?: { provider: string; model?: string; reasoningEffort?: string }
  /**
   * Motif de l'echec du DERNIER tour, servi par la projection IPC. Il distingue, parmi toutes les
   * pastilles ROUGES, celles coupees par le mur de QUOTA — les seules qui se relancent telles
   * quelles (`estMurDeQuota`, src/shared/reprise-quota.ts).
   */
  lastAssistantError?: string
  /** Où en est un fil coupé par le quota : la ligne d'état de la liste (`os:conversations`). */
  repriseQuota?: EtatDeRepriseDuFil
  /** Le dossier de travail de la conversation — le répertoire où l'agent travaille. */
  projectPath?: string
  /** La copie de travail du fil (voir `Conversation.copieDuFil`) : l'en-tête nomme son projet. */
  copieDuFil?: { chemin?: string; depot?: string; dossierAvant?: string }
  /**
   * La catégorie de la barre latérale, quand elle ne correspond à aucun dossier de travail. Elle
   * GROUPE et rien d'autre ; présente, elle l'emporte sur `projectPath` pour le groupement.
   * fix-ok: le type n'avait qu'un champ pour deux rôles ; sans ce second champ la vue ne peut pas grouper un fil sans lui écrire un dossier de travail.
   */
  categorie?: string
  /** Marque une analyse Auto-Kaizen : elles vivent dans leur propre groupe, replié par défaut. */
  autoKaizen?: unknown
  updatedAt: number
}

export type RunEntry = {
  subject: string
  session: string
  path: string
  mtime: number
  summary: {
    status: string
    regime?: string
    dodTotal: number
    dodChecked: number
    journalEvents: number
    defauts: number
  }
}
export type CheckpointEntry = { id: string; runId: string; createdAt: string }

/**
 * `attachments` : une IMAGE tapee pendant un tour ne peut pas etre injectee (l'injection ne
 * transporte qu'un texte). Le message part donc en FILE avec ses pieces jointes, et le drain de
 * fin de tour les renvoie telles quelles — sans cela l'image restait dans le composer et n'etait
 * JAMAIS envoyee (constate le 2026-09-04).
 */
export type QueuedDirective = {
  id: number
  text: string
  redemarrage?: SendOptions['redemarrage']
  mode?: 'btw'
  attachments?: ChatAttachment[]
  /**
   * Un lot d'une sélection de candidats scout, mis en file par le panneau. Il ne part
   * pas après un tour coupé par la limite de quota : il attend la reprise (`lots-retenus-quota.ts`).
   */
  lot?: true
}
export type DirectiveReceipt = {
  id: number
  text: string
  /**
   * `differee` : la directive est acceptee, et un run tourne. Elle n'est pas perdue et elle n'est pas
   * immediate — l'orchestrateur la draine ENTRE DEUX PHASES et l'ajoute au cadre de la suivante. On
   * ne parle pas a un sous-agent en vol : ses droits, son bureau isole et son devis sont engages, et
   * l'interrompre pour lui parler serait « interrompre ».
   *
   * Cet etat existe parce que dire « Oriente » couvrait les deux cas : mesure du 20/08, l'utilisateur
   * a oriente pendant un run et « rien ne se passe » — a l'epoque, litteralement, rien ne pouvait
   * lire sa directive.
   */
  /**
   * `attente` : le texte n'a PAS rejoint le tour en cours, il attend sa fin en file et partira seul
   * juste après. Ce n'est pas une panne : « ⚠ Échec — remis en file » le disait pourtant, en rouge,
   * sur un refus voulu (2026-09-30). `failed` ne sert plus qu'à une vraie erreur d'envoi.
   */
  status: 'sending' | 'sent' | 'differee' | 'attente' | 'failed'
  /**
   * Pourquoi le texte attend, quand l'app principale l'a dit (`attente` seulement). `lot` : un lot
   * suivant d'une sélection de candidats scout, mis en file exprès pour partir après.
   * `lot-quota` : ce même lot, RETENU parce que le lot d'avant a buté sur la limite de quota ; il
   * repasse à `lot` dès qu'un tour reprend dans le fil.
   */
  attenteMotif?: 'commande' | 'hors-tour' | 'lot' | 'lot-quota'
  /** La commande de skill lue dans le texte (`scout`…), quand `attenteMotif` vaut `commande`. */
  commande?: string
  afterMessageIndex: number
  afterPartIndex: number
  afterTextOffset?: number
  /**
   * Ce texte REPOND a une question `ask`, il n'oriente rien.
   *
   * VECU le 2026-08-26 : repondre a une question pendant qu'un run tournait passait par le meme
   * chemin qu'une orientation en vol, donc la reponse s'affichait « ✓ Orienté ». L'utilisateur
   * repondait, l'ecran lui disait qu'il avait oriente. Le TRANSPORT est bien le meme (injection
   * dans le tour) ; c'est le LIBELLE qui mentait.
   */
  reponse?: boolean
}
