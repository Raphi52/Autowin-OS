import { randomUUID } from 'node:crypto'
import {
  createChatTurn,
  flattenChatParts,
  sansHeureInutile,
  type ChatTurnEvent,
  type ChatTurnRuntime,
  type ChatTurnStatus,
  type PersistedChatPart,
  type PersistedReponseRemplacee,
  type AutresPreuves,
  type TestDuTerminal
} from '../../shared/chat-turn'
import type { ChatArtifact } from '../../shared/artifacts'
import type { AutoKaizenConversationLink } from '../../shared/auto-kaizen-link'
import { canonicalProjectPath, estCheminDeDossier } from '../../shared/project-path'
import { projetDuDossierJetable } from '../../shared/copie-du-fil'
import { texteQuiNomme, titreApresMessage, type OrigineTitre } from '../../shared/titre-automatique'
import { parseAskDecision, type QuestionOuverte } from '../../renderer/src/components/ask-choices'
import {
  estTourCoupeParQuota,
  tourDuFil,
  type EtatDeRepriseDuFil
} from '../../shared/reprise-quota'
import { texteEnMemoire, type TexteDesArchives } from './recherche-archives'
import {
  applyTurnEventToMessages,
  deterministicMessageId,
  filArchive,
  reponseDuTour,
  restaurerConversations,
  type ConversationChange,
  type FilArchive,
  type OptionsRelecture
} from './conversations-persistance'
import {
  RechercheConversations,
  type OptionsRecherche,
  type TrouveeParContenu
} from './conversations-recherche'
import type { ConversationRecherche } from './conversations-classement'

export { applyTurnEventToMessages, deterministicMessageId, type ConversationChange }
export {
  motCorrespondant,
  type ConversationExtrait,
  type ConversationRecherche
} from './conversations-classement'

// Store en mémoire des conversations : un PROVIDER qui répond, un DOSSIER qui range.
// Interface pensée pour être remplacée plus tard par un backend sqlite sans changer l'appelant.

export interface AttachmentMeta {
  name: string
  mimeType: string
  size: number
  /** Miniature downscalée (data URL) d'une image — persistée pour l'aperçu dans le fil. */
  thumbnail?: string
  artifact?: ChatArtifact
  turnId?: string
  /** L’original n’a pas pu être conservé ; ne pas présenter la miniature comme sa source. */
  originalUnavailable?: boolean
}

/** Un message échangé dans une conversation. */
export interface Msg {
  messageId?: string
  parentMessageId?: string
  role: 'user' | 'assistant'
  content: string
  ts: number
  attachments?: AttachmentMeta[]
  turnId?: string
  /**
   * Conversation qui POSSÈDE le journal de ce tour, quand ce n'est pas celle qui porte le message
   * (message copié par un fork). Absent = le tour appartient à la conversation courante.
   */
  turnConversationId?: string
  status?: ChatTurnStatus
  parts?: PersistedChatPart[]
  /**
   * Réponses remplacées par une relance, gardées repliées dans le fil. Hors de `parts` : le contenu
   * et l'historique renvoyé au modèle ne les relisent jamais.
   */
  reponsesRemplacees?: PersistedReponseRemplacee[]
  runtime?: ChatTurnRuntime
  error?: string
  /** Raisonnement conservé du tour — alimente le bloc « Réflexion » après un rechargement. */
  reasoning?: string
  /**
   * Décodage d'image de la skill look : le raisonnement émis après son chargement, gardé À PART du
   * raisonnement. Il n'entre jamais dans `parts`, donc ni dans le texte à plat ni dans ce que le modèle relit.
   */
  lookDecode?: string
  /** Journal des actions conservé du tour — alimente le bloc « Actions » après un rechargement. */
  actionsLog?: string[]
  /** Durée du raisonnement (ms) — le compteur de la capsule « Raisonnement » après un rechargement. */
  reasoningMs?: number
  /** Tests joués par l'agent dans son terminal et leur code de sortie — preuves de la carte du fil. */
  testsDuTerminal?: TestDuTerminal[]
  /** Fichiers du projet écrits par le tour ; vide = rien écrit, absent = inconnu (`ChatTurnState`). */
  fichiersEcrits?: string[]
  /** Issues inconnues et captures du terminal ; absent = inconnu (`ChatTurnState`). */
  autresPreuves?: AutresPreuves
  /**
   * Message utilisateur ÉCRIT PENDANT un tour (orientation injectée) : il précise, il ne REPOND pas.
   *
   * Depuis le 2026-09-01 ces orientations sont de vrais messages du fil. Le verrou du bloc
   * `ask` — « un message utilisateur postérieur EST la réponse » — les prenait donc pour des
   * réponses : la question se fermait sur « Répondu » et le clic devenait inerte (même
   * jour). Ce drapeau est la seule chose qui distingue les deux.
   */
  orientation?: boolean
  /**
   * POINT DE COUPURE de la réponse en cours au moment où cette orientation a été écrite : nombre de
   * `parts` que le message assistant juste au-dessus avait DÉJÀ produit. L'écran s'en sert pour
   * afficher la suite du tour SOUS la consigne (2026-09-19 : « quand j'ai écrit fais tout
   * ça a effacé ton message précédent » — la réponse à la question vivait au-dessus d'elle).
   */
  coupeLaReponse?: number
  /**
   * Identifiant du CHANTIER (run d'orchestration) dont ce message est le récapitulatif « Reprise du
   * fil… ». Au redémarrage suivant, c'est ce message qui est mis à jour, au lieu d'en empiler un
   * nouveau en bas du fil (2026-10-13). Voir `noterRepriseDuChantier`.
   */
  repriseDuChantier?: string
}

/** Nombre de parts déjà produites par une réponse encore en cours, ou `undefined` s'il n'y en a pas. */
export function pointDeCoupure(precedent: Msg | undefined): number | undefined {
  if (precedent?.role !== 'assistant' || precedent.status !== 'streaming') return undefined
  const n = precedent.parts?.length ?? 0
  return n > 0 ? n : undefined
}

/** Les précisions d'un même tour restent groupées sous la réponse qu'elles interrompent. */
function rangAuDessusDesConsignes(messages: readonly Msg[]): number {
  for (let rang = messages.length - 1; rang >= 0; rang -= 1) {
    const message = messages[rang]
    if (message.role === 'user' && message.orientation) continue
    return rang
  }
  return -1
}

export function reponseAuDessusDesConsignes(messages: readonly Msg[]): Msg | undefined {
  return messages[rangAuDessusDesConsignes(messages)]
}

/** D'où vient une conversation créée par un fork — trace d'origine, sans lien vivant. */
export interface ForkOrigin {
  conversationId: string
  messageId: string
}

/** Titre d'un fork : lisible dans la liste, et jamais empilé à l'infini sur des forks de forks. */
export function forkTitle(sourceTitle: string): string {
  const base = sourceTitle.replace(/\s*\(fork(?: \d+)?\)\s*$/i, '').trim()
  return `${base || 'Conversation'} (fork)`
}

/**
 * Le modèle retenu pour UNE conversation — même forme que le rôle orchestrateur (`RoleBinding`),
 * écrite ici en clair pour que le store ne dépende pas du module des rôles.
 */
export interface ModeleDeConversation {
  provider: string
  model?: string
  reasoningEffort?: string
}

function copierModele(
  modele: ModeleDeConversation | null | undefined
): ModeleDeConversation | undefined {
  const provider = modele?.provider?.trim()
  if (!provider) return undefined
  const model = modele?.model?.trim()
  const reasoningEffort = modele?.reasoningEffort?.trim()
  return { provider, ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }
}

/** La copie de travail d'un fil (voir `Conversation.copieDuFil`). */
export interface CopieDuFil {
  chemin: string
  depot: string
  dossierAvant?: string
}

