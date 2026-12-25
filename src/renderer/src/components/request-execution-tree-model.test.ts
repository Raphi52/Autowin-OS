import { describe, expect, it, vi } from 'vitest'
import { buildHarnessTimelineFromTrace, type HarnessTraceEvent } from './harness-timeline-model'
import { projectLatestRequestExecution } from './request-execution-tree-model'
import { statusLabelDuNoeud } from './execution-interrupted-status'

function trace(
  id: string,
  turnId: string,
  sequence: number,
  overrides: Partial<HarnessTraceEvent> = {}
): HarnessTraceEvent {
  return {
    id,
    conversationId: 'conv-1',
    turnId,
    timestamp: `2026-07-30T12:00:${String(sequence).padStart(2, '0')}.000Z`,
    sequence,
    type: 'handoff',
    status: 'completed',
    channel: 'internal',
    actor: { id: 'builder', kind: 'agent', label: 'Builder' },
    recipient: { id: 'orchestrator', kind: 'agent', label: 'Orchestrator' },
    payloads: [{ kind: 'app-state', content: 'payload privé' }],
    observation: { boundary: 'orchestration', fidelity: 'exact' },
    provider: { id: 'codex', model: 'gpt-5.6-codex' },
    metrics: { durationMs: 800 },
    ...overrides
  }
}

function runTrace(
  id: string,
  turnId: string,
  sequence: number,
  _runId: string,
  overrides: Record<string, unknown>
): HarnessTraceEvent {
  return trace(id, turnId, sequence, overrides as Partial<HarnessTraceEvent>) as HarnessTraceEvent
}

