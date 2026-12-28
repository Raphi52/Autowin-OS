import ts from 'typescript'
import { expect, it } from 'vitest'
import {
  affectations,
  appelUnique,
  appels,
  chercher,
  ecouteur,
  lireLeCode
} from './app/structure-du-code.test-helpers'

/**
 * Une fermeture engagée garde les plans de lots en pause. `before-quit` coupe la relance du moteur : si
 * « redémarrage attendu » ne lisait que cette relance, le rappel de pause d'un plan lancerait un lot
 * dans une app qui s'en va, et le lot repartirait dans un second fil au démarrage suivant.
 *
 * Ce que le coordinateur fait de `bus.fermetureEngagee` est joué dans `ipc/chat-plans-et-taches.test.ts`.
 * Ici, le seul bout qu'aucun test n'exécute : l'écouteur de sortie d'`index.ts`.
 */
it('before-quit engage la fermeture avant tout ce qui peut la reporter ou couper la relance', () => {
  const code = lireLeCode('src/main/index.ts')
  const sortie = ecouteur(code, 'app', 'before-quit')
  // La variable que lit `bus.fermetureEngagee`, quel que soit son nom.
  const lues = chercher(affectations(code, 'bus.fermetureEngagee')[0]!.right, ts.isIdentifier)
  const [engagement] = lues.flatMap((variable) => affectations(sortie, variable.text))
  expect(engagement?.right.getText()).toBe('true')
  // La fermeture des terminaux ressort tout de suite et laisse passer des tours de boucle.
  expect(engagement!.pos).toBeLessThan(appelUnique(sortie, 'fermerTerminauxAvantSortie').pos)
  for (const arret of appels(sortie, 'relanceMoteurHandle.arreter'))
    expect(engagement!.pos).toBeLessThan(arret.pos)
})
