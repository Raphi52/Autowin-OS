import { describe, expect, it } from 'vitest'
import { echecsDuRapport, fusionnerRapportsVitest } from './verify-command'

/** Un travail qui touche deux projets de tests (racine et `web/`) donne deux rapports, jugés ensemble. */
const suite = (
  name: string,
  statuts: Array<'passed' | 'failed'>,
  status: 'passed' | 'failed' = statuts.includes('failed') ? 'failed' : 'passed'
): Record<string, unknown> => ({
  name,
  status,
  assertionResults: statuts.map((s, i) => ({
    status: s,
    title: `t${i}`,
    fullName: `${name} t${i}`,
    failureMessages: s === 'failed' ? ['AssertionError: attendu'] : []
  }))
})
const rapport = (suites: Record<string, unknown>[]): string => {
  const assertions = suites.flatMap((s) => s.assertionResults as Array<{ status: string }>)
  const echecs = assertions.filter((a) => a.status === 'failed').length
  return JSON.stringify({
    success: echecs === 0,
    numTotalTests: assertions.length,
    numFailedTests: echecs,
    numPassedTests: assertions.length - echecs,
    numFailedTestSuites: suites.filter((s) => s.status === 'failed').length,
    numTotalTestSuites: suites.length,
    testResults: suites
  })
}

describe('fusionnerRapportsVitest', () => {
  it('additionne les comptes ANNONCÉS et garde toutes les suites : la lecture croisée reste concluante', () => {
    const fusion = fusionnerRapportsVitest([
      rapport([suite('a.test.ts', ['passed', 'passed'])]),
      rapport([suite('b.test.ts', ['passed', 'failed'])])
    ])
    const lu = echecsDuRapport(fusion)
    expect(lu.concluant).toBe(true)
    expect(lu.testsJoues).toBe(4)
    expect([...lu.echecs]).toEqual(['b.test.ts > b.test.ts t1 :: AssertionError: attendu'])
    expect(JSON.parse(fusion!).success).toBe(false)
  })

  it('un lot SANS rapport rend la fusion sans rapport : jamais un vert par défaut', () => {
    expect(
      fusionnerRapportsVitest([rapport([suite('a.test.ts', ['passed'])]), undefined])
    ).toBeUndefined()
    expect(
      fusionnerRapportsVitest([rapport([suite('a.test.ts', ['passed'])]), '{ pas du json'])
    ).toBeUndefined()
  })

  it('une suite jouée par deux lots n’est comptée qu’une fois, dans sa version la PIRE', () => {
    const fusion = fusionnerRapportsVitest([
      rapport([suite('commun.test.ts', ['passed']), suite('a.test.ts', ['passed'])]),
      rapport([suite('commun.test.ts', ['failed'])])
    ])
    const lu = echecsDuRapport(fusion)
    expect(lu.concluant).toBe(true)
    expect(lu.testsJoues).toBe(2)
    expect([...lu.echecs]).toEqual([
      'commun.test.ts > commun.test.ts t0 :: AssertionError: attendu'
    ])
  })

  it('un seul rapport est rendu tel quel', () => {
    const seul = rapport([suite('a.test.ts', ['passed'])])
    expect(fusionnerRapportsVitest([seul])).toBe(seul)
  })
})
