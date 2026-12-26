/**
 * CONTRAT de la vue « Toutes les conversations » de l'Observatory : ce que le lecteur en fil séparé
 * (`src/main/activity/timeline-worker.ts`) envoie à l'écran. Rien d'autre que le nécessaire pour
 * dessiner une barre : les traces complètes pèsent cent fois plus.
 */

export type FamilleDAction =
  | 'demande'
  | 'geste'
  | 'outil'
  | 'agent'
  | 'reponse'
  | 'controle'
  /** Erreur, arrêt ou nouvel essai : ce qui n'appartient à aucune des familles ci-dessus. */
  | 'incident'

export type EtatDAction = 'ok' | 'refus' | 'echec'

export interface ActionDeTimeline {
  /** Stable d'une lecture à l'autre : une action complétée remplace sa version précédente. */
  cle: string
  /** Événement de la trace à ouvrir au clic. */
  eventId: string
  tourId: string
  famille: FamilleDAction
  debut: number
  fin: number
  /** La trace porte un départ, mais aucune fin. */
  ouverte?: true
  etat: EtatDAction
  resume: string
  /** Outils lancés par un agent : la trace n'écrit pas leur heure de départ, ils suivent sa barre. */
  outils?: number
  outilsEnEchec?: number
  /** Le juge n'écrit pas ses outils dans la trace : « 0 outil » serait faux. */
  outilsNonTraces?: true
}

export interface TourDeTimeline {
  id: string
  debut: number
  fin: number
}

/** Où l'écran en est pour un fil. `generation` change quand le fichier de trace a été remplacé. */
export interface VersionDeFil {
  generation: number
  rang: number
}

export interface PaquetDeFil {
  id: string
  version: VersionDeFil
  /** Vrai : remplace tout ce que l'écran avait de ce fil. Faux : seulement ce qui a changé. */
  complet: boolean
  actions: ActionDeTimeline[]
  tours: TourDeTimeline[]
  /** Lignes de trace illisibles, comptées et sautées. */
  illisibles: number
}

export interface DemandeDeTimeline {
  debut: number
  fin: number
  connus: Record<string, VersionDeFil>
  /** Fils encore à lire, rendus par la page précédente ; absent = nouvelle passe. */
  reste?: string[]
}

export interface PageDeTimeline {
  fils: PaquetDeFil[]
  erreurs: Array<{ id: string; message: string }>
  reste: string[]
  /** Première page seulement : tous les fils qui ont une trace (un absent a été supprimé). */
  presents?: string[]
}

/** Un échec se lit au type OU au statut : la même règle sert le filtre « Erreurs » de l'Observatory. */
export function estUnEchecDeTrace(type: string, statut: string | undefined): boolean {
  if (type === 'error' || type === 'cancellation') return true
  const s = (statut ?? '').toLowerCase()
  return s === 'error' || s === 'failed' || s === 'failure' || s === 'denied'
}