describe('projectLatestRequestExecution', () => {
  it('affiche le devis entre le workspace et les skills avant tout agent', () => {
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-quote', 1, 'run-quote', {
        type: 'boundary',
        execution: { runId: 'run-quote' },
        run: {
          stage: 'workspace',
          runId: 'run-quote',
          timestampMs: 100,
          workspace: {
            mode: 'worktree',
            repositoryPath: 'C:\\repo',
            path: 'C:\\worktrees\\run-quote'
          }
        }
      }),
      runTrace('quote', 'turn-quote', 2, 'run-quote', {
        type: 'decision',
        execution: { runId: 'run-quote' },
        run: {
          stage: 'quote',
          runId: 'run-quote',
          timestampMs: 110,
          quote: {
            quoteId: 'quote-1',
            regime: 'standard',
            phases: ['frame', 'build'],
            decomposition: { mode: 'disabled', maxNodes: 1 },
            limits: {
              maxProviderCalls: 12,
              maxFreshTokens: 750_000,
              maxTotalTokens: 6_000_000,
              maxAgents: 3,
              maxConcurrency: 3,
              maxDurationMs: 2_700_000,
              maxRecoveries: 1,
              maxUsd: null
            }
          }
        }
      }),
      runTrace('agent', 'turn-quote', 3, 'run-quote', {
        execution: {
          runId: 'run-quote',
          attemptId: 'attempt-1',
          phase: 'build',
          agentId: 'builder',
          taskId: 'task-1'
        }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    const quote = projection.events.find((event) => event.display?.kind === 'quote')
    const skill = projection.events.find((event) => event.display?.kind === 'skill')
    const workspace = projection.events.find(
      (event) => event.display?.kind === 'workspace' && !event.display.workspace?.root
    )

    expect(quote).toMatchObject({
      parentId: workspace?.id,
      display: { kind: 'quote', title: 'Execution plan', runId: 'run-quote' }
    })
    expect(skill?.parentId).toBe(quote?.id)
  })

  // Deux runs du MÊME tour (fan-out, reprise). Des runs de tours DIFFÉRENTS ne se mélangent plus
  // depuis le 2026-10-10 : voir « choix du tour quand la conversation contient un run ».
  it('projette deux runs d’un même tour sous un workspace commun sans collision', () => {
    const workspace = (runId: string, path: string) => ({
      stage: 'workspace' as const,
      runId,
      timestampMs: 100,
      workspace: {
        mode: 'worktree' as const,
        repositoryPath: 'C:\\repo',
        path,
        baseBranch: 'main',
        baseSha: 'abc123'
      }
    })
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('run-1-workspace', 'turn-1', 1, 'run-1', {
        type: 'boundary',
        run: workspace('run-1', 'C:\\worktrees\\run-1'),
        execution: { runId: 'run-1' }
      }),
      runTrace('run-1-agent', 'turn-1', 2, 'run-1', {
        execution: {
          runId: 'run-1',
          attemptId: 'attempt-1',
          phase: 'build',
          agentId: 'builder-1',
          taskId: 'task-1'
        }
      }),
      runTrace('run-2-workspace', 'turn-1', 3, 'run-2', {
        timestamp: '2026-07-30T12:01:00.000Z',
        type: 'boundary',
        run: workspace('run-2', 'C:\\worktrees\\run-2'),
        execution: { runId: 'run-2' }
      }),
      runTrace('run-2-agent', 'turn-1', 4, 'run-2', {
        timestamp: '2026-07-30T12:01:01.000Z',
        execution: {
          runId: 'run-2',
          attemptId: 'attempt-2',
          phase: 'judge',
          agentId: 'judge-2',
          taskId: 'task-2'
        }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    const workspaces = projection.events.filter((event) => event.display?.kind === 'workspace')
    const skills = projection.events.filter((event) => event.display?.kind === 'skill')
    const agents = projection.events.filter((event) => event.display?.kind === 'agent')

    expect(workspaces).toHaveLength(3)
    const commonWorkspace = workspaces.find((event) => event.display?.workspace?.mode === 'base')
    const isolatedWorkspaces = workspaces.filter(
      (event) => event.display?.workspace?.mode === 'worktree'
    )
    expect(commonWorkspace?.display?.workspace?.path).toBe('C:\\repo')
    expect(isolatedWorkspaces.map((event) => event.display?.runId).sort()).toEqual([
      'run-1',
      'run-2'
    ])
    expect(isolatedWorkspaces.map((event) => event.parentId)).toEqual([
      commonWorkspace?.id,
      commonWorkspace?.id
    ])
    expect(skills.map((event) => event.display?.runId).sort()).toEqual(['run-1', 'run-2'])
    expect(agents.map((event) => event.execution?.runId).sort()).toEqual(['run-1', 'run-2'])
    expect(new Set(projection.events.map((event) => event.id)).size).toBe(projection.events.length)
  })

  it('conserve chaque membre du fan-out, l’échec et sa reprise comme tentatives distinctes', () => {
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-1', 1, 'run-1', {
        type: 'boundary',
        execution: { runId: 'run-1' },
        run: {
          stage: 'workspace',
          runId: 'run-1',
          timestampMs: 100,
          workspace: {
            mode: 'worktree',
            repositoryPath: 'C:\\repo',
            path: 'C:\\worktrees\\run-1'
          }
        }
      }),
      runTrace('agent-a-failed', 'turn-1', 2, 'run-1', {
        status: 'failed',
        execution: {
          runId: 'run-1',
          attemptId: 'attempt-a-1',
          phase: 'build',
          agentId: 'agent-a',
          taskId: 'a',
          groupId: 'fanout'
        }
      }),
      runTrace('agent-a-retry', 'turn-1', 3, 'run-1', {
        execution: {
          runId: 'run-1',
          attemptId: 'attempt-a-2',
          phase: 'build',
          agentId: 'agent-a',
          taskId: 'a',
          groupId: 'fanout'
        }
      }),
      runTrace('agent-b', 'turn-1', 4, 'run-1', {
        execution: {
          runId: 'run-1',
          attemptId: 'attempt-b-1',
          phase: 'build',
          agentId: 'agent-b',
          taskId: 'b',
          groupId: 'fanout'
        }
      })
    ])

    const agents = projectLatestRequestExecution(timeline).events.filter(
      (event) => event.display?.kind === 'agent'
    )

    expect(agents).toHaveLength(3)
    expect(agents.map((event) => event.execution?.attemptId)).toEqual([
      'attempt-a-1',
      'attempt-a-2',
      'attempt-b-1'
    ])
    expect(agents.map((event) => event.status)).toEqual(['failed', 'completed', 'completed'])
    expect(new Set(agents.map((event) => event.parentId)).size).toBe(1)
    expect([
      ...new Set(projectLatestRequestExecution(timeline).events.map((event) => event.display?.kind))
    ]).toEqual(['request', 'workspace', 'skill', 'agent', 'closure'])
  })

  it('projette un seul nœud Git du run, son sort et la clôture avec temps et coût', () => {
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-1', 1, 'run-1', {
        type: 'boundary',
        execution: { runId: 'run-1' },
        run: {
          stage: 'workspace',
          runId: 'run-1',
          timestampMs: 100,
          workspace: {
            mode: 'worktree',
            repositoryPath: 'C:\\repo',
            path: 'C:\\worktrees\\run-1'
          }
        }
      }),
      runTrace('agent', 'turn-1', 2, 'run-1', {
        execution: {
          runId: 'run-1',
          attemptId: 'attempt-1',
          phase: 'build',
          agentId: 'builder',
          taskId: 'task-1'
        }
      }),
      runTrace('git', 'turn-1', 3, 'run-1', {
        type: 'boundary',
        execution: { runId: 'run-1' },
        run: {
          stage: 'git',
          runId: 'run-1',
          timestampMs: 220,
          git: {
            outcome: 'conflict',
            rawOutcome: 'conflict',
            commitSha: 'def456',
            baseBranch: 'main',
            files: ['src/a.ts']
          }
        }
      }),
      runTrace('closure-open', 'turn-1', 4, 'run-1', {
        type: 'gate',
        status: 'running',
        execution: { runId: 'run-1' },
        run: {
          stage: 'closure',
          runId: 'run-1',
          timestampMs: 100,
          closure: { status: 'open', totalDurationMs: 0, totalCostUsd: 0 }
        }
      }),
      runTrace('closure-final', 'turn-1', 5, 'run-1', {
        type: 'gate',
        status: 'completed',
        execution: { runId: 'run-1' },
        run: {
          stage: 'closure',
          runId: 'run-1',
          timestampMs: 240,
          closure: {
            status: 'degraded-closed',
            totalDurationMs: 140,
            totalCostUsd: 0.42,
            integrationOutcome: 'conflict'
          }
        }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    const git = projection.events.filter((event) => event.display?.kind === 'git')
    const closure = projection.events.filter((event) => event.display?.kind === 'closure')

    expect(git).toHaveLength(1)
    expect(git[0].display?.git).toMatchObject({
      outcome: 'conflict',
      commitSha: 'def456',
      files: ['src/a.ts']
    })
    expect(closure).toHaveLength(1)
    expect(closure[0].display?.closure).toMatchObject({
      status: 'degraded-closed',
      totalDurationMs: 140,
      totalCostUsd: 0.42
    })
    // fix-ok: - test ajoute UNE seule fois dans run-52d36e67e4de-1 ; le controle des causes
    // en comptait 3 (meme modification sous son chemin complet et son chemin court, plus le releve
    // de fin d'etape).
    // « Rejouer ce run » : la cloture porte le deroule par agent de CE run, calcule par
    // le meme `buildAgentGantt` que la Chronologie — aucun second modele.
    expect(closure[0].display?.gantt?.lanes.map((lane) => lane.key)).toEqual(['builder'])
  })

  it('une cloture sans agent ne porte aucun deroule a rejouer (jumeau)', () => {
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-1', 1, 'run-1', {
        type: 'boundary',
        execution: { runId: 'run-1' },
        run: {
          stage: 'workspace',
          runId: 'run-1',
          timestampMs: 100,
          workspace: { mode: 'worktree', repositoryPath: 'C:\\repo', path: 'C:\\wt\\run-1' }
        }
      }),
      runTrace('closure-final', 'turn-1', 2, 'run-1', {
        type: 'gate',
        status: 'completed',
        execution: { runId: 'run-1' },
        run: {
          stage: 'closure',
          runId: 'run-1',
          timestampMs: 240,
          closure: { status: 'green', totalDurationMs: 140, totalCostUsd: 0.1 }
        }
      })
    ])
    const closure = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'closure'
    )
    expect(closure).toBeDefined()
    expect(closure?.display?.gantt).toBeUndefined()
  })

  it('N1 — n’ajoute aucun nœud Git à un run sans worktree', () => {
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-1', 1, 'run-read', {
        type: 'boundary',
        execution: { runId: 'run-read' },
        run: {
          stage: 'workspace',
          runId: 'run-read',
          timestampMs: 100,
          workspace: { mode: 'base', repositoryPath: 'C:\\repo', path: 'C:\\repo' }
        }
      }),
      runTrace('agent', 'turn-1', 2, 'run-read', {
        execution: {
          runId: 'run-read',
          attemptId: 'attempt-read',
          phase: 'frame',
          agentId: 'reader',
          taskId: 'read'
        }
      }),
      runTrace('closure', 'turn-1', 3, 'run-read', {
        type: 'gate',
        execution: { runId: 'run-read' },
        run: {
          stage: 'closure',
          runId: 'run-read',
          timestampMs: 200,
          closure: { status: 'green', totalDurationMs: 100, totalCostUsd: 0.01 }
        }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    expect(projection.events.filter((event) => event.display?.kind === 'git')).toHaveLength(0)
    expect(projection.events.filter((event) => event.display?.kind === 'closure')).toHaveLength(1)
  })

  it('borne le graphe au tour le plus récent et crée une racine Demande unique', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('old-agent', 'turn-old', 1, {
        timestamp: '2026-07-30T11:00:00.000Z',
        actor: { id: 'old', kind: 'agent', label: 'Ancien agent' }
      }),
      trace('new-agent', 'turn-new', 2, {
        parentId: 'old-agent',
        execution: { phase: 'build', agentId: 'builder', taskId: 'task-new' }
      })
    ])

    const projection = projectLatestRequestExecution(timeline, {
      requestLabel: 'Corrige la vue Graphe'
    })

    expect(projection.turnId).toBe('turn-new')
    expect(projection.events.filter((event) => event.display?.kind === 'request')).toHaveLength(1)
    expect(projection.events.map((event) => event.id)).not.toContain('old-agent')
    expect(projection.events.map((event) => event.actor)).not.toContain('Ancien agent')
    expect(projection.events.find((event) => event.id === 'new-agent')).toMatchObject({
      parentId: 'request:turn-new:phase:build',
      provider: 'codex',
      model: 'gpt-5.6-codex'
    })
  })

  it('représente un fan-out comme des agents frères sous la même phase', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('agent-a', 'turn-1', 1, {
        actor: { id: 'scout-a', kind: 'agent', label: 'Scout A' },
        execution: { phase: 'scout', agentId: 'scout-a', taskId: 'a', groupId: 'scout-panel' }
      }),
      trace('agent-b', 'turn-1', 2, {
        actor: { id: 'scout-b', kind: 'agent', label: 'Scout B' },
        provider: { id: 'claude', model: 'claude-opus-4-8' },
        execution: { phase: 'scout', agentId: 'scout-b', taskId: 'b', groupId: 'scout-panel' }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    const phase = projection.events.find((event) => event.display?.kind === 'phase')
    const agents = projection.events.filter((event) => event.display?.kind === 'agent')

    expect(phase?.label).toBe('Scout')
    expect(agents).toHaveLength(2)
    expect(agents.map((event) => event.parentId)).toEqual([phase?.id, phase?.id])
    expect(agents.map((event) => `${event.actor}:${event.provider}:${event.model}`)).toEqual([
      'Scout A:codex:gpt-5.6-codex',
      'Scout B:claude:claude-opus-4-8'
    ])
  })

  // LE TITRE VISIBLE D'UNE ÉTAPE ÉTAIT SON IDENTIFIANT BRUT (2026-10-22) : le graphe
  // écrit `display.title`, qui valait « skill · learn » ; la table des libellés (« Learn ») n'était
  // lue par aucun affichage d'étape. Entrée qui fait échouer ces tests si le titre ne passe plus par
  // la table : la phase `learn` (titre « skill · learn » ou « learn » au lieu de « Learn »).
  // fix-ok: run-43f8396b503d-1 — ces tests ont été réécrits parce que leur première version
  // vérifiait `label`, champ qu'aucun nœud d'étape n'affiche (WorkflowExecutionGraph.tsx:922 lit
  // `display.title`) : mesuré en rendant le graphe, qui montrait « skill · learn » avec les tests
  // verts. La 3e édition corrigeait une barre oblique inverse mal échappée par le shell.
  it('titre les étapes build, judge, learn et salvage par leur libellé, hors run', () => {
    const timeline = buildHarnessTimelineFromTrace(
      ['build', 'judge', 'learn', 'salvage'].map((phase, index) =>
        trace(`agent-${phase}`, 'turn-1', index + 1, {
          actor: { id: phase, kind: 'agent', label: phase },
          execution: { phase, agentId: phase, taskId: phase }
        })
      )
    )

    const phases = projectLatestRequestExecution(timeline).events.filter(
      (event) => event.display?.kind === 'phase'
    )

    expect(phases.map((event) => event.display?.title)).toEqual([
      'Build',
      'Judge',
      'Learn',
      'Salvage'
    ])
    expect(phases.map((event) => event.label)).toEqual(['Build', 'Judge', 'Learn', 'Salvage'])
  })

  // Le graphe d'un VRAI run passe par l'autre projection (nœuds `skill`) : c'est elle qu'on voit.
  it('titre les étapes d’un run par leur libellé, et garde la phase brute pour la skill', () => {
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-1', 1, 'run-1', {
        type: 'boundary',
        execution: { runId: 'run-1' },
        run: {
          stage: 'workspace',
          runId: 'run-1',
          timestampMs: 100,
          workspace: { mode: 'worktree', repositoryPath: 'C:\\repo', path: 'C:\\wt\\run-1' }
        }
      }),
      ...['build', 'judge', 'learn', 'salvage'].map((phase, index) =>
        runTrace(`agent-${phase}`, 'turn-1', index + 2, 'run-1', {
          execution: {
            runId: 'run-1',
            attemptId: `attempt-${phase}`,
            phase,
            agentId: phase,
            taskId: phase
          }
        })
      )
    ])

    const skills = projectLatestRequestExecution(timeline).events.filter(
      (event) => event.display?.kind === 'skill'
    )

    expect(skills.map((event) => event.display?.title)).toEqual([
      'Build',
      'Judge',
      'Learn',
      'Salvage'
    ])
    // L'identifiant reste porté pour la ligne « phase · learn » du détail et l'attribut du nœud.
    expect(skills.map((event) => event.display?.skillName)).toEqual([
      'build',
      'judge',
      'learn',
      'salvage'
    ])
  })

  it.each([
    ['think', 'Think'],
    ['learn', 'Learn'],
    ['salvage', 'Salvage'],
    ['remake', 'Remake'],
    ['gel', 'Gel'],
    ['residus', 'Résidus'],
    ['steal', 'Steal'],
    // Le jumeau : une étape que la table ne connaît pas garde son identifiant, sans être masquée.
    ['etape-inconnue', 'etape-inconnue']
  ])('titre le nœud de l’étape %s « %s »', (phase, libelle) => {
    const timeline = buildHarnessTimelineFromTrace([
      trace(`agent-${phase}`, 'turn-1', 1, {
        execution: { phase, agentId: phase, taskId: phase }
      })
    ])

    const etape = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'phase'
    )

    expect(etape?.display?.title).toBe(libelle)
    expect(etape?.label).toBe(libelle)
  })

  it('ne fabrique pas de causalité entre deux phases indépendantes', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('build-agent', 'turn-1', 1, {
        execution: { phase: 'build', agentId: 'builder', taskId: 'build-1' }
      }),
      trace('judge-agent', 'turn-1', 2, {
        type: 'verdict',
        actor: { id: 'judge', kind: 'agent', label: 'Judge' },
        execution: { phase: 'judge', agentId: 'judge', taskId: 'judge-1' }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    const phases = projection.events.filter((event) => event.display?.kind === 'phase')

    expect(phases.map((event) => [event.execution?.phase, event.parentId])).toEqual([
      ['build', 'request:turn-1'],
      ['judge', 'request:turn-1']
    ])
  })

  it('conserve le parent observé lors d’une convergence multi-dépendances', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('agent-a', 'turn-1', 1, {
        execution: { phase: 'build', agentId: 'a', taskId: 'a' }
      }),
      trace('agent-b', 'turn-1', 2, {
        execution: { phase: 'build', agentId: 'b', taskId: 'b' }
      }),
      trace('agent-c', 'turn-1', 3, {
        parentId: 'agent-b',
        execution: {
          phase: 'build',
          agentId: 'c',
          taskId: 'c',
          dependencyIds: ['a', 'b']
        }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)

    expect(projection.events.find((event) => event.id === 'agent-c')).toMatchObject({
      parentId: 'agent-b',
      display: { dependencyIds: ['a', 'b'] }
    })
  })

  it('présente le quorum local comme un événement sans identité provider', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('quorum', 'turn-1', 1, {
        type: 'verdict',
        actor: { id: 'judge:quorum', kind: 'system', label: 'orchestrator' },
        provider: undefined,
        execution: {
          phase: 'judge',
          agentId: 'judge:quorum',
          taskId: 'judge:quorum',
          groupId: 'judge:quorum',
          dependencyIds: ['judge:a', 'judge:b']
        }
      })
    ])

    const quorum = projectLatestRequestExecution(timeline).events.find(
      (event) => event.id === 'quorum'
    )

    expect(quorum).toMatchObject({
      provider: undefined,
      model: undefined,
      display: { kind: 'event', title: 'Local aggregation' }
    })
  })

  // Noms du graphe en anglais : l'étape s'appelle « Judge », son agent aussi — plus de
  // « Judge » au-dessus de trois « Juge ».
  it('nomme « Judge » l’agent qui rend le verdict, comme son étape', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('juge-a', 'turn-1', 1, {
        type: 'verdict',
        execution: { phase: 'judge', agentId: 'judge:a', taskId: 'judge:a' }
      })
    ])

    const juge = projectLatestRequestExecution(timeline).events.find(
      (event) => event.id === 'juge-a'
    )

    expect(juge?.display?.title).toBe('Judge')
  })

  it('regroupe les événements techniques d’un appel provider dans le nœud agent', () => {
    const execution = { phase: 'build', agentId: 'builder', taskId: 'build-1' }
    const timeline = buildHarnessTimelineFromTrace([
      trace('handoff', 'turn-1', 1, { execution }),
      trace('message', 'turn-1', 2, {
        parentId: 'handoff',
        type: 'message',
        execution
      }),
      trace('injection', 'turn-1', 3, {
        parentId: 'message',
        type: 'injection',
        execution
      }),
      trace('boundary', 'turn-1', 4, {
        parentId: 'injection',
        type: 'boundary',
        execution
      }),
      trace('response', 'turn-1', 5, {
        parentId: 'boundary',
        type: 'model-response',
        execution,
        metrics: { durationMs: 1250 }
      })
    ])

    const projection = projectLatestRequestExecution(timeline)

    expect(projection.events.map((event) => event.id)).toEqual([
      'request:turn-1',
      'request:turn-1:phase:build',
      'handoff'
    ])
    expect(
      projection.events.find((event) => event.id === 'handoff')?.display?.observedEventIds
    ).toEqual(['handoff', 'message', 'injection', 'boundary', 'response'])
    expect(projection.events.find((event) => event.id === 'handoff')?.durationMs).toBe(1250)
  })

  it('propage la phase de l’agent sur toute une chaîne de cards auxiliaires', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('agent', 'turn-1', 1, {
        execution: { phase: 'build', agentId: 'builder', taskId: 'build-1' }
      }),
      trace('tool', 'turn-1', 2, {
        parentId: 'agent',
        type: 'tool-call',
        provider: undefined,
        execution: undefined
      }),
      trace('result', 'turn-1', 3, {
        parentId: 'tool',
        type: 'tool-result',
        provider: undefined,
        execution: undefined
      })
    ])

    const projection = projectLatestRequestExecution(timeline)

    // L'appel et son résultat ne font qu'UNE action : le résultat est absorbé, pas un second bloc.
    expect(projection.events.find((event) => event.id === 'tool')?.display).toMatchObject({
      workflow: 'autowin',
      skillName: 'build',
      observedEventIds: ['tool', 'result']
    })
    expect(projection.events.find((event) => event.id === 'result')).toBeUndefined()
  })

  it('reste honnête avec un chat direct sans métadonnée d’exécution', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('message', 'turn-legacy', 1, {
        type: 'message',
        actor: { id: 'orchestrator', kind: 'agent', label: 'Orchestrator' },
        execution: undefined
      }),
      trace('response', 'turn-legacy', 2, {
        parentId: 'message',
        type: 'model-response',
        execution: undefined
      })
    ])

    const projection = projectLatestRequestExecution(timeline)
    const agent = projection.events.find((event) => event.display?.kind === 'agent')

    expect(projection.events).toHaveLength(2)
    expect(agent).toMatchObject({
      id: 'message',
      parentId: 'request:turn-legacy',
      actor: 'Orchestrator',
      provider: 'codex',
      model: 'gpt-5.6-codex'
    })
    expect(agent?.display).toMatchObject({
      workflow: 'direct'
    })
    expect(agent?.display?.skillName).toBeUndefined()
    expect(agent?.display?.limitation).toContain('Chat direct')
  })

  it('termine la skill quand le statut terminal remplace le demarrage de la meme tentative', () => {
    const execution = {
      runId: 'run-1',
      attemptId: 'attempt-1',
      phase: 'build',
      agentId: 'builder',
      taskId: 'task-1'
    }
    const timeline = buildHarnessTimelineFromTrace([
      runTrace('workspace', 'turn-1', 1, 'run-1', {
        type: 'boundary',
        execution: { runId: 'run-1' },
        run: {
          stage: 'workspace',
          runId: 'run-1',
          timestampMs: 100,
          workspace: {
            mode: 'worktree',
            repositoryPath: 'C:\\repo',
            path: 'C:\\worktrees\\run-1'
          }
        }
      }),
      runTrace('agent-running', 'turn-1', 2, 'run-1', {
        status: 'running',
        execution
      }),
      runTrace('agent-completed', 'turn-1', 3, 'run-1', {
        status: 'completed',
        execution
      })
    ])

    const skill = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'skill'
    )

    expect(skill?.status).toBe('completed')
  })
})

