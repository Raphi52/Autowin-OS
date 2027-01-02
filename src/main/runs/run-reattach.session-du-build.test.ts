import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { compileExecutionQuote } from '../orchestration/execution-quote'
import { loadOrchestrationState, saveOrchestrationState } from './orchestration-state'
import { settleCompletedDetachedPhase } from './run-reattach'
import { writeSurvivableExit } from './stdout-journal'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('un agent fini pendant que l’app était fermée garde sa session, relue du disque', () => {
  root = mkdtempSync(join(tmpdir(), 'reattach-session-'))
  const journalPath = join(root, 'agent.stdout.jsonl')
  writeFileSync(
    journalPath,
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: 'session-du-build',
      result: 'BUILD terminé et vérifié',
      total_cost_usd: 1,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0
      }
    }) + '\n'
  )
  writeSurvivableExit(journalPath, 0)
  const quote = compileExecutionQuote('corrige le code')
  saveOrchestrationState(root, {
    runId: 'run-session',
    task: 'corrige le code',
    phaseOutputs: [],
    executionQuote: quote,
    usage: {
      quoteId: quote.id,
      startedAgents: 1,
      startedCalls: 1,
      completedCalls: 0,
      failedCalls: 0,
      activeCalls: 1,
      activeReservationIds: ['reservation-build'],
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      freshTokens: 0,
      knownCostUsd: 0,
      unpricedCalls: 0,
      unmeteredCalls: 0,
      tokenCoverage: 'complete'
    },
    agents: [
      {
        token: 'agent-build',
        reservationId: 'reservation-build',
        provider: 'claude',
        model: 'claude-opus-5-6',
        phase: 'build',
        active: true,
        fanOut: false,
        journalPath
      }
    ],
    startedAt: 1,
    updatedAt: 2
  })

  settleCompletedDetachedPhase(root, 'run-session')

  expect(loadOrchestrationState(root, 'run-session')?.phaseOutputs.at(-1)?.session).toEqual({
    id: 'session-du-build',
    provider: 'claude',
    model: 'claude-opus-5-6'
  })
})
