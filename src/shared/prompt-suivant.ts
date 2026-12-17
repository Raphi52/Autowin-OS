/** Les propositions explicites priment sur la formulation destinée au lecteur.
 * Une note classe un choix. Elle ne donne aucun droit à son auteur. */
import {
  estSuiteCitee,
  type LectureRecommandation,
  lireRecommandation,
  sansMiseEnForme
} from './recommandation'

export { retirerLignePromptSuivant, signalFinExplicite } from './recommandation'

export interface PropositionSuite {
  texte: string
  /** Les anciens fils ne portaient aucune note. */
  score: number | null
  /** Seules les tâches marquées ensemble forment un groupe, même si leurs notes sont identiques. */
  cumulable?: true
}

export const MAX_PROPOSITIONS = 3
export const NOTE_MIN_ALTERNATIVE = 60
export const INDICATEUR_CUMUL = '[cumulable]'
// Une ligne trop longue est écartée, jamais tronquée en plein ordre.
const LONGUEUR_MAX = 2_000

/**
 * La note se pose en TÊTE du message, entre crochets (`[85]`, `[85/100]`) ou en `85/100`. Pas de
 * forme nue « 85 » ni « 85 % » : un prompt qui commence par un nombre (« 3 fichiers à relire »,
 * « 100 % des tests… ») perdrait son début et gagnerait une note qu'il n'a jamais eue.
 */
const NOTE_EN_TETE =
  /^(?:\[\s*(\d{1,3})\s*(?:\/\s*100\s*)?\]|(\d{1,3})\s*\/\s*100(?=$|\s|[|:·—–-]))\s*(?:[|:·—–-]\s*)?/u