/**
 * UNE ABSENCE NE DOIT PAS S'AFFICHER COMME UNE ACTIVITÉ.
 *
 * Un run non clos (`closure.status === 'open'`, l'état NORMAL d'un run en vol) produisait un nœud
 * intitulé « Clôture du run » au statut `running`, donc rendu « en cours ». Le libellé affirmait que la
 * clôture était en train de se faire, alors que la vérité est que rien n'est clos — et la carte
 * affichait `0 ms · 0 $`, preuve qu'il ne s'y passait rien.
 *
 * Constaté le 2026-08-06 : l'utilisateur a cru sa session arrêtée en voyant cette carte, alors que les
 * phases tournaient normalement. Sur un graphe où tous les autres « en cours » signifient un travail
 * qui avance, celui-là signifiait l'inverse.
 */
describe('nœud de clôture — un run non clos est EN ATTENTE, pas en cours', () => {
  const workspace = (runId: string) =>
    runTrace('workspace', 'turn-c', 1, runId, {
      type: 'boundary',
      execution: { runId },
      run: {
        stage: 'workspace',
        runId,
        timestampMs: 100,
        workspace: { mode: 'worktree', repositoryPath: 'C:\\repo', path: 'C:\\wt\\a' }
      }
    })

  const closure = (runId: string, status: string, sequence = 2) =>
    runTrace(`closure-${status}`, 'turn-c', sequence, runId, {
      type: 'gate',
      execution: { runId },
      run: {
        stage: 'closure',
        runId,
        timestampMs: 200,
        closure: { status, totalDurationMs: 0, totalCostUsd: 0 }
      }
    })

  const noeudDeCloture = (statut: string) => {
    const timeline = buildHarnessTimelineFromTrace([workspace('run-c'), closure('run-c', statut)])
    const projection = projectLatestRequestExecution(timeline)
    return projection.events.find((event) => event.display?.kind === 'closure')
  }

  it('un run OUVERT rend un nœud « en attente », jamais « en cours »', () => {
    const noeud = noeudDeCloture('open')
    expect(noeud).toBeDefined()
    // `pending` est déjà traduit « en attente » par statusLabel : rien à ajouter au rendu.
    expect(noeud?.status).toBe('pending')
    expect(noeud?.status).not.toBe('running')
  })

  it('un run ROUGE reste un échec — discriminant', () => {
    expect(noeudDeCloture('red')?.status).toBe('failed')
  })

  it('un run VERT reste terminé — discriminant', () => {
    expect(noeudDeCloture('green')?.status).toBe('completed')
  })

  it('une clôture dégradée reste terminée — discriminant', () => {
    expect(noeudDeCloture('degraded-closed')?.status).toBe('completed')
  })

  /**
   * Le BILAN du run (demande du 2026-10-13) relit le verdict du juge au clic. Le nœud doit donc
   * nommer les verdicts RENDUS de CE run, dans l'ordre — pas le démarrage du juge (`running`), et pas
   * le verdict d'un autre run du même tour.
   */
  it('nomme les verdicts rendus par le juge de CE run, sans le démarrage du juge', () => {
    const juge = (id: string, sequence: number, runId: string, status: 'running' | 'completed') =>
      runTrace(id, 'turn-c', sequence, runId, {
        type: 'verdict',
        status,
        actor: { id: 'judge:single', kind: 'agent', label: 'judge' },
        execution: { runId, phase: 'judge', agentId: 'judge:single', attemptId: `${id}-a` }
      })
    const timeline = buildHarnessTimelineFromTrace([
      workspace('run-c'),
      juge('juge-demarre', 2, 'run-c', 'running'),
      juge('juge-passage-1', 3, 'run-c', 'completed'),
      juge('juge-autre-run', 4, 'run-z', 'completed'),
      juge('juge-passage-2', 5, 'run-c', 'completed'),
      closure('run-c', 'green', 6)
    ])
    const noeud = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'closure' && event.display.runId === 'run-c'
    )
    expect(noeud?.display?.verdictEventIds).toEqual(['juge-passage-1', 'juge-passage-2'])
  })

  /**
   * SECOND ORDRE, ÉCARTÉ PAR LECTURE plutôt que par un test qui n'aurait rien gardé.
   *
   * Le statut d'un nœud « demande » agrège ses enfants sur `running` seul, ce qui aurait pu faire
   * passer un run abandonné (clôture ouverte à vie) pour « terminé » — un faux vert. Mais
   * `projectLatestRequestExecution` RETOURNE avant de construire ce nœud dès qu'une projection de run
   * existe : cette agrégation appartient à la branche SANS run, où aucune clôture n'est émise. Le
   * chemin corrigé ici ne la traverse jamais.
   */
})

