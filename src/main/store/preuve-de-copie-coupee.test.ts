import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { WorktreeManager } from './worktree-manager'
import { git, roots, tempRepo } from './worktree-manager.test-helpers'

/* Un retrait coupé APRÈS que git a oublié la copie, mais AVANT que son fichier `.git` parte. */

afterEach(() => {
  for (const racine of roots.splice(0)) supprimerArbre(racine)
})

const ID = 'run-lien-mort-1'

type Preparation = (copie: string, repo: string) => void

function monter(preparer: Preparation = () => undefined): {
  wm: WorktreeManager
  copie: string
  repo: string
} {
  const repo = tempRepo()
  writeFileSync(join(repo, '.gitignore'), 'copies/\nfiches/\ncache/\n*.local\n')
  writeFileSync(join(repo, 'suivi.txt'), 'ligne 1\nligne 2\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  const wm = new WorktreeManager({
    baseRepo: repo,
    worktreeRoot: join(repo, 'fiches'),
    racineCopiesDeTaches: join(repo, 'copies'),
    disableAsyncOperations: true
  })
  const copie = wm.pathFor(ID)
  git(repo, 'worktree', 'add', '-q', '--detach', copie, 'HEAD')
  preparer(copie, repo)
  expect(wm.noterSuppressionCommencee(copie)).toBe(true)
  const lien = /gitdir:\s*(.+)/u.exec(readFileSync(join(copie, '.git'), 'utf8'))![1].trim()
  rmSync(lien, { recursive: true })
  return { wm, copie, repo }
}

const raisons = (wm: WorktreeManager): string =>
  wm
    .blocagesDeBalayage()
    .map((b) => b.detail)
    .join('\n')

const CAS_RETENUS: Array<[string, string, Preparation]> = [
  ['un fichier modifié', 'suivi.txt', (c) => writeFileSync(join(c, 'suivi.txt'), 'modifié')],
  ['un fichier neuf', 'neuf.txt', (c) => writeFileSync(join(c, 'neuf.txt'), 'unique')],
  ['un réglage ignoré', 'cle.local', (c) => writeFileSync(join(c, 'cle.local'), 'unique')],
  [
    'un commit que seule une référence passagère retient',
    'neuf.txt',
    (c, repo) => {
      writeFileSync(join(c, 'neuf.txt'), 'passager')
      git(c, 'add', '-A')
      git(c, 'commit', '-q', '-m', 'tour')
      git(repo, 'update-ref', 'refs/autowin/tour/x', git(c, 'rev-parse', 'HEAD'))
    }
  ]
]

describe('copie dont le fichier .git ne mène plus nulle part', () => {
  it('tout est dans le dépôt : la suppression est finie, dépôt intact', async () => {
    const { wm, copie, repo } = monter((c) => {
      // Fins de ligne de Windows, et un cache ignoré : rien de cela n'est un travail.
      writeFileSync(join(c, 'suivi.txt'), 'ligne 1\r\nligne 2\r\n')
      mkdirSync(join(c, 'cache'))
      writeFileSync(join(c, 'cache', 'x.bin'), 'compilé')
    })
    expect(await wm.reprendreSuppressionsCommenceesAsync()).toEqual([ID])
    expect(existsSync(copie)).toBe(false)
    expect(git(repo, 'status', '--porcelain')).toBe('')
  })

  it('un travail gardé par une photo de secours compte comme prouvé', async () => {
    const { wm, copie } = monter((c, repo) => {
      writeFileSync(join(c, 'neuf.txt'), 'travail mis de côté')
      git(c, 'add', '-A')
      git(c, 'commit', '-q', '-m', 'photo')
      git(repo, 'update-ref', 'refs/salvage/2026-12-27/copie/x', git(c, 'rev-parse', 'HEAD'))
    })
    expect(await wm.reprendreSuppressionsCommenceesAsync()).toEqual([ID])
    expect(existsSync(copie)).toBe(false)
  })

  it.each(CAS_RETENUS)('%s : la copie reste et la raison le nomme', async (_cas, nom, preparer) => {
    const { wm, copie } = monter(preparer)
    expect(await wm.reprendreSuppressionsCommenceesAsync()).toEqual([])
    expect(existsSync(join(copie, nom))).toBe(true)
    expect(existsSync(join(copie, '.git'))).toBe(true)
    expect(raisons(wm)).toContain(`1 fichier(s) absent(s) du dépôt : ${nom}`)
  })

  it('un lien qui désigne un autre dépôt : rien n’est effacé', async () => {
    const { wm, copie } = monter()
    // Windows refuse de réécrire un fichier caché : il est remplacé.
    rmSync(join(copie, '.git'))
    writeFileSync(join(copie, '.git'), 'gitdir: C:/ailleurs/.git/worktrees/x\n')
    expect(await wm.reprendreSuppressionsCommenceesAsync()).toEqual([])
    expect(existsSync(join(copie, 'suivi.txt'))).toBe(true)
    expect(raisons(wm)).toContain('ne désigne pas ce dépôt')
  })

  it('un point de reprise ou un agent vivant passe avant la preuve', async () => {
    const { wm, copie } = monter()
    wm.copiesProtegees = new Set([ID])
    expect(await wm.reprendreSuppressionsCommenceesAsync()).toEqual([])
    wm.copiesProtegees = new Set()
    wm.markProcess(ID, process.pid, true)
    expect(await wm.reprendreSuppressionsCommenceesAsync()).toEqual([])
    expect(existsSync(copie)).toBe(true)
  })

  it('la forme synchrone laisse la copie au passage suivant', () => {
    const { wm, copie } = monter()
    expect(wm.reprendreSuppressionsCommencees()).toEqual([])
    expect(existsSync(copie)).toBe(true)
  })
})
