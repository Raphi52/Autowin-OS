import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import {
  agentVerdict,
  settleCompletedDetachedPhase,
  preparePersistedRunForRelaunch,
  recoverDetachedProviderResult,
  recoverDetachedQuotaRefusal,
  resumeActionFor,
  runJournalProgressMark,
  runLiveness,
  terminalizeInterruptedPersistedRun,
  waitUntilRunCanResume
} from './run-reattach'
import { loadOrchestrationStates, saveOrchestrationState } from './orchestration-state'
import { CostAggregator } from '../dashboards/cost'
import { compileExecutionQuote } from '../orchestration/execution-quote'
import { ExecutionSupervisor } from '../orchestration/execution-supervisor'
import { Orchestrator } from '../orchestration/orchestrator'
import { makeTestWorktrees } from '../orchestration/orchestrator.test-helpers'
import { RoleModelConfig } from '../profil/roles'
import type { CompteMesure } from '../providers/bascule-auto'
import {
  compte,
  monterBanc,
  parcours,
  refusClaude,
  type Banc
} from '../providers/fixtures/banc-de-relais'
import { evidenceDeLErreur } from '../providers/evidence-portee-par-erreur'
import { SORTIE_QUOTA_EPUISE } from '../providers/fixtures/faux-agy'
import { TrustLedger } from '../trust/ledger'
import { writeSurvivableExit } from './stdout-journal'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'
import {
  analyser,
  appelUnique,
  appels,
  auChargement,
  chercher,
  evaluer,
  filetAutourDe,
  lireLeCode,
  nomDonneA,
  option,
  seJoue
} from '../app/structure-du-code.test-helpers'

