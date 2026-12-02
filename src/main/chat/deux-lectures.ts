/**
 * DEUX LECTURES PLAUSIBLES → UNE QUESTION, AVANT DE PAYER (2026-10-22).
 *
 * Mesure sur 911 conversations : l'agent pose 382 questions, presque toutes APRES le travail
 * (maquette à garder, suite, publication). Il ne demande presque jamais ce que l'utilisateur VEUT
 * DIRE. Une quinzaine de recadrages « t'as mal compris » viennent d'une lecture fausse qu'une seule
 * question aurait évitée, et les plus chers partent d'un run payé : deux
 * `/scout` (2,47 $ et 1,36 $) sur la même mauvaise lecture de « une task pratique pour /arena ».
 *
 * La cause n'est pas un oubli du modèle. Aucun modèle n'a lu la demande :
 * `/scout …` est routé par le code DIRECTEMENT vers l'orchestration (`agent-pilot.ts`, route
 * `explicit-skill`). Et quand le modèle orchestre lui-même, toute sa consigne lui dit de déduire
 * (constitution, Autonomie 3 et réflexe 1 : « hypothèse en une ligne » plutôt qu'une question).
 * Une phrase de plus n'y changerait rien : le contrôle doit vivre dans le code, au
 * point de passage.
 *
 * SEULEMENT À QUASI-ÉGALITÉ (2026-10-23). La première version posait la question dès que
 * le petit modèle voyait DEUX lectures, même quand l'une dominait : « choix de période » sur la
 * rivière de la Carte du projet (zoom ou filtre) a bloqué le tour alors que le zoom allait de soi.
 * L'utilisateur : « que en cas d'extrême ambiguïté (score de proba quasi égal) ». Chaque lecture
 * porte donc sa probabilité, et la question n'est posée que si les deux sont à
 * `ECART_MAX_POUR_DEMANDER` points ou moins ; sinon le travail part sur la lecture dominante,
 * ANNONCÉE en une ligne dans le fil (laquelle part, laquelle est écartée) et transmise au run ou au
 * modèle, pour que l'utilisateur corrige après coup sans être bloqué avant.
 *
 * À CHAQUE MESSAGE (2026-10-28). L'utilisateur, en voyant la ligne de temps en temps :
 * « met le tout le temps ». Le petit modèle rend donc TOUJOURS sa lecture, même sans ambiguïté
 * (`{ kind: 'retenue' }` sans lecture écartée), et la ligne s'affiche à chaque message écrit par un
 * humain. La QUESTION, elle, ne change pas : seulement à quasi-égalité, et seulement aux trois points
 * de passage d'avant (`agent-pilot.ts`).
 *
 * Ce module ne parle à AUCUN modèle : il fabrique la consigne d'un petit modèle, VALIDE sa réponse
 * et construit la question. L'appel lui-même est injecté (`index.ts`), comme le rangement du premier
 * message. Toute réponse inexploitable rend `undefined` : le travail part comme avant. Une question
 * inutile coûte un tour à l'utilisateur ; un contrôle en panne ne doit jamais bloquer un run.
 */
import type { ReponseAsk } from './ask-options'
import {
  DEBUT_LECTURE_RETENUE,
  DEBUT_PRECISION_DE_TACHE,
  sansPrecisionDeTache
} from '../../shared/lecture-retenue'
import { VOCABULAIRE_AUTOWIN } from '../consignes/vocabulaire-autowin'

/**
 * La consigne du petit modèle. Stable d'un appel à l'autre (cache).
 *
 * Première version rejouée sur le VRAI modèle le 2026-10-22 : « une seule lecture »
 * Et une fausse alerte sur une demande nette. Elle
 * demandait « la demande est-elle ambiguë ? » ; lue seule, une phrase paraît toujours claire. Ce qui
 * manquait : ce que fait la COMMANDE citée (`/scout` cherche des améliorations dans du code, pas un
 * exercice pour `/arena`), et la question qui compte — le résultat livré risque-t-il d'être jeté.
 *
 * Le VOCABULAIRE d'Autowin manquait aussi : « fais une super conv » sur un jeu
 * a été lu « améliorer ses dialogues » (tour 60eda4d2-c6e0-491d-8b34-116257bf3766) —
 * mesure et cause dans `vocabulaire-autowin.ts`.
 */
