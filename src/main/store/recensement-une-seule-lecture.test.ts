import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, nettoyerRacines, racineDe, tempRepo } from './worktree-manager.test-helpers'
import { WorktreeManager } from './worktree-manager'
import { defaultGit } from './worktree-manager-outils'

/**
 * LE RECENSEMENT NE PAIE QUE CE QU'IL NE SAIT PAS DÉJÀ. Il repart à chaque référence git qui bouge : avec
 * plusieurs lots en route, 465 commandes git par relevé occupaient le poste presque sans arrêt.
 */
function banc(): { repo: string; wm: WorktreeManager; appels: string[][] } {
  const repo = tempRepo()
  const appels: string[][] = []
  const worktreeRoot = join(repo, '..', 'copies')
  const wm = new WorktreeManager({
    baseRepo: repo,
    worktreeRoot,
    racineCopiesDeTaches: racineDe(worktreeRoot),
    disableAsyncOperations: true,
    git: (dossier, args) => {
      appels.push(args)
      return defaultGit(dossier, args)
    }
  })
  return { repo, wm, appels }
}

/** Un commit absent de la base, posé sur `ref`. */
function travailSur(repo: string, ref: string, fichier: string): void {
  const base = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, fichier), `contenu de ${fichier}\n`)
  git(repo, 'add', fichier)
  git(repo, 'commit', '-q', '-m', `travail ${fichier}`)
  git(repo, 'update-ref', ref, git(repo, 'rev-parse', 'HEAD'))
  git(repo, 'reset', '-q', '--hard', base)
}
const compares = (appels: string[][]): number => appels.filter(([c]) => c === 'cherry').length

describe('recensement des travaux non publiés : une lecture, puis le tri, puis le contenu', () => {
  afterEach(() => nettoyerRacines())

  it('un travail déjà trié n’est plus comparé, et reste tu', () => {
    const { repo, wm, appels } = banc()
    for (const n of [1, 2, 3]) {
      travailSur(repo, `refs/autowin/integration/run-${n}`, `attente-${n}.txt`)
      wm.marquerTravailTrie(`run-${n}`)
    }
    travailSur(repo, 'refs/autowin/rescue/run-9', 'sauve.txt')
    appels.length = 0
    expect(wm.travauxNonPublies()).toEqual(['run-9'])
    expect(compares(appels)).toBe(1)
  })

  it('une référence que la base contient déjà n’est pas comparée', () => {
    const { repo, wm, appels } = banc()
    git(repo, 'update-ref', 'refs/autowin/rescue/run-1', git(repo, 'rev-parse', 'HEAD'))
    git(repo, 'update-ref', 'refs/autowin/integration/run-2', git(repo, 'rev-parse', 'HEAD'))
    expect(wm.travauxNonPublies()).toEqual([])
    expect(compares(appels)).toBe(0)
  })

  it('la liste et son aperçu sortent du même relevé', async () => {
    const { repo, wm, appels } = banc()
    travailSur(repo, 'refs/autowin/rescue/run-1', 'sauve.txt')
    const { ids, apercu } = await wm.recensementNonPubliesAsync('HEAD', 6)
    expect(ids).toEqual(['run-1'])
    expect(apercu).toMatchObject([{ agentId: 'run-1', fichiers: ['sauve.txt'] }])
    expect(compares(appels)).toBe(1)
    expect(appels.filter(([c, d]) => c === 'worktree' && d === 'list')).toHaveLength(1)
  })

  it('un sauvetage trié fait toujours taire l’attente du même agent', () => {
    const { repo, wm } = banc()
    travailSur(repo, 'refs/autowin/rescue/run-1', 'sauve.txt')
    wm.marquerTravailTrie('run-1')
    travailSur(repo, 'refs/autowin/integration/run-1', 'attente.txt')
    expect(wm.travauxNonPublies()).toEqual([])
  })

  it('un travail repris après son tri ressort', () => {
    const { repo, wm } = banc()
    travailSur(repo, 'refs/autowin/integration/run-1', 'attente.txt')
    wm.marquerTravailTrie('run-1')
    expect(wm.travauxNonPublies()).toEqual([])
    travailSur(repo, 'refs/autowin/integration/run-1', 'suite.txt')
    expect(wm.travauxNonPublies()).toEqual(['run-1'])
  })
})
