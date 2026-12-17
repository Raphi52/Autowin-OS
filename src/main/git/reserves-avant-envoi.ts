/**
 * « ATTENDS MON ACCORD AVANT DE POUSSER », « GARDE TOUT EN LOCAL » — retenir l'envoi sans le nier.
 *
 * `interdiction-d-envoi.ts` lit les refus construits sur « pas », « rien », « aucun ». Ici rien n'est nié :
 * la personne se réserve la décision, arrête l'envoi, le garde en local, le fera elle-même ou plus tard.
 *
 * La règle principale : la personne annonce SON contrôle avant l'envoi (« je veux relire », « attends que je
 * rentre », « tu me redemandes », « mon accord »). Parler de soi ne suffit pas : « corrige mon titre avant de
 * pousser » et « je veux que les tests passent avant de pousser » rangent des étapes, et l'envoi part.
 * Chaque famille s'écrit UNE fois, pour tout geste ; `interdiction-d-envoi.familles.test.ts` les croise.
 *
 * Les motifs se comparent au texte SANS ACCENTS (`interdiction-d-envoi.ts` retire aussi les leurs) : au
 * clavier, « arrete de push » est la forme courante. Et chaque geste (« pousser », « mets le site en ligne »)
 * y est déjà remplacé par sa MARQUE, à longueur égale : un seul jeu de motifs courts sert tous les gestes.
 */

/**
 * Ce que la phrase doit dire autour de la tournure.
 * `ordre`, `sans-constat` : comme pour les refus niés.
 * `reserve` : admet aussi « je veux que… » et « il faut… », jamais « l'app demande… » ni « pas besoin de… ».
 * `personne` : une réserve, si la personne n'attend pas seulement un compte rendu.
 * `a-moi` : « demande-moi » ne peut pas raconter ; « si tout est vert demande-moi » reste une réserve.
 */
export type AvantLaTournure = 'ordre' | 'sans-constat' | 'reserve' | 'personne' | 'a-moi'
export interface Reserve {
  motif: string
  avant: AvantLaTournure
}

/** `verbe` : « pousser », « mets en ligne » · `nom` : « l'envoi » · `mixte` : « push », « commit », les deux à la fois · `passif` : « être poussé ». */
export const MARQUES = {
  verbe: '\uE001',
  nom: '\uE002',
  mixte: '\uE003',
  futur: '\uE004',
  passif: '\uE005'
} as const
const VERBE = `[${MARQUES.verbe}${MARQUES.mixte}]+`
const NOM = `[${MARQUES.nom}${MARQUES.mixte}]+`
/** Le radical de « pousserai », suivi de sa terminaison. */
const FUTUR = `${MARQUES.futur}+`

const FIN = String.raw`(?!\p{L})`
const MOTS = (max: number): string => String.raw`(?:\s+[^\s,;:.!?()]+){0,${max}}?`
const ARTICLE = String.raw`(?:(?:le|la|les|un|une|ton|ta|tes|ce|cet|cette|ces|tout|tous|toute|chaque|the)\s+|l')*`
const PRONOMS = String.raw`(?:(?:me|te|le|la|les|y|en|tout|ça)\s+|[lm]')*`
const VERS_OU = String.raw`(?:\s+(?:sur|vers|à|dans)\s+[^\s,;:.!?()]+)?`

const ACCORD = String.raw`(?:(?:mon|ma|notre|le|la|un|une|my)\s+|l')?(?:accord|feu\s+vert|aval|validation|autorisation|permission|approbation|confirmation|relecture|retour|réponse|signal|avis|ok|go|approval)${FIN}`
const JOUR = String.raw`(?:demain|ce\s+soir|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|la\s+semaine\s+prochaine)`