export const CONSIGNE_DEUX_LECTURES = [
  "Tu relis UNE demande adressée à un agent de développement, juste AVANT qu'il ne la traite. Ton",
  "rôle : montrer à l'utilisateur, en une phrase, ce que l'agent va comprendre, pour éviter qu'il",
  'réponde « t’as mal compris » après coup.',
  VOCABULAIRE_AUTOWIN,
  'Le dernier message de l’agent, s’il t’est donné, est le contexte : une demande courte ou une',
  'relance (« go », « ok », « met le ») porte sur ce dont il parlait, souvent sa dernière proposition.',
  'Les messages précédents de l’utilisateur restés SANS RÉPONSE, s’ils te sont donnés, font partie de',
  'la demande : elle les prolonge, les précise ou les regroupe (« tout », « un lot », « les deux »).',
  'Ta phrase couvre CHACUN de leurs sujets, sauf celui que la demande remplace explicitement.',
  'Une IMAGE jointe à la demande (souvent une capture d’écran) en fait partie : regarde-la AVANT de',
  'répondre. « ces blocs », « ça », « ici » désignent alors ce qu’elle montre : ta phrase nomme ce que',
  'tu y LIS (titres, libellés), jamais un objet deviné d’après le seul texte du fil.',
  'Question : deux personnes compétentes, qui connaissent les commandes citées, pourraient-elles',
  'comprendre cette demande de deux façons qui mènent à des travaux ou des réponses DIFFÉRENTS, au',
  "point que l'un des deux résultats serait jeté ?",
  'Regarde en priorité :',
  "- l'ÉCART entre ce que fait la commande citée (sa description t'est donnée) et l'objet que la",
  '  demande veut obtenir : la commande, faite comme d’habitude, livrerait-elle autre chose ?',
  '- un mot qui, dans ce contexte, peut désigner deux objets différents ;',
  '- un CONSTAT sans consigne, qui peut se régler de deux façons opposées (retirer l’élément qui',
  '  gêne, ou l’ajuster en le gardant).',
  'Ne compte PAS : un détail d’exécution que l’agent tranche seul (comment coder, quel fichier), ni',
  'une règle établie (un test rouge se corrige dans le code, jamais en desserrant le test).',
  'Réponds UNIQUEMENT par une ligne JSON, sans texte autour :',
  '{"lectures":[{"texte":"<ce que la demande veut obtenir>","proba":100}]} si une seule lecture est',
  'plausible ;',
  'sinon {"lectures":[{"texte":"<la lecture la plus probable>","proba":<entier>},',
  '{"texte":"<l\'autre lecture>","proba":<entier>}]}.',
  '« proba » : la probabilité, en pourcentage, que l’utilisateur veuille dire CETTE lecture ; les',
  'deux font 100. Estime-la honnêtement d’après les mots de la demande et le contexte, sans la',
  'ramener vers 50 par prudence.',
  'Chaque texte : UNE phrase de 160 caractères au plus, qui REPREND LES MOTS de la demande et dit',
  'concrètement ce qu’elle veut obtenir, en précisant le sens du passage ambigu s’il y en a un.',
  'Aucun jargon, aucun nom de fichier que la demande ne cite pas.'
].join('\n')

/**
 * Écart maximal, en points de probabilité, entre les deux lectures pour poser la question
 * (55/45 au plus). Au-delà, une lecture domine : la question couperait le tour de l'utilisateur pour
 * un choix que l'agent tranche seul.
 */
export const ECART_MAX_POUR_DEMANDER = 10

/** Les commandes `/nom` citées dans la demande, dans l'ordre, sans doublon. */
export function commandesCitees(demande: string): string[] {
  const noms: string[] = []
  for (const trouve of demande.matchAll(/(?:^|\s)\/([a-z][\w-]{1,63})(?=[\s.,;:!?)]|$)/giu)) {
    const nom = trouve[1].toLowerCase()
    if (!noms.includes(nom)) noms.push(nom)
  }
  return noms
}

/**
 * Les commandes citées, plus le PREMIER MOT quand il n'a pas de barre oblique : une skill nommée
 * ainsi (« kaizen », « heal … ») est aussi une invocation (chat-pilotage-prompt, « SKILL NOMMÉE =
 * SKILL INVOQUÉE »). Sans sa description, le petit modèle a lu « kaizen » comme « proposer sans les
 * appliquer » — l'inverse de la skill. Un premier mot qui n'est pas une commande connue
 * est écarté plus loin, faute de description.
 */
export function commandesNommees(demande: string): string[] {
  const premierMot = /^\s*([a-z][\w-]{1,63})(?=[\s.,;:!?]|$)/iu.exec(demande)?.[1]?.toLowerCase()
  const nommees = premierMot && !demande.trimStart().startsWith('/') ? [premierMot] : []
  return [...new Set([...nommees, ...commandesCitees(demande)])]
}

/** Plafond d'une description de commande remise au petit modèle. */
const PLAFOND_DESCRIPTION = 400

/** Plafond d'une lecture posée en BOUTON : son libellé (`ask-options.ts`, PLAFOND_LIBELLE). */
const PLAFOND_LECTURE = 200
/**
 * Plafond d'une lecture ANNONCÉE dans le fil, qui n'est pas un bouton. La consigne demande 160
 * caractères, mais le petit modèle ne compte pas les caractères : sur les demandes en plusieurs
 * étapes, il rendait 220 à 230 caractères en JSON valide. Jetée à 200, sa réponse était payée,
 * marquée « illisible » dans `cost.jsonl` (44 appels, 2026-11-12) et le fil restait sans ligne.
 * Au-delà de ce plafond, ce n'est plus une phrase : la réponse reste refusée.
 */
export const PLAFOND_LECTURE_ANNONCEE = 400
/** Extrait du dernier message de l'agent remis comme contexte : assez pour « nan, pas ça ». */
const PLAFOND_CONTEXTE = 800

/**
 * L'extrait du dernier message de l'agent : son DÉBUT et sa FIN. Depuis que chaque message est lu
 * Une relance (« go », « met le ») porte le plus souvent sur la FIN de ce message — sa
 * proposition, sa recommandation — que le seul début coupait.
 */
