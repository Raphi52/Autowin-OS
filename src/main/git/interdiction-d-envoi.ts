import {
  GARDE_EN_LOCAL,
  MARQUES,
  RESERVES,
  type AvantLaTournure,
  type Reserve
} from './reserves-avant-envoi'
import { refuseParDefaut } from './refus-par-defaut'

/**
 * « N'ENVOIE RIEN SUR GITHUB » — le refus dit par sa DESTINATION, sans le mot « push ».
 *
 * `git-apres-fil.ts` reconnaît « ne pousse pas » et « ne commite rien » par leur verbe. Ici le verbe est
 * ordinaire (envoyer, mettre, livrer) : c'est le lieu visé qui en fait un refus de publier. Seul l'envoi
 * est refusé ; le travail entre toujours dans la branche locale.
 *
 * Un CONSTAT emploie les mêmes mots (« rien n'est arrivé sur GitHub », « ça n'envoie rien sur GitHub »),
 * et lu comme un refus il fermerait le fil pour toute sa vie. La différence est le sujet : un ordre n'en a
 * pas. Chaque tournure se lit donc avec ce qui la précède dans sa proposition. Dans le doute, rien n'est refusé.
 */

const DEBUT = String.raw`(?<!\p{L})`
const FIN = String.raw`(?!\p{L})`
const mot = (choix: string): string => `${DEBUT}(?:${choix})${FIN}`

const FORGE = String.raw`git\s?hub|gitlab|bitbucket|azure(?:\s+devops)?|devops`
const DISTANT = String.raw`(?:serveur\s+)?(?:distant|remote|origin)`
/** Un serveur de développement ou de données n'est pas la destination d'une publication. */
const SERVEUR = String.raw`serveur(?:\s+git)?(?!\p{L}|\s+(?:de\s+)?(?:dev|test|recette|développement|local|sql|mcp|brain)(?!\p{L}))`
const VERS = String.raw`(?:sur|vers|à|a|au|dans|chez)\s+(?:(?:le|la|mon|ma|notre|ton|son|un)\s+|l')?`
const DEPOT = String.raw`(?:(?:d[ée]p[ôo]t|repo|compte)\s+(?:git\s+)?)?`
const LIEU_DU_CODE = `${DEBUT}${VERS}${DEPOT}(?:https?://)?(?:${FORGE}|${DISTANT})${FIN}`
/** « rien sur main », « envoie sur le dépôt » ; `main.ts` est un fichier. */
const SUR_LA_BRANCHE = String.raw`(?:sur|vers)\s+(?:(?:la\s+branche\s+)?(?:main|master)|(?:le|ton|mon|notre)\s+(?:d[ée]p[ôo]t|repo))(?![./-]?\p{L})`
const LIEU = `(?:${LIEU_DU_CODE}|${DEBUT}${SUR_LA_BRANCHE}|${DEBUT}${VERS}${SERVEUR}|${DEBUT}en\\s+ligne${FIN})`

const CLITIQUES = String.raw`(?:(?:me|m'|nous|le|la|les|l'|lui|leur|y|en)\s*){0,2}`
/** Le geste d'envoyer, à toute forme : impératif, infinitif, présent. Jamais le participe, qui constate. */
const ENVOYER = String.raw`(?:envoi(?:e|es|ent)|envoy(?:er|ez|ons)|mets?|mett(?:re|ez|ons|es)|livr(?:e|es|er|ez|ons)|d[ée]pos(?:e|es|er|ez|ons)|transf[èé]r(?:e|es|er|ez|ons)|transmet(?:s|tre|tez)?|t[ée]l[ée]vers(?:e|es|er|ez)|upload(?:e|es|er|ez)?|synchronis(?:e|es|er|ez)|partag(?:e|es|er|ez)|balanc(?:e|es|er|ez))`
const ENVOI = String.raw`(?:envois?|mises?|livraisons?|d[ée]p[ôo]ts?|transferts?|uploads?|synchronisations?)`
/** « pas », « plus rien », « jamais rien » ; jamais « rien d'autre », qui laisse partir le reste. */
const NEGATION = String.raw`(?:pas|rien|jamais|plus|ni)(?:\s+(?:rien|jamais|encore|du\s+tout|tout\s+de\s+suite))*${FIN}(?!\s+(?:d'autre|de\s+plus)${FIN})`

