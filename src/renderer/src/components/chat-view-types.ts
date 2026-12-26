/** Contrats de la vue, indépendants du traitement des événements et du rendu. */
import type {
  AutresPreuves,
  ChatTurnRuntime,
  ChatTurnStatus,
  PersistedChatActionPart,
  PersistedChatArtifactPart,
  PersistedChatErrorPart,
  PersistedChatPart,
  PersistedChatTextPart,
  PersistedReponseRemplacee,
  TestDuTerminal
} from '../../../shared/chat-turn'
import type { QuestionOuverte } from './ask-choices'
import type { TurnRuntimeIdentity } from './subagent-thread-from-trace'
import type { ChatArtifact } from '../../../shared/artifacts'
import type { PilotEventKind } from '../../../shared/pilot-events'
import type { EtatDeRepriseDuFil } from '../../../shared/reprise-quota'

export type ChatActionPart = PersistedChatActionPart
export type ChatArtifactPart = PersistedChatArtifactPart
export type ChatErrorPart = PersistedChatErrorPart
export type ChatTextPart = PersistedChatTextPart & {
  /** Contexte de fence calculé pour le rendu seulement — jamais persisté. */
  markdownContinuationPrefix?: string
  /**
   * Bloc de la ligne « Lecture retenue » (flux `FLUX_LECTURE_RETENUE`) : rendu à part,
   * atténué, sous une étiquette « lecture ». Calculé pour le rendu seulement — jamais persisté.
   */
  lectureRetenue?: true
}
export type ChatPart = PersistedChatPart

export interface HydratedAssistantMessage {
  /** Identifiant inscrit avec la réponse du conseil, aussi après réouverture. */
  tentativeCouncil?: string
  role: 'assistant'
  turnId?: string
  /** La réponse est déjà visible, mais son auteur initial reste à vérifier avant toute suite. */
  origineEnAttente?: boolean
  /**
   * Récapitulatif « Reprise du fil » d'un chantier rattaché au redémarrage, posé SOUS la bulle du
   * tour encore vivant. Ce n'est pas un tour : la recherche de la bulle vivante le traverse
   * (`indexDeLaBulleQuiPorte`).
   */
  repriseDuChantier?: string
  /** Conversation qui possede le journal de ce tour (message copie par un fork). */
  turnConversationId?: string
  parts: ChatPart[]
  status: ChatTurnStatus
  done: boolean
  error?: string
  /**
   * Le raisonnement montre l’activité avant le premier mot et reste séparé de la réponse.
   */
  reasoning?: string
  /**
   * Décodage d'image de la skill look — jamais mêlé à la réponse, il a
   * son propre bloc à côté du raisonnement. Borné comme lui (`REASONING_MAX`) : seule sa fin est gardée.
   */
  lookDecode?: string
  /**
   * Texte EN DIRECT d'un fil en page React (événements `apercu`) : la page qui s'écrit, montrée
   * avant que la réponse arrive en bloc entier. TRANSITOIRE : effacé dès que la réponse arrive
   * (`delta`) ou que le tour finit, jamais persisté, jamais mêlé à la réponse.
   */
  apercu?: string | undefined
  /**
   * COUT DU TOUR tel que le fournisseur l'a rendu dans l'evenement `done` (`usage.costUsd`).
   * Recopie, jamais recalcule : le seul chiffre de reference reste celui du main.
   */
  coutUsd?: number
  /**
   * Signe de vie TECHNIQUE du provider — REMPLACE le precedent, jamais accumule, jamais persiste,
   * jamais melange au bloc « Reflexion ».
   */
  providerStatus?: string
  /**
   * HISTORIQUE des signes de vie du tour — toutes les lignes, dans l'ordre d'arrivee.
   *
   * `providerStatus` ne garde que la DERNIERE : c'est ce qu'il faut sur une ligne d'en-tete, mais
   * pas quand on DEPLIE le bloc « Reflexion » (« ca doit m'ecrire toutes les lignes de reflexion
   * pas seulement la derniere », 2026-09-01). Deplier doit montrer ce que le tour a traverse.
   * Relu depuis le journal des actions après réouverture.
   */
  providerStatusLog?: string[]
  /**
   * Durée du raisonnement CONSERVÉE par le tour (ms), relue du disque. Le direct ne la porte pas :
   * pendant le tour, la capsule compte elle-même ; ce chiffre sert quand ce compteur n'existe plus.
   */
  reasoningMs?: number
  /**
   * Tests joués par l'agent dans son terminal et leur code de sortie : la carte du fil
   * les compte comme des vérifications. Relus du disque, et reçus EN DIRECT pendant le tour.
   */
  testsDuTerminal?: TestDuTerminal[]
  /**
   * Fichiers du projet écrits par le tour : vide = rien écrit, absent = inconnu. La carte du fil ne
   * dit « rien à vérifier » que sur une liste vide.
   */
  fichiersEcrits?: string[]
  /** Issues inconnues et captures du terminal, relues du disque : absent = inconnu. */
  autresPreuves?: AutresPreuves
  /**
   * Réponses remplacées par une relance, gardées repliées à leur place dans le fil. Hors de `parts` :
   * elles ne comptent ni dans le contenu, ni dans l'historique renvoyé au modèle.
   */
  reponsesRemplacees?: PersistedReponseRemplacee[]
  /**
   * DEBUT DU TOUR (ms epoch) : le zero de la colonne d'heures du rail. Relu du message
   * enregistre (`ts`, pose par le main au debut du tour) ; en direct, pris au premier evenement
   * date. Absent : le rail n'affiche aucune heure.
   */
  debutDuTour?: number
}