/**
 * LE GRAPHE NE MONTRAIT QUE LA DERNIÈRE DEMANDE.
 *
 * `timeline.turns[0]` était pris sans alternative : tout l'historique de la conversation existait
 * dans la trace et restait inatteignable. Le panneau ne peut pas remplacer les onglets Sous-agents
 * et Run — qui listent, eux, TOUS les tours — tant qu'il ne sait pas remonter dans le temps.
 */
describe('choix du tour projeté', () => {
  const deuxTours = (): ReturnType<typeof buildHarnessTimelineFromTrace> =>
    buildHarnessTimelineFromTrace([
      trace('m-vieux', 'turn-vieux', 1, {
        type: 'message',
        payloads: [{ kind: 'text', content: 'UTILISATEUR: repare le gate' }]
      }),
      trace('a-vieux', 'turn-vieux', 2, { execution: { phase: 'build' } }),
      trace('m-recent', 'turn-recent', 3, {
        type: 'message',
        payloads: [{ kind: 'text', content: 'UTILISATEUR: ajoute un module' }]
      }),
      trace('a-recent', 'turn-recent', 4, { execution: { phase: 'judge' } })
    ])

  it('expose les tours sélectionnables, du plus récent au plus ancien', () => {
    const projection = projectLatestRequestExecution(deuxTours())

    expect(projection.turnId).toBe('turn-recent')
    expect(projection.turns?.map((turn) => turn.id)).toEqual(['turn-recent', 'turn-vieux'])
    expect(projection.turns?.[1].label).toContain('repare le gate')
  })

  it('projette le tour DEMANDÉ, pas le dernier', () => {
    const projection = projectLatestRequestExecution(deuxTours(), { turnId: 'turn-vieux' })

    expect(projection.turnId).toBe('turn-vieux')
    expect(projection.events.some((event) => event.id === 'a-vieux')).toBe(true)
    expect(projection.events.some((event) => event.id === 'a-recent')).toBe(false)
  })

  it('un turnId inconnu retombe sur le dernier tour plutôt que sur du vide', () => {
    const projection = projectLatestRequestExecution(deuxTours(), { turnId: 'turn-fantome' })

    expect(projection.turnId).toBe('turn-recent')
    expect(projection.events.length).toBeGreaterThan(0)
  })
})

/**
 * UN RUN ANCIEN NE CONFISQUE PLUS LE GRAPHE.
 *
 * La vue des runs passait AVANT le choix du tour et lisait TOUS les tours : dès qu'une conversation
 * contenait un seul run orchestré, le sélecteur disparaissait (aucune liste de tours rendue), le tour
 * choisi était ignoré, et le tour annoncé était le DERNIER même quand le graphe montrait un vieux run.
 * Le panneau apparie le fil des sous-agents sur ce tour annoncé : il associait donc le mauvais fil.
 * Mesuré le 2026-10-10 sur les traces réelles : 25 conversations ont un run, 9 d'entre elles finissent
 * par un tour sans run — leur dernière demande était inatteignable.
 */
describe('choix du tour quand la conversation contient un run', () => {
  const workspaceFact = (id: string, turnId: string, sequence: number, runId: string) =>
    runTrace(id, turnId, sequence, runId, {
      type: 'boundary',
      execution: { runId },
      run: {
        stage: 'workspace',
        runId,
        timestampMs: 100,
        workspace: { mode: 'worktree', repositoryPath: 'C:\\repo', path: `C:\\wt\\${runId}` }
      }
    })
  const runPuisChat = (): ReturnType<typeof buildHarnessTimelineFromTrace> =>
    buildHarnessTimelineFromTrace([
      trace('m-run', 'turn-run', 1, {
        type: 'message',
        payloads: [{ kind: 'user-message', content: 'UTILISATEUR: lance le build' }]
      }),
      workspaceFact('ws-run', 'turn-run', 2, 'run-1'),
      runTrace('agent-run', 'turn-run', 3, 'run-1', {
        execution: { runId: 'run-1', attemptId: 'attempt-1', phase: 'build', agentId: 'builder' }
      }),
      trace('m-chat', 'turn-chat', 4, {
        type: 'message',
        payloads: [{ kind: 'user-message', content: 'UTILISATEUR: explique le graphe' }],
        provider: { id: 'claude', model: 'opus' }
      })
    ])

  it('un run au tour 1 et un chat simple au tour 2 : deux tours au sélecteur, le tour 2 affiché', () => {
    const projection = projectLatestRequestExecution(runPuisChat())

    expect(projection.turns?.map((turn) => turn.id)).toEqual(['turn-chat', 'turn-run'])
    expect(projection.turnId).toBe('turn-chat')
    expect(projection.events.some((event) => event.id === 'm-chat')).toBe(true)
    expect(projection.events.some((event) => event.display?.kind === 'workspace')).toBe(false)
  })

  it('le tour du run choisi montre CE run et annonce CE tour', () => {
    const projection = projectLatestRequestExecution(runPuisChat(), { turnId: 'turn-run' })

    expect(projection.turnId).toBe('turn-run')
    expect(projection.runIds).toEqual(['run-1'])
    expect(projection.turns?.map((turn) => turn.id)).toEqual(['turn-chat', 'turn-run'])
    expect(projection.events.some((event) => event.display?.kind === 'agent')).toBe(true)
    expect(projection.events.some((event) => event.id === 'm-chat')).toBe(false)
  })

  it('deux runs de deux tours : chaque tour ne montre QUE son run', () => {
    const timeline = buildHarnessTimelineFromTrace([
      workspaceFact('ws-1', 'turn-1', 1, 'run-1'),
      workspaceFact('ws-2', 'turn-2', 2, 'run-2')
    ])

    expect(projectLatestRequestExecution(timeline).runIds).toEqual(['run-2'])
    expect(projectLatestRequestExecution(timeline, { turnId: 'turn-1' }).runIds).toEqual(['run-1'])
  })

  it('un run repris dans un autre tour garde son dépôt et sa clôture d’origine', () => {
    // `relaunch-resumable-run.ts` persiste le cycle de vie repris sous `resumeTurnId` : les faits
    // d'un même run se répartissent alors sur deux tours, et le tour de reprise doit le montrer ENTIER.
    const timeline = buildHarnessTimelineFromTrace([
      workspaceFact('ws-1', 'turn-1', 1, 'run-1'),
      runTrace('closure-1', 'turn-reprise', 2, 'run-1', {
        timestamp: '2026-07-30T12:05:00.000Z',
        type: 'gate',
        execution: { runId: 'run-1' },
        run: {
          stage: 'closure',
          runId: 'run-1',
          timestampMs: 200,
          closure: { status: 'green', totalDurationMs: 10, totalCostUsd: 0 }
        }
      })
    ])

    const projection = projectLatestRequestExecution(timeline, { turnId: 'turn-reprise' })
    expect(projection.turnId).toBe('turn-reprise')
    expect(projection.events.some((event) => event.id === 'workspace:run:run-1')).toBe(true)
    expect(projection.events.find((event) => event.id === 'closure:run-1')?.status).toBe(
      'completed'
    )
  })
})

