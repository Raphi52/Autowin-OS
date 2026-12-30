import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppCommandBus } from './commands'
import type { MesureVerifiee } from './publication'
import { comparerALaBase } from '../git/comparaison-a-la-base'
import type { ComparaisonALaBase } from '../git/comparaison-a-la-base'
import { verifierAvantPublication } from './verification-avant-publication'

vi.mock('../git/comparaison-a-la-base', () => ({ comparerALaBase: vi.fn() }))
vi.mock('../git/git-read-main', () => ({
  readTestsCitant: async () => ['src/instable.test.ts', 'src/tenace.test.ts']
}))

/**
 * UN TEST INSTABLE RESTE NOMMÉ QUAND UN AUTRE RESTE ROUGE. `instable` est rouge avec les autres, vert
 * rejoué seul ; `tenace` reste rouge. La recherche git, les lancements de tests et la comparaison au
 * dernier commit (son propre test : `comparaison-a-la-base.test.ts`) sont joués d'avance : aucun processus
 * n'est lancé, la charge du poste n'y change rien.
 */
const INSTABLE = 'src/instable.test.ts'
const TENACE = 'src/tenace.test.ts'

type Etat = 'rouge' | 'vert' | 'saute'
type Passage = Partial<Record<string, Etat>>

const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})

function depot(): string {
  const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'autowin-instables-')))
  dossiers.push(repo)
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'package.json'), '{"scripts":{"test":"vitest run"}}')
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
  for (const suite of [INSTABLE, TENACE]) writeFileSync(join(repo, suite), "import './a'\n")
  return repo
}

const STATUT = { rouge: 'failed', vert: 'passed', saute: 'skipped' } as const

function mesureDe(racine: string, passage: Passage): MesureVerifiee {
  const suites = Object.entries(passage) as [string, Etat][]
  const rouges = suites.filter(([, etat]) => etat === 'rouge').length
  return {
    allowed: true,
    ok: rouges === 0,
    exitCode: rouges ? 1 : 0,
    command: 'vitest',
    output: '',
    parPortee: true,
    rapport: JSON.stringify({
      success: rouges === 0,
      numTotalTests: suites.length,
      numFailedTests: rouges,
      numFailedTestSuites: rouges,
      testResults: suites.map(([suite, etat]) => ({
        name: join(racine, suite),
        // Vitest dit « passed » d'une suite dont tous les tests sont sautés.
        status: etat === 'rouge' ? 'failed' : 'passed',
        assertionResults: [
          {
            status: STATUT[etat],
            fullName: 'cas',
            failureMessages: etat === 'rouge' ? ['Error: rouge'] : []
          }
        ]
      }))
    })
  }
}

/** `rejouees` : ce que rend le second passage, où les suites rouges sont rejouées seules. */
async function controler(rejouees: Passage, comparaison: ComparaisonALaBase) {
  const repo = depot()
  vi.mocked(comparerALaBase).mockReset().mockResolvedValue(comparaison)
  const mesurerAvecRapport = vi
    .fn()
    .mockResolvedValueOnce(mesureDe(repo, { [INSTABLE]: 'rouge', [TENACE]: 'rouge' }))
    .mockResolvedValueOnce(mesureDe(repo, rejouees))
  const verdict = await verifierAvantPublication(
    { mesurerAvecRapport } as unknown as AppCommandBus,
    repo,
    ['src/a.ts']
  )
  expect(mesurerAvecRapport).toHaveBeenCalledTimes(2)
  expect(comparerALaBase).toHaveBeenCalledTimes(1)
  return verdict
}

const IMPOSSIBLE: ComparaisonALaBase = { issue: 'indeterminee', raison: 'copie impossible' }

const CAUSES: [string, ComparaisonALaBase, object][] = [
  [
    'déjà rouge',
    { issue: 'aucun-rouge-du-tour', dejaRouges: [TENACE], rougesDAilleurs: [] },
    { statut: 'vert', dejaRouges: [TENACE] }
  ],
  [
    'rouge d’ailleurs',
    { issue: 'aucun-rouge-du-tour', dejaRouges: [], rougesDAilleurs: [TENACE] },
    { statut: 'vert', rougesDAilleurs: [TENACE] }
  ],
  [
    'dû au changement',
    { issue: 'rouges-du-tour', suites: [TENACE], detail: 'rouge par le tour' },
    { statut: 'echec', testsEnEchec: [TENACE], detail: 'rouge par le tour' }
  ],
  [
    'déjà rouge, raison différente',
    { issue: 'raisons-changees', suites: [TENACE], detail: 'déjà rouge, autre raison' },
    { statut: 'echec', testsEnEchec: [TENACE], detail: 'déjà rouge, autre raison' }
  ],
  [
    'comparaison impossible',
    IMPOSSIBLE,
    { statut: 'echec', testsEnEchec: [TENACE], detail: expect.stringContaining('1 suite(s)') }
  ]
]

describe('une suite redevenue verte seule, une autre restée rouge', () => {
  it.each(CAUSES)('%s : chacune est nommée sous sa cause', async (_, comparaison, attendu) => {
    const verdict = await controler({ [INSTABLE]: 'vert', [TENACE]: 'rouge' }, comparaison)
    expect(verdict).toEqual({
      commande: 'vitest',
      ...(verdict.statut === 'vert' ? { testsJoues: 2 } : {}),
      ...attendu,
      instablesSousCharge: [INSTABLE]
    })
  })

  it.each<[string, Passage]>([
    ['absente du second passage', { [TENACE]: 'rouge' }],
    ['aux tests tous sautés', { [INSTABLE]: 'saute', [TENACE]: 'rouge' }],
    ['encore rouge', { [INSTABLE]: 'rouge', [TENACE]: 'rouge' }]
  ])('une suite %s n’est pas dite instable', async (_, rejouees) => {
    const verdict = await controler(rejouees, IMPOSSIBLE)
    expect(verdict.statut).toBe('echec')
    expect(verdict).not.toHaveProperty('instablesSousCharge')
  })
})
