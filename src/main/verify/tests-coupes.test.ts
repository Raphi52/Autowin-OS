import { describe, expect, it } from 'vitest'
import { verifyTimeoutOutcome } from '../commands/verify-command'
import { testsNommesEnEchec, verdictDUneCoupure } from './tests-coupes'

describe('ce qu’une suite coupée par le temps nommait déjà en échec', () => {
  it.each([
    [
      ' \u001b[31m❯\u001b[39m |unite| src/a.test.ts \u001b[2m(3 tests | 1 failed)\u001b[22m 12ms',
      'src/a.test.ts'
    ],
    [' FAIL  src/a.spec.tsx > calcule', 'src/a.spec.tsx'],
    ['   × calcule la remise 12ms', 'calcule la remise'],
    ['not ok 4 - calcule', 'calcule'],
    ['FAILED tests/test_a.py::test_b - AssertionError', 'tests/test_a.py::test_b'],
    ['    --- FAIL: TestA (0.00s)', 'TestA'],
    ['  Failed Calcul.Remise [12 ms]', 'Calcul.Remise'],
    ['[xUnit.net 00:00:01.20]     Calcul.Remise [FAIL]', 'Calcul.Remise']
  ])('%s', (ligne, nom) => expect(testsNommesEnEchec(`vert\n${ligne}\nsuite`)).toEqual([nom]))

  it.each([
    ' ✓ src/a.test.ts (3 tests) 12ms',
    ' ❯ src/a.test.ts:4:12',
    ' ❯ src/a.test.ts (3 tests | 1 skipped) 12ms',
    'ok 4 - refuse un FAIL',
    'not ok 5 - plus tard # TODO à écrire',
    'Failed to load resource: 404'
  ])('n’est pas un échec : %s', (ligne) => expect(testsNommesEnEchec(ligne)).toEqual([]))

  it('un échec noyé au milieu d’une longue sortie, absent du texte affiché, reste rouge', () => {
    const bavard = ' ✓ src/b.test.ts (1 test) 2ms\n'.repeat(2_000)
    const echec = ' ❯ src/a.test.ts (3 tests | 1 failed) 12ms'
    const mesure = verifyTimeoutOutcome('npm test', 600_000, `${bavard}${echec}\n${bavard}`)
    expect(mesure.output).not.toContain('src/a.test.ts')
    expect(verdictDUneCoupure(mesure)).toMatchObject({
      statut: 'echec',
      testsEnEchec: ['src/a.test.ts']
    })
  })

  it('un lanceur mort sans verdict se distingue d’une coupure, et ne vaut jamais un vert', () => {
    expect(
      verdictDUneCoupure({ command: 'npm test', output: 'lancement impossible : EPERM' })
    ).toEqual({
      statut: 'non-verifie',
      raison: 'tests arrêtés sans résultat : lancement impossible : EPERM (npm test)'
    })
    expect(
      verdictDUneCoupure({ command: 'npm test', output: ' ✓ tout', rougesAvantCoupure: [] })
    ).toMatchObject({
      statut: 'non-verifie'
    })
  })
})
