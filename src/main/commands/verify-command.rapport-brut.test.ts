import { describe, expect, it } from 'vitest'
import { echecsDuRapport, lectureBruteDuRapport, raisonsDesSuitesEnEchec } from './verify-command'

/**
 * Les SUITES en échec d'un rapport vitest, même quand `echecsDuRapport` le déclare non concluant.
 *
 * Mesuré le 2026-10-01 : dans la portée de `src/main/index.ts` (1 555 tests), la suite
 * `moteur-perime-cablage.test.ts` échoue au niveau de la suite, sans assertion nommée — le rapport
 * est alors « non concluant » et ne nomme RIEN, alors qu'elle passe seule. Pour la rejouer isolée, il
 * faut d'abord savoir laquelle a échoué.
 */
const rapport = (contenu: unknown): string => JSON.stringify(contenu)

describe('lectureBruteDuRapport — quelles suites rejouer seules', () => {
  it('nomme les suites en échec et le nombre de tests joués', () => {
    const lu = lectureBruteDuRapport(
      rapport({
        numTotalTests: 1555,
        testResults: [
          {
            name: 'D:/AutoWinOS/src/main/providers/moteur-perime-cablage.test.ts',
            status: 'failed'
          },
          { name: 'D:/AutoWinOS/src/main/a.test.ts', status: 'passed' },
          { name: 'D:/AutoWinOS/src/main/b.test.ts', status: 'failed' }
        ]
      })
    )
    expect(lu).toEqual({
      suitesEnEchec: [
        'D:/AutoWinOS/src/main/providers/moteur-perime-cablage.test.ts',
        'D:/AutoWinOS/src/main/b.test.ts'
      ],
      testsJoues: 1555
    })
  })

  it('ne devine rien sur un rapport absent, illisible ou d’une autre forme', () => {
    expect(lectureBruteDuRapport(undefined)).toBeUndefined()
    expect(lectureBruteDuRapport('')).toBeUndefined()
    expect(lectureBruteDuRapport('{pas du json')).toBeUndefined()
    expect(lectureBruteDuRapport(rapport({ numTotalTests: 3 }))).toBeUndefined()
    expect(
      lectureBruteDuRapport(rapport({ numTotalTests: 3, testResults: [{ status: 'failed' }] }))
    ).toBeUndefined()
  })
})

describe('raisonsDesSuitesEnEchec — le message qu’un rejeu vert ne redira pas', () => {
  it('rend le premier test rouge, ou le message de la suite quand aucun test n’a tourné', () => {
    const raisons = raisonsDesSuitesEnEchec(
      rapport({
        numTotalTests: 3,
        testResults: [
          {
            name: 'a.test.ts',
            status: 'failed',
            message: '',
            assertionResults: [
              { fullName: 'passe', status: 'passed', failureMessages: [] },
              {
                fullName: 'attend',
                status: 'failed',
                failureMessages: ['Error: Test timed out in 20000ms.\n    at pile']
              }
            ]
          },
          { name: 'b.test.ts', status: 'failed', message: 'Error: EBUSY\n    at pile' },
          { name: 'c.test.ts', status: 'failed' },
          { name: 'd.test.ts', status: 'passed', message: 'un avis' }
        ]
      })
    )
    expect([...raisons]).toEqual([
      ['a.test.ts', 'attend : Error: Test timed out in 20000ms.'],
      ['b.test.ts', 'Error: EBUSY']
    ])
  })

  it('ne devine rien sur un rapport illisible', () => {
    expect(raisonsDesSuitesEnEchec('{pas du json').size).toBe(0)
    expect(raisonsDesSuitesEnEchec(undefined).size).toBe(0)
  })
})

describe('un échec qui cite un dossier temporaire', () => {
  const echec = (message: string): string[] => [
    ...echecsDuRapport(
      JSON.stringify({
        success: false,
        numTotalTests: 1,
        numFailedTests: 1,
        numPassedTests: 0,
        numFailedTestSuites: 1,
        numTotalTestSuites: 1,
        testResults: [
          {
            name: 'a.test.ts',
            status: 'failed',
            assertionResults: [
              { status: 'failed', title: 't', fullName: 't', failureMessages: [message] }
            ]
          }
        ]
      })
    ).echecs
  ]
  const absent = (chemin: string): string[] =>
    echec(`Error: ENOENT: no such file or directory, open '${chemin}'`)

  it.each([
    ['C:\\Users\\u\\AppData\\Local\\Temp\\cle-envoi-', '\\ssh.txt'],
    ['/tmp/cle-envoi-', '/ssh.txt'],
    ['/tmp/cle-envoi-', '']
  ])('garde la même identité d’une exécution à l’autre (%s…%s)', (avant, apres) => {
    expect(absent(`${avant}Q3eGe5${apres}`)).toHaveLength(1)
    expect(absent(`${avant}Q3eGe5${apres}`)).toEqual(absent(`${avant}x7KpZ1${apres}`))
  })

  it('reste un autre échec si le fichier, le préfixe ou le dossier changent vraiment', () => {
    const reference = absent('/tmp/cle-envoi-Q3eGe5/ssh.txt')
    expect(absent('/tmp/cle-envoi-Q3eGe5/autre.txt')).not.toEqual(reference)
    expect(absent('/tmp/autre-Q3eGe5/ssh.txt')).not.toEqual(reference)
    expect(absent('/depot/mon-projet/a')).not.toEqual(absent('/depot/mon-dossie/a'))
  })
})
