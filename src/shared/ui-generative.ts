/**
 * UI GÉNÉRATIVE — le contrat entre la vue « UI générative » et le processus principal.
 *
 * Chaque page de la vue est un composant React écrit par un modèle à la demande : l'utilisateur tape
 * ce qu'il veut voir, le modèle écrit la page, et un clic sur un lien de cette page demande la page
 * suivante. La vue envoie la demande, le chemin déjà parcouru et le code de la page d'où part le
 * clic ; le processus principal relaie la réponse du modèle MORCEAU par morceau (la vue affiche la
 * page pendant qu'elle s'écrit), puis rend le code complet, ou une erreur nommée.
 */

export const CANAUX_UI_GENERATIVE = {
  generer: 'ui-generative:generer',
  /** Processus principal -> vue : un morceau de la réponse du modèle, `MorceauUiGenerative`. */
  morceau: 'ui-generative:morceau'
} as const

/** Une demande tapée ou le libellé d'un lien cliqué : une phrase, pas un document. */
export const DEMANDE_UI_MAX = 4_000
/** Le chemin parcouru : les dernières demandes suffisent à situer le clic. */
export const CHEMIN_UI_MAX = 12
/** La page d'où part le clic, rendue au modèle pour qu'il sache de quoi parle « voir le détail ». */
export const PAGE_PRECEDENTE_MAX = 60_000
/** L'identifiant d'une génération, choisi par la vue pour reconnaître ses morceaux. */
export const ID_GENERATION_MOTIF = /^[\w-]{1,64}$/u

export interface DemandeUiGenerative {
  /** Identifiant de cette génération : il revient dans chaque morceau relayé. */
  id: string
  /** Ce que l'utilisateur veut voir : sa saisie, ou le libellé du lien cliqué. */
  demande: string
  /** Les demandes des pages précédentes, de la plus ancienne à la plus récente. */
  chemin?: string[]
  /** Le code React de la page affichée au moment du clic. Absent pour une première page. */
  pagePrecedente?: string
}

/** Un morceau de la réponse du modèle, dans l'ordre d'arrivée. */
export interface MorceauUiGenerative {
  id: string
  texte: string
}

export type IssueUiGenerative =
  { ok: true; code: string; modele: string } | { ok: false; erreur: string }

/**
 * Le code React d'une réponse du modèle, même INACHEVÉE : le contenu du bloc ```jsx, gardé jusqu'à ce
 * qui est arrivé s'il n'est pas encore fermé. Tant que le bloc n'est pas ouvert, rien (le modèle
 * n'a encore rien écrit de la page) ; une réponse complète sans bloc est prise telle quelle.
 */
export function extraireCode(texte: string, complet = true): string {
  const bloc = /```[\w-]*[^\n]*\n([\s\S]*?)(?:```|$)/u.exec(texte)
  if (bloc) return (bloc[1] ?? '').trim()
  return complet ? texte.trim() : ''
}

/** L'API exposée par le preload à l'interface (`window.api.uiGenerative`). */
export interface ApiUiGenerative {
  generer(demande: DemandeUiGenerative): Promise<IssueUiGenerative>
  /** S'abonne aux morceaux des générations en cours ; rend la fonction qui désabonne. */
  surMorceau(ecouteur: (morceau: MorceauUiGenerative) => void): () => void
}
