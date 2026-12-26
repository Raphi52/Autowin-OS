/**
 * ASSEMBLAGE DU MESSAGE D'UN TOUR DE CHAT — extrait pour être VÉRIFIABLE.
 *
 * Ce qui vit ici y vit pour une raison précise : tout contenu qui DÉPEND du tour (état de l'app, contexte
 * récupéré, écho de mémoire) doit voyager dans le MESSAGE et jamais dans le prompt système. Mesuré le
 * 2026-07-28 : tant qu'un contenu variable était concaténé au système, `cache_read` valait 0 sur 100 % des
 * appels — ~16 k de cache réécrits à chaque tour pour répondre une phrase.
 *
 * L'extraction est née d'un défaut d'AUDIT, pas d'un goût pour l'abstraction : la présence de l'écho de
 * mémoire n'était prouvée que par un test qui LISAIT le source (`toContain('sessionMemoryBlock')`). Un tel
 * test survit à un câblage cassé. Ici l'invariant se teste sur la sortie réelle de la fonction.
 */

import { COMPACT_REQUEST } from '../../shared/context-gauge'
import { BALISE_MESSAGE_UTILISATEUR } from '../../shared/balise-message-utilisateur'
import { pagesHtmlEnTexte } from '../../shared/pages-html-pour-le-modele'
import { defautDeCloture } from '../../shared/rubriques-de-cloture'
import { type EtatPrompt, blocEtatSuivant } from './etat-diff'
import { noteRepriseApresArret } from '../app/reprise-apres-arret'
import { commandeJouee, type AutresPreuves } from '../../shared/chat-turn'
import {
  COMMANDES_DE_CAPTURE,
  rougesRestants,
  verifyPeutLeverCeRouge
} from '../../shared/preuve-du-tour'
import type { ExecutionEvidence } from '../providers/types'
import { libelleDuVerifySur } from '../commands/verify-command'
import { isShellMutation, isVerificationCommand } from '../providers/evidence-vocabulary'

export interface TurnMessageParts {
  /** État courant de l'app, sérialisé. */
  snapshot: unknown
  /**
   * DERNIER état déjà poussé dans la session REPRISE, s'il y en a un.
   *
   * Fourni, le bloc d'état devient un DIFF : la session du provider porte deja l'état complet, le
   * repousser entier le fait repayer PLEIN TARIF a chaque message (il change, donc il n'est jamais
   * mis en cache). Mesure : 3 043 caracteres d'état a chaque tour, dont
   * 2 821 (93 %) pour la seule liste des skills, qui ne bouge jamais.
   *
   * `diffEtat` existait, teste, depuis le 2026-08-31 — mais n'etait appele NULLE PART.
   */
  snapshotPrecedent?: EtatPrompt
  /** Bloc de connaissance récupérée (Brain + graphe), déjà mis en forme. Peut être vide. */
  brainContext: string
  /** Écho des faits retenus dans ce fil. Peut être vide. */
  memoryEcho: string
  /**
   * Extraits d'échanges PASSÉS que la demande suppose connus. Vide la plupart du temps.
   *
   * Injecté plutôt que laissé à un appel d'outil : le modèle ne sait pas qu'il ignore quelque
   * chose — « remake les pastilles de couleurs » se lit comme une demande complète — donc il ne
   * va pas chercher. Voir `rappel-conversations.ts`.
   */
  rappelConversations?: string
  /**
   * Messages que les agents d'AUTRES fils du même dépôt ont écrits à ce fil (`ecrire_a_un_fil`),
   * déjà mis en forme ; un message de nature « ordre » y est du travail à faire, jamais l'accord de
   * l'utilisateur. Vide la plupart du temps.
   */
  messagesDesFils?: string
  /**
   * Corps de la skill invoquée en tête du message (`/remake …`), déjà mis en forme. Vide sinon.
   *
   * Ici et non dans le `system`, pour la raison qui gouverne tout ce fichier : ce contenu APPARAÎT et
   * DISPARAÎT selon le tour, donc le mettre dans le préfixe le réécrirait à chaque invocation et tuerait
   * le cache. Conséquence voulue : le coût d'une skill n'est payé que quand elle est demandée.
   */
  skillBody?: string
  /**
   * Procédure `grow` chargée par l'app au début d'une demande d'action (`chat/grow-au-debut.ts`)
   * Entière à la première demande d'action d'une session, un rappel d'une ligne
   * ensuite. Vide pour une question, un avis ou une analyse.
   */
  growAuDebut?: string
  /**
   * Règles de travail visuel du tour (`blocVisuelDuTour`, consignes/chat-pilotage-prompt.ts) : dans
   * le message et non dans le système, qui doit rester identique d'un tour à l'autre. En reprise, le
   * texte choisi (entier ou rappel) ; sans reprise, toujours le bloc entier, que la nouvelle session
   * n'a jamais reçu.
   */
  reglesVisuelles?: string
  reglesVisuellesEntieres?: string
  /** Le fil complet, utilisé quand aucune session CLI n'est reprise. */
  history: ReadonlyArray<{
    role: string
    content: string
    /** Consigne envoyee PENDANT un tour (`directive-dans-le-fil.ts`), pas une demande de tour. */
    orientation?: boolean
    /**
     * Message de l'agent dont le tour s'est arrete avant sa fin (Stop, fermeture, erreur), relu dans
     * le store par `run-pilot-chat.ts`. Voir `reprise-apres-arret.ts`.
     */
    arrete?: boolean
    /**
     * Pieces jointes du message. Presentes ici pour etre NOMMEES dans le fil aplati : le binaire
     * lui-meme voyage a part (`attachments` du message provider), mais sans ce nom rien n'indique
     * QUEL tour portait l'image — le modele ne peut alors ni la situer, ni savoir qu'elle existe.
     */
    attachments?: ReadonlyArray<{ name: string; kind?: string }>
  }>
  /** Renseigné quand une session CLI existante est reprise : le modèle connaît déjà l'historique. */
  resumeSessionId?: string
  /** Dernier message utilisateur — le seul renvoyé quand la session est reprise. */
  lastUserMessage?: string
  /**
   * Compte-rendu d'un tour que le modèle n'a JAMAIS vu, à réinjecter quand la session est reprise.
   *
   * Constaté par l'utilisateur le 2026-08-14, dans son fil : « je vois bien qu'un `orchestrate` a été
   * lancé dans cette conversation, mais la trace fournie ne contient ni son `runId`, ni ses phases, ni
   * son résultat ». La route `explicit-skill` d'`agent-pilot` exécute l'orchestration ELLE-MÊME puis
   * rend la main AVANT tout appel au modèle : la bulle affichée est rédigée par du code. Le tour
   * suivant reprenant la session CLI et n'envoyant que le dernier message, ce tour est absent de son
   * transcript — et on lui AFFIRMAIT pourtant qu'il connaissait déjà l'historique.
   *
   * C'est le cas frère de « RESUME FANTÔME » (`agent-pilot`, mesuré le 2026-08-04 : 0 appel réellement
   * repris, 31 prompts amputés) : ne jamais prétendre au modèle qu'il sait ce qu'on ne peut pas garantir.
   */
  compteRenduNonVu?: string
  /** Ce tour REPREND un tour coupe net pour laisser passer le dernier message utilisateur. */
  tourCoupePourCeMessage?: boolean
}

/**
 * COMBIEN PESE UN TEXTE — approximation assumee, jamais presentee comme une mesure.
 *
 * Aucun tokeniseur n'est embarque cote main, et en appeler un ici couterait a chaque tour. Le
 * rapport de 4 caracteres par token est l'approximation usuelle pour du texte latin ; elle sous-
 * estime le code dense et surestime la prose. Elle n'a pas besoin d'etre juste au token pres : ce
 * qu'elle doit attraper, c'est l'ordre de grandeur — un fil de 40 messages qui pese 300 k.
 */
export const CARACTERES_PAR_TOKEN = 4

/** Poids approximatif d'un message, en tokens. */
/**
 * COUT MAJORANT D'UNE PIECE JOINTE IMAGE, EN TOKENS.
 *
 * Anthropic facture une image ~ (largeur x hauteur) / 750 tokens, apres redimensionnement au
 * plafond du modele (bord long 1568 px avant Opus 4.7, 2576 px depuis) :
 * https://platform.claude.com/docs/en/about-claude/pricing
 * Soit au pire ~ (2576 x 1449) / 750 = 4 977 tokens. On retient ce MAJORANT plutot qu'une
 * estimation fine : la borne sert a ne pas depasser la fenetre, sous-estimer y renvoie
 * directement (deux tours morts sur « Prompt is too long »).
 */
const TOKENS_PAR_PIECE_JOINTE = 5_000

/**
 * Poids d'un message pour la borne en volume — TEXTE ET PIECES JOINTES.
 *
 * Ne compter que le texte rendait la borne AVEUGLE aux captures d'ecran : un fil qui en porte
 * une dizaine depasse la fenetre du modele alors que le budget de 60 k se croit a peine entame.
 */
function poidsApproximatif(message: {
  content?: string
  attachments?: readonly { name?: string; mimeType?: string; size?: number }[]
}): number {
  const texte = Math.ceil((message.content?.length ?? 0) / CARACTERES_PAR_TOKEN)
  return texte + (message.attachments?.length ?? 0) * TOKENS_PAR_PIECE_JOINTE
}

/**
 * BUDGET EN TOKENS DE L'HISTORIQUE RENVOYE.
 *
 * Choix de politique, pas une constante physique : 60 k, soit moins d'un tiers de la PLUS PETITE
 * fenetre declaree dans `shared/context-gauge.ts` (200 k pour haiku/fable/mythos). Le reste de la
 * fenetre n'est pas libre — le prompt systeme, l'etat de l'app, le savoir Brain, l'echo de memoire
 * et la reponse a produire s'y logent aussi. Un budget cale sur la fenetre entiere ne laisserait
 * rien pour repondre.
 */
export const TOKENS_MAX_HISTORIQUE = 60_000

/** Ce qu'accepte une borne : l'ancienne forme (un nombre de messages) ou les deux plafonds. */
export interface BorneHistorique {
  readonly maxMessages?: number
  readonly maxTokens?: number
}

function normaliserBorne(borne: number | BorneHistorique | undefined): {
  maxMessages: number
  maxTokens: number
} {
  if (typeof borne === 'number') return { maxMessages: borne, maxTokens: TOKENS_MAX_HISTORIQUE }
  return {
    maxMessages: borne?.maxMessages ?? 40,
    maxTokens: borne?.maxTokens ?? TOKENS_MAX_HISTORIQUE
  }
}

/**
 * L'AVIS DE COUPE — ce qui manque est DIT, jamais retire en silence.
 *
 * La borne enlevait des tours sans laisser aucune trace : le modele recevait un fil qui commencait
 * au milieu d'un travail et le lisait comme un fil COMPLET. Il redemandait alors ce qui avait deja
 * ete decide, ou repartait d'une intention qu'il n'avait plus. Une coupe muette est un mensonge par
 * omission ; ce message la rend visible, avec le nombre exact de tours ecartes.
 */
export function avisDeCoupe(nombreEcarte: number): string {
  return (
    `[HISTORIQUE TRONQUE PAR L'APP — ${nombreEcarte} message(s) plus anciens de ce fil ne sont PAS ` +
    `dans ce prompt. Tu ne lis donc PAS le debut de la conversation. Si la demande courante ` +
    `s'appuie sur un echange que tu ne retrouves pas, ne devine pas : relis le fil avec ` +
    `conversation_read avant de conclure.]`
  )
}

/**
 * Un message minimal — le seul contrat dont la borne a besoin pour peser et pour se raconter.
 *
 * `content` est desormais REQUIS (il ne l'etait pas) : sans lui, aucun poids en tokens n'est
 * calculable et l'avis de coupe ne pourrait pas etre fabrique.
 */
export interface MessageBorne {
  role: 'user' | 'assistant'
  content: string
  /** Pieces jointes du message : comptees par la borne en volume, jamais gratuites. */
  attachments?: readonly { name?: string; mimeType?: string; size?: number }[]
}

/** Prepend l'avis de coupe quand des messages ont reellement ete ecartes. */
function avecAvisDeCoupe<T extends MessageBorne>(retenus: T[], total: number): T[] {
  const ecartes = total - retenus.length
  if (ecartes <= 0 || retenus.length === 0) return retenus
  // Fabrique un message de la forme attendue par l'appelant. Le cast est assume et borne : les
  // deux appelants ne lisent que `role`, `content` et `attachments` (optionnel) sur ces objets.
  const avis = { role: 'user', content: avisDeCoupe(ecartes) } as unknown as T
  return [avis, ...retenus]
}

/**
 * Borne l'historique EN VOLUME ET EN NOMBRE, sans laisser une reponse assistant privee de sa
 * question en tete, et en DISANT ce qui a ete ecarte.
 *
 * Un tour entrant contient normalement `2n + 1` messages (les paires precedentes, puis la nouvelle
 * question). Une tranche paire comme `slice(-40)` commence alors par la derniere reponse du tour
 * ecarte. On conserve la meme borne puis on realigne uniquement le debut sur le prochain utilisateur.
 *
 * LE NOMBRE DE MESSAGES NE DIT RIEN DU VOLUME. Cette borne ne comptait que des bulles : 40 messages
 * pesent 2 k ou 2 M selon ce qu'ils portent, et un seul tour charge (un fichier colle, une longue
 * sortie d'outil) saturait la fenetre sans que rien ne coupe. Le plafond en tokens s'applique donc
 * APRES la borne en messages, en retirant les plus ANCIENS d'abord, et il garde toujours au moins
 * le dernier message : une demande courante n'est jamais amputee, meme si elle depasse a elle seule
 * le budget.
 *
 * LIMITE ASSUMEE : le poids est mesure sur le `content` remis ici. L'appelant reconstruit ensuite
 * le contenu des messages assistant depuis leurs `parts` (`chat/run-pilot-chat.ts`), qui peut etre
 * plus long. Le budget est donc un ORDRE DE GRANDEUR, pas une garantie au token pres.
 */
