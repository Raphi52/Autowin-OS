import type { ProcessPool, TestSpecification, Vitest } from 'vitest/node'

/**
 * JOUE LES FICHIERS D'UN GROUPE UN PAR UN, dans les threads ordinaires de Vitest.
 *
 * Vitest 3.2.7 n'ouvre qu'un pool de threads pour tous les groupes, et le règle sur la configuration
 * RACINE : un `maxThreads`, un `maxWorkers` ou un `fileParallelism` posé sur un groupe est ignoré. Ce pool
 * confie donc chaque fichier au pool de threads et attend sa fin avant de donner le suivant. Chaque fichier
 * garde son thread neuf, donc sa mémoire vierge, ce que `singleThread` n'offre pas : il joue tous les
 * fichiers dans un même appel.
 * Garde, à l'exécution : `tests/git-lourds-en-serie.test.ts`.
 */
export default function unFichierALaFois(vitest: Vitest): ProcessPool {
  const unParUn =
    (methode: 'runTests' | 'collectTests'): ProcessPool['runTests'] =>
    async (fichiers: TestSpecification[], invalides) => {
      const threads = vitest.pool
      if (!threads)
        throw new Error('Vitest n’a pas ouvert son pool : aucun fichier ne peut partir.')
      let arrete = false
      vitest.onCancel(() => {
        arrete = true
      })
      const erreurs: unknown[] = []
      for (const { project, moduleId, testLines } of fichiers) {
        if (arrete) {
          // Ctrl+C ou `--bail` : le fichier est marqué non joué, comme le fait le pool de threads.
          vitest.state.cancelFiles([moduleId], project)
          continue
        }
        try {
          await threads[methode](
            [project.createSpecification(moduleId, testLines, 'threads')],
            invalides
          )
        } catch (erreur) {
          // Un thread mort n'emporte pas les fichiers suivants : ils se jouent, puis l'erreur remonte.
          erreurs.push(erreur)
        }
      }
      if (erreurs.length)
        throw new AggregateError(erreurs, 'Des fichiers joués un par un ont échoué.')
    }
  return {
    name: 'un-fichier-a-la-fois',
    runTests: unParUn('runTests'),
    collectTests: unParUn('collectTests')
  }
}