/** Une conversation, rattachée à un provider et rangée dans un dossier de travail. */
export interface Conversation {
  schemaVersion?: 2 | 3
  id: string
  title: string
  /**
   * D'où vient `title` : `'auto'` = repris par l'app du dernier message de l'utilisateur, et il
   * le suivra encore ; `'utilisateur'` = donné à la main, plus jamais réécrit.
   *
   * Demande du 2026-10-16 : le titre suit le DERNIER message, pas le premier, tant que
   * l'utilisateur ne l'a pas nommé lui-même. OPTIONNEL : absent sur un fil antérieur, dont le
   * titre seul dit alors s'il est automatique (`titreEstAutomatique`, shared/titre-automatique).
   */
  origineTitre?: OrigineTitre
  /**
   * Le moteur qui répond (`'claude' | 'codex' | ...`).
   *
   * Portait AUSSI le nom `category` jusqu'à ce remake : deux champs persistés toujours égaux, dont
   * un seul décidait quoi que ce soit. Un ancien `conversations.json` peut encore porter
   * `category` — l'hydratation le lit en repli (`category ?? provider`) et ne le réécrit plus.
   */
  provider: string
  messages: Msg[]
  /** Renseigné si la conversation est née d'un fork. Purement informatif. */
  forkedFrom?: ForkOrigin
  /** Filiation durable d'une analyse/correction Auto-Kaizen avec la conversation source. */
  autoKaizen?: AutoKaizenConversationLink
  /**
   * Le dossier de travail auquel cette conversation appartient — le répertoire où l'agent travaille.
   *
   * N'accepte QUE des chemins (`estCheminDeDossier`). Il a longtemps porté DEUX rôles à la fois —
   * dossier de travail ET catégorie de la barre latérale — et c'était le défaut : classer sous
   * « Perso » écrivait « Perso » comme dossier de travail, le tour partait quand même dans le dépôt
   * d'Autowin, et le libellé allait grossir la liste des dossiers connus du menu « Ranger dans… »
   * (2026-09-16). Les libellés vivent désormais dans `categorie`.
   *
   * Distinct de `provider`, qui porte le MOTEUR (`'claude' | 'codex' | ...`) : le détourner pour
   * y ranger un dossier casserait l'affichage et les recopies sans erreur visible.
   *
   * OPTIONNEL, et il le reste : un `conversations.json` écrit par une version antérieure doit
   * continuer à se relire. Absent → la conversation vit dans « Divers ».
   */
  projectPath?: string
  /**
   * La CATÉGORIE de la barre latérale, quand elle ne correspond à aucun dossier de travail.
   *
   * Un libellé libre (« Perso », « Clients/Acme ») : il groupe la conversation dans la liste et
   * ne pilote RIEN d'autre. Quand il est présent, il l'emporte sur `projectPath` pour le
   * groupement — c'est ce qui permet à un fil de travailler dans `D:\GIT\ContosoApp` tout en
   * étant rangé sous « Factures ».
   *
   * OPTIONNEL, et il le reste. Un ancien fichier qui range un libellé dans `projectPath` le voit
   * DÉPLACÉ ici à la relecture (`hydrate`) — déplacé, pas effacé : le rangement de l'utilisateur
   * lui survit.
   * fix-ok: cause mesurée : projectPath servait de dossier de travail ET de catégorie ; ce champ prend les libellés pour que le dossier de travail ne soit plus écrit par un simple classement.
   */
  categorie?: string
  /**
   * Repère VISUEL posé à la main pour retrouver cette conversation dans la liste.
   *
   * OPTIONNEL, et il le reste : absent → aucun surlignage. Retirer le repère EFFACE le champ
   * plutôt que d'y écrire `false`, pour qu'un `conversations.json` relu n'en garde aucune trace.
   */
  surlignee?: boolean
  /**
   * Statut posé à la main (menu « Marquer comme inactive »). Absent = active. Retirer la marque
   * EFFACE le champ, comme `surlignee`.
   */
  inactive?: boolean
  /**
   * Fil marqué privé (menu « Masquer le titre au village », décision D6 de
   * `grill/agent-hq-japon-town.md`) : son tanuki reste visible chez les collègues, mais
   * SANS titre. Absent = titre partagé (filtré). Retirer la marque EFFACE le champ, comme `inactive`.
   */
  prive?: boolean
  /**
   * Fil de service ouvert par l'app (passage de rendement) : absent de la liste, sans notification ni
   * partage. Il se lit encore par son identifiant (`conversation_read`).
   */
  enCoulisses?: true
  /**
   * Le compte Claude que CETTE conversation doit utiliser (id du store de comptes).
   *
   * OPTIONNEL, et il le reste : un `conversations.json` ecrit par une version anterieure doit
   * continuer a se relire. Absent -> la conversation part sur le compte actif de l'application,
   * exactement comme avant. Retirer le choix EFFACE le champ plutot que d'y ecrire une chaine
   * vide, pour qu'un fichier relu n'en garde aucune trace.
   */
  claudeAccountId?: string
  /**
   * Le modèle (et son effort) que CETTE conversation doit utiliser pour ses tours de chat.
   *
   * Demande du 2026-10-11 : « rends le modèle propre à chaque conversation ». Avant,
   * le sélecteur réécrivait le rôle orchestrateur GLOBAL : changer de modèle dans un fil le
   * changeait dans tous les autres.
   *
   * OPTIONNEL, même contrat que `claudeAccountId` : absent -> le fil part sur le modèle par défaut
   * de l'application (rôle orchestrateur, réglable dans Routage), exactement comme avant. Retirer
   * le choix EFFACE le champ. La validation contre le catalogue est faite par le canal qui l'écrit
   * (`os:conversations:setModel`) et rejouée au départ de chaque tour (`chat/modele-de-conversation`).
   */
  modeleChoisi?: ModeleDeConversation
  /** Absent sur les anciens fils, ou pour « Identique au chat ». */
  modeleSousAgents?: ModeleDeConversation
  /**
   * LA COPIE DE TRAVAIL PROPRE À CE FIL (un fil d'AutoWinOS travaille dans la sienne, jamais dans le
   * dépôt d'où tourne l'app). `chemin` : la copie ; `depot` : le dépôt dont elle est la copie ;
   * `dossierAvant` : le dossier rangé avant le passage, absent pour un fil qui n'en avait pas.
   *
   * Noté une fois, gardé même quand le fil revient au dépôt (réglage éteint) : le rallumer le fait
   * reprendre CETTE copie, avec son travail, au lieu d'en ouvrir une autre. OPTIONNEL : un ancien
   * `conversations.json` se relit sans lui.
   */
  copieDuFil?: CopieDuFil
  /**
   * Réponses en PAGE REACT (interrupteur de la saisie du chat) : chaque tour reçoit la consigne
   * d'écrire sa réponse en page, affichée pendant qu'elle s'écrit. Posé seulement quand il est vrai.
   */
  uiGenerative?: boolean
  /** RUN.md externes (Claude Code) attachés à cette conversation. */
  runPaths?: string[]
  createdAt: number
  updatedAt: number
}

/**
 * Un fil SANS son historique : ses métadonnées (titre, dossier, copie, runs, dates...) et les champs
 * DÉRIVÉS de ses messages (`ChampsDerivesDesMessages`), recalculés par `resumeDuFil` à chaque lecture.
 * Le lecteur qui n'a besoin d'aucun message le prend par `listResumes`, pas par `listAvecMessages`. La
 * projection de la liste (`ConversationSummary`) n'y ajoute qu'un champ, l'état de reprise, que ce magasin
 * ne connaît pas.
 */
export type ConversationResume = Omit<Conversation, 'messages'> & ChampsDerivesDesMessages

/**
 * Les branches à rattacher : les fils qui ont un fil source (`forkedFrom`), ENTIERS, du plus récent
 * au moins récent. `conversationId` ne garde que les branches de ce seul fil source.
 *
 * Entiers, parce que `rattacherLaBranche` lit les messages de la branche ET de sa source. Ils viennent
 * de `get` (qui rend aussi un fil archivé), pas de `listAvecMessages` (qui ne couvre que les fils en mémoire).
 * fix-ok: la liste est prise d'un coup, avant la première attente de l'appelant. Relire chaque fil
 * par `get` pendant l'attente ferait sauter une branche supprimée entre-temps.
 */
export function branchesARattacher(
  store: Pick<ConversationStore, 'listResumes' | 'get'>,
  conversationId?: string
): Conversation[] {
  const branches: Conversation[] = []
  for (const resume of store.listResumes()) {
    const sourceId = resume.forkedFrom?.conversationId
    if (!sourceId || (conversationId !== undefined && sourceId !== conversationId)) continue
    const branche = store.get(resume.id)
    if (branche) branches.push(branche)
  }
  return branches
}

/**
 * Les champs qu'une liste affiche d'un fil et qui se DÉRIVENT de son historique. Ils restent dans
 * le résumé : un fil dont les messages ne sont pas en mémoire doit quand même les afficher. Tant que
 * ses messages sont en mémoire, `resumeDuFil` les recalcule à chaque lecture.
 */
export type ChampsDerivesDesMessages = {
  messageCount: number
  lastMessageRole?: Msg['role']
  lastAssistantStatus?: ChatTurnStatus
  /**
   * Date du dernier message de l'UTILISATEUR. Distincte d'`updatedAt`, que bougent aussi des
   * écritures qui ne sont pas de lui : un delta de streaming (`applyTurnEvent`), l'attache ou le
   * détachement d'un RUN.md, un fork. « La dernière conversation que j'ai utilisée » se lit ICI ;
   * `updatedAt` répond à « la dernière touchée », ce qui n'est pas la même question.
   */
  lastUserMessageAt?: number
  /**
   * Le DERNIER tour est une question à choix restée sans réponse : la conversation attend
   * l'utilisateur, pas le modèle. Absent tant que ce n'est pas le cas — un `false` partout
   * ferait grossir chaque résumé IPC sans rien dire de plus.
   */
  lastAssistantAsksUser?: true
  /** Cette question, quand `lastAssistantAsksUser` est vrai : ce que montre la boîte « À décider ». */
  questionOuverte?: QuestionOuverte
  /**
   * Le DERNIER tour (hors consignes) est une coupure par le quota : seul un tel fil peut être repris.
   * `filsCoupesALire` (chat/reprise-fil-apres-quota.ts) ne relit l'historique que de ceux-là.
   * fix-ok: cause lue dans le code — la reprise relisait l'historique de chaque fil (`listAvecMessages`
   * dans ipc/chat.ts) ; ce drapeau permet d'écarter les autres sans ce coût.
   */
  dernierTourCoupeParQuota?: true
  /**
   * Un tour assistant est encore `streaming` QUELQUE PART dans le fil, pas forcément le dernier.
   * Vécu (2026-10-13) : deux runs rattachés au redémarrage travaillaient encore, mais un
   * tour de chat plus récent était terminé — `lastAssistantStatus` disait `completed` et la liste
   * n'affichait aucun spinner. Fiable : `hydrate` passe en `interrupted` tout `streaming` qu'aucune
   * reprise ne prendra en main. Absent quand rien ne tourne.
   */
  hasStreamingTurn?: true
  /**
   * Motif de l'échec du DERNIER tour, quand il a échoué. C'est lui qui permet de reconnaître une
   * conversation coupée par le mur de QUOTA (`estMurDeQuota`, src/shared/reprise-quota.ts) parmi
   * toutes les pastilles rouges : elle seule se relance à l'identique.
   */
  lastAssistantError?: string
}

/**
 * La projection de la liste (`os:conversations`) : le résumé, plus l'état de reprise d'un fil coupé
 * par le quota.
 */
export type ConversationSummary = ConversationResume & {
  /**
   * Où en est un fil coupé par le quota. Ajouté par `os:conversations`, pas par `listSummaries` :
   * il dépend des plans de lots et des runs, que ce magasin ne connaît pas.
   */
  repriseQuota?: EtatDeRepriseDuFil
}

/**
 * AVIS DE L'APP (2026-11-05) : message assistant écrit par `append` — carte de
 * publication auto, bascule de dossier, modèle indisponible —, donc sans `status` ni `turnId`.
 * La réponse d'un tour porte les deux dès `beginTurn`. Un avis ne répond à rien : il ne doit pas
 * décider de l'état du fil, sinon la pastille tombe dans son cas par défaut « Sans réponse ».
 */