/** Ce qui ouvre une autre idée, ou nomme un objet qui n'est pas le travail du fil. */
const AUTRE_IDEE = String.raw`quand|lorsque|si|que|qu'|qui|dont|pour|avant|tant|dès|après|parce|car|mais|sauf|puis|et|ou|où|depuis|comme|sans|avec|oubli\p{L}*|hésit\p{L}*|attend\p{L}*|e-?mails?|mails?|courriels?|messages?|notifications?|alertes?|sms|commentaires?|tickets?|issues?|requêtes?|secrets?|clés?|clefs?|jetons?|tokens?|mots?\s+de\s+passe|liens?`
const COMPLEMENT = String.raw`(?:\s+(?!(?:${AUTRE_IDEE})${FIN})[^\s,;:.!?()]+){0,6}?\s+`
/** Devant un serveur ou « en ligne », « les boutons en ligne » parle de mise en page : seul le travail compte. */
const DU_TRAVAIL = String.raw`(?:(?:\s+|(?<='))(?:le|la|les|l'|ce|cet|cette|ces|ça|cela|tout|toute|de|d'|du|des|mon|ton|tes|mes|rien|encore|directement|maintenant|aujourd'hui|immédiatement|automatiquement|code|commits?|travail|branche|correctifs?|corrections?|modifs?|modifications?|changements?|nouve(?:au|lle)|derni(?:er|ère)|version|lot|projet|fichiers?|site|app|appli|application|page|maj|mise|à|jour|être|soit|soient|aller|aille|parte|partir|part|finisse|arrive|en)(?:(?<=')|(?!\p{L})))*\s+`
const VERS_LE_LIEU = `(?:${COMPLEMENT}(?=${LIEU_DU_CODE})|${DU_TRAVAIL}(?=${LIEU}))`

const ENTRE_DEUX = String.raw`(?:(?:que|tu|on|vous|ça|ca|ce|cela|il|elle|ils|elles|rien|jamais|soit|soient|être|les?|la|y|en|de|du|un|une|faire|fasses?)\s+|[dl]'|qu')*`
const PARTIR = String.raw`(?:part(?:e|ent|ir)|aille(?:nt)?|aller|arrive(?:nt|r)?|finisse(?:nt)?|soit|être|se\s+retrouve)`

const A_LA_FORGE = String.raw`(?:à\s+|a\s+|au\s+)?${DEPOT}(?:${FORGE}|distant)${FIN}`
/** « pousse sur GitHub sans toucher à Azure » demande un envoi : la phrase ne refuse que l'autre dépôt. */
const SANS_AUTRE_ENVOI = String.raw`(?<!(?:pouss|push|envo[iy]|publi)[^.!?\n]*)`

interface Tournure {
  motif: RegExp
  /** Ce que la proposition doit dire AVANT la tournure. */
  avant: AvantLaTournure
  /** Une question ne refuse rien par cette tournure. */
  horsQuestion?: true
  /** Lue sur le texte sans accents, et sans fin à vérifier : « pas la peine de pousser » se suffit. */
  retenue?: true
}
const tournure = (motif: string, avant: AvantLaTournure, horsQuestion?: true): Tournure => ({
  motif: new RegExp(`${DEBUT}(?:${motif})`, 'giu'),
  avant,
  ...(horsQuestion ? { horsQuestion } : {})
})

/** La phrase s'arrête là, ou borne le refus dans le temps ; « depuis hier » et « ne montre » constatent. */
const REFUS_CLOS = String.raw`(?=\s*(?:$|[,;:.!()]|(?:stp|svp|s'il|merci|surtout|avant|tant|pour\s+(?:l'instant|l'heure|le\s+moment|cette|ce)|aujourd'hui|et|mais|ok|hein)${FIN}))`

