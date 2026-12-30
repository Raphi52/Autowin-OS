import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * COMBIEN DE TEMPS A PRIS CHAQUE POSTE — de la mesure jusqu'au total lu par l'indicateur du fil. Entrée qui
 * doit faire échouer ce fichier : une durée mesurée puis jetée avant le journal d'activité, qui laisse
 * répondre à « qu'est-ce qui coûte ? » et jamais à « qu'est-ce qui est lent ? ».
 */
const ecrits = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('./conv-activity', async (original) => ({
  ...(await original<typeof import('./conv-activity')>()),
  appendConvActivity: (_fil: string, ligne: Record<string, unknown>) => ecrits.push(ligne)
}))
/*
 * La réécriture du RUN.md n'est pas le sujet, et la commande l'attend : remplacer un fichier créé
 * l'instant d'avant tient parfois 20 s sur Windows (`gel/ecriture-hors-fil.ts`).
 */
vi.mock('../runs/run-md-en-file', async (original) => ({
  ...(await original<typeof import('../runs/run-md-en-file')>()),
  modifierLeRunMd: async () => undefined
}))

import { DepensesDuPilote } from '../chat/pilot-activite'
import { AppCommandBus } from '../commands/commands'
import { summarizeCostSamples, type CostSample } from './prompt-observability'

type OsDouble = ConstructorParameters<typeof AppCommandBus>[0]

beforeEach(() => {
  ecrits.length = 0
})
afterEach(() => vi.useRealTimers())

describe('une orchestration', () => {
  const etape = {
    step: 'exec',
    role: 'subagent',
    provider: 'claude',
    detail: 'phase build',
    text: 'fait',
    durationMs: 61_000,
    execution: { runId: 'run-1' }
  }
  const fil = { id: 'conv-1', title: 'A', provider: 'claude', messages: [], runPaths: [] }
  const os = {
    executionWorkspace: process.cwd(),
    conversations: {
      get: () => fil,
      listAvecMessages: () => [fil],
      listAvecTexte: () => [fil],
      attachRun: () => fil
    },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 }),
    listBrains: () => [],
    loadBrainGraph: () => ({ nodes: [], links: [] }),
    chat: async () => ({ text: '', provider: 'claude', systemInjected: false }),
    runTask: async (tache: string, surEtape: (etape: unknown) => void) => {
      surEtape(etape)
      return {
        task: tache,
        gateBlocked: false,
        gateReasons: [],
        valid: true,
        costUsd: 0,
        result: '',
        phaseOutputs: []
      }
    }
  } as unknown as OsDouble

  it('écrit la durée de chaque étape, et rend le chemin de son RUN.md au fil', async () => {
    const diffuses: Array<Record<string, unknown>> = []
    const bus = new AppCommandBus(os, (evenement) => diffuses.push(evenement as never))
    const rendu = (await bus.exec('orchestrate', { task: '/build corrige' }, 'conv-1')) as {
      data: { runPath?: string; runId?: string }
    }
    const ecrite = ecrits.find(({ durationMs }) => durationMs === 61_000)
    // Avec son exécution : sinon la dépense de l'étape ne se rattache à aucun run.
    expect(ecrite?.runId).toBe(etape.execution.runId)
    // Sans ce chemin, le clic sur une action en erreur ouvre le run le plus récent au lieu du sien.
    const depart = diffuses.find(({ type }) => type === 'orchestrate-start')
    expect(depart?.runPath).toBeTypeOf('string')
    expect(rendu.data).toMatchObject({ runPath: depart!.runPath, runId: depart!.runPath })
  })
})

describe('un tour de chat', () => {
  it('écrit sa durée, du départ à la fin', () => {
    vi.useFakeTimers()
    const depenses = new DepensesDuPilote({
      os: { cost: {}, executionSupervisor: { currentSnapshot: () => undefined } },
      turnRuntimeBinding: { provider: 'claude', model: 'opus' },
      conversationId: 'conv-1',
      turnId: 'tour',
      turnStartedAtMs: performance.now(),
      extrait: () => 'réponse',
      broadcast: () => undefined
    } as unknown as ConstructorParameters<typeof DepensesDuPilote>[0])
    vi.advanceTimersByTime(42_000)
    depenses.terminer()
    expect(ecrits.map(({ durationMs }) => durationMs)).toEqual([42_000])
  })
})

describe('le total par poste', () => {
  it('additionne les durées de ses appels', () => {
    const appel = (actor: string, durationMs: number): CostSample =>
      ({ actor, durationMs, costUsd: 1, costKnown: true }) as unknown as CostSample
    const lignes = summarizeCostSamples([appel('juge', 5_000), appel('juge', 7_000), appel('b', 1)])
    expect(lignes.find(({ key }) => key === 'juge')?.durationMs).toBe(12_000)
  })
})
