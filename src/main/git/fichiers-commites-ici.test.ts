import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fichiersCommitesIci } from './fichiers-commites-ici'

let racine = ''
let depot = ''
let copie = ''

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=essai', '-c', 'user.email=essai@example.invalid', ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )

function commiter(cwd: string, fichier: string, texte: string): void {
  mkdirSync(dirname(join(cwd, fichier)), { recursive: true })
  writeFileSync(join(cwd, fichier), texte)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-qm', `écrit ${fichier}`)
}

beforeEach(() => {
  racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-commites-ici-')))
  depot = join(racine, 'depot')
  copie = join(racine, 'copie')
  mkdirSync(depot)
  git(depot, 'init', '-q', '-b', 'main')
  commiter(depot, 'src/ancien.ts', 'a')
  git(depot, 'worktree', 'add', '-q', '--detach', copie)
})

afterEach(() => {
  rmSync(racine, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('fichiersCommitesIci', () => {
  it('nomme les fichiers des commits faits dans la copie, noms accentués compris', async () => {
    commiter(copie, 'src/cible.ts', 'b')
    commiter(copie, 'src/été.ts', 'c')
    expect((await fichiersCommitesIci(copie)).sort()).toEqual(['src/cible.ts', 'src/été.ts'])
  })

  it('ne compte pas un commit fait ailleurs puis ramené par une mise à jour', async () => {
    commiter(depot, 'src/collegue.ts', 'd')
    git(copie, 'merge', '-q', '--ff-only', 'main')
    expect(await fichiersCommitesIci(copie)).toEqual([])
  })

  it('ne dit rien du dossier principal, où d’autres fils commitent', async () => {
    expect(await fichiersCommitesIci(depot)).toEqual([])
  })

  it('ne dit rien hors d’un dépôt', async () => {
    expect(await fichiersCommitesIci(racine)).toEqual([])
  })
})
