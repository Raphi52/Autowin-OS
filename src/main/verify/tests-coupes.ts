import { sansSequencesAnsi } from '../../shared/ansi'
import type { VerificationAvantPublication } from '../runs/run-autoclose'

/** Une ligne de vitest qui nomme un fichier de test en échec : `❯ a.test.ts (3 tests | 1 failed)` ou `FAIL a.test.ts`. */
const FICHIER_EN_ECHEC =
  /(?:\bFAIL\b.*?\s|❯\s+(?=.*\|\s*\d+ failed))(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\b/u

/**
 * Le verdict d'une suite COUPÉE au plafond de temps. Sans test nommé en échec, rien n'a été jugé : un poste
 * saturé n'accuse pas le code. « Non vérifié » n'entre jamais dans la base, mais suit la reprise automatique,
 * bornée, là où un rouge attendait une correction que personne ne pouvait faire. La sortie partielle peut
 * seulement confirmer un rouge, jamais un vert.
 */
export function verdictDUneCoupure(commande: string, sortie = ''): VerificationAvantPublication {
  const testsEnEchec = [
    ...new Set(
      sansSequencesAnsi(sortie)
        .split(/[\r\n]+/)
        .flatMap((ligne) => FICHIER_EN_ECHEC.exec(ligne)?.[1] ?? [])
        .map((chemin) => chemin.replaceAll('\\', '/'))
    )
  ]
  if (testsEnEchec.length)
    return {
      statut: 'echec',
      commande,
      detail: `${testsEnEchec.length} fichier(s) de test en échec avant la coupure au plafond de temps`,
      testsEnEchec
    }
  return {
    statut: 'non-verifie',
    raison: `tests coupés par le temps, aucun test en échec (${commande})`
  }
}