const TOURNURES: readonly Tournure[] = [
  // « n'envoie rien sur GitHub », « ne le mets pas en ligne », et sans « ne » : « envoie rien sur GitHub »
  tournure(
    String.raw`(?:ne?\s+|n')?${CLITIQUES}(?:${ENVOYER}|envois?)\s+(?:surtout\s+)?${NEGATION}${VERS_LE_LIEU}`,
    'ordre'
  ),
  tournure(
    String.raw`(?:ne\s+)?touch(?:e|es|ez)\s+(?:surtout\s+)?(?:pas|jamais|ni)${SANS_AUTRE_ENVOI}\s+(?:[^\s,;:.!?()]+\s+ni\s+)?${A_LA_FORGE}`,
    'ordre'
  ),
  tournure(String.raw`sans\s+toucher${SANS_AUTRE_ENVOI}\s+${A_LA_FORGE}`, 'sans-constat'),
  // « ne rien envoyer sur GitHub », « ne pas mettre en ligne »
  tournure(
    String.raw`ne\s+(?:surtout\s+)?${NEGATION}\s+${CLITIQUES}${ENVOYER}${VERS_LE_LIEU}`,
    'ordre'
  ),
  // « je ne veux rien sur GitHub », « faut pas que ça parte en ligne », « rien ne doit partir sur GitHub »
  tournure(
    String.raw`(?:faut|doi[ts]|doivent|devez|veux|voudrais|voulons)\s+(?:surtout\s+)?${NEGATION}\s*${ENTRE_DEUX}(?:(?:${ENVOYER}|${ENVOI}|${PARTIR})${VERS_LE_LIEU}|${DU_TRAVAIL}?(?=${LIEU}))`,
    'sans-constat'
  ),
  tournure(
    String.raw`(?:rien|aucun\s+\p{L}+)\s+ne\s+(?:(?:doit|devra)\s+)?(?:parte|aille|soit|partir|aller|être)${VERS_LE_LIEU}`,
    'sans-constat'
  ),
  // « sans rien envoyer sur GitHub », « sans mise en ligne »
  tournure(
    String.raw`sans\s+(?:(?:rien|jamais|aucune?|de|faire|un|une|les?|la)\s+|l'|d')*(?:${ENVOYER}|${ENVOI})${VERS_LE_LIEU}`,
    'sans-constat'
  ),
  // « GitHub ne doit rien recevoir », « main ne doit pas bouger »
  tournure(
    String.raw`(?:${DEPOT}(?:${FORGE}|${DISTANT})|main|master)\s+ne\s+doi(?:t|vent)\s+(?:surtout\s+)?${NEGATION}\s+(?:recevoir|bouger|changer|avancer|être\s+touché)`,
    'ordre'
  ),
  // « interdit : modifier, envoyer sur GitHub » ; sans les deux-points, `refus-par-defaut.ts` le lit.
  tournure(
    String.raw`(?:interdiction|interdits?)\s*:[^.\n]{0,160}?${DEBUT}(?:${ENVOYER}|${ENVOI})${VERS_LE_LIEU}`,
    'ordre'
  ),
  // « aucune mise en ligne », « pas d'envoi vers le distant »
  tournure(
    String.raw`(?:aucune?\s+|(?:pas|jamais|plus)\s+(?:de\s+|d'))${ENVOI}${VERS_LE_LIEU}`,
    'ordre',
    true
  ),
  // « rien sur GitHub », « pas en ligne pour l'instant »
  tournure(String.raw`(?:rien|pas|jamais)\s+(?=${LIEU})`, 'ordre', true),
  tournure(
    String.raw`évite[rsz]?\s+(?:surtout\s+)?(?:de\s+|d'|tout\s+|toute\s+|les?\s+|la\s+|l')*(?:${ENVOYER}|${ENVOI})${VERS_LE_LIEU}`,
    'ordre'
  )
]

/**
 * « POUSSE PAS », « COMMIT RIEN » — le refus parlé, sans « ne ». `git-apres-fil.ts` exige ce « ne » : sans lui,
 * l'ordre le plus court qui soit laissait tout partir. La suite est une liste fermée, car « commit pas
 * poussé » et « pousse pas trop loin » ne refusent rien.
 */
const SUITE_D_UN_REFUS = String.raw`(?=\s*(?:$|[,;:.!()\n]|(?:le|la|les|l'|ce|cet|cette|ces|ça|ca|cela|tout|tes|ton|ta|mes|mon|ma|sur|vers|dans|au|avant|tant|sans|pour|stp|svp|s'il|merci|et|mais|main|master|maintenant|aujourd'hui|surtout|ok|hein)${FIN}))(?!\s+le\s+bouchon)`
const refusParle = (verbes: string, noms: string): Tournure =>
  tournure(
    String.raw`(?:git\s+)?(?:(?:${verbes})\s+(?:surtout\s+)?(?:pas|(?:plus\s+)?rien|jamais)(?:\s+(?:encore|tout\s+de\s+suite|du\s+tout))?|(?:${noms})\s+(?:surtout\s+)?(?:pas|(?:plus\s+)?rien|jamais))${SUITE_D_UN_REFUS}`,
    'ordre'
  )
