// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promesseOuverte, type PromesseOuverte } from '../../../shared/promesse-ouverte'
import type { HarnessTraceEvent } from './harness-timeline-model'
import { ObservatoryView } from './ObservatoryView'

const trace = (conversationId: string, content: string): HarnessTraceEvent => ({
  id: `trace-${conversationId}`,
  conversationId,
  turnId: `${conversationId}-tour`,
  timestamp: '2026-07-23T20:00:01.000Z',
  sequence: 1,
  type: 'model-response',
  status: 'completed',
  channel: 'assistant',
  actor: { id: 'agent', kind: 'model', label: 'Agent' },
  recipient: { id: 'user', kind: 'human', label: 'Utilisateur' },
  payloads: [{ kind: 'text', content }],
  observation: { boundary: 'renderer', fidelity: 'exact' },
  provider: { id: 'codex', model: 'gpt' },
  metrics: { durationMs: 10 }
})

describe('Observatoire : la réponse d’une conversation quittée', () => {
  let racine: Root | null = null

  afterEach(async () => {
    await act(async () => racine?.unmount())
    racine = null
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it.each([
    ['arrive', (r: PromesseOuverte<unknown>) => r.resolve([trace('a', 'contenu de A')])],
    ['échoue', (r: PromesseOuverte<unknown>) => r.reject(new Error('A est en panne'))]
  ])('%s trop tard : la conversation affichée garde sa trace', async (_nom, finir) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const lente = promesseOuverte<unknown>()
    vi.stubGlobal('api', {
      conversations: vi.fn().mockResolvedValue([
        { id: 'a', title: 'Conversation A', provider: 'codex', updatedAt: 2 },
        { id: 'b', title: 'Conversation B', provider: 'codex', updatedAt: 1 }
      ]),
      promptCalls: vi.fn().mockResolvedValue([]),
      promptTraceSummary: vi.fn().mockResolvedValue([]),
      authorizeDiagnostics: vi.fn().mockResolvedValue(null),
      promptTracesGlobal: vi.fn().mockResolvedValue([]),
      causalTrace: vi.fn((id: string) =>
        id === 'a' ? lente.promise : Promise.resolve([trace('b', 'contenu de B')])
      )
    })
    const page = document.createElement('div')
    document.body.append(page)
    racine = createRoot(page)
    const attendre = (geste: () => void): Promise<void> =>
      act(async () => {
        geste()
        await new Promise((fin) => setTimeout(fin, 20))
      })
    await attendre(() => racine!.render(createElement(ObservatoryView, { active: true })))
    const versB = [...page.querySelectorAll<HTMLElement>('.observatory-conversations button')].find(
      (bouton) => bouton.textContent?.includes('Conversation B')
    )
    await attendre(() => versB!.click())
    expect(page.textContent).toContain('contenu de B')

    await attendre(() => finir(lente))
    expect(page.textContent).toContain('contenu de B')
    expect(page.textContent).not.toMatch(/contenu de A|A est en panne/)
  })
})
