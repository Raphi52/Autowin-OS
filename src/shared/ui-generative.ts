/**
 * UI GÉNÉRATIVE — le contrat entre la vue « UI générative » et le processus principal.
 *
 * Chaque page de la vue est écrite par un modèle à la demande : l'utilisateur tape ce qu'il veut
 * voir, le modèle rend UNE page HTML, et un clic sur un lien de cette page demande la page suivante.
 * La vue envoie la demande, le chemin déjà parcouru et la page d'où part le clic ; le processus
 * principal rend la page, ou une erreur nommée.
 */

export const CANAUX_UI_GENERATIVE = {
  generer: 'ui-generative:generer'
} as const

/** Une demande tapée ou le libellé d'un lien cliqué : une phrase, pas un document. */
export const DEMANDE_UI_MAX = 4_000
/** Le chemin parcouru : les dernières demandes suffisent à situer le clic. */
export const CHEMIN_UI_MAX = 12
/** La page d'où part le clic, rendue au modèle pour qu'il sache de quoi parle « voir le détail ». */
export const PAGE_PRECEDENTE_MAX = 60_000

export interface DemandeUiGenerative {
  /** Ce que l'utilisateur veut voir : sa saisie, ou le libellé du lien cliqué. */
  demande: string
  /** Les demandes des pages précédentes, de la plus ancienne à la plus récente. */
  chemin?: string[]
  /** Le HTML de la page affichée au moment du clic. Absent pour une première page. */
  pagePrecedente?: string
}

export type IssueUiGenerative =
  { ok: true; html: string; modele: string } | { ok: false; erreur: string }

/** L'API exposée par le preload à l'interface (`window.api.uiGenerative`). */
export interface ApiUiGenerative {
  generer(demande: DemandeUiGenerative): Promise<IssueUiGenerative>
}
