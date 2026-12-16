import { randomUUID } from 'node:crypto'
import {
  createChatTurn,
  flattenChatParts,
  rangsEffacesParLeReset,
  reduceChatTurn,
  sansHeureInutile,
  type ChatTurnEvent,
  type ChatTurnRuntime,
  type ChatTurnStatus,
  type PersistedChatPart,
  type PersistedReponseRemplacee,
  type TestDuTerminal
} from '../../shared/chat-turn'
import {
  finishedRunNotice,
  hasFinishedRunNotice,
  hasInterruptionNotice,
  interruptionNotice,
  type FinishedRunOutcome
} from '../runs/run-interruption'
import type { ChatArtifact } from '../../shared/artifacts'
import type { AutoKaizenConversationLink } from '../../shared/auto-kaizen-link'
import { canonicalProjectPath, estCheminDeDossier } from '../../shared/project-path'
import { motsDe, replier } from '../../shared/mots'
import { texteQuiNomme, titreApresMessage, type OrigineTitre } from '../../shared/titre-automatique'
import { parseAskDecision } from '../../renderer/src/components/ask-choices'
import { memeFamille } from './synonymes'
import { creerVoisinage, type IndexVoisinage } from './voisinage'
import { creerIndexInverse, type IndexInverse } from './index-inverse'
import {
  estTourCoupeParQuota,
  tourDuFil,
  type EtatDeRepriseDuFil
} from '../../shared/reprise-quota'
import { texteEnMemoire, type TexteDesArchives } from './recherche-archives'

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
 * Vrai quand le DERNIER message est un tour assistant portant une question à choix encore
 * ouverte. Un message utilisateur postérieur ferme la question : elle a été répondue. La
 * reconnaissance d'une vraie question est déléguée à `parseAskDecision` — même règle que le
 * rendu du bloc de décision (deux options minimum), pour qu'aucune pastille n'apparaisse sur
 * une question que la vue n'affiche pas comme telle.
 */
function attendUneDecision(messages: readonly Msg[]): boolean {
  // Une carte de l'app posée après la question (publication auto) ne l'a pas répondue.
  const dernier = [...messages].reverse().find((m) => !estAvisDeLApp(m))
  if (!dernier || dernier.role !== 'assistant') return false
  const parts = (dernier as { parts?: PersistedChatPart[] }).parts
  if (!Array.isArray(parts)) return false
  return parts.some(
    (part) => parseAskDecision(part as Parameters<typeof parseAskDecision>[0]) !== null
  )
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
    ...(attendUneDecision(messages) ? { lastAssistantAsksUser: true as const } : {}),
    ...(messages.some((m) => m.role === 'assistant' && m.status === 'streaming')
      ? { hasStreamingTurn: true as const }
      : {})
  }
}

/** Un passage d'une conversation qui porte le terme cherche, avec de quoi le situer. */
export interface ConversationExtrait {
  role: string
  ts: number
  extrait: string
}

/** Une conversation qui porte le terme, et les passages qui le portent. */
export interface ConversationRecherche {
  id: string
  title: string
  provider: string
  /**
   * Dossier de travail, quand la conversation en a un.
   *
   * Expose parce qu'un appelant doit pouvoir refuser de franchir cette frontiere : sans lui, le
   * rappel injecte pouvait porter un extrait du projet A dans le prompt du projet B.
   */
  projectPath?: string
  updatedAt: number
  messageCount: number
  extraits: ConversationExtrait[]
  /**
   * Densité de pertinence du meilleur message de la conversation (voir `search`).
   *
   * EXPOSE le 2026-09-09. Il etait calcule, servait au tri, puis etait JETE au retour
   * (`{ score: _score, ...reste }`). Un appelant ne pouvait donc pas distinguer « la meilleure
   * correspondance du corpus » d'une correspondance FORTE : `search` rend toujours ses trois
   * premieres, meme quand elles ne ressemblent a rien.
   *
   * Mesure qui l'a impose : le rappel injecte se declenchait sur 80,6 % des tours pour une
   * precision de 13,4 %, parce qu'il filtrait sur la LONGUEUR de la demande -- un indice sans
   * rapport avec la ressemblance. La precision etait PLATE (14 %) de 250 a 1000 caracteres, donc
   * aucun reglage de ce seuil ne pouvait aider. Le seul discriminant disponible etait ce score,
   * et il n'etait pas visible.
   *
   * Echelle : ce n'est pas une probabilite. C'est un poids de mots rares divise par la racine de
   * la longueur du message (plafonnee a 564). Il ne se compare qu'a lui-meme, d'ou la necessite de
   * calibrer tout plancher sur le corpus reel plutot que de choisir un chiffre rond.
   */
  score: number
}

/**
 * Les mots CHERCHABLES d'une demande.
 *
 * La recherche prenait la demande comme UNE chaine : « remake les pastilles de couleurs » ne
 * trouvait rien, alors que « code couleur de la pastille » disait exactement ce qu'il fallait. Une
 * demande n'est presque jamais formulee comme la reponse -- exiger la phrase entiere revenait a
 * exiger que l'utilisateur se cite lui-meme.
 *
 * Les mots de moins de trois lettres sont ecartes : « de », « la », « et » sont dans tout, donc ne
 * discriminent rien, et un mot present partout ferait remonter tout le corpus.
 */
/** Les mots de la demande, et ceux qu'on y ajoute pour rattraper une autre formulation. */
interface MotsDeRecherche {
  /** Ce que l'utilisateur a REELLEMENT ecrit. */
  demandes: string[]
  /** Ce qu'on ajoute : familles connues et voisinage appris. Moins sur, donc moins lourd. */
  elargis: string[]
}

/**
 * DEUX POIDS, PAS UN.
 *
 * Mesure sur le corpus reel (1190 conversations) : en melangeant les mots demandes et les mots
 * ajoutes, la requete montait a quarante termes -- et les conversations FOURRE-TOUT, dont un seul
 * message fait des milliers de caracteres, en contenaient forcement quatre ou cinq. Un scout de
 * veille sortait avant la conversation qui parlait justement de pastilles.
 *
 * Un mot AJOUTE est une hypothese ; un mot DEMANDE est une donnee. Les compter pareil laissait
 * l'hypothese decider.
 */
function motsCherchables(terme: string, voisinage: IndexVoisinage): MotsDeRecherche {
  // Les mots ENTIERS d'abord : le lexique des familles et l'index de voisinage sont indexes sur des
  // mots, pas sur des racines. Raciner avant de les consulter faisait chercher « worktr » dans une
  // table qui contient « worktree » -- l'expansion rendait alors silencieusement zero.
  const entiers = motsDe(terme).slice(0, 12)
  const demandes = [...new Set(entiers.map(racine))]
  const vus = new Set(demandes)
  const elargis: string[] = []
  for (const mot of entiers) {
    // Deux voisins par mot, pas trois : au-dela l'elargissement pese plus que la demande.
    // Chaque table avec SA cle : le lexique est indexe sur des mots entiers, l'index de voisinage sur
    // des racines (il est construit a partir des memes racines que la recherche). Les interroger avec
    // la mauvaise cle rend zero, sans erreur -- une expansion muette qui n'elargit rien.
    for (const proche of [...memeFamille(mot), ...voisinage.voisins(racine(mot)).slice(0, 2)]) {
      const rac = racine(proche)
      if (vus.has(rac)) continue
      vus.add(rac)
      elargis.push(rac)
    }
  }
  return { demandes, elargis: elargis.slice(0, 12) }
}

/**
 * Longueur de la racine.
 *
 * SIX lettres, et il faut dire pourquoi : neuf avaient ete essayees pour separer « conversation » de
 * « conversion », et elles cassaient `couleur`/`couleurs` et `pastille`/`pastilles` -- les deux
 * exemples qui justifient l'existence de ce mecanisme. Aucun seuil ne satisfait les deux bords :
 * « conversation » et « conversion » partagent SEPT lettres, « notification » et « notifier » SIX.
 *
 * La collision subsiste donc a ce niveau, et elle est rattrapee AILLEURS : la ponderation porte sur
 * la rarete du mot RENCONTRE (voir `motCorrespondant`), et « conversations » est omnipresent dans ce
 * corpus tandis que « notifier » est rare. C'est ce qui separe les deux cas, pas le seuil.
 *
 * Ce commentaire annonçait « neuf lettres » alors que le code en appliquait six -- un audit l'a
 * releve. Un commentaire qui decrit une valeur que le code ne porte pas est pire qu'un code nu : il
 * fait renoncer le lecteur a verifier.
 */
const SEUIL_RACINE = 6

/**
 * Une conversation dont un message porte au moins cette part des mots demandes -- ET le mot porteur
 * -- est une demande DEJA POSEE : elle passe devant le re-classement par mot porteur (fin de
 * `search`).
 *
 * Mesure du 2026-09-30, `scripts/mesure-rappel-selectif.mts --verites-seules
 * --diagnostic`, corpus reel de 795 conversations, 139 messages a verite connue (89 citent une
 * conversation, 50 reposent une demande d'un autre fil) :
 *
 *   reglage              rang 1 juste   cible montree   citations 1res   reposees 1res
 *   sans la priorite         33/118         39/139            4               30
 *   100 % des mots           40/118         47/139            4               36
 *    90 %                    40/120         48/139            4               36   <- retenu
 *    80 %                    40/121         47/139            4               36
 *    70 %                    40/120         46/139            4               36
 *   80 % SANS mot porteur    39/121         44/139            3               36
 *
 * Le resultat est PLAT de 70 a 100 % : le reglage ne decide presque rien, la condition du mot
 * porteur si (sans elle, les citations perdent un rang 1). 90 % : meilleur total montre, et le moins
 * de promotions -- donc le moins de risque sur les demandes que ce banc ne couvre pas.
 *
 * LIMITE A DIRE : la verite « demande reposee » est definie par 80 % de mots communs, un critere
 * voisin de celui-ci. Le gain sur cette colonne est donc en partie construit par la definition ; la
 * colonne « citations », independante, dit seulement que rien n'a ete perdu.
 */