describe('fin réussie pendant le rattachement', () => {
  let root = ''

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = ''
  })

  it('restaure les preuves outils Claude avec une phase terminee hors Electron', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-evidence-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'edit-1',
                name: 'Edit',
                input: {
                  file_path: 'src/main/example.ts',
                  old_string: 'before',
                  new_string: 'after'
                }
              }
            ]
          }
        }),
        JSON.stringify({
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'edit-1', is_error: false, content: 'updated' }
            ]
          }
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'test-1',
                name: 'Bash',
                input: { command: 'npm test -- --run' }
              }
            ]
          }
        }),
        JSON.stringify({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'test-1',
                is_error: false,
                content: '4921 passed'
              }
            ]
          }
        }),
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'build completed',
          total_cost_usd: 0.2,
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 0
          }
        })
      ].join('\n') + '\n'
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte critique avec verification')
    saveOrchestrationState(root, {
      runId: 'run-detached-evidence',
      task: 'corrige et verifie le code',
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
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const settled = settleCompletedDetachedPhase(root, 'run-detached-evidence')

    expect(settled?.phaseOutputs.at(-1)?.executionEvidence).toEqual([
      expect.objectContaining({ type: 'Edit', kind: 'mutation', ok: true }),
      expect.objectContaining({ type: 'Bash', kind: 'verification', ok: true })
    ])
  })

  it('récupère le résultat Claude dans la phase manquante au lieu de la relancer', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-success-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'travail' }] }
        }),
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'BUILD terminé et vérifié',
          total_cost_usd: 2.5,
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            cache_read_input_tokens: 90,
            cache_creation_input_tokens: 40
          }
        })
      ].join('\n') + '\n'
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-detached-success',
      task: 'chantier critique',
      conversationId: 'conv-detached-success',
      phaseOutputs: [
        { phase: 'scout', text: 'scout acquis' },
        { phase: 'frame', text: 'frame acquis' },
        { phase: 'terrain', text: 'terrain acquis' }
      ],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 4,
        startedCalls: 4,
        completedCalls: 3,
        failedCalls: 0,
        activeCalls: 1,
        activeReservationIds: ['reservation-build'],
        inputTokens: 300,
        outputTokens: 30,
        cacheReadTokens: 250,
        totalTokens: 330,
        freshTokens: 80,
        knownCostUsd: 1,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-build',
          reservationId: 'reservation-build',
          provider: 'claude',
          model: 'claude-opus-5',
          phase: 'build',
          active: true,
          fanOut: false,
          pid: 42,
          identity: 'mort',
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const recoveredUsage: unknown[] = []
    const settled = settleCompletedDetachedPhase(root, 'run-detached-success', (usage) =>
      recoveredUsage.push(usage)
    )

    expect(settled?.phaseOutputs.at(-1)).toEqual({
      phase: 'build',
      text: 'BUILD terminé et vérifié',
      agentToken: 'agent-build'
    })
    expect(settled?.usage).toMatchObject({
      completedCalls: 4,
      failedCalls: 0,
      activeCalls: 0,
      activeReservationIds: [],
      inputTokens: 440,
      outputTokens: 50,
      cacheReadTokens: 340,
      totalTokens: 490,
      freshTokens: 150,
      knownCostUsd: 3.5
    })
    expect(recoveredUsage).toEqual([
      expect.objectContaining({
        conversationId: 'conv-detached-success',
        callId: 'detached:run-detached-success:agent-build',
        phase: 'build',
        provider: 'claude',
        // Sans le modèle, cette dépense retombe dans les lignes « sans modèle » du journal
        // (mesure du 2026-09-16 : 78 lignes, 131,69 $ non attribuables à un modèle).
        model: 'claude-opus-5',
        costUsd: 2.5,
        inputTokens: 140,
        outputTokens: 20,
        cacheReadTokens: 90
      })
    ])
    expect(
      loadOrchestrationStates(root)
        .find((state) => state.runId === 'run-detached-success')
        ?.phaseOutputs.at(-1)
    ).toEqual({
      phase: 'build',
      text: 'BUILD terminé et vérifié',
      agentToken: 'agent-build'
    })
  })

  it("refuse d'inventer la phase d'un ancien checkpoint même avec un seul journal", () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-unattributed-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'résultat sans attribution causale',
        total_cost_usd: 0.5,
        usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 3 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-unattributed',
      task: 'chantier critique',
      phaseOutputs: [{ phase: 'scout', text: 'scout acquis' }],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 1,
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
      agents: [{ token: 'agent-legacy', active: true, fanOut: false, journalPath, offset: 0 }],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-unattributed')).toBeNull()
    expect(loadOrchestrationStates(root)[0].phaseOutputs).toHaveLength(1)
  })

  it.each([
    [
      'codex',
      [
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'agent_message', text: 'CODEX réellement terminé' }
        }),
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 12, output_tokens: 4, cached_input_tokens: 5 }
        })
      ],
      'CODEX réellement terminé',
      false
    ],
    ['gemini', ['GEMINI réellement terminé'], 'GEMINI réellement terminé', true],
    [
      'kimi',
      [JSON.stringify({ type: 'assistant', message: { content: 'KIMI réellement terminé' } })],
      'KIMI réellement terminé',
      true
    ]
  ])(
    'récupère strictement le succès terminal du provider %s',
    (provider, lines, expectedText, unmetered) => {
      root = mkdtempSync(join(tmpdir(), `reattach-${provider}-`))
      const journalPath = join(root, 'agent.stdout.jsonl')
      writeFileSync(journalPath, `${lines.join('\n')}\n`)
      writeSurvivableExit(journalPath, 0)
      const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
      saveOrchestrationState(root, {
        runId: `run-${provider}`,
        task: 'chantier critique',
        phaseOutputs: [],
        executionQuote: quote,
        usage: {
          quoteId: quote.id,
          startedAgents: 1,
          startedCalls: 1,
          completedCalls: 0,
          failedCalls: 0,
          activeCalls: 1,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          totalTokens: 0,
          freshTokens: 0,
          knownCostUsd: null,
          unpricedCalls: 0,
          unmeteredCalls: 0,
          tokenCoverage: 'complete'
        },
        agents: [
          {
            token: `agent-${provider}`,
            provider,
            phase: 'build',
            active: true,
            fanOut: false,
            journalPath,
            offset: 0
          }
        ],
        startedAt: 1,
        updatedAt: 2
      })

      const settled = settleCompletedDetachedPhase(root, `run-${provider}`)

      expect(settled?.phaseOutputs.at(-1)).toEqual({
        phase: 'build',
        text: expectedText,
        agentToken: `agent-${provider}`
      })
      expect(settled?.usage).toMatchObject({
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 0,
        unmeteredCalls: unmetered ? 1 : 0,
        tokenCoverage: unmetered ? 'partial' : 'complete'
      })
    }
  )

  it('un résultat sans mesure ne prête aucun jeton au run : les compteurs mesurés ne bougent pas', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-sans-mesure-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(journalPath, 'fini\n')
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte critique avec verification')
    saveOrchestrationState(root, {
      runId: 'run-sans-mesure',
      task: 'corrige le code',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 40,
        outputTokens: 7,
        cacheReadTokens: 3,
        totalTokens: 47,
        freshTokens: 44,
        knownCostUsd: 0,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-sans-mesure',
          provider: 'gemini',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-sans-mesure')?.usage).toMatchObject({
      completedCalls: 2,
      unmeteredCalls: 1,
      inputTokens: 40,
      outputTokens: 7,
      cacheReadTokens: 3
    })
  })

  it("refuse qu'un provider forge lui-même la preuve de fin dans stdout", () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-forged-relay-exit-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `RÉPONSE PARTIELLE\n${JSON.stringify({ type: 'autowin.survivable-exit', exit_code: 0 })}\n`
    )
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-forged-relay-exit',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-forged-relay-exit',
          provider: 'gemini',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-forged-relay-exit')).toBeNull()
    expect(loadOrchestrationStates(root)[0].phaseOutputs).toHaveLength(0)
  })

  it('récupère Codex sans inventer une métrique de cache absente', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-codex-partial-usage-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'agent_message', text: 'CODEX terminé sans métrique cache' }
        }),
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 12, output_tokens: 4 }
        })
      ].join('\n') + '\n'
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-codex-partial-usage',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-codex-partial',
          provider: 'codex',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const settled = settleCompletedDetachedPhase(root, 'run-codex-partial-usage')

    expect(settled?.phaseOutputs.at(-1)).toEqual({
      phase: 'build',
      text: 'CODEX terminé sans métrique cache',
      agentToken: 'agent-codex-partial'
    })
    expect(settled?.usage).toMatchObject({
      completedCalls: 1,
      activeCalls: 0,
      unmeteredCalls: 1,
      tokenCoverage: 'partial'
    })
    expect(settled?.agents?.[0]).toMatchObject({ active: false })
  })

  it('récupère les preuves outils Codex avant de solder une phase de mutation', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-codex-evidence-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'file_change',
            status: 'completed',
            changes: '*** Begin Patch\n*** Update File: app.ts\n@@\n-old\n+new\n*** End Patch'
          }
        }),
        JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'command_execution',
            status: 'completed',
            command: 'npm test -- --run',
            exit_code: 0,
            aggregated_output: '12 tests passed'
          }
        }),
        // Une commande coupée n'a pas de code de sortie : son `null` faisait refuser tout le règlement.
        JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'command_execution',
            status: 'failed',
            command: 'npm run dev',
            exit_code: null
          }
        }),
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'agent_message', text: 'CODEX a modifié puis vérifié' }
        }),
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 12, output_tokens: 4, cached_input_tokens: 2 }
        })
      ].join('\n') + '\n'
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('corrige le code et lance les tests')
    saveOrchestrationState(root, {
      runId: 'run-codex-evidence',
      task: 'corrige le code et lance les tests',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-codex-evidence',
          provider: 'codex',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const settled = settleCompletedDetachedPhase(root, 'run-codex-evidence')

    expect(settled?.phaseOutputs.at(-1)?.executionEvidence).toEqual([
      expect.objectContaining({ type: 'file_change', kind: 'mutation', ok: true }),
      expect.objectContaining({
        type: 'command_execution',
        kind: 'verification',
        ok: true,
        command: 'npm test -- --run',
        exitCode: 0,
        stdout: '12 tests passed'
      }),
      expect.objectContaining({ command: 'npm run dev', status: 'failed', ok: false })
    ])
  })

  it.each([
    ['cache négatif', { input_tokens: 12, output_tokens: 4, cached_input_tokens: -1 }],
    ['champ invalide malgré un autre champ absent', { input_tokens: 'invalide', output_tokens: 4 }],
    ['bloc usage non objet', 'invalide']
  ])('refuse une métrique Codex présente mais corrompue : %s', (_label, rawUsage) => {
    root = mkdtempSync(join(tmpdir(), 'reattach-codex-invalid-usage-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'agent_message', text: 'ne doit pas être soldé' }
        }),
        JSON.stringify({
          type: 'turn.completed',
          usage: rawUsage
        })
      ].join('\n') + '\n'
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-codex-invalid-usage',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-codex-invalid',
          provider: 'codex',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-codex-invalid-usage')).toBeNull()
  })

  it('refuse un journal non-Claude dont le relais annonce un code de sortie en échec', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-provider-failed-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(journalPath, 'réponse partielle\n')
    writeSurvivableExit(journalPath, 1)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-provider-failed',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-gemini',
          provider: 'gemini',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-provider-failed')).toBeNull()
  })

  it('refuse de fabriquer un acquis sans événement terminal de succès', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-failed-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'ancien succès désormais invalide',
          total_cost_usd: 1,
          usage: { input_tokens: 1, output_tokens: 1 }
        }),
        JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'échec final' })
      ].join('\n') + '\n'
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-detached-failed',
      task: 'chantier critique',
      phaseOutputs: [
        { phase: 'scout', text: 'scout acquis' },
        { phase: 'frame', text: 'frame acquis' },
        { phase: 'terrain', text: 'terrain acquis' }
      ],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-build',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-detached-failed')).toBeNull()
  })

  it('règle un succès terminal AVANT de classer l’appel mort en échec lors de la relance directe', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-direct-success-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'BUILD acquis avant redémarrage',
        total_cost_usd: 0.75,
        usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 20 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-direct-success',
      task: 'chantier critique',
      phaseOutputs: [
        { phase: 'scout', text: 'scout acquis' },
        { phase: 'frame', text: 'frame acquis' },
        { phase: 'terrain', text: 'terrain acquis' }
      ],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 4,
        startedCalls: 4,
        completedCalls: 3,
        failedCalls: 0,
        activeCalls: 1,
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
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          pid: 42,
          identity: 'mort',
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const prepared = preparePersistedRunForRelaunch(root, 'run-direct-success', () => undefined)

    expect(prepared?.phaseOutputs.at(-1)).toEqual({
      phase: 'build',
      text: 'BUILD acquis avant redémarrage',
      agentToken: 'agent-build'
    })
    expect(prepared?.usage).toMatchObject({
      completedCalls: 4,
      failedCalls: 0,
      activeCalls: 0,
      knownCostUsd: 0.75
    })
  })

  it.each([
    [
      'son PID et son empreinte prouvent qu’il vit',
      { pid: 4242, identity: 'same-live-process' },
      () => 'same-live-process'
    ],
    ['son PID n’a pas encore été persisté', {}, () => undefined],
    [
      'la sonde de vivacité échoue',
      { pid: 4242, identity: 'same-live-process' },
      () => {
        throw new Error('sonde indisponible')
      }
    ]
  ])('ne règle pas un journal terminal tant que %s', (_label, process, identityOf) => {
    root = mkdtempSync(join(tmpdir(), 'reattach-live-terminal-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'BUILD écrit mais processus encore vivant',
        total_cost_usd: 0.75,
        usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 20 }
      })}\n`
    )
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-live-terminal',
      task: 'chantier critique',
      phaseOutputs: [{ phase: 'scout', text: 'scout acquis' }],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 1,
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
          token: 'agent-build-live',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          ...process,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const prepared = preparePersistedRunForRelaunch(root, 'run-live-terminal', identityOf)

    expect(prepared?.phaseOutputs).toEqual([{ phase: 'scout', text: 'scout acquis' }])
    expect(prepared?.usage).toMatchObject({ activeCalls: 1, completedCalls: 1, failedCalls: 0 })
    expect(prepared?.agents?.[0]).toMatchObject({ active: true })
  })

  it('attend un agent sans PID puis récupère son acquis dès que le relais certifie sa sortie', async () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-pending-certified-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'BUILD terminé après la fenêtre sans PID',
        total_cost_usd: 0.25,
        usage: { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 4 }
      })}\n`
    )
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-pending-certified',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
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
          token: 'agent-build-pending',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const identityOf = (): undefined => undefined
    const beforeExit = loadOrchestrationStates(root).find(
      (state) => state.runId === 'run-pending-certified'
    )
    expect(resumeActionFor(beforeExit, identityOf)).toBe('rattacher')
    expect(
      preparePersistedRunForRelaunch(root, 'run-pending-certified', identityOf)?.usage?.activeCalls
    ).toBe(1)

    let pauses = 0
    const resumeAction = await waitUntilRunCanResume(
      () => {
        const latest = loadOrchestrationStates(root).find(
          (state) => state.runId === 'run-pending-certified'
        )
        return resumeActionFor(latest, identityOf)
      },
      async () => {
        pauses += 1
        writeSurvivableExit(journalPath, 0)
      }
    )
    expect(resumeAction).toBe('relancer')
    expect(pauses).toBe(1)
    const settled = preparePersistedRunForRelaunch(root, 'run-pending-certified', identityOf)
    expect(settled?.phaseOutputs).toContainEqual({
      phase: 'build',
      text: 'BUILD terminé après la fenêtre sans PID',
      agentToken: 'agent-build-pending'
    })
    expect(settled?.usage).toMatchObject({ activeCalls: 0, completedCalls: 1, failedCalls: 0 })
  })

  it('sort de l’attente et réconcilie un échec certifié avant que le PID soit persisté', async () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-pending-failed-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'résultat écrit avant une fermeture en échec',
        total_cost_usd: 0.25,
        usage: { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 4 }
      })}\n`
    )
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-pending-failed',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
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
          token: 'agent-build-pending-failed',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    let pauses = 0
    const action = await waitUntilRunCanResume(
      () =>
        resumeActionFor(
          loadOrchestrationStates(root).find((state) => state.runId === 'run-pending-failed'),
          () => undefined
        ),
      async () => {
        pauses += 1
        if (pauses > 1) throw new Error('le sidecar d’échec n’a pas libéré l’attente')
        writeSurvivableExit(journalPath, 1)
      }
    )

    expect(action).toBe('relancer')
    const prepared = preparePersistedRunForRelaunch(root, 'run-pending-failed', () => undefined)
    expect(prepared?.phaseOutputs).toEqual([])
    expect(prepared?.usage).toMatchObject({ activeCalls: 0, completedCalls: 0, failedCalls: 1 })
  })

  it('refuse un succès Claude si le relais certifie une sortie non nulle', async () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-claude-failed-exit-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'résultat partiel avant exit 1',
        total_cost_usd: 0.25,
        usage: { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 4 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 1)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-claude-failed-exit',
      task: 'chantier critique',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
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
          token: 'agent-claude-failed-exit',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          pid: 42,
          identity: 'mort',
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const action = await waitUntilRunCanResume(
      () =>
        resumeActionFor(
          loadOrchestrationStates(root).find((state) => state.runId === 'run-claude-failed-exit'),
          () => undefined
        ),
      async () => undefined
    )
    expect(action).toBe('relancer')
    const prepared = preparePersistedRunForRelaunch(root, 'run-claude-failed-exit', () => undefined)
    expect(prepared?.phaseOutputs).toEqual([])
    expect(prepared?.usage).toMatchObject({ activeCalls: 0, completedCalls: 0, failedCalls: 1 })
  })

  it('règle le seul agent courant sans confondre ses journaux historiques', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-current-agent-'))
    const oldJournalPath = join(root, 'scout.stdout.jsonl')
    const currentJournalPath = join(root, 'frame.stdout.jsonl')
    writeFileSync(oldJournalPath, '')
    writeFileSync(
      currentJournalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'FRAME réellement terminé',
        total_cost_usd: 0.5,
        usage: { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 7 }
      })}\n`
    )
    writeSurvivableExit(currentJournalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-current-agent',
      task: 'chantier critique',
      phaseOutputs: [{ phase: 'scout', text: 'scout acquis' }],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 1,
        activeReservationIds: ['reservation-frame'],
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        totalTokens: 2,
        freshTokens: 2,
        knownCostUsd: 1,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-scout',
          phase: 'scout',
          active: false,
          fanOut: false,
          journalPath: oldJournalPath,
          offset: 0
        },
        {
          token: 'agent-frame',
          reservationId: 'reservation-frame',
          provider: 'claude',
          phase: 'frame',
          active: true,
          fanOut: false,
          pid: 43,
          identity: 'mort',
          journalPath: currentJournalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const settled = preparePersistedRunForRelaunch(root, 'run-current-agent', () => undefined)

    expect(settled?.phaseOutputs).toEqual([
      { phase: 'scout', text: 'scout acquis' },
      {
        phase: 'frame',
        text: 'FRAME réellement terminé',
        agentToken: 'agent-frame'
      }
    ])
    expect(settled?.usage).toMatchObject({ activeCalls: 0, completedCalls: 2, failedCalls: 0 })

    const repeatedJournalPath = join(root, 'frame-retry.stdout.jsonl')
    writeFileSync(
      repeatedJournalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'FRAME rejoué réellement terminé',
        total_cost_usd: 0.25,
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1 }
      })}\n`
    )
    writeSurvivableExit(repeatedJournalPath, 0)
    saveOrchestrationState(root, {
      ...settled!,
      usage: {
        ...settled!.usage!,
        startedAgents: 3,
        startedCalls: 3,
        activeCalls: 1,
        activeReservationIds: ['reservation-frame-retry']
      },
      agents: [
        ...settled!.agents!.map((agent) => ({ ...agent, active: false })),
        {
          token: 'agent-frame-retry',
          reservationId: 'reservation-frame-retry',
          provider: 'claude',
          phase: 'frame',
          active: true,
          fanOut: false,
          journalPath: repeatedJournalPath,
          offset: 0
        }
      ]
    })

    const repeated = settleCompletedDetachedPhase(root, 'run-current-agent')
    expect(repeated?.phaseOutputs.slice(-2)).toEqual([
      {
        phase: 'frame',
        text: 'FRAME réellement terminé',
        agentToken: 'agent-frame'
      },
      {
        phase: 'frame',
        text: 'FRAME rejoué réellement terminé',
        agentToken: 'agent-frame-retry'
      }
    ])
  })

  it('règle une reprise terminée de la même phase après onProcess(false)', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-repeated-phase-inactive-'))
    const journalPath = join(root, 'frame-current.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'FRAME COURANT TERMINE',
        total_cost_usd: 0.2,
        usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 3 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-repeated-phase-inactive',
      task: 'chantier critique',
      phaseOutputs: [{ phase: 'frame', text: 'FRAME HISTORIQUE' }],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        totalTokens: 2,
        freshTokens: 2,
        knownCostUsd: 0.1,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-frame-current',
          provider: 'claude',
          phase: 'frame',
          active: false,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const settled = settleCompletedDetachedPhase(root, 'run-repeated-phase-inactive')

    expect(settled?.phaseOutputs).toEqual([
      { phase: 'frame', text: 'FRAME HISTORIQUE' },
      {
        phase: 'frame',
        text: 'FRAME COURANT TERMINE',
        agentToken: 'agent-frame-current'
      }
    ])
    expect(settled?.usage).toMatchObject({
      activeCalls: 0,
      completedCalls: 2,
      failedCalls: 0
    })
  })

  it('attribue au juge terminal son résultat même si le devis ne liste que les phases exec', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-terminal-judge-'))
    const journalPath = join(root, 'judge.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'VALIDE',
        total_cost_usd: 0.2,
        usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 4 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    const phaseOutputs = quote.phases.map((phase) => ({ phase, text: `${phase} acquis` }))
    const judgeState = {
      runId: 'run-terminal-judge',
      task: 'chantier critique',
      phaseOutputs,
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: phaseOutputs.length + 1,
        startedCalls: phaseOutputs.length + 1,
        completedCalls: phaseOutputs.length,
        failedCalls: 0,
        activeCalls: 1,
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
          token: 'agent-judge',
          provider: 'claude',
          phase: 'judge',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    } satisfies Parameters<typeof saveOrchestrationState>[1]

    saveOrchestrationState(root, {
      ...judgeState,
      agents: judgeState.agents.map((agent) => ({ ...agent, fanOut: true }))
    })
    expect(settleCompletedDetachedPhase(root, 'run-terminal-judge')).toBeNull()
    saveOrchestrationState(root, judgeState)

    const settled = settleCompletedDetachedPhase(root, 'run-terminal-judge')

    expect(settled?.phaseOutputs.at(-1)).toEqual({
      phase: 'judge',
      text: 'VALIDE',
      agentToken: 'agent-judge'
    })
    expect(settled?.usage).toMatchObject({
      activeCalls: 0,
      completedCalls: phaseOutputs.length + 1
    })
  })

  it.each([
    ['cache absent', { input_tokens: 1, output_tokens: 1 }, 1, false],
    [
      'cache non numérique',
      { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 'corrompu' },
      1,
      false
    ],
    [
      'métrique négative',
      { input_tokens: -1, output_tokens: 1, cache_read_input_tokens: 0 },
      1,
      false
    ],
    [
      'métrique fractionnaire',
      { input_tokens: 1.5, output_tokens: 1, cache_read_input_tokens: 0 },
      1,
      false
    ],
    [
      'somme input + cache hors entier sûr',
      {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: 1,
        cache_read_input_tokens: Number.MAX_SAFE_INTEGER
      },
      1,
      false
    ],
    [
      'création de cache présente mais invalide',
      {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 'corrompu'
      },
      1,
      false
    ],
    [
      'somme input + création de cache hors entier sûr',
      {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: Number.MAX_SAFE_INTEGER
      },
      1,
      false
    ],
    ['coût négatif', { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }, -1, false],
    [
      'coût non numérique',
      { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
      'corrompu',
      false
    ],
    [
      'coût non fini',
      { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
      Number.POSITIVE_INFINITY,
      false
    ],
    [
      'is_error texte',
      { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
      1,
      'true'
    ],
    ['is_error numérique', { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }, 1, 0],
    ['is_error null', { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }, 1, null]
  ])(
    'refuse un succès dont les métriques sont invalides : %s',
    (_label, usage, costUsd, isError) => {
      root = mkdtempSync(join(tmpdir(), 'reattach-invalid-usage-'))
      const journalPath = join(root, 'agent.stdout.jsonl')
      writeFileSync(
        journalPath,
        `${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: isError,
          result: 'succès aux métriques invalides',
          total_cost_usd: costUsd,
          usage
        })}\n`
      )
      writeSurvivableExit(journalPath, 0)
      const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
      saveOrchestrationState(root, {
        runId: 'run-invalid-usage',
        task: 'chantier critique',
        phaseOutputs: [
          { phase: 'scout', text: 'scout acquis' },
          { phase: 'frame', text: 'frame acquis' },
          { phase: 'terrain', text: 'terrain acquis' }
        ],
        executionQuote: quote,
        usage: {
          quoteId: quote.id,
          startedAgents: 1,
          startedCalls: 1,
          completedCalls: 0,
          failedCalls: 0,
          activeCalls: 1,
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
            provider: 'claude',
            phase: 'build',
            active: true,
            fanOut: false,
            journalPath,
            offset: 0
          }
        ],
        startedAt: 1,
        updatedAt: 2
      })

      expect(settleCompletedDetachedPhase(root, 'run-invalid-usage')).toBeNull()
    }
  )

  it('refuse un succès si son ajout ferait déborder les compteurs persistés', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-overflow-prior-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'succès qui ferait déborder le cumul',
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 0, cache_read_input_tokens: 0 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-overflow-prior',
      task: 'chantier critique',
      phaseOutputs: [
        { phase: 'scout', text: 'scout acquis' },
        { phase: 'frame', text: 'frame acquis' },
        { phase: 'terrain', text: 'terrain acquis' }
      ],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 4,
        startedCalls: 4,
        completedCalls: 3,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: Number.MAX_SAFE_INTEGER,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: Number.MAX_SAFE_INTEGER,
        freshTokens: Number.MAX_SAFE_INTEGER,
        knownCostUsd: 0,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-build',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-overflow-prior')).toBeNull()
    expect(loadOrchestrationStates(root)).toHaveLength(1)
  })

  it('refuse un coût positif absorbé par la précision du cumul existant', () => {
    root = mkdtempSync(join(tmpdir(), 'reattach-cost-precision-'))
    const journalPath = join(root, 'agent.stdout.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'succès dont le coût doit rester compté',
        total_cost_usd: 0.01,
        usage: { input_tokens: 1, output_tokens: 0, cache_read_input_tokens: 0 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('refonte architecture sécurité migration critique')
    saveOrchestrationState(root, {
      runId: 'run-cost-precision',
      task: 'chantier critique',
      phaseOutputs: [
        { phase: 'scout', text: 'scout acquis' },
        { phase: 'frame', text: 'frame acquis' },
        { phase: 'terrain', text: 'terrain acquis' }
      ],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 4,
        startedCalls: 4,
        completedCalls: 3,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: 10_000_000_000_000_000,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-build',
          provider: 'claude',
          phase: 'build',
          active: true,
          fanOut: false,
          journalPath,
          offset: 0
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    expect(settleCompletedDetachedPhase(root, 'run-cost-precision')).toBeNull()
    expect(loadOrchestrationStates(root)[0].usage?.knownCostUsd).toBe(10_000_000_000_000_000)
  })
})

/**
 * Le risque le plus grave de la survie des runs : au redémarrage, l'app relançait le travail SANS
 * vérifier qu'un agent tournait encore. Deux agents sur la même copie s'écrasent l'un l'autre.
 */
describe('un agent est-il encore au travail ?', () => {
  const vivant = () => 'demarre-a-100|C:/cli.exe'

  it('processus disparu → terminé', () => {
    expect(agentVerdict({ token: 't', pid: 42, identity: vivant() }, () => undefined).state).toBe(
      'termine'
    )
  })

  it('même pid, même empreinte → vivant', () => {
    expect(agentVerdict({ token: 't', pid: 42, identity: vivant() }, vivant).state).toBe('vivant')
  })

  it('même pid et même démarrage, chemin devenu lisible → vivant', () => {
    expect(
      agentVerdict(
        { token: 't', pid: 42, identity: '638904000000000000|' },
        () => '638904000000000000|C:\\Tools\\claude.exe'
      ).state
    ).toBe('vivant')
  })

  it('même pid et même démarrage, chemin devenu illisible → vivant', () => {
    expect(
      agentVerdict(
        { token: 't', pid: 42, identity: '638904000000000000|C:\\Tools\\claude.exe' },
        () => '638904000000000000|'
      ).state
    ).toBe('vivant')
  })

  it('même pid, empreinte DIFFÉRENTE → pid recyclé, pas notre agent', () => {
    // Sans ce contrôle, un processus étranger ayant hérité du numéro ferait croire que l'agent
    // travaille encore — et le run ne reprendrait jamais.
    const verdict = agentVerdict({ token: 't', pid: 42, identity: vivant() }, () => 'autre|X.exe')
    expect(verdict.state).toBe('pid-recycle')
  })

  it('sans pid connu → inconnu, on n’affirme rien', () => {
    expect(agentVerdict({ token: 't' }, vivant).state).toBe('inconnu')
  })

  it('sonde en échec → inconnu plutôt qu’un verdict inventé', () => {
    const verdict = agentVerdict({ token: 't', pid: 42 }, () => {
      throw new Error('sonde indisponible')
    })
    expect(verdict.state).toBe('inconnu')
  })

  it('pid vivant SANS empreinte capturée → on penche vers vivant', () => {
    // Relancer par-dessus un agent réel coûte plus cher qu'attendre : le doute profite à la prudence.
    expect(agentVerdict({ token: 't', pid: 42 }, vivant).state).toBe('vivant')
  })
})

describe('que faire du run au démarrage', () => {
  const mort = (): undefined => undefined
  const vivant = (): string => 'sig'

  it('un seul agent vivant suffit à INTERDIRE la relance', () => {
    const state = {
      agents: [
        { token: 'a', pid: 1, identity: 'sig' },
        { token: 'b', pid: 2, identity: 'autre' }
      ],
      phaseOutputs: []
    }
    const liveness = runLiveness(state, (pid) => (pid === 1 ? 'sig' : undefined))
    expect(liveness.working).toBe(true)
    expect(resumeActionFor(state, (pid) => (pid === 1 ? 'sig' : undefined))).toBe('rattacher')
  })

  it.each([
    ['PID pas encore persisté', { token: 'a', active: true }, () => undefined],
    [
      'sonde tri-état incertaine',
      { token: 'a', active: true, pid: 1, identity: 'sig' },
      () => null
    ],
    [
      'sonde qui lève',
      { token: 'a', active: true, pid: 1, identity: 'sig' },
      () => {
        throw new Error('sonde indisponible')
      }
    ]
  ])('un agent actif inconnu reste rattaché : %s', (_label, agent, identityOf) => {
    expect(resumeActionFor({ agents: [agent], phaseOutputs: [] }, identityOf)).toBe('rattacher')
  })

  it('un ancien agent inactif inconnu ne bloque pas la relance', () => {
    expect(
      resumeActionFor({ agents: [{ token: 'a', active: false }], phaseOutputs: [] }, () => null)
    ).toBe('relancer')
  })

  it('un agent historique inactif terminé → on relance', () => {
    const state = {
      agents: [{ token: 'a', pid: 1, identity: 'sig', active: false }],
      phaseOutputs: []
    }
    expect(resumeActionFor(state, mort)).toBe('relancer')
  })

  it('un appel actif terminé sans preuve récupérable est bloqué, jamais relancé', () => {
    const state = {
      agents: [{ token: 'a', pid: 1, identity: 'sig', active: true }],
      phaseOutputs: []
    }
    expect(resumeActionFor(state, mort)).toBe('bloquer')
  })

  it('un run sans agent et sans réservation active peut se relancer', () => {
    expect(resumeActionFor({ agents: [], phaseOutputs: [] }, vivant)).toBe('relancer')
  })

  it('une réservation active sans aucun agent identifiable est bloquée, jamais relancée', () => {
    expect(
      resumeActionFor(
        {
          agents: [],
          phaseOutputs: [],
          usage: { activeCalls: 1 }
        },
        vivant
      )
    ).toBe('bloquer')
  })

  it('aucun run à reprendre → on ne fait rien', () => {
    expect(resumeActionFor(null, vivant)).toBe('ignorer')
  })
})

describe('réconciliation persistée avant relance', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  it('terminalise et solde une réservation historique sans agent identifiable', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-orphan-reservation-'))
    roots.push(root)
    const quote = compileExecutionQuote('corrige puis teste')
    saveOrchestrationState(root, {
      runId: 'run-orphan-reservation',
      task: 'corrige puis teste',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [],
      startedAt: 1,
      updatedAt: 2
    })

    const terminal = terminalizeInterruptedPersistedRun(
      root,
      'run-orphan-reservation',
      () => undefined,
      9
    )

    expect(terminal?.terminal).toMatchObject({ status: 'interrupted' })
    expect(terminal?.usage).toMatchObject({
      activeCalls: 0,
      failedCalls: 1,
      unpricedCalls: 1,
      unmeteredCalls: 1,
      tokenCoverage: 'partial'
    })
    expect(resumeActionFor(terminal, () => undefined)).toBe('ignorer')
  })

  it('un PID historique inactif ne masque pas une réservation orpheline', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-inactive-pid-'))
    roots.push(root)
    const quote = compileExecutionQuote('corrige puis teste')
    saveOrchestrationState(root, {
      runId: 'run-inactive-pid-reservation',
      task: 'corrige puis teste',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [{ token: 'historique', active: false, pid: 42 }],
      startedAt: 1,
      updatedAt: 2
    })

    const terminal = terminalizeInterruptedPersistedRun(
      root,
      'run-inactive-pid-reservation',
      () => 'processus-sans-rapport',
      9
    )

    expect(terminal?.terminal?.status).toBe('interrupted')
    expect(terminal?.usage?.activeCalls).toBe(0)
  })

  it('classe l’appel actif comme échoué seulement après preuve que son PID est mort', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-dead-'))
    roots.push(root)
    const journalPath = join(root, 'provider-exit-1.jsonl')
    writeFileSync(journalPath, '')
    writeSurvivableExit(journalPath, 1)
    saveOrchestrationState(root, {
      runId: 'run-dead-provider',
      task: 'reprendre sans doubler',
      phaseOutputs: [{ phase: 'build', text: 'acquis' }],
      usage: {
        quoteId: 'quote-1',
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        activeReservationIds: ['reservation-agent-1'],
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-1',
          reservationId: 'reservation-agent-1',
          pid: 42,
          identity: 'ancienne-identité',
          active: true,
          journalPath
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(root, 'run-dead-provider', () => undefined, 9)

    expect(reconciled?.usage).toMatchObject({
      activeCalls: 0,
      failedCalls: 1,
      unpricedCalls: 1,
      unmeteredCalls: 1,
      tokenCoverage: 'partial'
    })
    expect(loadOrchestrationStates(root)[0]).toEqual(reconciled)
    expect(reconciled?.updatedAt).toBe(9)
  })

  it('terminalise sans retry un appel dont le PID est mort sans preuve récupérable', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-dead-unproven-'))
    roots.push(root)
    saveOrchestrationState(root, {
      runId: 'run-dead-unproven-provider',
      task: 'ne jamais doubler',
      phaseOutputs: [],
      usage: {
        quoteId: 'quote-1',
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [{ token: 'agent-1', pid: 42, identity: 'ancienne-identité', active: true }],
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(
      root,
      'run-dead-unproven-provider',
      () => undefined,
      9
    )

    expect(reconciled?.terminal).toEqual({
      status: 'interrupted',
      reason: 'PID provider disparu sans preuve de sortie — relance automatique interdite',
      decidedAt: 9
    })
    expect(reconciled?.usage).toMatchObject({
      activeCalls: 0,
      failedCalls: 1,
      unpricedCalls: 1,
      unmeteredCalls: 1,
      tokenCoverage: 'partial'
    })
    expect(reconciled?.agents?.[0]).toMatchObject({ active: false })
    expect(reconciled?.updatedAt).toBe(9)
    expect(resumeActionFor(reconciled, () => undefined)).toBe('ignorer')

    const secondPass = preparePersistedRunForRelaunch(
      root,
      'run-dead-unproven-provider',
      () => undefined,
      12
    )
    expect(secondPass).toEqual(reconciled)
  })

  it('termine le PID identifie mais bloque lorsque son journal a expire', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-stale-live-'))
    roots.push(root)
    saveOrchestrationState(root, {
      runId: 'run-stale-live-provider',
      task: 'ne jamais attendre indefiniment',
      phaseOutputs: [],
      usage: {
        quoteId: 'quote-1',
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-1',
          pid: 42,
          identity: 'identite-live',
          active: true,
          journalPath: join(root, 'agent.jsonl')
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })
    let terminatedPid: number | undefined
    const terminatePid = (pid: number): boolean => {
      terminatedPid = pid
      return true
    }

    const reconciled = terminalizeInterruptedPersistedRun(
      root,
      'run-stale-live-provider',
      () => 'identite-live',
      20 * 60_000,
      false,
      { lastWriteMs: () => 1, terminatePid }
    )

    expect(terminatedPid).toBe(42)
    expect(reconciled?.terminal?.status).toBe('interrupted')
    expect(reconciled?.usage?.activeCalls).toBe(0)
  })

  it('ne relance jamais un exit=0 dont le résultat terminal est non décodable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-exit-zero-invalid-'))
    roots.push(root)
    const journalPath = join(root, 'claude-invalid-usage.jsonl')
    writeFileSync(
      journalPath,
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'travail potentiellement facturé',
        usage: { input_tokens: 10, output_tokens: 4 }
      })}\n`
    )
    writeSurvivableExit(journalPath, 0)
    const quote = compileExecutionQuote('reprendre sans double coût')
    saveOrchestrationState(root, {
      runId: 'run-exit-zero-invalid',
      task: 'reprendre sans double coût',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        activeReservationIds: ['reservation-exit-zero'],
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-exit-zero',
          reservationId: 'reservation-exit-zero',
          provider: 'claude',
          phase: 'build',
          fanOut: false,
          active: true,
          pid: 42,
          identity: 'ancienne-identité',
          journalPath
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(
      root,
      'run-exit-zero-invalid',
      () => undefined,
      9
    )

    expect(reconciled?.usage).toMatchObject({ activeCalls: 1, failedCalls: 0 })
    let executeCalled = false
    await expect(
      new ExecutionSupervisor().run(
        quote,
        undefined,
        async () => {
          executeCalled = true
          return 'ne doit jamais partir'
        },
        reconciled?.usage
      )
    ).rejects.toThrow(/appel.*actif|activeCalls/i)
    expect(executeCalled).toBe(false)
  })

  it.each([
    ['appel actif avant échec historique', false],
    ['échec historique avant appel actif', true]
  ])(
    'ne laisse jamais un fan-out historique libérer le mauvais appel — %s',
    async (_label, reverseAgents) => {
      const root = mkdtempSync(join(tmpdir(), 'autowin-resume-causal-reservation-'))
      roots.push(root)
      const activeJournal = join(root, 'active-exit-zero-invalid.jsonl')
      const historicalJournal = join(root, 'historical-exit-one.jsonl')
      writeFileSync(
        activeJournal,
        `${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'appel A potentiellement facturé',
          usage: { input_tokens: 10, output_tokens: 4 }
        })}\n`
      )
      writeSurvivableExit(activeJournal, 0)
      writeFileSync(historicalJournal, '')
      writeSurvivableExit(historicalJournal, 1)
      const quote = compileExecutionQuote('reprendre le bon membre du fan-out')
      const activeAgent = {
        token: 'agent-a-active',
        provider: 'claude',
        phase: 'build' as const,
        fanOut: false,
        active: true,
        reservationId: 'reservation-a-active',
        pid: 41,
        identity: 'ancienne-identité-a',
        journalPath: activeJournal
      }
      const historicalAgent = {
        token: 'agent-b-historical-failure',
        provider: 'claude',
        phase: 'build' as const,
        fanOut: true,
        active: false,
        reservationId: 'reservation-b-historical',
        pid: 42,
        identity: 'ancienne-identité-b',
        journalPath: historicalJournal
      }
      const validState: Parameters<typeof saveOrchestrationState>[1] = {
        runId: `run-causal-reservation-${reverseAgents ? 'reverse' : 'forward'}`,
        task: 'reprendre le bon membre du fan-out',
        phaseOutputs: [],
        executionQuote: quote,
        usage: {
          quoteId: quote.id,
          startedAgents: 2,
          startedCalls: 2,
          completedCalls: 0,
          failedCalls: 1,
          activeCalls: 1,
          activeReservationIds: ['reservation-a-active'],
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          totalTokens: 0,
          freshTokens: 0,
          knownCostUsd: null,
          unpricedCalls: 1,
          unmeteredCalls: 1,
          tokenCoverage: 'partial'
        },
        agents: reverseAgents ? [historicalAgent, activeAgent] : [activeAgent, historicalAgent],
        startedAt: 1,
        updatedAt: 2
      }
      saveOrchestrationState(root, validState)
      expect(() =>
        saveOrchestrationState(root, {
          ...validState,
          usage: {
            ...validState.usage!,
            activeReservationIds: ['reservation-b-historical']
          }
        })
      ).toThrow(/checkpoint.*causalement invalide/i)
      const runId = `run-causal-reservation-${reverseAgents ? 'reverse' : 'forward'}`

      const reconciled = preparePersistedRunForRelaunch(root, runId, () => undefined, 9)

      expect(reconciled?.usage).toMatchObject({ activeCalls: 1, failedCalls: 1 })
      let executeCalled = false
      await expect(
        new ExecutionSupervisor().run(
          quote,
          undefined,
          async () => {
            executeCalled = true
            return 'ne doit jamais partir'
          },
          reconciled?.usage
        )
      ).rejects.toThrow(/appel.*actif|activeCalls/i)
      expect(executeCalled).toBe(false)
    }
  )

  it('libère un fan-out terminé après crash pour que la phase soit rejouée au lieu de rester bloquée', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-fanout-success-'))
    roots.push(root)
    const quote = compileExecutionQuote('scoute puis améliore la vue')
    const journals = ['a', 'b'].map((suffix) => {
      const journalPath = join(root, `fanout-${suffix}.jsonl`)
      writeFileSync(
        journalPath,
        `${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: `résultat ${suffix}`,
          total_cost_usd: 0.1,
          usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 0 }
        })}\n`
      )
      writeSurvivableExit(journalPath, 0)
      return journalPath
    })
    saveOrchestrationState(root, {
      runId: 'run-fanout-success',
      task: 'scoute puis améliore la vue',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 2,
        activeReservationIds: ['reservation-a', 'reservation-b'],
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: journals.map((journalPath, index) => ({
        token: `agent-${index}`,
        reservationId: index === 0 ? 'reservation-a' : 'reservation-b',
        provider: 'claude',
        phase: 'scout' as const,
        active: true,
        fanOut: true,
        pid: 40 + index,
        identity: `ancienne-identité-${index}`,
        journalPath
      })),
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(
      root,
      'run-fanout-success',
      () => undefined,
      9
    )

    expect(reconciled?.usage).toMatchObject({ activeCalls: 0, failedCalls: 2 })
    expect(reconciled?.agents?.every((agent) => agent.active === false)).toBe(true)
    expect(resumeActionFor(reconciled, () => undefined)).toBe('relancer')
  })

  it('ne libère pas un appel legacy sans provenance avec un ancien échec inactif', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-legacy-inactive-failure-'))
    roots.push(root)
    const historicalJournal = join(root, 'historical-exit-one.jsonl')
    writeFileSync(historicalJournal, '')
    writeSurvivableExit(historicalJournal, 1)
    const quote = compileExecutionQuote('conserver un appel legacy incertain')
    saveOrchestrationState(root, {
      runId: 'run-legacy-inactive-failure',
      task: 'conserver un appel legacy incertain',
      phaseOutputs: [],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 0,
        failedCalls: 1,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 1,
        unmeteredCalls: 1,
        tokenCoverage: 'partial'
      },
      agents: [
        {
          token: 'agent-historique-inactif',
          provider: 'claude',
          phase: 'build',
          fanOut: false,
          active: false,
          journalPath: historicalJournal
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(
      root,
      'run-legacy-inactive-failure',
      () => undefined,
      9
    )

    expect(reconciled?.usage).toMatchObject({ activeCalls: 1, failedCalls: 1 })
    let executeCalled = false
    await expect(
      new ExecutionSupervisor().run(
        quote,
        undefined,
        async () => {
          executeCalled = true
          return 'ne doit jamais partir'
        },
        reconciled?.usage
      )
    ).rejects.toThrow(/appel.*actif|activeCalls/i)
    expect(executeCalled).toBe(false)
  })

  it('ne touche pas au compteur si la preuve de mort est incomplète', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-unknown-'))
    roots.push(root)
    saveOrchestrationState(root, {
      runId: 'run-unknown-provider',
      task: 'ne pas doubler',
      phaseOutputs: [],
      usage: {
        quoteId: 'quote-1',
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [{ token: 'agent-1' }],
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(
      root,
      'run-unknown-provider',
      () => undefined,
      9
    )

    expect(reconciled?.usage?.activeCalls).toBe(1)
    expect(reconciled?.updatedAt).toBe(2)
  })

  it('rend réellement le snapshot admissible au supervisor après disparition du PID', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-supervisor-'))
    roots.push(root)
    const journalPath = join(root, 'provider-supervisor-exit-1.jsonl')
    writeFileSync(journalPath, '')
    writeSurvivableExit(journalPath, 1)
    const quote = compileExecutionQuote('reprendre le build interrompu')
    saveOrchestrationState(root, {
      runId: 'run-supervisor-retry',
      task: 'reprendre le build interrompu',
      phaseOutputs: [{ phase: 'build', text: 'acquis' }],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 1,
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-1',
          pid: 42,
          identity: 'ancienne-identité',
          active: true,
          journalPath
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })

    const reconciled = preparePersistedRunForRelaunch(root, 'run-supervisor-retry', () => undefined)
    // Reservation d'un appel ORPHELIN : une PART du budget, `cap / appels restants`. Elle suit donc
    // le prereglage du regime, et ces litteraux en sont l'arithmetique exacte :
    //   250 000 000 / 5 000 = 50 000  ·  50 000 000 / 5 000 = 10 000  (`maxProviderCalls`, 5 000).
    // Ils valaient 150 000 / 18 750 avant le 2026-09-12, date a laquelle les prereglages ont ete
    // portes hors d'atteinte sur demande de l'utilisateur : un plafond par defaut ne doit plus
    // couper un travail en cours. La part est plus petite parce qu'il y a plus de parts.
    // Si un prereglage rebouge, ce test doit redevenir ROUGE — c'est sa raison d'etre.
    expect(reconciled?.usage).toMatchObject({
      totalTokens: 50_000,
      freshTokens: 10_000,
      unpricedCalls: 1,
      unmeteredCalls: 1
    })
    let executeCalled = false

    await expect(
      new ExecutionSupervisor().run(
        quote,
        undefined,
        async () => {
          executeCalled = true
          return 'repris'
        },
        reconciled?.usage
      )
    ).resolves.toBe('repris')
    expect(executeCalled).toBe(true)
  })
})

/**
 * UNE ÉTAPE DE RUN COUPÉE PAR LE QUOTA PENDANT UN REDÉMARRAGE repart sur la cible suivante, comme un tour de
 * chat. Le vrai chemin : décision du démarrage, réconciliation du checkpoint, admission du superviseur, puis
 * orchestrateur sur le vrai registre. Seuls les moteurs sont faux.
 */
describe('étape de run dont le compte s’est vidé pendant le redémarrage', () => {
  const roots: string[] = []
  const REFUS = readFileSync(
    join(__dirname, '../providers/fixtures/claude-refus-quota.jsonl'),
    'utf8'
  )
  const HEBDO = "You've hit your weekly limit · resets Dec 28, 4am (Europe/Paris)"

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dossier of roots.splice(0)) rmSync(dossier, { recursive: true, force: true })
  })

  /** Le checkpoint laissé par la première vie de l'app : un build en vol, dont le CLI a fini seul. */
  function coupee(sortie: string, code: number): { root: string; runId: string } {
    const root = mkdtempSync(join(tmpdir(), 'autowin-run-quota-'))
    roots.push(root)
    const journalPath = join(root, 'build.stdout.jsonl')
    writeFileSync(journalPath, sortie)
    writeSurvivableExit(journalPath, code)
    const quote = compileExecutionQuote('explique le calcul de src/x.ts')
    const runId = 'run-quota-redemarrage'
    saveOrchestrationState(root, {
      runId,
      task: 'explique le calcul de src/x.ts',
      phaseOutputs: [{ phase: 'frame', text: 'cadrage acquis' }],
      executionQuote: quote,
      usage: {
        quoteId: quote.id,
        startedAgents: 2,
        startedCalls: 2,
        completedCalls: 1,
        failedCalls: 0,
        activeCalls: 1,
        activeReservationIds: ['reservation-build'],
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        freshTokens: 0,
        knownCostUsd: null,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        tokenCoverage: 'complete'
      },
      agents: [
        {
          token: 'agent-build',
          reservationId: 'reservation-build',
          provider: 'claude',
          phase: 'build',
          fanOut: false,
          active: true,
          pid: 42,
          identity: 'ancienne-identité',
          journalPath
        }
      ],
      startedAt: 1,
      updatedAt: 2
    })
    return { root, runId }
  }

  /** Ce que fait le démarrage de l'app d'un run dont plus personne ne s'occupe. */
  async function redemarrer(
    { root, runId }: { root: string; runId: string },
    comptes: CompteMesure[]
  ): Promise<{ banc: Banc; valide?: boolean; suspendu: boolean }> {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const banc = monterBanc({
      comptes,
      repondre: ({ compte: id, options }) =>
        id === 'A'
          ? { erreur: refusClaude(HEBDO) }
          : {
              resultat: {
                text: options.execution?.phaseAppelante === 'judge' ? 'VALIDE' : 'livrable'
              }
            }
    })
    const suspendre = vi.fn()
    const orch = new Orchestrator({
      registry: banc.registry,
      roles: new RoleModelConfig({
        subagent: { provider: 'claude', model: 'claude-opus-5-5' },
        judge: { provider: 'claude', model: 'claude-opus-5-5' }
      }),
      cost: new CostAggregator(),
      trust: new TrustLedger(),
      executionWorkspace: 'C:\\workspace',
      worktrees: makeTestWorktrees('C:\\workspace'),
      execPhases: ['frame', 'build'] as never,
      onRunQuotaWalled: suspendre
    })
    const etat = loadOrchestrationStates(root).find((run) => run.runId === runId)
    expect(resumeActionFor(etat, () => undefined)).toBe('relancer')
    const repris = preparePersistedRunForRelaunch(root, runId, () => undefined)
    expect(repris?.terminal).toBeUndefined()
    const issue = await new ExecutionSupervisor().run(
      repris!.executionQuote!,
      undefined,
      () =>
        orch.run(
          repris!.task,
          undefined,
          undefined,
          undefined,
          undefined,
          '',
          repris!.phaseOutputs as never
        ),
      repris!.usage
    )
    return { banc, valide: issue.valid, suspendu: suspendre.mock.calls.length > 0 }
  }

  it.each([1, 0])('refus avec le code %i : l’étape finit sur le 2e compte', async (code) => {
    const { banc, valide, suspendu } = await redemarrer(coupee(REFUS, code), [
      compte('claude', 'A', 10),
      compte('claude', 'B', 20)
    ])
    expect(parcours(banc)).toEqual([
      'claude/A/claude-opus-5-5',
      'claude/B/claude-opus-5-5',
      'claude/B/claude-opus-5-5'
    ])
    expect(valide).toBe(true)
    expect(suspendu).toBe(false)
  })

  it('tout Claude vide : l’étape finit sur ChatGPT', async () => {
    const { banc, valide } = await redemarrer(coupee(REFUS, 0), [
      compte('claude', 'A', 10),
      compte('codex', 'X', 10)
    ])
    expect(parcours(banc)).toEqual(['claude/A/claude-opus-5-5', 'codex/X', 'codex/X'])
    expect(valide).toBe(true)
  })

  it('une réponse réussie mais illisible qui cite un quota reste bloquée, jamais relancée', () => {
    const { root, runId } = coupee(
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: "Le refus dit « You've hit your 5-hour limit »."
      })}\n`,
      0
    )
    const etat = preparePersistedRunForRelaunch(root, runId, () => undefined)
    expect(etat?.usage).toMatchObject({ activeCalls: 1, failedCalls: 0 })
  })
})

/**
 * CÂBLAGE de la reprise au démarrage. `index.ts` démarre l'application dès qu'on l'importe : son branchement se lit
 * dans l'arbre du code. Les noms locaux sont suivis, jamais écrits ici, et les conditions sont calculées pour chaque
 * verdict : renommer ou reformuler reste vert, relancer un agent encore vivant rougit.
 */
const demarrage = lireLeCode('src/main/index.ts')
const VERDICTS = ['relancer', 'rattacher', 'bloquer', 'ignorer']
const [boucle, ...autresBoucles] = chercher(demarrage, ts.isForOfStatement).filter(
  (b) => appels(b, 'resumeActionFor').length > 0
)
const runRepris = chercher(boucle!.initializer, ts.isVariableDeclaration)[0]!.name.getText()
/** Les verdicts directs de la boucle ; les autres appels sondent plus tard, dans l'attente. */
const verdictDirect = appels(boucle!, 'resumeActionFor').filter(
  (appel) => ts.isVariableDeclaration(appel.parent) && appel.arguments![0]!.getText() === runRepris
)
const verdict = nomDonneA(verdictDirect[0]!)
const relancer = nomDonneA(appelUnique(demarrage, 'creerRelanceDeRunReprenable'))
const file = nomDonneA(appelUnique(demarrage, 'StartupResumeQueue'))
const miseEnFile = nomDonneA(appelUnique(demarrage, `${file}.enqueue`))
const tourRattache = nomDonneA(appelUnique(boucle!, 'createOrchestrateTurnPersistence'))

/** L'objet de réglages du chargement des fils : celui qui porte `resumableTurnIds`. */
const reglagesDuChargement = (): ts.ObjectLiteralExpression => {
  const objets = chercher(demarrage, ts.isObjectLiteralExpression).filter((objet) =>
    objet.properties.some((p) => p.name?.getText() === 'resumableTurnIds')
  )
  expect(objets).toHaveLength(1)
  return objets[0]!
}
const cle = (nom: string): string | undefined => {
  const propriete = reglagesDuChargement().properties.find((p) => p.name?.getText() === nom)
  return propriete && ts.isPropertyAssignment(propriete)
    ? propriete.initializer.getText()
    : propriete?.name?.getText()
}
const toursReprenables = (): string => cle('resumableTurnIds')!

/** Ce qui s'exécute quand l'attente d'un agent encore vivant se termine. */
const suiteDe = (attente: ts.Node): ts.ArrowFunction => {
  const suite = attente.parent.parent
  return (suite as ts.CallExpression).arguments[0] as ts.ArrowFunction
}
const attentes = appels(boucle!, 'waitUntilRunCanResume')
const dans = (noeud: ts.Node, zone: ts.Node): boolean =>
  noeud.pos >= zone.pos && noeud.end <= zone.end

/** Les situations où `noeud` s'exécute : « verdict », ou « verdict puis issue de l'attente ». */
const situations = (noeud: ts.Node): string[] => {
  const suite = attentes.map(suiteDe).find((s) => dans(noeud, s))
  const issue = suite?.parameters[0]!.name.getText()
  return VERDICTS.flatMap((v) =>
    issue === undefined
      ? seJoue(noeud, boucle!, { [verdict]: v })
        ? [v]
        : []
      : ['relancer', 'bloquer', 'ignorer']
          .filter((i) => seJoue(noeud, boucle!, { [verdict]: v, [issue]: i }))
          .map((i) => `${v} puis ${i}`)
  )
}

describe('câblage — le démarrage consulte la garde avant de relancer', () => {
  it('parcourt TOUS les runs reprenables plutôt qu’un seul', () => {
    expect(autresBoucles).toEqual([])
    const parcourus = chercher(demarrage, ts.isVariableDeclaration).find(
      (v) => v.name.getText() === boucle!.expression.getText()
    )
    expect(appels(parcourus!, 'os.resumableOrchestrations')).toHaveLength(1)
    expect(appels(demarrage, 'os.resumableOrchestration')).toEqual([])
  })

  it('terminalise les PID morts avant de décider quels tours restent streaming', () => {
    const [nettoyage] = appels(demarrage, 'os.terminalizeAbandonedOrchestrations')
    const tours = chercher(demarrage, ts.isVariableDeclaration).find(
      (v) => v.name.getText() === toursReprenables()
    )
    expect(auChargement(nettoyage!) && auChargement(tours!)).toBe(true)
    expect(tours!.pos).toBeGreaterThan(nettoyage!.pos)
  })

  it('chaque run passe par UN verdict, qui lit la date de son journal', () => {
    expect(verdictDirect).toHaveLength(1)
    expect(verdictDirect[0]!.arguments!.length).toBeGreaterThanOrEqual(4)
  })

  it('un run n’est relancé QUE si son verdict, ou la fin de l’attente, le permet', () => {
    const relances = appels(boucle!, relancer)
    expect(relances.flatMap(situations).sort()).toEqual(['rattacher puis relancer', 'relancer'])
  })

  it('toutes les reprises passent par la même file, bornée et rangée par conversation', () => {
    const creation = appelUnique(demarrage, 'StartupResumeQueue')
    expect(creation.arguments!.map((a) => a.getText())).toEqual(['FILS_EN_PARALLELE_MAX'])
    const enfilees = appels(boucle!, miseEnFile)
    for (const relance of appels(boucle!, relancer))
      expect(enfilees.some((mise) => dans(relance, mise))).toBe(true)

    const mise = appelUnique(demarrage, `${file}.enqueue`)
    let fonction: ts.Node = mise
    while (!ts.isArrowFunction(fonction)) fonction = fonction.parent
    const [tache, run] = fonction.parameters.map((p) => p.name.getText())
    // La file ATTEND la tâche : c'est ce qui lui permet de compter ses places.
    const attendues = chercher(mise.arguments![0]!, ts.isAwaitExpression)
    expect(attendues.filter((a) => appels(a, tache!).length === 1)).toHaveLength(1)
    expect(evaluer(mise.arguments![1]!, { [run!]: { conversationId: 'conv-7' } })).toBe('conv-7')
    // Un run qui n'a plus qu'à être livré n'attend pas de place : la file le sait par son troisième argument.
    const [livraison] = appels(mise.arguments![2]!, 'resteSeulementALivrer')
    expect(livraison!.arguments!.map((a) => a.getText())).toEqual([run])
  })

  /*
   * Cette file attend la FIN de chaque run repris : derrière un juge ou un chantier repris, les plans
   * relus au démarrage restaient à l'arrêt jusqu'à leur fin (19/12 : trois plans figés après un
   * redémarrage, un juge et un chantier encore en cours).
   */
  it('les plans de lots repartent sans attendre la fin des runs repris', () => {
    const departs = appels(demarrage, 'bus.plansDeLots.lancerApresDemarrage')
    expect(departs.length).toBeGreaterThan(0)
    const quiAttendent = [
      boucle!,
      ...appels(demarrage, miseEnFile),
      ...appels(demarrage, `${file}.enqueue`)
    ]
    expect(departs.filter((depart) => quiAttendent.some((zone) => dans(depart, zone)))).toEqual([])
  })

  it('un agent encore au travail est SIGNALÉ, pas passé sous silence', () => {
    const ouverture = appelUnique(boucle!, `${tourRattache}.begin`)
    expect(situations(ouverture)).toEqual(['rattacher', 'bloquer'])
    const annonces = appels(ouverture.parent.parent, 'console.log')
    expect(annonces.map((a) => a.getText()).join()).toMatch(/travaille encore/iu)
  })

  it('publie un échec durable, sans relance, quand la fin de l’agent reste sans preuve', () => {
    const echecs = appels(boucle!, `${tourRattache}.fail`)
    expect(echecs.flatMap(situations).sort()).toEqual([
      'bloquer',
      'rattacher puis bloquer',
      'rattacher puis ignorer'
    ])
    for (const echec of echecs) expect(evaluer(echec.arguments![1]!)).toBe(false)
  })

  it('l’échec dit pourquoi : attente expirée, ou relance bloquée pour ne pas payer deux fois', () => {
    const issue = attentes.map((a) => suiteDe(a).parameters[0]!.name.getText())[0]!
    const raisons = appels(boucle!, `${tourRattache}.fail`).map((echec) => {
      const nom = echec.arguments![0]!.getText()
      let bloc: ts.Node = echec
      while (!ts.isBlock(bloc)) bloc = bloc.parent
      return chercher(bloc, ts.isVariableDeclaration).find((v) => v.name.getText() === nom)!
        .initializer!
    })
    const [bloque, attente] = raisons
    expect(evaluer(bloque!)).toMatch(/double coût/u)
    const [choix] = chercher(attente!, ts.isConditionalExpression)
    expect(evaluer(choix!, { [issue]: 'bloquer' })).toMatch(/double coût/u)
    expect(evaluer(choix!, { [issue]: 'ignorer' })).toMatch(/expiré/u)
  })
})

/**
 * CÂBLAGE DU REJEU. Détecter l'agent vivant ne suffit pas : sans relecture de son journal, le
 * travail produit pendant l'absence reste invisible — donc réputé perdu, donc relancé à la main.
 */
describe('câblage — le démarrage rejoue le journal et mémorise où il s’est arrêté', () => {
  const lecture = appelUnique(boucle!, 'tailJournalOnce')
  const memoire = appelUnique(boucle!, 'os.rememberAgentOffsets')

  it('il relit chaque journal DEPUIS l’offset déjà lu, y compris avant un verdict « bloquer »', () => {
    let parAgent: ts.Node = lecture
    while (!ts.isForOfStatement(parAgent)) parAgent = parAgent.parent
    const agent = chercher(parAgent.initializer, ts.isVariableDeclaration)[0]!.name.getText()
    const depuis = lecture.arguments![1]!
    expect(evaluer(depuis, { [agent]: { offset: 42 } })).toBe(42)
    expect(evaluer(depuis, { [agent]: {} })).toBe(0)
    expect(situations(lecture)).toEqual(['rattacher', 'bloquer'])
  })

  // Dans LE message de reprise du chantier, mis à jour d'un redémarrage à l'autre, et non plus une
  // bulle ajoutée à chaque fois (2026-10-13 ; voir index.reprise-du-fil-unique.test.ts).
  it('il remet le récapitulatif dans la conversation', () => {
    expect(appels(boucle!, 'os.conversations.noterRepriseDuChantier')).toHaveLength(1)
  })

  it('il repersiste l’offset atteint — sinon le même texte serait remontré', () => {
    expect(memoire.pos).toBeGreaterThan(lecture.pos)
    expect(evaluer(memoire.arguments![0]!, { [runRepris]: { runId: 'run-7' } })).toBe('run-7')
    const atteint = nomDonneA(lecture)
    const ajouts = appels(boucle!, `${memoire.arguments![1]!.getText()}.push`)
    const offsets = ajouts.map((ajout) => option(ajout, 'offset')?.getText())
    expect(offsets.filter((nom) => nom && atteint.includes(nom))).toHaveLength(1)
  })

  it('un échec de rattachement ne casse pas le démarrage, et se voit', () => {
    const filet = filetAutourDe(lecture)
    expect(filet).toBeDefined()
    expect(filetAutourDe(memoire)).toBe(filet)
    expect(chercher(filet!, ts.isThrowStatement)).toEqual([])
    expect(appels(filet!, 'console.warn')).toHaveLength(1)
  })
})

describe('surveillance continue apres rattachement', () => {
  it("relance des la sortie de l'agent sans exiger un nouveau redemarrage", async () => {
    const actions = ['rattacher', 'rattacher', 'relancer'] as const
    let reads = 0
    let waits = 0

    const result = await waitUntilRunCanResume(
      () => actions[Math.min(reads++, actions.length - 1)],
      async () => {
        waits += 1
      }
    )

    expect(result).toBe('relancer')
    expect(reads).toBe(3)
    expect(waits).toBe(2)
  })

  it("borne l'attente si aucune preuve de fin n'arrive jamais", async () => {
    let waits = 0

    const result = await waitUntilRunCanResume(
      () => 'rattacher',
      async () => {
        waits += 1
        if (waits > 2) throw new Error('attente non bornée')
      },
      2
    )

    expect(result).toBe('ignorer')
    expect(waits).toBe(2)
  })

  /*
   * LE PLAFOND MESURE UN SILENCE, PAS UNE DURÉE (2026-10-09).
   *
   * Après le redémarrage de 09:46, l'app s'est rattachée à run-9d787439fb32-1 (pid 16944) et à son
   * doublon run-6343a3697aa2-1 (pid 16232). Dix minutes plus tard, elle a journalisé « Rattachement
   * expiré sans preuve de fin » et le graphe a tout affiché « interrompu », alors que les deux
   * journaux étaient encore écrits à 10:13 puis à 10:34. Les 600 sondes étaient comptées depuis le
   * début de l'attente, même pendant que l'agent produisait.
   */
  it("n'abandonne pas un agent dont le journal avance encore au-delà du plafond", async () => {
    let ecritA = 1_000
    let reads = 0
    let waits = 0

    const result = await waitUntilRunCanResume(
      () => (reads++ < 6 ? 'rattacher' : 'relancer'),
      async () => {
        waits += 1
        ecritA += 1_000 // le journal a été réécrit pendant la pause
      },
      2,
      () => ecritA
    )

    expect(result).toBe('relancer')
    expect(waits).toBe(6)
  })

  it('un journal qui ne bouge plus épuise toujours le plafond', async () => {
    let waits = 0

    const result = await waitUntilRunCanResume(
      () => 'rattacher',
      async () => {
        waits += 1
        if (waits > 2) throw new Error('attente non bornée')
      },
      2,
      () => 1_000
    )

    expect(result).toBe('ignorer')
    expect(waits).toBe(2)
  })

  it('le silence se compte depuis la DERNIÈRE écriture, pas depuis le début', async () => {
    let ecritA = 1_000
    let waits = 0

    const result = await waitUntilRunCanResume(
      () => 'rattacher',
      async () => {
        waits += 1
        if (waits <= 3) ecritA += 1_000 // trois écritures, puis plus rien
        if (waits > 5) throw new Error('attente non bornée')
      },
      2,
      () => ecritA
    )

    expect(result).toBe('ignorer')
    // 3 pauses suivies d'une écriture, puis 2 pauses muettes = le plafond.
    expect(waits).toBe(5)
  })

  it('une sonde de journal illisible ne vaut pas preuve de production', async () => {
    let waits = 0

    const result = await waitUntilRunCanResume(
      () => 'rattacher',
      async () => {
        waits += 1
        if (waits > 2) throw new Error('attente non bornée')
      },
      2,
      () => undefined
    )

    expect(result).toBe('ignorer')
    expect(waits).toBe(2)
  })
})

describe('runJournalProgressMark — le témoin de production suivi pendant le rattachement', () => {
  const ecritures: Record<string, number | undefined> = {
    'a.jsonl': 5_000,
    'b.jsonl': 9_000,
    'inactif.jsonl': 99_000
  }
  const lastWriteMs = (chemin: string): number | undefined => ecritures[chemin]

  it('rend la dernière écriture parmi les agents ACTIFS', () => {
    expect(
      runJournalProgressMark(
        {
          agents: [
            { token: 'a', provider: 'claude', active: true, fanOut: false, journalPath: 'a.jsonl' },
            { token: 'b', provider: 'claude', active: true, fanOut: false, journalPath: 'b.jsonl' },
            {
              token: 'c',
              provider: 'claude',
              active: false,
              fanOut: false,
              journalPath: 'inactif.jsonl'
            }
          ]
        },
        lastWriteMs
      )
    ).toBe(9_000)
  })

  it("rend undefined quand rien n'est mesurable, et survit à une sonde qui jette", () => {
    expect(runJournalProgressMark({ agents: [] }, lastWriteMs)).toBeUndefined()
    expect(runJournalProgressMark(undefined, lastWriteMs)).toBeUndefined()
    expect(
      runJournalProgressMark(
        {
          agents: [
            { token: 'x', provider: 'claude', active: true, fanOut: false, journalPath: 'x.jsonl' }
          ]
        },
        () => {
          throw new Error('EBUSY')
        }
      )
    ).toBeUndefined()
  })
})

describe('câblage : les deux attentes de rattachement suivent le journal', () => {
  it('un agent rattaché occupe son fil pendant toute l’attente et la suite, puis le rend', () => {
    const occupation = appelUnique(boucle!, 'bus.suivreTravailRepris')
    expect(situations(occupation)).toEqual(['rattacher'])
    const attente = attentes.find(
      (a) => situations(a).includes('rattacher') && a.pos > occupation.pos
    )
    const suite = nomDonneA(attente!)
    const fin = appelUnique(boucle!, `${suite}.finally`)
    expect(situations(fin)).toEqual(['rattacher'])
    expect(appels(fin.arguments![0]!, nomDonneA(occupation))).toHaveLength(1)
  })

  it('chaque attente passe la date du journal : son plafond compte un silence', () => {
    // Le run élu ET son doublon : les deux étaient lâchés au bout de 10 min le 2026-10-09.
    expect(attentes.length).toBeGreaterThanOrEqual(2)
    for (const attente of attentes)
      expect(appels(attente.arguments![3]!, 'runJournalProgressMark')).toHaveLength(1)
  })
})

/**
 * LA CAUSE RACINE DU RUN ZOMBIE — l'empreinte n'était JAMAIS capturée.
 *
 * `agentVerdict` ne peut distinguer « notre agent vit encore » de « un inconnu a hérité du pid »
 * que si l'empreinte a été relevée AU LANCEMENT (`orchestrator.ts` : `this.deps.processIdentity`).
 * Or `os.ts` ne fournissait pas cette sonde : aucun agent persisté ne portait d'`identity`, donc
 * `agentVerdict` retombait sur son défaut prudent « vivant » — À VIE.
 *
 * Constaté sur l'état réel le 2026-08-07 : `run-state/run-135d936755f8-1.json` porte
 * `{"token":…,"journalPath":…,"pid":5396}` — sans `identity`. Conséquence : le
 * démarrage concluait « rattacher » à chaque fois, rouvrait le tour en `streaming` et empilait
 * quatre fois « l'agent … travaille encore ». Le run ne pouvait JAMAIS être déclaré terminé.
 */
describe('câblage — l’empreinte du processus est réellement capturée au lancement', () => {
  it('os.ts fournit la sonde d’empreinte à l’orchestrateur', () => {
    const noyau = lireLeCode('src/main/app/os.ts')
    const sondes = chercher(noyau, ts.isPropertyAssignment).filter(
      (p) => p.name.getText() === 'processIdentity'
    )
    expect(sondes.map((p) => p.initializer.getText())).toEqual(['defaultProcessIdentity'])
  })

  it('sans empreinte capturée, un pid vivant reste présumé vivant — le défaut à ne pas subir', () => {
    // Le comportement lui-même est correct et volontaire ; ce qui manquait, c'est la capture.
    expect(agentVerdict({ token: 'a', pid: 42 }, () => 'inconnu|autre.exe').state).toBe('vivant')
    // Avec l'empreinte, le pid recyclé est démasqué et le run peut enfin être déclaré terminé.
    expect(
      agentVerdict({ token: 'a', pid: 42, identity: 'nous' }, () => 'inconnu|autre.exe').state
    ).toBe('pid-recycle')
  })
})

/**
 * CÂBLAGE DE LA SORTIE D'ATTENTE. Clore le tour au chargement ne sert à rien si le démarrage ne
 * dit pas QUELS tours vont réellement reprendre : sans ce discriminant, un run repris serait
 * annoncé interrompu, ou — le défaut mesuré — aucun tour ne serait annoncé du tout.
 */
describe('câblage — le chargement des conversations connaît les runs reprenables', () => {
  it('chaque chargement reçoit les tours des checkpoints et les appels de chat reprenables', () => {
    const chargements = appels(demarrage, 'persistConversations')
    expect(chargements.length).toBeGreaterThan(0)
    for (const chargement of chargements)
      expect(chargement.arguments![2]!.getText()).toContain(nomDonneA(reglagesDuChargement()))
    expect(cle('appelChatReprenable')).toBeDefined()
    const tours = chercher(demarrage, ts.isVariableDeclaration).find(
      (v) => v.name.getText() === toursReprenables()
    )
    expect(appels(tours!, 'os.resumableOrchestrations')).toHaveLength(1)
  })

  it('les appels de chat ne sont plus inventoriés en synchrone au chargement', () => {
    // gels.jsonl 2026-09-26T09:30 : 8951 ms, dont openSync 3438 ms dans l'inventaire complet.
    const code = analyser(sourceProcessPrincipal())
    expect(appels(code, 'listRecoverableChatProviderCalls')).toEqual([])
    expect(appels(code, 'listRecoverableChatProviderCallsAsync')).toHaveLength(1)
  })
})

describe('après un redémarrage, le journal rend les tests joués (conv-1423)', () => {
  let dossier = ''

  afterEach(() => {
    if (dossier) rmSync(dossier, { recursive: true, force: true })
  })

  // fix-ok: 30 `cd` sur 33 mesurés visent le dossier du tour ; sans lui, un tour récupéré marquerait
  // ces tests « ailleurs ». Le journal le donne : événement `init`, champ `cwd`.
  const recuperer = (
    command: string,
    entree: Record<string, unknown>,
    resultat: { is_error: boolean; content: string },
    cwd?: string
  ): ReturnType<typeof recoverDetachedProviderResult> => {
    dossier = mkdtempSync(join(tmpdir(), 'reattach-tests-'))
    const journal = join(dossier, 'agent.stdout.jsonl')
    writeFileSync(
      journal,
      [
        ...(cwd ? [{ type: 'system', subtype: 'init', cwd }] : []),
        {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command, ...entree } }]
          }
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 't1', ...resultat }] }
        },
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'fini',
          total_cost_usd: 0.1,
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
        }
      ]
        .map((ligne) => JSON.stringify(ligne))
        .join('\n') + '\n'
    )
    writeSurvivableExit(journal, 0)
    return recoverDetachedProviderResult('claude', journal)
  }

  it('un test rouge garde son code de sortie', () => {
    const trace = recuperer(
      'npx vitest run src/a.test.ts',
      {},
      { is_error: true, content: 'Exit code 1\n Tests  1 failed (1)' }
    )?.executionEvidence?.[0]
    expect(trace?.testsLus).toEqual([{ commande: 'npx vitest run src/a.test.ts', codeDeSortie: 1 }])
  })

  it('jumeau : un test vert aussi', () => {
    const trace = recuperer('npm test', {}, { is_error: false, content: '4921 passed' })
      ?.executionEvidence?.[0]
    expect(trace?.testsLus).toEqual([{ commande: 'npm test', codeDeSortie: 0 }])
  })

  it('un test lancé après un `cd` garde son dossier après récupération', () => {
    const trace = recuperer('cd ../autre && npm test', {}, { is_error: false, content: 'ok' })
      ?.executionEvidence?.[0]
    expect(trace?.testsLus).toEqual([
      { commande: 'npm test', codeDeSortie: 0, changementDeDossier: 'cd ../autre' }
    ])
  })

  it('jumeau : un `cd` vers le dossier du tour, lu dans le journal, n’en est pas un changement', () => {
    const trace = recuperer(
      'cd D:/Projet && npm test',
      {},
      { is_error: false, content: 'ok' },
      'D:\\Projet'
    )?.executionEvidence?.[0]
    expect(trace?.testsLus).toEqual([{ commande: 'npm test', codeDeSortie: 0 }])
  })

  it('un test lancé en arrière-plan ne compte pas comme vert', () => {
    const trace = recuperer(
      'npx vitest run',
      { run_in_background: true },
      { is_error: false, content: 'Command running in background with ID: b1' }
    )?.executionEvidence?.[0]
    expect(trace?.testsLus).toBeUndefined()
    expect(trace?.testsNonComptes).toEqual(['npx vitest run'])
  })

  it('un test au code illisible est nommé, sans compter', () => {
    const trace = recuperer('npm test | tail -5', {}, { is_error: false, content: 'fin' })
      ?.executionEvidence?.[0]
    expect(trace?.testsLus).toBeUndefined()
    expect(trace?.testsNonComptes).toEqual(['npm test'])
  })

  it('une commande qui n’est pas un test ne porte rien', () => {
    const trace = recuperer('git status', {}, { is_error: false, content: 'rien' })
      ?.executionEvidence?.[0]
    expect(trace).toBeDefined()
    expect(trace?.testsLus).toBeUndefined()
    expect(trace?.testsNonComptes).toBeUndefined()
  })
})

describe('recoverDetachedProviderResult pour agy (Gemini)', () => {
  let dossier = ''

  afterEach(() => {
    if (dossier) rmSync(dossier, { recursive: true, force: true })
    dossier = ''
  })

  const ecrireJournal = (lignes: unknown[], codeSortie = 0): string => {
    dossier = mkdtempSync(join(tmpdir(), 'reattach-agy-'))
    const journal = join(dossier, 'agy.stdout.jsonl')
    writeFileSync(
      journal,
      lignes.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n',
      'utf8'
    )
    writeSurvivableExit(journal, codeSortie)
    return journal
  }

  it('reconstitue texte, session, usage et preuves outils depuis un journal stream-json agy', () => {
    const journal = ecrireJournal([
      { event: 'init', conversation_id: 'agy-sess-1' },
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: {
            name: 'read_file',
            parameters: { Path: 'src/main/providers/agy.ts' },
            output: 'contenu'
          }
        }
      },
      {
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'Corrigé.'
        }
      },
      {
        event: 'result',
        result: {
          conversation_id: 'agy-sess-1',
          status: 'SUCCESS',
          response: 'Corrigé.',
          usage: { input_tokens: 1000, output_tokens: 50, cache_read_tokens: 4000 }
        }
      }
    ])
    const recupere = recoverDetachedProviderResult('agy', journal, { includeAssistantText: true })
    expect(recupere).toEqual({
      text: 'Corrigé.',
      sessionId: 'agy-sess-1',
      usage: { inputTokens: 5000, outputTokens: 50, cacheReadTokens: 4000 },
      executionEvidence: [
        {
          type: 'read_file',
          kind: 'inspection',
          status: 'completed',
          ok: true,
          summary: 'read_file src/main/providers/agy.ts',
          path: 'src/main/providers/agy.ts',
          paths: ['src/main/providers/agy.ts'],
          stdout: 'contenu',
          outputChars: 7
        }
      ]
    })
  })

  it('conserve ok: false, exitCode, kind verification et testsLus pour agy après redémarrage', () => {
    const journal = ecrireJournal([
      { event: 'init', conversation_id: 'agy-sess-2' },
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          is_error: true,
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'npx vitest run src/a.test.ts' },
            output: 'Test Files  1 failed',
            exit_code: 1
          }
        }
      },
      {
        event: 'result',
        result: {
          conversation_id: 'agy-sess-2',
          status: 'SUCCESS',
          response: 'Test rouge constaté.'
        }
      }
    ])
    const recupere = recoverDetachedProviderResult('agy', journal, { includeAssistantText: true })
    expect(recupere?.executionEvidence).toEqual([
      expect.objectContaining({
        type: 'run_command',
        kind: 'verification',
        status: 'failed',
        ok: false,
        command: 'npx vitest run src/a.test.ts',
        exitCode: 1,
        testsLus: [{ commande: 'npx vitest run src/a.test.ts', codeDeSortie: 1 }]
      })
    ])
  })

  it('se replie sur le texte diffusé ou finish quand result.response est vide', () => {
    const j1 = ecrireJournal([
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'Diffusé.'
        }
      },
      { event: 'result', result: { status: 'SUCCESS', response: '' } }
    ])
    expect(recoverDetachedProviderResult('agy', j1)?.text).toBe('Diffusé.')
    rmSync(dossier, { recursive: true, force: true })

    const j2 = ecrireJournal([
      {
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'finish',
          tool_info: { name: 'finish', parameters: { summary: 'Résumé finish.' } }
        }
      },
      { event: 'result', result: { status: 'SUCCESS', response: '' } }
    ])
    expect(recoverDetachedProviderResult('agy', j2)?.text).toBe('Résumé finish.')
  })

  it('un appel fini sur le quota de Gemini pendant l’absence de l’app est un refus, jamais une réponse', () => {
    const journal = ecrireJournal([SORTIE_QUOTA_EPUISE.trim()])
    expect(recoverDetachedProviderResult('agy', journal)).toBeUndefined()
    const refus = recoverDetachedQuotaRefusal('agy', journal)
    expect(refus).toMatchObject({
      erreur: { retryable: false, usage: { inputTokens: 3_423_525, outputTokens: 25_090 } },
      texte: ''
    })
    expect(refus!.erreur.message).toContain('quota reached')
    expect(evidenceDeLErreur(refus!.erreur)).toMatchObject([
      { type: 'edit_file' },
      { type: 'run_command', exitCode: 0 }
    ])
  })

  it('le quota que Gemini rend en erreur est relu de même, avec le texte déjà écrit', () => {
    const journal = ecrireJournal(
      [
        {
          event: 'step_update',
          step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Je commence.' }
        },
        { event: 'result', result: { status: 'ERROR', error: 'Individual quota reached.' } }
      ],
      1
    )
    expect(recoverDetachedQuotaRefusal('agy', journal)).toMatchObject({
      erreur: { message: 'agy : Individual quota reached.' },
      texte: 'Je commence.'
    })
  })

  it('jumeaux : une réponse qui cite ce refus, et une panne sans rapport, ne sont pas des refus', () => {
    const cite = 'Gemini écrit « ⚠ Individual quota reached. Resets in 28m49s. ».'
    const reponse = ecrireJournal([
      { event: 'result', result: { status: 'SUCCESS', response: cite } }
    ])
    expect(recoverDetachedQuotaRefusal('agy', reponse)).toBeUndefined()
    expect(recoverDetachedProviderResult('agy', reponse)?.text).toBe(cite)
    rmSync(dossier, { recursive: true, force: true })
    const panne = ecrireJournal(
      [{ event: 'result', result: { status: 'ERROR', error: 'socket hang up' } }],
      1
    )
    expect(recoverDetachedQuotaRefusal('agy', panne)).toBeUndefined()
  })

  it('refuse un journal agy sans result réussi ou en erreur', () => {
    const jErreur = ecrireJournal([
      { event: 'result', result: { status: 'ERROR', error: 'quota' } }
    ])
    expect(recoverDetachedProviderResult('agy', jErreur)).toBeUndefined()
    rmSync(dossier, { recursive: true, force: true })

    const jTronque = ecrireJournal([
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'Incomplet'
        }
      }
    ])
    expect(recoverDetachedProviderResult('agy', jTronque)).toBeUndefined()
  })

  it('contrat : chaque moteur CLI actif (claude, codex, agy) est reconnu par recoverDetachedProviderResult', () => {
    const echantillons: Record<'claude' | 'codex' | 'agy', unknown[]> = {
      claude: [
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'ok claude',
          total_cost_usd: 0.01,
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
        }
      ],
      codex: [{ type: 'item.completed', item: { type: 'agent_message', text: 'ok codex' } }],
      agy: [{ event: 'result', result: { status: 'SUCCESS', response: 'ok agy' } }]
    }
    for (const [provider, lignes] of Object.entries(echantillons)) {
      const j = ecrireJournal(lignes)
      expect(recoverDetachedProviderResult(provider, j)?.text).toBe(`ok ${provider}`)
      rmSync(dossier, { recursive: true, force: true })
      dossier = ''
    }
  })
})