export function extraitDuContexte(contexte: string): string {
  if (contexte.length <= PLAFOND_CONTEXTE) return contexte
  const moitie = PLAFOND_CONTEXTE / 2
  return `${contexte.slice(0, moitie).trimEnd()} […] ${contexte.slice(-moitie).trimStart()}`
}

/** Au plus tant de messages restés sans réponse, chacun coupé à tant de caractères. */
const PLAFOND_DEMANDES_RESTEES = 6
const PLAFOND_DEMANDE_RESTEE = 400

/** Le projet d'une conversation : le dépôt de son dossier de travail, nommé comme l'utilisateur le voit. */
export type ProjetDuFil = { nom: string; dossier: string }

/**
 * La charge envoyée au petit modèle : le projet de la conversation, ce que font les commandes
 * citées, l'extrait de contexte s'il existe, les messages restés sans réponse
 * (`demandesResteesSansReponse`), les images jointes, puis la demande.
 *
 * LE PROJET D'ABORD (kaizen conv-2299, 2026-12-02). « il me faut un max d'autocomplete », dans un fil
 * dont le dossier de travail était D:\SaisieAudienceWeb, a été annoncé « Ajouter un maximum
 * d'autocomplétion dans la zone de saisie des conversations d'Autowin (commandes, numéros de conv,
 * fichiers…) ». L'utilisateur a coupé le tour : « pas dans autowin dans saisie d'audience web j'ai
 * mis ça en CWD ». Cause : la charge ne portait AUCUN dossier, et la consigne (`VOCABULAIRE_AUTOWIN`)
 * disait « l'agent travaille DANS Autowin OS » ; une demande sans objet nommé retombait sur Autowin.
 */
export function chargeDeuxLectures(
  demande: string,
  dernierMessageAgent?: string,
  descriptionsDesCommandes: Readonly<Record<string, string>> = {},
  demandesRestees: readonly string[] = [],
  /** Le nombre d'images jointes à la demande, remises au modèle à côté de cette charge. */
  imagesJointes = 0,
  /** Le projet de la conversation (`projetDuDossier`) ; absent hors de tout dossier de travail. */
  projet?: ProjetDuFil
): string {
  const contexte = (dernierMessageAgent ?? '').replace(/\s+/gu, ' ').trim()
  const commandes = commandesNommees(demande)
    .filter((nom) => descriptionsDesCommandes[nom])
    .map(
      (nom) =>
        `- /${nom} : ${descriptionsDesCommandes[nom].replace(/\s+/gu, ' ').trim().slice(0, PLAFOND_DESCRIPTION)}`
    )
  const restees = demandesRestees
    .map((texte) => texte.replace(/\s+/gu, ' ').trim().slice(0, PLAFOND_DEMANDE_RESTEE))
    .filter(Boolean)
    .slice(-PLAFOND_DEMANDES_RESTEES)
    .map((texte) => `- ${texte}`)
  return [
    projet
      ? `Projet de la conversation (son dossier de travail) : « ${projet.nom} » (${projet.dossier}). Une demande qui ne nomme pas d'autre cible porte sur CE projet.\n`
      : '',
    commandes.length ? `Ce que font les commandes citées :\n${commandes.join('\n')}\n` : '',
    contexte
      ? `Dernier message de l'agent (extrait, pour le contexte) :\n${extraitDuContexte(contexte)}\n`
      : '',
    restees.length
      ? `Messages précédents de l'utilisateur, restés sans réponse (leur tour a été coupé) — ils font partie de la demande :\n${restees.join('\n')}\n`
      : '',
    imagesJointes > 0
      ? `La demande a ${imagesJointes} ${imagesJointes > 1 ? 'images jointes' : 'image jointe'} : regarde-${imagesJointes > 1 ? 'les' : 'la'} avant de répondre.\n`
      : '',
    `Demande de l'utilisateur :\n${demande.trim()}`
  ]
    .filter(Boolean)
    .join('\n')
}

function sansAccent(texte: string): string {
  return texte.normalize('NFD').replace(/[̀-ͯ]/gu, '')
}

/** Mots-outils écartés : ils ne disent rien de ce que l'utilisateur a voulu nommer. */
const MOTS_OUTILS = new Set(
  (
    'avec dans pour mais plus tout tous toute toutes cette celui celle ceux etre avoir fait faire ' +
    'sont nous vous elle elles leur leurs quand comme alors donc aussi bien tres quel quelle quels ' +
    'quelles juste encore moins sans sous entre vers chez depuis pendant avant apres parce faut ' +
    'veux voudrais peux peut dois doit stp merci ceci cela voila oui non'
  ).split(' ')
)

/** Les mots qui PORTENT la demande : 4 lettres ou plus, sans accent, hors mots-outils. */
export function motsPorteurs(texte: string): Set<string> {
  const mots = sansAccent(texte)
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((mot) => mot.length >= 4 && !MOTS_OUTILS.has(mot))
  return new Set(mots)
}

/**
 * La lecture reprend-elle les MOTS de l'utilisateur ? Exigence de l'utilisateur : « les deux
 * lectures dans mes mots ». Une reformulation savante l'oblige à décoder ce qu'on lui propose ; on
 * exige donc au moins trois mots porteurs de sa demande (tous, si elle en compte moins).
 */
