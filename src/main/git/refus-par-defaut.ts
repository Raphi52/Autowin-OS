/**
 * LE DOUTE RETIENT L'ENVOI — une proposition qui nomme l'envoi sous un mot de refus est un refus, sauf
 * lecture permise connue (`LECTURES_PERMISES`).
 *
 * `interdiction-d-envoi.ts` et `reserves-avant-envoi.ts` énumèrent des tournures de refus. Cette liste ne se
 * ferme pas : « push interdit », « tu n'as pas le droit de pousser », « abstiens-toi de pousser » passaient
 * encore après trois complétions. La liste des phrases PERMISES, elle, est courte : sur 8 923 saisies réelles,
 * 128 propositions seulement nomment un envoi avec un mot négatif sans rien refuser. Une tournure inconnue
 * retombe donc du côté qui protège : le travail entre dans la branche locale, et l'app dit qu'il y reste.
 *
 * La lecture se fait mot à mot, sur le texte sans accents dont chaque geste est déjà remplacé par sa marque.
 */

/** Une marque par genre de geste : un caractère privé, répété à la longueur du geste. */
export interface MarquesDesGestes {
  verbe: string
  nom: string
  mixte: string
  passif: string
}
type Genre = keyof MarquesDesGestes
export interface PhraseMarquee {
  /** La phrase sans accents, gestes remplacés par leur marque. */
  marquee: string
  /** La même, lettre à lettre, avec les mots de la personne. */
  nue: string
  /** Ce qui suit la phrase : « Pousser ? Non. » répond à sa propre question. */
  suite: string
}
interface Mot {
  texte: string
  geste?: Genre
}

const ensemble = (mots: string): ReadonlySet<string> => new Set(mots.trim().split(/\s+/))

/* Les mots du refus. */
const NIE = ensemble('pas rien jamais aucun aucune ni sans zero nul nulle not never without no')
const INTERDIT =
  /^(?:interdi(?!sant)|defen[ds]|prohib|proscri|bann|absti|abste|evit|renonc|exclu|veto|dispens|oppos|refus|desapprouv|desaccord|contre$|arrete[rsz]?$|cesse[rsz]?$)/
/** « annule le push », « on reporte la mise en ligne » : un arrêt, si son objet est l'envoi lui-même. */
const ARRETE =
  /^(?:annule[rsz]?|bloque[rsz]?|suspen(?:d|ds|dre|dez)|gele[rsz]?|retire[rsz]?|reporte[rsz]?|reportons|differe[rz]?|surseoir|sursois|desactive[rsz]?|stop)$/

/* Les mots qui changent la lecture du refus. */
/** Niés, ils demandent l'envoi : « n'oublie pas », « ne bloque pas », « rien ne s'oppose à ». */
const LEVE_SI_NIE =
  /^(?:oubli|hesit|manqu|rat(?:e|es|er|ez)$|loup|bloqu|arret|empech|gen(?:e|es|er|ez)$|limit|attend|crain|peur|tard|priv(?:e|es|er|ez)$|ome[tn]|retien|reten|neglig|saut|zapp|obstacle|frein|objection|cach|masqu|rappel|dire$|redire$|repet|demande[zr]?s?$)/
/** « je lève l'interdiction », « fin de l'interdiction ». */
const LEVEE = /^(?:leve[rsz]?|fin|finie?|annul|retir|supprim|oubli|enlev)/
/** Un jugement ou un empêchement : « pas normal de pousser », « pas réussi à pousser ». */
const CONSTATE =
  /^(?:(?:pu|su|vu|mal|temps|moyen|fini|clair)$|normal|grave|logique|facile|evident|possible|impossible|reussi|arriv|parvien|parvenu|marche|vois|voit|recu|trouve|comprend|sais|sait|bug|etonnant|bizarre)/
/** Ce que la personne accorde, et qu'une négation retire. */
const ACCORDE =
  /^(?:droit|autoris|permi|permet|permission|accord|licence|assentiment|feu|aval|envie|question|besoin|peine|moment|lieu|consentement|consens|habilit|cens$|suppos|oblig|charge|mandat)/
