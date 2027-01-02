import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleDuProjet, entreesParProjet } from '../git/file-par-projet'
import { controlerLaFusionDuRun, type VerdictDUnArbre } from './controle-de-la-fusion-du-run'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import { git, manager, nettoyerRacines, tempRepo } from './worktree-manager.test-helpers'

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

beforeEach(() =>
  entreesParProjet.brancherLesLots({
    estUnLot: (fil) => fil === 'conv-lot',
    enCours: () => true
  })
)
afterEach(() => {
  entreesParProjet.brancherLesLots(undefined)
  nettoyerRacines()
})

/** Un run du fil `fil`, prêt à entrer ; `verdict` reçoit le numéro du contrôle et le dépôt. */
function unRun(
  fil: string,
  verdict: (n: number, repo: string) => Promise<VerdictDUnArbre>
): {
  repo: string
  finir: () => ReturnType<RunWorktreeCoordinator['endAsync']>
  controles: () => number
} {
  const repo = tempRepo()
  const gestionnaire = manager(repo)
  let controles = 0
  const co = new RunWorktreeCoordinator({
    manager: gestionnaire,
    nowFn: () => 1,
    controlerLaFusion: (runId) =>
      controlerLaFusionDuRun({
        repo,
        copie: gestionnaire.pathFor(runId),
        runId,
        controler: () => verdict(++controles, repo)
      })
  })
  co.begin('run-a', 'Builder', true, { task: 'banc', role: 'build', conversationId: fil })
  writeFileSync(join(gestionnaire.pathFor('run-a'), 'run.txt'), 'travail du run\n')
  return { repo, finir: () => co.endAsync('run-a'), controles: () => controles }
}

/** Un autre travail prend la file et y fait entrer un fichier : bloqué tant qu'un contrôle la tient. */
const unAutreEntre = (repo: string): Promise<void> =>
  entreesParProjet.passer([cleDuProjet(repo)], async () => {
    writeFileSync(join(repo, 'lot.txt'), 'travail du lot\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'un lot entre')
  })

describe('le run d’un fil hors plan, quand des lots travaillent dans le même projet', () => {
  it('rouge : un autre travail entre pendant son contrôle, et il ne prend jamais la file', async () => {
    const entrer = vi.spyOn(entreesParProjet, 'entrer')
    const run = unRun('conv-chat', async (_n, repo) => {
      await unAutreEntre(repo)
      return { statut: 'rouge', detail: 'tests rouges' }
    })
    expect(await run.finir()).toMatchObject({ outcome: 'blocked', reason: 'fusion-rouge' })
    expect(entrer).not.toHaveBeenCalled()
    entrer.mockRestore()
  })

  it('vert et la base n’a pas bougé : il entre sans rejouer son contrôle', async () => {
    const run = unRun('conv-chat', async () => ({ statut: 'vert' }))
    expect(await run.finir()).toMatchObject({ outcome: 'merged' })
    expect(run.controles()).toBe(1)
  })

  it('vert mais un autre est entré juste après : la réunion est rejugée avant d’entrer', async () => {
    const run = unRun('conv-chat', async () => ({ statut: 'vert' }))
    const entrer = entreesParProjet.entrer.bind(entreesParProjet)
    const espion = vi.spyOn(entreesParProjet, 'entrer').mockImplementation((cle, travail) => {
      void unAutreEntre(run.repo)
      return entrer(cle, travail)
    })
    expect(await run.finir()).toMatchObject({ outcome: 'merged' })
    expect(run.controles()).toBe(2)
    espion.mockRestore()
  })

  it('le run d’un lot garde son contrôle dans la file', async () => {
    const avant = vi.spyOn(entreesParProjet, 'entrer')
    let dansLaFile = false
    const run = unRun('conv-lot', async () => {
      dansLaFile = avant.mock.calls.length === 1
      return { statut: 'vert' }
    })
    expect(await run.finir()).toMatchObject({ outcome: 'merged' })
    expect(dansLaFile).toBe(true)
    avant.mockRestore()
  })
})