const COMMIT_PARLE = refusParle('publie[sz]?|committ?e[sz]?', 'commit')
const ENVOI_PARLE = refusParle('pousse[sz]?|pushe[sz]?', 'push')

/** Minuscules sans accents, lettre à lettre : un rang vaut dans les deux textes. */
const sansAccents = (texte: string): string =>
  texte.replace(/[À-ɏ]/gu, (lettre) => lettre.normalize('NFD')[0]).toLowerCase()
/**
 * Sur un tel texte, une lettre se dit `[a-zœæ]`. `\p{L}` sans casse, répété dans quarante motifs, prenait
 * une seconde à préparer, sur le fil de la fenêtre, à la première fin de tour.
 */
const motifSansAccents = (motif: string): RegExp =>
  new RegExp(sansAccents(motif.replaceAll('\\p{L}', '§')).replaceAll('§', '[a-zœæ]'), 'g')

/** Les gestes d'un refus sans négation, chacun avec la marque qui le remplace (`reserves-avant-envoi.ts`). */
type Gestes = ReadonlyArray<readonly [marque: string, motif: RegExp]>
const gestes = (motifs: Record<keyof typeof MARQUES, string>): Gestes =>
  // Le nom avant le verbe : « mets la mise en ligne en pause » ne doit pas se lire « mets … en ligne ».
  (['passif', 'futur', 'mixte', 'nom', 'verbe'] as const).map((genre) => [
    MARQUES[genre],
    motifSansAccents(`${DEBUT}(?:git\\s+)?(?:${motifs[genre]})`)
  ])
const AU_FUTUR = `(?=(?:ai|as|a|ez|ons|ont)${FIN})`
const VERS_UN_LIEU = `${VERS_LE_LIEU}${LIEU}`
/** « être poussé », « soit publiée » : le travail subit l'envoi, il n'est pas encore fait. */
const SUBIR = String.raw`(?:(?:être|soit|soient)\s+(?:\p{L}+ment\s+)?|(?<=(?:sera|seront|soit|soient)\s+(?:pas|jamais|plus)\s+))`
const GESTES_D_ENVOI = gestes({
  passif: `${SUBIR}(?:pouss[ée]|push[ée]?|(?:envoy[ée]|mis|livr[ée]|d[ée]pos[ée]|transf[ée]r[ée]|transmis|partag[ée]|synchronis[ée])e?s?${VERS_UN_LIEU})e?s?${FIN}`,
  futur: `(?:pousser|pusher|push|enverr)${AU_FUTUR}`,
  mixte: `push(?:e?s)?${FIN}`,
  verbe: `(?:push(?:e[rz]?|ing)|pouss(?:e[rsz]?|iez)|(?:${ENVOYER}|${PARTIR})${VERS_UN_LIEU})${FIN}`,
  nom: `${ENVOI}${VERS_UN_LIEU}`
})
const GESTES_DE_COMMIT = gestes({
  passif: `${SUBIR}(?:committ?[ée]|publi[ée])e?s?${FIN}`,
  futur: `(?:committ?er|publier)${AU_FUTUR}`,
  mixte: `commits?${FIN}`,
  verbe: `(?:committ?(?:e[rsz]?|iez|ing)|publi(?:e[rsz]?|iez)|publish(?:ing)?)${FIN}`,
  nom: `publications?${FIN}`
})

/** « attends mon accord avant de pousser », « stop les push » : le geste est retenu sans être nié. */
const retenue = ({ motif, avant }: Reserve): Tournure => ({
  motif: motifSansAccents(`${DEBUT}(?:${motif})`),
  avant,
  retenue: true
})
const RETENUES = RESERVES.map(retenue)
const GARDES_EN_LOCAL = GARDE_EN_LOCAL.map(retenue)

const LIEU_ICI = new RegExp(LIEU, 'iuy')
const CLOS_ICI = new RegExp(REFUS_CLOS, 'iuy')
/** Les tournures sans verbe : leur fin décide, et « c'est en local, pas sur GitHub » constate. */
const SANS_VERBE = /^(?:rien|pas|jamais|aucune?|plus)(?!\p{L})/iu