export function reprendSesMots(lecture: string, demande: string): boolean {
  const siens = motsPorteurs(demande)
  if (!siens.size) return false
  const requis = Math.min(3, siens.size)
  let repris = 0
  for (const mot of motsPorteurs(lecture)) if (siens.has(mot)) repris += 1
  return repris >= requis
}

/** Une lecture lue dans la réponse : son texte et sa probabilité brute (normalisée ensuite). */
function lireUneLecture(brut: unknown): { texte: string; proba: number } | undefined {
  if (!brut || typeof brut !== 'object') return undefined
  const { texte, proba } = brut as { texte?: unknown; proba?: unknown }
  if (typeof texte !== 'string' || !texte.trim()) return undefined
  if (typeof proba !== 'number' || !Number.isFinite(proba) || proba < 0) return undefined
  return { texte: texte.trim(), proba }
}

/**
 * Ce que le contrôle décide : POSER la question (quasi-égalité), ou partir sur la lecture RETENUE
 * en l'annonçant (« que je puisse corriger après coup sans être bloqué avant »).
 * `ecartee` absente : la demande n'avait qu'une lecture, annoncée quand même.
 */
export type IssueDesLectures =
  | { kind: 'question'; lectures: [string, string] }
  | { kind: 'retenue'; retenue: string; ecartee?: string }

/**
 * La lecture à ANNONCER, quelle que soit l'issue : là où la question n'est pas posée (un tour sans
 * travail payant ni changement d'affichage), la plus probable des deux est annoncée, l'autre nommée.
 */
export function lectureAAnnoncer(
  issue: IssueDesLectures
): Extract<IssueDesLectures, { kind: 'retenue' }> {
  return issue.kind === 'retenue'
    ? issue
    : { kind: 'retenue', retenue: issue.lectures[0], ecartee: issue.lectures[1] }
}

/**
 * La décision tirée de la réponse du petit modèle, ou `undefined`.
 *
 * `undefined` dans TOUS les cas douteux — JSON illisible, aucune lecture, une lecture SANS
 * probabilité, deux lectures identiques, une lecture au-delà de `PLAFOND_LECTURE_ANNONCEE`. Le
 * travail part alors comme avant, sans annonce : ce contrôle ne doit jamais devenir un mur.
 * UNE lecture valide : `retenue` sans lecture écartée. Deux lectures valides : `question`
 * si leur écart est de `ECART_MAX_POUR_DEMANDER` points ou moins, qu'elles reprennent ses mots ET
 * tiennent dans un bouton ; sinon `retenue` — la plus probable part, l'autre est nommée pour
 * pouvoir corriger.
 */
export function lireLesLectures(reponse: unknown, demande: string): IssueDesLectures | undefined {
  if (typeof reponse !== 'string') return undefined
  const json = reponse.match(/\{[\s\S]*\}/u)?.[0]
  if (!json) return undefined
  let brut: unknown
  try {
    brut = JSON.parse(json)
  } catch {
    return undefined
  }
  const lectures = (brut as { lectures?: unknown })?.lectures
  if (Array.isArray(lectures) && lectures.length === 1) {
    const seule = lireUneLecture(lectures[0])
    if (!seule || seule.texte.length > PLAFOND_LECTURE_ANNONCEE) return undefined
    return { kind: 'retenue', retenue: seule.texte }
  }
  if (!Array.isArray(lectures) || lectures.length !== 2) return undefined
  const lues = lectures.map(lireUneLecture)
  if (!lues[0] || !lues[1]) return undefined
  // Normalisée : un modèle qui répond 0,55/0,45 ou 60/30 reste comparable à 55/45.
  const total = lues[0].proba + lues[1].proba
  if (total <= 0) return undefined
  const [premiere, seconde] = [lues[0], lues[1]].sort((x, y) => y.proba - x.proba)
  const [a, b] = [premiere.texte, seconde.texte]
  if (a.length > PLAFOND_LECTURE_ANNONCEE || b.length > PLAFOND_LECTURE_ANNONCEE) return undefined
  const cle = (texte: string): string =>
    sansAccent(texte).toLowerCase().replace(/\W+/gu, ' ').trim()
  if (cle(a) === cle(b)) return undefined
  const ecart = ((premiere.proba - seconde.proba) / total) * 100
  // Les BOUTONS doivent être dans ses mots ; la ligne, non : sur le vrai
  // modèle, « met le tout le temps » lu « à chaque demande » perdait sa ligne faute du mot « temps ».
  const dansSesMots = reprendSesMots(a, demande) && reprendSesMots(b, demande)
  // Un libellé de bouton est coupé à 200 caractères : une lecture plus longue ne se pose pas en
  // question, elle s'annonce.
  const tientDansUnBouton = a.length <= PLAFOND_LECTURE && b.length <= PLAFOND_LECTURE
  return ecart <= ECART_MAX_POUR_DEMANDER && dansSesMots && tientDansUnBouton
    ? { kind: 'question', lectures: [a, b] }
    : { kind: 'retenue', retenue: a, ecartee: b }
}

/**
 * Les deux lectures à soumettre à l'utilisateur, la plus probable d'abord — seulement à
 * quasi-égalité ; `undefined` sinon (lecture dominante ou réponse douteuse).
 */