function estAvisDeLApp(message: Msg): boolean {
  return message.role === 'assistant' && message.status === undefined && !message.turnId
}

/**
 * La question du DERNIER message, quand c'est un tour assistant portant une question à choix encore
 * ouverte ; sinon rien. Un message utilisateur postérieur ferme la question : elle a été répondue. La
 * reconnaissance d'une vraie question est déléguée à `parseAskDecision` — même règle que le
 * rendu du bloc de décision (deux options minimum), pour qu'aucune pastille n'apparaisse sur
 * une question que la vue n'affiche pas comme telle.
 */
function questionOuverte(messages: readonly Msg[]): QuestionOuverte | undefined {
  // Une carte de l'app posée après la question (publication auto) ne l'a pas répondue.
  const dernier = [...messages].reverse().find((m) => !estAvisDeLApp(m))
  if (!dernier || dernier.role !== 'assistant') return undefined
  const parts = (dernier as { parts?: PersistedChatPart[] }).parts
  if (!Array.isArray(parts)) return undefined
  const posees = parts.flatMap((part) => {
    const decision = parseAskDecision(part as Parameters<typeof parseAskDecision>[0])
    return decision ? [{ decision, at: (part as { at?: number }).at }] : []
  })
  if (posees.length === 0) return undefined
  const [{ decision, at }] = posees
  return {
    question: decision.question,
    depuis: at ?? dernier.ts,
    ...(posees.length === 1 ? { decision } : {})
  }
}

/**
 * Le résumé d'un fil : ses métadonnées, puis les champs dérivés de son historique. `listResumes` et
 * `listSummaries` passent par ici : une seule définition de ce qui compte comme « dernier tour ».
 * fix-ok: cause mesurée — `ConversationResume` ne portait pas ces champs : la liste et la photo de
 * l'état les recalculaient chacune à partir du fil entier. Le résumé les porte désormais, mais
 * `resumeDuFil` les recalcule encore en parcourant les messages en mémoire à chaque lecture (≈ 6 ms
 * pour les 1 597 fils de la copie des données réelles). Ce parcours ne disparaît que si ces champs
 * sont calculés une seule fois, à l'archivage.
 */
export function resumeDuFil(conversation: Conversation): ConversationResume {
  const { messages, ...metadonnees } = conversation
  // Le dernier TOUR, pas la dernière carte de l'app posée après lui. Sans tour du
  // tout, on retombe sur le dernier message assistant, comme avant.
  const assistantsRecents = [...messages].reverse().filter((m) => m.role === 'assistant')
  const dernierAssistant =
    assistantsRecents.find((message) => !estAvisDeLApp(message)) ?? assistantsRecents[0]
  const dateDeLUtilisateur = lastUserMessageAt(messages)
  const dernierTour = tourDuFil(messages)
  const question = questionOuverte(messages)
  return {
    ...metadonnees,
    messageCount: messages.length,
    // UNE CONSIGNE ÉCRITE PENDANT UN TOUR N'EST PAS UN TOUR EN ATTENTE (2026-09-09).
    // Défaut vécu : « il m'indique un statut sans réponse alors qu'il a bien pris en compte mon
    // message ». Le texte injecté pendant qu'un tour tourne est ajouté en FIN de fil avec
    // `orientation: true` — le dernier message devenait donc `user`, et la pastille annonçait
    // « Sans réponse » alors que la réponse était là, juste au-dessus. On ignore ces messages
    // pour décider du rôle qui porte l'attente.
    lastMessageRole: [...messages].reverse().find((m) => m.orientation !== true)?.role,
    lastAssistantStatus: dernierAssistant?.status,
    // Le MOTIF de l'échec, pas seulement le fait qu'il y en ait un : la liste ne peut pas
    // distinguer un fil coupé par le quota (qui se relance tel quel) d'un fil tombé sur une
    // vraie erreur sans lire ce texte. Servi uniquement quand le tour a échoué — sinon chaque
    // résumé IPC porterait une erreur périmée.
    ...(dernierAssistant?.status === 'failed' && dernierAssistant.error
      ? { lastAssistantError: dernierAssistant.error }
      : {}),
    ...(dateDeLUtilisateur !== undefined ? { lastUserMessageAt: dateDeLUtilisateur } : {}),
    ...(dernierTour !== undefined && estTourCoupeParQuota(dernierTour)
      ? { dernierTourCoupeParQuota: true as const }
      : {}),
    ...(question ? { lastAssistantAsksUser: true as const, questionOuverte: question } : {}),
    ...(messages.some((m) => m.role === 'assistant' && m.status === 'streaming')
      ? { hasStreamingTurn: true as const }
      : {})
  }
}

/** Date du dernier tour de l'utilisateur, ou `undefined` s'il n'a encore rien écrit. */
export function lastUserMessageAt(messages: readonly Msg[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'user' && typeof message.ts === 'number') return message.ts
  }
  return undefined
}

// Definition UNIQUE dans `shared/project-path` : le renderer en a besoin pour la meme cle.
export { canonicalProjectPath } from '../../shared/project-path'

/**
 * Plafond d'un lot de suppression. Valeur OPÉRABLE : la confirmation nomme le nombre, et un humain
 * relit « 200 » ; au-delà, l'intention est probablement un filtre mal posé, pas une purge voulue.
 * Le refus vit dans la corbeille (`jeterLot`), donc aucun appelant ne peut le contourner.
 */
export const LOT_SUPPRESSION_MAX = 200

/**
 * Combien de fils ARCHIVÉS relus à la demande restent entiers en mémoire. Au-delà, le plus anciennement
 * relu rend sa place : il reste sur le disque, et `get` le relit encore. Un fil MODIFIÉ n'entre jamais
 * dans ce compte : il redevient actif (`changed`), donc il n'est jamais évincé.
 */
export const LIMITE_FILS_ARCHIVES_RELUS = 20

export class ConversationStore {
  private readonly conversations = new Map<string, Conversation>()
  /**
   * Les fils archivés sur le disque, SANS leur historique complet. Un fil y entre à l'archivage ou au
   * démarrage, et en sort quand on le touche (il redevient actif) ou qu'on le supprime.
   */
  private readonly archives = new Map<string, FilArchive>()
  /**
   * Où vit le TEXTE des fils archivés. En mémoire par défaut ; la couche disque branche une base SQLite
   * (`recherche-archives.ts`) avant de relire les archives, et le texte quitte alors la mémoire.
   */
  texteDesArchives: TexteDesArchives = texteEnMemoire()

  private filArchive(fil: Conversation): FilArchive {
    return filArchive(fil, resumeDuFil(fil), this.texteDesArchives)
  }

  /** Le fil quitte l'archive (ravivé, supprimé) : son texte quitte la base avec lui. */
  private oublierArchive(id: string): boolean {
    if (!this.archives.delete(id)) return false
    this.texteDesArchives.retirer(id)
    return true
  }
  /**
   * Les fils archivés relus à la demande et encore en mémoire, du moins récemment relu au plus récent.
   * Leur entrée d'archive reste : une éviction ne fait que rendre la place.
   */
  private readonly archivesRelues = new Set<string>()
  private readonly revisions = new Map<string, number>()
  private readonly now: () => number
  private nextId = 1
  /** Hook de persistance : porte uniquement la conversation mutée, jamais le corpus complet. */
  onChange?: (change: ConversationChange) => void

  constructor(now: () => number = () => Date.now()) {
    this.now = now
  }

  /**
   * Recharge un état persisté (au démarrage). nextId repart au-delà des ids existants.
   *
   * C'est AUSSI le point où la conversation sort d'une attente sans issue : un tour laissé
   * `streaming` sur disque appartient forcément à un run mort avec l'app — le process qui aurait
   * pu le clore n'existe plus. Il est donc clos ici, ses actions en vol réglées, et l'utilisateur
   * PRÉVENU. Sans cet avis, le fil restait muet et l'attente pouvait durer indéfiniment.
   *
   * `resumableTurnIds` est le discriminant : un tour dont le checkpoint de run survit va réellement
   * reprendre au démarrage — l'annoncer interrompu serait faux. Absent = plus rien ne reprend.
   */
  hydrate(saved: Conversation[], options?: OptionsRelecture): boolean {
    // Une relecture remplace tout le corpus, y compris les archives et les index en construction.
    this.recherche.invaliderIndex()
    this.conversations.clear()
    this.archives.clear()
    this.archivesRelues.clear()
    const { migrated, prochainId } = restaurerConversations(saved, this.conversations, options)
    // Même supprimé, un fil peut rester référencé par un travail. Ne jamais réattribuer son id.
    this.nextId = Math.max(this.nextId, prochainId)
    return migrated
  }

  private changed(
    id: string,
    urgency: 'immediate' | 'checkpoint' = 'immediate',
    journal?: ConversationChange['journal']
  ): void {
    // Un fil archivé qu'on touche redevient ACTIF : le journal porte son fil entier (`conversations-disk`).
    // Il n'est donc plus ni servi depuis son archive, ni candidat à l'éviction.
    this.archivesRelues.delete(id)
    this.oublierArchive(id)
    this.revisions.set(id, this.revision(id) + 1)
    this.onChange?.({
      id,
      // Jamais de relecture ici : un fil absent du store est une suppression, pas un fil à charger.
      conversation: this.conversations.get(id),
      urgency,
      ...(journal ? { journal } : {})
    })
  }

