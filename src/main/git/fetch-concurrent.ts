import { estVerrouGitTenu } from '../../shared/blocage-git-verrou'

const ESSAIS_MAX = 3

const attendreUnPeu = (essai: number): Promise<void> =>
  // La part de hasard sépare deux perdants qui, sinon, se relanceraient au même instant.
  new Promise((resolve) => setTimeout(resolve, 150 * essai + Math.random() * 250))

/**
 * Relance un `git fetch` battu par un autre fetch du même dépôt (sonde de mise à jour, agents, runs).
 *
 * Git relève la valeur d'`origin/main`, télécharge, puis n'écrit que si elle n'a pas bougé : le
 * second fetch échoue donc (« incorrect old value provided ») alors que rien n'est cassé. Repartir de
 * la nouvelle valeur est la suite prévue. Toute autre erreur (réseau, droits) remonte au premier essai.
 */
export async function rejouerFetchConcurrent<T>(
  fetch: () => Promise<T>,
  attendre: (essai: number) => Promise<void> = attendreUnPeu
): Promise<T> {
  for (let essai = 1; ; essai++) {
    try {
      return await fetch()
    } catch (erreur) {
      const texte = erreur instanceof Error ? erreur.message : String(erreur)
      if (essai >= ESSAIS_MAX || !estVerrouGitTenu(texte)) throw erreur
      await attendre(essai)
    }
  }
}