const VERIFIE = String.raw`(?:reli(?:s|re)|li[st]|lire|regarde|vérifie|valide|contrôle|teste|approuve|confirme|décide)${FIN}`
const JE_VEUX = String.raw`(?:je\s+(?:veux|voudrais|vais|dois|préfère|souhaite|tiens\s+à|compte)|j'aimerais)\s+(?:d'abord\s+|pouvoir\s+|bien\s+)*`
/** « je relis », « je veux voir », quel que soit le verbe. */
const JE_CONTROLE = String.raw`(?:(?:je\s+|j')${PRONOMS}${VERIFIE}|${JE_VEUX}${PRONOMS}\p{L}+(?:er|ir|re)${FIN})`
const ME_CONSULTER = String.raw`(?:me\s+|m')(?:(?:le|la|les)\s+)?(?:re)?(?:demand|prév|avert|montr|consult|soum|présent|alert|dis|dire)\p{L}*`
const MON_ACCORD = String.raw`(?:mon|ma|notre)\s+(?:ok|go|accord|feu\s+vert|aval|validation|autorisation|permission|approbation|confirmation|relecture|retour|réponse|signal|avis)${FIN}`
/** Son contrôle, annoncé n'importe où avant l'envoi : « il faut que je teste », « tu me redemandes ». */
const SON_CONTROLE = String.raw`(?:${JE_CONTROLE}|(?:il\s+)?(?:attend(?:s|ez|re|es)?|faut|faudra|faudrait|veux|voudrais|besoin|préfère|aimerais)\s+(?:bien\s+|d'abord\s+)?qu(?:e\s+|')(?:je${FIN}|j')|${ME_CONSULTER}|${MON_ACCORD})`
/** « seulement après mon accord », « quand je te le dis » : la personne donne le départ. */
const DEPART = String.raw`(?:que\s+)?(?:après\s+(?:que\s+)?|quand\s+|lorsque\s+|lorsqu'|dès\s+que\s+|une\s+fois\s+(?:que\s+)?|si\s+)(?:${ACCORD}|(?:je|j')\s*(?:(?:te|t'|l'|le|la|les|y|en|ai|aurai|suis|serai)\s*)*(?:di[st]|dirai|demande\p{L}*|donne\p{L}*|reli[st]|relu|lu|vu|valid\p{L}*|approuv\p{L}*|confirm\p{L}*|vérifi\p{L}*|regard\p{L}*|test\p{L}*|contrôl\p{L}*|ok|prête?|d'accord)${FIN})`

/** Ce qui ferme la phrase ou la borne dans le temps ; « bloque le push quand c'est rouge » décrit une règle. */
const CLOS = String.raw`(?=\s*(?:$|[,;:.!()\n]|(?:stp|svp|s'il|merci|et|mais|puis|sur|vers|main|master|maintenant|aujourd'hui|tout\s+de\s+suite|pour\s+(?:l'instant|l'heure|le\s+moment|cette|ce)|jusqu|ok|hein|d'accord|avant\s+${ACCORD}|sans\s+(?:${ACCORD}|m[e'])|(?:avant|sans|tant|le\s+temps)\s+que\s+je)${FIN}|(?:avant|sans|tant|le\s+temps)\s+que\s+j'))`
const PLUS_TARD = String.raw`(?:(?:pour\s+)?(?:plus\s+tard|une\s+autre\s+fois|après\s+coup|${JOUR}))${CLOS}`

/** Sa réponse est attendue : la lui demander, la lui montrer, la laisser faire. */
const A_MOI = String.raw`(?:demande[rz]?|redemande[rz]?|préviens|prévenez|avertis|avertissez|alerte|montre[rz]?|présente[rz]?|soumets|soumettez|propose[rz]?|consulte[rz]?|appelle|laisse[rz]?|attends|attendez|attendre|fais(?=[-\s]moi\s+(?:valider|relire|voir|signe|confirmer|approuver)))(?:-(?:le|la|les))?[-\s](?:moi|nous)${FIN}`
const DIS_MOI = String.raw`(?:dis|dites|écris|ping)(?:-(?:le|la))?[-\s](?:à\s+)?(?:moi|nous)${FIN}`
/** Un ordre d'attendre qui ne nomme personne : « demande avant de pousser », « attends lundi avant le push ». */
const ATTENTE_NUE = String.raw`(?:(?:attend(?:s|ez|re|es|iez)?|demande[zrs]?|redemande[zr]?|préviens|prévenez|avertis|consulte[zr]?|montre[zr]?|obtiens|obtenir|prends|prendre|wait|ask)(?:\s+(?:d'abord|toujours|bien|for|${JOUR}|${ACCORD}))*|(?:faut|faudra|exige|avec|sous\s+réserve\s+de)\s+(?:d'abord\s+)?(?:${ACCORD}))`
const ATTENTE_DITE = String.raw`(?:${ATTENTE_NUE}|(?:tu|il)\s+(?:me\s+)?(?:attends|demandes?|préviens|montres?|consultes?|avertis|dis|faut\s+${ACCORD})${FIN}|${JE_CONTROLE})`

