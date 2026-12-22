import { mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { RunWorktreeCoordinator } from '../store/run-worktree-coordinator'
import { loadOrchestrationStates, type OrchestrationRunState } from './orchestration-state'

/**
 * LE BALAYAGE DES COPIES NE TIENT PAS LA FENÊTRE. Il relisait en bloquant tous les points de reprise, un
 * fichier par run : 19,3 s figées d'un coup (`gels.jsonl`, 2026-12-20). Ces points PROTÈGENT les copies
 * des runs reprenables : illisibles, rien ne doit être balayé.
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const nettoyer: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const f of nettoyer.splice(0).reverse()) await f()
})

const etat = (runId: string): OrchestrationRunState => ({
  runId,
  task: `tâche ${runId}`,
  phaseOutputs: [{ phase: 'build' as never, text: 'livrable' }],
  startedAt: Date.now(),
  updatedAt: Date.now()
})

function banc(racinePointsDeReprise: string): {
  coordinateur: RunWorktreeCoordinator
  balayer: ReturnType<typeof vi.fn>
  protegees: () => string[]
} {
  const balayer = vi.fn(async () => ['copie-abandonnee'])
  const manager = {
    listAgentIds: () => [],
    copiesProtegees: new Set<string>(),
    sweepAbandonedAgentCopiesAsync: balayer
  }
  const coordinateur = new RunWorktreeCoordinator({
    manager: manager as never,
    racinePointsDeReprise,
    sansRecuperation: true
  })
  nettoyer.push(() => coordinateur.arreterLeBalayageAutomatique())
  return { coordinateur, balayer, protegees: () => [...manager.copiesProtegees].sort() }
}

describe('le balayage périodique des copies — sans gel', () => {
  it('protège les mêmes runs que la lecture d’avant, sans lire un point de reprise en bloquant', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'reprises-sans-gel-'))
    nettoyer.push(() => supprimerArbre(racine))
    for (const id of ['run-a', 'run-b'])
      writeFileSync(join(racine, `${id}.json`), JSON.stringify(etat(id)))
    writeFileSync(join(racine, 'run-tronque.json'), '{"runId":"run-tro')
    const attendus = loadOrchestrationStates(racine)
      .map((s) => s.runId)
      .sort()
    const { coordinateur, protegees } = banc(racine)

    vi.mocked(fs.readFileSync).mockClear()
    expect(await coordinateur.balayerLesCopiesAbandonnees()).toEqual(['copie-abandonnee'])
    expect(protegees()).toEqual(attendus)
    expect(attendus).toEqual(['run-a', 'run-b'])
    const lus = vi.mocked(fs.readFileSync).mock.calls.map(([chemin]) => String(chemin))
    expect(lus.filter((chemin) => chemin.startsWith(racine))).toEqual([])
  })

  it('points de reprise illisibles : aucune copie n’est balayée', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'reprises-illisibles-'))
    nettoyer.push(() => supprimerArbre(racine))
    // Un fichier à la place du dossier : `readdir` échoue autrement que par une absence.
    const illisible = join(racine, 'run-state')
    writeFileSync(illisible, '')
    const { coordinateur, balayer } = banc(illisible)
    expect(await coordinateur.balayerLesCopiesAbandonnees()).toEqual([])
    expect(balayer).not.toHaveBeenCalled()
  })
})