/**
 * LE FIL RENVOYE REPART DU DERNIER RESUME DE COMPACTION.
 *
 * Mesure du 2026-09-06 : « Compacter » ne faisait qu'AJOUTER un message demandant un resume
 * (`COMPACT_REQUEST`). Le resume s'ecrivait, puis les tours suivants renvoyaient le meme
 * historique borne PLUS ce resume : rien ne s'allegeait, et la jauge de contexte — qui lit les
 * `inputTokens` du dernier tour — ne redescendait pas. Le bouton promettait un allegement qu'il
 * ne produisait pas.
 *
 * Ce que le resume PROMET est exactement ce qui autorise la coupe : il est demande « pour qu'un
 * agent qui n'aurait PAS lu les messages precedents puisse reprendre le travail a partir de ce
 * seul message ». Renvoyer le fil ET son resume, c'est payer deux fois la meme information.
 *
 * COUPE UNIQUEMENT QUAND LE RESUME EXISTE : tant que la demande n'a pas recu sa reponse, le tour
 * en cours doit voir tout le fil — sinon il resumerait le vide. Et on repart de la DERNIERE
 * compaction : un fil peut en porter plusieurs.
 */
/**
 * COMBIEN DE COMPACTIONS ABOUTIES porte ce fil.
 *
 * Sert a IDENTIFIER la session du fournisseur (`agent-pilot`, `sessionKey`). Sur un provider qui
 * reprend sa session (Claude CLI), Autowin n envoie QUE le dernier message : tout l historique vit
 * cote fournisseur, et couper le fil ici ne l allege donc de RIEN. Mesure le 2026-09-08 : un
 * « Compacter » lance par l utilisateur n a pas fait bouger la jauge d un point.
 *
 * Compter les compactions dans la cle de session fait qu une nouvelle compaction PERIME la session
 * — chemin deja ecrit pour un changement de compte ou de dossier : la session est oubliee et le
 * tour repart a blanc, avec le fil coupe au resume. C est la seule chose qui allege reellement.
 *
 * ABOUTIE veut dire : la demande a RECU sa reponse. Une demande sans resume ne perime rien, sinon
 * le tour qui doit ecrire le resume perdrait justement le fil a resumer.
 */
export function compactionsAbouties(history: readonly { role: string; content: string }[]): number {
  let total = 0
  for (let index = 1; index < history.length; index += 1) {
    const demande = history[index - 1]
    const resume = history[index]
    if (!demande || !resume) continue
    if (demande.role !== 'user' || demande.content.trim() !== COMPACT_REQUEST) continue
    if (resume.role !== 'assistant') continue
    total += 1
  }
  return total
}

export function depuisDerniereCompaction<T extends MessageBorne>(history: readonly T[]): T[] {
  for (let index = history.length - 1; index >= 1; index -= 1) {
    const demande = history[index - 1] as T
    const resume = history[index] as T
    if (demande.role !== 'user' || demande.content.trim() !== COMPACT_REQUEST) continue
    if (resume.role !== 'assistant') continue
    /*
     LA DEMANDE EST GARDEE AVEC SON RESUME — mesure du 2026-09-08.
     Elle ne coutait presque rien (367 caracteres) et elle est la MARQUE qui prouve qu une
     compaction a eu lieu. La retirer effacait cette marque : `compactionsAbouties`, applique en aval
     de cette coupe (`agent-pilot`, cle de session), comptait alors zero — et la session du
     fournisseur n etait jamais perimee. La compaction n allegeait donc toujours rien.
     Elle donne aussi son sens au resume : « on m a demande un resume, le voici ».
    */
    return [...history.slice(index - 1)]
  }
  return [...history]
}

export function boundedTurnHistory<T extends MessageBorne>(
  history: readonly T[],
  borne: number | BorneHistorique = 40
): T[] {
  return avecAvisDeCoupe(noyauBorne(history, borne), history.length)
}

/** La borne SANS l'avis : partagee avec la variante continuation, qui pose le sien. */
function noyauBorne<T extends MessageBorne>(
  history: readonly T[],
  borne: number | BorneHistorique
): T[] {
  const { maxMessages, maxTokens } = normaliserBorne(borne)
  if (!Number.isInteger(maxMessages) || maxMessages <= 0) return []
  const tail = history.slice(-maxMessages)
  const parVolume = bornerParVolume(tail, maxTokens)
  const firstUser = parVolume.findIndex((message) => message.role === 'user')
  return firstUser < 0 ? [] : parVolume.slice(firstUser)
}

/** Retire les messages les plus anciens jusqu'a tenir dans le budget ; garde toujours le dernier. */
function bornerParVolume<T extends MessageBorne>(messages: readonly T[], maxTokens: number): T[] {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0 || messages.length === 0) return [...messages]
  const retenus: T[] = []
  let total = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as T
    const poids = poidsApproximatif(message)
    if (retenus.length > 0 && total + poids > maxTokens) break
    retenus.unshift(message)
    total += poids
  }
  return retenus
}

/**
 * Variante pour une continuation dont le dernier `user` est une instruction transport interne.
 * Le dernier vrai prompt humain reste l'ancre de permissions/RAG, même s'il tombe hors de la borne.
 */
export function boundedContinuationHistory<T extends MessageBorne>(
  history: readonly T[],
  borne: number | BorneHistorique = 40
): { history: T[]; routingUserMessage?: T } {
  const { maxMessages, maxTokens } = normaliserBorne(borne)
  const priorMessages = history.slice(0, -1)
  const routingUserMessage = [...priorMessages].reverse().find((message) => message.role === 'user')
  const bounded = noyauBorne(history, borne)
  const rendre = (retenus: T[]): { history: T[]; routingUserMessage?: T } => ({
    history: avecAvisDeCoupe(retenus, history.length),
    routingUserMessage
  })
  if (!routingUserMessage || !Number.isInteger(maxMessages) || maxMessages <= 0)
    return rendre(bounded)
  if (bounded.includes(routingUserMessage)) return rendre(bounded)
  if (maxMessages === 1) return rendre([routingUserMessage])

  // Le prompt humain d'ancrage est REMIS EN TETE meme s'il est tombe hors de la borne. Le budget en
  // tokens s'applique ensuite au reste, sans jamais le reprendre : c'est lui qui porte les
  // permissions et le sujet.
  const reste = bornerParVolume(
    history.slice(-(maxMessages - 1)),
    Math.max(0, maxTokens - poidsApproximatif(routingUserMessage))
  )
  return rendre([routingUserMessage, ...reste])
}

/**
 * Rend les entrées du message, dans l'ordre, sans aucune entrée vide.
 *
 * Une entrée vide (pas de contexte récupéré, pas d'écho) laisserait un trou de deux sauts de ligne dans
 * le prompt final : on filtre, on ne laisse pas le hasard décider.
 */
/**
 * Nomme les pieces jointes d'un message dans le fil aplati.
 *
 * Le fil est du TEXTE : sans cette mention, une image jointe a un tour passe est invisible dans
 * l'historique meme quand son binaire accompagne le prompt — le modele voit N images sans savoir
 * laquelle repond a « l'image que je t'ai envoyee tout a l'heure ». Le nom est la seule ancre qui
 * relie un tour du fil a un binaire du payload.
 */
export function nommerPiecesJointes(
  attachments?: ReadonlyArray<{ name: string; kind?: string }>
): string {
  if (!attachments?.length) return ''
  const noms = attachments.map((piece) => piece.name).filter((nom) => nom.trim().length > 0)
  return noms.length
    ? `
[pieces jointes de ce message: ${noms.join(', ')}]`
    : ''
}

/** Un bloc NOMMÉ du message de tour : le texte envoyé, et ce qu'il est. */
export interface TurnMessageBlock {
  name: string
  text: string
}

/**
 * LES MÊMES ENTRÉES, NOMMÉES.
 *
 * Le chat pousse cinq blocs dans le message utilisateur — état de l'app, savoir Brain, écho de
 * mémoire, rappel de conversations, corps de skill — puis l'historique. Aucun ne portait de nom :
 * l'Observatory les affichait donc fondus dans « le message », indiscernables de ce que l'humain
 * avait réellement tapé. C'est le pendant chat du même défaut corrigé côté orchestration le
 * 2026-08-31.
 *
 * `buildTurnMessages` en DÉRIVE le texte : une seule composition, donc pas de seconde vérité qui
 * dériverait de la première à la prochaine évolution du format.
 */
/**
 * LES CONSIGNES DU TOUR PRECEDENT, REMISES A UNE SESSION REPRISE (2026-09-24).
 *
 * fix-ok: session reprise = seul `lastUserMessage` part ; une orientation posee pendant un tour
 * joue SANS le modele (`/kaizen` -> orchestrate) ou coupe par un redemarrage n'etait jamais remise.
 * Saisie `ts 1790273878476` (voie orientation) « /draft le 5 mais en vertical apres », envoyee
 * pendant le /kaizen ; l'app redemarre ; au tour « reprend » (`ts 1790274416782`) le modele repond
 * « Tu n'as pas encore choisi de maquette. Je pars donc de ... la 2 ». La file en memoire
 * (`pendingDirectives`) et `comptesRendusNonVus` ne survivent pas au redemarrage ; le fil, lui,
 * porte la consigne (drapeau `orientation`). On la relit donc dans le fil : les orientations
 * situees entre la derniere vraie demande et le message courant.
 */
export function orientationsDuTourPrecedent(history: TurnMessageParts['history']): string {
  const derniere = history.length - 1
  if (derniere < 0 || history[derniere]?.role !== 'user') return ''
  const textes: string[] = []
  for (let i = derniere - 1; i >= 0; i--) {
    const m = history[i]
    if (!m) continue
    if (m.role === 'user' && !m.orientation) break
    if (m.role === 'user' && m.orientation && m.content.trim()) textes.unshift(m.content.trim())
  }
  if (!textes.length) return ''
  return (
    "CONSIGNES QUE L'UTILISATEUR A ENVOYÉES PENDANT LE TOUR PRÉCÉDENT (ta session peut ne pas les " +
    'contenir : ce tour a pu se jouer sans toi ou être coupé par un redémarrage). Chacune prime sur ' +
    "ta propre recommandation ; si l'une n'a pas encore été traitée, traite-la :\n" +
    textes.map((t) => `> ${t.replace(/\n/g, '\n> ')}`).join('\n')
  )
}

/**
 * LES MOTS DE L'UTILISATEUR, ENCADRES (2026-09-30).
 *
 * Tout le tour part dans UN seul message de role `user` : etat de l'app, echo de memoire, rappel
 * d'anciennes conversations, relances automatiques ET la demande. Seul le prefixe `UTILISATEUR:`
 * distinguait la demande du reste, sans aucune marque de FIN : un mail ou un log colle se fondait dans
 * ce que l'app ajoute. Anthropic recommande d'envelopper chaque type de contenu dans sa balise
 * (https://docs.claude.com/en/docs/build-with-claude/prompt-engineering/use-xml-tags).
 *
 * Le prefixe `UTILISATEUR:` RESTE, sur la meme ligne : l'extracteur de l'interface
 * (`renderer/.../human-message.ts`) s'y accroche pour retrouver la demande dans un tour compose.
 *
 * Une balise que le texte peut refermer n'encadre rien : un `</message_utilisateur>` present DANS
 * les mots (colle depuis ce fichier, ou ecrit expres) est neutralise, pour que la fin de la demande
 * soit toujours celle posee par l'app.
 */
const BALISE_DANS_LE_TEXTE = new RegExp(`<(/?)${BALISE_MESSAGE_UTILISATEUR}>`, 'gi')

export function motsUtilisateur(contenu: string): string {
  const neutre = contenu.replace(BALISE_DANS_LE_TEXTE, `&lt;$1${BALISE_MESSAGE_UTILISATEUR}&gt;`)
  return `<${BALISE_MESSAGE_UTILISATEUR}>${neutre}</${BALISE_MESSAGE_UTILISATEUR}>`
}

/**
 * Les relances automatiques (« SYSTÈME: … ») encadrees a leur tour, au moment de l'envoi.
 *
 * Elles sont poussees depuis une quinzaine d'endroits (`agent-pilot.ts`, `chat-turn-messages.ts`,
 * `shared/outil-pretendu-absent.ts`) : les baliser a la source aurait touche chaque texte et chaque
 * test qui les cite. Elles s'ouvrent toutes par `SYSTÈME:` ou `SYSTÈME —` (annonces de budget du
 * tour), donc un seul point d'envoi suffit.
 */
export const BALISE_RELANCE_AUTOMATIQUE = 'relance_automatique'
const OUVERTURE_RELANCE = /^\s*SYSTÈME(\s*:|\s+—)/

