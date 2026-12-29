import { onTestFinished } from 'vitest'

// Capturé avant toute horloge simulée : l'attente avance même si le temps du test est figé.
const minuterie = setTimeout

/**
 * ATTENDRE UN ÉVÈNEMENT DANS UN TEST, sans second délai.
 *
 * Une pause fixe (« 80 ms, puis je vérifie ») ou une borne plus courte que celle du test mesure la
 * vitesse du poste : processeur chargé, l'évènement arrive après, et le test tombe sans défaut. Ici la
 * seule horloge est la limite du test : si l'évènement ne vient jamais, c'est elle qui le dit.
 *
 * PAS pour prouver qu'une chose n'arrive PAS : cela, seule une pause ou un compte le montre.
 */
export async function attendreQue(
  condition: () => unknown | Promise<unknown>,
  pasMs = 10
): Promise<void> {
  let fini = false
  onTestFinished(() => void (fini = true))
  while (!fini && !(await condition())) await new Promise((suite) => minuterie(suite, pasMs))
}