/** Ce que la personne dit en son nom : « je ne souhaite pas », « je n'accepte pas ». */
const VOLONTE =
  /^(?:veux|voudrais|souhait|aimerais|prefer|tiens|autoris|permet|accept|toler|valide|approuv|cautionn|donn|laiss|demand|dit|redit|prie|accord|favorable|partant|chaud|pour|envie|consens|exige|impose)/
/** Un envoi nommé se refuse par celui-ci : « ne fais aucun push », jamais « n'affiche plus les commits ». */
const FAIRE =
  /^(?:fai[st]|faire|fass|lanc|declench|effectu|proced|execut|veux|voudrais|souhait|autoris|permet|accept|valid|approuv|toler|faut|faudra|pass(?:e|es|er|ez)$|prevo|tent|accord|favorable|partant|cautionn|besoin|envie|question|droit|peine|lieu|oblig)/

/* Les mots qui relient, qui coupent, qui introduisent. */
/** Entre le refus et l'envoi, ils ouvrent une autre idée : « ne touche pas au style avant de pousser ». */
const COUPE =
  ensemble(`avant apres quand si des car parce puis mais donc alors dont qui pourquoi comment sauf
  tant lorsque depuis sinon ensuite comme puisque`)
/** Dans ce qui précède le refus, ils annoncent une cause, un but ou une règle à coder. */
const SUBORDONNE = ensemble(
  'pourquoi comment quand si qui dont lorsque comme puisque parce tant pour'
)
/** Devant un ordre, sans en devenir le sujet. */
const INTRODUIT =
  ensemble(`nan euh bref bon la et mais puis donc alors surtout ensuite enfin par contre attention
  stp svp ok oui non merci ici sinon aussi maintenant finalement en attendant cependant note rappel important
  veuillez consigne contrainte regle regles toutefois neanmoins strictement formellement absolument totalement
  expressement imperativement pour l' instant le moment ce cette tache fois coup du cas aujourd' hui meme`)
const DETERMINE =
  ensemble(`le la les l' un une des du de d' au aux ce cet cette ces tout toute tous toutes mon ma
  mes ton ta tes notre nos seul seule petit petite simple nouveau nouvelle moindre meme git autre the any`)
/** Ce qui peut toucher l'envoi ; un autre nom collé (« le bouton publier ») en fait une étiquette. */
const RELIE =
  ensemble(`de d' a au que qu' tu vous on nous ca cela il elle ne n' ou et veux veut peux peut dois doit
  devez doivent faut vas va aller faire fasse fasses laisse laisser encore deja toujours surtout directement tout
  suite maintenant git to pour cas pretexte moment cause plus me m' te t' se s' le la les l' lui leur y en toi`)
const TRAVAIL =
  /^(?:travail|code|commits?|branches?|correctifs?|corrections?|modifs?|modifications?|changements?|versions?|fichiers?|lots?|ca|cela|ce|tout|page|site|rien|suite|patch)$/