/**
 * LE DÉTAIL D'UN SOUS-AGENT DE RUN MONTRE CE QU'IL A REÇU, RENDU, ET POURQUOI IL A ÉCHOUÉ.
 *
 * Constaté le 2026-10-10 : dans un run orchestré, cliquer un sous-agent disait
 * « Aucun prompt ni retour enregistré » — la projection des runs construisait chaque agent avec
 * `payloads: []`. Les traces réelles portent pourtant tout : le prompt du sous-agent est
 * un `message` relié à sa TENTATIVE (`attemptId`), pas par parenté ; les six échecs de
 * `scout:dette` écrivent leur cause dans la charge du relais en échec. Formes rejouées ci-dessous.
 */
describe('sous-agent de run — prompt, retour et cause d’échec', () => {
  const runId = 'run-detail'
  const exec = (attemptId: string, agentId = 'think:subagent', phase = 'think') => ({
    runId,
    attemptId,
    phase,
    agentId,
    taskId: `${agentId}:task`
  })
  const workspace = runTrace('workspace', 'turn-d', 1, runId, {
    type: 'boundary',
    execution: { runId },
    run: {
      stage: 'workspace',
      runId,
      timestampMs: 100,
      workspace: { mode: 'worktree', repositoryPath: 'C:\\repo', path: 'C:\\wt\\run-detail' }
    }
  })
  const agentOf = (events: HarnessTraceEvent[], attemptId: string) =>
    projectLatestRequestExecution(buildHarnessTimelineFromTrace(events)).events.find(
      (event) => event.display?.kind === 'agent' && event.execution?.attemptId === attemptId
    )

  it('remonte le prompt relié par tentative, le retour unique et le raisonnement — jamais un contenu d’outil', () => {
    const agent = agentOf(
      [
        workspace,
        runTrace('start', 'turn-d', 2, runId, {
          status: 'running',
          execution: exec('att-ok'),
          payloads: [{ kind: 'app-state', content: 'payload privé' }]
        }),
        runTrace('prompt', 'turn-d', 3, runId, {
          type: 'message',
          parentId: 'outil-du-parent',
          execution: exec('att-ok'),
          payloads: [{ kind: 'user-message', content: 'PROMPT DU SOUS-AGENT' }]
        }),
        runTrace('system', 'turn-d', 4, runId, {
          type: 'injection',
          parentId: 'prompt',
          execution: exec('att-ok'),
          payloads: [{ kind: 'system-instruction', content: 'INSTRUCTIONS DU KIT' }]
        }),
        runTrace('outil', 'turn-d', 5, runId, {
          type: 'tool-call',
          execution: exec('att-ok'),
          payloads: [
            { kind: 'tool-call', content: 'Bash rm -rf' },
            { kind: 'error', content: 'ERREUR OUTIL SENSIBLE' }
          ]
        }),
        runTrace('reponse', 'turn-d', 6, runId, {
          type: 'model-response',
          execution: exec('att-ok'),
          payloads: [{ kind: 'model-response', content: 'RETOUR DU SOUS-AGENT' }]
        }),
        runTrace('end', 'turn-d', 7, runId, {
          execution: exec('att-ok'),
          payloads: [
            { kind: 'model-response', content: 'RETOUR DU SOUS-AGENT' },
            { kind: 'reasoning', content: 'PENSÉE DU SOUS-AGENT' }
          ]
        })
      ],
      'att-ok'
    )

    expect(agent?.payloads.map((payload) => [payload.kind, payload.content])).toEqual([
      ['user-message', 'PROMPT DU SOUS-AGENT'],
      ['system-instruction', 'INSTRUCTIONS DU KIT'],
      ['model-response', 'RETOUR DU SOUS-AGENT'],
      ['reasoning', 'PENSÉE DU SOUS-AGENT']
    ])
    expect(agent?.display?.failure).toBeUndefined()
  })

  it('écrit la cause d’un échec sur le nœud, telle que la trace l’a enregistrée', () => {
    const cause = 'checkpoint orchestration causalement invalide : liens de reservation incoherents'
    const agent = agentOf(
      [
        workspace,
        runTrace('start', 'turn-d', 2, runId, {
          status: 'running',
          execution: exec('att-ko', 'scout:dette', 'scout')
        }),
        runTrace('fail', 'turn-d', 3, runId, {
          status: 'failed',
          execution: exec('att-ko', 'scout:dette', 'scout'),
          payloads: [{ kind: 'model-response', content: cause }]
        })
      ],
      'att-ko'
    )

    expect(agent?.status).toBe('failed')
    expect(agent?.display?.failure).toBe(cause)
    expect(agent?.payloads).toEqual([{ kind: 'model-response', content: cause }])
  })

  // Le prompt est écrit DÈS le démarrage (2026-10-13), puis de nouveau avec la réponse : un seul
  // prompt à l'écran, pendant l'étape comme après.
  it('montre le prompt d’un sous-agent dès son démarrage, sans le doubler à sa fin', () => {
    const depart = runTrace('start', 'turn-d', 2, runId, {
      status: 'running',
      execution: exec('att-live'),
      payloads: [
        { kind: 'app-state', content: 'exec démarré' },
        { kind: 'user-message', content: 'MISSION DU SOUS-AGENT' }
      ]
    })
    const enCours = agentOf([workspace, depart], 'att-live')
    expect(enCours?.status).toBe('running')
    expect(enCours?.payloads).toEqual([{ kind: 'user-message', content: 'MISSION DU SOUS-AGENT' }])

    const fini = agentOf(
      [
        workspace,
        depart,
        runTrace('prompt', 'turn-d', 3, runId, {
          type: 'message',
          execution: exec('att-live'),
          payloads: [{ kind: 'user-message', content: 'MISSION DU SOUS-AGENT' }]
        }),
        runTrace('end', 'turn-d', 4, runId, {
          status: 'completed',
          execution: exec('att-live'),
          payloads: [{ kind: 'model-response', content: 'FAIT' }]
        })
      ],
      'att-live'
    )
    expect(fini?.payloads.filter((charge) => charge.kind === 'user-message')).toHaveLength(1)
  })

  it('n’invente pas de cause pour un échec qui n’en a enregistré aucune', () => {
    const agent = agentOf(
      [
        workspace,
        runTrace('fail', 'turn-d', 2, runId, {
          status: 'failed',
          execution: exec('att-muet', 'scout:dette', 'scout')
        })
      ],
      'att-muet'
    )

    expect(agent?.status).toBe('failed')
    expect(agent?.display?.failure).toBeUndefined()
  })

  // run-68594dd94c08-1 : le sous-agent clean bute sur le quota, la phase et la clôture
  // passent au rouge — « Alias de phase » et « Raisons » vides, rien ne disait pourquoi.
  const quota = 'Claude a interrompu l’appel : You’ve hit your session limit · resets 1pm'
  const cloture = (sequence: number, gateReasons?: string[]) =>
    runTrace('closure-red', 'turn-d', sequence, runId, {
      type: 'gate',
      status: 'failed',
      execution: { runId },
      run: {
        stage: 'closure',
        runId,
        timestampMs: 900,
        closure: {
          status: 'red',
          totalDurationMs: 800,
          totalCostUsd: 6.3,
          ...(gateReasons ? { gateReasons } : {})
        }
      }
    })
  const cleanEnEchec = runTrace('clean-ko', 'turn-d', 2, runId, {
    status: 'failed',
    execution: exec('att-clean', 'clean:subagent', 'clean'),
    payloads: [{ kind: 'model-response', content: quota }]
  })
  const projeter = (events: HarnessTraceEvent[]) =>
    projectLatestRequestExecution(buildHarnessTimelineFromTrace(events)).events

  it('une phase et une clôture rouges, arrêtées avant le contrôle final, disent quelle étape a échoué et pourquoi', () => {
    const events = projeter([workspace, cleanEnEchec, cloture(3)])
    const phase = events.find((event) => event.display?.kind === 'skill')
    const clotureRouge = events.find((event) => event.display?.kind === 'closure')

    expect(phase?.status).toBe('failed')
    expect(phase?.display?.failure).toMatch(/clean.* : Claude a interrompu l’appel : You’ve hit/)
    expect(clotureRouge?.status).toBe('failed')
    expect(clotureRouge?.display?.failure).toMatch(
      /^Run arrêté avant le contrôle final — .*clean.* : Claude a interrompu l’appel/
    )
  })

  it('une clôture rouge qui a ses raisons les reprend, sans aller chercher ailleurs', () => {
    const events = projeter([
      workspace,
      cleanEnEchec,
      cloture(3, ['verdict REFUSE : tests rouges'])
    ])
    expect(events.find((event) => event.display?.kind === 'closure')?.display?.failure).toBe(
      'verdict REFUSE : tests rouges'
    )
  })

  it('Git du run bloqué dit base-dirty en clair, et la clôture reprend ce refus', () => {
    const git = runTrace('git', 'turn-d', 3, runId, {
      type: 'boundary',
      execution: { runId },
      run: {
        stage: 'git',
        runId,
        timestampMs: 850,
        git: {
          outcome: 'blocked',
          rawOutcome: 'blocked',
          reason: 'base-dirty',
          files: ['src/main/orchestration/orchestrator.ts']
        }
      }
    })
    const events = projeter([workspace, cleanEnEchec, git, cloture(4)])
    const noeudGit = events.find((event) => event.display?.kind === 'git')
    const attendu =
      'Travail non publié : des fichiers non committés de la base bloquent la publication — fichiers en cause : src/main/orchestration/orchestrator.ts'

    expect(noeudGit?.status).toBe('failed')
    expect(noeudGit?.display?.failure).toBe(attendu)
    expect(events.find((event) => event.display?.kind === 'closure')?.display?.failure).toBe(
      attendu
    )
  })

  it('une étape qui réussit ne porte aucune raison d’échec — discriminant', () => {
    const events = projeter([
      workspace,
      runTrace('clean-ok', 'turn-d', 2, runId, {
        execution: exec('att-ok', 'clean:subagent', 'clean')
      })
    ])
    for (const event of events) expect(event.display?.failure).toBeUndefined()
  })

  // run-e6ef728f77ed-1, 2026-10-15 : le sous-agent clean coupé par le bouton Stop
  // s'affichait « échec » en rouge, « INTERROMPU » en ligne d'échec — une panne qui n'a jamais eu
  // lieu. Texte repris de la trace réelle.
  const arretParStop =
    "Phase clean — appel du rôle subagent INTERROMPU avant sa fin : [abort] claude CLI interrompu : arret demande par l'utilisateur (Stop du chat)\nlast-event=none\nstderr=none. Ce n'est pas une panne : ni claude ni le binding du rôle ne sont en cause."
  const cleanArrete = runTrace('clean-stop', 'turn-d', 2, runId, {
    status: 'failed',
    execution: exec('att-clean', 'clean:subagent', 'clean'),
    payloads: [{ kind: 'model-response', content: arretParStop }]
  })

  it('un sous-agent arrêté par le bouton Stop est annulé, pas en échec, et sa phase aussi', () => {
    const events = projeter([workspace, cleanArrete])
    const agent = events.find((event) => event.display?.kind === 'agent')
    const phase = events.find((event) => event.display?.kind === 'skill')

    expect(agent?.status).toBe('cancelled')
    expect(agent?.display?.failure).toBeUndefined()
    // Le texte de l'arrêt reste lisible au clic, dans le retour de l'étape.
    expect(agent?.payloads).toEqual([{ kind: 'model-response', content: arretParStop }])
    expect(phase?.status).toBe('cancelled')
    expect(phase?.display?.failure).toBeUndefined()
  })

  it('la clôture rouge d’un run arrêté par Stop dit que c’est le Stop, et pendant quelle étape', () => {
    const clotureRouge = projeter([workspace, cleanArrete, cloture(3)]).find(
      (event) => event.display?.kind === 'closure'
    )
    expect(clotureRouge?.status).toBe('failed')
    expect(clotureRouge?.display?.failure).toMatch(
      /^Run arrêté par le bouton Stop du chat — pendant .* · clean:subagent$/
    )
  })

  it('une phase où une étape a vraiment échoué reste rouge, même si une autre a été arrêtée par Stop', () => {
    const events = projeter([
      workspace,
      cleanArrete,
      runTrace('clean-ko', 'turn-d', 3, runId, {
        status: 'failed',
        execution: exec('att-clean-2', 'clean:subagent', 'clean'),
        payloads: [{ kind: 'model-response', content: quota }]
      })
    ])
    const phase = events.find((event) => event.display?.kind === 'skill')
    expect(phase?.status).toBe('failed')
    expect(phase?.display?.failure).toMatch(/You’ve hit your session limit/)
  })

  it('une vraie panne qui CITE le motif du Stop reste un échec — discriminant', () => {
    const cite =
      "Le grep trouve « arret demande par l'utilisateur (Stop du chat) » dans index.ts ; puis : You’ve hit your session limit"
    const agent = projeter([
      workspace,
      runTrace('clean-cite', 'turn-d', 2, runId, {
        status: 'failed',
        execution: exec('att-clean', 'clean:subagent', 'clean'),
        payloads: [{ kind: 'model-response', content: cite }]
      })
    ]).find((event) => event.display?.kind === 'agent')
    expect(agent?.status).toBe('failed')
    expect(agent?.display?.failure).toBe(cite)
  })
})

