/**
 * L'HISTORIQUE LOCAL D'UN DOSSIER SANS GIT : ce que l'écran et le processus principal se disent.
 * Voir `src/main/git/historique-local.ts` pour la création.
 */
export type RaisonDExclusion =
  'secret' | 'trop-gros' | 'depot-imbrique' | 'dependances' | 'illisible'

export interface ExclusionDeLHistorique {
  /** Relatif au dossier, séparateur `/`. */
  chemin: string
  raison: RaisonDExclusion
}

export interface HistoriqueLocalCree {
  dossier: string
  /** Un historique existait déjà : rien n'a été créé ni enregistré. */
  dejaLa: boolean
  fichiers: number
  exclus: ExclusionDeLHistorique[]
}

/** Le dossier du fil, et s'il lui manque un historique (il n'est dans aucun dépôt git). */
export interface EtatHistoriqueLocal {
  dossier: string
  manquant: boolean
}

/** Le lancement a été refusé faute de copie possible : seul refus où créer l'historique peut servir. */
export function refusFauteDHistorique(donnee: unknown): boolean {
  return typeof donnee === 'string' && /^\s*(?:Error:\s*)?Isolation bloquée\s*:/i.test(donnee)
}
