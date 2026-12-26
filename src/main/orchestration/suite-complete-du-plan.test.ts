import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  COUT_PAR_FICHIER_DE_TEST_MS,
  jouerLaSuiteComplete,
  PLAFOND_MAX_D_UNE_SELECTION_MS,
  PLAFOND_SUITE_COMPLETE_MS,
  plafondPour,
  PLANCHER_DU_PLAFOND_MS
} from './suite-complete-du-plan'

vi.setConfig({ testTimeout: 180_000 })

const temporaires: string[] = []
afterEach(() => {
  for (const chemin of temporaires.splice(0)) {
    try {
      supprimerArbre(chemin)
    } catch {
      /* Windows relâche ses verrous en différé — le ménage n'est pas le verdict */
    }
  }
})

const git = (repo: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

function ecrire(repo: string, fichiers: Record<string, string>): void {
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(repo, chemin)), { recursive: true })
    writeFileSync(join(repo, chemin), contenu, 'utf8')
  }
}

function depot(fichiers: Record<string, string>): string {
  const repo = mkdtempSync(join(tmpdir(), 'suite-plan-'))
  temporaires.push(repo)
  ecrire(repo, fichiers)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 'T')
  git(repo, 'config', 'commit.gpgsign', 'false')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  return repo
}

const bus = (repo: string): AppCommandBus =>
  new AppCommandBus({ executionWorkspace: repo } as never, () => undefined)

const JUGE_ETAT = `import { readFileSync } from 'node:fs'
const etat = readFileSync('etat.txt', 'utf8').trim()
if (etat !== 'bon') { console.log('ECHEC tests/test_etat.gd : ' + etat); process.exit(1) }
`
const sansVitest = (etat: string): string =>
  depot({
    'package.json': JSON.stringify({ scripts: { test: 'node juge.mjs' } }),
    'juge.mjs': JUGE_ETAT,
    'etat.txt': etat
  })

describe('la suite complète, avec le vrai lanceur', () => {
  it('juge ce qui est réuni sur la branche, jamais le travail en cours du dossier', async () => {
    const repo = sansVitest('bon')
    writeFileSync(join(repo, 'etat.txt'), 'en travaux')
    const issue = await jouerLaSuiteComplete(bus(repo), repo, Date.now())
    expect(issue).toMatchObject({
      etat: 'verte',
      commit: git(repo, 'rev-parse', 'HEAD'),
      detail: expect.stringMatching(/npm test/)
    })
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1)
    expect(readFileSync(join(repo, 'etat.txt'), 'utf8')).toBe('en travaux')
  })

  it('une suite rouge rend les tests en échec', async () => {
    const repo = sansVitest('casse')
    expect(await jouerLaSuiteComplete(bus(repo), repo, Date.now())).toMatchObject({
      etat: 'rouge',
      detail: expect.stringMatching(/test_etat\.gd : casse/)
    })
  })

  it('un projet sans aucune suite déclarée est sans objet, et le dit', async () => {
    const repo = depot({ 'App.cs': 'class App {}' })
    const issue = await jouerLaSuiteComplete(bus(repo), repo, Date.now())
    expect(issue).toMatchObject({ etat: 'sans-objet', detail: expect.stringMatching(/aucune/i) })
  })

  it('une copie impossible est indisponible', async () => {
    const repo = sansVitest('bon')
    supprimerArbre(join(repo, '.git'))
    // Illisible plutôt qu'absent : sans lui, git remonterait au dépôt qui contient le dossier temporaire.
    writeFileSync(join(repo, '.git'), 'illisible')
    expect(await jouerLaSuiteComplete(bus(repo), repo, Date.now())).toMatchObject({
      etat: 'indisponible'
    })
  })

  it('a son propre plafond, et une coupure est indisponible', async () => {
    const repo = sansVitest('bon')
    const b = bus(repo)
    const mesurer = vi.fn(async () => ({
      allowed: true,
      ok: false,
      exitCode: null,
      command: 'npm test',
      output: '',
      parPortee: false
    }))
    b.mesurerAvecRapport = mesurer
    expect(await jouerLaSuiteComplete(b, repo, Date.now())).toMatchObject({
      etat: 'indisponible',
      detail: expect.stringMatching(/plafond/)
    })
    expect(mesurer.mock.calls[0]).toContain(PLAFOND_SUITE_COMPLETE_MS)
  })
})

