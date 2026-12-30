import { sansPrecisionDeTache } from './lecture-retenue'

/**
 * UNE RELANCE SANS OBJET — « reprend », « go », « lancer terrain. » : le message ne nomme pas ce
 * qu'il faut faire, il renvoie au sujet discute juste avant.
 *
 * DEFAUT MESURE le 2026-10-14. `orchestrate` (commands.ts) prend le dernier message de
 * l'utilisateur comme objectif du run, et n'y ajoutait la cible du pilote que pour une liste codee
 * en dur : « vas-y », « go », « fais ça », « finis ça ». Or les saisies reelles
 * (saisies-utilisateur.jsonl) comptent « reprend » 90 fois, « reprendre » 9, « vazy » 9,
 * « finis » 5, « lance le », « relance le » et « lancer terrain. » 3 fois chacun. Resultat : 30
 * RUN.md avaient pour objectif « reprend » et 23 « lancer terrain. », sans un mot du sujet — et le
 * dossier « reprend-… » faisait rouvrir un run ouvert d'un AUTRE sujet, puisque la reutilisation
 * apparie sur le texte de la tache (`reuseOrCreateConvRun`).
 *
 * LE SENS DE L'ERREUR TOLEREE. Une relance reconnue ne PERD rien : l'appelant garde le message tel
 * quel et lui AJOUTE la cible du pilote. Un faux positif coute une ligne de contexte en trop, un
 * faux negatif coute la cible. Les motifs restent pourtant ANCRES des deux cotes : un message qui
 * nomme son objet (« reprends le decoupage de index.ts », « lance le terrain sur arena-audit »,
 * « ok pardon reprend : ajouter /ingest ») n'est pas une relance et reste seul maitre du run.
 */

/**
 * Le marqueur qui separe la relance de la cible du pilote dans l'objectif du run :
 * `<relance>\n\nCIBLE CONTEXTUALISEE : <cible>` (commands.ts). `slugify` (conv-runs.ts) le retire
 * du nom de dossier — d'ou la constante unique : un marqueur renomme d'un seul cote reviendrait
 * dans les libelles sans qu'aucun test ne le voie.
 */
export const MARQUEUR_CIBLE_CONTEXTUALISEE = 'CIBLE CONTEXTUALISEE :'

/** Les mots qui acceptent ou relancent sans rien nommer. Compares sur la forme repliee. */
const MOT_DE_RELANCE =
  "(?:go|ok|okay|oki|oui|ouais|yes|vas[- ]?y|vazy|continue[sz]?|continuer|poursuis|poursuivre|reprends?|reprendre|recommence|relance[rz]?|fai[st][- ](?:le|la|ca|tout)|d'?accord|dac|c'?est parti|on y va|allez|finis?|finir)"

/** Ce qui s'ajoute a une relance sans lui donner d'objet (« reprend pardon », « ok go stp »). */
const REMPLISSAGE = '(?:pardon|stp|svp|merci|alors|bon|bah|ben|maintenant|donc|please)'

const SEPARATEUR = '[\\s,]+'

const MOTIFS: readonly RegExp[] = [
  // Un ou plusieurs mots de relance, eventuellement accompagnes de remplissage.
  new RegExp(
    `^(?:${REMPLISSAGE}${SEPARATEUR})*${MOT_DE_RELANCE}(?:${SEPARATEUR}(?:${MOT_DE_RELANCE}|${REMPLISSAGE}))*$`
  ),
  // « lance le », « relance la suite », « lancer terrain », « lancer la phase suivante » : une
  // phase ou un pronom, jamais un objet.
  /^(?:re)?lance[rz]?(?:\s+(?:le|la|l'|ca|ceci|cela))?(?:\s*(?:(?:la\s+)?(?:phase|etape)\s+)?(?:\/?(?:scout|frame|cadrage|terrain|build|clean|judge|juge)|suivante|suite))?$/,
  // Les formules vagues reconnues avant 2026-10-14 : « fais un truc parfait »…
  /^(?:(?:fais|fait)\s+)?(?:ca|ceci|cela|un truc|le truc)(?:\s+(?:bien|parfait|parfaitement))?$/,
  /^fais ce qu'il faut pour que (?:ca|ceci|cela)(?: se)? fasse (?:ca|ceci|cela) la prochaine fois$/,
  /^finis? (?:ca|ceci|cela)(?: une bonne fois pour toutes)?$/,
  // La suite que propose l'arret d'un run (orchestration-outcome.ts) : « reprendre le travail
  // arrete — corriger la cause nommee ci-dessus, puis relancer la meme demande ». Elle renvoie a
  // un sujet qu'elle ne nomme pas.
  /^reprend(?:re|s)? le travail arrete\b.*\b(?:ci-dessus|meme demande)\b/
]

/** Forme repliee : sans accents, en minuscules, apostrophes unifiees, ponctuation finale retiree. */
function replier(texte: string): string {
  return texte
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’ʼ]/gu, "'")
    .replace(/\s+/g, ' ')
    .replace(/^[\s>*•\-–—]+/u, '')
    .replace(/[\s.!?…;:]+$/u, '')
    .trim()
}