  /** Crée une nouvelle conversation vide et la stocke. */
  create(p: {
    title: string
    provider: string
    modeleChoisi?: ModeleDeConversation
    modeleSousAgents?: ModeleDeConversation
    autoKaizen?: AutoKaizenConversationLink
    /**
     * Dossier de travail dès la création (tâche planifiée « nouvelle conversation »). Même
     * invariant que le champ : seul un CHEMIN est retenu, un libellé est ignoré ici.
     */
    projectPath?: string
    enCoulisses?: true
  }): Conversation {
    // Le voisinage n'est plus JETE ici : `indexerMessage` l'ALIMENTE message par message.
    // Le jeter coutait ~90 ms de reconstruction par tour, synchrones dans le processus
    // principal -- le poste dominant du gel de l'interface.
    const ts = this.now()
    const id = this.nextUniqueConversationId()
    const dossier = estCheminDeDossier(p.projectPath)
      ? canonicalProjectPath(p.projectPath)
      : undefined
    const modeleChoisi = copierModele(p.modeleChoisi)
    const modeleSousAgents = copierModele(p.modeleSousAgents)
    const conversation: Conversation = {
      schemaVersion: 3,
      id,
      title: p.title,
      provider: modeleChoisi?.provider ?? p.provider,
      ...(modeleChoisi ? { modeleChoisi } : {}),
      ...(modeleSousAgents ? { modeleSousAgents } : {}),
      messages: [],
      ...(p.autoKaizen ? { autoKaizen: p.autoKaizen } : {}),
      ...(dossier ? { projectPath: dossier } : {}),
      // Privé aussi : le Board partagé et le village des collègues ne lisent que ce drapeau.
      ...(p.enCoulisses ? { enCoulisses: true as const, prive: true } : {}),
      createdAt: ts,
      updatedAt: ts
    }
    this.conversations.set(conversation.id, conversation)
    this.changed(conversation.id)
    return conversation
  }

  /**
   * Le plus petit identifiant que ce store s'autorise encore a attribuer.
   *
   * Rendu pour que la couche disque le PERSISTE : sans ca le plancher repart de zero a chaque
   * demarrage, et un identifiant supprime redevient attribuable -- le defaut meme qu'il corrige.
   */
  idFloor(): number {
    return this.nextId
  }

  /**
   * Bascule des fils ACTIFS hors de la mémoire, une fois leur archive écrite sur le disque : le store ne
   * garde plus que leur résumé et leur texte, et `get` les relit au besoin. Aucun événement : le disque
   * porte déjà l'archive. Rend le nombre basculé.
   */
  archiverFils(ids: readonly string[]): number {
    let basculees = 0
    for (const id of ids) {
      const fil = this.conversations.get(id)
      if (!fil || this.archivesRelues.has(id)) continue
      this.archives.set(id, this.filArchive(fil))
      this.conversations.delete(id)
      basculees += 1
    }
    return basculees
  }

  /**
   * Ajoute les conversations ARCHIVÉES relues APRÈS le démarrage (`conversations-disk.ts`).
   *
   * Aucun événement de changement : elles viennent du disque, les y réécrire n'aurait aucun sens.
   * Une conversation déjà présente GAGNE toujours — elle a été relue de l'instantané ou du journal,
   * donc elle est au moins aussi récente que son archive. Rend le nombre réellement ajouté.
   */
  // fix-ok: cause mesurée — ce passage gardait le fil ENTIER de chaque archive dans `conversations` ;
  // banc avant (scripts/banc-memoire-conversations.mjs, 1103 archives) : heap +342,8 Mo, RSS +453,4 Mo.
  // Désormais seul le résumé et le texte restent ; le fil entier se relit par `get`.
  integrerArchives(archivees: readonly Conversation[]): number {
    let ajoutees = 0
    for (const conversation of archivees) {
      if (this.connait(conversation.id)) continue
      this.archives.set(conversation.id, this.filArchive(conversation))
      // Les index de recherche déjà construits absorbent ces messages, comme ceux d'un tour.
      for (const message of conversation.messages)
        this.recherche.indexerMessage(conversation.id, message.content)
      const numero = Number(conversation.id.replace(/^conv-/, ''))
      if (Number.isSafeInteger(numero)) this.raiseIdFloor(numero + 1)
      ajoutees += 1
    }
    return ajoutees
  }

  /** Releve le plancher (jamais le baisse) depuis une valeur persistee. */
  raiseIdFloor(valeur: number): void {
    if (Number.isSafeInteger(valeur) && valeur > this.nextId) this.nextId = valeur
  }

  /** Alloue un id de conversation sans collision, même après épuisement du compteur sûr. */
  private nextUniqueConversationId(): string {
    while (Number.isSafeInteger(this.nextId)) {
      const candidate = `conv-${this.nextId++}`
      if (!this.connait(candidate)) return candidate
    }
    let candidate: string
    do {
      candidate = `conv-${randomUUID()}`
    } while (this.connait(candidate))
    return candidate
  }

  private hasMessageId(candidate: string): boolean {
    return this.filsSansTri().some((conversation) =>
      conversation.messages.some(({ messageId }) => messageId === candidate)
    )
  }

  private nextUniqueMessageId(conversation: Conversation): string {
    let ordinal = conversation.messages.length + 1
    while (Number.isSafeInteger(ordinal)) {
      const deterministic = `message-${conversation.id}-${ordinal++}`
      if (!this.hasMessageId(deterministic)) return deterministic
    }
    let candidate: string
    do {
      candidate = `message-${randomUUID()}`
    } while (this.hasMessageId(candidate))
    return candidate
  }

  /** Ajoute un message à une conversation existante et met à jour updatedAt. Jette si l'id est inconnu. */
  append(
    id: string,
    m: {
      role: 'user' | 'assistant'
      content: string
      attachments?: AttachmentMeta[]
      /** Écrit pendant un tour : ce message oriente, il ne répond pas (cf. `Msg.orientation`). */
      orientation?: boolean
      /**
       * Insère le message JUSTE AVANT la réponse encore en cours, au lieu de l'ajouter en fin de fil.
       *
       * Défaut vécu (2026-09-01) : « j'ai écrit un message et il se passe rien ». La
       * consigne injectée pendant un tour était reçue et traitée, mais elle s'écrivait APRÈS le
       * brouillon de réponse posé par `beginTurn` — donc sous une réponse qui répondait déjà.
       * L'utilisateur voyait sa phrase en dernier, avec rien en dessous.
       */
      avantLaReponseEnCours?: boolean
      /**
       * AVIS DE L'APP SUR LE TOUR (rangement de la conversation) : il passe AU-DESSUS de la reponse
       * du tour, que celle-ci soit vide, en cours d'ecriture ou deja terminee.
       *
       * Defaut mesure (tour 2fefb532-3b2c-489c-9bc4-ef90c6ee4eba, 2026-09-27) : le rangement
       * differe ecrit son avis APRES la fin du tour, donc sous une reponse qui n'est plus vierge.
       * `avantLaReponseEnCours` ne jouait pas, l'avis finissait DERNIER message de l'agent, et le
       * champ pre-rempli comme le mode auto — qui lisent le dernier message de l'agent — perdaient la
       * suite `AUTOWIN_PROMPT_V1` du tour. Chaine arretee sans un mot (saisie ts 1790525003939).
       *
       * Reserve aux avis de l'APP : une consigne de l'utilisateur garde la regle ci-dessous
       * (sous un brouillon deja lu).
       */
      auDessusDeLaReponseDuTour?: boolean
      /** Récapitulatif de reprise de ce chantier (cf. `Msg.repriseDuChantier`). */
      repriseDuChantier?: string
    }
  ): Conversation {
    // Le voisinage n'est plus JETE ici : `indexerMessage` l'ALIMENTE message par message.
    // Le jeter coutait ~90 ms de reconstruction par tour, synchrones dans le processus
    // principal -- le poste dominant du gel de l'interface.
    const conversation = this.get(id)
    if (!conversation) {
      throw new Error(`Conversation inconnue: ${id}`)
    }
    const ts = this.now()
    // LA RÉPONSE EN COURS N'EST PAS UN VOISIN COMME LES AUTRES : quand on demande l'insertion,
    // le brouillon de réponse posé par `beginTurn` (dernier message, encore `streaming`) doit
    // RESTER en dessous, sinon la consigne se lit après la réponse qui la traite.
    const dernier = conversation.messages.at(-1)
    /*
     * LA POSITION DEPEND DE CE QUE L'UTILISATEUR A DEJA LU, PAS D'UN CAMP CHOISI UNE FOIS.
     *
     * Deux defauts opposes ont fait osciller cette ligne, parce qu'on decidait SANS REGARDER le
     * brouillon :
     *  - brouillon encore VIDE (2026-09-11) : tout le texte du tour arrivera APRES, donc
     *    poser la consigne sous lui la met sous une reponse qui la traite deja -- « comme un cheveu
     *    sur la soupe ». Elle doit passer AVANT.
     *  - brouillon DEJA ECRIT (2026-09-15) : l'utilisateur a lu la reponse en cours et
     *    ecrit ensuite. La remonter au-dessus de ce qu'il vient de lire est un saut en arriere :
     *    « il aurait du apparaitre tout en bas du fil ». Elle reste EN FIN de fil.
     *
     * Le texte en cours de tour vit dans `parts` (`content` n'est ecrit qu'a la cloture) : c'est
     * donc `parts` qu'on interroge, jamais `content`.
     *
     * La réponse et les consignes restent contiguës : à la relecture, `couperAuxConsignes` répartit
     * les parts de cette réponse autour des consignes.
     */
    const brouillonEnCoursEstVierge =
      dernier?.role === 'assistant' &&
      dernier.status === 'streaming' &&
      !dernier.content?.trim() &&
      !flattenChatParts(dernier.parts ?? []).trim()
    let rangReponseEnCours =
      m.avantLaReponseEnCours && brouillonEnCoursEstVierge ? conversation.messages.length - 1 : -1
    if (m.auDessusDeLaReponseDuTour) {
      // Un avis sous une consigne deviendrait la cible des prochains blocs du tour.
      // L'écran les ignorerait car cet avis est déjà clos et sans turnId.
      const rang = rangAuDessusDesConsignes(conversation.messages)
      const reponse = conversation.messages[rang]
      if (reponse?.role === 'assistant' && reponse.turnId) rangReponseEnCours = rang
    }
    const previous =
      rangReponseEnCours >= 0 ? conversation.messages[rangReponseEnCours - 1] : dernier
    const message: Msg = {
      messageId: this.nextUniqueMessageId(conversation),
      ...(previous?.messageId ? { parentMessageId: previous.messageId } : {}),
      role: m.role,
      content: m.content,
      ts,
      ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      ...(m.orientation ? { orientation: true as const } : {}),
      ...(m.repriseDuChantier ? { repriseDuChantier: m.repriseDuChantier } : {})
    }
    const coupure =
      m.orientation && rangReponseEnCours < 0
        ? pointDeCoupure(reponseAuDessusDesConsignes(conversation.messages))
        : undefined
    if (coupure !== undefined) message.coupeLaReponse = coupure
    if (rangReponseEnCours >= 0) conversation.messages.splice(rangReponseEnCours, 0, message)
    else conversation.messages.push(message)
    this.recherche.indexerMessage(conversation.id, message.content)
    conversation.updatedAt = ts
    // Une INSERTION ne se diffuse pas comme un ajout : `append-messages` remettrait le message en
    // fin de fil au rejeu du journal. On republie donc la conversation entière (cas rare : une
    // consigne injectée), au lieu d'un delta qui mentirait sur l'ordre.
    if (rangReponseEnCours >= 0) this.changed(id, 'immediate')
    else
      this.changed(id, 'immediate', {
        op: 'append-messages',
        messages: [structuredClone(message)],
        updatedAt: ts
      })
    return conversation
  }

