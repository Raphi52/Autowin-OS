import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { TraceStore } from '../activity/trace-store'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import type { ContexteIpcChat } from '../index'
import type { RunLifecycleEvent } from '../../shared/run-execution'
import { attendreEcrituresJournal, flushAllTurnJournals } from '../runs/turn-journal'
import { ConversationStore } from '../store/conversations'
import { registerOrchestrateIpc } from './chat-orchestrate'

/**
 * LE LANCEMENT DIRECT (`os:orchestrate`, bouton « Reprendre ») joué pour de vrai : fil, journal du tour et
 * trace sont ceux de l'application, seul le moteur (`runTask`) est faux. Le test double `electron` et
 * range ses canaux dans `canaux`.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- le type rendu est celui des doubles, déduit
export function bancLancementDirect(
  canaux: Map<string, (...args: never[]) => unknown>,
  reglages: {
    os?: Record<string, unknown>
    runId?: string
    etapes?: unknown[]
    erreur?: string
    /** L'utilisateur appuie sur Stop pendant le travail. */
    arrete?: boolean
  } = {}
) {
  const racine = mkdtempSync(join(tmpdir(), 'banc-direct-'))
  const dossier = join(racine, 'travail')
  mkdirSync(dossier)
  configureAutowinAppDataBase(racine)
  onTestFinished(async () => {
    await attendreEcrituresJournal()
    flushAllTurnJournals()
    await attendreFichier()
    configureAutowinAppDataBase(undefined)
    supprimerArbre(racine)
  })
  const conversations = new ConversationStore()
  const fil = conversations.create({ title: 'Reprise', provider: 'claude' }).id
  const causalTrace = new TraceStore(join(racine, 'trace'))
  const arret = new AbortController()
  const runTask = vi.fn(async (...args: unknown[]) => {
    const cycle = args[11] as (evenement: RunLifecycleEvent) => void
    const run = { runId: reglages.runId ?? 'run-1', timestampMs: 1 }
    const closure = { totalDurationMs: 1, totalCostUsd: 0 }
    cycle({ stage: 'closure', ...run, closure: { status: 'open', ...closure } })
    ;(args[2] as (phase: unknown) => void)({
      step: 'exec',
      phase: 'build',
      provider: 'claude',
      execution: { runId: run.runId, attemptId: 'essai-1', phase: 'build' }
    })
    for (const etape of reglages.etapes ?? []) (args[1] as (etape: unknown) => void)(etape)
    if (reglages.arrete) arret.abort()
    if (reglages.erreur) throw new Error(reglages.erreur)
    cycle({ stage: 'closure', ...run, closure: { status: 'green', ...closure } })
    return {
      task: String(args[0]),
      gateBlocked: false,
      gateReasons: [],
      valid: true,
      costUsd: 0,
      result: 'livraison finale',
      phaseOutputs: []
    }
  })
  const broadcast = vi.fn()
  const os = {
    conversations,
    roles: { getCatalog: () => [], getBinding: () => ({ provider: 'claude' }) },
    waitUntilReady: async () => undefined,
    captureOrchestrationRuntime: () => ({ roles: { orchestrator: { provider: 'claude' } } }),
    resumableOrchestrationForTask: () => null,
    forgetResumableOrchestration: () => undefined,
    runTask,
    ...reglages.os
  }
  registerOrchestrateIpc({
    broadcast,
    bus: {
      os,
      broadcast,
      registerOrchestration: () => arret,
      clearOrchestration: () => undefined,
      observeOutcomeLearning: async () => undefined
    },
    os,
    causalTrace,
    dossierDuTour: () => dossier,
    ledger: { append: () => undefined },
    parisDePhase: new Map(),
    turnJournalRoot: join(racine, 'journaux')
  } as unknown as ContexteIpcChat)
  return {
    fil,
    dossier,
    broadcast,
    runTask,
    lancer: async (tache: string): Promise<unknown> =>
      canaux.get('os:orchestrate')!({} as never, tache as never, fil as never),
    messages: () => conversations.get(fil)!.messages,
    trace: () => causalTrace.readConversation(fil)
  }
}