/** Un rapport vitest minimal : les fichiers rouges parmi ceux joués. */
const rapport = (racine: string, joues: string[], rouges: string[]): string =>
  JSON.stringify({
    numTotalTests: joues.length,
    numPassedTests: joues.length - rouges.length,
    numFailedTests: rouges.length,
    numFailedTestSuites: rouges.length,
    success: rouges.length === 0,
    testResults: joues.map((f) => ({
      name: join(racine, f),
      status: rouges.includes(f) ? 'failed' : 'passed',
      message: '',
      assertionResults: [
        {
          fullName: 'cas',
          title: 'cas',
          ancestorTitles: [],
          status: rouges.includes(f) ? 'failed' : 'passed',
          failureMessages: rouges.includes(f) ? ['AssertionError: non'] : []
        }
      ]
    }))
  })

describe('un dépôt vitest', () => {
  const A = 'a.test.ts'
  const B = 'b.test.ts'
  /** `rouge(fichier, seules)` lit l'état du commit posé dans la copie. */
  function monde(avant: string, apres: string) {
    const repo = depot({
      'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
      [A]: '',
      [B]: '',
      'etat.txt': avant
    })
    git(repo, 'commit', '-q', '--amend', '--no-edit', '--date=2020-01-01T00:00:00Z')
    execFileSync('git', ['commit', '-q', '--amend', '--no-edit'], {
      cwd: repo,
      env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' }
    })
    ecrire(repo, { 'etat.txt': apres })
    git(repo, 'commit', '-q', '-am', 'travail des lots')
    const b = bus(repo)
    const passages: string[][] = []
    b.mesurerAvecRapport = async (racine, cible) => {
      passages.push([...cible])
      const etat = readFileSync(join(racine, 'etat.txt'), 'utf8')
      const joues = cible.length ? [...cible] : [A, B]
      const rouges = joues.filter(
        (f) =>
          existsSync(join(racine, f)) &&
          (etat.includes(`rouge:${f}`) || (!cible.length && etat.includes(`charge:${f}`)))
      )
      return {
        allowed: true,
        ok: rouges.length === 0,
        exitCode: rouges.length ? 1 : 0,
        command: 'npm test',
        output: '',
        parPortee: cible.length > 0,
        rapport: rapport(racine, joues, rouges)
      }
    }
    return { passages, jouer: () => jouerLaSuiteComplete(b, repo, Date.parse('2021-01-01')) }
  }

  it('nomme un test rendu rouge par le plan', async () => {
    const issue = await monde('', `rouge:${A}`).jouer()
    expect(issue).toMatchObject({ etat: 'rouge', detail: expect.stringContaining(A) })
    expect(issue.detail).not.toContain(B)
  })

  it('rejoue seules les suites rouges sous charge, et les nomme', async () => {
    const m = monde('', `charge:${B}`)
    const issue = await m.jouer()
    expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringContaining(B) })
    expect(m.passages).toEqual([[], [B]])
  })

  it('un test déjà rouge avant le plan est dit au juge sans bloquer', async () => {
    const issue = await monde(`rouge:${B}`, `rouge:${B} suite`).jouer()
    expect(issue).toMatchObject({ etat: 'verte' })
    expect(issue.detail).toMatch(/déjà rouge.*b\.test\.ts/i)
  })

  it('un rouge ancien ne cache pas un rouge nouveau', async () => {
    const issue = await monde(`rouge:${B}`, `rouge:${B} rouge:${A}`).jouer()
    expect(issue).toMatchObject({ etat: 'rouge', detail: expect.stringContaining(A) })
  })
})