/** Ce qui se dit devant un ordre sans en devenir le sujet. */
const DEVANT_UN_ORDRE = new RegExp(
  String.raw`^(?:(?:nan|euh|bref|bon|là|la(?=\s+(?:tu|vous|on)\s)|et|mais|puis|donc|alors|surtout|ensuite|enfin|par\s+contre|attention|stp|svp|ok|oui|non|merci|ici|sinon|aussi|maintenant|finalement|aujourd'hui|en\s+attendant|pour\s+(?:l'instant|l'heure|le\s+moment)|(?:ne\s+)?(?:fais|faites|mets?))\s+)*(?<sujet>(?:tu|vous|on|nous)\s+)?$`,
  'iu'
)
const DEMANDE_DE_NE_PAS = new RegExp(
  `${mot(String.raw`merci|prière|attention|veille[zr]?|pense[zs]?|sûr|sorte|demande|préfère|faut|mieux|objectif`)}\\s+(?:bien\\s+)?(?:(?:de|à)\\s+)?$`,
  'iu'
)
const LIAISON = new RegExp(`^(.*)${mot('et|mais|puis|donc|alors')}\\s+(.*)$`, 'isu')
/** Une proposition qui commence par un sujet, une cause ou une question raconte : elle n'ordonne pas. */
const RACONTE = new RegExp(
  String.raw`^(?:(?:et|mais|donc|car|or|puis|alors|là|maintenant|aujourd'hui|hier)\s+)*(?:quand|si|comme|pourquoi|comment|puisque|parce|est-ce|qui|que|je|j'|il|elle|ils|elles|on|ça|ca|cela|c'|ce|cet|cette|ces|le|la|les|l'|un|une|des|du|mon|ma|mes|ton|ta|tes|son|sa|ses|notre|nos|votre|vos|leurs?|chaque|aucune?|rien|tout)(?:(?<=')|(?!\p{L}))`,
  'iu'
)
const ETAT = new RegExp(
  mot(
    String.raw`a|ai|as|ont|avait|avaient|est|sont|était|étaient|reste|restent|existe|vit|s'est|c'est`
  ),
  'iu'
)
const A_SUIVI_DE_NOM = /(?<!\p{L})à(?!\p{L})/giu
const INCISE = /(?:^|[,(])\s*(?:lui|elles?|eux|même|qui|pourtant)(?!\p{L})[^,]*,\s*$/iu
/** « Bug : n'envoie rien sur GitHub » décrit ce qui ne marche pas. */
const ETIQUETTE_DE_CONSTAT =
  /(?<!\p{L})(?:bugs?|erreurs?|problèmes?|soucis?|défauts?|symptômes?|pannes?|constats?|résultats?|observé|obtenu)\s*:\s*$/iu

const SEPARATEUR = /[,;:()[\]!?•—–\n]|\.(?=\s|$)|(?<=^|\s)-(?=\s)/gu
const FIN_DE_PHRASE = /[!?\n]|\.(?=\s|$)/u
/** « tu me demandes avant de pousser, ok ? » : le mot de la fin cherche un accord sur un ordre déjà donné. */
const ORDRE_PUIS_OK =
  /^[^!?\n]*(?<!\p{L})(?:ok|d'accord|hein|compris|c'est clair|stp|svp|s'il (?:te|vous) pla[iî]t)\s*\?/iu

/** Le texte de la proposition jusqu'ici, et celui de la phrase entière jusqu'ici. */
function avantIci(texte: string, rang: number): { proposition: string; phrase: string } {
  const avant = texte.slice(0, rang)
  let debut = 0
  for (const coupe of avant.matchAll(SEPARATEUR)) debut = coupe.index + coupe[0].length
  const phrase = avant.split(/[!?\n]|\.(?=\s)/u).at(-1) ?? ''
  return { proposition: avant.slice(debut).trimStart(), phrase }
}

/** Ce qui précède dans la proposition, dans la phrase, si elle finit en question, et le texte trouvé. */
type Contexte = (proposition: string, phrase: string, question: boolean, trouve: string) => boolean

function estUnOrdre(proposition: string, phrase: string, question: boolean): boolean {
  if (INCISE.test(phrase) || ETIQUETTE_DE_CONSTAT.test(phrase)) return false
  if (DEMANDE_DE_NE_PAS.test(proposition)) return true
  const liaison = LIAISON.exec(proposition)
  // « corrige et n'envoie rien » ordonne, « le bouton est vert et n'envoie rien » raconte.
  if (liaison?.[1]?.trim() && RACONTE.test(liaison[1].trimStart())) return false
  const devant = DEVANT_UN_ORDRE.exec(liaison?.[1]?.trim() ? (liaison[2] ?? '') : proposition)
  if (!devant) return false
  return !(question && devant.groups?.sujet)
}

/** « l'app a fini sans rien envoyer » raconte, « corrige sans rien envoyer » demande. */
function estSansConstat(proposition: string, phrase: string, question: boolean): boolean {
  if (question && RACONTE.test(phrase.trimStart())) return false
  const lue = proposition.replace(A_SUIVI_DE_NOM, ' ')
  // « je ne veux rien », « tu ne dois pas » : la personne parle d'elle ou à l'agent.
  if (
    /^(?:(?:et|mais|donc)\s+)*(?:je|j'|tu|on|nous|vous|il|ça|ca|cela)?\s*(?:ne\s+|n')?$/iu.test(lue)
  )
    return true
  return !RACONTE.test(lue) && !ETAT.test(lue)
}

/** « je veux que tu… », « il faut… » : la personne se réserve la décision, elle ne raconte pas. */
const VOLONTE =
  /^(?:(?:et|mais|donc|puis|alors|ok|oui)\s+)*(?:(?:je|j'|il|on|ça|moi)\s*)*(?:(?:ne|me|te)\s+)?(?:ai\s+besoin|veux|voudrais|préfère|souhaite|tiens|aimerais|exige|demande|faut|faudra|faudrait)(?!\p{L})/iu
/** « n'attends pas… », « pas besoin de… », « arrête de… », « le bouton qui… » : l'attente elle-même est levée. */
const ATTENTE_LEVEE = new RegExp(
  mot(String.raw`sans|pas|plus|jamais|inutile|arr[êe]te[rsz]?|stop|cesse[rsz]?|pourquoi|qui|dont`),
  'iu'
)
/** « tu peux attendre mon accord ? » est un ordre poli, « pourquoi tu attends mon accord ? » non. */
const TU_PEUX =
  /^(?!pourquoi|comment|est-ce)(?:.*(?:^|[,;:-]|(?<!\p{L})(?:et|mais|puis|ok|donc))\s*)?(?:tu|vous)\s+(?:peux|pourrais|pourras|veux|voudrais|pouvez)(?!\p{L})/iu

/** « dis-moi ce qui reste avant de pousser » veut un compte rendu ; « dis-moi avant de pousser » attend. */
const COMPTE_RENDU =
  /(?<!\p{L})(?:(?:dis|donne|explique|rappelle|liste|résume|raconte|cite|écris|redis)[zs]?(?:-(?:le|la|les))?[-\s]moi|me\s+(?:dis|donn|expliqu|rappell|list|résum|racont|cit|écri|redis)\p{L}*)\s+(?!(?:juste\s+|bien\s+|toujours\s+|d'abord\s+)?(?:avant|before)(?!\p{L}))/iu

/** « demande-moi avant de pousser » réserve ; « pas besoin de me demander » lève, une question n'ordonne pas. */
const estAdresseeAMoi: Contexte = (proposition, phrase, question) => {
  if (INCISE.test(phrase) || ETIQUETTE_DE_CONSTAT.test(phrase)) return false
  if (ATTENTE_LEVEE.test(proposition)) return false
  return !question || !phrase.trim() || TU_PEUX.test(phrase.trimStart())
}
/** « je veux que tu attendes mon accord » réserve, « l'app demande mon accord » raconte. */
const estUneReserve: Contexte = (proposition, phrase, question, trouve) => {
  if (!estAdresseeAMoi(proposition, phrase, question, trouve)) return false
  const derniere = LIAISON.exec(proposition)?.[2] ?? proposition
  return !RACONTE.test(derniere) || VOLONTE.test(derniere)
}
const annonceSonControle: Contexte = (proposition, phrase, question, trouve) =>
  estUneReserve(proposition, phrase, question, trouve) &&
  !ATTENTE_LEVEE.test(trouve) &&
  !COMPTE_RENDU.test(proposition + trouve)
const CONTEXTES: Record<AvantLaTournure, Contexte> = {
  ordre: estUnOrdre,
  'sans-constat': estSansConstat,
  reserve: estUneReserve,
  personne: annonceSonControle,
  'a-moi': estAdresseeAMoi
}

/** `lu` : le texte où chercher le motif, lettre à lettre avec `texte`, qui reste celui de la personne. */
function refuse(
  { motif, avant, horsQuestion, retenue }: Tournure,
  texte: string,
  lu = texte
): boolean {
  for (const trouve of lu.matchAll(motif)) {
    const fin = trouve.index + trouve[0].length
    const suite = texte.slice(fin)
    const question = FIN_DE_PHRASE.exec(suite)?.[0] === '?' && !ORDRE_PUIS_OK.test(suite)
    if (question && horsQuestion) continue
    const { proposition, phrase } = avantIci(texte, trouve.index)
    if (!CONTEXTES[avant](proposition, phrase, question, trouve[0])) continue
    if (retenue || !SANS_VERBE.test(trouve[0])) return true
    LIEU_ICI.lastIndex = fin
    const lieu = LIEU_ICI.exec(texte)
    CLOS_ICI.lastIndex = fin + (lieu?.[0].length ?? 0)
    if (CLOS_ICI.test(texte) && !ETAT.test(phrase.replace(A_SUIVI_DE_NOM, ' '))) return true
  }
  return false
}

/** Chaque phrase garde sa ponctuation finale : c'est elle qui dit la question. */
const ENTRE_DEUX_PHRASES = /(?<=[!?\n]|\.(?=\s))/u
const EN_LOCAL =
  /(?<![a-z])(?:local|rien ne|machine|poste|pc|ordi(?:nateur)?|chez [mt]oi)(?![a-z])/u

/** « jamais publiés » constate ; sans accents il se lirait « publies ». « arrête de poussé » est une faute d'ordre. */
const DEJA_FAIT = /(?<!(?<!\p{L})(?<!rien\s+)(?:de|à)\s+)(?<!\p{L})\p{L}+ée?s?$/iu

/** La personne retient-elle ce geste, sans le nier ? Une phrase qui ne le nomme pas ne se relit pas. */
function retient(gestes: Gestes, texte: string): boolean {
  return texte.split(ENTRE_DEUX_PHRASES).some((phrase, rang, phrases) => {
    const nue = sansAccents(phrase)
    const marquee = gestes.reduce(
      (lue, [marque, motif]) =>
        lue.replace(motif, (geste, rang: number) =>
          DEJA_FAIT.test(phrase.slice(Math.max(0, rang - 12), rang + geste.length)) &&
          marque !== MARQUES.passif
            ? geste
            : marque.repeat(geste.length)
        ),
      nue
    )
    return (
      marquee !== nue &&
      (RETENUES.some((une) => refuse(une, phrase, marquee)) ||
        refuseParDefaut({ marquee, nue, suite: sansAccents(phrases[rang + 1] ?? '') }, MARQUES))
    )
  })
}
const gardeEnLocal = (texte: string): boolean =>
  texte.split(ENTRE_DEUX_PHRASES).some((phrase) => {
    const nue = sansAccents(phrase)
    return EN_LOCAL.test(nue) && GARDES_EN_LOCAL.some((une) => refuse(une, phrase, nue))
  })

const lisible = (texte: string): string =>
  texte
    .normalize('NFC')
    .replace(/[’`]/gu, "'")
    .replace(/[*_]{1,3}/gu, '')
    .replace(/(?<!\p{L})j'?(?=(?:veux|voudrais|vais|préfère|prefere)(?!\p{L}))/giu, 'je ')

/** Ce texte, débarrassé de ses citations, refuse-t-il que le travail parte vers le distant ? */
export function envoiInterditDans(texte: string): boolean {
  const lu = lisible(texte)
  return (
    [...TOURNURES, ENVOI_PARLE].some((une) => refuse(une, lu)) ||
    retient(GESTES_D_ENVOI, lu) ||
    gardeEnLocal(lu)
  )
}

/** « commit pas », « publie rien » : refuse-t-il aussi l'entrée dans la branche locale ? */
export function commitInterditDans(texte: string): boolean {
  const lu = lisible(texte)
  return refuse(COMMIT_PARLE, lu) || retient(GESTES_DE_COMMIT, lu)
}
