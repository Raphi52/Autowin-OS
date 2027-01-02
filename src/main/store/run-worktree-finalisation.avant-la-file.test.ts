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

})

describe('le run d’un lot', () => {
  beforeEach(() =>
    entreesParProjet.brancherLesLots({
      estUnLot: (fil) => fil.startsWith('conv-lot'),
      enCours: () => false
    })
  )
  afterEach(() => entreesParProjet.brancherLeControle(undefined))

  it('rouge : refusé sans jamais prendre la file, qu’un autre travail occupe', async () => {
    const entrer = vi.spyOn(entreesParProjet, 'entrer')
    const run = unRun('conv-lot', async (_n, repo) => {
      await unAutreEntre(repo)
      return { statut: 'rouge', detail: 'tests rouges' }
    })
    expect(await run.finir()).toMatchObject({ outcome: 'blocked', reason: 'fusion-rouge' })
    expect(entrer).not.toHaveBeenCalled()
    entrer.mockRestore()
  })

  it('vert et la base n’a pas bougé : un seul contrôle', async () => {
    const run = unRun('conv-lot', async () => ({ statut: 'vert' }))
    expect(await run.finir()).toMatchObject({ outcome: 'merged' })
    expect(run.controles()).toBe(1)
  })

  it('vert mais un autre est entré pendant son contrôle : la réunion est rejugée', async () => {
    const run = unRun('conv-lot', async (n, repo) => {
      if (n === 1) await unAutreEntre(repo)
      return { statut: 'vert' }
    })
    expect(await run.finir()).toMatchObject({ outcome: 'merged' })
    expect(run.controles()).toBe(2)
  })

  it('contrôle indisponible avant la file : il n’est pas pris pour un rouge, il est rejoué à son tour', async () => {
    const run = unRun('conv-lot', async (n) =>
      n === 1 ? { statut: 'indisponible', detail: 'disque plein' } : { statut: 'vert' }
    )
    expect(await run.finir()).toMatchObject({ outcome: 'merged' })
    expect(run.controles()).toBe(2)
  })

  it('deux lots verts en attente entrent ensemble, avec un seul contrôle commun', async () => {
    const repo = tempRepo()
    const gestionnaire = manager(repo)
    const commun = vi.fn(async (): Promise<VerdictDUnArbre> => ({ statut: 'vert' }))
    entreesParProjet.brancherLeControle({
      controler: commun,
      journal: join(repo, '.git', 'groupes')
    })
    const seuls: string[] = []
    const co = new RunWorktreeCoordinator({
      manager: gestionnaire,
      nowFn: () => 1,
      controlerLaFusion: (runId) =>
        controlerLaFusionDuRun({
          repo,
          copie: gestionnaire.pathFor(runId),
          runId,
          controler: async () => {
            seuls.push(runId)
            return { statut: 'vert' }
          }
        })
    })
    for (const n of ['1', '2']) {
      co.begin(`run-${n}`, 'Builder', true, {
        task: 'banc',
        role: 'build',
        conversationId: `conv-lot-${n}`
      })
      writeFileSync(join(gestionnaire.pathFor(`run-${n}`), `lot-${n}.txt`), `lot ${n}\n`)
    }
    let liberer!: () => void
    const occupe = entreesParProjet.passer(
      [cleDuProjet(repo)],
      () => new Promise<void>((suite) => (liberer = suite))
    )
    const entrer = vi.spyOn(entreesParProjet, 'entrer')
    const fins = [co.endAsync('run-1'), co.endAsync('run-2')]
    // Chacun a son verdict alors que la file est encore prise.
    await vi.waitFor(() => expect(entrer).toHaveBeenCalledTimes(2), { timeout: 60_000 })
    expect([...seuls].sort()).toEqual(['run-1', 'run-2'])
    liberer()
    await occupe
    expect(await Promise.all(fins)).toMatchObject([{ outcome: 'merged' }, { outcome: 'merged' }])
    expect(commun).toHaveBeenCalledTimes(1)
    expect(seuls).toHaveLength(2)
    entrer.mockRestore()
  })
})