export function lireDeuxLectures(reponse: unknown, demande: string): [string, string] | undefined {
  const issue = lireLesLectures(reponse, demande)
  return issue?.kind === 'question' ? issue.lectures : undefined
}

/**
 * Ce que le pilote transmet au lecteur pour la ligne de coût de l'appel (2026-11-02).
 * Mesuré sur `cost.jsonl` depuis le 20/10 : 716 lignes `deuxLectures` sans fil, et 527 dont
 * l'issue était la réponse brute coupée avant la deuxième lecture. Seul le pilote sait à quel fil
 * le tour appartient et ce qu'il tire de la réponse ; le lecteur, lui, tient le journal des coûts.
 */
export type TraceDesLectures = {
  conversationId?: string
  /** La décision du contrôle sur cette réponse, en une ligne (`issueDesLecturesPourLaTrace`). */
  issue: (reponse: string) => string
}

/**
 * Où le tour en est quand il lit la demande. `avant-d-agir` : il ATTEND la lecture avant
 * un run payant ou un changement d'affichage, et pose la question à égalité. `en-parallele` : un tour
 * ordinaire, qui ANNONCE la plus probable sans l'attendre ; la question n'y part que si un run suit.
 */
export type MomentDeLaLecture = 'avant-d-agir' | 'en-parallele'

/**
 * La décision du contrôle, en une ligne lisible dans `cost.jsonl` — comme `issueDeDecision` pour le
 * choix du workflow. « question posée » n'est écrite que là où le tour attend la lecture pour agir :
 * l'égalité y ferme le tour sur la question (`agent-pilot.ts`). Lue en parallèle d'un tour ordinaire,
 * l'égalité ne pose RIEN tant que le modèle ne lance pas de run — objection du contrôle final
 * L'étiquette d'avant écrivait « question » sur des tours où aucune ne partait. Limite :
 * la ligne est écrite à la réponse du petit modèle, avant de savoir si un run suivra ; le décompte
 * exact des questions posées reste la commande `ask` « Laquelle des deux lectures veux-tu ? » du
 * journal du tour. Une réponse illisible garde son début : de quoi lire un format inattendu. Vide →
 * `''`, que `resumerIssue` écrit « (réponse vide) ».
 */
export function issueDesLecturesPourLaTrace(
  reponse: string,
  demande: string,
  tour: { questionPermise: boolean; moment: MomentDeLaLecture }
): string {
  if (!reponse.trim()) return ''
  const issue = lireLesLectures(reponse, demande)
  if (!issue) return `illisible : ${reponse}`
  if (issue.kind === 'retenue') return issue.ecartee ? '2 lectures : annoncée' : 'nette'
  if (!tour.questionPermise) return '2 lectures : annoncée (question non permise)'
  return tour.moment === 'avant-d-agir'
    ? '2 lectures : question posée'
    : '2 lectures : à égalité, question seulement si un run suit'
}

/**
 * La ligne affichée dans le fil quand une lecture domine : ce que l'agent a compris,
 * et rien d'autre. L'autre lecture n'y figure plus (2026-10-29 : « le bloc compréhension
 * met tout le temps : si tu voulais plutôt, c'est nul, mets juste ce qu'il a compris, point ») ;
 * elle reste dans la tâche du run et la consigne du modèle, qui doivent savoir ce qui est écarté.
 */
export function annonceDeLaLectureRetenue(retenue: string): string {
  return `${DEBUT_LECTURE_RETENUE}« ${retenue} »`
}

/**
 * La même lecture, ajoutée à la tâche d'un run : sans elle, le run relirait la demande à sa façon
 * et pourrait faire autre chose que ce que la ligne affichée vient d'annoncer.
 */
export function tacheAvecLectureRetenue(tache: string, retenue: string, ecartee?: string): string {
  const precision = ecartee
    ? `${DEBUT_PRECISION}« ${retenue} » (l'autre lecture, « ${ecartee} », est écartée).`
    : `${DEBUT_PRECISION}« ${retenue} ».`
  return tache.includes(precision) ? tache : `${tache.trimEnd()}\n\n${precision}`
}

const DEBUT_PRECISION = DEBUT_PRECISION_DE_TACHE

/**
 * La tâche SANS cette précision : ce que l'utilisateur a tapé. Tout ce qui lit la demande pour y
 * trouver une CIBLE passe par ici : la précision est une paraphrase du modèle, et elle porte aussi
 * la lecture ÉCARTÉE. Le /kaizen (tour c7de932e-abac-4f8b-ba34-1b6335b62653) a pris le
 * `/draft` de cette lecture écartée pour une commande citée, et audité à la place.
 */
export function sansPrecisionDeLecture(tache: string): string {
  return sansPrecisionDeTache(tache)
}

/**
 * La même lecture, remise au modèle du chat quand il fait le travail lui-même (changement
 * d'affichage). « SYSTÈME: » la fait encadrer comme une relance d'Autowin, jamais comme des mots de
 * l'utilisateur (`baliserRelanceAutomatique`).
 */
/** Le nom de la ligne pour le modèle (2026-10-29 : « la balise compréhension doit
 *  s'appeler compréhension par le modèle ») : c'est le mot de l'étiquette affichée dans le fil. */
