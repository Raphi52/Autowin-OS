/**
 * LA LIGNE DE BESOIN — `AUTOWIN_BESOIN_V1` (carte des besoins, lot 2, 2026-10-22).
 *
 * Demande : « une ligne invisible AUTOWIN_BESOIN_V1 que l'agent écrit pour dire si un message est un
 * nouveau besoin ou la suite d'un besoin existant ». Le modèle a le contexte du fil chargé au moment
 * où il répond : c'est le seul instant où ce lien coûte zéro appel de plus. Même canal que
 * `AUTOWIN_PROMPT_V1` : une ligne, un marqueur, retirée de l'affichage.
 *
 * Le modèle dit DE QUEL besoin il s'agit, jamais S'IL EST FINI : l'état d'une demande reste celui des
 * preuves (carte du fil). Sinon la carte deviendrait une liste de faux verts déclarés.
 *
 * Formes lues :
 *   AUTOWIN_BESOIN_V1: nouveau          — changement ou livrable pas encore demandé
 *   AUTOWIN_BESOIN_V1: suite            — poursuit la demande précédente de CE fil
 *   AUTOWIN_BESOIN_V1: suite — reprend la demande d'un AUTRE fil
 *   AUTOWIN_BESOIN_V1: aucun            — question, avis, conversation : pas un besoin
 * Chacune accepte un suffixe, « · envoi interdit » ou « · commit interdit » : l'utilisateur refuse que
 * son travail parte. Les règles de mots (`git/interdiction-d-envoi.ts`) ne connaissent pas toutes les façons
 * de le dire ; le modèle, lui, a compris la phrase. Ce suffixe ne décrit pas le besoin : seul
 * `interdictionDeclaree` le rend, pour que la carte et les fiches gardent la même donnée.
 * FAIL-OPEN : une ligne absente ou illisible ne range rien, elle ne casse rien.
 */

import { suivreBlocsDeCode } from './bloc-de-code'

export const MARQUEUR_BESOIN = 'AUTOWIN_BESOIN_V1:'

export type NatureDuBesoin = 'nouveau' | 'suite' | 'aucun'

export interface LigneBesoin {
  nature: NatureDuBesoin
  /** Le fil dont la demande est reprise (`suite conv-NNN`) ; absent = le fil courant. */
  de?: string
}

const SAUT = String.fromCharCode(10)

/** Début de ligne technique : borne une rubrique de clôture comme `AUTOWIN_PROMPT_V1`. */
export const DEBUT_LIGNE_BESOIN = /^\s*AUTOWIN_BESOIN_V1\s*:/u

/** Un préfixe du marqueur suffit à masquer la ligne pendant le streaming, caractère par caractère. */
const PREFIXES_PARTIELS = Array.from({ length: MARQUEUR_BESOIN.length }, (_, index) =>
  MARQUEUR_BESOIN.slice(0, index + 1)
)

const VALEUR = /^(nouveau|suite|aucun)(?:\s+(?:de\s+)?(conv-\d+))?\s*[.!]?$/iu

/** Ce que l'utilisateur refuse : tout commit, ou seulement l'envoi vers le distant. */
export type InterdictionDeclaree = 'commit' | 'envoi'

const SUFFIXE = /(?:\s*[·•—–-]\s*(?:envoi|commit)\s+interdit)+\s*[.!]?$/iu

interface LigneLue {
  besoin: LigneBesoin
  interdit?: InterdictionDeclaree
}

/** Lit la valeur d'UNE ligne (sans bloc de code) ; `null` si ce n'est pas une ligne de besoin lisible. */
function lireUneLigne(ligne: string): LigneLue | null {
  const nu = ligne.trim().replace(/\*\*/g, '').replace(/`/g, '')
  if (!nu.startsWith(MARQUEUR_BESOIN)) return null
  const valeur = nu.slice(MARQUEUR_BESOIN.length).trim()
  const suffixe = SUFFIXE.exec(valeur)?.[0] ?? ''
  const m = VALEUR.exec(valeur.slice(0, valeur.length - suffixe.length))
  if (!m) return null
  const nature = m[1].toLowerCase() as NatureDuBesoin
  // « nouveau conv-12 » ou « aucun conv-12 » n'ont pas de sens : la référence n'accompagne que `suite`.
  if (m[2] && nature !== 'suite') return null
  const besoin = m[2] ? { nature, de: m[2].toLowerCase() } : { nature }
  if (!suffixe) return { besoin }
  return { besoin, interdit: /commit/iu.test(suffixe) ? 'commit' : 'envoi' }
}

/** Les lignes de besoin lisibles. Un exemple du format cité dans un bloc de code n'en est pas une. */
function lignesLues(texte: string | undefined | null): (LigneLue & { ligne: string })[] {
  if (!texte?.includes(MARQUEUR_BESOIN)) return []
  const bloc = suivreBlocsDeCode()
  return texte.split(SAUT).flatMap((ligne) => {
    if (bloc.delimiteur(ligne) || bloc.dansUnBloc) return []
    const lue = lireUneLigne(ligne)
    return lue ? [{ ...lue, ligne }] : []
  })
}

/** La ligne de besoin de la réponse, hors bloc de code. Plusieurs lignes : la DERNIÈRE lisible gagne. */
export function lireLigneBesoin(texte: string | undefined | null): LigneBesoin | null {
  return lignesLues(texte).at(-1)?.besoin ?? null
}

/** Entre deux interdictions, la plus large : qui refuse le commit refuse aussi l'envoi. */
export function laPlusLarge(
  ...interdits: readonly (InterdictionDeclaree | undefined)[]
): InterdictionDeclaree | undefined {
  return interdits.includes('commit') ? 'commit' : interdits.find(Boolean)
}

/**
 * Le refus d'envoyer que cette réponse déclare. Contrairement à la nature, la dernière ligne ne gagne pas :
 * une ligne sans suffixe ne lève rien. Quatre espaces en tête font un bloc de code, donc une citation.
 */
export function interdictionDeclaree(
  texte: string | undefined | null
): InterdictionDeclaree | undefined {
  return laPlusLarge(
    ...lignesLues(texte).map(({ ligne, interdit }) =>
      /^(?: {4}|\t)/u.test(ligne) ? undefined : interdit
    )
  )
}

/**
 * Vrai si la ligne (déjà hors bloc de code) doit disparaître de l'affichage : la ligne complète, même
 * mal formée, ou un préfixe du marqueur en cours de streaming.
 */
export function estLigneBesoinAMasquer(ligneNue: string): boolean {
  return (
    ligneNue.replace(/`/g, '').startsWith(MARQUEUR_BESOIN) || PREFIXES_PARTIELS.includes(ligneNue)
  )
}