/** Vrai si le message relance sans nommer son objet : la cible doit venir du contexte. */
export function estRelanceSansObjet(texte: string): boolean {
  const replie = replier(texte)
  if (!replie) return false
  return MOTIFS.some((motif) => motif.test(replie))
}

/** Le geste d'un renvoi global. « supprime » ou « envoie » n'y sont pas : ils disent quoi faire. */
const GESTE_DU_RENVOI =
  /^(?:enchaine[rsz]?|(?:re)?lance[rsz]?|fais|fait|faire|demarre[rsz]?|execute[rsz]?|termine[rsz]?|finis?|finir|continue[rsz]?|reprends?|reprendre)$/

/** Les mots d'un renvoi qui ne nomment aucun objet. Un seul mot hors d'ici, et l'objet est nommé. */
const MOT_SANS_OBJET =
  /^(?:tout|toute|tous|toutes|ca|cela|ceci|le|la|les|l|un|une|d|de|du|en|dans|et|a|au|seul|seule|meme|fois|coup|lots?|suite|reste|etapes?|apres|ensuite|puis|maintenant|direct|directement|moi|go|ok|okay|oui|ouais|ouai|allez|pardon|stp|svp|merci|alors|bon|bah|ben|donc)$/

/**
 * Vrai si le message ne nomme pas ce qu'un run doit faire : une relance (« go ») ou un RENVOI GLOBAL
 * à ce qui vient d'être discuté (« enchaine tout dans un lot », « lance le lot apres »).
 *
 * Mesuré le 2026-12-30 : le run lancé sur « enchaine tout dans un lot » n'a reçu que ces mots, sans
 * les décisions du fil. Le vocabulaire est FERMÉ : une liste de phrases ratait la suivante. La
 * compréhension annoncée, que le chat colle à la tâche, est écartée avant le test.
 *
 * Distinct d'`estRelanceSansObjet`, qui fait aussi pointer « go » vers la SEULE recommandation du
 * fil (relance-sans-cible.ts) : « enchaine tout » demande davantage que cette ligne.
 */
export function neNommePasSonObjet(tache: string): boolean {
  const message = sansPrecisionDeTache(tache)
  if (estRelanceSansObjet(message)) return true
  const mots = replier(message)
    .split(/[\s,']+/)
    .filter(Boolean)
  return (
    mots.some((mot) => GESTE_DU_RENVOI.test(mot)) &&
    mots.every((mot) => GESTE_DU_RENVOI.test(mot) || MOT_SANS_OBJET.test(mot))
  )
}

/**
 * La tâche que porte un objectif enveloppé `<relance>\n\nCIBLE CONTEXTUALISEE : <cible>`
 * (commands.ts) ; `undefined` si l'objectif n'en est pas un.
 *
 * Le texte avant le marqueur ne doit pas nommer d'objet : seul un tel message est enveloppé,
 * et un message qui nomme son objet reste seul maître du run même s'il cite le marqueur.
 * Sert à la recherche du point de reprise (`pickResumeForTask`) : « REPREND » comparé en entier ne
 * retrouvait jamais la tâche qu'il porte (2026-10-21 — run complet repayé, ~36 $).
 */
export function cibleDUneRelance(objectif: string): string | undefined {
  const separateur = `\n\n${MARQUEUR_CIBLE_CONTEXTUALISEE}`
  const rang = objectif.indexOf(separateur)
  if (rang <= 0 || !neNommePasSonObjet(objectif.slice(0, rang))) return undefined
  return objectif.slice(rang + separateur.length).trim() || undefined
}