/**
 * GRAPHE LISIBLE (2026-10-12) — mesuré sur les 13 traces encore sur disque : 5 titres seulement
 * (« orchestrator », « Demande utilisateur », « Étape », « Outil », « Résultat ») et un escalier de
 * 14 niveaux pour 6 actions successives (/draft). Forme reprise de cette trace réelle :
 * chaque action est reliée à la PRÉCÉDENTE, le prompt de l'agent est écrit à la FIN de l'appel.
 */
describe('graphe lisible — actions nommées, à plat, regroupées', () => {
  const agentActor = { id: 'orchestrator', kind: 'agent', label: 'Orchestrateur' }
  const call = (id: string, sequence: number, name: string, parentId?: string) =>
    trace(id, 'turn-draft', sequence, {
      type: 'tool-call',
      parentId,
      actor: agentActor,
      provider: undefined,
      execution: undefined,
      metrics: undefined,
      payloads: [{ kind: 'tool-call', name, content: 'ARGUMENTS PRIVÉS' }]
    })
  const result = (id: string, sequence: number, name: string, parentId: string) =>
    trace(id, 'turn-draft', sequence, {
      type: 'tool-result',
      parentId,
      actor: { id: name, kind: 'tool', label: name },
      provider: undefined,
      execution: undefined,
      metrics: undefined,
      payloads: [{ kind: 'tool-result', name, content: 'RETOUR PRIVÉ' }]
    })
  const draftTrace = (): HarnessTraceEvent[] => [
    call('c1', 1, 'mcp__autowin__brain_query'),
    result('r1', 2, 'brain_query', 'c1'),
    call('c2', 3, 'brain_read', 'r1'),
    result('r2', 4, 'brain_read', 'c2'),
    call('c3', 5, 'brain_read', 'r2'),
    result('r3', 6, 'brain_read', 'c3'),
    trace('prompt', 'turn-draft', 7, {
      type: 'message',
      parentId: 'r3',
      actor: { id: 'orchestrator', kind: 'agent', label: 'orchestrator' },
      execution: undefined,
      metrics: undefined,
      payloads: [
        { kind: 'user-message', content: "ÉTAT DE L'APP:\n{}\n\nUTILISATEUR: dessine la barre" }
      ]
    }),
    call('c4', 8, 'ask', 'prompt'),
    result('r4', 9, 'ask', 'c4'),
    trace('shown', 'turn-draft', 10, {
      type: 'response-displayed',
      parentId: 'r4',
      actor: { id: 'autowin-renderer', kind: 'system', label: 'Interface Autowin' },
      provider: undefined,
      execution: undefined,
      metrics: undefined
    }),
    trace('bilan', 'turn-draft', 11, {
      type: 'boundary',
      actor: { id: 'execution-supervisor', kind: 'system', label: 'Execution supervisor' },
      execution: undefined,
      metrics: { durationMs: 420539, costUsd: 2.6 }
    })
  ]
  const depthOf = (events: { id: string; parentId?: string }[], id: string): number => {
    const byId = new Map(events.map((event) => [event.id, event]))
    let depth = 0
    for (let current = byId.get(id); current?.parentId; current = byId.get(current.parentId))
      depth++
    return depth
  }

  it('nomme chaque bloc — aucun titre passe-partout', () => {
    const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace(draftTrace()))
    const titles = events.map((event) => event.display?.title)
    for (const generic of ['Outil', 'Résultat', 'Étape', 'orchestrator', 'Demande utilisateur'])
      expect(titles).not.toContain(generic)
    expect(titles).toEqual(
      expect.arrayContaining([
        'Brain interrogé',
        'Notes lues',
        'Orchestrator',
        'Question posée',
        'Response displayed'
      ])
    )
    expect(titles[0]).toMatch(/^Request of \d{2}\/\d{2}\/\d{4}/)
    expect(events[0].label).toContain('dessine la barre')
  })

  it('le nombre d’un regroupement vit HORS du titre, qui passe au pluriel', () => {
    const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace(draftTrace()))
    // Panneau de 388 px : « Note du Brain lue ×3 » y perdait son nombre sous les points de
    // suspension. Le titre court et le nombre à part ne se coupent plus l'un l'autre.
    expect(events.find((event) => event.id === 'c2')?.display).toMatchObject({
      title: 'Notes lues',
      count: 2
    })
    expect(events.find((event) => event.id === 'c1')?.display?.count).toBeUndefined()
    for (const event of events) expect(event.display?.title ?? '').not.toMatch(/×\d/)
  })

  it('le bilan du superviseur n’est plus un bloc : la demande porte sa durée et son coût', () => {
    const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace(draftTrace()))
    expect(events.map((event) => event.display?.title)).not.toContain('Bilan du tour')
    expect(events.find((event) => event.id === 'bilan')).toBeUndefined()
    expect(events[0]).toMatchObject({
      id: 'request:turn-draft',
      durationMs: 420539,
      costUsd: 2.6,
      status: 'completed',
      display: { observedEventIds: ['bilan'] }
    })
  })

  it('un tour arrêté est annulé, un tour dont tous les appels ont échoué est en échec', () => {
    const arrete = draftTrace().map((event) =>
      event.id === 'bilan' ? { ...event, status: 'cancelled' } : event
    )
    expect(
      projectLatestRequestExecution(buildHarnessTimelineFromTrace(arrete)).events[0].status
    ).toBe('cancelled')

    const echec = buildHarnessTimelineFromTrace([
      trace('appel', 'turn-ko', 1, {
        type: 'message',
        actor: { id: 'orchestrator', kind: 'agent', label: 'orchestrator' },
        execution: undefined,
        metrics: undefined
      }),
      trace('erreur', 'turn-ko', 2, {
        type: 'error',
        status: 'failed',
        parentId: 'appel',
        execution: undefined,
        metrics: { durationMs: 2848 }
      })
    ])
    expect(projectLatestRequestExecution(echec).events[0].status).toBe('failed')
  })

  it('fusionne appel et résultat en une action, avec la durée écoulée entre les deux', () => {
    const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace(draftTrace()))
    const ids = events.map((event) => event.id)
    for (const absorbed of ['r1', 'r2', 'r3', 'r4', 'c3']) expect(ids).not.toContain(absorbed)
    const query = events.find((event) => event.id === 'c1')
    expect(query?.durationMs).toBe(1000)
    expect(query?.display?.observedEventIds).toEqual(['c1', 'r1'])
    const reads = events.find((event) => event.id === 'c2')
    expect(reads?.durationMs).toBe(2000)
    expect(reads?.display?.observedEventIds).toEqual(['c2', 'r2', 'c3', 'r3'])
    // Seul le NOM de l'outil atteint ce que le graphe AFFICHE : ni ses arguments, ni son retour.
    const affiche = events.map((event) => [event.display?.title, event.label, event.payloads])
    expect(JSON.stringify(affiche)).not.toMatch(/ARGUMENTS PRIVÉS|RETOUR PRIVÉ/)
  })

  it('met les actions à plat sous leur agent au lieu d’un escalier', () => {
    const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace(draftTrace()))
    const agent = events.find((event) => event.display?.kind === 'agent')
    expect(agent?.parentId).toBe('request:turn-draft')
    for (const id of ['c1', 'c2', 'c4', 'shown'])
      expect(events.find((event) => event.id === id)?.parentId).toBe(agent?.id)
    expect(Math.max(...events.map((event) => depthOf(events, event.id)))).toBe(2)
  })

  it('un échec dans un groupe reste visible sur le groupe', () => {
    const events = draftTrace().map((event) =>
      event.id === 'r3' ? { ...event, status: 'failed' } : event
    )
    const projection = projectLatestRequestExecution(buildHarnessTimelineFromTrace(events))
    const groupe = projection.events.find((event) => event.id === 'c2')
    expect(groupe?.status).toBe('failed')
    // COMBIEN ont échoué : « Commandes ×10 · échec » pour UN échec sur dix se lisait
    // « les dix ont échoué ». Le groupe garde son statut rouge et porte le nombre exact.
    expect(groupe?.display).toMatchObject({ count: 2, echecs: 1 })
    expect(statusLabelDuNoeud(groupe?.status, groupe?.display)).toBe('1 échec')
  })

  it('un groupe sans échec ne porte aucun compte d’échecs', () => {
    const { events } = projectLatestRequestExecution(buildHarnessTimelineFromTrace(draftTrace()))
    expect(events.find((event) => event.id === 'c2')?.display?.echecs).toBeUndefined()
  })

  it('cite le texte du tour CHOISI, jamais le dernier message du fil', () => {
    const timeline = buildHarnessTimelineFromTrace([
      trace('old-msg', 'turn-old', 1, {
        type: 'message',
        timestamp: '2026-07-30T11:00:00.000Z',
        payloads: [{ kind: 'user-message', content: 'UTILISATEUR: ancienne demande' }]
      }),
      trace('mute', 'turn-mute', 2, {
        type: 'message',
        timestamp: '2026-07-30T11:30:00.000Z',
        payloads: [{ kind: 'user-message', content: 'sans marqueur humain' }]
      }),
      trace('new-msg', 'turn-new', 3, {
        type: 'message',
        payloads: [{ kind: 'user-message', content: 'UTILISATEUR: nouvelle demande' }]
      })
    ])
    const label = (turnId: string) =>
      projectLatestRequestExecution(timeline, { turnId, requestLabel: 'dernier message' }).events[0]
        .label
    expect(label('turn-old')).toContain('ancienne demande')
    expect(label('turn-mute')).toBe('')
    expect(label('turn-new')).toContain('nouvelle demande')
  })
})