const NOM_DE_LA_LIGNE =
  'Si tu dois parler de cette ligne, appelle-la « compréhension », jamais « lecture retenue ».'

export function consigneDeLectureRetenue(retenue: string, ecartee?: string): string {
  if (!ecartee)
    return [
      'SYSTÈME: la demande ci-dessus a été relue avant toi, et une seule lecture en est plausible.',
      `L'utilisateur a déjà vu la ligne « compréhension » : ${annonceDeLaLectureRetenue(retenue)}`,
      'Ne la réannonce pas. Si tu comprends sa demande autrement, dis-le en une phrase en tête de ta réponse.',
      NOM_DE_LA_LIGNE
    ].join('\n')
  return [
    'SYSTÈME: la demande ci-dessus pouvait se lire de deux façons ; la plus probable a été retenue.',
    `L'utilisateur a déjà vu la ligne « compréhension » : ${annonceDeLaLectureRetenue(retenue)}`,
    `L'autre lecture, écartée : « ${ecartee} ».`,
    `Fais le travail selon cette lecture : « ${retenue} ». Ne la réannonce pas et ne pose pas la question.`,
    NOM_DE_LA_LIGNE
  ].join('\n')
}

/**
 * Le préfixe à garder devant chaque lecture envoyée : la commande de phase (`/scout`).
 *
 * Le texte cliqué DEVIENT le message de l'utilisateur. Sans le préfixe, « /scout <lecture> » perdait
 * sa phase et repartait au modèle au lieu du run demandé.
 */
export function prefixeDeCommande(demande: string): string {
  return /^\/[\w-]+(?=\s|$)/u.exec(demande.trim())?.[0] ?? ''
}

/**
 * Le texte du tour qui pose la question. Il sert AUSSI de marque : le tour suivant le retrouve dans
 * l'historique et ne repose pas la question (`suitUneQuestionDesLectures`), même après un
 * redémarrage de l'app, et même si l'utilisateur a tapé sa propre réponse au lieu de cliquer.
 */
export const AVIS_DEUX_LECTURES =
  'Ta demande peut se lire de deux façons, qui ne mènent pas au même travail : je n’ai rien lancé ni modifié tant que tu n’as pas choisi.'

/** La question à poser : deux réponses, la plus probable recommandée, chacune renvoyant SA lecture. */
export function questionDesDeuxLectures(
  lectures: [string, string],
  demande: string
): { question: string; options: ReponseAsk[] } {
  const prefixe = prefixeDeCommande(demande)
  const envoi = (lecture: string): string => (prefixe ? `${prefixe} ${lecture}` : lecture)
  return {
    question: 'Laquelle des deux lectures veux-tu ?',
    options: [
      { libelle: lectures[0], recommande: true, envoi: envoi(lectures[0]) },
      { libelle: lectures[1], envoi: envoi(lectures[1]) }
    ]
  }
}

/**
 * Le message de l'utilisateur répond-il à une question des deux lectures ? UNE question par
 * demande : la réponse — cliquée ou tapée — n'est jamais réinterrogée.
 */
export function suitUneQuestionDesLectures(
  historique: ReadonlyArray<{ role: string; content?: unknown }>
): boolean {
  for (let i = historique.length - 1; i >= 0; i--) {
    const message = historique[i]
    if (message.role === 'user') continue
    if (message.role !== 'assistant') return false
    return typeof message.content === 'string' && message.content.includes(AVIS_DEUX_LECTURES)
  }
  return false
}

/**
 * TOURS COUPÉS : LES MESSAGES QU'ILS ONT LAISSÉS SANS RÉPONSE (2026-11-05).
 *
 * L'utilisateur a écrit quatre messages d'affilée, chacun coupant le tour d'avant : « améliore la
 * shape », « keep pushing (fur, kimono fabric, expressions) », « son kimono a pas une belle forme »,
 * puis « améliore tout fait un lot ». Le petit modèle ne recevait que le dernier, avec pour contexte
 * le « dernier message de l'agent » : le tour coupé juste avant, réduit à sa ligne compréhension
 * « Retoucher la forme 3D du kimono… ». Il a compris « tout ce qui a été évoqué sur le kimono ».
 * L'utilisateur : « il conglomere pas mes 3 messages précédents, il focus sur le dernier ».
 *
 * Un message de l'agent n'a RÉPONDU à rien quand son tour a été arrêté (`arrete`, posé par
 * `run-pilot-chat.ts` depuis le statut du store), ou quand il ne porte que sa ligne
 * compréhension et des marques d'artefact (un appelant qui ne transmet pas le statut).
 */
type MessageDuFil = { role: string; content?: unknown; arrete?: boolean; avisDeLApp?: boolean }