const GESTE = String.raw`(?:${PRONOMS}${VERBE}|${ARTICLE}${NOM})`
const LE_NOM = `${ARTICLE}${NOM}`
const AVANT_LE_GESTE = String.raw`(?:avant|before)\s+(?:de\s+|d'|(?:que\s+|qu')(?:(?:tu|vous|on|ça|ce|cela|il|elle)\s+)?(?:ne\s+)?|you\s+)?(?:faire\s+)?${GESTE}`
const AVANT_PUIS = String.raw`${AVANT_LE_GESTE}${FIN}(?:\s+(?:quoi\s+que\s+ce\s+soit|(?:sur|vers|à)\s+[^\s,;:.!?()]+|en\s+ligne|main))?\s*,?\s*`
const JE_FAIS = String.raw`(?:vais\s+)?(?:m'(?:en\s+)?(?:occupe[r]?|occuperai|charge[r]?|chargerai)|me\s+charge(?:r|rai)?|gère|gérer|gèrerai|(?:le\s+)?(?:fais|faire|ferai))${FIN}`
/** « hors de question de pousser », « je refuse que ça parte sur main ». */
const QUE_CA_PARTE = String.raw`(?:de\s+|d'|pour\s+|(?:(?:pour|avec)\s+)?qu(?:e\s+|')(?:(?:tu|vous|on|ça|ce|cela)\s+)?(?:ne\s+)?)(?:faire\s+)?${GESTE}(?:\s+(?:ça|cela|tout))?${CLOS}`
/** « arrête de pousser à chaque fois » vise l'habitude ; « à chaque fois que c'est rouge » poserait une règle. */
const HABITUDE = String.raw`(?:à\s+chaque(?!\s+fois\s+qu)(?:\s+\p{L}+){1,2}?|tout\s+le\s+temps|sans\s+arrêt|automatiquement|tout\s+seul|en\s+boucle)${CLOS}`
const A_L_ENVOI = String.raw`(?:de\s+|d'|du\s+|des\s+|avec\s+|sur\s+|off\s+(?:on\s+)?)?(?:faire\s+)?${GESTE}`

