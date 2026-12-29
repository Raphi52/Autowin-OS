import { rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorktreeManager } from './worktree-manager'
import { dossierGitSurDisque } from './worktree-manager-outils'
import {
  git,
  manager,
  nettoyerRacines,
  racineDe,
  roots,
  tempRepo
} from './worktree-manager.test-helpers'

/**
 * Les références de compensation se posent et se retirent en UNE commande git. Ce regroupement ne vaut
 * que si la condition de chaque référence tient encore : ce qu'un autre processus a changé depuis la
 * lecture fait tout refuser, et rien n'est perdu.
 */

afterEach(() => {
  vi.unstubAllEnvs()
  nettoyerRacines()
})

const REF_A = 'refs/autowin/compensations/agent/g1/before-index'
const REF_B = 'refs/autowin/compensations/agent/g1/before-worktree'

function depot(): {
  repo: string
  wm: WorktreeManager
  hooks: string
  ancien: string
  neuf: string
} {
  const repo = tempRepo()
  const ancien = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'autre')
  const neuf = git(repo, 'rev-parse', 'HEAD')
  return { repo, wm: manager(repo), hooks: join(repo, '.git', 'sans-crochet'), ancien, neuf }
}

const lire = (wm: WorktreeManager): Record<string, string> =>
  Object.fromEntries(wm.lireRefs(['refs/autowin/compensations/']) ?? [])

describe('transactionDeRefs — toutes les références, ou aucune', () => {
  it('retrait : une référence changée par un autre processus depuis sa lecture → rien n’est retiré', () => {
    const { repo, wm, hooks, ancien, neuf } = depot()
    git(repo, 'update-ref', REF_A, ancien)
    git(repo, 'update-ref', REF_B, ancien)
    const lues = [...wm.lireRefs(['refs/autowin/compensations/'])!].map(([ref, sha]) => ({
      ref,
      sha
    }))
    git(repo, 'update-ref', REF_B, neuf)

    expect(wm.transactionDeRefs(hooks, 'delete', lues)).toBe(false)
    expect(lire(wm)).toEqual({ [REF_A]: ancien, [REF_B]: neuf })
  })

  it('retrait : des références inchangées partent ensemble', () => {
    const { repo, wm, hooks, ancien, neuf } = depot()
    git(repo, 'update-ref', REF_A, ancien)
    git(repo, 'update-ref', REF_B, neuf)

    const lues = [...wm.lireRefs(['refs/autowin/compensations/'])!].map(([ref, sha]) => ({
      ref,
      sha
    }))
    expect(wm.transactionDeRefs(hooks, 'delete', lues)).toBe(true)
    expect(lire(wm)).toEqual({})
  })

  it('pose : une référence déjà prise → aucune n’est posée ni écrasée', () => {
    const { repo, wm, hooks, ancien, neuf } = depot()
    git(repo, 'update-ref', REF_B, ancien)
    const voulues = [REF_A, REF_B].map((ref) => ({ ref, sha: neuf }))

    expect(wm.transactionDeRefs(hooks, 'create', voulues)).toBe(false)
    expect(lire(wm)).toEqual({ [REF_B]: ancien })
  })

  it('pose : des références libres se posent ensemble', () => {
    const { wm, hooks, ancien, neuf } = depot()
    const voulues = [
      { ref: REF_A, sha: ancien },
      { ref: REF_B, sha: neuf }
    ]
    expect(wm.transactionDeRefs(hooks, 'create', voulues)).toBe(true)
    expect(lire(wm)).toEqual({ [REF_A]: ancien, [REF_B]: neuf })
  })

  it('git sort en 0 sans avoir validé → ce n’est pas une réussite', () => {
    const { repo, hooks, ancien } = depot()
    const racine = join(repo, '.git', 'worktrees-test')
    const wm = new WorktreeManager({
      baseRepo: repo,
      worktreeRoot: racine,
      racineCopiesDeTaches: racineDe(racine),
      tryGitFn: () => ({ code: 0, stdout: 'start: ok\n', stderr: '' })
    })
    expect(wm.transactionDeRefs(hooks, 'create', [{ ref: REF_A, sha: ancien }])).toBe(false)
  })
})

describe('dossierGitSurDisque — lu à chaque appel, jamais mémorisé', () => {
  it('désigne le dossier git propre à la racine, dépôt principal comme copie liée', () => {
    const repo = tempRepo()
    const copie = `${repo}-liee`
    roots.push(copie)
    git(repo, 'worktree', 'add', '-q', '--detach', copie)
    for (const racine of [repo, copie]) {
      expect(git(racine, 'rev-parse', '--path-format=absolute', '--git-dir')).toBe(
        git(dossierGitSurDisque(racine)!, 'rev-parse', '--path-format=absolute', '--git-dir')
      )
    }
  })

  it('voit une opération commencée, puis finie, par un autre processus entre deux contrôles', () => {
    const { repo, wm } = depot()
    const marqueur = join(repo, '.git', 'MERGE_HEAD')
    expect(wm.operationInProgress(repo)).toBeUndefined()
    writeFileSync(marqueur, git(repo, 'rev-parse', 'HEAD'))
    expect(wm.operationInProgress(repo)).toEqual([])
    rmSync(marqueur)
    expect(wm.operationInProgress(repo)).toBeUndefined()
  })

  it('laisse git répondre quand l’index ou le dossier est déplacé, ou hors d’une racine', () => {
    const { repo, wm } = depot()
    expect(dossierGitSurDisque(join(repo, 'absent'))).toBeUndefined()
    const index = resolve(repo, 'autre.index')
    vi.stubEnv('GIT_INDEX_FILE', index)
    expect(dossierGitSurDisque(repo)).toBeUndefined()
    expect(wm.cheminsDuDossierGit(repo, ['index']).map((c) => resolve(c))).toEqual([index])
  })
})
