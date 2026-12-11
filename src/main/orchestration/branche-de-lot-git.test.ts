import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { GitRunner } from '../runs/run-autoclose'
import { ouvrirLaBrancheDuLot, retirerLaBrancheDuLot } from './branche-de-lot-git'

/*
 * LA COPIE D'UN LOT À BRANCHE, sur un vrai dépôt git : elle s'ouvre sur la branche du lot partie
 * de sa base, sans toucher le dossier partagé (sa branche et ses fichiers non commités restent),
 * se reprend à la relance, et ne se retire que propre.
 */

const execAsync = promisify(execFile)
const runGit: GitRunner = async (args, cwd) =>
  (await execAsync('git', args, { cwd, windowsHide: true })).stdout

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()

function depotDeTest(): { depot: string; racine: string } {
  const racine = mkdtempSync(join(tmpdir(), 'branche-de-lot-'))
  const depot = join(racine, 'depot')
  execFileSync('git', ['init', '-q', '-b', 'dev', depot], { windowsHide: true })
  git(depot, 'config', 'user.email', 'test@example.invalid')
  git(depot, 'config', 'user.name', 'Test')
  writeFileSync(join(depot, 'a.txt'), 'base\n')
  git(depot, 'add', 'a.txt')
  git(depot, 'commit', '-q', '-m', 'base')
  // Le dossier partagé est sur une AUTRE branche, avec un fichier non commité : rien n'y bouge.
  git(depot, 'checkout', '-q', '-b', 'Feature/EnCours')
  writeFileSync(join(depot, 'a.txt'), 'travail non commité\n')
  return { depot, racine }
}

describe('ouvrirLaBrancheDuLot / retirerLaBrancheDuLot', () => {
  it('ouvre la copie sur une branche neuve partie de la base, sans toucher le dossier partagé', async () => {
    const { depot, racine } = depotDeTest()
    const dossier = join(racine, 'branches-de-lots', 'abc-1')
    const r = await ouvrirLaBrancheDuLot({
      depot,
      dossier,
      branche: 'Feature/A',
      base: 'dev',
      runGit
    })
    expect(r).toEqual({ ok: true, dossier, deja: false })
    expect(git(dossier, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('Feature/A')
    expect(git(dossier, 'rev-parse', 'HEAD')).toBe(git(depot, 'rev-parse', 'dev'))
    // Sans suivi de la base : un `git push` ne viserait pas dev.
    expect(() => git(dossier, 'rev-parse', '--abbrev-ref', '@{u}')).toThrow()
    expect(git(depot, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('Feature/EnCours')
    expect(git(depot, 'status', '--porcelain')).toBe('M a.txt')
  })

  it('reprend la copie déjà ouverte sur sa branche (relance du lot)', async () => {
    const { depot, racine } = depotDeTest()
    const dossier = join(racine, 'branches-de-lots', 'abc-1')
    await ouvrirLaBrancheDuLot({ depot, dossier, branche: 'Feature/A', base: 'dev', runGit })
    const r = await ouvrirLaBrancheDuLot({
      depot,
      dossier,
      branche: 'Feature/A',
      base: 'dev',
      runGit
    })
    expect(r).toEqual({ ok: true, dossier, deja: true })
  })

  it('une branche déjà là (lot dont elle dépend) se reprend telle quelle comme base', async () => {
    const { depot, racine } = depotDeTest()
    const premier = join(racine, 'branches-de-lots', 'abc-1')
    await ouvrirLaBrancheDuLot({
      depot,
      dossier: premier,
      branche: 'Feature/A',
      base: 'dev',
      runGit
    })
    writeFileSync(join(premier, 'b.txt'), 'lot 1\n')
    git(premier, 'add', 'b.txt')
    git(premier, 'commit', '-q', '-m', 'feat: lot 1 [#1]')
    const second = join(racine, 'branches-de-lots', 'abc-2')
    const r = await ouvrirLaBrancheDuLot({
      depot,
      dossier: second,
      branche: 'Feature/B',
      base: 'Feature/A',
      runGit
    })
    expect(r.ok).toBe(true)
    expect(existsSync(join(second, 'b.txt'))).toBe(true)
  })

  it('refuse un dossier occupé par autre chose, et une base inconnue', async () => {
    const { depot, racine } = depotDeTest()
    const occupe = await ouvrirLaBrancheDuLot({
      depot,
      dossier: racine,
      branche: 'Feature/A',
      base: 'dev',
      runGit
    })
    expect(occupe.ok).toBe(false)
    if (!occupe.ok) expect(occupe.erreur).toMatch(/existe déjà sans être la copie/)
    const inconnue = await ouvrirLaBrancheDuLot({
      depot,
      dossier: join(racine, 'branches-de-lots', 'abc-9'),
      branche: 'Feature/Z',
      base: 'pas-une-branche',
      runGit
    })
    expect(inconnue.ok).toBe(false)
    if (!inconnue.ok) expect(inconnue.erreur).toMatch(/git worktree add/)
  })

  it('le retrait garde une copie qui porte du travail non commité, retire une copie propre', async () => {
    const { depot, racine } = depotDeTest()
    const dossier = join(racine, 'branches-de-lots', 'abc-1')
    await ouvrirLaBrancheDuLot({ depot, dossier, branche: 'Feature/A', base: 'dev', runGit })
    writeFileSync(join(dossier, 'brouillon.txt'), 'pas commité\n')
    const garde = await retirerLaBrancheDuLot({ depot, dossier, runGit })
    expect(garde.ok).toBe(false)
    expect(existsSync(join(dossier, 'brouillon.txt'))).toBe(true)
    git(dossier, 'add', 'brouillon.txt')
    git(dossier, 'commit', '-q', '-m', 'feat: brouillon [#1]')
    expect(await retirerLaBrancheDuLot({ depot, dossier, runGit })).toEqual({
      ok: true,
      fait: 'retiree'
    })
    expect(existsSync(dossier)).toBe(false)
    // La branche et son commit restent dans le dépôt.
    expect(git(depot, 'log', '-1', '--format=%s', 'Feature/A')).toBe('feat: brouillon [#1]')
    expect(await retirerLaBrancheDuLot({ depot, dossier, runGit })).toEqual({
      ok: true,
      fait: 'absente'
    })
  })

  it('les lots d’une vague ouvrent leur copie l’un après l’autre dans le même dépôt', async () => {
    let enCours = 0
    let auPlus = 0
    const lent: GitRunner = async (args) => {
      enCours += 1
      auPlus = Math.max(auPlus, enCours)
      await new Promise((r) => setTimeout(r, 5))
      enCours -= 1
      if (args[0] === 'rev-parse') throw new Error('branche absente')
      return ''
    }
    const ouvertures = [1, 2, 3].map((n) =>
      ouvrirLaBrancheDuLot({
        depot: 'D:/depot-fictif',
        dossier: `D:/depot-fictif-lots/${n}`,
        branche: `Feature/L${n}`,
        base: 'origin/dev',
        runGit: lent,
        existe: () => false
      })
    )
    expect((await Promise.all(ouvertures)).every((r) => r.ok)).toBe(true)
    expect(auPlus).toBe(1)
  })
})