const COUVERTURE_REPOSEE = 0.9
/** En dessous, « presque tous les mots » ne veut rien dire : deux mots sur deux suffiraient. */
const MOTS_MIN_DEMANDE_REPOSEE = 4

/**
 * La RACINE d'un mot : ses premieres lettres.
 *
 * « pastilles » ne trouvait pas « pastille », ni « couleurs » « couleur » : une demande est
 * rarement au meme nombre que la reponse. Tronquer garde le discriminant tout en absorbant les
 * pluriels et les accords -- et c'est un simple `indexOf`, donc instantane sur un corpus de 28 Mo
 * parcouru a chaque tour.
 *
 * Ce n'est PAS de la recherche semantique : « badges » ne trouvera jamais « pastilles ». Pour un
 * vrai synonyme, le Brain reste l'outil.
 */
function racine(mot: string): string {
  return mot.length > SEUIL_RACINE ? mot.slice(0, SEUIL_RACINE) : mot
}

/**
 * Les mots qui annoncent que ce qui precede n'est PLUS vrai.
 *
 * Un extrait coupe juste avant l'un d'eux fait passer un choix abandonne pour le choix actuel. Ce
 * n'est pas une imprecision, c'est un contresens : le lecteur agit sur une consigne revoquee.
 */
const REVIREMENTS =
  /\b(mais|cependant|toutefois|neanmoins|finalement|en fait|plutot|abandonn\w*|remplac\w*|annul\w*|revenu|desormais|depuis)\b/i

/**
 * Le mot du MESSAGE qui correspond a une racine cherchee, ou rien.
 *
 * Un `indexOf` de la racine dans le texte suffisait a savoir SI ca matche, jamais QUOI. Or c'est le
 * mot rencontre qui dit la valeur du match : « conversion » retrouve « conversations » par leurs
 * sept premieres lettres, mais « conversations » est le mot le plus frequent de ce corpus -- ce
 * match n'apprend rien. « notification » retrouve « notifier » par six lettres, et « notifier » est
 * rare : ce match, lui, vaut quelque chose.
 *
 * Ponderer la racine ne pouvait pas les distinguer : les deux partagent la MEME racine, donc la
 * meme rarete. Il faut le mot entier. C'est ce qui permet de tenir les deux bords que l'audit a
 * montres inconciliables avec un simple seuil -- separer « conversion » de « conversation » SANS
 * casser « notification » -> « notifier ».
 *
 * `motsJoints` : les mots du message dans leur ordre, joints par une espace (voir `motsMemoises`). Un mot ne
 * contient jamais d'espace (`motsDe` coupe dessus) : le premier mot qui commence par la racine est en tête de
 * la chaîne, ou juste après la première espace suivie de la racine.
 */
export function motCorrespondant(motsJoints: string, racineCherchee: string): string | undefined {
  let debut: number
  if (motsJoints.startsWith(racineCherchee)) debut = 0
  else {
    const apresEspace = motsJoints.indexOf(` ${racineCherchee}`)
    if (apresEspace < 0) return undefined
    debut = apresEspace + 1
  }
  const fin = motsJoints.indexOf(' ', debut)
  const mot = motsJoints.slice(debut, fin < 0 ? undefined : fin)
  return mot === '' ? undefined : mot
}

/**
 * La FENETRE autour du terme trouve, prise sur le texte d'ORIGINE (accents et casse intacts).
 *
 * Rendre le message entier noierait le terme dans des milliers de caracteres ; n'en rendre que le
 * terme ne dirait pas dans quelle phrase il se trouve. Les bords coupes sont marques : une
 * troncature muette se lit comme un texte complet.
 *
 * ET SURTOUT : si la suite du message REVIENT sur ce qui vient d'etre dit, la fenetre s'etend pour
 * l'inclure. Sans cela « on utilisait l'ambre [...] mais on a ABANDONNE cette convention » se
 * lisait comme une affirmation encore valide -- le mode d'echec meme que ce rappel doit eviter, et
 * qu'un simple « ... » ne signalait pas (il ne distingue pas « coupe sans consequence » de « coupe
 * au point d'inverser le sens »).
 */
function fenetre(origine: string, position: number, longueur: number): string {
  const MARGE = 120
  /** Jusqu'ou chercher un revirement au-dela de la marge : une phrase ou deux, pas le message. */
  const PORTEE_REVIREMENT = 400
  const debut = Math.max(0, position - MARGE)
  let fin = Math.min(origine.length, position + longueur + MARGE)

  // La suite immediate revient-elle sur ce qui precede ? Si oui, on l'inclut jusqu'a la fin de sa
  // phrase -- mieux vaut un extrait plus long qu'un extrait qui dit le contraire du message.
  const suite = origine.slice(fin, Math.min(origine.length, fin + PORTEE_REVIREMENT))
  // Cherche sur la forme REPLIEE : la liste est en ASCII, la suite garde ses accents. « plutôt » et
  // « néanmoins » -- les formes normales en francais -- ne matchaient pas, donc le correctif etait
  // MUET sur les connecteurs les plus courants. Les positions se correspondent : `replier` ne change
  // ni la longueur ni l'ordre des caracteres (NFD puis suppression des seuls diacritiques isoles).
  const contraste = replier(suite).match(REVIREMENTS)
  if (contraste?.index !== undefined) {
    const finDePhrase = suite.indexOf('.', contraste.index)
    const jusqua = finDePhrase >= 0 ? finDePhrase + 1 : suite.length
    fin = Math.min(origine.length, fin + jusqua)
  }

  const coeur = origine.slice(debut, fin).replace(/\s+/g, ' ').trim()
  /*
   * QUAND L'EXTRAIT S'ARRETE AVANT LA FIN, IL LE DIT — en mots, pas par trois points.
   *
   * Un « ... » ne distingue pas « coupe sans consequence » de « coupe au point d'inverser le sens ».
   * Or aucune liste de connecteurs ne captera tous les revirements : « le violet a pris sa place »
   * n'en contient aucun. Plutot que d'empiler des motifs en esperant couvrir la langue, l'extrait
   * AVOUE qu'il est partiel. Une incertitude declaree se verifie ; une affirmation tronquee, non.
   */
  const debutCoupe = debut > 0 ? '...' : ''
  const finCoupee =
    fin < origine.length
      ? ` […suite du message non montree — ouvre la conversation avant de t'y fier]`
      : ''
  return debutCoupe + coeur + finCoupee
}

/** Date du dernier tour de l'utilisateur, ou `undefined` s'il n'a encore rien écrit. */
export function lastUserMessageAt(messages: readonly Msg[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'user' && typeof message.ts === 'number') return message.ts
  }
  return undefined
}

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

// Definition UNIQUE dans `shared/project-path` : le renderer en a besoin pour la meme cle.
export { canonicalProjectPath } from '../../shared/project-path'

/**
 * Applique un événement au tour `turnId` — LA définition unique du réducteur de tour.
 *
 * Appelée par `ConversationStore.applyTurnEvent` (le direct) ET par le rejeu du journal
 * (`conversations-disk`). Les deux copies avaient déjà divergé : le direct visait le DERNIER
 * message du tour, le rejeu le PREMIER, si bien qu'une conversation portant deux messages
 * assistant sous le même `turnId` ne se rechargeait pas telle qu'elle avait été vécue.
 *
 * La règle retenue est celle du DIRECT — le dernier — parce que c'est ce que l'utilisateur a vu
 * pendant la session, et que le rejeu doit reproduire la session, pas l'inverse. Hors de ce cas
 * (un seul candidat), les deux règles coïncident.
 *
 * Mute le message en place et le retourne ; `undefined` si aucun message du tour n'existe —
 * l'appelant décide quoi en faire.
 */
/** Les parts du tour `turnId` (dernier message assistant qui le porte), sans copier la liste. */
function partsDuTour(messages: readonly Msg[], turnId: string): PersistedChatPart[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index]
    if (candidate.role === 'assistant' && candidate.turnId === turnId) return candidate.parts ?? []
  }
  return []
}

export function applyTurnEventToMessages(
  messages: readonly Msg[],
  turnId: string,
  event: ChatTurnEvent
): Msg | undefined {
  const message = [...messages]
    .reverse()
    .find((candidate) => candidate.role === 'assistant' && candidate.turnId === turnId)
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
  if (next.reponsesRemplacees?.length) message.reponsesRemplacees = next.reponsesRemplacees
  return message
}

/** Store en mémoire de conversations, avec horloge et générateur d'id injectables pour les tests. */
/**
 * Plafond d'un lot de suppression. Valeur OPÉRABLE : la confirmation nomme le nombre, et un humain
 * relit « 200 » ; au-delà, l'intention est probablement un filtre mal posé, pas une purge voulue.
 * Le refus vit dans le store, donc aucun appelant (IPC compris) ne peut le contourner.
 */
export const LOT_SUPPRESSION_MAX = 200

/**
 * Combien de fils ARCHIVÉS relus à la demande restent entiers en mémoire. Au-delà, le plus anciennement
 * relu rend sa place : il reste sur le disque, et `get` le relit encore. Un fil MODIFIÉ n'entre jamais
 * dans ce compte : il redevient actif (`changed`), donc il n'est jamais évincé.
 */
export const LIMITE_FILS_ARCHIVES_RELUS = 20

/**
 * Options des recherches : classée (`search`), littérale et par contenu. Chaque recherche ne lit que les
 * champs qui la concernent.
 */
interface OptionsRecherche {
  limite?: number
  extraitsParConversation?: number
  /**
   * Temps maximum accorde au parcours. Absent = pas de limite.
   *
   * Le cout croit avec le corpus : ~35 ms sur 1197 conversations aujourd'hui, le triple sur un
   * corpus triple. Une garantie qui depend d'une taille de donnees est un sursis, pas une
   * garantie. Sous budget, la recherche rend ce qu'elle a TROUVE au lieu de finir a tout prix.
   *
   * Compromis assume et nomme : le resultat peut etre INCOMPLET. Pour un rappel -- un confort,
   * jamais une autorite -- un resultat partiel rendu a temps vaut mieux qu'une interface qui se
   * figeait. C'est pourquoi ce budget est un PARAMETRE et non une valeur en dur : il serait
   * inacceptable pour `conversation_search`, que l'agent appelle en attendant une reponse
   * complete.
   */
  budgetMs?: number
}