  /**
   * LE message « Reprise du fil » d'UN chantier : ajouté au premier redémarrage, puis MIS À JOUR en
   * place aux suivants, au lieu d'empiler une bulle de plus en bas du fil à chaque fois.
   *
   * Vécu (2026-10-13) : deux redémarrages, deux bulles pour le même chantier, et la
   * dernière cachait à l'écran le tour encore vivant. `composer` reçoit le texte déjà montré (ou
   * `undefined` la première fois) et rend le texte complet : le fusionner sans rien perdre est son
   * affaire (`fusionnerRepriseDuFil`). Un ancien récapitulatif SANS repère n'est pas adopté : rien ne
   * dit à quel chantier il appartenait.
   */
  noterRepriseDuChantier(
    id: string,
    runId: string,
    composer: (precedent: string | undefined) => string
  ): 'ajoute' | 'mis-a-jour' {
    const conversation = this.get(id)
    if (!conversation) {
      throw new Error(`Conversation inconnue: ${id}`)
    }
    let existant: Msg | undefined
    for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
      const message = conversation.messages[index]
      if (message.role === 'assistant' && message.repriseDuChantier === runId) {
        existant = message
        break
      }
    }
    if (!existant) {
      this.append(id, { role: 'assistant', content: composer(undefined), repriseDuChantier: runId })
      return 'ajoute'
    }
    existant.content = composer(existant.content)
    // L'écran lit `parts` avant `content` : l'ancienne version y resterait affichée.
    delete existant.parts
    this.recherche.indexerMessage(conversation.id, existant.content)
    conversation.updatedAt = this.now()
    // Une MODIFICATION en place ne se journalise pas comme un ajout : `append-messages` la
    // rejouerait en fin de fil. On republie la conversation entière (une fois par redémarrage).
    this.changed(id, 'immediate')
    return 'mis-a-jour'
  }

  /** Persiste atomiquement le message utilisateur et le brouillon assistant avant le transport. */
  beginTurn(
    id: string,
    user: { content: string; attachments?: AttachmentMeta[] },
    assistant: { turnId: string; runtime?: ChatTurnRuntime }
  ): Conversation {
    // Le chemin REEL des messages passe ICI, pas par `append` : l'index doit suivre celui-la
    // en premier. Corrige apres audit -- j'avais invalide les chemins que mes tests exercaient.
    // Le voisinage n'est plus JETE ici : `indexerMessage` l'ALIMENTE message par message.
    // Le jeter coutait ~90 ms de reconstruction par tour, synchrones dans le processus
    // principal -- le poste dominant du gel de l'interface.
    const conversation = this.get(id)
    if (!conversation) throw new Error(`Conversation inconnue: ${id}`)
    const ts = this.now()
    const previous = conversation.messages.at(-1)
    const userMessageId = this.nextUniqueMessageId(conversation)
    const userMessage: Msg = {
      messageId: userMessageId,
      ...(previous?.messageId ? { parentMessageId: previous.messageId } : {}),
      role: 'user',
      content: user.content,
      ts,
      ...(user.attachments?.length ? { attachments: user.attachments } : {})
    }
    conversation.messages.push(userMessage)
    this.recherche.indexerMessage(conversation.id, userMessage.content)
    const retitre = this.titreApresLeMessage(conversation, userMessage, ts)
    const turn = createChatTurn(assistant.turnId, assistant.runtime)
    const assistantMessage: Msg = {
      messageId: this.nextUniqueMessageId(conversation),
      parentMessageId: userMessageId,
      role: 'assistant',
      content: '',
      ts,
      turnId: turn.turnId,
      status: turn.status,
      parts: turn.parts,
      ...(turn.runtime ? { runtime: turn.runtime } : {})
    }
    conversation.messages.push(assistantMessage)
    this.recherche.indexerMessage(conversation.id, assistantMessage.content)
    conversation.schemaVersion = 3
    conversation.updatedAt = ts
    this.changed(id, 'immediate', {
      op: 'append-messages',
      messages: [structuredClone(userMessage), structuredClone(assistantMessage)],
      updatedAt: ts,
      // Le titre voyage AVEC le message dans le journal : un upsert complet réécrirait tout le fil
      // à chaque tour, et sans lui le rejeu au démarrage rendrait l'ancien titre.
      ...(retitre ? { title: retitre, origineTitre: 'auto' as const } : {})
    })
    return conversation
  }

  /**
   * Un fil encore PROVISOIRE (« Nouvelle conversation ») prend le titre du premier message qui
   * lance un tour ; ensuite le titre ne bouge plus. La règle « le titre suit le dernier message »
   * a été annulée le 2026-10-28 — détail dans `titreApresMessage`.
   *
   * Ici et non dans `append` : le seul message utilisateur qu'`append` reçoit est une consigne
   * tapée PENDANT un tour (« attends », « plutôt X ») ; elle oriente le sujet du tour en cours,
   * elle ne le nomme pas. Rend le nouveau titre, déjà posé, ou `undefined` s'il n'a pas changé.
   */
  private titreApresLeMessage(
    conversation: Conversation,
    message: Msg,
    ts: number
  ): string | undefined {
    const titre = titreApresMessage({
      titre: conversation.title,
      origine: conversation.origineTitre,
      message: texteQuiNomme(message),
      autresTitres: this.filsSansTri()
        .filter((autre) => autre.id !== conversation.id)
        .map((autre) => autre.title),
      quand: new Date(ts)
    })
    if (titre === undefined) return undefined
    conversation.title = titre
    conversation.origineTitre = 'auto'
    return titre
  }

  /** Démarre une continuation explicite sans fabriquer de nouveau message utilisateur. */
  beginContinuationTurn(
    id: string,
    assistant: { turnId: string; runtime?: ChatTurnRuntime }
  ): Conversation {
    // Le chemin REEL des messages passe ICI, pas par `append` : l'index doit suivre celui-la
    // en premier. Corrige apres audit -- j'avais invalide les chemins que mes tests exercaient.
    // Le voisinage n'est plus JETE ici : `indexerMessage` l'ALIMENTE message par message.
    // Le jeter coutait ~90 ms de reconstruction par tour, synchrones dans le processus
    // principal -- le poste dominant du gel de l'interface.
    const conversation = this.get(id)
    if (!conversation) throw new Error(`Conversation inconnue: ${id}`)
    const ts = this.now()
    const previous = conversation.messages.at(-1)
    const turn = createChatTurn(assistant.turnId, assistant.runtime)
    const assistantMessage: Msg = {
      messageId: this.nextUniqueMessageId(conversation),
      ...(previous?.messageId ? { parentMessageId: previous.messageId } : {}),
      role: 'assistant',
      content: '',
      ts,
      turnId: turn.turnId,
      status: turn.status,
      parts: turn.parts,
      ...(turn.runtime ? { runtime: turn.runtime } : {})
    }
    conversation.messages.push(assistantMessage)
    this.recherche.indexerMessage(conversation.id, assistantMessage.content)
    conversation.schemaVersion = 3
    conversation.updatedAt = ts
    this.changed(id, 'immediate', {
      op: 'append-messages',
      messages: [structuredClone(assistantMessage)],
      updatedAt: ts
    })
    return conversation
  }

  /** Applique un événement au tour structuré ; les deltas demandent un checkpoint regroupé. */
  applyTurnEvent(id: string, turnId: string, eventRecu: ChatTurnEvent): Conversation {
    // Le voisinage n'est plus JETE ici : `indexerMessage` l'ALIMENTE message par message.
    // Le jeter coutait ~90 ms de reconstruction par tour, synchrones dans le processus
    // principal -- le poste dominant du gel de l'interface.
    const conversation = this.get(id)
    if (!conversation) throw new Error(`Conversation inconnue: ${id}`)
    // L'heure (rail du tour) ne reste que sur l'evenement qui OUVRE une part : c'est cet
    // evenement-la qui part au journal, et le rejeu au demarrage redonne donc la meme heure.
    const parts = reponseDuTour(conversation.messages, turnId)?.parts ?? []
    const event = sansHeureInutile(parts, eventRecu)
    const message = applyTurnEventToMessages(conversation.messages, turnId, event)
    /*
     * LE CONTENU MUTE ICI, il n'est pas pousse : `indexerMessage` doit donc etre appele DEPUIS ce
     * chemin, et pas seulement la ou un message est ajoute.
     *
     * J'avais retire l'invalidation de l'index de cette methode en ecrivant que `indexerMessage`
     * l'alimenterait -- sans le brancher ici. Le texte reellement produit par l'assistant, la plus
     * grande part du corpus, n'entrait donc JAMAIS dans les index une fois construits : la recherche
     * ratait silencieusement l'essentiel de son propre corpus. Aucun des 6060 tests ne le voyait, et
     * le commentaire affirmait le contraire de ce que le code faisait.
     */
    if (!message) throw new Error(`Tour assistant inconnu: ${turnId}`)
    /*
     * DEUX EVENEMENTS NE RACONTENT AUCUN TRAVAIL, et ne doivent donc pas bouger la date de
     * derniere touche : `resumed` (on se rebranche sur un tour, on n'a encore rien produit) et un
     * `failed` marque `transient` (refus de reprise temporaire, aucun fichier touche).
     *
     * Mesure du 2026-09-07 (`conversations.json.journal.jsonl` a 07:48:19Z) : au
     * demarrage, ces deux evenements ont ete ecrits dans 11 conversations vieilles de plusieurs
     * jours. Leur date de derniere touche a bouge, donc elles sont remontees en tete de liste ET
     * repassees en pastille jaune « termine, non lu » -- l'utilisateur a vu sa liste repeinte par
     * des evenements qui n'avaient rien produit. L'evenement reste ecrit (la trace compte), c'est
     * la DATE qui ne bouge plus. Des qu'un vrai signe de travail arrive (delta, command, done),
     * elle repart normalement.
     */
    const sansTravail =
      event.kind === 'resumed' || (event.kind === 'failed' && event.transient === true)
    if (!sansTravail) conversation.updatedAt = this.now()
    const terminal = ['done', 'failed', 'cancelled', 'interrupted'].includes(event.kind)
    /*
     * INDEXATION SUR L'EVENEMENT TERMINAL SEULEMENT -- cause mesuree du gel du chat.
     *
     * `message.content` est le texte ACCUMULE (`flattenChatParts`), et cette methode est appelee une
     * fois par TOKEN. Indexer ici a chaque delta re-tokenisait le message ENTIER a chaque token :
     * cout O(n^2) SYNCHRONE dans le processus principal, plus une entree neuve par delta dans le memo
     * `motsParMessage` (dont la clef est la CHAINE) et N copies partielles du meme message dans le
     * voisinage. Compte reel : 301 appels a `motsDe` pour 301 deltas avant, 1 apres.
     *
     * Rien n'est perdu : un tour se termine TOUJOURS par done/failed/cancelled/interrupted, et le
     * contenu complet entre dans les index a ce moment. La regression racontee juste au-dessus (le
     * texte assistant absent des index) reste couverte par le test « indexe quand meme le contenu
     * final » de `indexation-par-token.test.ts`.
     */
    if (terminal) this.recherche.indexerMessage(id, message.content)
    this.changed(id, terminal ? 'immediate' : 'checkpoint', {
      op: 'turn-event',
      turnId,
      event: structuredClone(event),
      updatedAt: conversation.updatedAt
    })
    return conversation
  }

  /** Tranches rendues au fil principal pendant l'indexation et les recherches. */
  tranchesCedees = 0
  private readonly recherche = new RechercheConversations({
    filsSansTri: () => this.filsSansTri(),
    listAvecTexte: () => this.listAvecTexte(),
    compterTranche: () => {
      this.tranchesCedees += 1
    }
  })

  indexPret(): boolean {
    return this.recherche.indexPret()
  }

  prechaufferIndex(): Promise<void> {
    return this.recherche.prechaufferIndex()
  }

  rechercherParContenu(terme: string, options?: OptionsRecherche): TrouveeParContenu[] {
    return this.recherche.rechercherParContenu(terme, options)
  }

  rechercherParContenuAsync(
    terme: string,
    options?: OptionsRecherche
  ): Promise<TrouveeParContenu[]> {
    return this.recherche.rechercherParContenuAsync(terme, options)
  }

  /**
   * Lecture À LA DEMANDE d'un fil archivé pas encore relu (`conversations-disk.ts`) : posée
   * pendant la courte relecture des archives qui suit le démarrage, retirée ensuite.
   */
  chargeurDArchive?: (id: string) => Conversation | undefined

  /** Vrai tant qu'un changement de ce fil n'est pas encore sur le disque (`conversations-disk.ts`). */
  ecritureEnAttente?: (id: string) => boolean

  /** Avance à chaque changement du fil : dit si une copie prise plus tôt est encore à jour. */
  revision(id: string): number {
    return this.revisions.get(id) ?? 0
  }

  /**
   * Résolue quand la relecture des archives est finie, avec le nombre ajouté — tout de suite sans
   * archive. Posée par `persistConversations` : le préchauffage du Board l'attend, sans
   * quoi il ne calculerait que les fils actifs et laisserait les ~800 archivés à la première ouverture.
   */
  archivesChargees: Promise<number> = Promise.resolve(0)

  /**
   * Un fil archivé non encore en mémoire est relu À LA DEMANDE depuis son archive, puis gardé entier
   * dans la limite de `LIMITE_FILS_ARCHIVES_RELUS`. Une modification le rend actif (`changed`).
   */
  get(id: string): Conversation | undefined {
    const conversation = this.conversations.get(id)
    if (conversation) {
      this.toucherRelu(id)
      return conversation
    }
    if (!this.chargeurDArchive) return undefined
    const archivee = this.chargeurDArchive(id)
    if (!archivee || archivee.id !== id) return undefined
    return this.accueillirRelu(archivee)
  }

  /** Vrai si l'id désigne un fil du store, en mémoire ou archivé : jamais réattribué. */
  connait(id: string): boolean {
    return this.conversations.has(id) || this.archives.has(id)
  }

  /** Un fil archivé relu vient d'être utilisé : il devient le plus récent, donc le dernier évincé. */
  private toucherRelu(id: string): void {
    if (!this.archivesRelues.has(id)) return
    this.archivesRelues.delete(id)
    this.archivesRelues.add(id)
  }

  /** Garde un fil archivé relu entier, et évince le plus ancien relu au-delà de la limite. */
  private accueillirRelu(fil: Conversation): Conversation {
    if (!this.archives.has(fil.id)) this.integrerArchives([fil])
    this.conversations.set(fil.id, fil)
    this.archivesRelues.add(fil.id)
    while (this.archivesRelues.size > LIMITE_FILS_ARCHIVES_RELUS) {
      const [ancien] = this.archivesRelues
      this.archivesRelues.delete(ancien)
      this.conversations.delete(ancien)
    }
    return fil
  }

  /**
   * Lecture SANS messages : le résumé de CHAQUE fil, archivé ou non, du plus récemment touché au moins
   * récent. Un fil archivé rend le résumé gardé à son archivage : il n'est pas relu pour cela.
   */
  listResumes(): ConversationResume[] {
    const resumes = [...this.conversations.values()].map((fil) => resumeDuFil(fil))
    for (const [id, archive] of this.archives) {
      if (!this.conversations.has(id)) resumes.push(archive.resume)
    }
    return resumes.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * Lecture AVEC messages : chaque fil ENTRÉ EN MÉMOIRE, entier, du plus récemment touché au moins récent.
   * Un fil archivé non relu n'y figure pas : `get` le relit, `listAvecTexte` le rend en version légère.
   * À prendre quand un message est lu AVEC ses `parts` (outils compris).
   */
  listAvecMessages(): Conversation[] {
    return this.filsTriesParTouche()
  }

  /**
   * Lecture AVEC texte : chaque fil, archivés compris, avec ses messages. Un fil archivé non relu rend sa
   * copie légère (sans `parts` ni mécanique de tour) : elle suffit à chercher et à lire un texte. Ne jamais
   * la rejouer ni la modifier : pour un fil entier, `get`.
   */
  listAvecTexte(): Conversation[] {
    return this.filsSansTri().sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Les fils en mémoire puis les archivés, sans ordre : pour un balayage qui n'a pas besoin de tri. */
  private filsSansTri(): Conversation[] {
    const fils = [...this.conversations.values()]
    for (const [id, archive] of this.archives) {
      if (!this.conversations.has(id)) fils.push(archive.fil)
    }
    return fils
  }

  /**
   * Les fils EN MÉMOIRE, du plus récemment touché au moins récent. Les deux lectures partagent cet ordre
   * sans s'appeler l'une l'autre : `listResumes` n'en garde que les métadonnées et les champs dérivés.
   */
  private filsTriesParTouche(): Conversation[] {
    return [...this.conversations.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * Alias de `listAvecMessages`, gardé tant que `conversations-disk.ts` et les tests l'appellent.
   */
  list(): Conversation[] {
    return this.listAvecMessages()
  }

  search(terme: string, options?: OptionsRecherche): ConversationRecherche[] {
    return this.recherche.search(terme, options)
  }

  searchAsync(terme: string, options?: OptionsRecherche): Promise<ConversationRecherche[]> {
    return this.recherche.searchAsync(terme, options)
  }

  /**
   * Projection légère destinée aux listes IPC : c'est le résumé de `listResumes`, sans les fils en coulisses. La liste n'a besoin
   * ni du texte des messages ni de l'historique entier, et ses champs dérivés sont déjà dans le résumé.
   */
  listSummaries(): ConversationSummary[] {
    return this.listResumes().filter((resume) => !resume.enCoulisses)
  }

  /**
   * Renomme une conversation existante et REND le titre RELU apres coup.
   *
   * Rendre `void` etait le defaut vecu : l'appelant ne voyait rien revenir, en deduisait
   * un echec, et rejouait l'appel. Un outil qui ne confirme rien pousse a reessayer. On relit donc
   * l'objet stocke — pas l'argument recu — et on rend `undefined` pour un id inconnu, ce qui est un
   * VRAI « non fait » distinguable d'un succes.
   */
  rename(id: string, title: string): { id: string; title: string } | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    conversation.title = title
    // Seuls la barre latérale et l'outil `rename_conversation` passent ici : c'est un nom donné
    // par l'utilisateur, que ses messages suivants ne réécriront plus. Le titre
    // automatique, lui, est posé par `beginTurn` sans passer par ce chemin.
    conversation.origineTitre = 'utilisateur'
    this.changed(id)
    const relue = this.get(id)
    return relue ? { id, title: relue.title } : undefined
  }

  /**
   * Range la conversation — dans un DOSSIER de travail, ou sous une CATÉGORIE de la liste.
   *
   * Le routage se fait sur la FORME de la valeur reçue, et c'est le point unique qui empêche le
   * défaut de revenir (2026-09-16) : un chemin (`D:\GIT\ContosoApp`) devient le
   * dossier de travail, tout le reste (« Perso », « Clients/Acme ») devient une simple catégorie.
   * Sans ce tri, classer sous un libellé écrivait ce libellé comme dossier de travail : le tour
   * partait quand même dans le dépôt d'Autowin, et le libellé se retrouvait proposé comme dossier
   * dans le menu « Ranger dans… ». Le tri est ICI et non chez les appelants — l'IPC, la commande
   * `classer_conversation` et le glisser-déposer passent tous par cette méthode, et une règle posée
   * dans trois appelants finit par diverger dans l'un des trois.
   *
   * Un libellé laisse le dossier de travail INTACT : c'est exactement ce que demande « dissocier le
   * CWD du nom de la catégorie » — un fil peut travailler dans `D:\GIT\ContosoApp` et être rangé
   * sous « Factures ».
   *
   * Un vrai dossier, lui, EFFACE la catégorie : la conversation se regroupe alors sous le nom de son
   * dépôt, ce qui est la contrepartie attendue de « renseigne le dossier et classe le fil dans la
   * catégorie qui porte son nom ». Une catégorie survivante la cacherait ailleurs.
   *
   * `null` la SORT des deux (retour à « Divers ») : sans ce chemin, un rangement serait définitif et
   * la seule façon d'en sortir serait de supprimer la conversation. Les champs sont effacés plutôt
   * que mis à la chaîne vide, pour qu'un `conversations.json` relu n'en garde aucune trace.
   *
   * Ne touche PAS `updatedAt` : déplacer une conversation n'est pas y travailler, et la liste est
   * triée par `updatedAt` — un rangement la ferait remonter en tête comme si elle venait de servir.
   */
  rangerDansDossier(id: string, projectPath: string | null): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    const brut = projectPath?.trim() ?? ''
    if (!brut) {
      delete conversation.projectPath
      delete conversation.categorie
    } else if (estCheminDeDossier(brut)) {
      const propre = canonicalProjectPath(brut)
      if (propre) conversation.projectPath = propre
      else delete conversation.projectPath
      delete conversation.categorie
    } else {
      // Libellé : la casse et les séparateurs sont ceux que l'utilisateur a écrits, on ne les
      // canonise pas — « Clients/Acme » n'est pas un chemin et n'a pas à en prendre la forme.
      conversation.categorie = brut
    }
    this.changed(id)
    return conversation
  }

  /**
   * LE FIL PASSE DANS SA COPIE : son dossier rangé DEVIENT la copie, pour que le dossier rangé et le
   * dossier de travail ne diffèrent jamais. Pas par `rangerDansDossier` : il effacerait la catégorie
   * posée à la main, et la copie n'est pas un nouveau rangement, c'est le même projet. Le dossier
   * d'avant n'est noté qu'au PREMIER passage : reprendre sa copie après un retour ne l'écrase pas.
   * Ne touche pas `updatedAt`, comme tout rangement. `undefined` sur un id inconnu ou un chemin
   * qui n'en est pas un.
   */
  passerDansLaCopie(
    id: string,
    copie: { chemin: string; depot: string }
  ): Conversation | undefined {
    const conversation = this.get(id)
    const chemin = canonicalProjectPath(copie.chemin)
    const depot = canonicalProjectPath(projetDuDossierJetable(copie.depot))
    if (!conversation || !chemin || !depot) return undefined
    const dejaNotee =
      conversation.copieDuFil?.chemin === chemin ? conversation.copieDuFil : undefined
    const avant = dejaNotee ? dejaNotee.dossierAvant : conversation.projectPath
    conversation.copieDuFil = {
      chemin,
      depot,
      ...(avant ? { dossierAvant: projetDuDossierJetable(avant) } : {})
    }
    conversation.projectPath = chemin
    this.changed(id)
    return conversation
  }

  /**
   * LE FIL QUITTE SA COPIE (réglage « une copie par fil » éteint) : il retrouve son dossier d'avant,
   * ou aucun s'il n'en avait pas. La copie reste notée, et sur le disque : seul le ménage des copies
   * de fil (`menage-des-copies-de-fil.ts`) la retire, une fois le fil fini et rien n'y restant à publier.
   */
  revenirDeLaCopie(id: string): Conversation | undefined {
    const conversation = this.get(id)
    const copie = conversation?.copieDuFil
    if (!conversation || !copie) return undefined
    if (copie.dossierAvant) conversation.projectPath = copie.dossierAvant
    else delete conversation.projectPath
    this.changed(id)
    return conversation
  }

  /**
   * Pose ou retire le repère visuel d'une conversation. Rend la conversation, ou `undefined` si
   * l'id est inconnu (même contrat que `rangerDansDossier` : un menu ouvert sur une conversation
   * supprimée entre-temps ne doit pas faire tomber l'application).
   *
   * Ne touche PAS `updatedAt` : marquer n'est pas travailler, et la liste est triée par
   * `updatedAt` — un simple repère la ferait remonter en tête comme si elle venait de servir.
   */
  surligner(id: string, surlignee: boolean): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    if (surlignee) conversation.surlignee = true
    else delete conversation.surlignee
    this.changed(id)
    return conversation
  }

  /** Marque la conversation active/inactive (statut manuel). Ne touche pas `updatedAt`. */
  marquerInactive(id: string, inactive: boolean): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    if (inactive) conversation.inactive = true
    else delete conversation.inactive
    this.changed(id)
    return conversation
  }

  /**
   * Marque le fil privé pour le village commun (D6). Ne touche pas `updatedAt` : masquer
   * un titre n'est pas travailler, le fil ne doit pas remonter en tête de liste.
   */
  marquerPrive(id: string, prive: boolean): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    if (prive) conversation.prive = true
    else delete conversation.prive
    this.changed(id)
    return conversation
  }

  /**
   * Allume ou éteint les réponses en page React du fil (`Conversation.uiGenerative`). Comme
   * `marquerPrive`, ne touche pas `updatedAt` : changer de format n'est pas travailler.
   */
  marquerUiGenerative(id: string, actif: boolean): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    if (actif) conversation.uiGenerative = true
    else delete conversation.uiGenerative
    this.changed(id)
    return conversation
  }

  /**
   * Choisit le compte Claude de CETTE conversation (`null` = revenir au compte de l'application).
   * Rend la conversation, ou `undefined` si l'id est inconnu — meme contrat que `surligner`.
   *
   * Ne touche PAS `updatedAt` : choisir un compte n'est pas travailler, et la liste est triee par
   * `updatedAt`.
   */
  choisirCompteClaude(id: string, accountId: string | null): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    const propre = accountId?.trim()
    if (propre) conversation.claudeAccountId = propre
    else delete conversation.claudeAccountId
    this.changed(id)
    return conversation
  }

  /**
   * Choisit le modèle de CETTE conversation (`null` = revenir au modèle par défaut de l'app).
   * Même contrat que `choisirCompteClaude` : rend la conversation, `undefined` sur un id inconnu,
   * et ne touche PAS `updatedAt` (choisir un modèle n'est pas travailler).
   *
   * Le store ne VALIDE pas le modèle contre le catalogue : il ne le connaît pas. C'est le canal
   * `os:conversations:setModel` qui refuse un modèle inconnu avant d'appeler ceci.
   */
  choisirModele(id: string, modele: ModeleDeConversation | null): Conversation | undefined {
    return this.enregistrerModele(id, 'modeleChoisi', modele)
  }

  choisirModeleSousAgents(
    id: string,
    modele: ModeleDeConversation | null
  ): Conversation | undefined {
    return this.enregistrerModele(id, 'modeleSousAgents', modele)
  }

  private enregistrerModele(
    id: string,
    champ: 'modeleChoisi' | 'modeleSousAgents',
    modele: ModeleDeConversation | null
  ): Conversation | undefined {
    const conversation = this.get(id)
    if (!conversation) return undefined
    const choix = copierModele(modele)
    if (choix) conversation[champ] = choix
    else delete conversation[champ]
    this.changed(id)
    return conversation
  }

  /** Attache un RUN.md externe à une conversation (idempotent). Jette si l'id est inconnu. */
  attachRun(id: string, runPath: string): Conversation {
    const conversation = this.get(id)
    if (!conversation) {
      throw new Error(`Conversation inconnue: ${id}`)
    }
    conversation.runPaths ??= []
    if (!conversation.runPaths.includes(runPath)) {
      conversation.runPaths.push(runPath)
      conversation.updatedAt = this.now()
      this.changed(id)
    }
    return conversation
  }

  /** Détache un RUN.md externe sans supprimer le fichier qui appartient à son outil d'origine. */
  detachRun(id: string, runPath: string): Conversation {
    const conversation = this.get(id)
    if (!conversation) {
      throw new Error(`Conversation inconnue: ${id}`)
    }
    const nextRunPaths = (conversation.runPaths ?? []).filter((path) => path !== runPath)
    if (nextRunPaths.length !== (conversation.runPaths?.length ?? 0)) {
      conversation.runPaths = nextRunPaths
      conversation.updatedAt = this.now()
      this.changed(id)
    }
    return conversation
  }

  /** Messages d'une conversation, dans l'ordre. Jette si l'id est inconnu. */
  messagesOf(id: string): Msg[] {
    const c = this.get(id)
    if (!c) throw new Error(`Conversation inconnue: ${id}`)
    return c.messages
  }

  /**
   * Forke depuis un message : crée une CONVERSATION À PART, copie de l'historique jusqu'à ce
   * message inclus. C'est le geste attendu (même comportement que Claude) — l'ancienne version
   * empilait des branches À L'INTÉRIEUR d'une conversation, ce qui obligeait à une barre d'onglets
   * pour naviguer entre des histoires invisibles depuis la liste des conversations.
   *
   * L'originale n'est pas touchée : forker n'enlève rien à ce qui existait.
   *
   * LE DOSSIER DE TRAVAIL SUIT LA BRANCHE (2026-10-21). Mesuré : `projectPath`, que
   * `dossierDuTour` relit à chaque tour, n'était pas recopié — la branche d'un fil qui travaille dans
   * `D:\GIT\Contoso` repartait dans le dossier d'Autowin sans le dire. Elle garde désormais celui de
   * sa source. `options.dossier` l'impose À LA CRÉATION (copie séparée de « revenir à ce tour » et
   * d'« essaie 3 façons ») : un second appel de rangement pouvait échouer sans être lu, et la
   * branche écrivait alors dans le dossier partagé. Un dossier imposé qui n'est pas un chemin refuse
   * la branche ENTIÈRE, avant toute création.
   *
   * La branche d'un fil qui travaille dans SA copie repart du dossier rangé AVANT la copie (aucun
   * si la source n'en avait pas), jamais de la copie elle-même :
   * tout ce qu'une copie porte appartient à son fil, et la porte de la source publierait le travail
   * de la branche comme le sien. Elle reçoit sa propre copie à son premier tour.
   * fix-ok: cause mesurée — `fork` recopiait `source.projectPath`, donc la copie de la source
   * (conversations.copie-du-fil.test.ts, « une branche d'un fil en copie… », rouge sur le code d'avant).
   */
  fork(id: string, fromMessageId: string, options: { dossier?: string } = {}): Conversation {
    const source = this.get(id)
    if (!source) throw new Error(`Conversation inconnue: ${id}`)
    if (!fromMessageId) throw new Error('fromMessageId requis') // sinon matche un message legacy sans id
    const cut = source.messages.findIndex((m) => m.messageId === fromMessageId)
    if (cut < 0) throw new Error(`Message inconnu: ${fromMessageId}`)
    if (options.dossier !== undefined && !estCheminDeDossier(options.dossier))
      throw new Error(`Dossier de la branche invalide (chemin absolu attendu) : ${options.dossier}`)

    const copieDeLaSource =
      source.copieDuFil && source.projectPath === source.copieDuFil.chemin
        ? source.copieDuFil
        : undefined
    const forked = this.create({
      title: forkTitle(source.title),
      provider: source.provider,
      modeleChoisi: source.modeleChoisi,
      modeleSousAgents: source.modeleSousAgents,
      projectPath:
        options.dossier ?? (copieDeLaSource ? copieDeLaSource.dossierAvant : source.projectPath)
    })
    // Copie jusqu'au point de fork INCLUS. Les identifiants de message sont régénérés : deux
    // conversations ne doivent jamais partager un messageId (le fork suivant viserait les deux).
    const copiedMessages = source.messages.slice(0, cut + 1)
    const messageIds = new Map<string, string>()
    // UN seul balayage du corpus pour les N ids alloues, au lieu d'un par message copie : c'est le
    // seul point reellement quadratique du store. Le Set est EPHEMERE (il meurt avec l'appel) —
    // aucun invariant d'unicite n'est tenu entre deux appels, ce qui serait la vraie fuite.
    const allocatedIds = this.allMessageIds()
    const generatedIds = copiedMessages.map((message) => {
      const generatedId = this.nextUniqueForkMessageId(allocatedIds)
      allocatedIds.add(generatedId)
      if (message.messageId) messageIds.set(message.messageId, generatedId)
      return generatedId
    })
    forked.messages = copiedMessages.map((message, index) => ({
      ...message,
      messageId: generatedIds[index],
      parentMessageId: message.parentMessageId
        ? messageIds.get(message.parentMessageId)
        : undefined,
      // Le journal d'un tour est rangé PAR CONVERSATION : celui d'un message copié n'existe pas
      // sous le fork. On note donc QUI le possède, pour que la loupe aille le lire au bon endroit
      // au lieu de chercher sous le fork et de retomber sur un run étranger.
      // Un fork de fork propage le propriétaire D'ORIGINE, pas l'intermédiaire.
      ...(message.turnId ? { turnConversationId: message.turnConversationId ?? source.id } : {})
    }))
    forked.forkedFrom = { conversationId: source.id, messageId: fromMessageId }
    forked.updatedAt = this.now()
    this.changed(forked.id)
    return forked
  }

  /**
   * IMPORTE un transcript déjà lu (session Claude `~/.claude/projects/....jsonl`, plein texte) en
   * conversation Autowin. Après `fork()`, c'est le second cas qui crée une conversation AVEC
   * messages — mais ici la conversation est NEUVE : les ids déterministes (`message-<conv>-<n>`)
   * sont exactement ceux que `hydrate` alloue, donc uniques (l'id de conversation l'est) et
   * acceptés tels quels par le validateur disque.
   *
   * `projectPath` passe par `rangerDansDossier` : même frontière chemin/libellé que partout —
   * le `cwd` d'un transcript est un chemin, mais la frontière n'est pas re-décidée ici.
   * Chaque message est indexé (`indexerMessage`) : des index de recherche déjà construits doivent
   * ABSORBER l'import, sinon la conversation importée serait introuvable jusqu'au redémarrage.
   */
  importerTranscript(p: {
    title: string
    provider: string
    projectPath?: string
    messages: ReadonlyArray<{ role: 'user' | 'assistant'; content: string; ts: number }>
  }): Conversation {
    const conversation = this.create({ title: p.title, provider: p.provider })
    conversation.messages = p.messages.map((message, index) => ({
      messageId: deterministicMessageId(conversation.id, index),
      role: message.role,
      content: message.content,
      ts: message.ts
    }))
    for (const message of conversation.messages) {
      this.recherche.indexerMessage(conversation.id, message.content)
    }
    if (p.projectPath) this.rangerDansDossier(conversation.id, p.projectPath)
    conversation.updatedAt = this.now()
    // fix-ok: gel mesuré 2032 ms (sonde cdp-import-transcript-proof, 2026-09-23) — 'immediate'
    // écrivait les 25 Mo importés au journal en SYNCHRONE sur le fil principal ; 'checkpoint'
    // diffère l'écriture (asynchrone), et la création ci-dessus reste 'immediate' (quelques octets).
    this.changed(conversation.id, 'checkpoint')
    return conversation
  }

  /**
   * IMPORTE des fils venus d'un AUTRE poste (paquet d'export, `conversations/paquet-de-fil.ts`).
   * Chaque fil reçoit d'abord un id NEUF de ce store, puis `preparer` construit leur contenu avec la
   * correspondance complète : un chef cite ses lots, et l'inverse.
   *
   * Tout ou rien : un seul fil que `estLisible` (le validateur du disque) refuse ferait écarter TOUT
   * le fichier des conversations au démarrage suivant (`ecarterStoreIllisible`). L'import est alors
   * défait, fils réservés compris, et l'erreur remonte.
   */
  importerFils(
    sources: ReadonlyArray<Pick<Conversation, 'id' | 'title' | 'provider'>>,
    preparer: (ids: ReadonlyMap<string, string>) => readonly Conversation[],
    estLisible: (conversation: Conversation) => boolean
  ): Conversation[] {
    const ids = new Map<string, string>()
    try {
      for (const source of sources)
        ids.set(source.id, this.create({ title: source.title, provider: source.provider }).id)
      const reserves = new Set(ids.values())
      const prets = preparer(ids).map((pret) => {
        if (!reserves.has(pret.id)) throw new Error(`fil ${pret.id} non réservé par cet import`)
        const { projectPath: brut, ...reste } = pret
        const projectPath = estCheminDeDossier(brut) ? canonicalProjectPath(brut) : undefined
        const fil: Conversation = { ...reste, ...(projectPath ? { projectPath } : {}) }
        if (!estLisible(fil))
          throw new Error(`le fil « ${fil.title} » serait illisible sur le disque : import annulé`)
        return fil
      })
      return prets.map((fil) => {
        const cible = this.conversations.get(fil.id)
        if (!cible) throw new Error(`fil ${fil.id} disparu pendant l'import`)
        Object.assign(cible, fil)
        for (const message of cible.messages)
          this.recherche.indexerMessage(cible.id, message.content)
        // Même raison que `importerTranscript` : des Mo écrits en différé, pas sur le fil principal.
        this.changed(cible.id, 'checkpoint')
        return cible
      })
    } catch (erreur) {
      for (const id of ids.values()) this.remove(id)
      throw erreur
    }
  }

  /** Tous les messageId du corpus, en UN balayage. Jetable : ne jamais le conserver entre appels. */
  private allMessageIds(): Set<string> {
    const ids = new Set<string>()
    for (const conversation of this.filsSansTri()) {
      for (const { messageId } of conversation.messages) if (messageId) ids.add(messageId)
    }
    return ids
  }

  private nextUniqueForkMessageId(allocatedIds: ReadonlySet<string>): string {
    let candidate: string
    do {
      candidate = `message-${randomUUID()}`
    } while (allocatedIds.has(candidate))
    return candidate
  }

  /**
   * Remet un fil sorti de la corbeille, SOUS SON IDENTIFIANT, et l'écrit en entier au journal. Refuse
   * (`false`) si l'id est déjà pris : un fil présent n'est jamais écrasé.
   */
  reinserer(fil: Conversation): boolean {
    if (this.connait(fil.id)) return false
    this.conversations.set(fil.id, fil)
    for (const message of fil.messages) this.recherche.indexerMessage(fil.id, message.content)
    this.changed(fil.id)
    return true
  }

  /** Supprime une conversation. Retourne true si elle existait. */
  remove(id: string): boolean {
    // Le voisinage conserve les mots du fil retiré. Le prochain parcours le reconstruira.
    this.recherche.oublierFil()
    // Un fil archivé non relu n'est qu'une entrée d'archive : sa suppression le retire d'ici aussi.
    const etaitRelu = this.conversations.delete(id)
    const etaitArchive = this.oublierArchive(id)
    this.archivesRelues.delete(id)
    const existed = etaitRelu || etaitArchive
    if (existed) this.changed(id)
    return existed
  }
}