/*
 * LES TESTS LIÉS AUX FICHIERS DU PLAN. La suite entière ne finissait plus sous son plafond sur un poste
 * chargé : un plan restait bloqué sur « coupée au plafond de temps ». Entrées qui feraient échouer ces
 * cas : prendre tout le diff depuis le départ (le fichier d'un autre fil entre), suivre les imports de
 * proche en proche (le test indirect entre), oublier un fichier supprimé, réduire la couverture sur un
 * doute, ou dire « verte » sans un seul test joué.
 */
describe('la suite de fin de plan ne joue que les tests liés aux fichiers du plan', () => {
  const CREE_LE = Date.parse('2021-01-01')
  const BASE = {
    'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
    'src/a.ts': 'export const a = 1\n',
    'src/b.ts': 'export const b = 1\n',
    'src/c.ts': "import { a } from './a'\nexport const c = a\n",
    'src/a.test.ts': "import { a } from './a.js'\n",
    'src/b.test.ts': "import {\n  b\n} from './b'\n",
    'src/c.test.ts': "import { c } from './c'\n",
    'src/style.css': '.x {}\n',
    'src/style.test.ts': "const css = readFileSync(join(__dirname, 'style.css'), 'utf8')\n",
    'src/autre.test.ts': '\n'
  }
  type Commit = { message: string; fichiers?: Record<string, string>; supprimes?: string[] }

  /** La base date d'avant le plan ; chaque commit qui suit vient d'un fil, lot ou non. */
  function planVitest(commits: Commit[], base: Record<string, string> = BASE) {
    const repo = depot(base)
    execFileSync('git', ['commit', '-q', '--amend', '--no-edit', '--date=2020-01-01T00:00:00Z'], {
      cwd: repo,
      env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' }
    })
    for (const c of commits) {
      ecrire(repo, c.fichiers ?? {})
      for (const s of c.supprimes ?? []) git(repo, 'rm', '-q', s)
      git(repo, 'add', '-A')
      git(repo, 'commit', '-q', '-m', c.message)
    }
    const b = bus(repo)
    const passages: Array<{ cible: string[]; plafond?: number }> = []
    /** Rouges joués avec d'autres, verts seuls. */
    const sousCharge: string[] = []
    b.mesurerAvecRapport = async (racine, cible, _bin, _signal, plafond) => {
      passages.push({ cible: [...cible], plafond })
      const joues = cible.length ? [...cible] : ['tout.test.ts']
      const rouges = joues.filter((f) => sousCharge.includes(f) && joues.length > 1)
      return {
        allowed: true,
        ok: rouges.length === 0,
        exitCode: rouges.length ? 1 : 0,
        command: cible.length ? `vitest related (${cible.length} chemins) --run` : 'npm test',
        output: '',
        parPortee: cible.length > 0,
        rapport: rapport(racine, joues, rouges)
      }
    }
    return {
      passages,
      sousCharge,
      jouer: (fils: string[]) => jouerLaSuiteComplete(b, repo, CREE_LE, fils)
    }
  }

  it('retient les fichiers des commits des lots, supprimés compris, et les tests qui les importent directement', async () => {
    const m = planVitest([
      { message: 'fix(a): le lot 1 (conv-1)', fichiers: { 'src/a.ts': 'export const a = 2\n' } },
      {
        message: 'fix(b): un autre fil (conv-99)',
        fichiers: { 'src/b.ts': 'export const b = 2\n' }
      },
      { message: 'style: le lot 1 encore (conv-1)', fichiers: { 'src/style.css': '.y {}\n' } },
      {
        message: 'test(x): le lot 2 (conv-2)',
        fichiers: { 'src/x.test.ts': '\n' },
        supprimes: ['src/b.ts']
      }
    ])
    const issue = await m.jouer(['conv-1', 'conv-2'])
    expect(m.passages).toHaveLength(1)
    // Ni `c.test.ts` (n'importe `a.ts` que par `c.ts`), ni `autre.test.ts`.
    expect(m.passages[0].cible).toEqual([
      'src/a.test.ts',
      'src/b.test.ts',
      'src/style.test.ts',
      'src/x.test.ts'
    ])
    expect(issue).toMatchObject({
      etat: 'verte',
      detail: expect.stringMatching(/pas la suite entière/)
    })
    expect(issue.detail).toMatch(/4 fichiers de test liés aux 4 fichiers du plan/)
  })

  it.each([
    [
      'aucun commit de lot retrouvé',
      ['conv-7'],
      { 'src/a.ts': 'export const a = 2\n' },
      /aucun commit/i
    ],
    [
      'package.json touché',
      ['conv-1'],
      { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, version: '2' }) },
      /package\.json/
    ],
    [
      'configuration de vitest touchée',
      ['conv-1'],
      { 'vitest.config.ts': 'export default {}\n' },
      /vitest\.config\.ts/
    ],
    ['tsconfig touché', ['conv-1'], { 'tsconfig.node.json': '{}' }, /tsconfig\.node\.json/],
    [
      'fichier de préparation des tests touché',
      ['conv-1'],
      { 'tests/aide.ts': 'export const x = 2\n' },
      /tests\/aide\.ts/
    ]
  ])('%s : la suite entière, et le juge sait pourquoi', async (_, fils, fichiers, motif) => {
    const m = planVitest([{ message: 'fix: le lot (conv-1)', fichiers }], {
      ...BASE,
      'vitest.config.ts': "export default { test: { setupFiles: ['./tests/prep.ts'] } }\n",
      'tests/prep.ts': "import { x } from './aide'\n",
      'tests/aide.ts': 'export const x = 1\n'
    })
    const issue = await m.jouer(fils)
    expect(m.passages[0]).toEqual({ cible: [], plafond: PLAFOND_SUITE_COMPLETE_MS })
    expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringMatching(/suite entière/i) })
    expect(issue.detail).toMatch(motif)
    expect(issue.detail).toMatch(/plafond 60 min.*durée : \d+ min/i)
    expect(issue.detail).not.toMatch(/pas la suite entière/)
  })

  it('un projet sans vitest ni tests ciblés garde la suite entière', async () => {
    const repo = sansVitest('bon')
    ecrire(repo, { 'jeu.gd': 'extends Node' })
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'feat: le lot (conv-1)')
    const issue = await jouerLaSuiteComplete(bus(repo), repo, Date.parse('2000-01-01'), ['conv-1'])
    expect(issue).toMatchObject({
      etat: 'verte',
      detail: expect.stringMatching(/npm test : code 0/)
    })
  })

  it('un projet sans vitest qui déclare test:cibles ne joue qu’eux', async () => {
    const repo = depot({
      'package.json': JSON.stringify({
        scripts: { test: 'node -e "process.exit(1)"', 'test:cibles': 'node cibles.mjs' }
      }),
      'cibles.mjs': `import { readFileSync, writeFileSync } from 'node:fs'
const [liste, versLeRapport] = process.argv.slice(2)
const fichiers = readFileSync(liste, 'utf8').split('\\n').filter(Boolean)
writeFileSync(versLeRapport, JSON.stringify({ couvertures: Object.fromEntries(fichiers.map((f) => [f, f === 'jeu.gd' ? ['tests/test_jeu.gd'] : []])), enEchec: [] }))
`,
      'tests/test_jeu.gd': 'extends Node',
      'jeu.gd': 'extends Node'
    })
    ecrire(repo, { 'jeu.gd': 'extends Node2D', 'art/logo.png': 'x' })
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'feat: le lot (conv-1)')
    const issue = await jouerLaSuiteComplete(bus(repo), repo, Date.parse('2000-01-01'), ['conv-1'])
    expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringMatching(/test:cibles/) })
    expect(issue.detail).toMatch(/pas la suite entière/)
    expect(issue.detail).toMatch(/art\/logo\.png/)
  })

  it('le plafond se calcule sur le nombre de fichiers joués, entre un plancher et un maximum', async () => {
    expect(plafondPour(1)).toBe(PLANCHER_DU_PLAFOND_MS)
    expect(plafondPour(100_000)).toBe(PLAFOND_MAX_D_UNE_SELECTION_MS)
    const n = Math.floor(
      (PLANCHER_DU_PLAFOND_MS + PLAFOND_MAX_D_UNE_SELECTION_MS) / 2 / COUT_PAR_FICHIER_DE_TEST_MS
    )
    expect(plafondPour(n)).toBe(n * COUT_PAR_FICHIER_DE_TEST_MS)
    expect(PLANCHER_DU_PLAFOND_MS).toBe(10 * 60_000)
    // Les 367 fichiers de plan-f819c2f8 : 2 654 s mesurés pour 323 d'entre eux, 1 757 s gardés par vitest
    // pour les tests git lourds. Un plafond sous leur somme couperait une suite qui finit.
    expect(plafondPour(367)).toBeGreaterThan((2_654 + 1_757) * 1_000)

    const m = planVitest([
      { message: 'fix: le lot (conv-1)', fichiers: { 'src/a.ts': 'export const a = 3\n' } }
    ])
    const issue = await m.jouer(['conv-1'])
    expect(m.passages[0]).toEqual({ cible: ['src/a.test.ts'], plafond: PLANCHER_DU_PLAFOND_MS })
    expect(issue.detail).toMatch(/plafond 10 min/i)
  })

  it('un plafond donné n’est pas multiplié par la longueur de la liste', async () => {
    const repo = depot({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }) })
    const b = bus(repo)
    const lancer = vi
      .spyOn(b, 'spawnVerify')
      .mockResolvedValue({ allowed: true, ok: true, exitCode: 0, command: 'vitest', output: '' })
    const longue = Array.from(
      { length: 400 },
      (_, i) => `src/un-dossier-assez-long/fichier-${i}.test.ts`
    )
    await b.mesurerAvecRapport(repo, longue, undefined, undefined, 123_456)
    expect(lancer.mock.calls[0][6]).toBe(123_456)
  })

  it('zéro test lié : sans objet, avec les fichiers nommés, jamais verte', async () => {
    const m = planVitest([
      {
        message: 'feat: le lot (conv-1)',
        fichiers: { 'src/seul.ts': 'export {}\n', 'art/logo.png': 'x' }
      }
    ])
    const issue = await m.jouer(['conv-1'])
    expect(m.passages).toEqual([])
    expect(issue).toMatchObject({ etat: 'sans-objet' })
    expect(issue.detail).toMatch(/src\/seul\.ts/)
    expect(issue.detail).toMatch(/art\/logo\.png/)
  })

  it('garde le rejeu seul des rouges sous charge, à son propre plafond', async () => {
    const m = planVitest([
      {
        message: 'fix: le lot (conv-1)',
        fichiers: { 'src/a.ts': 'export const a = 4\n', 'src/b.ts': 'export const b = 4\n' }
      }
    ])
    m.sousCharge.push('src/a.test.ts')
    const issue = await m.jouer(['conv-1'])
    expect(m.passages).toEqual([
      { cible: ['src/a.test.ts', 'src/b.test.ts'], plafond: PLANCHER_DU_PLAFOND_MS },
      { cible: ['src/a.test.ts'], plafond: PLAFOND_SUITE_COMPLETE_MS }
    ])
    expect(issue).toMatchObject({
      etat: 'verte',
      detail: expect.stringMatching(/verts rejoués seuls : src\/a\.test\.ts/)
    })
  })
})