/** Les deux index de la recherche classée, une fois construits. */
interface IndexRecherche {
  voisinage: IndexVoisinage
  inverse: IndexInverse
}

/** Une conversation qui porte le terme, avec le nombre de ses occurrences (recherche par contenu). */
interface TrouveeParContenu {
  id: string
  extrait: string
  occurrences: number
}

/**
 * LA RECHERCHE SE FAIT PAR TRANCHES, JAMAIS D'UN TRAIT.
 *
 * Un travail de recherche ou de construction des index rend la main au fil principal tous les
 * `MESSAGES_PAR_TRANCHE` messages, ou plus tôt après `TRANCHE_MAX_MS` de calcul continu. Mesuré sur le corpus
 * réel (1616 fils, 15 691 messages) : d'un trait, la première recherche classée bloquait le fil principal
 * 3,5 s, et chaque recherche par frappe 300 ms.
 */
const MESSAGES_PAR_TRANCHE = 48
const TRANCHE_MAX_MS = 8

/** Décide quand rendre la main : une tranche pleine de messages, ou quelques millisecondes de calcul. */
class Cadence {
  private compte = 0
  private debut = performance.now()

  /** Vrai quand il faut céder la main avant de poursuivre. */
  arret(): boolean {
    this.compte += 1
    if (this.compte < MESSAGES_PAR_TRANCHE && performance.now() - this.debut < TRANCHE_MAX_MS) {
      return false
    }
    this.compte = 0
    this.debut = performance.now()
    return true
  }
}

/**
 * Mène un travail par tranches SANS rendre la main : pour les appelants qui ne peuvent pas attendre (le rappel
 * du tour, les tests). Même résultat que `menerParTranches` ; `surTranche` compte les pauses.
 */
function menerAuBout<T>(travail: Generator<void, T, void>, surTranche?: () => void): T {
  for (let etape = travail.next(); ; etape = travail.next()) {
    if (etape.done) return etape.value
    surTranche?.()
  }
}

/**
 * Mène un travail par tranches en rendant la main au fil principal entre deux tranches : aucun appel ne garde
 * le fil principal plus longtemps qu'une tranche.
 */