function proposition(brut: string): PropositionSuite | null {
  const ligne = brut.replace(/\*\*/gu, '').trim()
  const note = NOTE_EN_TETE.exec(ligne)
  const score = note ? Number(note[1] ?? note[2]) : null
  if (score !== null && (score < NOTE_MIN_ALTERNATIVE || score > 100)) return null
  const message = ligne.slice(note?.[0].length ?? 0)
  const cumulable = note && message.startsWith(INDICATEUR_CUMUL + ' ')
  const ordre = cumulable ? message.slice(INDICATEUR_CUMUL.length).trim() : message
  if (estSuiteCitee(ordre)) return null
  const texte = sansMiseEnForme(ordre)
  // Une note mal fermée, un mauvais dénominateur ou un champ inconnu ne sont pas l'ancien format.
  if (/^(?:\[|[+-]?\d+(?:[.,]\d+)?\s*\/)/u.test(texte)) return null
  if (!/[\p{L}\p{N}]/u.test(texte) || texte.length > LONGUEUR_MAX) return null
  return { texte, score, ...(cumulable && { cumulable: true }) }
}

function ordre(a: PropositionSuite, b: PropositionSuite): number {
  return (b.score ?? -1) - (a.score ?? -1)
}

function propositionsAdmissibles(
  lignes: readonly string[],
  proteger: (texte: string) => string | null
): PropositionSuite[] {
  const notees: PropositionSuite[] = []
  const anciennes: PropositionSuite[] = []
  for (const ligne of lignes) {
    const lue = proposition(ligne)
    if (!lue) continue
    const texte = proteger(lue.texte)
    if (!texte) continue
    const liste = lue.score === null ? anciennes : notees
    liste.push({ ...lue, texte })
  }
  // Tri stable à note égale. Dans les anciens fils, la dernière formulation faisait foi.
  const uniques = new Map<string, PropositionSuite>()
  for (const p of [...notees.sort(ordre), ...anciennes.reverse()]) {
    if (!uniques.has(p.texte)) uniques.set(p.texte, p)
    if (uniques.size === MAX_PROPOSITIONS) break
  }
  return [...uniques.values()]
}

/** Ce que l'ENVOI AUTOMATIQUE peut réunir : un seul choix par défaut, et le groupe de la première ne
 * s'étend jamais aux alternatives. Les cases cochées à la main n'y passent pas. */
export function choixCompatibles(propositions: readonly PropositionSuite[]): PropositionSuite[] {
  return propositions[0]?.cumulable
    ? propositions.filter((p) => p.cumulable)
    : propositions.slice(0, 1)
}

export interface LectureSuites extends LectureRecommandation {
  propositions: PropositionSuite[]
  principale: string | null
  publicationRefusee: boolean
}

export function lireSuites(
  texte: string | undefined | null,
  demandeDuTour?: string,
  depotPresent = true
): LectureSuites {
  const lecture = lireRecommandation(texte ?? '')
  const { recommandation, lignesPrompt, finExplicite } = lecture
  const fin = finExplicite || lecture.finRecommandee || lecture.finDeChaine
  let publicationRefusee = false
  const proteger = (suite: string): string | null => {
    if (publicationJamaisDemandee(suite, demandeDuTour, depotPresent)) {
      publicationRefusee = true
      return null
    }
    return estPromptDePublication(suite, demandeDuTour, depotPresent) ? PROMPT_SALVAGE : suite
  }
  const propositions = fin ? [] : propositionsAdmissibles(lignesPrompt, proteger)
  // L'absence de ligne autorise le format historique. Une ligne refusée interdit le repli.
  const repli =
    !fin && lecture.formatHistorique && recommandation && recommandation.length <= LONGUEUR_MAX
      ? proteger(recommandation)
      : null
  const principale = propositions[0]?.texte ?? repli
  return { ...lecture, propositions, principale, publicationRefusee }
}

export function extrairePropositionsSuite(
  texte: string | undefined | null,
  demandeDuTour?: string,
  depotPresent = true
): PropositionSuite[] {
  return lireSuites(texte, demandeDuTour, depotPresent).propositions
}

export function extrairePromptSuivant(
  texte: string | undefined | null,
  demandeDuTour?: string,
  depotPresent = true
): string | null {
  return extrairePropositionsSuite(texte, demandeDuTour, depotPresent)[0]?.texte ?? null
}

/**
 * PUBLICATION → /salvage. Un tour qui se termine par « commit, push, ouvre une PR » propose à
 * l'utilisateur de publier un travail dont personne n'a vérifié qu'il n'existait pas déjà ailleurs
 * (copies de travail isolées, remises de côté, branches jamais fusionnées). Demande utilisateur du
 * 2026-09-02 : dans ce cas, le champ de saisie doit proposer `/salvage`, qui trie ces travaux par
 * leur CONTENU avant toute publication. C'est un garde-fou déterministe, pas une consigne de prose :
 * la règle ne dépend pas de ce que le modèle a pensé à écrire.
 */
/*
 * FRONTIERES UNICODE, PAS `\b`.
 *
 * VECU LE 2026-09-11 : un prompt terminant par « les lignes deja PRESENTES » a ete
 * classe « pull request », donc SUPPRIME — l'utilisateur n'a eu aucun prompt dans son champ.
 * Cause : en JavaScript `\b` est une frontiere ASCII, et une lettre accentuee n'est PAS un
 * caractere de mot. Le « pr » de « présentes » se retrouvait encadre de deux frontieres et
 * satisfaisait `\bPR\b`. Le francais est plein de ce piege : présentes, prépare, prévois.
 *
 * Les bords sont donc poses sur les LETTRES au sens Unicode. Et le sigle « PR » sort de
 * l'alternative insensible a la casse : deux lettres aussi courtes ne se reconnaissent qu'en
 * MAJUSCULES, sinon n'importe quel « pr » isole redeviendrait une pull request.
 */
/*
 * UNE ADRESSE N'EST PAS UN ACTE (2026-10-22). Un mot de publication collé à un nom de
 * fichier, de branche ou de hook — `chat-turn-publication.ts`, `public/version-github`, `pre-push`,
 * `non-merged` — DÉSIGNE une chose, il ne demande pas de publier. Le bord gauche refuse donc aussi
 * `- . / \` juste avant le mot ; le bord droit refuse `/ \` et une extension (`.ts`). Il laisse
 * passer `-` : « publie-le », « pousse-les » sont de vrais impératifs.
 */
const BORD_GAUCHE = '(?<![\\p{L}\\p{N}_./\\\\-])'
const BORD_DROIT = '(?![\\p{L}\\p{N}_/\\\\])(?!\\.\\p{L})'

const ACTES_DE_PUBLICATION = new RegExp(
  `${BORD_GAUCHE}(?:commit\\p{L}*|push\\p{L}*|pousse[rz]?|pull request|merge\\p{L}*|fusionn\\p{L}*|publi\\p{L}*|livre[rz]?|livraison|d[ée]ploi\\p{L}*|d[ée]ploy\\p{L}*|release|mets? en ligne|mise en ligne)${BORD_DROIT}`,
  'iu'
)

/** Le sigle seul, en MAJUSCULES uniquement : « pr » minuscule est trop court pour etre sur. */
const SIGLE_PULL_REQUEST = new RegExp(`${BORD_GAUCHE}PR${BORD_DROIT}`, 'u')

/*
 * ENVOYER VERS LA BRANCHE PRINCIPALE, SANS LE MOT (2026-10-22). Trois suites réelles
 * des fils publiaient sans aucun mot de la liste : « intègre-la dans main », « envoie-la sur
 * Azure », « Fais rejoindre au dépôt principal la copie… ». Elles passaient sans proposer de tri.
 *
 * Le verbe ne compte qu'à l'IMPÉRATIF et en TÊTE de proposition (début, ponctuation, « et »,
 * « puis »…) : « la branche s'intègre dans main », « le script qui envoie sur GitHub », « Ne
 * l'intègre pas » décrivent ou refusent, ils ne demandent rien. Et seulement devant une cible qui
 * EST la branche principale ou un dépôt distant : « à la main », `src/main`, `main.tsx`, « doit
 * rejoindre la liste », « Supprime sur Azure » restent hors du garde-fou.
 *
 * Même famille au tour suivant : « Reporte dans le dépôt principal le travail de run-X ». Mais
 * « reporter » veut aussi dire remettre à plus tard ou signaler un bug (« Reporte le bug sur
 * GitHub ») : il ne compte que devant la cible LOCALE — branche ou dépôt principal —, jamais devant
 * un dépôt distant.
 */
const CIBLE_LOCALE = String.raw`(?:(?:la\s+branche\s+)?(?:origin\/)?(?:main|master)|(?:la\s+)?branche\s+principale|(?:le\s+)?d[ée]p[ôo]t\s+principal)`
const CIBLE_DISTANTE = String.raw`(?:(?:le\s+)?d[ée]p[ôo]t\s+distant|azure(?:\s+devops)?|github|origin)`
const FIN_DE_CIBLE = String.raw`(?![\p{L}\p{N}_\/\\-])(?!\.\p{L})`
const TETE_DE_PROPOSITION = String.raw`(?<=(?:^|[,;:.!?—–]|(?<![\p{L}])(?:et|puis|ensuite|alors|enfin|sinon|aussi|donc))\s*)`
/** Jusqu'à huit mots entre le verbe et sa cible, sans franchir une ponctuation ni une conjonction. */
const ENTRE_VERBE_ET_CIBLE = String.raw`(?:\s+(?!(?:et|puis|ou|si|quand|mais)\s)[^\s,;:!?]*[^\s.,;:!?]){0,8}?`
const PREPOSITION_DE_CIBLE = String.raw`(?:dans|sur|vers|à|au)\s+`
const ENVOI_VERS_LA_BRANCHE_PRINCIPALE = new RegExp(
  `${TETE_DE_PROPOSITION}(?:` +
    // « intègre-la dans main », « envoie-la sur Azure », « Intégrez-les dans origin/main »
    String.raw`(?:int[èée]gr(?:e|ez)|envo(?:ie|yez))(?:-(?:la|le|les|y|lui|leur))?(?![\p{L}])${ENTRE_VERBE_ET_CIBLE}\s+${PREPOSITION_DE_CIBLE}` +
    String.raw`(?:${CIBLE_LOCALE}|${CIBLE_DISTANTE})` +
    // « Fais rejoindre au dépôt principal la copie… », « Fais-la rejoindre main »
    String.raw`|fai(?:s|tes)(?:-(?:la|le|les))?\s+rejoindre${ENTRE_VERBE_ET_CIBLE}\s+(?:${PREPOSITION_DE_CIBLE})?` +
    String.raw`(?:${CIBLE_LOCALE}|${CIBLE_DISTANTE})` +
    // « Reporte dans le dépôt principal le travail de run-X », « reporte-le sur main »
    String.raw`|report(?:e|ez)(?:-(?:la|le|les|y|lui|leur))?(?![\p{L}])${ENTRE_VERBE_ET_CIBLE}\s+${PREPOSITION_DE_CIBLE}${CIBLE_LOCALE}` +
    `)${FIN_DE_CIBLE}`,
  'iu'
)

/** Un texte parle-t-il de PUBLIER ? Point d'entree unique : les trois motifs se lisent ensemble. */
function mentionneUnActeDePublication(texte: string): boolean {
  return (
    ACTES_DE_PUBLICATION.test(texte) ||
    SIGLE_PULL_REQUEST.test(texte) ||
    ENVOI_VERS_LA_BRANCHE_PRINCIPALE.test(texte)
  )
}

/*
 * `/git` EN TÊTE (2026-10-29). L'utilisateur relançait ce prompt en retapant la cible :
 * « /salvage push main origin », « /salvage all origin main ». `/git` trie comme salvage PUIS
 * publie selon les habitudes du dépôt et range ce qui traîne. En tête, parce que seule la forme
 * `/nom` en début de message charge la skill (`skill-nommee.ts`).
 */
export const PROMPT_SALVAGE =
  '/git : trie par leur contenu tous les travaux non publiés (copies de travail isolées, remises de côté, branches jamais fusionnées), publie-les selon les habitudes du dépôt et range ce qui traîne.'

/*
 * DEUX EXCEPTIONS, mesurees le 2026-09-03.
 *
 * Le garde-fou ci-dessus est volontairement aveugle : il ne lit pas ce que le tour a fait. Deux cas
 * ou cette cecite retourne l'outil contre son but :
 *
 * 1. Le prompt EST deja l'ordre de tri (`/salvage`). Le reecrire en `/salvage` n'ajoute rien mais
 *    ecrase la cible precise que le tour venait de nommer.
 * 2. La publication n'est que la SUITE d'un autre acte (« restaure X, PUIS publie »). L'acte
 *    principal est le premier ; le remplacer par un tri fait perdre la seule chose que le tour
 *    avait identifiee. Vecu : « Restaure skills/arena/SKILL.md, puis publie » est devenu un
 *    `/salvage` alors que le tri venait d'etre termine dans ce meme tour.
 *
 * Le garde-fou garde tout son mordant sur le cas qu'il vise : un prompt dont l'acte PRINCIPAL est
 * de publier.
 */
/*
 * `/git` est l'ordre de tri au même titre que `/salvage`. Les bords excluent un chemin :
 * `src/main/git/git-read-main.ts` ou `scripts/salvage-resurrection.mjs` nomment un fichier, ils
 * n'ordonnent aucun tri.
 */
const ORDRE_DE_TRI = /(?<![\w./\\-])\/(?:salvage|git)(?![\w./\\-])/i
const CHARNIERE_DE_SUITE = /\b(puis|ensuite|apr[eè]s (?:quoi|avoir)|et enfin)\b/i

/*
 * TROISIEME EXCEPTION : LE TRI VIENT D'AVOIR LIEU.
 *
 * VECU LE 2026-09-04, trois tours d'affilee. L'utilisateur envoie `/salvage`, le tri est
 * fait de bout en bout — toutes les cachettes sondees, chaque travail juge par son contenu, les
 * verdicts enregistres —, et la seule suite qui reste est de publier. Ce prompt de publication est
 * alors reecrit en `/salvage`. L'utilisateur renvoie ce que le champ lui propose, le tri est refait,
 * ne trouve rien, et propose de publier. La boucle est PARFAITE et ne se termine jamais.
 *
 * Le garde-fou etait aveugle a ce que le tour venait de faire : il relisait le prompt sortant sans
 * jamais regarder la demande ENTRANTE. Or quand cette demande EST l'ordre de tri, le tri a eu lieu
 * dans ce tour meme — exiger qu'il soit refait avant de publier, c'est exiger l'impossible.
 *
 * C'est la cause finale du « je passe ma vie a /salvage » : l'application ne se contentait pas de le
 * rappeler, elle REECRIVAIT la suite proposee en un ordre deja execute.
 */
export function ordreDeTriDejaJoue(demandeDuTour: string | undefined): boolean {
  return demandeDuTour !== undefined && ORDRE_DE_TRI.test(demandeDuTour)
}

/*
 * QUATRIEME EXCEPTION, LA PLUS LARGE : LA PUBLICATION N'A JAMAIS ETE DEMANDEE.
 *
 * VECU LE 2026-09-10. L'utilisateur demande « enleve le bouton historique vged » sur un
 * projet tiers. Le tour ne touche qu'un fichier, rien ne parle de publier — mais la cloture doit
 * proposer une suite, l'agent invente « committer », et l'application reecrit cette invention en
 * `/salvage`. Reponse de l'utilisateur : « j'ai pas de git arrete de me casser les couilles pour
 * publier ». Il n'a jamais demande a publier ; on lui repond quand meme par un ordre de tri.
 *
 * La decision du 2026-09-02 disait : « ne publie pas sans trier d'abord ». Elle NE disait pas :
 * « propose de trier quand personne ne veut publier ». Quand la demande ENTRANTE ne parle ni de
 * publier ni de trier, la bonne suite n'est ni la publication ni le tri : c'est AUCUNE suite. Rien
 * n'est publie a l'aveugle — l'esprit du garde-fou est intact — et le tri cesse d'etre propose a un
 * utilisateur qui ne demandait rien de tel.
 *
 * Le garde-fou garde tout son mordant sur le cas qu'il vise vraiment : l'utilisateur veut publier,
 * on trie d'abord.
 */
export function publicationJamaisDemandee(
  prompt: string,
  demandeDuTour?: string,
  depotPresent = true
): boolean {
  // Sans demande connue, on ne sait RIEN : on garde l'ancien garde-fou plutot que de supprimer une
  // suite peut-etre legitime. La suppression n'a lieu que sur une demande LUE qui ne publie pas.
  if (!demandeDuTour?.trim()) return false
  // Sans depot, `estPromptDePublication` rend deja `false` : aucune suite n'est supprimee, elle
  // passe intacte. Le drapeau est passe explicitement pour que la regle vive a UN seul endroit.
  if (!estPromptDePublication(prompt, demandeDuTour, depotPresent)) return false
  return !mentionneUnActeDePublication(sansInterdictions(demandeDuTour))
}

/*
 * UNE INTERDICTION N'EST PAS UNE DEMANDE. Vécu le 2026-10-01, deux fois : la consigne du
 * tour disait « Ne publie rien : aucun commit, aucun push », et ces mots comptaient comme une demande
 * de publication — la suite proposée était réécrite en `/salvage` et envoyée par le mode auto.
 * Avant de lire la demande, on écarte chaque MEMBRE de phrase (coupé sur . ; ! ? , saut de ligne et
 * « mais ») qui porte une négation : « ne / n' … rien | pas | jamais | plus », ou « aucun(e) ».
 * « n'oublie pas » est une consigne positive : elle ne compte pas comme négation.
 */
const NEGATION =
  /(?:\bne\s+|\bn['’])[^.;!?,\n]*?\b(?:rien|pas|jamais|plus)\b|\baucun(?:e|s|es)?\b/iu

function sansInterdictions(texte: string): string {
  return texte
    .split(/[.;!?,\n]|\bmais\b/iu)
    .filter((membre) => !NEGATION.test(membre.replace(/\bn['’]oubliez?\s+pas\b/giu, '')))
    .join(' . ')
}

/**
 * LE DOSSIER SANS DEPOT GIT NE PEUT RIEN AVOIR A TRIER.
 *
 * Mesure des saisies des 09 et 10/09/2026 sur `D:\ContosoV3Desktop` : « comment ca commiter? ya pas de
 * repo », puis « j1i jamais fait de repo tas mis ca sur quel git? », puis « j'ai pas de git arrete
 * de me casser les couilles pour publier ». Trois fois la meme reponse, parce que cette fonction ne
 * connaissait que le TEXTE du prompt : ses trois exceptions (ordre de tri deja joue, charniere de
 * suite, publication jamais demandee) ne regardent jamais l'etat REEL du dossier de travail.
 *
 * Or `/salvage` trie des branches, des remises de cote et des copies de travail non fusionnees.
 * Sans `.git`, aucun de ces objets n'existe : la reecriture propose un tri VIDE, et elle le
 * repropose a chaque tour. `depotPresent === false` la desactive donc entierement.
 *
 * Par DEFAUT le drapeau vaut `true` : un appelant qui ne sait pas garde l'ancien comportement,
 * jamais un relachement silencieux du garde-fou.
 */
export function estPromptDePublication(
  prompt: string,
  demandeDuTour?: string,
  depotPresent = true
): boolean {
  if (!depotPresent) return false
  if (ordreDeTriDejaJoue(demandeDuTour)) return false
  if (ORDRE_DE_TRI.test(prompt)) return false
  const acte = sansApartes(prompt)
  const charniere = acte.search(CHARNIERE_DE_SUITE)
  if (charniere > 0 && !demandeUnActeDePublication(acte.slice(0, charniere))) return false
  return demandeUnActeDePublication(acte)
}

/*
 * NOMMER N'EST PAS DEMANDER (2026-10-22). La suite [62] d'un tour a disparu parce
 * qu'elle finissait par « aucune vraie publication ne doit être perdue » : une INTERDICTION, lue
 * comme une demande de publier, puis supprimée. Même famille sur les 3 671 suites réelles des fils :
 * « le commit bf2aa822 », « les modifications non commitées », « sans commit », « déjà publié »
 * NOMMENT une chose ou l'excluent — 86 suites classées publication à tort, une seule vraie
 * publication perdue (« Fais rejoindre au dépôt principal… », attrapée jusque-là par le seul hasard
 * de « non commitées » plus loin).
 *
 * Ne s'applique qu'à la SUITE proposée, jamais à la demande de l'utilisateur : chez lui, ne plus
 * voir un mot ne pourrait que faire supprimer davantage de suites.
 *
 * Un mot de publication cesse de compter :
 * - derrière une négation ou un état acquis (« sans », « non », « déjà », « jamais », « aucune »,
 *   « refuse de », « empêche »…) ;
 * - quand il est un nom DÉSIGNÉ : article défini, démonstratif ou contracté (« du commit »), placé
 *   derrière une préposition, une subordonnée ou un verbe de lecture et de correction.
 * Derrière un verbe inconnu, il RESTE un acte : « Repousse ce commit », « Complète la PR 916 ».
 * Prudence voulue — le garde-fou empêche de publier sans tri ; un nom mal lu en sa faveur coûte
 * moins qu'une publication qui passe sans lui.
 */
const DETERMINANT = String.raw`(?:le|la|les|l['’]|un|une|des|du|de|d['’]|au|aux|ce|cet|cette|ces|son|sa|ses|leurs?|mon|ma|mes|ton|ta|tes|notre|nos|votre|vos)`
/** Un mot libre entre le déterminant et le nom : « les 43 commits », « aucune vraie publication ». */
const MOT_LIBRE = String.raw`(?:[\p{L}\p{N}]+\s+)?`
const NIE_OU_ACQUIS = new RegExp(
  String.raw`(?<![\p{L}])(?:sans|non|d[ée]j[àa]|jamais|pas encore|aucun(?:e|s|es)?|ne|n['’]|refuse[rz]?|emp[eê]che[rz]?|interdi[rst]e?|[ée]vite[rz]?)\s*(?:${DETERMINANT}\s*)?${MOT_LIBRE}$`,
  'iu'
)
const NOM_DETERMINE = new RegExp(
  String.raw`(?:^|([\p{L}]+)\s+)(${DETERMINANT})\s*${MOT_LIBRE}$`,
  'iu'
)
const DETERMINANT_INDEFINI = /^(?:un|une)$/u
const DETERMINANT_CONTRACTE = /^(?:du|des|au|aux)$/u
const DETERMINANT_POSSESSIF = /^(?:son|sa|ses|leurs?|mon|ma|mes|ton|ta|tes|notre|nos|votre|vos)$/u
/** Le mot qui précède le déterminant et fait du nom une chose DÉSIGNÉE, pas un acte demandé. */
const CONTEXTE_QUI_DESIGNE =
  /^(?:corrige[rz]?|montre[rz]?|reli[st]|relire|li[st]|lire|regarde[rz]?|examine[rz]?|v[ée]rifie[rz]?|analyse[rz]?|compare[rz]?|annule[rz]?|retire[rz]?|r[ée]sume[rz]?|explique[rz]?|di[st]|dire|trouve[rz]?|rejoue[rz]?|teste[rz]?|juge[rz]?|audite[rz]?|mesure[rz]?|inspecte[rz]?|fait|font|contient|contiennent|que|qu|qui|quand|si|o[ùu]|dont|par|sur|dans|depuis|avant|apr[èe]s|entre|pour|vers|contre|avec|selon|pendant|comme)$/iu
/** « Procède au commit », « passe au merge » : le contracté redevient un acte derrière eux. */
const VERBE_PORTEUR = /^(?:fai(?:s|tes)|proc[èe]de[rz]?|passe[rz]?)$/iu

function demandeUnActeDePublication(texte: string): boolean {
  // Déjà borné à l'impératif en tête de proposition : il n'a pas besoin de la lecture du nom.
  if (ENVOI_VERS_LA_BRANCHE_PRINCIPALE.test(texte)) return true
  for (const motif of [ACTES_DE_PUBLICATION, SIGLE_PULL_REQUEST]) {
    for (const trouve of texte.matchAll(new RegExp(motif.source, `${motif.flags}g`))) {
      if (estUnActe(texte.slice(0, trouve.index ?? 0))) return true
    }
  }
  return false
}

/** `avant` = le texte qui précède le mot de publication trouvé. */
function estUnActe(avant: string): boolean {
  if (NIE_OU_ACQUIS.test(avant)) return false
  const nom = NOM_DETERMINE.exec(avant)
  if (!nom) return true
  const mot = nom[1] ?? ''
  const determinant = nom[2].toLowerCase()
  if (DETERMINANT_INDEFINI.test(determinant)) return true
  if (DETERMINANT_CONTRACTE.test(determinant)) return VERBE_PORTEUR.test(mot)
  // « dans son propre commit » demande un commit ; « dans le commit 424dd2b5 » en désigne un.
  if (DETERMINANT_POSSESSIF.test(determinant) && /^dans$/iu.test(mot)) return true
  return !CONTEXTE_QUI_DESIGNE.test(mot)
}

/*
 * UN APARTÉ N'EST PAS L'ACTE (2026-10-22). Une parenthèse précise ou rappelle — « le cas
 * 973b70e2 (test de style publié sans son CSS) », « (commit 6a690851) » — elle ne porte jamais ce
 * que la suite demande de faire. Elle sort donc de la lecture du PROMPT, pas de celle de la demande
 * de l'utilisateur : là, retirer un mot ne pourrait que faire supprimer davantage de suites.
 */
function sansApartes(texte: string): string {
  let avant: string
  let apres = texte
  do {
    avant = apres
    apres = avant.replace(/\([^()]*\)/gu, ' ')
  } while (apres !== avant)
  return apres
}
