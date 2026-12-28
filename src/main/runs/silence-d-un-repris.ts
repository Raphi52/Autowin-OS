import type { SilenceDuModele } from '../attentes/relancer-modele'
import { arreterLeRelaisDuJournal } from './arret-du-relais'
import { survivableExitCodeAsync, writeSurvivableExit } from './stdout-journal'

/**
 * UN APPEL REPRIS APRÈS UN REDÉMARRAGE NE RÉPOND PLUS : son programme s'arrête, et ce qui l'attend le sait.
 *
 * L'app n'a plus son processus : elle le retrouve par son journal. Une réponse déjà écrite reçoit le reçu
 * de sortie que le programme n'a pas laissé, et la reprise ordinaire la lit. Sinon aucun reçu n'est
 * inventé : l'absence de preuve reste ce qui interdit de rejouer l'étape.
 */
export async function finirLAppelRepris(
  journalPath: string,
  { cause }: SilenceDuModele,
  arreter: (journalPath: string) => Promise<unknown> = arreterLeRelaisDuJournal
): Promise<void> {
  await arreter(journalPath)
  if (cause !== 'resultat-ecrit') return
  if ((await survivableExitCodeAsync(journalPath)) === undefined)
    writeSurvivableExit(journalPath, 0)
}