describe('durée du bloc « Orchestrateur » en chat direct', () => {
  const prompt = (id: string, turnId: string, sequence: number) =>
    trace(id, turnId, sequence, {
      type: 'message',
      actor: { id: 'orchestrator', kind: 'agent', label: 'orchestrator' },
      execution: undefined,
      metrics: undefined
    })

  it('prend la durée mesurée de la réponse du modèle absorbée sous le prompt', () => {
    const timeline = buildHarnessTimelineFromTrace([
      prompt('appel', 'turn-direct', 1),
      trace('consignes', 'turn-direct', 2, {
        type: 'injection',
        parentId: 'appel',
        execution: undefined,
        metrics: undefined
      }),
      trace('reponse', 'turn-direct', 3, {
        type: 'model-response',
        parentId: 'appel',
        execution: undefined,
        metrics: { durationMs: 201086.5 }
      })
    ])

    const agent = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'agent'
    )

    expect(agent?.display?.title).toBe('Orchestrator')
    expect(agent?.durationMs).toBe(201086.5)
  })

  it('prend la durée de l’erreur qui clôt un appel en échec', () => {
    const timeline = buildHarnessTimelineFromTrace([
      prompt('appel', 'turn-echec', 1),
      trace('erreur', 'turn-echec', 2, {
        type: 'error',
        status: 'failed',
        parentId: 'appel',
        execution: undefined,
        metrics: { durationMs: 2364.7 }
      })
    ])

    const agent = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'agent'
    )

    expect(agent?.durationMs).toBe(2364.7)
  })

  it('n’invente aucune durée quand aucune réponse chiffrée n’a été écrite', () => {
    const timeline = buildHarnessTimelineFromTrace([prompt('appel', 'turn-coupe', 1)])

    const agent = projectLatestRequestExecution(timeline).events.find(
      (event) => event.display?.kind === 'agent'
    )

    expect(agent).toBeDefined()
    expect(agent?.durationMs).toBeUndefined()
  })
})

/**
 * STATUT DU BLOC « Orchestrateur » (2026-10-12). Un appel au modèle qui se clôt par une erreur
 * s'affichait « terminé » : le bloc reprenait le statut du message ENVOYÉ, pas l'issue de l'appel,
 * alors que le bloc « Erreur » juste dessous disait l'inverse.
 */
describe('statut du bloc « Orchestrateur » en chat direct', () => {
  const prompt = (id: string, turnId: string, sequence: number) =>
    trace(id, turnId, sequence, {
      type: 'message',
      actor: { id: 'orchestrator', kind: 'agent', label: 'orchestrator' },
      execution: undefined,
      metrics: undefined
    })
  const agentOf = (events: HarnessTraceEvent[]) =>
    projectLatestRequestExecution(buildHarnessTimelineFromTrace(events)).events.find(
      (event) => event.display?.kind === 'agent'
    )

  it('un appel clos par une erreur est en échec, pas terminé', () => {
    const agent = agentOf([
      prompt('appel', 'turn-echec', 1),
      trace('consignes', 'turn-echec', 2, {
        type: 'injection',
        parentId: 'appel',
        execution: undefined,
        metrics: undefined
      }),
      trace('erreur', 'turn-echec', 3, {
        type: 'error',
        status: 'failed',
        parentId: 'appel',
        execution: undefined,
        metrics: { durationMs: 2364.7 }
      })
    ])

    expect(agent?.status).toBe('failed')
  })

  // « Orchestrateur » et la demande rouges, la cause seulement sur le bloc
  // « Erreur » voisin.
  it('l’orchestrateur et la demande en échec disent la cause écrite par l’Erreur', () => {
    const cause = 'Claude a interrompu l’appel : Failed to authenticate: OAuth session expired'
    const { events } = projectLatestRequestExecution(
      buildHarnessTimelineFromTrace([
        prompt('appel', 'turn-auth', 1),
        trace('erreur', 'turn-auth', 2, {
          type: 'error',
          status: 'failed',
          parentId: 'appel',
          execution: undefined,
          payloads: [{ kind: 'error', content: cause }],
          metrics: { durationMs: 1761 }
        })
      ])
    )

    expect(events.find((event) => event.display?.kind === 'agent')?.display?.failure).toBe(cause)
    expect(events[0].status).toBe('failed')
    expect(events[0].display?.failure).toBe(`Orchestrator : ${cause}`)
  })

  it('un appel qui a répondu reste terminé — discriminant', () => {
    const agent = agentOf([
      prompt('appel', 'turn-ok', 1),
      trace('reponse', 'turn-ok', 2, {
        type: 'model-response',
        parentId: 'appel',
        execution: undefined,
        metrics: { durationMs: 27418.9 }
      })
    ])

    expect(agent?.status).toBe('completed')
  })

  it('une erreur suivie d’une réponse ne laisse pas l’appel en échec', () => {
    const agent = agentOf([
      prompt('appel', 'turn-reprise', 1),
      trace('erreur', 'turn-reprise', 2, {
        type: 'error',
        status: 'failed',
        parentId: 'appel',
        execution: undefined,
        metrics: undefined
      }),
      trace('reponse', 'turn-reprise', 3, {
        type: 'model-response',
        parentId: 'appel',
        execution: undefined,
        metrics: { durationMs: 900 }
      })
    ])

    expect(agent?.status).toBe('completed')
  })
})

