// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { HarnessTraceEvent } from './harness-timeline-model'
import { WorkflowExecutionGraph } from './WorkflowExecutionGraph'
import { settleStrandedExecutionStatus, statusLabel } from './execution-interrupted-status'
import { lireFeuille } from '../feuille-resolue.harness'

/**
 * VUE GRAPHE — « je vois encore des choses en cours dedans mais je suis quasi sûr que ça a juste
 * buggé ».
 *
 * `persistOrchestrationPhaseStart` écrit un événement de trace `status: 'running'` au DÉMARRAGE
 * d'une phase. Si l'app meurt avant l'événement terminal, ce `running` reste sur disque à vie : le
 * graphe le relit et affiche « en cours » pour l'éternité. Aucune surface ne le réconciliait.
 */
describe('un nœud d’étape ne reste jamais « en cours » hors run vivant', () => {
  const events = [
    { id: 'a', status: 'running' },
    { id: 'b', status: 'pending' },
    { id: 'c', status: 'completed' },
    { id: 'd', status: 'failed' },
    { id: 'e', status: undefined }
  ]

  it('un run VIVANT garde ses étapes « en cours » (on ne ment pas dans l’autre sens)', () => {
    const settled = settleStrandedExecutionStatus(events, { live: true })
    expect(settled).toBe(events)
    expect(settled.map((event) => event.status)).toEqual([
      'running',
      'pending',
      'completed',
      'failed',
      undefined
    ])
  })

  it('hors run vivant, running/pending deviennent « interrupted »', () => {
    expect(settleStrandedExecutionStatus(events, { live: false }).map((e) => e.status)).toEqual([
      'interrupted',
      'interrupted',
      'completed',
      'failed',
      undefined
    ])
  })

  it('ne touche à AUCUN statut déjà terminal', () => {
    const terminal = [
      { id: 'c', status: 'completed' },
      { id: 'd', status: 'cancelled' }
    ]
    expect(settleStrandedExecutionStatus(terminal, { live: false })).toBe(terminal)
  })

  it('rend la MÊME référence quand rien ne change (pas de rendu React inutile)', () => {
    const rien = [{ id: 'x', status: 'completed' }]
    expect(settleStrandedExecutionStatus(rien, { live: false })).toBe(rien)
    expect(settleStrandedExecutionStatus([], { live: false })).toEqual([])
  })

  it('préserve les autres champs de l’événement', () => {
    const [settled] = settleStrandedExecutionStatus(
      [{ id: 'a', status: 'running', label: 'exec', kind: 'handoff' }],
      { live: false }
    )
    expect(settled).toEqual({ id: 'a', status: 'interrupted', label: 'exec', kind: 'handoff' })
  })
})

describe('le libellé du statut dit « interrompu », pas « terminé »', () => {
  it('interrupted → interrompu', () => {
    // Sans cette branche, un statut réconcilié tombait dans le défaut « terminé » : le graphe
    // annonçait une étape RÉUSSIE alors qu'elle n'a jamais fini.
    expect(statusLabel('interrupted')).toBe('interrompu')
  })

  it('les libellés existants sont inchangés', () => {
    expect(statusLabel('running')).toBe('en cours')
    expect(statusLabel('pending')).toBe('en attente')
    expect(statusLabel('failed')).toBe('échec')
    expect(statusLabel('cancelled')).toBe('annulé')
    expect(statusLabel('completed')).toBe('terminé')
    expect(statusLabel(undefined)).toBe('terminé')
  })
})

describe('le graphe applique ces statuts', () => {
  const css = lireFeuille('components/WorkflowExecutionGraph.css')

  it('hors run vivant, une étape restée « en cours » s’affiche interrompue', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const etape: HarnessTraceEvent = {
      id: 'etape',
      conversationId: 'A',
      turnId: 'tour',
      timestamp: '2026-07-30T12:00:01.000Z',
      sequence: 1,
      type: 'tool-call',
      status: 'running',
      channel: 'tool',
      actor: { id: 'agent', kind: 'agent', label: 'Agent' },
      recipient: { id: 'outil', kind: 'tool', label: 'Terminal' },
      payloads: [{ kind: 'tool-call', content: 'npm test', name: 'npm test' }],
      observation: { boundary: 'orchestrator', fidelity: 'exact' }
    }
    vi.stubGlobal('api', { causalTrace: vi.fn().mockResolvedValue([etape]) })
    const page = document.createElement('div')
    document.body.append(page)
    const racine = createRoot(page)
    const afficher = (live: boolean): Promise<void> =>
      act(async () => {
        racine.render(createElement(WorkflowExecutionGraph, { conversationId: 'A', live }))
        await new Promise((fin) => setTimeout(fin, 20))
      })
    try {
      // Témoin : la même étape, run vivant, reste en cours.
      await afficher(true)
      expect(page.querySelector('.workflow-execution-node.is-running')).not.toBeNull()
      await afficher(false)
      expect(page.querySelector('.workflow-execution-node.is-running')).toBeNull()
      expect(page.querySelector('.workflow-execution-node.is-interrupted')).not.toBeNull()
    } finally {
      await act(async () => racine.unmount())
      page.remove()
      vi.unstubAllGlobals()
    }
  })

  it('un nœud interrompu a sa propre teinte, distincte de celle de l’échec', () => {
    const point = (statut: string): string | undefined =>
      css.valeur(`.workflow-execution-node.is-${statut} .workflow-execution-dot`, 'background')
    expect(point('interrupted')).toBe('var(--text-faint)')
    expect(point('failed')).toBe('var(--err)')
  })
})