export interface StoredAssistantMessage {
  content: string
  runtime?: ChatTurnRuntime
  turnId?: string
  turnConversationId?: string
  parts?: ChatPart[]
  status?: ChatTurnStatus
  error?: string
  /** Raisonnement conservé par le tour : c'est lui qui rend le bloc « Réflexion » relisible. */
  reasoning?: string
  /** Décodage d'image (skill look) conservé par le tour : c'est lui qui rend son bloc relisible. */
  lookDecode?: string
  /** Journal des actions conservé par le tour : c'est lui qui rend le bloc « Actions » relisible. */
  actionsLog?: string[]
  /** Durée du raisonnement (ms) conservée par le tour : le compteur de la capsule après rechargement. */
  reasoningMs?: number
  /** Tests joués au terminal, conservés par le tour : les preuves de la carte après rechargement. */
  testsDuTerminal?: TestDuTerminal[]
  /** Fichiers écrits par le tour, conservés avec lui : vide = rien écrit, absent = inconnu. */
  fichiersEcrits?: string[]
  /** Issues inconnues et captures du terminal, relues du disque : absent = inconnu. */
  autresPreuves?: AutresPreuves
  /** Réponses remplacées par une relance, conservées par le tour : repliées dans le fil après rechargement. */
  reponsesRemplacees?: PersistedReponseRemplacee[]
  /** Heure de debut du tour (ms epoch), posee par le main : le zero du rail. */
  ts?: number
  /** Chantier dont ce message est le récapitulatif « Reprise du fil » (`Msg.repriseDuChantier`). */
  repriseDuChantier?: string
}

export interface AssistantPilotEvent {
  turnId?: string
  kind: PilotEventKind
  streamId?: string
  /** `stream-reset` : seulement le dernier passage du flux (`rangsEffacesParLeReset`). */
  conclusionSeule?: true
  /** `stream-reset` d'une relance : le texte retiré se garde replié dans le fil. */
  remplacee?: true
  actionId?: string
  iteration?: number
  text?: string
  name?: string
  args?: unknown
  ok?: boolean
  data?: unknown
  /** `tests-du-terminal` : relevé de fin d'appel (`AutresPreuves`). */
  autresPreuves?: AutresPreuves
  artifact?: ChatArtifact
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number }
  /** Heure de réception utilisée par le rail du tour. */
  at?: number
}

/** Ne se compile que si `T` vaut `never` : tout genre qui n'entre pas dans `kind` y fait une erreur. */
type AucunGenreAbsent<T extends never> = T
// fix-ok: cause mesurée — `kind` rétréci à `Exclude<PilotEventKind, 'prompt-call'>` ne se voyait qu'en passant, par chat-view-flux-pilote.ts (l.96 et l.259) ; cette garde le signale ici, à sa définition.
/**
 * Garde de COMPILATION : un genre du vocabulaire partagé absent de `kind` fait échouer la
 * compilation ici, au lieu de sortir sans bruit du réducteur.
 */
export type GenresAbsentsDeKind = AucunGenreAbsent<
  Exclude<PilotEventKind, AssistantPilotEvent['kind']>
>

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
  /** Groupes de pièces encore en lecture dans ce champ, jamais persistés. */
  lectures?: number
  error: string | null
  /** Les membres suivent le texte, y compris quand une fenêtre de mosaïque est fermée. */
  conseil?: {
    refus?: RefusCouncil
    choix?: ChoixCouncil[]
  }
}
/** L'ancien format (identifiant seul) reste celui d'un choix sans effort explicite. */
export type ChoixCouncil = string | { id: string; reasoningEffort: string }
export type RefusCouncil = {
  turnId: string
  membres: import('../../../shared/council').MembreCouncil[]
  motif?: string
}
export type ConseilEnAttente = RefusCouncil & {
  fil: string
  saisie: string
  /** Tant que l'inscription est indécise, turnId est la clé locale de la tentative. */
  enVerification?: true
}
export type SendOptions = {
  apresConseil?: true
  council?: import('../../../shared/council').MembreCouncil[]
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
  origine?: 'agent' | 'utilisateur' | import('../../../shared/envoi-du-mode-auto').OrigineDeSaisie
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

export interface PilotEvent extends AssistantPilotEvent {
  conversationId?: string
}

/** Le modèle retenu pour un fil (voir `Conversation.modeleChoisi` / `modeleSousAgents` côté main). */
export type ModeleDuFil = { provider: string; model?: string; reasoningEffort?: string }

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
  /** Cette question, servie avec elle : la boîte « À décider » la montre et y répond sur place. */
  questionOuverte?: QuestionOuverte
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
  /** Modèle retenu pour CETTE conversation (voir `Conversation.modeleChoisi`). */
  modeleChoisi?: ModeleDuFil
  /** Modèle retenu pour les sous-agents de CETTE conversation (voir `Conversation.modeleSousAgents`). Absent = identique au chat. */
  modeleSousAgents?: ModeleDuFil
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
  /** Message humain différé car les avis ne lisent pas les interventions. */
  apresConseil?: true
  tentativeCouncil?: string
  redemarrage?: SendOptions['redemarrage']
  suiteDuModeAuto?: SendOptions['suiteDuModeAuto']
  mode?: 'btw'
  attachments?: ChatAttachment[]
  /**
   * Un lot d'une sélection de candidats scout, mis en file par le panneau. Il ne part
   * pas après un tour coupé par la limite de quota : il attend la reprise (`lots-retenus-quota.ts`).
   */
  lot?: true
}
export type OrigineEnFile = Pick<
  QueuedDirective,
  'lot' | 'redemarrage' | 'suiteDuModeAuto' | 'apresConseil'
>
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