async function menerParTranches<T>(
  travail: Generator<void, T, void>,
  surTranche?: () => void
): Promise<T> {
  for (let etape = travail.next(); ; etape = travail.next()) {
    if (etape.done) return etape.value
    surTranche?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/**
 * LE TERME CHERCHÉ DANS LE TEXTE BRUT, sans copie repliée.
 *
 * Chaque caractère du terme replié devient la classe des caractères BRUTS qui se replient sur lui (accents,
 * casse), suivie des marques combinantes qu'un repliage supprime. Une recherche ainsi formée trouve les mêmes
 * messages et les mêmes occurrences que chercher le terme replié dans le texte replié, sans garder une seconde
 * copie du corpus en mémoire : le cache du texte replié coûtait +90 Mo mesurés sur le corpus réel.
 *
 * Mesure sur le corpus réel (dix termes, dont accents et capitales) : mêmes messages, mêmes occurrences ;
 * 30 à 80 ms par passe, contre 270 à 340 ms pour le repliage à chaque appel.
 */
const classesDeCaracteres = new Map<string, string>()

/** Au-delà de ce point de code, aucun caractère brut ne se replie sur une lettre de base. */
const PLAFOND_REPLIAGE = 0x1eff

function motifDuTerme(terme: string): RegExp | undefined {
  const aiguille = replier(terme).trim()
  if (!aiguille) return undefined
  return new RegExp([...aiguille].map(classeDuCaractere).join(''), 'gu')
}

/** La classe d'un caractère replié : ses formes brutes, puis les marques combinantes. Calculée une fois. */
function classeDuCaractere(caractere: string): string {
  const connue = classesDeCaracteres.get(caractere)
  if (connue !== undefined) return connue
  const formes = new Set<string>([caractere])
  for (let code = 0; code <= PLAFOND_REPLIAGE; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue
    const brut = String.fromCharCode(code)
    if (replier(brut) === caractere) formes.add(brut)
  }
  const classe = `(?:[${[...formes].map(echapperDansClasse).join('')}])[\\u0300-\\u036f]*`
  classesDeCaracteres.set(caractere, classe)
  return classe
}

/** Les caractères qui ont un sens dans une classe d'expression régulière : ils se précèdent d'une barre oblique. */
const CARACTERES_A_ECHAPPER = new Set(['\\', ']', '[', '^', '-'])

function echapperDansClasse(caractere: string): string {
  return CARACTERES_A_ECHAPPER.has(caractere) ? `\\${caractere}` : caractere
}

/**
 * Un fil ARCHIVÉ tenu sans son historique complet : son résumé (`listResumes`), et ses messages réduits
 * à leur texte et à leur identité (`listAvecTexte`), qui suffisent à chercher et à lister. Le texte des
 * `parts` est déjà dans `content` (hydratation) : la structure reste à l'archive, `get` la rend.
 */
interface FilArchive {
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
function cleDesMots(message: Msg, contenu: string): string {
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
  if (source) {
    const archive = leger as MessageArchive
    archive[SOURCE_DU_TEXTE] = source
    archive[RANG_DU_TEXTE] = rang
    Object.defineProperty(leger, 'content', CONTENU_ARCHIVE)
  }
  return leger
}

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

  /** Ce qu'un fil archivé garde en mémoire, calculé pendant que son historique complet est là. */
  private filArchive(fil: Conversation): FilArchive {
    const contenus = fil.messages.map((message) =>
      typeof message.content === 'string' ? message.content : undefined
    )
    // Base indisponible : le texte reste en mémoire, la recherche ne perd rien.
    const source = this.texteDesArchives.ranger(fil.id, contenus)
      ? { texte: this.texteDesArchives, id: fil.id, numero: ++numeroDeSource }
      : undefined
    return {
      resume: resumeDuFil(fil),
      fil: { ...fil, messages: fil.messages.map((m, rang) => messageLeger(m, source, rang)) }
    }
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
  hydrate(
    saved: Conversation[],
    options?: {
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
  ): boolean {
    // Le corpus entier change de forme : la pre-selection ne peut pas etre rattrapee
    // par une mise a jour, elle est jetee.
    this.invaliderIndex()
    const resumable = options?.resumableTurnIds
    // fix-ok: cause mesurée — `hydrate` vidait `conversations` sans vider `archives` : un fil archivé de
    // l'ancien corpus restait listé (test « hydrate remplace tout le corpus », rouge avant ce correctif).
    this.conversations.clear()
    this.archives.clear()
    this.archivesRelues.clear()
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
        if (!message.parts) {
          migrated = true
          return {
            ...message,
            status: 'completed' as const,
            parts: message.content ? [{ kind: 'text' as const, text: message.content }] : []
          }
        }
        if (message.status === 'streaming') {
          migrated = true
          // Un checkpoint durable (orchestration OU appel provider direct) prouve qu'une reprise va
          // réellement prendre la main. Conserver l'état streaming intact évite deux mensonges :
          // afficher « interrompu » pendant que le CLI travaille encore, et marquer ses actions en
          // vol comme définitivement interrompues avant que leur résultat récupéré soit réinjecté.
          if (
            message.turnId &&
            (resumable?.has(message.turnId) || options?.appelChatReprenable?.(c.id, message.turnId))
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
          const runId = message.turnId
          if (!runId) return interrupted
          // Le run est-il MORT avec l'app, ou est-il allé au bout pendant son absence ? Les deux
          // sortent de `resumableTurnIds` ; seul l'état persisté du run les distingue.
          const outcome = options?.finishedRunOutcome?.(runId)
          if (outcome && hasFinishedRunNotice(interrupted.content, outcome)) return interrupted
          if (!outcome && hasInterruptionNotice(interrupted.content, runId)) return interrupted
          const notice = outcome ? finishedRunNotice(outcome) : interruptionNotice(runId)
          const parts: PersistedChatPart[] = [
            ...(interrupted.parts ?? []),
            { kind: 'text', text: notice }
          ]
          return { ...interrupted, parts, content: flattenChatParts(parts) }
        }
        return { ...message, status: message.status ?? ('completed' as const) }
      })
      // Les anciens champs de branche (`rootBranchId`, `activeBranchId`, `branches`, `branchId`)
      // sont ABANDONNÉS ici : forker crée désormais une conversation à part. On ne les recopie pas,
      // et une conversation ancienne qui en portait affiche simplement tous ses messages à la suite.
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
      /*
       * UN LIBELLÉ ÉGARÉ DANS LE DOSSIER DE TRAVAIL EST DÉPLACÉ, PAS EFFACÉ (2026-09-16).
       *
       * `projectPath` a longtemps servi AUSSI de catégorie : les fichiers déjà écrits portent donc
       * des « Perso » ou « Clients/Acme » là où un chemin est attendu. Les effacer ferait perdre
       * un rangement fait à la main ; les laisser ferait repartir le défaut à chaque lecture — ces
       * libellés remplissaient la liste des dossiers connus et faisaient croire à un dossier de
       * travail qui n'a jamais existé. On les déplace UNE fois, tels quels : la casse et les
       * séparateurs d'un libellé sont ce que l'utilisateur a écrit, ils ne se canonisent pas.
       *
       * Une `categorie` déjà présente l'emporte : elle vient d'une écriture plus récente et
       * délibérée, et fusionner deux libellés en un seul serait pire que d'en garder le bon.
       */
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
      if (
        c.schemaVersion !== 3 ||
        hadWorkspaceId ||
        legacyCategory !== undefined ||
        pathChanged ||
        // Le libellé a changé de champ (ou a seulement été détouré) : le fichier doit être réécrit,
        // sinon la migration recommencerait à chaque démarrage sans jamais être enregistrée.
        legacy.categorie !== (categorie || undefined) ||
        legacy.authorityMode !== undefined ||
        hadBranches
      ) {
        migrated = true
      }
      this.conversations.set(c.id, hydrated)
      const n = Number(c.id.replace(/^conv-/, ''))
      if (Number.isFinite(n) && n > max) max = n
    }
    /*
     * PLANCHER MONOTONE, jamais un simple recalcul.
     *
     * `max + 1` sur les conversations VIVANTES fait RECULER le compteur des qu'on supprime la plus
     * haute. Vecu le 2026-08-24 : une conversation supprimee le matin, l'identifiant redevenu libre, et
     * la conversation creee l'apres-midi l'a recupere -- avec, dans son graphe, un run de six heures
     * plus vieux portant un verdict ROUGE. L'utilisateur a legitimement lu « echec » sur un travail
     * qui n'etait pas le sien et qui, lui, tournait encore.
     *
     * La cause n'est pas la suppression : c'est qu'un identifiant reste REFERENCE par des runs
     * longtemps apres la mort de sa conversation. On ne le reattribue donc jamais.
     */
    this.nextId = Math.max(this.nextId, max + 1)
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
        this.indexerMessage(conversation.id, message.content)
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
    this.indexerMessage(conversation.id, message.content)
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
    this.indexerMessage(conversation.id, existant.content)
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
    this.indexerMessage(conversation.id, userMessage.content)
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
    this.indexerMessage(conversation.id, assistantMessage.content)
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
    this.indexerMessage(conversation.id, assistantMessage.content)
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
    const event = sansHeureInutile(partsDuTour(conversation.messages, turnId), eventRecu)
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
    if (terminal) this.indexerMessage(id, message.content)
    this.changed(id, terminal ? 'immediate' : 'checkpoint', {
      op: 'turn-event',
      turnId,
      event: structuredClone(event),
      updatedAt: conversation.updatedAt
    })
    return conversation
  }

  /**
   * Tokenisation MEMOISEE par message.
   *
   * Mesure d'un juge performance sur le corpus reel (1193 conversations, 28,8 Mo) : `search` coutait
   * ~150 ms par appel contre 40 ms avant ce chantier, parce qu'elle re-tokenisait CHAQUE message de
   * CHAQUE conversation a CHAQUE appel -- un `normalize('NFD')`, deux regex et un `Set` par message,
   * jamais mis en cache. Le commentaire de l'index de voisinage laissait croire que ce cout etait
   * couvert ; il ne l'etait pas.
   *
   * La clef est le contenu lui-meme, pas le `messageId` : un message edite change de contenu et
   * obtient donc naturellement une autre entree, sans qu'aucune invalidation soit a ecrire. Le
   * corpus est deja entierement en memoire ; ce cache ajoute les mots, pas les textes.
   *
   * Les mots sont gardés en UNE chaîne jointe par une espace, pas en tableau. Mesure du 13/11 sur le corpus
   * réel (1630 fils, 14 381 messages, 2,2 millions de mots) : le tableau pesait 150 Mo, parce que chaque
   * mot y est une sous-chaîne qui retient la copie repliée ENTIÈRE de son message, en plus du coût d'un
   * objet par mot. Jointe, la chaîne est un seul objet neuf, sans lien vers le texte replié.
   */
  private readonly motsParMessage = new Map<string, string>()

  /**
   * Pre-selection des conversations candidates.
   *
   * Repond « ces trois-la » au lieu de faire relire les 1197. Construit une fois, puis mis a jour a
   * l'AJOUT d'un message -- jamais jete. C'est ce qui supprime le parcours du corpus a chaque tour,
   * au lieu de le deporter ailleurs.
   */
  /**
   * Les deux index de la recherche classée, une fois construits. Absents tant qu'ils ne le sont pas : la
   * construction se fait par tranches (`construireIndexTranches`), jamais d'un trait sur le fil principal.
   */
  private index?: IndexRecherche
  /** Incrémenté à chaque remise à zéro : une construction interrompue n'écrit jamais dans un index neuf. */
  private generationIndex = 0
  /** La construction en cours, reprise tranche par tranche ; absente quand il n'y en a pas. */
  private constructionIndex?: Generator<void, void, void>
  /** Messages arrivés PENDANT la construction : rejoués à la fin, pour qu'aucun ne manque. */
  private fileIndex?: Array<{ id: string; contenu: string }>
  /** Le préchauffage en arrière-plan en cours : un seul à la fois. */
  private prechauffage?: Promise<void>
  /** Tranches rendues au fil principal par les recherches et les constructions (mesure et tests). */
  tranchesCedees = 0
  private readonly compterTranche = (): void => {
    this.tranchesCedees += 1
  }

  /** Vrai quand les index de la recherche classée existent : la recherche ne construit alors plus rien. */
  indexPret(): boolean {
    return this.index !== undefined
  }

  /**
   * Construit les index en arrière-plan, par tranches : le fil principal reste libre entre deux tranches.
   * Le premier calcul part au tour suivant : l'appel lui-même ne fait aucun travail, il rend tout de suite.
   * Idempotent : un préchauffage déjà en cours est attendu, et un index prêt ne coûte rien.
   */
  prechaufferIndex(): Promise<void> {
    if (this.index) return Promise.resolve()
    this.prechauffage ??= new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => menerParTranches(this.achevementIndex(), this.compterTranche))
      .then(
        () => undefined,
        // Le rappel est un confort : un échec de la construction ne fait pas échouer le tour qui l'attend. La
        // recherche classée restera indisponible, et l'erreur reste visible dans le journal.
        (erreur: unknown) => {
          console.warn('[conversations] préparation de l’index de recherche en échec', erreur)
        }
      )
      .finally(() => {
        this.prechauffage = undefined
      })
    return this.prechauffage
  }

  /**
   * Remet les index à zéro : un changement qui n'est pas un simple ajout de message (suppression, relecture
   * complète) les rendrait périmés. La prochaine recherche classée, ou le préchauffage, les reconstruit.
   */
  private invaliderIndex(): void {
    this.index = undefined
    this.constructionIndex = undefined
    this.fileIndex = undefined
    this.generationIndex += 1
  }

  /**
   * Achève la construction des index, tranche par tranche, puis les rend. Une recherche classée passe par
   * là : menée en asynchrone, elle cède la main pendant la construction.
   */
  private *achevementIndex(): Generator<void, IndexRecherche, void> {
    for (;;) {
      if (this.index) return this.index
      this.constructionIndex ??= this.construireIndexTranches()
      let etape: IteratorResult<void, void>
      try {
        etape = this.constructionIndex.next()
      } catch (erreur) {
        // Une construction qui échoue ne laisse aucun état à moitié écrit : la file et la construction repartent à zéro.
        this.invaliderIndex()
        throw erreur
      }
      if (etape.done) this.constructionIndex = undefined
      else yield
    }
  }

  /**
   * Construction des deux index à partir d'une PHOTO du corpus (fils actifs et archivés légers), par tranches
   * de messages. Les messages qui arrivent pendant la construction sont mis de côté, puis rejoués à la fin.
   */
  private *construireIndexTranches(): Generator<void, void, void> {
    const generation = this.generationIndex
    // Un message ARCHIVÉ entre dans la photo par lui-même : son texte, figé, se relit de la base au moment
    // de l'indexer, au lieu de tout le texte des archives lu d'un coup.
    const photo = this.filsSansTri().map((fil) => ({
      id: fil.id,
      contenus: fil.messages.flatMap((message): (string | Msg)[] =>
        SOURCE_DU_TEXTE in message
          ? [message]
          : typeof message.content === 'string'
            ? [message.content]
            : []
      )
    }))
    this.fileIndex = []
    // Les mots ENTIERS au decoupage, la racine fournie a part : l'index compte alors la presence des deux, ce
    // dont la ponderation par le mot rencontre a besoin pour discriminer.
    // `cle` : celle du message en cours (`cleDesMots`), lue par le découpage que le voisinage rappelle.
    let cle: string | undefined
    const voisinage = creerVoisinage((texte) => this.motsDuMessage(texte, cle), racine)
    const inverse = creerIndexInverse()
    const cadence = new Cadence()
    for (const { id, contenus } of photo) {
      for (const element of contenus) {
        const contenu = typeof element === 'string' ? element : element.content
        if (typeof contenu !== 'string') continue
        cle = typeof element === 'string' ? contenu : cleDesMots(element, contenu)
        voisinage.ajouter(contenu)
        inverse.ajouter(id, this.motsDuMessage(contenu, cle).map(racine))
        cle = undefined
        if (cadence.arret()) {
          if (generation !== this.generationIndex) return
          yield
        }
      }
    }
    if (generation !== this.generationIndex) return
    for (const { id, contenu } of this.fileIndex ?? []) {
      voisinage.ajouter(contenu)
      inverse.ajouter(id, this.motsDuMessage(contenu).map(racine))
    }
    this.fileIndex = undefined
    this.index = { voisinage, inverse }
  }

  /**
   * Enregistre un message dans les index, sans rien reconstruire. Sans effet tant que rien n'est construit ;
   * pendant une construction, le message attend sa fin.
   */
  private indexerMessage(conversationId: string, contenu: unknown): void {
    if (typeof contenu !== 'string') return
    if (this.fileIndex) {
      this.fileIndex.push({ id: conversationId, contenu })
      return
    }
    if (!this.index) return
    // Le voisinage ABSORBE le message au lieu d'etre jete : c'etait le poste dominant du gel
    // (~90 ms par tour a reconstruire tout le corpus, contre O(mots du message) ici).
    this.index.voisinage.ajouter(contenu)
    this.index.inverse.ajouter(conversationId, this.motsDuMessage(contenu).map(racine))
  }

  /** Les mots d'un message, joints par une espace (la forme gardée en cache, lue par `motCorrespondant`). */
  private motsMemoises(contenu: string, cle = contenu): string {
    const connu = this.motsParMessage.get(cle)
    if (connu !== undefined) return connu
    const mots = motsDe(contenu).join(' ')
    // Borne de securite : un corpus qui grossit ne doit pas faire grossir ce cache sans fin.
    if (this.motsParMessage.size > 40_000) this.motsParMessage.clear()
    this.motsParMessage.set(cle, mots)
    return mots
  }

  /** Les mots d'un message en tableau, pour les index : un tableau éphémère, rien n'en est gardé. */
  private motsDuMessage(contenu: string, cle = contenu): string[] {
    const joints = this.motsMemoises(contenu, cle)
    return joints === '' ? [] : joints.split(' ')
  }

  /**
   * Recherche LITTERALE, pour les termes que la tokenisation ecarte (moins de trois caracteres).
   *
   * Pas d'index, pas de voisinage, pas d'elargissement : une sous-chaine du texte, insensible aux accents
   * et a la casse. Le cout est celui d'un parcours du corpus, mene par tranches, accepte parce que ce chemin
   * est rare et qu'il remplace un resultat FAUX (« ca n'existe nulle part ») par un resultat vrai.
   */
  private *cercherLitterale(
    terme: string,
    options?: OptionsRecherche
  ): Generator<void, ConversationRecherche[], void> {
    const motif = motifDuTerme(terme)
    if (!motif) return []
    const limite = Math.max(1, Math.min(50, Math.floor(options?.limite ?? 10) || 10))
    const parConversation = Math.max(
      1,
      Math.min(20, Math.floor(options?.extraitsParConversation ?? 3) || 3)
    )
    const trouvees: ConversationRecherche[] = []
    const cadence = new Cadence()
    for (const conversation of this.listAvecTexte()) {
      const extraits: ConversationExtrait[] = []
      for (const message of conversation.messages) {
        // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
        const contenu = message.content
        if (typeof contenu !== 'string') continue
        if (cadence.arret()) yield
        motif.lastIndex = 0
        const occurrence = motif.exec(contenu)
        if (!occurrence) continue
        extraits.push({
          role: message.role,
          ts: message.ts,
          extrait: fenetre(contenu, occurrence.index, occurrence[0].length)
        })
        if (extraits.length >= parConversation) break
      }
      if (extraits.length === 0) continue
      trouvees.push({
        id: conversation.id,
        title: conversation.title,
        provider: conversation.provider,
        ...(conversation.projectPath ? { projectPath: conversation.projectPath } : {}),
        updatedAt: conversation.updatedAt,
        messageCount: conversation.messages.length,
        extraits,
        /**
         * La recherche LITTERALE ne pondere pas : le terme est present ou absent. Le score vaut donc
         * 1, une CERTITUDE de correspondance exacte, et non un zero qui ferait passer ce chemin pour
         * le plus mauvais resultat possible aupres d'un appelant qui filtre sur un plancher.
         */
        score: 1
      })
      if (trouvees.length >= limite) break
    }
    return trouvees
  }

  /**
   * TOUTES les conversations dont le CONTENU porte le terme, pour la barre laterale.
   *
   * La liste laterale est une projection LEGERE (`ConversationSummary`, sans `messages`) : la
   * recherche du renderer ne pouvait donc porter que sur le titre -- c'est-a-dire, en pratique, sur
   * le debut du premier prompt. Une conversation qui parle du terme dix messages plus loin restait
   * invisible. Ce chemin rend l'appartenance (`id`) et de quoi la MONTRER (`extrait`).
   *
   * Litterale et non ponderee, a la difference de `search` : ici on ne classe pas, on FILTRE. Un
   * elargissement au voisinage ferait surligner des conversations qui ne contiennent pas le mot
   * tape, ce qui est exactement ce que l'utilisateur ne veut pas.
   */
  rechercherParContenu(terme: string, options?: OptionsRecherche): TrouveeParContenu[] {
    return menerAuBout(this.cercherParContenu(terme, options), this.compterTranche)
  }

  /** Même résultat que `rechercherParContenu`, mené par tranches : c'est la frappe de la barre laterale. */
  rechercherParContenuAsync(
    terme: string,
    options?: OptionsRecherche
  ): Promise<TrouveeParContenu[]> {
    return menerParTranches(this.cercherParContenu(terme, options), this.compterTranche)
  }

  private *cercherParContenu(
    terme: string,
    options?: OptionsRecherche
  ): Generator<void, TrouveeParContenu[], void> {
    const motif = motifDuTerme(terme)
    if (!motif) return []
    // Plafond LARGE : ce resultat sert a surligner une liste, pas a rendre un top-N. Le borner a 50
    // (comme `search`) ferait disparaitre des conversations qui contiennent pourtant le mot.
    const limite = Math.max(1, Math.min(5_000, Math.floor(options?.limite ?? 2_000) || 2_000))
    const trouvees: TrouveeParContenu[] = []
    const cadence = new Cadence()
    for (const conversation of this.listAvecTexte()) {
      let extrait: string | undefined
      let occurrences = 0
      for (const message of conversation.messages) {
        // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
        const contenu = message.content
        if (typeof contenu !== 'string') continue
        if (cadence.arret()) yield
        motif.lastIndex = 0
        for (let occurrence = motif.exec(contenu); occurrence; occurrence = motif.exec(contenu)) {
          if (extrait === undefined) {
            extrait = fenetre(contenu, occurrence.index, occurrence[0].length)
          }
          occurrences += 1
        }
      }
      if (extrait === undefined) continue
      trouvees.push({ id: conversation.id, extrait, occurrences })
      if (trouvees.length >= limite) break
    }
    return trouvees
  }

  /** Récupère une conversation par id, ou undefined si absente. */
  /**
   * Lecture À LA DEMANDE d'un fil archivé pas encore relu (`conversations-disk.ts`) : posée
   * pendant la courte relecture des archives qui suit le démarrage, retirée ensuite.
   */
  chargeurDArchive?: (id: string) => Conversation | undefined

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
  private connait(id: string): boolean {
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

  /**
   * CHERCHER par CONTENU dans tout le corpus.
   *
   * La capacité qui manquait, et dont l'absence poussait au pire chemin. Mesuré le
   * 2026-08-26 : l'orchestrateur, incapable de retrouver de quoi parlait « remake les pastilles de
   * couleurs », a fouillé le CODE SOURCE — `find_in_files` était la seule recherche par contenu de
   * son catalogue. Vingt inspections, zéro conversation lue, un run arrêté à 0,96 $.
   *
   * Littérale et non sémantique, délibérément : le corpus est déjà en mémoire, un parcours est
   * instantané et se PROUVE par un test, là où un index sémantique ajoute une latence et un état à
   * tenir à jour. Le Brain reste là pour ce que le littéral ne sait pas trouver.
   *
   * Insensible à la casse ET aux accents : celui qui tape « a jour » cherche « à jour ». Une
   * recherche qui punit la frappe rapide n'est pas utilisée deux fois.
   */
  search(terme: string, options?: OptionsRecherche): ConversationRecherche[] {
    return menerAuBout(this.chercherClassee(terme, options), this.compterTranche)
  }

  /**
   * Même résultat que `search`, mené par tranches : le fil principal reste libre pendant la recherche et pendant
   * la construction des index. C'est la version des appelants qui tournent sur le fil principal (outil).
   */
  searchAsync(terme: string, options?: OptionsRecherche): Promise<ConversationRecherche[]> {
    return menerParTranches(this.chercherClassee(terme, options), this.compterTranche)
  }

  private *chercherClassee(
    terme: string,
    options?: OptionsRecherche
  ): Generator<void, ConversationRecherche[], void> {
    /*
     * TERME TROP COURT POUR ETRE TOKENISE : chemin LITTERAL, jamais un silence.
     *
     * Defaut vecu le 2026-08-28 : « 5A » designait une variante que l'agent avait
     * lui-meme proposee deux tours plus tot. `motsDe` ecarte les mots de moins de trois lettres --
     * regle saine pour « de / la / et » -- donc la demande ne portait AUCUN mot cherchable et
     * `search` rendait []. L'agent en a conclu l'ABSENCE : « 5A ne correspond a rien dans les 961
     * conversations ». Un faux negatif deguise en fait.
     *
     * Un terme court ne s'INDEXE pas (il voisinerait avec tout), mais il se CHERCHE : sous-chaine
     * litterale sur la forme repliee. Le terme VIDE rend toujours [] -- rendre tout le corpus ne
     * serait pas une recherche, ce serait un dump.
     *
     * Ce chemin ne touche AUCUN index : il ne construit donc rien, même la première fois.
     */
    if (motsDe(terme).length === 0) return yield* this.cercherLitterale(terme, options)
    const { voisinage: index, inverse } = yield* this.achevementIndex()
    const { demandes, elargis } = motsCherchables(terme, index)
    // Un mot demande vaut trois mots ajoutes : l'hypothese aide, elle ne decide pas.
    const POIDS_DEMANDE = 3
    const limite = Math.max(1, Math.min(50, Math.floor(options?.limite ?? 10) || 10))
    const parConversation = Math.max(
      1,
      Math.min(20, Math.floor(options?.extraitsParConversation ?? 3) || 3)
    )
    const trouvees: Array<ConversationRecherche & { score: number }> = []
    // Tenue A PART des resultats : c'est un critere de classement, pas une donnee a exposer.
    const masquesReposesParId = new Map<string, number[]>()
    // La pre-selection porte sur les mots DEMANDES et AJOUTES : une conversation absente de l'index
    // pour tous ces mots ne peut pas correspondre, il est inutile de la relire.
    const candidates = inverse.candidates([...demandes, ...elargis])
    const budget = options?.budgetMs
    // Un budget de zero ou negatif veut dire « ne cherche pas » : l'echeance est deja passee. Sans
    // ce cas explicite, `now + 0` valait `now` et le premier controle ne declenchait pas -- un
    // budget nul aurait cherche partout, ce qui est l'inverse de ce qu'il demande.
    const echeance = budget === undefined ? undefined : budget <= 0 ? 0 : Date.now() + budget
    /*
     * Le compteur porte sur les MESSAGES parcourus, pas sur les conversations.
     *
     * Compter les conversations ne garantissait l'independance qu'au NOMBRE de conversations, pas a
     * leur taille : trente-et-une conversations de plusieurs milliers de messages pouvaient etre
     * parcourues entierement entre deux consultations de l'horloge, et faire deborder le budget d'un
     * facteur non borne. Un audit l'a releve -- mon commentaire promettait « independant de la taille
     * des donnees », le code ne tenait que la moitie de cette promesse.
     *
     * Le message est l'unite de COUT reelle : c'est lui qu'on tokenise et qu'on lit.
     */
    let messagesParcourus = 0
    const cadence = new Cadence()
    const budgetEpuise = (): boolean => {
      // L'horloge n'est consultee qu'un message sur 256 : l'appeler a chaque message couterait plus
      // cher que ce qu'on economise, et 256 messages se parcourent en bien moins d'une milliseconde.
      if (echeance === undefined) return false
      if ((messagesParcourus & 255) !== 0) return false
      return Date.now() > echeance
    }
    for (const conversation of this.listAvecTexte()) {
      if (candidates && !candidates.has(conversation.id)) continue
      if (budgetEpuise()) break
      const extraits: ConversationExtrait[] = []
      /** Rangs des messages retenus : sert a chercher un revirement APRES le dernier extrait. */
      const derniersRangs: number[] = []
      /*
       * Le score est le meilleur score d'UN SEUL message, pas le cumul de la conversation.
       *
       * Mesure sur le corpus REEL (1191 conversations) : cumule, le score favorisait les
       * conversations les plus LONGUES -- elles finissent par contenir tous les mots, disperses sur
       * des centaines de messages sans rapport entre eux. « badges » remontait un scout de veille
       * avant la conversation qui expliquait justement le code couleur. Les mots comptent quand ils
       * sont ENSEMBLE : c'est la proximite qui fait le sens, pas la presence.
       */
      let meilleurScore = 0
      /** Messages qui portent presque tous les mots DEMANDES : un bit par mot demande porte. */
      const masquesReposes: number[] = []
      for (const [rang, message] of conversation.messages.entries()) {
        // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
        const contenu = message.content
        if (typeof contenu !== 'string') continue
        messagesParcourus += 1
        // Coupe AUSSI a l'interieur d'une conversation tres longue : sans cela, une seule
        // conversation de dix mille messages ignorait le budget a elle seule.
        if (budgetEpuise()) break
        if (cadence.arret()) yield
        const replie = replier(contenu)
        const motsJoints = this.motsMemoises(contenu, cleDesMots(message, contenu))
        let premierePosition = -1
        let motsIci = 0
        /*
         * La ponderation porte sur le mot RENCONTRE, pas sur la racine cherchee.
         *
         * L'audit a montre que deux exigences tiraient en sens inverse : separer « conversion » de
         * « conversation » (sept lettres communes) sans casser « notification » -> « notifier »
         * (six lettres communes). Aucun seuil de racine ne peut les satisfaire toutes deux. Mais
         * « conversations » est omnipresent ici et « notifier » est rare : c'est la rarete du mot
         * TROUVE qui les separe, et elle ne dependait pas du seuil.
         */
        const peser = (racineCherchee: string, poids: number): boolean => {
          const trouve = motCorrespondant(motsJoints, racineCherchee)
          if (!trouve) return false
          const position = replie.indexOf(racineCherchee)
          motsIci += poids * index.rarete(racine(trouve)) * index.rarete(trouve)
          if (position >= 0 && (premierePosition < 0 || position < premierePosition)) {
            premierePosition = position
          }
          return true
        }
        let masque = 0
        let couverts = 0
        for (const [i, mot] of demandes.entries()) {
          if (!peser(mot, POIDS_DEMANDE)) continue
          masque |= 1 << i
          couverts += 1
        }
        for (const mot of elargis) peser(mot, 1)
        if (premierePosition < 0) continue
        if (couverts / demandes.length >= COUVERTURE_REPOSEE) masquesReposes.push(masque)
        /*
         * NORMALISE PAR LA LONGUEUR.
         *
         * Un message de 50 000 caracteres contient forcement « pastille », « badge » et « puce » --
         * sans parler de pastilles pour autant. Une phrase de dix mots qui en contient deux, si.
         * C'est la DENSITE qui dit la pertinence, pas le compte brut.
         *
         * J'avais ecrit puis ANNULE ce critere plus tot dans ce chantier, faute d'oracle : je le
         * reglais sur un `conversations.json` en retard sur la memoire vive, qui ne contenait meme
         * pas la cible. Il revient ici mesure sur un corpus A JOUR de 1190 conversations, ou
         * l'absence de normalisation faisait sortir un scout de veille avant la conversation qui
         * parlait justement de pastilles.
         *
         * Racine carree et non division directe : penaliser proportionnellement ecraserait tout
         * message long, y compris celui qui repond vraiment.
         * BORNEE EN HAUT, et c’est aussi important que la normalisation elle-meme.
         *
         * Mesure du 2026-08-26 sur le corpus reel : sans plafond, la penalite de longueur ANEANTIT
         * le terme rare. Un oracle de 10 requetes, dont les cibles sont etablies par comptage de
         * tokens et non par intuition, donnait un rappel@8 de 7/10 sur le mot seul mais 2/10 des
         * que le mot etait pose dans une phrase -- et la phrase ramenait les MEMES quatre
         * conversations quel que soit le terme distinctif, preuve que ce terme ne pesait rien. Les
         * messages qui portaient le terme rare faisaient 1677 a 7886 caracteres (diviseur 41 a 89) ;
         * les quatre gagnantes constantes avaient une mediane de 93 a 609 (diviseur 8 a 25). Un
         * facteur onze en faveur de la brievete, quel que soit le contenu.
         *
         * Le plafond est le 3e QUARTILE mesure du corpus (564 caracteres ; q50=120, q90=1476,
         * max=160291). Au-dela de ce quartile, la longueur ne dit plus rien de la pertinence : c’est
         * la forme normale d’un message qui porte du code ou une explication. Continuer a punir
         * revient a preferer la brievete a la precision. En dessous, le comportement est INCHANGE.
         */
        const PLAFOND_LONGUEUR = 564
        const densite =
          motsIci / Math.sqrt(Math.max(60, Math.min(contenu.length, PLAFOND_LONGUEUR)))
        if (densite > meilleurScore) meilleurScore = densite
        // fix-ok: la reponse annexee au rang precedent peut etre elle-meme un resultat -- ne pas la redire.
        if (extraits.length < parConversation && !derniersRangs.includes(rang)) {
          extraits.push({
            role: message.role,
            ts: message.ts,
            extrait: fenetre(contenu, premierePosition, 0)
          })
          derniersRangs.push(rang)
          // La REPONSE qui suit la question porte le sens que la question demandait. « le code
          // couleur de la pastille » retrouve la conversation ; « ambre = en cours » est ce dont le
          // lecteur a besoin. Rendre la question sans la reponse obligerait a un second aller-retour
          // pour la moitie utile de l'echange.
          const suivant = conversation.messages[rang + 1]
          if (
            message.role === 'user' &&
            suivant?.role === 'assistant' &&
            typeof suivant.content === 'string' &&
            suivant.content.trim() &&
            extraits.length < parConversation
          ) {
            extraits.push({
              role: suivant.role,
              ts: suivant.ts,
              extrait: fenetre(suivant.content, 0, 0)
            })
            // La reponse annexee est deja citee : le revirement se cherche APRES elle, sinon il
            // la redit mot pour mot sous « [la suite revient sur ce qui precede] ».
            derniersRangs.push(rang + 1)
          }
        }
      }
      if (meilleurScore === 0) continue
      /*
       * UN REVIREMENT PEUT VIVRE DANS UN AUTRE MESSAGE.
       *
       * La fenetre ne regarde qu'un message ; or le message qui revient sur une decision ne reprend
       * presque jamais les mots de la demande -- « finalement le violet a pris la place » ne contient
       * ni « ambre » ni « pastille », donc il n'est meme pas candidat. L'audit l'a montre : le
       * rappel citait la decision initiale seule, sans rien signaler.
       *
       * On regarde donc les messages qui SUIVENT le dernier extrait retenu, et on annexe le premier
       * qui porte un connecteur de contraste. Mieux vaut un extrait de plus qu'un rappel qui affirme
       * un choix revoque.
       */
      const dernierRang = derniersRangs.at(-1)
      if (extraits.length > 0 && dernierRang !== undefined) {
        for (const suivant of conversation.messages.slice(dernierRang + 1)) {
          if (typeof suivant.content !== 'string') continue
          if (cadence.arret()) yield
          if (!REVIREMENTS.test(replier(suivant.content))) continue
          extraits.push({
            role: suivant.role,
            ts: suivant.ts,
            extrait: `[la suite revient sur ce qui precede] ${fenetre(suivant.content, 0, 0)}`
          })
          break
        }
      }
      trouvees.push({
        id: conversation.id,
        title: conversation.title,
        provider: conversation.provider,
        ...(conversation.projectPath ? { projectPath: conversation.projectPath } : {}),
        updatedAt: conversation.updatedAt,
        messageCount: conversation.messages.length,
        extraits,
        score: meilleurScore
      })
      if (masquesReposes.length) masquesReposesParId.set(conversation.id, masquesReposes)
    }
    // Classe par NOMBRE DE MOTS retrouves avant la recence : une conversation qui porte trois mots
    // de la demande l'eclaire mieux qu'une plus recente qui n'en porte qu'un.
    trouvees.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
    /*
     * RE-CLASSEMENT PAR LE MOT PORTEUR -- le tri, non le score.
     *
     * Defaut mesure le 2026-08-26 sur le corpus reel (1201 conversations, oracle de 40 cas dont les
     * cibles sont etablies par comptage de tokens). Le rappel injecte a chaque tour demande TROIS
     * conversations ; sur une demande en langage naturel, la bonne a un rang MEDIAN de 12. Il
     * regardait donc trois places pour une reponse en douzieme, et ratait 38 fois sur 40.
     *
     * La cible n’est jamais EXCLUE : a profondeur 50 la phrase retrouve presque aussi bien que le
     * mot-cle seul (33/40 contre 37/40). C’est le CLASSEMENT qui echoue, pas la recherche. Trois
     * tentatives de mieux SCORER l’ont confirme en echouant : durcir la rarete degrade (4/10 -> 3/10),
     * relever le plancher de longueur gagne deux cas sur quarante en touchant 63 % des messages, et
     * filtrer les mots non porteurs avant le score ne change rien (12/40) voire degrade (7/40).
     *
     * Ce qui marche est ailleurs : le score est un sac de mots ou le mot porteur se NOIE parmi les
     * mots d’adresse (« rappelle moi ce qu’on a dit a propos de X »), mais sa PRESENCE, elle, ne se
     * noie pas. On reprend donc les candidats plausibles et on fait passer devant ceux qui portent
     * vraiment le mot le plus rare de la demande. Mesure : 2/40 -> 25/40 sur le top-3.
     *
     * Le tri est STABLE, donc le score reste le second critere : ce re-classement ne remplace pas
     * le classement, il le corrige la ou un seul mot decide du sens.
     */
    /*
     * PROFONDEUR : 400, et non 50 comme a la premiere version.
     *
     * Anatomie mesuree des echecs, le 2026-08-26 : sur les douze cas que le re-classement ratait
     * encore, les DOUZE avaient le bon porteur -- le choix du mot n'etait plus en cause. Sept avaient
     * simplement leur cible HORS des cinquante candidats soumis au tri. Le re-classement ne remonte
     * pas ce qu'on ne lui donne pas.
     *
     *   profondeur    mot@8   phrase top-3   duree mediane (20 mesures)
     *          50     36/40      28/40            64 ms
     *         400     38/40      32/40            70 ms
     *        1200     38/40      33/40            75 ms
     *        2000     38/40      33/40           104 ms
     *      100000     38/40      33/40           176 ms
     *
     * Le gain PLAFONNE a 33/40 des qu'on depasse la taille du corpus (1201 conversations) : au-dela,
     * on paie sans rien gagner. 400 est retenu parce que son cout est mesure STABLE (+6 ms) pour
     * quatre cas gagnes, alors que le cas supplementaire coute entre +5 et +100 ms selon les mesures --
     * trop incertain pour etre paye a chaque tour de chat, ou ce calcul est synchrone.
     *
     * La borne ne depend PAS de la taille du corpus, et c'est voulu : `trouvees` ne contient que les
     * conversations de score non nul, donc une demande precise en produit peu et la borne ne mord
     * jamais ; une demande vague en produit beaucoup, et c'est precisement le cas ou il faut arreter.
     */
    const PROFONDEUR_RECLASSEMENT = 400
    // Le mot ENTIER, jamais sa racine :  tronque a six caracteres, donc « updatebanner »
    // devenait « update » -- present partout, et le re-classement ne discriminait plus rien (2/40,
    // soit aucun gain, alors que le mot entier donne 25/40). La rarete est indexee sur les deux.
    const entiers = motsDe(terme)
    // A rarete EGALE, le plus LONG. Ce depart n’est pas cosmetique :  n’indexe pas les
    // messages trop longs, or c’est justement la que vivent les termes distinctifs -- ils sont donc
    // « inconnus » de l’index, et  rend 1 pour chacun. Sans ce depart, tous les mots de la
    // demande etaient a egalite a 1 et le porteur retenu etait le PREMIER, c’est-a-dire un mot
    // d’adresse : mesure 1/40, soit pire que de ne rien faire.
    // LE PLUS LONG mot de la demande. Ce critere est un fait de LANGUE, non une propriete de
    // l’index : dans « rappelle moi ce qu’on a dit a propos de X », les mots d’adresse sont courts et
    // grammaticaux, le terme qui porte le sujet est long. Il ne depend donc pas du corpus.
    //
    // La rarete a ete essayee d’abord, et MESUREE moins bonne : 21/40 contre 25/40. Elle ne separe
    // pas -- « rappelle » vit dans 4 messages du corpus, « mutantes » et « habillage » dans 3,
    // « updatebanner » dans 1. Un mot d’adresse y est aussi rare qu’un terme technique. Pire, la
    // variante par rarete ne marchait que parce que les termes rares sont ABSENTS de l’index (voir
    // LONGUEUR_UTILE dans voisinage.ts) et recevaient donc la valeur « inconnu » : une propriete
    // accidentelle, pas un critere. Un critere explicite vaut mieux qu’un accident favorable.
    //
    // LIMITE ASSUMEE : une demande dont le sujet est un mot COURT (« le bug X ») n’en profite pas.
    // La LONGUEUR d'abord, la RARETE pour departager. Les deux comptent, et dans cet ordre :
    //   - la longueur seule echoue sur « statut zephyr », deux mots de six lettres : `reduce` garde
    //     alors le premier, qui se trouve etre le mot omnipresent. C'est `rarete-isole.test.ts`,
    //     ecrit le matin meme, qui l'a attrape -- avant publication ;
    //   - la rarete seule echoue sur une phrase d'adresse : « rappelle » vit dans 4 messages du
    //     corpus, « habillage » dans 3, « updatebanner » dans 1. Elle ne separe pas les mots
    //     d'adresse des termes techniques (21/40 contre 25/40 pour la longueur).
    /*
     * QUEL MOT DE LA DEMANDE EN PORTE LE SUJET.
     *
     * Trois signaux, et aucun ne suffit seul -- mesure du 2026-08-26 sur un oracle de 120 cas tokenise
     * EXACTEMENT comme la recherche (accents replies, memes separateurs), en conditions de production
     * (budget 60 ms) :
     *
     *   critere                                    phrase top-3
     *   la rarete seule                              74/120
     *   la longueur, puis la position a egalite      91/120
     *   rarete x longueur                            86/120
     *   rarete x (longueur + position)              113/120   <- retenu
     *
     * Pourquoi chacun echoue seul : la RARETE ne separe pas (« rappelle » vit dans 4 messages du
     * corpus, autant qu'un terme technique) ; la LONGUEUR fait perdre tout terme plus court que le mot
     * d'adresse -- les 29 echecs de ce critere faisaient presque tous SEPT lettres, contre huit a
     * « rappelle » ; la POSITION seule elirait « projet », qui termine la phrase.
     *
     * Ensemble ils se corrigent : la rarete ecarte les mots creux, la longueur et la position
     * departagent ce qui reste. Un mot d'adresse est court, tot dans la phrase, et pas rare -- il perd
     * sur les trois.
     *
     * CE QUI A REVELE CECI : mon premier oracle, de 40 cas, comptait la forme ACCENTUEE quand la
     * recherche voit la forme repliee. Sept cas sur quarante etaient invalides, et le petit oracle
     * assaini qui restait donnait 33/33 -- un score parfait qui cachait 76 % reels. Un oracle qu'on ne
     * remet pas en question est un plafond qu'on se donne.
     */
    /*
     * LA POSITION SATURE : au-dela de quelques mots, etre PLUS loin ne dit rien de plus.
     *
     * Sans plafond, le dernier mot de la demande recoit l'avantage maximal -- et dans « ... dans le
     * projet », ce dernier mot est « projet », qui n'est pas le sujet. Mesure du 2026-08-26 : sur le
     * cas « entoure », « projet » l'emportait de 0,1 point (9,3 contre 9,2).
     *
     * J'avais d'abord essaye de REDUIRE le poids de la position ; cela degrade (116 -> 114 a poids
     * demi). Le probleme n'etait pas que la position pese trop, c'est qu'elle pese SANS FIN.
     *
     *   plafond    oracle strict (120)   oracle morphologique (106)
     *     aucun         115/120                105/106
     *         6         115/120                    -
     *         5         116/120                106/106
     *         3         116/120                    -
     *
     * Cinq : une demande place son sujet apres trois a cinq mots d'adresse ; au-dela on n'observe plus
     * que la longueur de la formule. Meme saturation que pour le comptage des occurrences -- un signal
     * graduel qui cesse d'informer passe un seuil.
     */
    const POSITION_UTILE = 5
    /*
     * LE SUJET PEUT OUVRIR LA PHRASE -- mais seulement s'il se distingue.
     *
     * Angle mort trouve le 2026-08-26 : mes 120 cas employaient TOUS la meme phrase-gabarit, ou le
     * sujet SUIT la formule d'adresse. Sur onze formulations reelles, celles qui le THEMATISENT en
     * tete s'effondraient -- « X avait ete evoque, je ne sais plus quand » rendait 42/120.
     *
     * DEUX VERSIONS DE CE CORRECTIF ONT ETE JETEES AVANT CELLE-CI :
     *   1. bonus a TOUT mot en tete -- cassait deux invariants : il le donnait aussi a « rappelle ».
     *   2. bonus si la tete est STRICTEMENT la plus rare -- ne se declenchait JAMAIS dans le cas vise.
     *      Sur « zarbitro avait ete evoque je ne sais plus quand », `avait`, `ete`, `evoque`, `sais`
     *      et `quel` sont tous inconnus de l'index, donc tous a 1 comme le sujet : aucune stricte
     *      superiorite possible. Le gain que j'avais mesure venait d'autres cas. C'est le banc d'essai
     *      -- construit pour cela -- qui l'a montre.
     *
     * La condition retenue ajoute le departage qui manquait : a EGALITE de rarete, la tete doit etre
     * la plus LONGUE. Parmi des mots egalement inconnus, le plus long porte plus probablement le sujet
     * (`zarbitro` contre `avait`, `ete`, `sais`). Un mot d'adresse, lui, reste battu par la rarete.
     *
     *   bonus de tete   moyenne sur 11 formes (corpus reel, production)
     *               0        102,5/120
     *               3        110,7/120   <- retenu
     *               5        103,3/120
     *
     * COMPROMIS ASSUME : « X avait ete evoque » passe de 42 a 103 et « X : qu est ce qu on avait
     * decide » de 65 a 109, tandis que trois formes deja bonnes perdent trois a six points
     * (120 -> 115, 120 -> 117, 119 -> 113). Sauver deux formes a moitie perdues vaut mieux que
     * perfectionner celles qui marchaient.
     *
     * CE QUI RESTE : « on avait parle de X, tu te souviens ? » reste a 71 -- le sujet y est au MILIEU,
     * ni tete ni fin. Et ces onze formulations, je les ai ecrites : elles varient les structures, elles
     * ne sont pas un echantillon d'usage reel.
     */
    const BONUS_TETE = 3
    const teteEstSujet =
      entiers.length > 1 &&
      entiers[0].length >= 5 &&
      entiers
        .slice(1)
        .every(
          (m) =>
            index.rarete(m) < index.rarete(entiers[0]) ||
            (index.rarete(m) === index.rarete(entiers[0]) && m.length < entiers[0].length)
        )
    const porteurScore = (mot: string, position: number): number =>
      index.rarete(mot) *
      (mot.length +
        (position === 0 && teteEstSujet ? BONUS_TETE : Math.min(position, POSITION_UTILE)))
    let porteur = entiers[0] ?? demandes[0]
    let meilleurPorteur = -1
    for (const [position, mot] of entiers.entries()) {
      const score = porteurScore(mot, position)
      if (score >= meilleurPorteur) {
        meilleurPorteur = score
        porteur = mot
      }
    }
    const candidats = trouvees.slice(0, Math.max(limite, PROFONDEUR_RECLASSEMENT))
    // Le contenu ENTIER, pas l’extrait : un premier essai lisait les extraits, qui sont des fenetres
    // tronquees, et le mot porteur pouvait se trouver juste apres la coupe -- 4/40 au lieu de 25/40.
    /*
     * COMBIEN DE FOIS, et non PLUS SEULEMENT si. Une conversation qui traite le sujet nomme le mot
     * plusieurs fois ; celle qui l’effleure une seule.
     *
     * Anatomie mesuree des cinq derniers echecs : dans QUATRE, les trois premieres conversations
     * portaient AUSSI le porteur. Le signal binaire ne discriminait donc plus rien -- ces termes sont
     * portes par 14 a 94 conversations, tout le monde etait dans le groupe « porte », et a l’interieur
     * c’est le score seul qui decidait. Le compte redonne du relief la ou la presence est saturee.
     *
     *   cap    mot@8   phrase top-3   duree mediane
     *     -    38/40      35/40           70 ms      (presence binaire)
     *     2    39/40      35/40           76 ms
     *     3    39/40      36/40           89 ms      <- retenu
     *     5    39/40      36/40          105 ms
     *    12    39/40      36/40          118 ms
     *
     * Le cap est indispensable : sans lui, un message qui repete le mot cent fois coute cent fois
     * plus cher pour une information qu’on a des la troisieme. Au-dela de 3 on ne gagne plus rien et
     * on paie -- ce calcul est synchrone a chaque tour de chat, et 89 ms approche deja du seuil de
     * perception.
     */
    const OCCURRENCES_UTILES = 3
    // Construite une seule fois : la recompiler par message coutait plus que le test lui-meme.
    const motEntier = new RegExp(`(^|[^a-z0-9_.:-])${porteur}([^a-z0-9_.:-]|$)`, 'u')
    // fix-ok: cause mesurée — `porte` relisait chaque fil candidat par `this.get` : une recherche faisait
    // des lectures disque des fils archivés (le test « sans relire le disque » comptait ces lectures avant
    // correction). Les fils sont déjà en mémoire, ou en version texte pour les archivés.
    const parId = new Map(this.filsSansTri().map((fil) => [fil.id, fil] as const))
    const porte = function* (id: string): Generator<void, number, void> {
      const conversation = parId.get(id)
      if (!conversation) return 0
      let n = 0
      /** Le mot ENTIER a-t-il ete vu ? Le bonus s'ajoute UNE fois, apres le comptage. */
      let exact = false
      for (const message of conversation.messages) {
        // Une seule lecture : un message archivé relit son texte dans la base à chaque accès.
        const contenu = message.content
        if (typeof contenu !== 'string') continue
        if (cadence.arret()) yield
        const texte = replier(contenu)
        /*
         * LA FORME EXACTE VAUT LE PLAFOND D'OCCURRENCES.
         *
         * La recherche procede par RADICAL, ce qui est son contrat : demander « recurrent » doit
         * ramener les conversations qui parlent de recurrence. Mais a qualite egale, celle qui emploie
         * le mot EXACT traite plus surement le sujet que celle qui n'en porte qu'une variante.
         *
         * Mesure du 2026-08-26, les quatre derniers echecs de l'oracle strict : les trois conversations
         * ramenees ne portaient QUE des variantes (recurrence, segmentation, disabled), alors que les
         * cibles employaient le mot exact. Le comptage par sous-chaine ne les distinguait pas.
         *
         *   bonus   oracle strict (120)   oracle morphologique (106)
         *       0        116/120                106/106
         *       1        119/120                106/106
         *       3        120/120                106/106   <- retenu
         *       5           -                   106/106
         *
         * Trois, soit `OCCURRENCES_UTILES` : une conversation qui dit le mot exactement UNE fois pese
         * autant qu'une autre qui le mentionne en variante jusqu'au plafond. Le gain ne coute rien sur
         * l'oracle morphologique -- les variantes legitimes ne sont pas sacrifiees, elles passent
         * derriere l'exact quand il existe, et devant tout le reste sinon.
         */
        if (!exact && motEntier.test(texte)) exact = true
        let i = texte.indexOf(porteur)
        while (i !== -1) {
          n += 1
          if (n >= OCCURRENCES_UTILES)
            return n + (exact || motEntier.test(texte) ? OCCURRENCES_UTILES : 0)
          i = texte.indexOf(porteur, i + porteur.length)
        }
      }
      return n + (exact ? OCCURRENCES_UTILES : 0)
    }
    const marques: Array<{ c: ConversationRecherche & { score: number }; porte: number }> = []
    for (const c of candidats) marques.push({ c, porte: yield* porte(c.id) })
    marques.sort((a, b) => b.porte - a.porte)
    /*
     * UNE DEMANDE DEJA POSEE PASSE DEVANT LE MOT PORTEUR (2026-09-30).
     *
     * Le re-classement par mot porteur sert la demande qui NOMME un sujet parmi des mots d'adresse
     * (« rappelle-moi ce qu'on a dit a propos de X ») : le score, sac de mots, y noie X. Il ne sert
     * pas la demande qu'on REPOSE : un message d'un autre fil qui porte deja presque tous ses mots
     * EST cette demande, deja faite. Or le compte d'occurrences du porteur (plafonne a 6) favorise
     * les longues conversations qui repetent le mot, et faisait reculer le fil de la demande
     * d'origine.
     *
     * Mesure `scripts/mesure-rappel-selectif.mts --verites-seules --diagnostic`, corpus reel (795
     * conversations), 42 demandes reposees dont le fil d'origine est atteignable : ce fil est 1er
     * 30 fois apres re-classement, 35 fois au score seul, 36 avec cette priorite. Reglage et mesure :
     * COUVERTURE_REPOSEE.
     *
     * LE MESSAGE REPRIS DOIT PORTER LE MOT PORTEUR. Sans cette condition, « rappelle-moi ce qu'on a
     * dit a propos de Y » couvre 4 mots sur 5 de « rappelle-moi ce qu'on a dit a propos de X » sans
     * parler de X, et repasserait devant : exactement l'echec que le re-classement corrige.
     */
    const rangPorteur = demandes.indexOf(racine(porteur))
    const bitPorteur = rangPorteur >= 0 ? 1 << rangPorteur : 0
    const reposees =
      demandes.length >= MOTS_MIN_DEMANDE_REPOSEE && bitPorteur
        ? marques.filter(({ c }) =>
            (masquesReposesParId.get(c.id) ?? []).some((masque) => (masque & bitPorteur) !== 0)
          )
        : []
    const ordre = reposees.length
      ? [
          ...[...reposees].sort((a, b) => b.c.score - a.c.score),
          ...marques.filter((m) => !reposees.includes(m))
        ]
      : marques
    return ordre.slice(0, limite).map(({ c }) => c)
  }

  /**
   * Projection légère destinée aux listes IPC : c'est le résumé de `listResumes`. La liste n'a besoin
   * ni du texte des messages ni de l'historique entier, et ses champs dérivés sont déjà dans le résumé.
   */
  listSummaries(): ConversationSummary[] {
    return this.listResumes()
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
    const depot = canonicalProjectPath(copie.depot)
    if (!conversation || !chemin || !depot) return undefined
    const dejaNotee =
      conversation.copieDuFil?.chemin === chemin ? conversation.copieDuFil : undefined
    const avant = dejaNotee ? dejaNotee.dossierAvant : conversation.projectPath
    conversation.copieDuFil = { chemin, depot, ...(avant ? { dossierAvant: avant } : {}) }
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

  choisirModeleSousAgents(id: string, modele: ModeleDeConversation | null): Conversation | undefined {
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
      this.indexerMessage(conversation.id, message.content)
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
        for (const message of cible.messages) this.indexerMessage(cible.id, message.content)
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
   * Supprime un LOT d'ids NOMMÉS. Retourne les ids réellement supprimés, dans l'ordre reçu.
   *
   * Contrat volontairement étroit : ids inconnus ignorés, doublons dédupliqués, aucune conversation
   * non nommée touchée. Le plafond `LOT_SUPPRESSION_MAX` est un refus AVANT toute suppression —
   * un lot trop grand n'est pas tronqué en silence, il est rejeté (rien de partiel à expliquer).
   */
  removeMany(ids: readonly string[]): string[] {
    if (ids.length > LOT_SUPPRESSION_MAX) {
      throw new Error(`lot de suppression trop grand : ${ids.length} > ${LOT_SUPPRESSION_MAX}`)
    }
    const removed: string[] = []
    const vus = new Set<string>()
    for (const id of ids) {
      if (vus.has(id)) continue
      vus.add(id)
      if (this.remove(id)) removed.push(id)
    }
    return removed
  }

  /** Supprime une conversation. Retourne true si elle existait. */
  remove(id: string): boolean {
    // Une conversation part : le corpus change de forme, les index sont remis à zéro et se reconstruisent par
    // tranches à la prochaine recherche classée. Désinscrire le fil de l'index inverse ne suffit pas : le
    // voisinage garde la présence de ses mots.
    this.invaliderIndex()
    // Le cache de tokenisation garde une entree par CONTENU vu, et les etats intermediaires du
    // streaming en laissent beaucoup. Il n'etait purge nulle part : une conversation qui part est
    // le bon moment pour le remettre a plat.
    this.motsParMessage.clear()
    // Un fil archivé non relu n'est qu'une entrée d'archive : sa suppression le retire d'ici aussi.
    const etaitRelu = this.conversations.delete(id)
    const etaitArchive = this.oublierArchive(id)
    this.archivesRelues.delete(id)
    const existed = etaitRelu || etaitArchive
    if (existed) this.changed(id)
    return existed
  }
}