/**
 * CANDIDATS DU SCOUT INTERNE (2026-10-12) — l'arbre d'un tour EN COURS, les gestes propres de
 * l'agent, et la racine d'un tour qui lance un run.
 */
describe('tour en cours, gestes de l’agent, racine d’un run', () => {
  const demandeRecue = (turnId: string, sequence: number, at: string, texte: string) =>
    trace(`${turnId}:demande-recue`, turnId, sequence, {
      type: 'message',
      timestamp: at,
      actor: { id: 'user', kind: 'human', label: 'Utilisateur' },
      channel: 'user',
      provider: undefined,
      execution: undefined,
      metrics: undefined,
      payloads: [{ kind: 'user-message', content: `UTILISATEUR: ${texte}` }],
      observation: { boundary: 'Autowin chat turn start', fidelity: 'derived' }
    })
  const appel = (id: string, turnId: string, sequence: number, at: string) =>
    trace(id, turnId, sequence, {
      type: 'message',
      timestamp: at,
      actor: { id: 'orchestrator', kind: 'agent', label: 'orchestrator' },
      execution: undefined,
      metrics: undefined
    })
  const geste = (id: string, turnId: string, sequence: number, at: string, nom: string) =>
    trace(id, turnId, sequence, {
      type: 'tool-call',
      timestamp: at,
      actor: { id: 'orchestrator', kind: 'agent', label: 'Orchestrateur' },
      provider: undefined,
      execution: undefined,
      metrics: { durationMs: 1000 },
      payloads: [{ kind: 'tool-call', name: nom, content: '' }],
      observation: { boundary: 'Autowin chat native tool', fidelity: 'derived' }
    })
  const bilan = (id: string, turnId: string, sequence: number, at: string) =>
    trace(id, turnId, sequence, {
      type: 'boundary',
      timestamp: at,
      actor: { id: 'execution-supervisor', kind: 'system', label: 'Execution supervisor' },
      execution: undefined,
      metrics: { durationMs: 60000, costUsd: 0.5 }
    })

  it('un tour qui vient de partir est le tour affiché, daté de l’envoi et en cours', () => {
    const timeline = buildHarnessTimelineFromTrace([
      appel('ancien', 'tour-ancien', 1, '2026-10-12T09:00:00.000Z'),
      bilan('ancien-bilan', 'tour-ancien', 2, '2026-10-12T09:01:00.000Z'),
      demandeRecue('tour-neuf', 3, '2026-10-12T09:05:00.000Z', 'refais le graphe')
    ])

    const projection = projectLatestRequestExecution(timeline)

    // Avant : le tour neuf n'existait pas dans la trace, l'arbre montrait « tour-ancien ».
    expect(projection.turnId).toBe('tour-neuf')
    expect(projection.events[0]).toMatchObject({
      status: 'running',
      timestamp: '2026-10-12T09:05:00.000Z',
      label: 'refais le graphe'
    })
    // L'heure écrite est celle du poste qui joue le test, pas toujours celle de Paris.
    const envoi = new Date('2026-10-12T09:05:00.000Z')
    const [jour, mois, heure, minute] = [
      envoi.getDate(),
      envoi.getMonth() + 1,
      envoi.getHours(),
      envoi.getMinutes()
    ].map((n) => String(n).padStart(2, '0'))
    expect(projection.events[0].display?.title).toMatch(
      new RegExp(`${jour}/${mois}/2026 ${heure}:${minute}$`)
    )
    expect(projection.turns?.[0].label).toBe('refais le graphe')
  })

  // Envoi à 09:05 UTC : heure d'été, demi-heure, et les deux bords du changement de jour. Le fuseau du
  // poste est celui que prend `toLocaleString` quand le code n'en donne aucun : le simuler ici évite un
  // processus par fuseau, et une heure de Paris figée dans le code garde la sienne, donc rougit.
  it.each([
    ['UTC', '12/10/2026 09:05'],
    ['Europe/Paris', '12/10/2026 11:05'],
    ['America/New_York', '12/10/2026 05:05'],
    ['Asia/Kolkata', '12/10/2026 14:35'],
    ['Pacific/Kiritimati', '12/10/2026 23:05'],
    ['Pacific/Pago_Pago', '11/10/2026 22:05']
  ])('sur un poste réglé sur %s, le titre du tour dit %s', (timeZone, attendu) => {
    const ecrire = Date.prototype.toLocaleString
    const espion = vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (
      this: Date,
      langue,
      options
    ) {
      return ecrire.call(this, langue, { timeZone, ...options })
    })
    try {
      const { events } = projectLatestRequestExecution(
        buildHarnessTimelineFromTrace([
          demandeRecue('tour-neuf', 1, '2026-10-12T09:05:00.000Z', 'refais le graphe')
        ])
      )
      expect(events[0].display?.title).toMatch(new RegExp(`${attendu}$`))
    } finally {
      espion.mockRestore()
    }
  })

  it('le tour se clôt par le bilan du superviseur : plus « en cours »', () => {
    const timeline = buildHarnessTimelineFromTrace([
      demandeRecue('tour-1', 1, '2026-10-12T09:05:00.000Z', 'trie mes mails'),
      appel('appel-1', 'tour-1', 2, '2026-10-12T09:05:40.000Z'),
      bilan('bilan-1', 'tour-1', 3, '2026-10-12T09:06:00.000Z')
    ])
    expect(projectLatestRequestExecution(timeline).events[0].status).toBe('completed')
  })

  it('range les gestes de l’agent sous l’appel pendant lequel ils ont eu lieu, groupés par outil', () => {
    const timeline = buildHarnessTimelineFromTrace([
      demandeRecue('tour-g', 1, '2026-10-12T09:05:00.000Z', 'corrige le bug'),
      geste('g1', 'tour-g', 2, '2026-10-12T09:05:01.000Z', 'Read'),
      geste('g2', 'tour-g', 3, '2026-10-12T09:05:03.000Z', 'Bash'),
      geste('g3', 'tour-g', 4, '2026-10-12T09:05:05.000Z', 'Read'),
      geste('g4', 'tour-g', 5, '2026-10-12T09:05:07.000Z', 'Edit'),
      appel('appel-g', 'tour-g', 6, '2026-10-12T09:05:30.000Z'),
      bilan('bilan-g', 'tour-g', 7, '2026-10-12T09:05:31.000Z')
    ])

    const { events } = projectLatestRequestExecution(timeline)
    const agent = events.find((event) => event.display?.kind === 'agent')
    const outils = events.filter((event) => event.display?.kind === 'tool')

    expect(agent?.display?.title).toBe('Orchestrator')
    // Deux lectures ENTRECOUPÉES d'une commande font UN bloc « Fichiers lus ×2 ».
    expect(outils.map((event) => [event.display?.title, event.display?.count])).toEqual([
      ['Fichiers lus', 2],
      ['Commande', undefined],
      ['Fichier modifié', undefined]
    ])
    for (const outil of outils) expect(outil.parentId).toBe(agent?.id)
    expect(outils[0].durationMs).toBe(2000)
  })

  it('un tour qui lance un run a sa demande et son orchestrateur au-dessus du dépôt', () => {
    const runId = 'run-racine'
    const timeline = buildHarnessTimelineFromTrace([
      demandeRecue('tour-run', 1, '2026-10-12T09:05:00.000Z', 'lance le build'),
      appel('appel-run', 'tour-run', 2, '2026-10-12T09:05:20.000Z'),
      trace('reponse-run', 'tour-run', 3, {
        type: 'model-response',
        parentId: 'appel-run',
        execution: undefined,
        metrics: { durationMs: 20000 }
      }),
      runTrace('ws', 'tour-run', 4, runId, {
        type: 'boundary',
        execution: { runId },
        run: {
          stage: 'workspace',
          runId,
          timestampMs: 100,
          workspace: { mode: 'base', repositoryPath: 'C:\repo', path: 'C:\repo' }
        }
      }),
      bilan('bilan-run', 'tour-run', 5, '2026-10-12T09:09:00.000Z')
    ])

    const { events } = projectLatestRequestExecution(timeline)
    const racine = events[0]
    const orchestrateur = events.find((event) => event.id === 'request:tour-run:orchestrateur')
    const depot = events.find((event) => event.display?.kind === 'workspace')

    expect(racine).toMatchObject({
      id: 'request:tour-run',
      label: 'lance le build',
      durationMs: 60000,
      costUsd: 0.5
    })
    expect(racine.parentId).toBeUndefined()
    expect(orchestrateur).toMatchObject({
      parentId: 'request:tour-run',
      durationMs: 20000,
      display: { kind: 'agent', title: 'Orchestrator' }
    })
    expect(depot?.parentId).toBe(orchestrateur?.id)
  })
})