/*
 * UN AVIS DE L'APP N'EST PAS UNE RÉPONSE DE L'AGENT (2026-11-06).
 *
 * « ya des concurrents gratuits ? », envoyé deux fois après une réponse sur les voix d'ElevenLabs :
 * la première ligne compréhension a dit « concurrents d'ElevenLabs » (tour 87e4b765), la seconde
 * « concurrents gratuits à Autowin OS » (tour 8fa1a909). Entre les deux, l'app avait posé SOUS la
 * réponse sa carte « GIT : rien publié … tests rouges src/main/… » (`noteATrier`, git-apres-fil.ts),
 * un message `assistant` comme les autres. Pris pour le dernier message de l'agent, il a remplacé
 * la conversation sur les voix dans le contexte du petit modèle.
 *
 * Le store tient déjà la règle : la réponse d'un tour porte son `turnId` dès `beginTurn`, un avis
 * n'en a pas (`store/conversations.ts`, `append`). Mesuré le 2026-11-06 sur les fils actifs :
 * 1 775 réponses avec `turnId` ; les 49 messages sans sont tous des avis (31 cartes Git,
 * 10 bascules de dossier, 8 « Reprise du fil »). Le renderer ne transmet pas `turnId` : le marquage
 * se fait là où l'historique rejoint le store (`run-pilot-chat.ts`), comme `arrete`.
 */
export function contenusDesAvisDeLApp(
  stockes: ReadonlyArray<{ role: string; content?: unknown; turnId?: string }>
): Set<string> {
  const contenus = new Set<string>()
  for (const m of stockes)
    if (m.role === 'assistant' && !m.turnId && typeof m.content === 'string' && m.content.trim())
      contenus.add(m.content)
  return contenus
}

function neRepondARien(message: MessageDuFil): boolean {
  if (message.arrete || message.avisDeLApp) return true
  if (typeof message.content !== 'string') return true
  const reste = message.content
    .split('\n')
    .map((ligne) => ligne.trim())
    .filter(
      (ligne) =>
        ligne &&
        !ligne.startsWith(DEBUT_LECTURE_RETENUE.trim()) &&
        !ligne.startsWith('Lecture retenue :') &&
        !/^\[(?:artefact|a exécuté)[^\]]*\]$/u.test(ligne)
    )
  return reste.length === 0
}

/**
 * Le dernier message de l'agent QUI A RÉPONDU, avant la demande : le contexte d'un « nan, pas ça ».
 * Un tour coupé est sauté : sa seule ligne compréhension n'est qu'une paraphrase d'un message que
 * `demandesResteesSansReponse` remet désormais tel quel.
 */
export function dernierMessageAgent(historique: ReadonlyArray<MessageDuFil>): string | undefined {
  for (let i = historique.length - 1; i >= 0; i--) {
    const message = historique[i]
    if (message.role !== 'assistant' || typeof message.content !== 'string') continue
    if (neRepondARien(message)) continue
    return message.content
  }
  return undefined
}

/**
 * Les messages de l'utilisateur écrits AVANT la demande courante et restés sans réponse : ceux qui
 * ne sont séparés d'elle que par des tours coupés. Dans l'ordre où il les a écrits ; vide dès que
 * l'agent a répondu entre-temps. La demande courante (dernier message utilisateur) n'en fait pas
 * partie.
 */
export function demandesResteesSansReponse(historique: ReadonlyArray<MessageDuFil>): string[] {
  return messagesRestesSansReponse(historique).flatMap((message) =>
    typeof message.content === 'string' && message.content.trim() ? [message.content.trim()] : []
  )
}

/**
 * Les mêmes messages, entiers et dans l'ordre où il les a écrits, y compris ceux SANS texte : une
 * capture envoyée seule fait partie de la demande autant qu'une phrase, et c'est son image que le
 * petit modèle doit voir (`imagesDesMessages`, pieces-jointes-du-fil.ts).
 */
export function messagesRestesSansReponse<M extends MessageDuFil>(
  historique: ReadonlyArray<M>
): M[] {
  let i = historique.length - 1
  while (i >= 0 && historique[i].role !== 'user') i--
  i-- // la demande courante
  const restes: M[] = []
  for (; i >= 0; i--) {
    const message = historique[i]
    if (message.role === 'user') {
      restes.unshift(message)
      continue
    }
    if (message.role === 'assistant' && neRepondARien(message)) continue
    break
  }
  return restes
}

