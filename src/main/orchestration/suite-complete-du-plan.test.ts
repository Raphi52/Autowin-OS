import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { ouvrirNodeDeLApp, type NodeDeLApp } from '../verify/node-de-l-app'
import {
  jouerLaSuiteComplete,
  PLAFOND_MAX_D_UNE_SELECTION_MS,
  PLAFOND_SUITE_COMPLETE_MS,
  SILENCE_MAX_MS,
  SUITE_DE_NUIT,
  type ContexteDuPlan
} from './suite-complete-du-plan'

vi.setConfig({ testTimeout: 180_000 })

const SELECTION = { silenceMs: SILENCE_MAX_MS, totalMs: PLAFOND_MAX_D_UNE_SELECTION_MS }
const SUITE_ENTIERE = { silenceMs: SILENCE_MAX_MS, totalMs: PLAFOND_SUITE_COMPLETE_MS }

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

  it('joue les tests sous le Node de l’app, le dit au juge, puis range son lanceur', async () => {
    const electron = join(
      process.cwd(),
      'node_modules',
      'electron',
      'dist',
      process.platform === 'win32' ? 'electron.exe' : 'electron'
    )
    const repo = depot({
      'package.json': JSON.stringify({ scripts: { test: 'node juge.mjs' } }),
      'juge.mjs':
        "if (!process.versions.electron) { console.log('ECHEC sous le node du poste ' + process.version); process.exit(1) }\n"
    })
    const ouverts: NodeDeLApp[] = []
    const nodeDeLApp = (): NodeDeLApp | undefined => {
      const node = ouvrirNodeDeLApp(electron, { ...process.versions, electron: '0.0.0-test' })
      if (node) ouverts.push(node)
      return node
    }
    const issue = await jouerLaSuiteComplete(
      bus(repo),
      repo,
      Date.now(),
      [],
      undefined,
      undefined,
      { nodeDeLApp }
    )
    expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringMatching(/de l’app/) })
    expect(ouverts).toHaveLength(1)
    expect(existsSync(ouverts[0].dossier)).toBe(false)
  })

  it('sans node de l’app, joue sous le node du poste et le dit au juge', async () => {
    const repo = sansVitest('bon')
    // Explicite : ce fichier peut lui-même tourner sous Electron, où le défaut ouvrirait le node de l’app.
    const issue = await jouerLaSuiteComplete(
      bus(repo),
      repo,
      Date.now(),
      [],
      undefined,
      undefined,
      { nodeDeLApp: () => undefined }
    )
    expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringMatching(/node du poste/) })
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

  it('a ses propres bornes, et une coupure est indisponible et dit laquelle a joué', async () => {
    const repo = sansVitest('bon')
    const b = bus(repo)
    const mesurer = vi.fn(async () => ({
      allowed: true,
      ok: false,
      exitCode: null,
      command: 'npm test',
      output: '',
      parPortee: false,
      coupure: 'coupée à la borne X'
    }))
    b.mesurerAvecRapport = mesurer
    expect(await jouerLaSuiteComplete(b, repo, Date.now())).toMatchObject({
      etat: 'indisponible',
      detail: expect.stringMatching(/npm test : coupée à la borne X\./)
    })
    expect(mesurer.mock.calls[0]).toContainEqual(SUITE_ENTIERE)

    // La nuit, tout se joue sous les mêmes bornes, et le compte rendu dit pourquoi.
    expect(await jouerLaSuiteComplete(b, repo, Date.now(), [], SUITE_DE_NUIT)).toMatchObject({
      detail: expect.stringMatching(/Suite entière : contrôle de chaque nuit/)
    })
    expect(mesurer.mock.calls[1]).toContainEqual(SUITE_ENTIERE)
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

  it('garde le message d’un rouge sous charge : son rejeu vert ne dirait plus sa cause', async () => {
    const issue = await monde('', `charge:${B}`).jouer()
    expect(issue.detail).toContain(`${B} (cas : AssertionError: non)`)
  })

  it('le garde aussi quand un rouge ancien reste à côté', async () => {
    const issue = await monde(`rouge:${A}`, `rouge:${A} charge:${B}`).jouer()
    expect(issue).toMatchObject({ etat: 'verte' })
    expect(issue.detail).toContain(`Verts rejoués seuls : ${B} (cas : AssertionError: non)`)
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
    const passages: Array<{ cible: string[]; plafond?: object }> = []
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
      /** Par défaut, le dépôt de l'app : ce qu'aucun test lié ne regarde, sa suite de nuit le juge. */
      jouer: (
        fils: string[],
        filDuRun?: (run: string) => string | undefined,
        contexte: ContexteDuPlan = { laNuitRattrape: true }
      ) => jouerLaSuiteComplete(b, repo, CREE_LE, fils, undefined, filDuRun, contexte)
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

  /*
   * L'app commite elle-même un lot sous `agent <run>: …`, sans le numéro du fil. Sur trois lots, seul
   * celui commité à la main était reconnu : la suite aurait été dite verte pour les trois.
   */
  it('reconnaît les commits que l’app pose pour un run, et garde ceux qu’elle ne sait pas attribuer', async () => {
    const m = planVitest([
      { message: 'fix: à la main (conv-1)', fichiers: { 'src/x.test.ts': '\n' } },
      {
        message: 'agent run-lot-1: /build Le lot 2',
        fichiers: { 'src/a.ts': 'export const a = 2\n' }
      },
      { message: 'agent run-autre-1: ailleurs', fichiers: { 'src/style.css': '.y {}\n' } },
      {
        message: 'agent run-oublie-1: fiche disparue',
        fichiers: { 'src/b.ts': 'export const b = 2\n' }
      }
    ])
    const fils: Record<string, string> = { 'run-lot-1': 'conv-2', 'run-autre-1': 'conv-99' }
    const issue = await m.jouer(['conv-1', 'conv-2', 'conv-3'], (run) => fils[run])
    expect(m.passages[0].cible).toEqual(['src/a.test.ts', 'src/b.test.ts', 'src/x.test.ts'])
    // Un lot sans commit n'a pas été regardé : le juge doit le savoir.
    expect(issue.detail).toMatch(/aucun commit retrouvé pour conv-3/i)
    expect(issue.detail).not.toMatch(/retrouvé pour conv-[12]/i)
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
    expect(m.passages[0]).toEqual({ cible: [], plafond: SUITE_ENTIERE })
    expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringMatching(/suite entière/i) })
    expect(issue.detail).toMatch(motif)
    expect(issue.detail).toMatch(/15 min de silence ou 240 min en tout.*durée : \d+ min/i)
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

  /*
   * UN FICHIER SANS TEST CIBLÉ. À l'entrée d'un lot, il passe sur la promesse que la fin du plan le jugera :
   * rejouer ici les mêmes tests ciblés rendait un vert que rien n'avait vérifié.
   */
  describe('un projet sans vitest qui déclare test:cibles', () => {
    /** `npm test` laisse une trace dans le dépôt : elle dit si la suite entière a tourné. */
    async function finDePlan(
      fichiers: Record<string, string>,
      suite: 'verte' | 'rouge',
      laNuitRattrape = false
    ) {
      const trace = join(mkdtempSync(join(tmpdir(), 'suite-plan-trace-')), 'jouee.txt')
      temporaires.push(dirname(trace))
      const repo = depot({
        'package.json': JSON.stringify({
          scripts: { test: 'node suite.mjs', 'test:cibles': 'node cibles.mjs' }
        }),
        'suite.mjs': `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(trace)}, '')
console.log('tests/test_banc.gd')
process.exit(${suite === 'verte' ? 0 : 1})
`,
        'cibles.mjs': `import { readFileSync, writeFileSync } from 'node:fs'
const [liste, versLeRapport] = process.argv.slice(2)
const fichiers = readFileSync(liste, 'utf8').split('\\n').filter(Boolean)
writeFileSync(versLeRapport, JSON.stringify({ couvertures: Object.fromEntries(fichiers.map((f) => [f, f === 'jeu.gd' ? ['tests/test_jeu.gd'] : []])), enEchec: [] }))
`,
        'tests/test_jeu.gd': 'extends Node',
        'jeu.gd': 'extends Node'
      })
      ecrire(repo, fichiers)
      git(repo, 'add', '-A')
      git(repo, 'commit', '-q', '-m', 'feat: le lot (conv-1)')
      const issue = await jouerLaSuiteComplete(
        bus(repo),
        repo,
        Date.parse('2000-01-01'),
        ['conv-1'],
        undefined,
        undefined,
        { laNuitRattrape }
      )
      return { issue, suiteEntiereJouee: existsSync(trace) }
    }
    const JEU = { 'jeu.gd': 'extends Node2D' }
    const IMAGE = { 'art/logo.png': 'x' }

    it('tous ses fichiers couverts : leurs tests suffisent', async () => {
      const { issue, suiteEntiereJouee } = await finDePlan(JEU, 'rouge')
      expect(issue).toMatchObject({ etat: 'verte', detail: expect.stringMatching(/test:cibles/) })
      expect(issue.detail).toMatch(/pas la suite entière/)
      expect(suiteEntiereJouee).toBe(false)
    })

    it.each([
      ['un fichier sur deux sans test ciblé', { ...JEU, ...IMAGE }],
      ['aucun fichier couvert', IMAGE]
    ])('%s : la suite entière juge, rouge comme verte', async (_, fichiers) => {
      const rouge = await finDePlan(fichiers, 'rouge')
      expect(rouge.issue).toMatchObject({
        etat: 'rouge',
        detail: expect.stringMatching(/test_banc\.gd/)
      })
      const verte = await finDePlan(fichiers, 'verte')
      expect(verte.issue).toMatchObject({
        etat: 'verte',
        detail: expect.stringMatching(/npm test : code 0.*suite entière.*art\/logo\.png/i)
      })
      expect([rouge.suiteEntiereJouee, verte.suiteEntiereJouee]).toEqual([true, true])
    })

    it('la suite de nuit couvre ce projet : le fichier lui est laissé, et nommé', async () => {
      const { issue, suiteEntiereJouee } = await finDePlan({ ...JEU, ...IMAGE }, 'rouge', true)
      expect(issue).toMatchObject({
        etat: 'verte',
        detail: expect.stringMatching(/art\/logo\.png.*suite de nuit/)
      })
      expect(suiteEntiereJouee).toBe(false)
    })

    it.each([
      ['aucun couvert', {}],
      ['un seul couvert', JEU]
    ])('nomme chaque fichier sans test ciblé, même nombreux : %s', async (_cas, couverts) => {
      const images = Array.from({ length: 30 }, (_, i) => `art/image-${i}.png`)
      const fichiers = { ...couverts, ...Object.fromEntries(images.map((f) => [f, 'x'])) }
      const { issue } = await finDePlan(fichiers, 'verte', true)
      expect(images.filter((f) => !issue.detail.includes(f))).toEqual([])
    })
  })

  it('vitest : un fichier sans test lié fait jouer la suite entière, sauf si la nuit le rattrape', async () => {
    const lot = [
      {
        message: 'fix: le lot (conv-1)',
        fichiers: { 'src/a.ts': 'export const a = 5\n', 'art/logo.png': 'x' }
      }
    ]
    const sansNuit = planVitest(lot)
    const issue = await sansNuit.jouer(['conv-1'], undefined, { laNuitRattrape: false })
    expect(sansNuit.passages).toEqual([{ cible: [], plafond: SUITE_ENTIERE }])
    expect(issue).toMatchObject({
      etat: 'verte',
      detail: expect.stringMatching(/suite entière.*art\/logo\.png/i)
    })

    const avecNuit = planVitest(lot)
    const laissee = await avecNuit.jouer(['conv-1'])
    expect(avecNuit.passages).toEqual([{ cible: ['src/a.test.ts'], plafond: SELECTION }])
    expect(laissee.detail).toMatch(/art\/logo\.png.*suite de nuit/)
  })

  /* Une liste coupée (« et 4 autres ») laissait des fichiers que ni test, ni juge, ni personne ne regardait. */
  it.each([
    ['laissés à la nuit', true],
    ['qui font jouer la suite entière', false]
  ])('nomme chaque fichier sans test, même nombreux : %s', async (_cas, laNuitRattrape) => {
    const images = Array.from({ length: 30 }, (_, i) => `art/image-${i}.png`)
    const seulesImages = Object.fromEntries(images.map((f) => [f, 'x']))
    for (const fichiers of [
      seulesImages,
      { ...seulesImages, 'src/a.ts': 'export const a = 8\n' }
    ]) {
      const m = planVitest([{ message: 'fix: le lot (conv-1)', fichiers }])
      const { detail } = await m.jouer(['conv-1'], undefined, { laNuitRattrape })
      expect(images.filter((f) => !detail.includes(f))).toEqual([])
    }
  })

  /* Le chef commite aussi du travail du plan, parfois un lot entier : son fil n'est celui d'aucun lot. */
  it('compte les commits du chef, à la main comme par un run', async () => {
    const m = planVitest([
      { message: 'fix: un lot (conv-1)', fichiers: { 'src/x.test.ts': '\n' } },
      {
        message: 'fix: repris par le chef (conv-9)',
        fichiers: { 'src/a.ts': 'export const a = 6\n' }
      },
      { message: 'agent run-chef-1: suite', fichiers: { 'src/b.ts': 'export const b = 6\n' } }
    ])
    const issue = await m.jouer(
      ['conv-1'],
      (run) => (run === 'run-chef-1' ? 'conv-9' : undefined),
      {
        laNuitRattrape: true,
        chefs: ['conv-9']
      }
    )
    expect(m.passages[0].cible).toEqual(['src/a.test.ts', 'src/b.test.ts', 'src/x.test.ts'])
    expect(issue.detail).toMatch(/3 commits de ses lots et du chef/)
  })

  it('un chef sans commit n’est pas un manque ; des lots sans commit le restent', async () => {
    const lot = { message: 'fix: un lot (conv-1)', fichiers: { 'src/x.test.ts': '\n' } }
    const contexte = { laNuitRattrape: true, chefs: ['conv-9'] }
    const sansChef = await planVitest([lot]).jouer(['conv-1'], undefined, contexte)
    expect(sansChef.detail).not.toMatch(/conv-9|aucun commit/i)

    // Les seuls commits du chef ne disent rien des fichiers des lots : le doute garde la suite entière.
    const m = planVitest([
      { message: 'fix: le chef (conv-9)', fichiers: { 'src/a.ts': 'export const a = 7\n' } }
    ])
    const issue = await m.jouer(['conv-1'], undefined, contexte)
    expect(m.passages[0]).toEqual({ cible: [], plafond: SUITE_ENTIERE })
    expect(issue.detail).toMatch(/aucun commit des lots \(conv-1\)/)
  })

  it('les bornes d’une sélection ne dépendent pas de son nombre de fichiers', async () => {
    const m = planVitest([
      { message: 'fix: le lot (conv-1)', fichiers: { 'src/a.ts': 'export const a = 3\n' } }
    ])
    const issue = await m.jouer(['conv-1'])
    expect(m.passages[0]).toEqual({ cible: ['src/a.test.ts'], plafond: SELECTION })
    expect(issue.detail).toMatch(/15 min de silence ou 120 min en tout/i)
    // Le plus long fichier mesuré (285 s) peut n'écrire qu'à sa fin : le silence permis le couvre.
    expect(SILENCE_MAX_MS).toBeGreaterThan(2 * 285_000)
  })

  it('les bornes données par l’appelant passent telles quelles, même pour une longue liste', async () => {
    const repo = depot({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }) })
    const b = bus(repo)
    const lancer = vi
      .spyOn(b, 'spawnVerify')
      .mockResolvedValue({ allowed: true, ok: true, exitCode: 0, command: 'vitest', output: '' })
    const longue = Array.from(
      { length: 400 },
      (_, i) => `src/un-dossier-assez-long/fichier-${i}.test.ts`
    )
    await b.mesurerAvecRapport(repo, longue, undefined, undefined, SELECTION)
    expect(lancer.mock.calls[0][6]).toEqual(SELECTION)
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

  it('garde le rejeu seul des rouges sous charge, avec les mêmes bornes', async () => {
    const m = planVitest([
      {
        message: 'fix: le lot (conv-1)',
        fichiers: { 'src/a.ts': 'export const a = 4\n', 'src/b.ts': 'export const b = 4\n' }
      }
    ])
    m.sousCharge.push('src/a.test.ts')
    const issue = await m.jouer(['conv-1'])
    expect(m.passages).toEqual([
      { cible: ['src/a.test.ts', 'src/b.test.ts'], plafond: SELECTION },
      { cible: ['src/a.test.ts'], plafond: SELECTION }
    ])
    expect(issue).toMatchObject({
      etat: 'verte',
      detail: expect.stringMatching(/verts rejoués seuls : src\/a\.test\.ts/)
    })
  })
})

/*
 * DE BOUT EN BOUT, AVEC UN VRAI PROCESSUS : une suite verte était coupée à 10 min alors qu'elle écrivait.
 * Seules les durées sont réduites au moment du lancement ; choix des bornes, coupure et message sont ceux
 * de l'app. `suite` remplace vitest (ou `test:cibles`) par un petit programme.
 */
describe('la suite de fin de plan n’est coupée que muette, ou à la borne totale', () => {
  /** Une ligne toutes les 300 ms pendant 9 s : quinze minutes à l'échelle, au-delà des 10 min d'avant. */
  const AVANCE = `const { writeFileSync } = require('node:fs')
const vers = process.argv.find((a) => a.startsWith('--outputFile=')).slice(13)
const rapport = ${JSON.stringify(rapport('.', ['src/a.test.ts'], []))}
let n = 0
const t = setInterval(() => {
  console.log('fichier ' + n)
  if (++n < 30) return
  clearInterval(t)
  writeFileSync(vers, rapport)
}, 300)`
  const MUETTE = 'setInterval(() => {}, 1000)'
  const BAVARDE = "setInterval(() => console.log('encore'), 100)"

  async function jouer(
    suite: string,
    reduire: { silence: number; total: number },
    scripts: Record<string, string> = { test: 'vitest run' }
  ) {
    const repo = depot({
      'package.json': JSON.stringify({ scripts }),
      'cibles.cjs': suite,
      'src/a.ts': 'export const a = 1\n',
      'src/a.test.ts': "import { a } from './a'\n"
    })
    ecrire(repo, { 'src/a.ts': 'export const a = 2\n' })
    git(repo, 'commit', '-q', '-am', 'fix: le lot (conv-1)')
    ecrire(repo, {
      'node_modules/.bin/vitest.cmd': '@node "%~dp0suite.cjs" %*\r\n',
      'node_modules/.bin/suite.cjs': suite
    })
    const b = bus(repo)
    const lancer = b.spawnVerify.bind(b)
    b.spawnVerify = (argv, cwd, label, dire, signal, binDir, plafond) =>
      lancer(
        argv,
        cwd,
        label,
        dire,
        signal,
        binDir,
        typeof plafond === 'object'
          ? {
              silenceMs: plafond.silenceMs / reduire.silence,
              totalMs: plafond.totalMs / reduire.total
            }
          : (plafond ?? 600_000) / reduire.silence
      )
    return jouerLaSuiteComplete(b, repo, Date.parse('2000-01-01'), ['conv-1'])
  }

  it.runIf(process.platform === 'win32')(
    'une suite qui écrit encore au-delà de l’ancien plafond va au bout',
    async () => {
      expect(await jouer(AVANCE, { silence: 100, total: 100 })).toMatchObject({
        etat: 'verte',
        detail: expect.stringMatching(/1 tests verts/)
      })
    }
  )

  it.runIf(process.platform === 'win32')(
    'une suite muette est coupée, et le message nomme le silence',
    async () => {
      const issue = await jouer(MUETTE, { silence: 300, total: 100 })
      expect(issue).toMatchObject({
        etat: 'indisponible',
        detail: expect.stringMatching(/coupée après un silence de 3 s/)
      })
      expect(issue.detail).not.toMatch(/borne totale/)
    }
  )

  it.runIf(process.platform === 'win32')(
    'une suite bavarde sans fin est coupée, et le message nomme la borne totale',
    async () => {
      const issue = await jouer(BAVARDE, { silence: 60, total: 1_800 })
      expect(issue).toMatchObject({
        etat: 'indisponible',
        detail: expect.stringMatching(/coupée à la borne totale de 4 s/)
      })
      expect(issue.detail).not.toMatch(/après un silence/)
    }
  )

  it.runIf(process.platform === 'win32')(
    'une suite coupée cite ses dernières lignes, sans jamais les lire comme un vert ou un rouge',
    async () => {
      const issue = await jouer(
        `console.log(' ✓ src/b.test.ts (3 tests)')
console.log(' ❯ src/a.test.ts (2 tests | 1 failed)')
console.log(' Tests  1 failed | 4 passed (5)')
setInterval(() => {}, 1000)`,
        { silence: 300, total: 100 }
      )
      expect(issue.etat).toBe('indisponible')
      expect(issue.detail).toMatch(
        /coupée après un silence de 3 s.*Dernières lignes avant la coupure : ✓ src\/b\.test\.ts \(3 tests\) \| ❯ src\/a\.test\.ts.* \| Tests {2}1 failed \| 4 passed \(5\)\./
      )
      // Le préambule du plafond parle de la coupure, pas de la suite.
      expect(issue.detail).not.toMatch(/Ne relance pas/)
    }
  )

  it.runIf(process.platform === 'win32')(
    'une suite coupée nomme les fichiers commencés et jamais finis, avec le vrai vitest',
    async () => {
      const repo = depot({
        'package.json': JSON.stringify({ type: 'module', scripts: { test: 'vitest run' } }),
        '.gitignore': 'node_modules\n',
        'src/a.ts': 'export const a = 1\n',
        'src/fini.test.ts':
          "import { it } from 'vitest'\nimport { a } from './a'\nit('finit', () => void a)\n",
        'src/fige.test.ts':
          "import { it } from 'vitest'\nimport { a } from './a'\nit('fige', () => new Promise(() => setInterval(() => a, 1000)), 0)\n"
      })
      ecrire(repo, { 'src/a.ts': 'export const a = 2\n' })
      git(repo, 'commit', '-q', '-am', 'fix: le lot (conv-1)')
      symlinkSync(join(process.cwd(), 'node_modules'), join(repo, 'node_modules'), 'junction')
      const b = bus(repo)
      const lancer = b.spawnVerify.bind(b)
      // Coupée sur un fait, pas sur une durée : un fichier fini, l'autre commencé.
      b.spawnVerify = async (argv, cwd, label, dire, _signal, binDir, plafond) => {
        const suivi = argv
          .find((a) => a.endsWith('suivi.mjs'))!
          .slice('--reporter='.length)
          .replace(/mjs$/, 'txt')
        const coupe = new AbortController()
        const enCours = lancer(argv, cwd, label, dire, coupe.signal, binDir, plafond)
        await attendreQue(() => {
          const lu = existsSync(suivi) ? readFileSync(suivi, 'utf8') : ''
          return /^-.*fini\.test\.ts$/m.test(lu) && /^\+.*fige\.test\.ts$/m.test(lu)
        })
        coupe.abort()
        return { ...(await enCours), coupure: 'coupée à la borne X' }
      }
      expect(
        await jouerLaSuiteComplete(b, repo, Date.parse('2000-01-01'), ['conv-1'])
      ).toMatchObject({
        etat: 'indisponible',
        detail: expect.stringMatching(
          /coupée à la borne X\. Commencés et jamais finis : src\/fige\.test\.ts\./
        )
      })
    }
  )

  it('les tests ciblés d’un projet sans vitest suivent les mêmes bornes, et une coupure n’est pas un rouge', async () => {
    const issue = await jouer(
      BAVARDE,
      { silence: 60, total: 1_800 },
      { test: 'node -e "process.exit(1)"', 'test:cibles': 'node cibles.cjs' }
    )
    expect(issue).toMatchObject({
      etat: 'indisponible',
      detail: expect.stringMatching(/test:cibles : coupée à la borne totale de 4 s/)
    })
  })
})