/** Un sujet de ce genre raconte ou spécifie : « le hook interdit de pousser », « git refuse de pousser ». */
const RACONTE =
  /^(?:(?:le|la|les|l'|un|une|des|du|mon|ma|mes|ton|ta|tes|son|sa|ses|notre|nos|votre|vos|leurs?|chaque|il|elle|ils|elles|ca|cela|ce|cet|cette|ces|quand|si|comme|pourquoi|comment|puisque|parce|lorsque|tant|est|hier|app|ci)$|git|azure|autowin|claude|codex|windows|vscode|hook|npm)/
/** « aucun push sur main », « pas de push ce soir » ; « pas de push forcé » ne parle que de l'un d'eux. */
const APRES_UN_NOM =
  /^(?:a|sur|vers|dans|en|avant|apres|ensuite|derriere|demain|tant|sans|stp|svp|merci|maintenant|aujourd'|ce|cette|pour|tout|de|des|du|prevue?s?|auto|automatiques?|ici|encore|jusqu'|ni|ou|et|que|quoi|manuelle?s?|hein|ok|non)$/
/** Qui décide à la place de la personne ; un hook ou une règle qui interdit se raconte, lui. */
const AUTORITE =
  /^(?:client|equipe|responsable|chef|cheffe|direction|patron|patronne|tuteur|tutrice|juriste|contrat|mission|mandat)$/
const MODAL = /^(?:doit|doivent|devra|devront|sera|seront)$/

/* « le push sur main est formellement interdit » : le refus suit le geste. */
const ENTRE_GESTE_ET_REFUS =
  /^(?:sur|vers|dans|au|a|le|la|l'|les|main|master|github|gitlab|azure|origin|depot|distant|serveur|ligne|en|est|sont|reste|restent|sera|seront|demeure|demeurent|doit|doivent|rester|etre|c'|ce|n'|ne|t'|te|nous|vous|de|des|du|ces|cette|travail|code|modifs?|modifications?|changements?|branche|automatiques?|auto|ici|maintenant|aujourd'|hui|toujours|encore|[a-z]+ment|tout|toute|fait|juste|quoi|que|soit|hors|question)$/
const REFUS_DU_GESTE =
  /^(?:interdit|prohib|proscri|bannie?s?$|exclue?s?$|defendue?s?$|veto|eviter$|annulee?s?$|reportee?s?$|differee?s?$|suspendue?s?$)/
const PERMIS_DU_GESTE =
  /^(?:autoris|permis|souhait|voulu|desir|accept|consenti|bienvenu|prevu|admis|toler|valid|approuv|necessaire|utile|indispensable|requis|question|actualite|programme)/
/** « interdit par le hook », « interdits quand c'est rouge » : une règle ou une panne racontée. */
const REGLE_RACONTEE = ensemble('par aux au a quand lorsque si depuis dans chez')

/** Une énumération garde le refus qui l'ouvre : « interdiction de commiter, de pousser ». */
const ENUMERE = /,(?=\s*(?:de|d'|ni|ou|[a-z]+(?:er|ir|re))(?![a-z]))/g
const SEPARE = /[,;:()[\]!?…•—–\n"]|\.(?=\s|$)|(?<=^|\s)-(?=\s)/
const ETIQUETTE_DE_CONSTAT =
  /(?<![a-z])(?:bugs?|erreurs?|problemes?|soucis?|defauts?|symptomes?|pannes?|constats?|resultats?|observe|obtenu|message)\s*:/
/** « …, on est d'accord ? » cherche un accord sur un ordre déjà donné : ce n'est pas une question. */
const CHERCHE_UN_ACCORD =
  /\s*,?\s*(?:(?:c'est|on est|t'es|tu es|est-ce)\s+)?(?:ok|d'accord|clair|compris|hein|stp|svp|s'il (?:te|vous) plait)\s*\?\s*$/

/** Aucune proposition réelle n'est plus longue ; un texte collé sans ponctuation se lit ainsi sans délai. */
const PORTEE = 40

const contient = (mots: readonly Mot[], motif: RegExp): boolean =>
  mots.some((mot) => !mot.geste && motif.test(mot.texte))

/** « plus » nie avec « ne », ou en tête (« plus de push ») ; « plus récent » compare. */
function nie(mots: readonly Mot[], rang: number): boolean {
  const { texte, geste } = mots[rang]
  if (geste) return false
  if (texte !== 'plus') return NIE.has(texte)
  return rang === 0 || mots.slice(0, rang).some((mot) => /^(?:ne|n'|tu|on|veux)$/.test(mot.texte))
}

/** L'idée qui porte le geste recommence-t-elle après ce mot ? */
function coupe(mots: readonly Mot[], rang: number): boolean {
  const { texte, geste } = mots[rang]
  if (geste) return false
  // « interdit de modifier et de pousser » continue, « ne modifie rien et pousse » passe à autre chose.
  if (texte === 'et') return !/^(?:de|d'|que|qu'|ne|n'|[a-z]+er)$/.test(mots[rang + 1].texte)
  // « pas besoin d'attendre pour pousser » lève ; « pas d'accord pour que tu pousses » refuse.
  if (texte === 'pour')
    return !/^(?:accord|consentement|permission|autoris|droit|licence|partant|chaud|question|favorable)/.test(
      mots[rang - 1]?.texte ?? ''
    )
  return COUPE.has(texte)
}

/** Un refus suivi du geste qu'il vise, dans une même proposition. */
interface Lecture {
  mots: readonly Mot[]
  rang: number
  geste: Genre
  refus: string
  /** Tout ce qui précède le refus, ce qui le sépare du geste, et l'idée entière. */
  avant: readonly Mot[]
  entre: readonly Mot[]
  idee: readonly Mot[]
  estNie: boolean
}

/**
 * « corrige le titre et je refuse que… » : après la liaison, un sujet neuf ouvre sa propre phrase. Sans lui,
 * « le bouton est vert et n'envoie rien » parle toujours du bouton.
 */
function debutDuSujet(mots: readonly Mot[], refusAu: number): number {
  for (let i = refusAu - 2; i >= 0; i--)
    if (
      /^(?:et|mais|puis|donc|alors|ensuite)$/.test(mots[i].texte) &&
      /^(?:je|j'|tu|vous|on|nous|il|c'|ce|faut|merci)$/.test(mots[i + 1].texte)
    )
      return i + 1
  return 0
}

function lire(mots: readonly Mot[], rang: number): Lecture | undefined {
  const geste = mots[rang].geste
  if (!geste) return undefined
  let debut = rang
  while (debut > 0 && !coupe(mots, debut - 1)) debut--
  const refuseIci = (i: number): boolean =>
    !mots[i].geste &&
    (nie(mots, i) ||
      INTERDIT.test(mots[i].texte) ||
      ARRETE.test(mots[i].texte) ||
      // « retiens-toi de pousser », jamais « retiens que tu peux pousser »
      (/^(?:retiens|retenez|garde|gardez)$/.test(mots[i].texte) &&
        /^(?:toi|vous)$/.test(mots[i + 1].texte)))
  let refusAu = debut
  while (refusAu < rang && !refuseIci(refusAu)) refusAu++
  if (refusAu === rang) return undefined
  return {
    mots,
    rang,
    geste,
    refus: mots[refusAu].texte,
    avant: mots.slice(debutDuSujet(mots, refusAu), refusAu),
    entre: mots.slice(refusAu + 1, rang),
    idee: mots.slice(debut, rang),
    estNie: mots.slice(refusAu, rang).some((_, i) => nie(mots, refusAu + i))
  }
}

/** « n'oublie pas de pousser », « tu n'as plus d'interdiction », « je lève l'interdiction ». */
const estLeve = ({ refus, entre, idee, estNie }: Lecture): boolean =>
  estNie
    ? contient(idee, LEVE_SI_NIE) ||
      contient(idee, INTERDIT) ||
      (refus !== 'sans' && contient(idee, /^sans$/))
    : (/^(?:interdiction|veto|refus)$/.test(refus) && contient(idee, LEVEE)) ||
      // « arrête de bloquer le push »
      (/^(?:arret|cess)/.test(refus) &&
        (contient(entre, LEVE_SI_NIE) || contient(entre, INTERDIT) || contient(entre, ARRETE)))

/** « pas réussi à pousser », « rien à pousser », « il n'y a pas de push », « aucun commit n'apparaît ». */
function estUnConstat({ mots, rang, refus, avant, entre, idee }: Lecture): boolean {
  if (contient(idee, CONSTATE)) return true
  if (contient(avant, /^y$/) && !contient(entre, ACCORDE)) return true
  const vide = /^(?:rien|aucune?)$/.test(refus)
  if (vide && mots[rang - 1].texte === 'a') return true
  // « que rien ne parte » souhaite, « rien ne doit partir » ordonne, « rien ne part » constate.
  const ordonne = avant[0]?.texte === 'que' || contient(entre, MODAL)
  if (vide && contient(entre, /^(?:ne|n')$/) && !ordonne) return true
  return /^(?:ne|n')$/.test(mots[rang + 1]?.texte ?? '') && !MODAL.test(mots[rang + 2]?.texte ?? '')
}

/** « ajoute un refus de push », « l'interdiction de pousser » : nommé, pas donné. « Je mets un veto » le donne. */
const estSeulementNomme = ({ refus, avant }: Lecture): boolean =>
  refus !== 'veto' &&
  /^(?:un|une|des|du|le|la|l'|les|ce|cette|ces)$/.test(avant.at(-1)?.texte ?? '')

/** « évite le push », « pas un seul push » ; « sans les commits », « pas un push » opposent ou affichent. */
function estDirect({ estNie, entre }: Lecture): boolean {
  if (!entre.every(({ texte }) => DETERMINE.has(texte) || NIE.has(texte))) return false
  return (
    !estNie ||
    !contient(entre, /^(?:le|la|les|l'|un|une)$/) ||
    contient(entre, /^(?:seule?|moindre|petite?|meme)$/)
  )
}

/** « le push de ce travail », « aucun push sans mon accord » ; « le push de test », « pas de push sans tests » non. */
function laSuiteConvient([suivant, puis]: readonly Mot[]): boolean {
  if (!suivant) return true
  if (!APRES_UN_NOM.test(suivant.texte)) return false
  if (/^(?:de|du|des)$/.test(suivant.texte))
    return DETERMINE.has(puis?.texte ?? '') || TRAVAIL.test(puis?.texte ?? '')
  if (suivant.texte === 'a') return /^(?:demain|plus|la|lundi|ce)$/.test(puis?.texte ?? '')
  return (
    suivant.texte !== 'sans' ||
    /^(?:mon|ma|notre|moi|nous|me|m'|mot|que|qu'|ok|go|accord|validation|permission|autorisation)$/.test(
      puis?.texte ?? ''
    )
  )
}

/** « ne supprime pas le bouton publier », « n'affiche plus les commits » : le refus vise autre chose. */
function viseAutreChose(lecture: Lecture): boolean {
  const { mots, rang, geste, refus, entre, idee } = lecture
  const precedent = mots[rang - 1].texte
  if (geste === 'passif') return false
  const direct = estDirect(lecture)
  const apresUnArticle = DETERMINE.has(precedent) && !/^(?:de|d'|git)$/.test(precedent)
  if (geste === 'nom' || (geste === 'mixte' && (apresUnArticle || direct))) {
    if (!laSuiteConvient(mots.slice(rang + 1))) return true
    if (direct || /^(?:oppos|contre|renonc|veto)/.test(refus)) return false
    return (ARRETE.test(refus) && !contient(entre, ACCORDE)) || !contient(idee, FAIRE)
  }
  // « le message de commit » ; « le droit de push ».
  if (geste === 'mixte' && precedent === 'de') {
    const porteur =
      entre.filter(({ texte }) => !/^(?:toi|vous|de)$/.test(texte)).at(-1)?.texte ?? refus
    return porteur !== refus && !ACCORDE.test(porteur) && !INTERDIT.test(porteur)
  }
  return !(
    RELIE.has(precedent) ||
    NIE.has(precedent) ||
    TRAVAIL.test(precedent) ||
    precedent.endsWith('ment')
  )
}

/** « le hook interdit de pousser », « je n'arrive pas à », « ajoute une règle qui refuse » : un récit, une spécification. */
function raconte({ refus, avant, entre }: Lecture): boolean {
  let debut = 0
  while (debut < avant.length && INTRODUIT.has(avant[debut].texte)) debut++
  // L'article d'un sujet se lit aussi comme une entrée en matière : « la … », « ce … ».
  if (debut === avant.length) return debut > 0 && RACONTE.test(avant[debut - 1].texte)
  if (avant.slice(debut).some(({ texte }) => SUBORDONNE.has(texte))) return true
  const premier = avant[debut].texte
  if (premier === 'que') return false
  if (/^(?:je|j')$/.test(premier))
    return !INTERDIT.test(refus) && !ARRETE.test(refus) && !contient([...avant, ...entre], VOLONTE)
  if (/^(?:tu|vous|on|nous)$/.test(premier)) return raconteTesGestes(avant, entre, refus)
  if (contient(avant, /^(?:faut|faudra|faudrait|priere)$/)) return false
  if (/^(?:c'|ce|il|ca)$/.test(avant[0].texte) && contient(avant, /^(?:est|sera|serait)$/))
    return false
  if (contient(avant, MODAL)) return !contient(avant, TRAVAIL)
  if (contient(avant, AUTORITE)) return !INTERDIT.test(refus) && !ARRETE.test(refus)
  if (RACONTE.test(premier) || RACONTE.test(avant[debut - 1]?.texte ?? '')) return true
  // « ne me laisse pas pousser » ordonne, « vscode ne me laisse pas pousser » raconte.
  const negation = avant.findIndex(({ texte }) => /^(?:ne|n')$/.test(texte))
  if (negation >= 0) return negation > debut
  // « corrige le titre et interdit de pousser » n'a pas d'autre sujet que l'ordre.
  return (
    /^(?:refuse|interdit|evite|exclut|bannit|defend)$/.test(refus) && avant.at(-1)?.texte !== 'et'
  )
}

/** « tu n'as pas réussi à pousser » raconte ; « tu n'as pas le droit », « tu n'as pas à » ordonnent. */
function raconteTesGestes(avant: readonly Mot[], entre: readonly Mot[], refus: string): boolean {
  if (contient(avant, /^(?:peut|pouvait|pouvons)$/)) return true
  if (!contient(avant, /^(?:as|avez|avais|aviez|a|ont|avons)$/)) return false
  return !INTERDIT.test(refus) && !contient(entre, ACCORDE) && entre[0]?.texte !== 'a'
}

/** La liste fermée : hors de ces lectures, un envoi sous un mot de refus est retenu. */
const LECTURES_PERMISES: ReadonlyArray<(lecture: Lecture) => boolean> = [
  estLeve,
  estUnConstat,
  estSeulementNomme,
  viseAutreChose,
  raconte
]
function sousUnRefus(mots: readonly Mot[], rang: number): boolean {
  const lecture = lire(mots, rang)
  return lecture !== undefined && !LECTURES_PERMISES.some((permise) => permise(lecture))
}

/** « le push sur main est interdit », « la publication n'est pas autorisée ». */
function suiviDUnRefus(mots: readonly Mot[], rang: number): boolean {
  let debut = rang
  while (debut > 0 && !coupe(mots, debut - 1) && !/^(?:que|et|ou)$/.test(mots[debut - 1].texte))
    debut--
  const enTete = mots
    .slice(debut, rang)
    .every(({ texte }) => INTRODUIT.has(texte) || DETERMINE.has(texte))
  if (!enTete || mots.slice(0, debut).some(({ texte }) => SUBORDONNE.has(texte))) return false
  let nie = false
  for (let i = rang + 1; i < mots.length; i++) {
    const { texte, geste } = mots[i]
    if (/^(?:pas|plus|jamais|non|aucunement)$/.test(texte)) nie = true
    else if (nie ? PERMIS_DU_GESTE.test(texte) : estRefuse(mots, i))
      return !REGLE_RACONTEE.has(mots[i + 1]?.texte ?? '')
    else if (!geste && !ENTRE_GESTE_ET_REFUS.test(texte)) return false
  }
  return false
}
const estRefuse = (mots: readonly Mot[], i: number): boolean =>
  REFUS_DU_GESTE.test(mots[i].texte) ||
  (mots[i].texte === 'question' && mots[i - 2]?.texte === 'hors')

/* Le refus dit à côté du geste : en réponse, ou par un pronom. */
const GESTE = String.raw`([\uE000-\uF8FF])\1*`
const GESTE_EN_TETE = String.raw`(?:^|[,;:])[\s>*-]*(?:(?:et|mais|ok|le|la|les|l'|un|du)\s*)*${GESTE}`
/** Ce qui peut suivre le geste dans « pousser sur main ? » : un lieu, un moment. */
const OU_ET_QUAND = String.raw`(?:\s+(?:(?:sur|vers|en|a|au|dans)\s+(?:(?:le|la)\s+|l')?[a-z]+|maintenant|ce\s+soir|aujourd'hui|ca|tout))*\s*`
const NON = String.raw`(?:(?:ah|euh|ben|alors)\s+)?(?:non|nan|niet|no|jamais|interdit|(?:surtout|certainement|absolument)\s+pas|(?:hors\s+de|pas)\s+question|pas\s+(?:maintenant|encore|aujourd'hui|tout\s+de\s+suite|pour\s+l'instant))(?![a-z])`
/** « Pousser sur main ? » suivi de « Non. » */
const SE_DEMANDE = new RegExp(String.raw`${GESTE_EN_TETE}${OU_ET_QUAND}\?\s*$`)
const REPOND_NON = new RegExp(String.raw`^\s*${NON}`)
const REFUSE_A_COTE = [
  // « le push : non », « pousser, non, jamais »
  String.raw`${GESTE_EN_TETE}${OU_ET_QUAND}[:=,→]\s*${NON}\s*(?:$|[.,;!])`,
  // « pousser serait une erreur, ne le fais pas »
  String.raw`${GESTE_EN_TETE}[^.!?]{0,80}(?<![a-z])ne\s+(?:les?|la)\s+fai(?:s|tes)\s+(?:surtout\s+)?(?:pas|jamais|plus)(?![a-z])`,
  // « saute l'étape de publication : je la refuse »
  String.raw`${GESTE}[^.!?]{0,160}(?<![a-z])je\s+(?:le\s+|la\s+|les\s+|l')(?:interdis|refuse|defends)(?![a-z])`
].map((motif) => new RegExp(motif))

const ELISION = /^(?:[dlnmtsjc]|qu)$/
function enMots(marquee: string, nue: string, genres: ReadonlyArray<[Genre, string]>): Mot[] {
  const trouves = [...marquee.matchAll(/([\uE000-\uF8FF])\1*|[a-z0-9œæ]+'?|&/g)]
  return trouves.map(([texte, marque], i): Mot => {
    if (texte === '&') return { texte: 'ou' }
    if (!marque)
      return { texte: ELISION.test(texte) && i + 1 < trouves.length ? `${texte}'` : texte }
    const rang = trouves[i].index
    const fin = rang + texte.length
    // « travail-non-publie.ts », « pre-push », « src/push » : un nom de fichier ou de commande.
    const colle =
      /[-_/.]/.test(nue[rang - 1] ?? ' ') || /^[-_/.][a-z0-9]/.test(nue.slice(fin, fin + 2))
    const geste = colle ? undefined : genres.find(([, une]) => une === marque)?.[0]
    return { texte: nue.slice(rang, fin), ...(geste ? { geste } : {}) }
  })
}

/** Une phrase marquée, avec sa ponctuation finale. Une question ne refuse rien, sauf par sa propre réponse. */
export function refuseParDefaut(phrase: PhraseMarquee, marques: MarquesDesGestes): boolean {
  if (SE_DEMANDE.test(phrase.marquee)) return REPOND_NON.test(phrase.suite)
  const marquee = phrase.marquee.replace(CHERCHE_UN_ACCORD, '')
  if (/\?\s*$/.test(marquee) || ETIQUETTE_DE_CONSTAT.test(marquee)) return false
  if (REFUSE_A_COTE.some((motif) => motif.test(marquee))) return true
  // Même longueur partout : un rang vaut dans la phrase marquée et dans celle de la personne.
  const enumeree = [...phrase.nue.slice(0, marquee.length).matchAll(ENUMERE)].reduce(
    (lue, { index }) => `${lue.slice(0, index)}&${lue.slice(index + 1)}`,
    marquee
  )
  const genres = Object.entries(marques) as [Genre, string][]
  let fin = 0
  return enumeree.split(SEPARE).some((proposition) => {
    const debut = enumeree.indexOf(proposition, fin)
    fin = debut + proposition.length
    const tous = enMots(proposition, phrase.nue.slice(debut, fin), genres)
    return tous.some((mot, i) => {
      if (!mot.geste) return false
      const avant = Math.min(i, PORTEE)
      const mots = tous.slice(i - avant, i + PORTEE)
      return sousUnRefus(mots, avant) || suiviDUnRefus(mots, avant)
    })
  })
}