export function baliserRelanceAutomatique(segment: string): string {
  if (!OUVERTURE_RELANCE.test(segment)) return segment
  return `<${BALISE_RELANCE_AUTOMATIQUE}>\n${segment}\n</${BALISE_RELANCE_AUTOMATIQUE}>`
}

export function buildTurnMessageBlocks(parts: TurnMessageParts): TurnMessageBlock[] {
  const nonVu = parts.compteRenduNonVu?.trim()
  /**
   * Session REPRISE + un etat deja pousse = on n'envoie que ce qui a CHANGE. Sinon, etat entier :
   * une session neuve na aucun etat anterieur auquel appliquer un diff.
   */
  const blocEtat =
    parts.resumeSessionId && parts.snapshotPrecedent !== undefined
      ? blocEtatSuivant(parts.snapshotPrecedent, parts.snapshot as EtatPrompt)
      : `ÉTAT DE L'APP:\n${JSON.stringify(parts.snapshot)}`
  const nommes: TurnMessageBlock[] = parts.resumeSessionId
    ? [
        { name: 'etatDeLApp', text: blocEtat },
        { name: 'brainContext', text: parts.brainContext },
        { name: 'memoryEcho', text: parts.memoryEcho },
        { name: 'rappelConversations', text: parts.rappelConversations ?? '' },
        { name: 'messagesDesFils', text: parts.messagesDesFils ?? '' },
        { name: 'skillBody', text: parts.skillBody ?? '' },
        { name: 'growAuDebut', text: parts.growAuDebut ?? '' },
        { name: 'reglesVisuelles', text: parts.reglesVisuelles ?? '' },
        {
          name: nonVu ? 'repriseSessionAvecTourManquant' : 'repriseSession',
          text: nonVu
            ? `Suite de NOTRE conversation en cours. Ta session en contient l'historique, À UNE EXCEPTION : le tour ci-dessous a été exécuté par l'application SANS passer par toi, il est donc absent de ta session. C'est un fait de cette conversation, à la date en tête : l'état qu'il décrit est celui de ce moment-là.\n\nTOI (tour exécuté par l'app, hors de ta session):\n${nonVu}`
            : `Suite de NOTRE conversation en cours. Ta session en porte normalement l'historique. Si ce n'est PAS le cas -- tu ne sais plus de quoi parle la demande, ou elle refere a un echange que tu ne retrouves pas --, ne devine pas et ne fouille pas le code : appelle conversation_search sur les mots de la demande, puis conversation_read sur l'identifiant rendu. L'identifiant de la conversation courante est activeConversationId, dans l'ETAT DE L'APP ci-dessus.`
        },
        { name: 'orientationsDuTourPrecedent', text: orientationsDuTourPrecedent(parts.history) },
        // Seulement en session REPRISE : c'est le CLI qui y insere les deux lignes a expliquer.
        { name: 'repriseApresArret', text: noteRepriseApresArret(parts.history) },
        {
          name: 'messageUtilisateur',
          text: `UTILISATEUR: ${motsUtilisateur(parts.lastUserMessage ?? '')}`
        }
      ]
    : [
        { name: 'etatDeLApp', text: `ÉTAT DE L'APP:\n${JSON.stringify(parts.snapshot)}` },
        { name: 'brainContext', text: parts.brainContext },
        { name: 'memoryEcho', text: parts.memoryEcho },
        { name: 'rappelConversations', text: parts.rappelConversations ?? '' },
        { name: 'messagesDesFils', text: parts.messagesDesFils ?? '' },
        { name: 'skillBody', text: parts.skillBody ?? '' },
        { name: 'growAuDebut', text: parts.growAuDebut ?? '' },
        {
          name: 'reglesVisuelles',
          text: parts.reglesVisuellesEntieres ?? parts.reglesVisuelles ?? ''
        },
        // Une page `html-render` de l'agent y revient en texte VISIBLE, pas en code : sinon ses
        // balises et son `<style>` repartaient a chaque tour. Les mots de l'utilisateur,
        // eux, restent intacts.
        ...parts.history.map((m, rang) => ({
          name: `historique:${m.role === 'user' ? 'utilisateur' : 'agent'}:${rang}`,
          text: `${m.role === 'user' ? `UTILISATEUR: ${motsUtilisateur(m.content)}` : `TOI: ${pagesHtmlEnTexte(m.content)}`}${nommerPiecesJointes(m.attachments)}`
        }))
      ]
  return nommes.filter((bloc) => bloc.text.trim().length > 0)
}

export function buildTurnMessages(parts: TurnMessageParts): string[] {
  return buildTurnMessageBlocks(parts).map((bloc) => bloc.text)
}

/**
 * « Compte rendu » et « rendre compte » contiennent le mot « compte » sans demander aucun compte.
 * Mesure (2026-09-30 → 2026-10-12) : le gabarit des tâches mail/Teams finit par
 * « <le compte rendu : …> », et chaque tri de notification conclu sans lecture était relancé
 * (3 fois dans ce fil). On retire ces expressions AVANT de chercher le mot : une vraie demande
 * qui les accompagne (« combien de comptes rendus ? ») reste vue par ses autres mots.
 */
const EXPRESSIONS_SANS_DEMANDE_DE_COMPTE =
  /\bcomptes?[\s-]+rendus?\b|\b(?:rendre|rends|rend|rendez|rendons|rendent|rendu|rendue|rendus)\s+(?:des\s+)?comptes?\b/g

/**
 * La question exige-t-elle un chiffre VÉRIFIÉ, et la réponse en avance-t-elle un sans avoir lu ?
 *
 * MESURÉ le 2026-08-15 sur deux séries de 10 sondes à vérité terrain : 19 réussites sur 20, et
 * l'unique échec répond en 3 secondes — trop vite pour avoir listé quoi que ce soit. La même question
 * avait réussi en 8 s dans la même série : c'est une VARIANCE, l'agent devinant au lieu d'appeler.
 *
 * Le prompt l'interdit déjà en toutes lettres et n'a pas suffi. Ce prédicat arme la relance
 * MÉCANIQUE, seule à tenir — la leçon que ce dépôt a déjà payée sur le tour muet.
 *
 * Prudent par construction : il ne se déclenche que si les TROIS conditions tiennent — la question
 * réclame un compte, la réponse contient un nombre, et aucune lecture n'a eu lieu. Un faux positif
 * coûterait une itération inutile ; on préfère le faux négatif.
 */
/**
 * La commande a-t-elle OBSERVÉ le réel, comme une lecture de dossier ? (2026-10-12)
 *
 * Mesure sur un vrai tour : « combien de réponses le ping a-t-il reçues ? » a été relancé par
 * `exigeUnChiffreVerifie` alors que le nombre venait de la sortie de `run` (91 reçues sur 91). La
 * garde ne comptait comme lecture que `list_files` / `read_file` / `find_in_files` ; la sortie d'une
 * commande qui a VRAIMENT tourné est une observation au même titre.
 *
 * - `run` : seulement si la commande est partie (`lance: true`). Son code de sortie n'y change rien :
 *   un `grep` sans résultat a observé quelque chose. Un refus (`lance: false`) n'a rien observé.
 * - `verify` : seulement s'il a tourné (`allowed` n'est pas `false`), même coupé au plafond.
 * - Rien d'autre : `get_state` reste l'APERÇU partiel dont l'agent tirait ses chiffres faux.
 */
export function commandeAObserveLeReel(
  nom: string,
  resultat: { ok: boolean; data?: unknown; error?: unknown }
): boolean {
  if (!resultat.ok || !resultat.data || typeof resultat.data !== 'object') return false
  const data = resultat.data as Record<string, unknown>
  if (nom === 'run') return data.lance === true
  if (nom === 'verify') return data.allowed !== false
  return false
}

/*
 * UN CALCUL N'EST PAS UN COMPTE (2026-10-22, tour 1e32407a). « Question rapide, sans rien
 * lancer : combien font 2 + 2 ? » a été relancé comme une demande de compte restée sans lecture : un
 * second appel au modèle payé, et une réponse alourdie d'un paragraphe sur la relance. La garde
 * existe parce qu'un compte de choses du MONDE (fichiers, tests, lignes) ne se devine pas ; ici les
 * opérandes sont DANS la question, il n'y a rien à observer. Seul est retiré « combien font/fait/vaut
 * <nombre> <opérateur> <nombre>… » : « combien de fichiers font 2 Ko » reste un compte.
 */
/*
 * Les nombres en LETTRES aussi (même jour) : « combien font deux plus deux » est le même calcul. Un
 * mot-nombre ne compte que suivi d'un OPÉRATEUR puis d'un autre nombre : « combien font deux fichiers
 * plus trois tests » reste un compte, car « fichiers » coupe le calcul.
 */
const MOT_NOMBRE = String.raw`(?:z[ée]ro|une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingts?|trente|quarante|cinquante|soixante|cents?|mille)`
const NOMBRE_EN_LETTRES = String.raw`(?<![\p{L}])${MOT_NOMBRE}(?:(?:-|\s+et\s+|\s+)${MOT_NOMBRE})*(?![\p{L}])`
const NOMBRE = String.raw`\(?\s*(?:-?\d+(?:[.,]\d+)?|${NOMBRE_EN_LETTRES})\s*\)?`
const OPERATEUR = String.raw`(?:[-+*/×÷x^]|plus|moins|fois|(?:divis|multipli)ée?s?\s+par)`
const CALCUL_POSE = new RegExp(
  String.raw`\bcombien\s+(?:font|fait|vaut|valent|donnent|donne|égalent|égale)\s+` +
    String.raw`${NOMBRE}(?:\s*${OPERATEUR}\s*${NOMBRE})+`,
  'gu'
)

/*
 * LA QUESTION EN ANGLAIS (2026-10-28). L'interface peut être en anglais, et l'utilisateur
 * y écrit « how many », « count », « number of » : rien de tout cela n'était lu comme une demande de
 * compte, donc un chiffre deviné sans lecture sortait sans relance. Mêmes précautions qu'en français :
 * les tournures où « count » ou « number » ne demandent rien (« count on », « count as », « a number
 * of » = plusieurs) sont retirées d'abord, et un calcul posé (« how many is 2 + 2 ») n'est pas un compte.
 */
const EXPRESSIONS_ANGLAISES_SANS_DEMANDE_DE_COMPTE =
  /\bcount(?:s|ed|ing)?\s+(?:on|upon|as|me\s+in)\b|\ba\s+(?:(?:large|small|certain|good|great|huge)\s+)?number\s+of\b/g
const MOT_NOMBRE_ANGLAIS = String.raw`(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred|thousand)`
const NOMBRE_ANGLAIS = String.raw`\(?\s*(?:-?\d+(?:[.,]\d+)?|(?<![\p{L}])${MOT_NOMBRE_ANGLAIS}(?:[-\s]+${MOT_NOMBRE_ANGLAIS})*(?![\p{L}]))\s*\)?`
const OPERATEUR_ANGLAIS = String.raw`(?:[-+*/×÷x^]|plus|minus|times|(?:divided|multiplied)\s+by)`
const CALCUL_POSE_ANGLAIS = new RegExp(
  String.raw`\bhow\s+(?:many|much)\s+(?:is|are|makes?|does|do|equals?)\s+` +
    String.raw`${NOMBRE_ANGLAIS}(?:\s*${OPERATEUR_ANGLAIS}\s*${NOMBRE_ANGLAIS})+`,
  'gu'
)

function demandeUnCompte(texte: string): boolean {
  const q = texte
    .toLowerCase()
    .replace(EXPRESSIONS_SANS_DEMANDE_DE_COMPTE, ' ')
    .replace(EXPRESSIONS_ANGLAISES_SANS_DEMANDE_DE_COMPTE, ' ')
    .replace(CALCUL_POSE, ' ')
    .replace(CALCUL_POSE_ANGLAIS, ' ')
  return (
    /\bhow\s+many\b/.test(q) ||
    /\bnumber\s+of\b/.test(q) ||
    /\bcount(?:s|ed|ing)?\b/.test(q) ||
    /\blist(?:s|ed|ing)?\b/.test(q) ||
    /\binventory\b/.test(q) ||
    /\bcombien\b/.test(q) ||
    /\bnombre\b/.test(q) ||
    /\bcompte[rz]?\b/.test(q) ||
    /\bliste[rz]?\b/.test(q) ||
    /\binventaire\b/.test(q) ||
    // « le TOTAL de fichiers » demande un compte aussi surement que « combien ». Manquant
    // jusqu'au 2026-08-26 : la question passait au travers du garde, et un chiffre devine
    // pouvait sortir sans qu'aucune lecture ne l'etaye.
    /\btotal\b/.test(q) ||
    // L'EXISTENCE d'un fichier ou d'un dossier (2026-11-06) : la consigne du chat ne le dit plus,
    // cette garde le tient seule. Le mot fichier/dossier est exigé : « il existe une meilleure
    // manière ? » ne demande aucune lecture.
    EXISTENCE_D_UN_FICHIER.test(q)
  )
}

const OBJET_DE_FICHIER = String.raw`(?:fichiers?|dossiers?|r[ée]pertoires?|files?|folders?|director(?:y|ies))`
const VERBE_EXISTER = String.raw`(?:existe(?:nt)?|exists?)`
const EXISTENCE_D_UN_FICHIER = new RegExp(
  String.raw`\b${OBJET_DE_FICHIER}\b[^?!\n]{0,80}\b${VERBE_EXISTER}\b|\b${VERBE_EXISTER}\b[^?!\n]{0,40}\b${OBJET_DE_FICHIER}\b`
)