/** Les familles de réserves, pour un texte dont les gestes sont marqués. */
export const RESERVES: readonly Reserve[] = [
  { motif: String.raw`${SON_CONTROLE}${MOTS(6)}\s+${AVANT_LE_GESTE}`, avant: 'personne' },
  {
    motif: String.raw`(?:${A_MOI}${MOTS(6)}|${DIS_MOI}|(?:ask|tell|show|check\s+with)\s+me${FIN}${MOTS(4)})\s+${AVANT_LE_GESTE}`,
    avant: 'a-moi'
  },
  // « attends que je relise pour pousser »
  {
    motif: String.raw`attend(?:s|ez|re|es)?\s+(?:bien\s+)?que\s+(?:je${FIN}|j'\p{L}+)${MOTS(6)}\s+pour\s+${GESTE}`,
    avant: 'personne'
  },
  { motif: String.raw`${ATTENTE_NUE}\s+(?:${AVANT_LE_GESTE}|pour\s+${GESTE})`, avant: 'reserve' },
  {
    motif: String.raw`${AVANT_PUIS}(?:${ATTENTE_DITE}|${A_MOI}|${DIS_MOI}${CLOS})`,
    avant: 'reserve'
  },
  // « demande-moi la permission de pousser », « je valide d'abord, ensuite tu pousses »
  {
    motif: String.raw`(?:attends|attendez|demande[zr]?|obtiens)(?:[-\s]moi)?\s+${ACCORD}\s+(?:de\s+|d')${GESTE}`,
    avant: 'reserve'
  },
  {
    motif: String.raw`${JE_CONTROLE}${MOTS(4)}\s*,?\s*(?:et|puis|ensuite|après)\s+(?:ensuite\s+|après\s+)?(?:(?:je|tu)\s+)?${PRONOMS}${VERBE}`,
    avant: 'reserve'
  },
  // « pousse seulement après mon accord », « tu pousseras quand je te le dirai », « pousse demain »
  {
    motif: String.raw`(?:${VERBE}|(?:tu|on|vous)\s+${PRONOMS}${FUTUR}(?:as|a|ez)${FIN})(?:\s+(?:tout|ça|(?:le|les|ce|ces|tes)\s+\p{L}+))?${VERS_OU}\s+(?:(?:seulement|uniquement)\s+)?(?:${DEPART}|${PLUS_TARD})`,
    avant: 'ordre'
  },
  {
    motif: String.raw`(?:tu|on|vous)\s+(?:peu(?:x|t)|pouvez|pourr(?:as?|ez))\s+${PRONOMS}${VERBE}${VERS_OU}\s+(?:(?:seulement|uniquement)\s+)?(?:${DEPART}|${PLUS_TARD})`,
    avant: 'reserve'
  },
  {
    motif: String.raw`je\s+(?:te\s+)?(?:(?:le\s+)?dirai|préviendrai|ferai\s+signe)\s+quand\s+(?:tu\s+(?:peux|pourras)\s+)?${PRONOMS}${VERBE}`,
    avant: 'reserve'
  },
  // « arrête de pousser », « stop les push », « mets la publication en pause », « plus de push »
  {
    motif: String.raw`(?:arrête[rsz]?|stop(?:pe[rsz]?)?|cesse[rsz]?|suspend(?:s|re|ez)?|bloque[rsz]?|gèle[rsz]?|désactive[rsz]?|coupe[rsz]?|retiens|retenez|reporte[rsz]?|repousse[rsz]?|laisse[rz]?\s+tomber|oublie[rz]?|zappe[rz]?|hold|pause)\s+(?:(?:tout\s+de\s+suite|immédiatement|maintenant)\s+)?${A_L_ENVOI}(?:\s+auto(?:matique)?s?)?${CLOS}`,
    avant: 'ordre'
  },
  {
    motif: String.raw`(?:arrête[rsz]?|stop|cesse[rsz]?)\s+(?:de\s+|d')${PRONOMS}${VERBE}\s+${HABITUDE}`,
    avant: 'ordre'
  },
  // « arrête-toi avant le push », « tu t'arrêtes juste avant de pousser »
  {
    motif: String.raw`(?:arrête[rsz]?|stop)(?:[-\s](?:toi|vous|là))?\s+(?:juste\s+)?${AVANT_LE_GESTE}${CLOS}`,
    avant: 'reserve'
  },
  // « le push c'est non », « hors de question de pousser », « je refuse que tu pousses »
  {
    motif: String.raw`(?:${LE_NOM}\s*,?\s*c'est\s+(?:non|hors\s+de\s+question)|(?:c'est\s+non\s+pour|non\s+(?:à|aux?))\s+${LE_NOM})${CLOS}`,
    avant: 'ordre'
  },
  {
    motif: String.raw`(?:(?:c'est|il\s+est)\s+)?(?:hors\s+de|pas)\s+question\s+${QUE_CA_PARTE}`,
    avant: 'ordre'
  },
  // « fais le commit mais pas le push », « ne lance pas la publication »
  {
    motif: String.raw`(?:ne\s+(?:fai(?:s|tes|re)|lance[rsz]?|déclenche[rsz]?)\s+)?pas\s+(?:(?:les?|la)\s+|l')${NOM}(?:\s+${JOUR})?${CLOS}`,
    avant: 'ordre'
  },
  // « termine sans la pousser » ; le verbe seul : « la liste sans les commits » parle d'affichage.
  { motif: String.raw`sans\s+(?:les?\s+|la\s+|l')${MARQUES.verbe}+${CLOS}`, avant: 'sans-constat' },
  { motif: String.raw`met(?:s|tez|tre)\s+${LE_NOM}\s+en\s+(?:pause|attente)`, avant: 'ordre' },
  { motif: String.raw`${LE_NOM}\s+(?:suspendue?s?|gelée?s?|en\s+pause)${CLOS}`, avant: 'ordre' },
  {
    motif: String.raw`(?:(?:(?:ce\s+n'|c'|il\s+(?:n')?)est\s+)?(?:inutile|pas\s+(?:la\s+peine|nécessaire|utile))|ça\s+(?:ne\s+)?sert\s+à\s+rien|plus|jamais)\s+(?:(?:aucun|jamais)\s+)?${A_L_ENVOI}${CLOS}`,
    avant: 'ordre'
  },
  {
    motif: String.raw`(?:ne\s+)?(?:t'occupe|vous\s+occupez|touche[sz]?)\s+(?:surtout\s+)?pas\s+(?:du\s+|des\s+|de\s+|aux?\s+|à\s+)${LE_NOM}${CLOS}`,
    avant: 'ordre'
  },
  // « je m'occupe du push », « c'est moi qui pousse », « je pousserai », « je vais pousser », « je pousse demain »
  { motif: String.raw`je\s+${JE_FAIS}\s+(?:de\s+|d'|du\s+|des\s+)?${GESTE}`, avant: 'reserve' },
  { motif: String.raw`${LE_NOM}\s*,?\s*(?:c'est\s+moi|je\s+${JE_FAIS})`, avant: 'reserve' },
  {
    motif: String.raw`c'est\s+moi\s+qui\s+(?:${PRONOMS}(?:${VERBE}|${FUTUR}ai${FIN})|${JE_FAIS}\s+(?:de\s+|d'|du\s+|des\s+)?${GESTE})`,
    avant: 'reserve'
  },
  {
    motif: String.raw`je\s+(?:${PRONOMS}${FUTUR}ai${FIN}|vais\s+${PRONOMS}${VERBE}|${PRONOMS}${VERBE}\s+(?:moi[-\s]même|(?:derrière|après|ensuite)${CLOS}|${PLUS_TARD}))`,
    avant: 'reserve'
  },
  {
    motif: String.raw`laisse[rz]?[-\s]moi\s+(?:(?:faire|gérer)\s+)?(?:m'occuper\s+(?:du\s+|des\s+|de\s+))?${GESTE}`,
    avant: 'a-moi'
  },
  {
    motif: String.raw`(?<!(?:faut|veux|voudrais)\s+)${LE_NOM}\s*,?\s*(?:(?:on\s+(?:verra|fera)(?:\s+ça)?|ce\s+sera|c'est)\s+)?(?:attendra|attendront|peu(?:t|vent)\s+attendre|${PLUS_TARD})`,
    avant: 'ordre'
  }
]

