import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import type { RunClosureObservation, RunLifecycleEvent } from '../../shared/run-execution'
import { AppCommandBus } from './commands'

/**
 * LA COMMANDE `orchestrate` JOUÉE POUR DE VRAI : le bus, la composition de la tâche et le RUN.md sont ceux de
 * l'application, seul le moteur (`runTask`) est faux. `issue` complète ce qu'il rend, `clore` est la
 * clôture qu'il annonce avant de rendre la main, `os` ajoute au noyau ce dont le test a besoin.
 */
export const FIL = 'conv-banc'
/** Assez substantielle pour ouvrir un RUN.md. */
export const TACHE = 'modifie la popup pour ajouter un bouton'

export interface EvenementDuBus {
  type: string
  status?: string
  step?: { detail?: string }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- le type rendu est celui des doubles, déduit
export function bancOrchestrate(
  reglages: {
    issue?: Record<string, unknown>
    clore?: { runId: string; status: RunClosureObservation['status'] }
    os?: Record<string, unknown>
  } = {}
) {
  const racine = mkdtempSync(join(tmpdir(), 'banc-orchestrate-'))
  const travail = join(racine, 'travail')
  mkdirSync(travail)
  configureAutowinAppDataBase(racine)
  onTestFinished(async () => {
    await attendreFichier()
    configureAutowinAppDataBase(undefined)
    supprimerArbre(racine)
  })
  const runTask = vi.fn(async (...args: unknown[]) => {
    const { clore } = reglages
    if (clore)
      (args[11] as (evenement: RunLifecycleEvent) => void)({
        stage: 'closure',
        runId: clore.runId,
        timestampMs: 1,
        closure: { status: clore.status, totalDurationMs: 1, totalCostUsd: 0 }
      })
    return {
      task: String(args[0]),
      gateBlocked: false,
      gateReasons: [],
      valid: true,
      costUsd: 0,
      result: '',
      phaseOutputs: [],
      ...reglages.issue
    }
  })
  const fil = { id: FIL, title: 'T', messages: [], runPaths: [], createdAt: 1, updatedAt: 2 }
  const evenements: EvenementDuBus[] = []
  const bus = new AppCommandBus(
    {
      executionWorkspace: travail,
      conversations: {
        get: (id: string) => (id === FIL ? fil : undefined),
        listAvecMessages: () => [fil],
        listAvecTexte: () => [fil],
        attachRun: () => fil
      },
      registry: { ids: () => ['claude'] },
      roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
      runsWithGate: () => [],
      budget: () => ({ spent: 0 }),
      runTask,
      ...reglages.os
    } as unknown as ConstructorParameters<typeof AppCommandBus>[0],
    (evenement) => evenements.push(evenement as EvenementDuBus)
  )
  return {
    bus,
    evenements,
    runTask,
    /** Joue la commande ; rend son issue, le RUN.md écrit, et les arguments reçus par le moteur. */
    async lancer(args: Record<string, unknown> = {}) {
      const rendu = await bus.exec('orchestrate', { task: TACHE, ...args }, FIL)
      if (!rendu.ok) throw new Error(rendu.error)
      const { runPath } = rendu.data as { runPath?: string }
      await attendreFichier()
      return {
        runMd: runPath ? readFileSync(runPath, 'utf8') : '',
        moteur: runTask.mock.calls.at(-1)!
      }
    }
  }
}
