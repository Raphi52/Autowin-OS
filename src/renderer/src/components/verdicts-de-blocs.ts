/**
 * LE DERNIER VERDICT DE CHAQUE BLOC DE TESTS, gardé d'une ouverture à l'autre : lancer les blocs un par
 * un n'a d'intérêt que si l'on voit lesquels sont déjà passés.
 */
export interface VerdictDeBloc {
  ok: boolean
  passes: number
  echecs: number
  /** Horodatage de la fin du lancement. */
  quand: number
}

/** Projet → bloc → verdict. */
export type VerdictsParProjet = Record<string, Record<string, VerdictDeBloc>>

const CLE = 'autowin.tests.blocs'

/** Vert seulement si le harnais sort à 0 ET a joué au moins un test : un bloc vide n'est pas un vert. */
export function verdictDuBloc(
  r: {
    exitCode: number | null
    totals: { passed: number; failed: number }
    report: { invalid?: string }
  },
  quand: number
): VerdictDeBloc {
  return {
    ok: r.exitCode === 0 && !r.report.invalid && r.totals.failed === 0 && r.totals.passed > 0,
    passes: r.totals.passed,
    echecs: r.totals.failed,
    quand
  }
}

export function lireVerdicts(): VerdictsParProjet {
  try {
    const lu = JSON.parse(window.localStorage.getItem(CLE) ?? '{}') as VerdictsParProjet
    return lu && typeof lu === 'object' ? lu : {}
  } catch {
    return {}
  }
}

export function ecrireVerdicts(verdicts: VerdictsParProjet): void {
  try {
    window.localStorage.setItem(CLE, JSON.stringify(verdicts))
  } catch {
    // Stockage indisponible : la mémoire est un confort, jamais un verdict.
  }
}
