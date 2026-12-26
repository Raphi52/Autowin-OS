import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { jouerLaSuiteComplete, PLAFOND_SUITE_COMPLETE_MS } from './suite-complete-du-plan'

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