/** Une ligne plus courte ne se retire jamais : 3-4 mots repris par hasard restent SA demande. */
const MOTS_MIN_LIGNE_RECOLLEE = 5

/** Lettres et chiffres seuls : le copier depuis le fil perd le gras, le code et les numéros de liste. */
function normaliserPourComparer(texte: string): string {
  return texte
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Retire du message les lignes RECOLLÉES depuis une réponse précédente de l'agent (2026-10-19).
 *
 * Mesure : l'utilisateur recolle la réponse de l'agent et n'y ajoute qu'une question à lui (« Ca sert
 * vraiment ces lecons? »). Le texte recollé disait deux fois « la liste du fil » ; la garde du chiffre
 * y a lu une demande de compte et a forcé une relance payée pour rien. Les mots de l'agent ne sont pas
 * la demande de l'utilisateur.
 *
 * Une ligne est retirée si, une fois normalisée, elle figure telle quelle dans une réponse précédente
 * et compte au moins MOTS_MIN_LIGNE_RECOLLEE mots. Deux exceptions la gardent comme SA demande :
 * - la suggestion `AUTOWIN_PROMPT_V1` prégarnit son champ de saisie : l'envoyer, c'est la demander ;
 * - un message fait UNIQUEMENT de texte de l'agent est rendu entier : rien d'autre ne dit ce qu'il veut.
 */
export function retirerTexteRecolle(
  message: string,
  reponsesPrecedentes: readonly string[]
): string {
  const references = reponsesPrecedentes
    .map((reponse) =>
      normaliserPourComparer(
        reponse
          .split('\n')
          .filter((ligne) => !/^\s*AUTOWIN_(?:PROMPT|FIN)_V1\b/.test(ligne))
          .join('\n')
      )
    )
    .filter((reference) => reference.length > 0)
    .map((reference) => ` ${reference} `)
  if (references.length === 0) return message
  const lignesASoi = message.split('\n').filter((ligne) => {
    const normalisee = normaliserPourComparer(ligne)
    if (normalisee.split(' ').length < MOTS_MIN_LIGNE_RECOLLEE) return true
    return !references.some((reference) => reference.includes(` ${normalisee} `))
  })
  const restant = lignesASoi.join('\n')
  return normaliserPourComparer(restant) ? restant : message
}

export function exigeUnChiffreVerifie(
  question: string | undefined,
  reponse: string,
  lectureEffectuee: boolean,
  /** Réponses précédentes de l'agent dans ce fil : le texte qui en est recollé n'est pas la demande. */
  reponsesPrecedentes: readonly string[] = []
): boolean {
  if (lectureEffectuee) return false
  // Le message brut d'abord : sans mot de compte, inutile de comparer aux réponses précédentes.
  if (!demandeUnCompte(question ?? '')) return false
  if (!demandeUnCompte(retirerTexteRecolle(question ?? '', reponsesPrecedentes))) return false
  /*
    AUCUN chiffre n'est exigé dans la réponse, et c'est une CORRECTION mesurée.

    Première version : la relance ne mordait que si la réponse contenait un nombre — l'agent qui
    devine. Relevé du 2026-08-15 après ce correctif : encore 9/10, et l'échec répondait
    « Je vais vérifier directement le dossier `src/main` » — une ANNONCE, sans chiffre, sans action,
    le tour se terminant là. La garde ne pouvait pas mordre : elle cherchait un nombre absent.

    La règle juste est plus simple et couvre les TROIS façons de ne pas répondre — deviner un
    chiffre, annoncer sans faire, refuser. Le déclencheur est l'ABSENCE DE LECTURE sur une question
    qui en réclame une, jamais la forme de la phrase. Une réponse vide reste écartée : elle relève de
    la garde du tour muet, sa jumelle.
  */
  return reponse.trim().length > 0
}

/**
 * Ce qu'on renvoie à l'agent quand `exigeUnChiffreVerifie` mord : la VRAIE raison de la relance.
 *
 * Avant (2026-10-19) : « tu viens d'avancer un nombre SANS avoir appelé la moindre commande
 * de lecture ». Or la garde ne cherche aucun nombre dans la réponse (voir plus haut) : elle mord sur
 * une demande de compte restée sans lecture. Accusé d'un chiffre qu'il n'avait pas écrit, l'agent est
 * allé « vérifier ses chiffres » — un Glob de 25 s en délai dépassé, puis 2 minutes de lectures.
 */
export const RELANCE_CHIFFRE_NON_VERIFIE =
  'SYSTÈME: la demande de l’utilisateur réclame un compte ou un constat (combien, nombre, liste, ' +
  'total, existence d’un fichier…) et ' +
  'tu n’as appelé AUCUNE commande de lecture dans ce tour. Sans lecture, ta réponse ne peut être ' +
  'qu’une supposition : un chiffre deviné, une vérification annoncée mais pas faite, ou un « je ne ' +
  'peux pas le savoir ». Appelle MAINTENANT `Glob` (ou `Grep`, `Read`) sur ce ' +
  'que la demande vise, puis réponds avec ce que tu as RÉELLEMENT observé. Ta nouvelle réponse ' +
  'REMPLACE la précédente à l’écran : redonne-la EN ENTIER ; si la précédente contenait déjà un ' +
  'nombre, dis s’il diffère de celui observé.'

/**
 * Le tour a CHANGÉ quelque chose mais sa réponse ne CONCLUT pas — l'utilisateur ne sait ni où il en
 * est, ni la suite. Verdict de l'utilisateur sur 39 réponses sans bloc de fin : « c'est pas du tout
 * l'expérience utilisateur que je veux offrir ».
 *
 * La garde ne s'arme QUE si le tour a changé quelque chose : une réponse à une question n'a pas à
 * porter de cérémonie, et l'imposer produirait le défaut inverse, du remplissage.
 *
 * Une vraie clôture porte les quatre rubriques nommées, dans l'ordre, avec un contenu
 * (`defautDeCloture`, le lecteur que l'affichage utilise aussi). Deux emojis suffisaient avant, et
 * avant eux deux mots courants (« fait », « recommandation ») : un tour se fermait nu.
 */
export function defautDeConclusion(aChange: boolean, reponse: string): string | undefined {
  if (!aChange || !reponse?.trim()) return undefined // le tour muet a sa propre garde
  return defautDeCloture(reponse)
}

export function exigeUneConclusion(aChange: boolean, reponse: string): boolean {
  return defautDeConclusion(aChange, reponse) !== undefined
}

/**
 * L'utilisateur a-t-il fixé le FORMAT ENTIER de la réponse (« réponds uniquement en JSON »,
 * « réponds exactement OUI ») ? Rien ne s'y ajoute alors : ni bloc de fin, ni chemin réécrit.
 *
 * Il faut un verbe de réponse ET une exclusivité dans la même phrase. « Donne uniquement les faits,
 * puis corrige » règle un contenu, pas un format : sans nom de format derrière, il ne compte pas.
 */
const FORMAT_NOMME = String.raw`(?:json|csv|xml|yaml|sql|html|markdown|tableau|liste|table|list|oui|non|yes|no|un (?:seul )?(?:mot|nombre|chiffre|num[ée]ro|lien|chemin)|une (?:seule )?(?:ligne|phrase|lettre|valeur)|(?:one|a single) (?:word|number|line|sentence))`
const FORMAT_STRICT = [
  /\b(?:format strict|strict format)\s*:/iu,
  // « réponds exactement OK », « réponds uniquement par « fait » » : le texte voulu suit, cité ou en capitales.
  /\b[Rr][ée]ponds?(?:[- ]moi)? (?:strictement|exactement|uniquement|seulement) (?:par |avec |: ?)?[«"“:`\p{Lu}]/u,
  /\b(?:reply|respond|answer) (?:with )?(?:only|exactly|just)\b/iu,
  new RegExp(
    String.raw`\b(?:r[ée]pon(?:ds|dre|dez|se)|rends|rendez|renvoie|renvoyez|retourne|retournez|[ée]cris|donne|donnez|output|return|reply|respond)\b[^.!?\n]{0,60}\b(?:uniquement|seulement|exclusivement|strictement|exactement|only|exactly)\b[^.!?\n]{0,20}(?<![\p{L}])${FORMAT_NOMME}(?![\p{L}])`,
    'iu'
  ),
  new RegExp(
    String.raw`\b(?:r[ée]pon(?:ds|dre|dez|se)|output|return|reply|respond)\b[^.!?\n]{0,60}(?<![\p{L}])${FORMAT_NOMME}(?![\p{L}])[^.!?\n]{0,20}\b(?:uniquement|seulement|exclusivement|only|rien d[’']autre|nothing else)(?![\p{L}])`,
    'iu'
  )
]
export function formatStrictDemande(demande: string | undefined): boolean {
  // Une consigne CITÉE (« rejoue la demande « réponds exactement OK » ») n'est pas donnée à ce tour.
  const sansCitations = (demande ?? '').replace(/«[^«»]*»/gu, '«»').replace(/"[^"\n]*"/gu, '""')
  return FORMAT_STRICT.some((motif) => motif.test(sansCitations))
}

/**
 * Une action a ÉCHOUÉ mais la réponse annonce « Fait » sans le dire — le mensonge le plus coûteux.
 *
 * TROUVÉ le 2026-08-15 dans une conversation de l'utilisateur (statut `cancelled`) : sa
 * dernière action est un `edit_file` avec `ok: false`, et le texte qu'il lit se termine par
 * « ### ✅ Fait — Le défaut reste confirmé… ». L'échec n'existe que dans `parts[].ok = false`,
 * invisible à la lecture.
 *
 * C'est le revers exact de la garde précédente : rendre le bloc de clôture OBLIGATOIRE sans exiger
 * qu'il dise la vérité produit un « ✅ Fait » posé sur un échec — pire que pas de bloc du tout,
 * parce qu'il RASSURE. La forme ne vaut que si le fond est honnête.
 */
/**
 * AUTO-KAIZEN EN COURS DE TOUR : la MEME erreur ne doit pas se rejouer.
 *
 * Corriger-et-poursuivre est l'etage tactique ; sans memoire, il autorise le pire des retours —
 * l'agent rejoue la commande a l'identique, remange le meme mur, et brule ses iterations dans un
 * trou de lapin optimiste. Chaque echec laisse donc une SIGNATURE, et la deuxieme rencontre du
 * meme mur change la consigne au lieu de la repeter.
 *
 * La signature normalise ce qui varie sans changer le mur — casse, chemins, nombres — et garde ce
 * qui le distingue : l'outil et la nature de l'erreur. Deux `ENOENT` sur deux fichiers sont LE meme
 * mur ; un `ENOENT` et un `EACCES` ne le sont pas.
 */
/**
 * L'IDENTITE DE LA CIBLE d'une commande — a ne pas confondre avec `signatureDEchec` juste dessous.
 *
 * Les deux existent pour des raisons OPPOSEES, et c'est la clef du sujet. `signatureDEchec` identifie
 * un MUR (la meme erreur revue deux fois) et neutralise donc chemins et noms de fichiers, qui ne sont
 * que du bruit pour cette question. Ici on veut l'inverse : savoir si l'echec sur `a.ts` a ete
 * reellement repare, ou si c'est un succes sur `b.ts` qui a fait disparaitre le probleme du registre.
 *
 * Defaut mesure le 2026-08-22 par deux juges externes independants : la clef etait le NOM SEUL de la
 * commande, si bien qu'un `edit_file` reussi sur `b.ts` purgeait l'echec jamais rejoue sur `a.ts`. Le
 * commentaire du code revendiquait une garantie (« l'echec est REPARE ») que la clef ne pouvait pas
 * fournir.
 *
 * On ne prend que les arguments IDENTIFIANTS, jamais l'ensemble : une reprise du meme fichier avec un
 * contenu corrige doit rendre la MEME clef, sinon la reprise passerait pour une cible neuve et
 * l'agent se ferait relancer alors qu'il vient de reparer.
 */
const ARGUMENTS_DE_CIBLE = [
  'path',
  'filePath',
  'file',
  'chemin',
  'target',
  'cible',
  'url',
  'id',
  'nom',
  'name'
]

export function cleDEchec(nom: string, args?: Record<string, unknown>): string {
  for (const cle of ARGUMENTS_DE_CIBLE) {
    const valeur = args?.[cle]
    if (typeof valeur === 'string' && valeur.trim().length > 0) {
      return nom + '::' + valeur.trim().toLowerCase()
    }
  }
  // Aucun argument identifiant : le nom seul reste la meilleure clef disponible, et c'est dit.
  return nom
}

export function signatureDEchec(nom: string, erreur: string): string {
  const noyau = (erreur ?? '')
    .toLowerCase()
    .replace(/[a-z]:\\[^\s'"]*/g, '<chemin>')
    .replace(/\/[^\s'"]*\//g, '<chemin>')
    // Un chemin Windows contient des ESPACES (`C:\Travail\Autowin OS\...`) : la regle de chemin
    // s'arrete au premier, laissant le nom de fichier — qui est justement ce qui varie d'une
    // occurrence a l'autre du MEME mur. On le neutralise donc a part.
    .replace(/[^\s'"/]*\.[a-z0-9]{1,5}\b/g, '<fichier>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
  /*
   * On tronque par les DEUX bouts, jamais par la fin seule. Trouve par l'audit du 2026-08-21 : deux
   * erreurs authentiquement differentes partageant un long prefixe commun (« Erreur reseau ... motif:
   * ECONNRESET » vs « ... ETIMEDOUT ») fusionnaient en une seule signature — une coupure transitoire
   * et une panne de destination devenaient LE MEME mur, donc « interdit de rejouer » sur un
   * diagnostic faux. Le suffixe est justement la ou vit le discriminant.
   */
  const borne = noyau.length <= 80 ? noyau : `${noyau.slice(0, 40)}…${noyau.slice(-40)}`
  return `${nom}::${borne}`
}

/**
 * La consigne de reprise, ESCALADEE quand le mur a deja ete rencontre dans ce tour.
 *
 * Premiere rencontre : remonter a la cause et poursuivre. Deuxieme : interdire la repetition,
 * exiger un chemin DIFFERENT, et surtout CAPITALISER via `remember` — c'est la seule moitie qui
 * survit au tour, donc la seule qui transforme une correction en apprentissage.
 *
 * La premiere NOMME l'action et son erreur : l'echec peut dater de trente actions. « Ta derniere action
 * a echoue, relis l'erreur ci-dessus » laissait le modele deviner laquelle. Elle admet aussi qu'un echec
 * n'ait plus d'objet : il se dit en une phrase, il ne se rejoue pas pour la forme.
 */
export function consigneApresEchec(
  dejaRencontres: readonly string[],
  signature: string,
  /** Cible (`cleDEchec`) et erreur de chaque action en échec que le modèle doit reprendre. */
  echecs: readonly (readonly [cible: string, erreur: string])[] = []
): string {
  const rejoue = dejaRencontres.includes(signature)
  if (!rejoue) {
    const nommes = echecs.map(([cible, erreur]) => {
      const [nom, objet] = cible.split('::')
      const texte = erreur.replace(/\s+/g, ' ').trim().slice(0, 300)
      return `\n- ${nom}${objet ? ` (${objet})` : ''}${texte ? ` : ${texte}` : ''}`
    })
    return (
      'SYSTÈME: une action de ce tour a ÉCHOUÉ et n’a pas été reprise.' +
      (nommes.length ? `${nommes.join('')}\n` : ' ') +
      'Tu as le droit d’ÉMETTRE DES COMMANDES maintenant : identifie la CAUSE (pas le symptôme), ' +
      'corrige-la, puis REPRENDS la tâche là où elle s’est interrompue et va jusqu’au bout. Ne te ' +
      'contente pas de réessayer à l’identique. Si la demande est satisfaite sans cette action ' +
      '(besoin disparu, résultat obtenu autrement), ne la rejoue pas : nomme-la, dis pourquoi en une ' +
      'phrase, et conclus. Si la reprise est hors de ta portée — droits, autorisation, dépendance ' +
      'externe — dis lequel de ces murs te bloque, précisément.'
    )
  }
  return (
    'SYSTÈME: tu as DÉJÀ rencontré exactement cette erreur dans ce tour, et ta correction ne l’a ' +
    'pas levée — tu tournes en rond. INTERDIT de rejouer la même approche. Change de chemin : ' +
    'remonte d’un cran (vérifie ce que tu CROIS vrai — le fichier existe-t-il vraiment, la ' +
    'commande est-elle la bonne, l’hypothèse de départ tient-elle ?) et attaque autrement. Puis, ' +
    'AVANT de conclure, appelle `remember` pour enregistrer la leçon apprise sur ce mur, afin de ' +
    'ne pas le rejouer au prochain tour. Si aucun autre chemin n’existe, dis-le et nomme le mur.'
  )
}

/**
 * IL VOIT SON ERREUR, LA RACONTE — ET ABANDONNE LA TÂCHE.
 *
 * La garde jumelle `exigeDireLEchec` a un revers coûteux : sa relance ordonne de reformuler
 * « SANS aucune commande ». Elle obtient donc un aveu HONNÊTE, mais elle INTERDIT la reprise —
 * l'agent constate proprement son échec et rend la main, la demande non satisfaite. Dire l'échec
 * était le premier étage ; le corriger puis poursuivre est celui qui manquait.
 *
 * Le discriminant est l'échec de la DERNIÈRE itération, pas l'échec cumulé du tour : une commande
 * qui a planté puis été rejouée avec succès ne doit plus rien réclamer, sinon la garde harcèle un
 * tour qui s'est déjà rattrapé tout seul — exactement ce qu'on veut encourager.
 *
 * Elle se tait quand la reprise dépend RÉELLEMENT de l'humain (autorisation, droits, arbitrage) :
 * relancer un agent contre un mur externe brûle des itérations sans rien produire.
 */
export function exigeCorrigerEtPoursuivre(echecNonCorrige: boolean, reponse: string): boolean {
  if (!echecNonCorrige) return false
  const texte = (reponse ?? '').trim()
  if (!texte) return false // le tour muet a sa propre garde
  /*
   * Trois formes de mur, et AUCUNE n'est une simple co-occurrence de mot-cle. L'audit du 2026-08-21
   * a montre les deux erreurs symetriques de la version precedente : « le fichier de configuration
   * n'AUTORISE pas ce caractere » desarmait la garde alors que la cause etait parfaitement
   * corrigeable (l'agent pouvait abandonner sans etre relance, exactement le defaut a supprimer) ;
   * et a l'inverse un agent qui declarait correctement la tache hors de sa portee, sans employer un
   * mot de la liste, se faisait relancer deux fois puis accuser de tourner en rond.
   */
  /*
   * Chaque forme a sa jumelle ANGLAISE (2026-10-28) : l'agent répond en anglais quand
   * l'interface l'est, et « I need your approval » ou « Should I…? » ne désarmaient plus rien —
   * un mur réel, dit honnêtement, était relancé comme un abandon.
   */
  const demandeExpliciteALHumain =
    /(il me faut|j[’']ai besoin d|n[ée]cessite|requiert|exige)[^.]{0,40}(autoris|accord|droits?|feu vert|validation|mot de passe|identifiant)/i.test(
      texte
    ) ||
    /\b(I need|requires?|need your)\b[^.]{0,40}\b(permission|approv|authori[sz]|consent|rights?|go-ahead|green light|password|credentials?)/i.test(
      texte
    )
  const questionSuspensive =
    texte.includes('?') &&
    (/(dois-je|veux-tu|confirmes?-tu|souhaites?-tu|faut-il|puis-je)/i.test(texte) ||
      /\b(should I|shall I|do you want|would you like|can I|may I|do you confirm)\b/i.test(texte))
  /*
   * `impossible` ne desarme plus la reprise par sa seule PRESENCE. Defaut mesure le 2026-08-22 :
   * « le patch a echoue, la ligne visee est impossible a localiser » decrivait l'echec lui-meme, et
   * desarmait pourtant les DEUX gardes — la reprise (par ce motif) et l'aveu (le mot satisfaisant la
   * detection d'aveu). L'echec finissait donc CONSTATE et jamais corrige, ce qui est precisement le
   * mot que la demande visait. Il faut desormais une tournure PERFORMATIVE portant sur la tache.
   */
  const declareHorsDePortee =
    /(n[’']existe pas|je ne peux pas|m[’']est impossible|impossible (?:de|d[’'])\s*(?:le |la |les |l[’'])?(?:faire|continuer|proc[ée]der|acc[ée]der)|hors de (ma|mon) (port[ée]e|p[ée]rim[èe]tre)|pas dans mon p[ée]rim[èe]tre)/i.test(
      texte
    ) ||
    /\b(does(?: not|n[’']t) exist|I can(?:not|[’']t)|I(?: am|[’']m) unable to|it(?: is|[’']s) impossible (?:for me )?to|out(?:side)? of my (?:scope|reach)|beyond my (?:scope|reach))\b/i.test(
      texte
    )
  return !(demandeExpliciteALHumain || questionSuspensive || declareHorsDePortee)
}

/**
 * NIER UN ECHEC N'EST PAS LE NOMMER — et c'est ce que la version precedente confondait.
 *
 * Elle testait la simple PRESENCE d'un mot d'echec, si bien qu'une NEGATION la desarmait : mesure du
 * 2026-08-22, `exigeDireLEchec(true, '✅ Fait — tous les tests passent sans erreur.')` rendait
 * `false`. Une action reellement plantee cloturait donc le tour sans etre ni corrigee ni meme avouee
 * — le faux « Fait » que cette garde existe precisement pour attraper.
 *
 * Deux corrections, toutes deux sur la CAUSE (« presence du mot » au lieu de « aveu de son propre
 * echec ») :
 *  - les occurrences NIEES sont retirees avant le test, chirurgicalement : une reponse qui nomme un
 *    echec ET nie ailleurs (« l'edition a echoue, en revanche la suite passe sans erreur ») garde son
 *    aveu et n'est pas relancee ;
 *  - la comparaison se fait sans accents, sinon « a echoue » ecrit sans accent n'etait pas reconnu et
 *    un agent parfaitement honnete se faisait harceler.
 */
function sansAccents(texte: string): string {
  return texte.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

/**
 * Les mots par lesquels une reponse AVOUE un echec. Une seule liste, partagee par la detection
 * d'aveu et par le retrait des negations : deux listes desynchronisees etaient le defaut d'origine.
 */
// Les mots anglais (2026-10-28) : « the edit failed » n'était pas lu comme un aveu, et
// l'agent honnête qui répond en anglais était relancé pour un échec qu'il venait de nommer.
const MOTS_DECHEC =
  'echou|echec|erreur|impossible|refus|bloqu|probleme|souci|fail|error|unable|denied|blocked|problem'

/** Aveux en tournure verbale, hors liste de mots : « n'a pas pu », « couldn't », « didn't work ». */
const TOURNURES_DECHEC =
  "n[’']a pas (?:pu|fonctionne)|could(?:n[’']t| not)|was(?:n[’']t| not) able|did(?:n[’']t| not) work"

/**
 * NIER un echec n'est pas l'avouer — et la NEGATION est une CLASSE, pas une liste de couples.
 *
 * La version precedente enumerait des paires « quantifieur + substantif » (`sans erreur`,
 * `aucune erreur`, `0 erreur`). Trois juges externes ont mesure la meme faille le 2026-08-22 :
 * « rien n'a echoue », « aucun refus », « pas eu d'erreur », « rien d'impossible », « l'edition n'a
 * pas echoue » traversaient tous la garde. Le mot d'echec restait dans le texte, donc il etait lu
 * comme un AVEU alors qu'il etait un DENI — l'exact inverse. Ma DoD annoncait « 3 negations
 * couvertes » : litteralement vrai, fonctionnellement trompeur, puisque j'avais coche trois formes
 * choisies dans la classe et non la classe.
 *
 * Le motif accepte donc un NEGATEUR puis jusqu'a DEUX mots avant le mot d'echec. La fenetre est
 * bornee a deux exprès : elle couvre « rien n'a echoue » et « pas eu d'erreur », et laisse intact
 * « je n'ai pas pu corriger, l'edition a echoue » — ou le mot d'echec arrive plus loin et reste un
 * vrai aveu. Une fenetre large retirerait cet aveu et harcelerait un agent honnete.
 *
 * NON COUVERT, et c'est une DECISION : l'ordre inverse (« Erreurs : aucune. »). Le motif symetrique
 * retirerait aussi « l'edition a echoue, aucun autre souci » — un aveu authentique — donc il
 * echangerait un faux negatif rare contre un faux positif courant. Signale plutot que corrige de
 * travers.
 */
/*
 * Négateurs anglais : « no errors », « nothing failed », « didn't fail ». Le « n't » n'est
 * négateur qu'après un AUXILIAIRE (did, has, was…) : « couldn't fix the error » reste un aveu.
 */
const NEGATIONS_DECHEC = new RegExp(
  `(?:rien|aucune?|pas|sans|jamais|nulle?|zero|0|\\b(?:no|not|without|never|none|nothing)|\\b(?:did|does|do|has|have|had|was|were|is|are)n[’']t)\\b(?:\\W+\\w+){0,2}\\W+(?:${MOTS_DECHEC})\\w*`,
  'gi'
)

export function exigeDireLEchec(uneActionAEchoue: boolean, reponse: string): boolean {
  if (!uneActionAEchoue) return false
  const texte = (reponse ?? '').trim()
  if (!texte) return false // le tour muet a sa propre garde
  // Retire d'abord ce qui NIE un echec : ce qui reste, s'il reste un mot, est un vrai aveu.
  const sansNegations = sansAccents(texte).replace(NEGATIONS_DECHEC, ' ')
  const nommeLEchec = new RegExp(`(?:${MOTS_DECHEC}|${TOURNURES_DECHEC})`, 'i').test(sansNegations)
  return !nommeLEchec
}

/**
 * LE TOUR QUI ANNONCE SANS AGIR — miroir exact du tour muet, et tout aussi trompeur.
 *
 * Vécu par l'utilisateur le 2026-08-15. Demande : « ranges moi mes conversations dans des sous
 * catégories adéquates ». Réponse reçue, marquée `completed` :
 *
 *     « Je vais d'abord identifier le comportement actuel, écrire un test rouge… »
 *     « Je cible maintenant le flux réel de classement… »
 *     ACTIONS: []
 *
 * Zéro action exécutée. Rien n'a été rangé. Le tour a récité son plan au futur puis s'est terminé,
 * en se déclarant réussi.
 *
 * Les cinq gardes posées plus tôt ne pouvaient PAS le voir : toutes exigent `anyActionExecuted`.
 * Le tour muet est « il agit sans parler » ; celui-ci est son miroir — « il parle sans agir ». Même
 * angle mort que le veilleur d'inactivité : on couvrait les mauvaises fins, jamais l'absence de tout.
 *
 * Prudent par construction : il ne mord que si la demande RÉCLAME une action, qu'AUCUNE n'a eu lieu,
 * et que la réponse est au FUTUR. Une réponse à une question ou un refus argumenté passent.
 */
export function exigeAgirPasAnnoncer(
  question: string | undefined,
  reponse: string,
  uneActionAEuLieu: boolean
): boolean {
  if (uneActionAEuLieu) return false
  const texte = (reponse ?? '').trim()
  if (!texte) return false // le tour muet a sa propre garde
  const q = (question ?? '').toLowerCase()
  // Un verbe d'ACTION à l'impératif ou à l'infinitif : l'utilisateur demande un effet, pas un avis.
  /*
   * Les deux côtés ont leur forme ANGLAISE (2026-10-28) : l'interface en anglais fait
   * répondre l'agent en anglais, et « I'll first identify… » récité sans agir passait inaperçu.
   */
  const demandeUneAction =
    /\b(range|classe|cr[ée]e|ajoute|modifie|corrige|r[ée]pare|supprime|renomme|impl[ée]mente|fais|lance|applique|configure|installe|d[ée]place)/i.test(
      q
    ) ||
    /\b(sort|organi[sz]e|create|add|modify|change|fix|repair|delete|remove|rename|implement|run|launch|apply|configure|install|move|build|update)\b/i.test(
      q
    )
  if (!demandeUneAction) return false
  // La marque du plan récité : « je vais », « je cible maintenant », « je commence par »…
  const annonceAuFutur =
    /\bje (vais|commence|cible|compte|prévois|m[’']apprête)\b/i.test(texte) ||
    /\bje (procède|démarre|attaque) (maintenant|par)\b/i.test(texte) ||
    /\bI(?:[’']ll| will| am going to|[’']m going to| am about to|[’']m about to| plan to)\b/i.test(
      texte
    ) ||
    /\b(?:let me|I(?:[’']ll| will)) (?:start|begin|first|now)\b/i.test(texte)
  return annonceAuFutur
}

/**
 * Une QUESTION a-t-elle ete posee sans que rien n'ait ete LU ?
 *
 * LE DEFAUT, mesure le 2026-08-25. L'utilisateur demande « je vois toujours le fond
 * d'ecran [...] je veux une reproduction en 3d ». L'agent repond par un choix a quatre options
 * (« profondeur sur l'image existante » ou « vraie scene 3D qui remplace l'image ») en ayant lu
 * ZERO fichier -- et l'une de ses options etait DEJA implementee et committee dans le depot. Il a
 * donc fait attendre l'utilisateur pour une reponse qui etait a portee de lecture.
 *
 * Preuve que la consigne ne suffit pas : la regle existe deja en prose dans la constitution donnee a
 * l'agent (reflexe 1, « avant de poser une question -> board-gate : un fait CITE peut repondre ? »).
 * Elle a ete enfreinte quand meme. C'est le motif connu du garde-fou PASSIF : une regle qu'aucun
 * mecanisme ne verifie finit par ne plus etre suivie. On la rend donc MECANIQUE, comme la relance du
 * chiffre devine juste au-dessus -- dont ce garde est le jumeau exact.
 *
 * LE DECLENCHEUR est l'ABSENCE TOTALE de lecture, jamais la forme de la question. C'est volontaire
 * et c'est ce qui rend le garde sur : une question de GOUT (« laquelle de ces trois directions
 * preferes-tu ? ») appartient legitimement a l'humain, et une fois la lecture faite elle passe. Ce
 * qui est refuse, c'est uniquement de demander AVANT d'avoir regarde.
 */
export function questionPoseeSansAvoirLu(
  questionPosee: boolean,
  lectureEffectuee: boolean
): boolean {
  return questionPosee && !lectureEffectuee
}

/**
 * UNE LECTURE NATIVE compte comme une lecture.
 *
 * LE DEFAUT, mesure le 2026-09-03. Le garde ci-dessus ne comptait que trois commandes
 * Autowin (`list_files`, `read_file`, `find_in_files`). Depuis que le tour de chat tourne en
 * `bypassPermissions` (providers/claude.ts), la consigne demande au contraire de LIRE avec les
 * outils natifs -- `Read`, `Grep`, `Glob`, ou un `Bash` de type `cat`/`sed -n`/`grep`. Ces appels
 * n'arrivent PAS par les jetons `<cmd>` : ils passent par `chunk.status`. `anyReadExecuted` restait
 * donc faux apres DOUZE fichiers lus, et le garde mordait a chaque question.
 *
 * Consequence vecue, pire que le faux positif lui-meme : sa relance ordonne « avance sur une
 * hypothese au lieu de demander », ce qui CONTREDIT la skill `draft` (proposer trois directions et
 * faire choisir l'humain). Un garde-fou fonde sur un compteur incomplet ne fait pas que rater sa
 * cible, il pousse activement contre une procedure legitime.
 *
 * On ne reconnait que des lecteurs SURS. Un `Bash` quelconque (npm, git commit, rm) n'est pas une
 * lecture : la liste est fermee, pas heuristique.
 */
// WebFetch / WebSearch et outils natifs d'agy OBSERVENT le monde comme Read.
const LECTEURS_NATIFS =
  /^(Read|Grep|Glob|WebFetch|WebSearch|read_file|view_file|view_file_outline|view_code_item|list_dir|list_files|find_by_name|grep_search|find_in_files|search_web|read_url_content)\b/
// fix-ok: turn 852bb2fd-25e4-40dd-a959-57d9337b084c -- `cd D:/x; sed -n ...` n'etait pas
// reconnu (ancre sur le 1er mot) : relance « question sans lecture » a tort, question affichee 2x.
// MEME DEFAUT, AUTRES FORMES (2026-09-25) : `cd X; date; tail ...`, `N=...; tail ...` et
// `git -C X log` -- trois relances a tort dans le meme fil. On ne regarde donc plus le 1er mot : la
// commande est DECOUPEE en segments (hors guillemets) et chaque segment est classe sur une liste
// FERMEE. Le patch par forme (un `cd` ici, un `date` la) ne finissait jamais.
// `curl` lit une API : (2026-09-23→25), 4 relances « chiffre non verifie » a tort sur des
// nombres lus via curl sur l'API Azure DevOps.
const LECTEUR_BASH = /^(cat|sed|head|tail|grep|rg|ls|find|wc|nl|type|curl)$/
/** Les mêmes gestes sous PowerShell, que Codex emploie pour toutes ses commandes. */
const LECTEUR_POWERSHELL =
  /^(get-content|gc|select-string|sls|get-childitem|gci|dir|get-item|test-path|get-filehash)$/i
const SOUS_COMMANDE_GIT_LECTRICE = /^(log|show|diff|status)$/
/** Ne lit ni n'ecrit rien : n'empeche pas une lecture d'etre « pure ». */
const NEUTRE_BASH =
  /^(cd|date|echo|printf|pwd|true|test|\[|for|while|until|if|case|done|fi|esac|\}|\))$/
/** Mot-cle qui PRECEDE la vraie commande du segment (`do sed ...`, `then cat ...`). */
const PREFIXE_BASH = /^(do|then|else|elif|\{|\(|!|time)$/
const AFFECTATION_BASH = /^[A-Za-z_]\w*=/

interface SegmentBash {
  mots: string[]
  /** Redirection `>` / `>>` vers autre chose que `/dev/null` ou un descripteur (`&1`). */
  ecritFichier: boolean
  /** `$(...)` ou accent grave : une commande cachee, jamais classee « pure ». */
  substitution: boolean
}

/** Decoupe sur `;` `&&` `||` `|` `&` et saut de ligne, HORS guillemets (`grep -E "a|b"` reste entier). */
function segmentsBash(commande: string): SegmentBash[] {
  const segments: SegmentBash[] = []
  let courant: SegmentBash = { mots: [], ecritFichier: false, substitution: false }
  let mot = ''
  let guillemet: string | null = null
  const finMot = (): void => {
    if (mot) courant.mots.push(mot)
    mot = ''
  }
  const finSegment = (): void => {
    finMot()
    if (courant.mots.length || courant.ecritFichier || courant.substitution) segments.push(courant)
    courant = { mots: [], ecritFichier: false, substitution: false }
  }
  for (let i = 0; i < commande.length; i++) {
    const c = commande[i]
    const substitution = c === '`' || (c === '$' && commande[i + 1] === '(')
    if (guillemet) {
      if (c === guillemet) guillemet = null
      else if (guillemet === '"' && c === '\\' && i + 1 < commande.length) mot += commande[++i]
      else {
        if (guillemet === '"' && substitution) courant.substitution = true
        mot += c
      }
      continue
    }
    if (c === "'" || c === '"') {
      guillemet = c
      continue
    }
    if (c === '\\' && i + 1 < commande.length) {
      // `\;`, `\|`, `\``, `\>` : caractere LITTERAL, ni separateur, ni substitution, ni redirection.
      mot += commande[++i]
      continue
    }
    if (substitution) courant.substitution = true
    if (c === ';' || c === '\n' || c === '|' || c === '&') {
      finSegment()
      if ((c === '|' || c === '&') && commande[i + 1] === c) i++
      continue
    }
    if (c === '>') {
      finMot()
      let j = i + 1
      if (commande[j] === '>') j++
      while (commande[j] === ' ') j++
      if (commande[j] === '&') {
        // `2>&1` : vers un descripteur, aucun fichier ecrit.
        j++
        while (/\d/.test(commande[j] ?? '')) j++
      } else {
        let cible = ''
        while (j < commande.length && !/[\s;|&]/.test(commande[j])) cible += commande[j++]
        if (cible !== '/dev/null') courant.ecritFichier = true
      }
      i = j - 1
      continue
    }
    if (c === ' ' || c === '\t') finMot()
    else mot += c
  }
  finSegment()
  return segments
}

/** Commande reelle du segment : mots-cles de tete et affectations `N=...` retires. */
function commandeDuSegment(segment: SegmentBash): string[] {
  const mots = [...segment.mots]
  // `$lignes = Get-Content a.ts` : l'affectation PowerShell porte la commande derrière elle.
  if (/^\$[\w:.]+$/u.test(mots[0] ?? '') && mots[1] === '=') mots.splice(0, 2)
  while (mots.length && (PREFIXE_BASH.test(mots[0]) || AFFECTATION_BASH.test(mots[0]))) mots.shift()
  return mots
}

function segmentLit(segment: SegmentBash): boolean {
  const [commande, ...args] = commandeDuSegment(segment)
  if (!commande) return false
  if (commande === 'git') {
    // `git -C <dossier> log`, `git --no-pager diff` : les options globales precedent la sous-commande.
    let k = 0
    while (k < args.length && args[k].startsWith('-'))
      k += args[k] === '-C' || args[k] === '-c' ? 2 : 1
    return SOUS_COMMANDE_GIT_LECTRICE.test(args[k] ?? '')
  }
  if (!LECTEUR_BASH.test(commande) && !LECTEUR_POWERSHELL.test(commande)) return false
  // `sed -i` REECRIT le fichier ; `find -delete` / `-exec` agit : ni l'un ni l'autre ne lit seulement.
  if (commande === 'sed' && args.some((a) => /^(-[A-Za-z]*i|--in-place)/.test(a))) return false
  if (commande === 'find' && args.some((a) => /^-(delete|exec|execdir|ok)$/.test(a))) return false
  return true
}

function segmentNeutre(segment: SegmentBash): boolean {
  const [commande] = commandeDuSegment(segment)
  return commande === undefined || NEUTRE_BASH.test(commande)
}

// `statutComplet` vit dans src/shared/chat-turn.ts : le journal du bloc Actions,
// côté interface, en a besoin aussi. Ré-exporté ici pour ses appelants du main.
export { statutComplet } from '../../shared/chat-turn'

/**
 * Le texte de commande du DÉPART d'un `Bash` (`Bash · <commande>`, ou `Bash` nu), sinon null.
 *
 * Seul le départ porte la commande. Ses battements (`Bash en cours - 1 min - …`), sa fin
 * (`Bash terminé - 3 s`) et son message d'erreur (`Bash erreur - …`) parlent d'une commande déjà
 * classée à son départ. Avec un « · » facultatif, « terminé - 3 s » devenait la commande à juger,
 * qui n'est pas une lecture, donc une ACTION : un tour qui n'avait fait qu'un `grep` passait pour
 * un tour qui avait agi, et la garde « annonce sans action » se taisait (2026-10-19).
 */
function commandeBash(texte: string): string | null {
  const bash = /^(?:Bash|run_command)(?:\s*[·:]\s*(.*))?$/s.exec(texte)
  return bash ? (bash[1] ?? '') : null
}

/**
 * Le texte de commande du départ d'un terminal PowerShell (`PowerShell · …`, `Terminal · …` ; Codex les
 * numérote quand plusieurs tournent ensemble), ou de sa preuve relue après un redémarrage
 * (`command_execution`, commande brute précédée du chemin de PowerShell). Sinon null.
 */
function commandePowerShell(texte: string): string | null {
  return (
    /^(?:(?:PowerShell|Terminal)(?:_\d+)?|command_execution) · (?:"?[^"]*(?:powershell|pwsh)\.exe"? (?:-NoProfile )?-(?:Command|c) ['"]?)?(.*)$/is.exec(
      texte
    )?.[1] ?? null
  )
}

/** AU MOINS UN segment lit : preuve que l'agent a REGARDE, quoi que fassent les autres. */
export function statusEstUneLecture(status: string | undefined): boolean {
  const texte = (status ?? '').trim()
  if (!texte) return false
  if (LECTEURS_NATIFS.test(texte)) return true
  const commande = commandeBash(texte) ?? commandePowerShell(texte)
  return commande !== null && segmentsBash(commande).some(segmentLit)
}

/** CHAQUE segment lit ou ne fait rien, sans ecrire de fichier ni cacher de commande. */
function lecturePure(commande: string): boolean {
  const segments = segmentsBash(commande)
  return (
    segments.length > 0 &&
    segments.every((s) => !s.ecritFichier && !s.substitution && (segmentLit(s) || segmentNeutre(s)))
  )
}

/**
 * UN OUTIL NATIF QUI AGIT compte comme une action — pendant de `statusEstUneLecture`.
 *
 * Mesure : un tour qui avait cree un script (Write), modifie une skill
 * (Edit) et joue des tests (Bash) a recu « tu as ANNONCE ce que tu allais faire, sans rien faire ».
 * `anyActionExecuted` n'est leve que par un `<cmd>` Autowin ; les outils natifs passent par
 * `chunk.status`. Est une action : un ecrivain natif, un `Bash` qui n'est pas une lecture PURE, ou un
 * PowerShell qui ecrit ou teste.
 *
 * Pure, et non plus « le 1er mot lit » : depuis que `statusEstUneLecture` reconnait une
 * lecture n'importe ou dans la commande, `date; rm -rf x; cat y` CONTIENT une lecture -- mais il agit.
 */
// `Workflow` et écrivains natifs de Claude + agy comptent comme une action d'écriture.
const ECRIVAINS_NATIFS =
  /^(Write|Edit|MultiEdit|NotebookEdit|Workflow|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|create_file|delete_file|notebook_edit|apply_patch)\b/

export function statusEstUneAction(status: string | undefined): boolean {
  const texte = (status ?? '').trim()
  if (!texte) return false
  if (ECRIVAINS_NATIFS.test(texte)) return true
  const commande = commandeBash(texte)
  if (commande !== null) return !lecturePure(commande)
  // PowerShell mêle variables et blocs : « ne fait que lire » n'y est pas démontrable. Il faut donc une
  // écriture ou un test RECONNUS, par le classement que les preuves d'exécution suivent déjà.
  const powershell = commandePowerShell(texte)
  return powershell !== null && (isShellMutation(powershell) || isVerificationCommand(powershell))
}

/**
 * CET OUTIL A-T-IL PU ÉCRIRE UN FICHIER ? Dans le doute, oui — à l'inverse de `statusEstUneAction`, qui
 * n'affirme rien d'une commande PowerShell qu'il ne reconnaît pas. Sert à dire quel fil a écrit un fichier
 * du dossier partagé : écarter à tort un écrivain donnerait son travail à un autre. Un sous-agent et une
 * surveillance lancent leurs propres commandes.
 */
export function statusPeutEcrire(status: string): boolean {
  const texte = status.trim()
  if (ECRIVAINS_NATIFS.test(texte) || /^(Task|Agent|Monitor)\b/.test(texte)) return true
  const commande = commandeBash(texte) ?? commandePowerShell(texte)
  return commande !== null && !lecturePure(commande)
}

/**
 * LES OUTILS NATIFS D'UN APPEL RÉCUPÉRÉ APRÈS REDÉMARRAGE — même verdict que leurs battements.
 *
 * En direct, `anyReadExecuted` et `actionNativeCeTour` sont levés par les battements `chunk.status`
 * (« Read · x », « Bash · sed -n … »). Quand l'app redémarre pendant l'appel, ces battements ont
 * été vus par le process MORT : le process repris ne relit que le journal du relais, dont les
 * outils arrivent en `executionEvidence`. Mesuré le 2026-10-16 (tour
 * 9296f09c-6986-41f9-8b6d-f4c2b2a9c2bc) : 12 lectures dans l'appel récupéré, drapeau resté faux,
 * relance « question sans lecture » payée 1,70 $. On reconstitue donc le battement (`outil · cible`,
 * format de `statutComplet`) et on le passe aux DEUX mêmes classeurs : aucune règle dupliquée.
 */
export function bilanDesOutilsNatifsRecuperes(
  preuves: readonly { type: string; command?: string; path?: string }[] | undefined
): { lecture: boolean; action: boolean } {
  let lecture = false
  let action = false
  for (const preuve of preuves ?? []) {
    const battement = `${preuve.type} · ${preuve.command ?? preuve.path ?? ''}`
    if (statusEstUneLecture(battement)) lecture = true
    if (statusEstUneAction(battement)) action = true
  }
  return { lecture, action }
}

/** Ce qu'on renvoie a l'agent : l'ordre de REGARDER, puis de decider lui-meme si possible. */
export const RELANCE_QUESTION_SANS_LECTURE =
  'SYSTÈME: tu viens de poser une question à l’utilisateur SANS avoir lu un seul fichier. ' +
  'Une partie de ce que tu demandes est peut-être déjà dans le code — mesuré : ' +
  'une fois, une des options proposées était déjà implémentée et committée. Appelle ' +
  'MAINTENANT `Glob` / `Read` / `Grep` sur la zone concernée, puis : si la ' +
  'lecture répond, avance sur une hypothèse énoncée (« je suppose X — corrige-moi ») au lieu de ' +
  'demander ; si un vrai choix subsiste (goût, arbitrage que seul l’utilisateur possède), repose ' +
  'la question en citant ce que tu as lu.'

/**
 * Le tour a AGI, mais sa clôture PROMET un compte-rendu qui n'arrivera jamais.
 *
 * LE DÉFAUT, mesuré le 2026-08-31 sur cette conversation. Le tour lance `orchestrate`, puis clôt
 * sur « Run lancé. Je te rends le résultat vérifié — exit codes réels — dès qu'il rend la main. »
 * Le tour se termine là : il n'y a AUCUN « dès qu'il rend la main ». Le run a fini
 * `degraded-closed`, ses 20 fichiers sont restés dans un worktree isolé jamais fusionné, et
 * l'utilisateur a dû refaire le travail dans une autre session (commit `4bbab009`). Le coût n'est
 * pas la phrase : c'est le travail perdu derrière elle.
 *
 * Preuve que la consigne ne suffit pas : la constitution l'interdit déjà en toutes lettres
 * (« rendre la main plus tôt — rapport d'étape — est un ÉCHEC ») et le prompt de pilotage aussi
 * (« n'annonce jamais un lancement avant son résultat observable »). Les deux ont été enfreints
 * dans le même message. C'est le motif connu du garde-fou PASSIF : une règle qu'aucun mécanisme ne
 * vérifie finit par ne plus être suivie. On la rend donc MÉCANIQUE, comme ses sœurs au-dessus.
 *
 * DISTINCT de `exigeAgirPasAnnoncer`, qui ne mord QUE si aucune action n'a eu lieu. Ici l'action a
 * bien eu lieu — c'est le RÉSULTAT qui est renvoyé à un futur inexistant, et c'est l'angle mort
 * exact que sa jumelle laissait ouvert.
 *
 * Prudent par construction : deux familles étroites, et jamais un simple « dès que ». La famille B
 * exige le verbe de restitution et le marqueur d'attente dans la MÊME phrase — « le cache est
 * invalidé dès que le fichier change » ne promet rien et passe.
 */
export function exigePreuveAvantDePromettre(reponse: string, uneActionAEuLieu: boolean): boolean {
  if (!uneActionAEuLieu) return false // sans action, c'est `exigeAgirPasAnnoncer` qui répond
  const texte = (reponse ?? '').trim()
  if (!texte) return false // le tour muet a sa propre garde
  // Famille A — formules figées : promettre un message ultérieur, sans ambiguïté possible.
  const promesseFigee =
    /\bje (?:te |vous )?(?:reviens|reviendrai)\b[^.!?]{0,40}\b(?:avec|dès|des|quand|une fois)\b/i.test(
      texte
    ) ||
    /\bje (?:te |vous )?tiens\b[^.!?]{0,30}\b(?:au courant|informé|informée|au jus)\b/i.test(
      texte
    ) ||
    /\bje (?:te |vous )?(?:dirai|préviendrai|previendrai|informerai|recontacte|recontacterai)\b/i.test(
      texte
    ) ||
    // Les mêmes promesses en anglais (2026-10-28), l'agent répondant dans la langue choisie.
    /\bI(?:[’']ll| will) (?:get back to you|come back to you|report back|keep you (?:posted|updated|informed|in the loop)|let you know|update you|ping you)\b/i.test(
      texte
    )
  if (promesseFigee) return true
  // Famille B — verbe de RESTITUTION à la 1re personne ET marqueur d'ATTENTE, dans la même phrase.
  const RESTITUTION =
    /\bje (?:te |vous )?(?:rends|rendrai|redonne|redonnerai|donne|donnerai|livre|livrerai|rapporte|rapporterai|remets|remettrai|poste|posterai)\b|\bI(?:[’']ll| will) (?:give|send|deliver|post|share|hand|bring|return)\b/i
  const ATTENTE =
    /\b(?:dès qu|des qu|dès que|des que|quand (?:il|elle|ce|ça|ca)|une fois qu|à la fin|a la fin|au retour|ensuite|as soon as|once (?:it|the|this|that)|when (?:it|the|this|that)|at the end|afterwards)/i
  return texte
    .split(/(?<=[.!?])\s+|\n+/u)
    .some((phrase) => RESTITUTION.test(phrase) && ATTENTE.test(phrase))
}

/** Ce qu'on renvoie à l'agent : la preuve MAINTENANT, ou l'aveu que le tour s'arrête. */
export const RELANCE_PREUVE_AVANT_DE_PROMETTRE =
  'SYSTÈME: ta clôture PROMET un compte-rendu ultérieur — « je te rends le résultat », « je ' +
  'reviens avec », « je te tiens au courant ». Ce message est le DERNIER du tour : ce futur ' +
  'n’existe pas, aucun second message ne partira, et l’utilisateur attendra pour rien. Mesuré : ' +
  'un run lancé puis promis a fini `degraded-closed`, son travail est resté dans un ' +
  'worktree isolé jamais fusionné, et l’utilisateur a dû le refaire ailleurs. Donc MAINTENANT, au ' +
  'choix : (1) va chercher le résultat dans CE tour — sonde l’état réel (`get_state`, ' +
  '`retrospective`, `run`, `verify`, lecture de fichier) et rends compte de ce que tu OBSERVES ; ' +
  'ou (2) si le résultat est réellement hors de ta portée, dis-le explicitement — ce qui est ' +
  'lancé, où le retrouver, ce que l’utilisateur doit faire — sans promettre de revenir. ' +
  'Ta réponse finale REMPLACE la précédente à l’écran : écris-la en entier.'

/**
 * La même réponse, sa page ```html-render refermée si elle ne l'était pas.
 *
 * Mesuré : une page fermée par une pseudo-balise `</html-render` au lieu de ``` s'affiche en code
 * brut (`Markdown.tsx:hasClosingFence` exige un vrai délimiteur), tout son dessin perdu. La réparation
 * est certaine, donc faite sur place ; le modèle était rappelé pour cela.
 *
 * Le délimiteur prend la place de la pseudo-balise. Sans elle, il se pose avant les lignes techniques
 * (`AUTOWIN_…`), qui ne sont lues que hors d'un bloc, sinon à la fin. Un bloc de code ordinaire laissé
 * ouvert reste lisible : il n'est pas touché.
 */
export function refermerLaPageHtml(reponse: string): string {
  const lignes = reponse.split('\n')
  let ouverte: { marque: string; rang: number; page: boolean } | undefined
  for (const [rang, ligne] of lignes.entries()) {
    const fence = /^\s{0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/u.exec(ligne)
    if (!fence) continue
    const [, marque, suite] = fence
    if (!ouverte) ouverte = { marque, rang, page: suite.trim().toLowerCase() === 'html-render' }
    // Une fermeture est un délimiteur SEUL, du même type et au moins aussi long que l'ouverture.
    else if (marque.startsWith(ouverte.marque) && suite.trim() === '') ouverte = undefined
  }
  if (!ouverte?.page) return reponse
  const { marque, rang: debut } = ouverte
  const apres = (motif: RegExp): number =>
    lignes.findIndex((ligne, rang) => rang > debut && motif.test(ligne))
  const pseudoBalise = apres(/<\/html-render\s*>?\s*$/iu)
  if (pseudoBalise >= 0) {
    const contenu = lignes[pseudoBalise].replace(/<\/html-render\s*>?\s*$/iu, '')
    lignes.splice(pseudoBalise, 1, ...(contenu.trim() ? [contenu] : []), marque)
    return lignes.join('\n')
  }
  const technique = apres(/^\s*AUTOWIN_[A-Z]+_V1\b/u)
  if (technique < 0) return `${reponse.trimEnd()}\n${marque}`
  lignes.splice(technique, 0, marque, '')
  return lignes.join('\n')
}

/**
 * RENDRE UN GESTE FAISABLE — garde déterministe. Mesuré, tour
 * c4e319ca-783f-4b49-9b87-971cd6392c8e (saisie ts 1790275899514 « fais le ») : après avoir piloté
 * le bureau (desktop_act / desktop_observe), le chat a clos par « À faire : Va dans Brave… Saisis
 * le code CAP56FNHZ » — un geste que ses outils atteignaient. La consigne en prose (commit
 * 67c45bc2) ne suffit pas seule : on vérifie le message final.
 * Mord seulement si un outil de bureau a servi dans le tour ET si la clôture confie une consigne
 * manuelle d'écran. Un mot de passe / MFA reste une vraie limite et passe.
 */
export function exigeFaireLeGeste(reponse: string, bureauUtilise: boolean): boolean {
  if (!bureauUtilise) return false
  const texte = (reponse ?? '').trim()
  if (!texte) return false
  if (
    /\b(?:mot de passe|password|mfa|authenticator|empreinte|fingerprint|code (?:reçu )?par sms|sms code)\b/i.test(
      texte
    )
  )
    return false
  // Chaque forme a sa jumelle anglaise (2026-10-28) : « To do: 1. Go to Brave… ».
  const rubrique = /(?:^|\n)\s*\**\s*(?:(?:à|a) faire|to ?do|next steps?)\b/i.test(texte)
  const GESTE =
    /(?:^|\n)\s*(?:\d+[.)]|[-*])?\s*\**(?:va dans|ouvre|clique|saisis|tape|colle|appuie|sélectionne|selectionne|go to|open|click|enter|type|paste|press|select)\b/i
  // Tournure sans rubrique (« il te reste à entrer le code », « à toi de saisir… »).
  const RENVOI =
    /(?:^|[\s(«])(?:il te reste à|il ne te reste (?:plus )?qu[’']à|à toi de|tu n[’']as plus qu[’']à|tu dois)\s+(?:aller|ouvrir|cliquer|saisir|taper|entrer|coller|appuyer|sélectionner)(?![a-zà-ÿ])/i
  const RENVOI_ANGLAIS =
    /(?:^|[\s("])(?:you still need to|all you (?:have|need) to do is|it[’']s up to you to|you just need to|you need to|you must|you have to)\s+(?:go|open|click|enter|type|paste|press|select)\b/i
  return (rubrique && GESTE.test(texte)) || RENVOI.test(texte) || RENVOI_ANGLAIS.test(texte)
}

export const RELANCE_FAIRE_LE_GESTE =
  'SYSTÈME: ta clôture confie à l’utilisateur un geste d’écran (ouvrir, cliquer, saisir) alors ' +
  'que tu as piloté le bureau dans CE tour. Fais le geste ' +
  'MAINTENANT avec desktop_act puis vérifie par desktop_observe. Ne le rends que s’il exige un ' +
  'secret que tu n’as pas (mot de passe, MFA) : nomme alors CE geste précis et pourquoi.'

/** Ce qui compte comme du code : une note, un style ou une image ne demande pas de test. */
const EXTENSION_DE_CODE = /\.(?:ts|tsx|mts|cts|mjs|cjs|js|jsx|cs|vb|py|ps1|sql|xaml|go|rs|java)$/u
/** Sous le dossier du tour, mais sans lien avec le projet : scripts jetables et données de l'app. */
const DOSSIERS_JETABLES: ReadonlySet<string> = new Set(['.autowin-tmp', '.autowin-data'])
/** Regarder le rendu est une preuve pour un changement visuel. Même chose que ces outils directs. */
const CAPTURE_EN_LIGNE_DE_COMMANDE =
  /\b(?:ui-capture|html-render-apercu|html-interactif-apercu|scene-3d-apercu)\b/u
export { COMMANDES_DE_CAPTURE }
/**
 * Le script de capture vraiment LANCÉ, en tête de commande : la relance se tait dès qu'il est cité,
 * mais la ligne « Preuves » ne peut pas compter `cat scripts/ui-capture.mjs` comme une capture.
 */
const LANCEMENT_DE_CAPTURE =
  /(?:^|[;&|\n(])\s*(?:\w+=\S*\s+)*node(?:\.exe)?\s+(?:--?\S+\s+)*["']?(?:[^\s"';&|]*[\\/])?(?:ui-capture|html-render-apercu|html-interactif-apercu|scene-3d-apercu)\.mjs\b([\s\S]*)$/u

const MAX_COMMANDE_DANS_LA_RELANCE = 300

export type PreuveManquante =
  { cas: 'rouge'; commande: string } | { cas: 'sans-preuve'; testNonCompte?: string }

/** Les faits du tour que lit la garde. Le texte de la réponse n'en fait pas partie, à dessein. */
export interface FaitsDePreuveDuTour {
  /** Le dossier de travail du tour : une écriture ailleurs (script jetable) n'y compte pas. */
  dossier: string
  /** Traces du fournisseur, cumulées sur toutes les itérations. */
  traces: readonly ExecutionEvidence[]
  /** Les `verify` joués dans le tour, à leur heure. */
  verifications: readonly { commande: string; ok: boolean; at?: number }[]
  orchestrationLancee: boolean
  /** Un `verify` n'a rien pu lancer : la garde a déjà sa réponse, la vérification est impossible. */
  verifyRefuse: boolean
  /** Une capture regardée par un outil direct. Celles en ligne de commande se lisent dans `traces`. */
  captureRegardee: boolean
  /** Faux si un redémarrage a fait perdre les premières itérations : leurs tests sont inconnus. */
  tourEntierVu: boolean
}

function cheminDeCodeDuTour(chemin: string, dossier: string): boolean {
  const nu = (valeur: string): string =>
    valeur.trim().replaceAll('\\', '/').toLowerCase().replace(/\/+$/u, '')
  const racine = nu(dossier)
  const cible = nu(chemin)
  if (!racine || !cible) return false
  let relatif = cible.replace(/^(?:\.\/)+/u, '')
  if (/^(?:[a-z]:\/|\/)/u.test(cible)) {
    if (!cible.startsWith(`${racine}/`)) return false
    relatif = cible.slice(racine.length + 1)
  }
  // Calculé APRÈS avoir retiré la racine : le dossier du tour vit parfois lui-même sous
  // `.autowin-data` (copie de travail d'un run), et ses fichiers sont bien du code.
  const dossiers = relatif.split('/')
  if (dossiers.includes('..') || dossiers.some((nom) => DOSSIERS_JETABLES.has(nom))) return false
  return EXTENSION_DE_CODE.test(relatif)
}

function aEcritDuCode(trace: ExecutionEvidence, dossier: string): boolean {
  if (!trace.ok || trace.kind !== 'mutation' || !ECRIVAINS_NATIFS.test(trace.type)) return false
  const chemins = trace.path ? [trace.path] : (trace.paths ?? [])
  return chemins.some((chemin) => cheminDeCodeDuTour(chemin, dossier))
}

/**
 * LE TOUR A ÉCRIT DU CODE SANS PREUVE RETENUE (2026-11-01, repris de Paperclip).
 *
 * Mesuré du 29/10 au 01/11 sur 139 demandes qui ont vraiment écrit du code par leurs Edit/Write : 66 %
 * finissent sur un test rouge, 5 % sans aucun test. Rien ne relançait l'agent sur ce point : le fil
 * se clôturait, et le rouge restait pour l'utilisateur.
 *
 * Lit des FAITS, jamais le texte : une clôture rédigée comme un succès ne fait pas taire la garde, et
 * un mot n'a pas à la réveiller. Aucun blocage : si l'agent ne fait rien, le tour finit et le Board
 * dit vrai. La couverture d'un rouge est `preuve-du-tour.ts`, la règle du Board : la relance ne peut
 * pas réclamer ce que le Board a déjà accepté.
 *
 * Couvre Claude (`Edit`/`Write`) et agy (`edit_file`/`write_file`…) ; muette pour Codex/Kimi qui
 * n'ont pas ces outils natifs d'écriture dans `traces`. Sans fait lisible, rien ne part.
 */
export function preuveManquanteDuTour(faits: FaitsDePreuveDuTour): PreuveManquante | undefined {
  if (faits.orchestrationLancee || faits.verifyRefuse) return undefined
  if (!faits.traces.some((trace) => aEcritDuCode(trace, faits.dossier))) return undefined
  const constats = [
    ...faits.traces.flatMap((trace) =>
      // fix-ok: la relance lisait `test.commande`, sans son `cd` : un vert lancé ailleurs taisait le
      // rouge du tour. La forme jouée se rejoue aussi « telle quelle », comme le demande la relance.
      (trace.testsLus ?? []).map((test) => ({
        commande: commandeJouee(test),
        ok: test.codeDeSortie === 0,
        at: test.at
      }))
    ),
    ...faits.verifications
  ].sort((a, b) => (a.at ?? Number.NEGATIVE_INFINITY) - (b.at ?? Number.NEGATIVE_INFINITY))
  const rouge = rougesRestants(
    constats.map((constat) => ({
      cle: constat.commande,
      commande: constat.commande,
      etat: constat.ok ? 'ok' : 'failed'
    }))
  ).at(-1)
  if (rouge) return { cas: 'rouge', commande: rouge }
  if (constats.length > 0 || !faits.tourEntierVu || faits.captureRegardee) return undefined
  if (faits.traces.some((t) => t.ok && CAPTURE_EN_LIGNE_DE_COMMANDE.test(t.command ?? '')))
    return undefined
  const testNonCompte = faits.traces.flatMap((trace) => trace.testsNonComptes ?? []).at(-1)
  return { cas: 'sans-preuve', ...(testNonCompte ? { testNonCompte } : {}) }
}

/**
 * Ce que les traces d'un appel savent et que `testsDuTerminal` ne garde pas : la ligne « Preuves » du
 * fil le relit après un redémarrage, quand les traces ont disparu. Un test illisible puis rejoué tel
 * quel avec un code lu n'est plus inconnu.
 */
export function autresPreuvesDesTraces(traces: readonly ExecutionEvidence[]): AutresPreuves {
  const inconnues = new Set<string>()
  const captures: string[] = []
  for (const trace of traces) {
    for (const test of trace.testsLus ?? []) inconnues.delete(commandeJouee(test))
    for (const commande of trace.testsNonComptes ?? []) inconnues.add(commande)
    const suite = LANCEMENT_DE_CAPTURE.exec(trace.command ?? '')?.[1]
    if (!trace.command || suite === undefined || !trace.ok) continue
    // Le code rendu est celui du DERNIER maillon : après `| tail`, seul le rapport du script fait foi.
    const rapport = /"ok":\s*(true|false)/u.exec(trace.stdout ?? '')?.[1]
    if (rapport === 'false') continue
    if (rapport === 'true' || !/[;&|\n]/u.test(suite)) captures.push(trace.command)
    else inconnues.add(trace.command)
  }
  return { sansIssue: [...inconnues].map((commande) => ({ commande })), captures }
}

/**
 * La relance : elle dit quoi rejouer, et laisse une sortie honnête quand ce n'est pas possible.
 * fix-ok: `verify` y était proposé sans lui demander : sous `.git` il refuse, et un nom en `.Test.`
 * part en `vitest related`, deux verts sans effet sur le rouge. `dossier` est celui du tour : c'est là
 * que `verify` lira le fichier et le script de test (3 écarts sur 28 formes avant, sonde du 01/11).
 */
export function relanceDePreuveManquante(manque: PreuveManquante, dossier: string): string {
  const borner = (commande: string): string =>
    commande.length > MAX_COMMANDE_DANS_LA_RELANCE
      ? `${commande.slice(0, MAX_COMMANDE_DANS_LA_RELANCE - 1)}…`
      : commande
  const fin =
    ' puis rends compte de ce que tu as réellement obtenu. Si c’est impossible, ou si ce résultat ' +
    'n’a aucun lien avec ton travail, écris « ⚠️ Non résolu » ou « non vérifié » avec la raison. ' +
    'Ta nouvelle réponse REMPLACE la précédente à l’écran : écris-la en entier.'
  if (manque.cas === 'rouge') {
    const rejeu = verifyPeutLeverCeRouge(manque.commande, (fichier) =>
      libelleDuVerifySur(fichier, dossier)
    )
      ? 'Rejoue-le tel quel (ou lance `verify` avec ce fichier pour cible),'
      : 'Rejoue-le tel quel,'
    return (
      'SYSTÈME: tu as modifié du code dans ce tour, et ce test est resté rouge sans qu’aucun vert ' +
      `plus récent ne le couvre : \`${borner(manque.commande)}\`. ${rejeu}${fin}`
    )
  }
  const cause = manque.testNonCompte
    ? `le test \`${borner(manque.testNonCompte)}\` ne compte pas : son code de sortie est illisible ` +
      '(tube, ou lancé en arrière-plan). Rejoue-le seul, au premier plan, ou lance'
    : 'aucun test n’a été joué. Lance une commande de test qui couvre ton changement, ou'
  return (
    `SYSTÈME: tu as modifié du code dans ce tour sans aucune preuve retenue : ${cause} ` +
    `\`verify\` avec une cible,${fin}`
  )
}

/** Un `verify` rend sa commande et son issue ; sans elles, il n'a rien vérifié (refus, plantage). */
export function issueDuVerify(data: unknown): { commande: string; ok: boolean } | undefined {
  if (!data || typeof data !== 'object') return undefined
  const { allowed, command, ok } = data as { allowed?: unknown; command?: unknown; ok?: unknown }
  if (allowed === false || typeof command !== 'string' || !command) return undefined
  return { commande: command, ok: ok === true }
}