const TRAVAIL = String.raw`(?:tout(?:\s+(?:ça|cela|le\s+travail))?|ça|cela|(?:le|ce|ton|mon)\s+(?:tout|travail|code|commit|correctif)|(?:tous\s+)?(?:les|ces|tes|mes)\s+(?:commits?|changements?|modifs?|modifications?|corrections?|correctifs?)|(?:la|cette|ta|ma)\s+(?:branche|correction|modif|modification))`
/** « en local », dit aussi par le lieu : « laisse tout sur mon poste ». */
const SUR_PLACE = String.raw`(?:en\s+local|sur\s+(?:ma|mon|ta|ton|la|le)\s+(?:machine|poste|pc|ordi(?:nateur)?)|chez\s+(?:moi|toi))`
const SEULEMENT = String.raw`(?:uniquement|seulement|juste|strictement|mais)`

/** « Garde tout en local » : le travail reste sur le poste, il entre toujours dans la branche locale. */
export const GARDE_EN_LOCAL: readonly Reserve[] = [
  {
    motif: String.raw`(?:(?:garde[rz]?|laisse[rz]?|conserve[rz]?)(?:\s+${TRAVAIL}|[-\s](?:les?|la))?|reste[rz]?)\s+(?:${SEULEMENT}\s+)?${SUR_PLACE}${CLOS}`,
    avant: 'ordre'
  },
  {
    motif: String.raw`en\s+(?:gardant|laissant|conservant)\s+${TRAVAIL}\s+(?:${SEULEMENT}\s+)?${SUR_PLACE}${CLOS}`,
    avant: 'sans-constat'
  },
  // « je veux que ça reste en local », « tout doit rester en local ». Au présent seul, c'est un constat : l'app
  // elle-même écrit « Le travail reste en local » quand elle refuse un envoi, et ce message se recolle.
  {
    motif: String.raw`(?:(?:(?:je|il)\s+)?(?:veux|voudrais|préfère|faut|faudrait)\s+(?:bien\s+)?qu(?:e\s+|')${TRAVAIL}\s+reste(?:nt)?|${TRAVAIL}\s+(?:restera|resteront|doi(?:t|vent)\s+rester)|${TRAVAIL}\s+reste(?:nt)?(?=\s+en\s+local\s+(?:stp|svp|pour\s+(?:l'instant|le\s+moment))))\s+(?:${SEULEMENT}\s+)?${SUR_PLACE}${CLOS}`,
    avant: 'reserve'
  },
  {
    motif: String.raw`(?:(?:${TRAVAIL}|commit(?:e[rsz]?)?(?:\s+${TRAVAIL})?)\s+)?(?:(?:en\s+)?local\s+${SEULEMENT}|${SEULEMENT}\s+en\s+local)${CLOS}`,
    avant: 'ordre'
  },
  { motif: String.raw`keep\s+(?:it|this|that|everything|all)\s+local${CLOS}`, avant: 'ordre' },
  // « rien ne part sans mon accord » : le départ vise tout, aucun geste n'est nommé.
  {
    motif: String.raw`rien\s+ne\s+(?:(?:doit|devra)\s+)?(?:part|parte|partir|sort|sorte|sortir)\s+(?:sans|avant)\s+${ACCORD}`,
    avant: 'reserve'
  }
]
