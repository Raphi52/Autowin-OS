/**
 * PLUSIEURS TRAVAUX À LA FOIS, EN NOMBRE BORNÉ.
 *
 * Interroger git pour chaque fichier ou chaque copie lance un processus par élément : tous d'un coup,
 * le poste sature ; un par un, l'attente s'additionne.
 */

/**
 * Applique `tache` à chaque élément, `limite` au plus en même temps. Les résultats suivent l'ordre des
 * éléments, pas celui des fins. Le premier échec est rendu tel quel et aussitôt ; il n'arrête pas les
 * autres travaux, qui vont à leur terme.
 */
export async function enParallele<T, R>(
  elements: readonly T[],
  limite: number,
  tache: (element: T) => Promise<R>
): Promise<R[]> {
  const resultats = new Array<R>(elements.length)
  let suivant = 0
  const ouvrier = async (): Promise<void> => {
    while (suivant < elements.length) {
      const index = suivant++
      resultats[index] = await tache(elements[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, elements.length) }, ouvrier))
  return resultats
}
