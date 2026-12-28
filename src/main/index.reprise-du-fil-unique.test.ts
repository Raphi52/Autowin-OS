import { expect, it } from 'vitest'
import ts from 'typescript'
import { appelUnique, appels, lireLeCode } from './app/structure-du-code.test-helpers'

/**
 * UN SEUL message « Reprise du fil » PAR CHANTIER : mis à jour d'un redémarrage à l'autre. En ajouter un
 * à chaque fois empilait des bulles qui cachaient le tour encore vivant.
 *
 * Par structure : la boucle de reprise d'`index.ts` ne s'exécute dans aucun test. Son effet est joué par
 * `conversations.reprise-du-chantier.test.ts` et `journal-replay.test.ts`.
 */
it('le récapitulatif de reprise met à jour le message du chantier au lieu d’ajouter une bulle', () => {
  const code = lireLeCode('src/main/index.ts')
  const recap = appelUnique(code, 'recapMessage')
  const note = appelUnique(code, 'os.conversations.noterRepriseDuChantier')
  expect(note.pos).toBeGreaterThan(recap.pos)
  // Le chantier est nommé par SON run, et le message précédent est fusionné, pas écrasé.
  expect(note.arguments![1]!.getText()).toMatch(/\.runId$/u)
  expect(appels(note, 'fusionnerRepriseDuFil')).toHaveLength(1)
  let essai: ts.Node = recap
  while (!ts.isTryStatement(essai)) essai = essai.parent
  expect(appels(essai, 'os.conversations.append')).toEqual([])
})