/** Les messages qui ne portent pas de demande neuve : une relance reprend la précédente. */
const RELANCE =
  /^\s*(ok|okay|go|vas-?y|continue|oui|yes|valide|parfait|d'accord|dac|top|merci)\b[\s.!]*$/iu

/**
 * La demande mérite-t-elle une QUESTION en cas de doute ? Filtre déterministe : écarte un message
 * vide, d'un à trois mots, ou une relance (« ok », « go »). Ces messages sont
 * quand même LUS pour la ligne affichée ; seule la question leur reste épargnée.
 */
export function meriteUneLecture(demande: string | undefined): boolean {
  const texte = (demande ?? '').trim()
  if (!texte || RELANCE.test(texte)) return false
  return texte.split(/\s+/u).length >= 4
}

/**
 * La demande vise-t-elle à CHANGER ce qui s'affiche ? Filtre du chemin SANS orchestration.
 *
 * On ne voit pas, depuis le code, les éditions que le modèle fera avec ses outils natifs : on lit
 * donc la demande AVANT de lui passer la main. Le filtre est volontairement large — un faux positif
 * coûte un petit appel qui répond « une seule lecture », un faux négatif garde le comportement
 * d'avant. Une QUESTION (« comment… », « pourquoi… », « … ? ») n'est pas une demande de changement.
 */
const CIBLE_DE_RENDU =
  /(?<![\p{L}\p{N}_])(?:bouton|boutons|barre|barres|menu|menus|onglet|onglets|tab|tabs|widget|widgets|panneau|panel|graph|graphe|th[eè]me|couleur|couleurs|ic[oô]ne|[eé]cran|vue|page|fen[eê]tre|popup|pop-up|modale?|carte|card|bloc|affichage|style|css|design|maquette|apparence|fond|police|texte|libell[eé]s?|termes|titre|scroll|ligne|colonne|tuile|accueil|layout|disposition)(?![\p{L}\p{N}_])/iu
const QUESTION =
  /^\s*(?:comment|pourquoi|pk|est-ce que|c'est quoi|quel(?:le)?s?|o[uù]|combien|qui|quoi)\b/iu

export function demandeDeChangementDeRendu(demande: string | undefined): boolean {
  const texte = (demande ?? '').trim()
  if (!texte || !CIBLE_DE_RENDU.test(texte)) return false
  if (QUESTION.test(texte) || /\?\s*$/u.test(texte)) return false
  return true
}

/**
 * La demande est-elle une QUESTION pure, sans rien à faire ? Filtre déterministe, fait AVANT le tour
 * pour choisir un modèle moins cher (les questions ne coûtent pas le prix d'une action).
 *
 * Penche vers « action » au moindre doute : un faux négatif garde le modèle du chat (coût normal), un
 * faux positif confierait une action au modèle léger. Trois portes, toutes à fermer :
 *  1. aucun verbe d'action dans le message (liste large : écrire, exécuter, déplacer, envoyer…) ;
 *  2. une demande de possibilité (« peux-tu… ») n'est sans action que si son verbe est de LECTURE,
 *     dans la liste fermée ci-dessous ;
 *  3. une question sans formule de possibilité doit commencer par un mot interrogatif, ou en contenir un.
 * Et ni commande (`/…`) ni relance (« ok », « go »), dont l'action dépend du tour précédent.
 */
const INTERROGATIF =
  /^\s*(?:comment|pourquoi|pk|quel(?:le)?s?|o[uù]|combien|qui|quoi|est-ce|c['’]est quoi|qu['’]est-ce|explique[rz]?|expliquer|r[ée]sum[ée]r?|d[ée]cris|d[ée]crire)\b/iu
const MOT_INTERROGATIF =
  /(?<![\p{L}])(?:comment|pourquoi|quel(?:le)?s?|o[ùu]|combien|qui|quoi|quand|lequel|laquelle|est-ce|qu['’]est-ce)(?![\p{L}])/iu
const DEMANDE_DE_POSSIBILITE =
  /^\s*(?:peux-tu|pourrais-tu|saurais-tu|sais-tu|tu peux|tu pourrais|pouvez-vous|peut-on|est-ce que tu peux|est-ce que tu pourrais)\s+/iu
// fix-ok: cause mesurée — le tri ne voyait que les verbes d'une petite liste : « écrire », « exécuter »,
// « déplacer », « envoyer », « merger » passaient, et 13 demandes d'action sur 19 partaient sur Haiku.
const VERBE_DE_LECTURE =
  /^(?:me\s+|nous\s+|moi\s+)?(?:lire|relire|voir|montrer|afficher|expliquer|r[ée]sumer|d[ée]crire|comparer|chercher|retrouver|trouver|lister|compter|dire|savoir|comprendre|donner|citer|rappeler|regarder|consulter)(?![\p{L}])/iu
const VERBE_D_ACTION =
  /(?<![\p{L}])(?:[ée]cri\p{L}*|exécut\p{L}*|execut\p{L}*|d[ée]plac\p{L}*|envoi\p{L}*|envoy\p{L}*|merg\p{L}*|[ée]dit\p{L}*|copi\p{L}*|rebas\p{L}*|compil\p{L}*|build\p{L}*|install\p{L}*|supprim\p{L}*|efface\p{L}*|renomm\p{L}*|r[ée]par\p{L}*|corrig\p{L}*|modifi\p{L}*|cr[ée]\p{L}*|ajout\p{L}*|lanc\p{L}*|orchestr\p{L}*|commit\p{L}*|push\p{L}*|publi\p{L}*|d[ée]ploi\p{L}*|remplac\p{L}*|impl[ée]ment\p{L}*|change\p{L}*|refactor\p{L}*|migr\p{L}*|restaur\p{L}*|annul\p{L}*|relanc\p{L}*|ferm\p{L}*|arr[êe]t\p{L}*|red[ée]marr\p{L}*|fusionn\p{L}*|range\p{L}*|nettoi\p{L}*|sauvegard\p{L}*|enregistr\p{L}*|fais|faire|fait|mets?|mettre)(?![\p{L}])/iu

export function demandeSansAction(demande: string | undefined): boolean {
  const texte = (demande ?? '').trim()
  if (!texte || texte.startsWith('/') || RELANCE.test(texte)) return false
  if (VERBE_D_ACTION.test(texte)) return false
  const possibilite = DEMANDE_DE_POSSIBILITE.exec(texte)
  if (possibilite) return VERBE_DE_LECTURE.test(texte.slice(possibilite[0].length))
  return INTERROGATIF.test(texte) || (/\?\s*$/u.test(texte) && MOT_INTERROGATIF.test(texte))
}
