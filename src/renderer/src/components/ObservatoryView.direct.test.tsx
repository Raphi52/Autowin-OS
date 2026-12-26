// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ObservatoryView } from './ObservatoryView'
import type { HarnessTraceEvent } from './harness-timeline-model'

/**
 * L'Observatory PENDANT qu'un agent travaille : chaque événement tracé fait relire la conversation.
 * Cette relecture ne doit ni fermer ce que l'utilisateur lit, ni tourner quand personne ne regarde.
 */
type Emetteur = (event: { type: string; convId?: string }) => void

const evenement = (turnId: string, content: string, sequence: number): HarnessTraceEvent => ({
  id: `${turnId}-evenement`,
  conversationId: 'conv-1',
  turnId,
  timestamp: `2026-07-20T07:00:0${sequence}.000Z`,
  sequence,
  type: 'model-response',
  status: 'completed',
  channel: 'assistant',
  actor: { id: 'agent', kind: 'model', label: 'Agent' },
  payloads: [{ kind: 'text', content }],
  observation: { boundary: 'renderer', fidelity: 'exact' }
})
const TROIS_TOURS = [
  evenement('tour-a', 'alpha', 1),
  evenement('tour-b', 'beta', 2),
  evenement('tour-c', 'gamma', 3)
]

let emettre: Emetteur | undefined
function api(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    conversations: vi
      .fn()
      .mockResolvedValue([{ id: 'conv-1', title: 'Fil', provider: 'claude', updatedAt: 1 }]),
    promptCalls: vi.fn().mockResolvedValue([]),
    promptTraceSummary: vi.fn().mockResolvedValue([]),
    authorizeDiagnostics: vi.fn().mockResolvedValue(null),
    promptTracesGlobal: vi.fn().mockResolvedValue([]),
    causalTrace: vi.fn().mockResolvedValue(TROIS_TOURS),
    onAppEvent: vi.fn((ecouteur: Emetteur) => {
      emettre = ecouteur
      return vi.fn()
    })
  }
}

const patienter = (ms = 80): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
const evenementEnDirect = (): Promise<void> =>
  act(async () => emettre?.({ type: 'causal-trace-updated', convId: 'conv-1' }))

describe('Observatory en direct', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  let root: Root | null = null
  let vue: HTMLDivElement

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    vue?.remove()
    root = null
    emettre = undefined
  })

  const rendre = (active: boolean): Promise<void> =>
    act(async () => root?.render(createElement(ObservatoryView, { active })))
  async function monter(mockApi: ReturnType<typeof api>): Promise<void> {
    Object.defineProperty(window, 'api', { configurable: true, value: mockApi })
    vue = document.createElement('div')
    document.body.append(vue)
    root = createRoot(vue)
    await rendre(true)
    await patienter()
  }

  it('garde le détail ouvert et la chronologie affichée pendant la relecture', async () => {
    const mockApi = api()
    await monter(mockApi)
    await act(async () => vue.querySelector<HTMLElement>('.observatory-event')?.click())
    expect(vue.querySelector('.observatory-event-detail')?.textContent).toContain('gamma')

    let repondre!: (events: HarnessTraceEvent[]) => void
    mockApi.causalTrace.mockReturnValueOnce(
      new Promise<HarnessTraceEvent[]>((resolve) => (repondre = resolve))
    )
    await evenementEnDirect()
    await patienter()
    // La relecture est en vol : rien n'a disparu de l'écran.
    expect(mockApi.causalTrace).toHaveBeenCalledTimes(2)
    expect(vue.querySelectorAll('.observatory-turn')).toHaveLength(3)
    expect(vue.querySelector('.observatory-event-detail')).not.toBeNull()

    await act(async () => repondre([...TROIS_TOURS, evenement('tour-d', 'delta', 4)]))
    await patienter()
    expect(vue.querySelectorAll('.observatory-turn')).toHaveLength(4)
    expect(vue.querySelector('.observatory-event-detail')?.textContent).toContain('gamma')
  })

  it('ne lance pas une relecture par-dessus une autre, et rattrape à la fin', async () => {
    const mockApi = api()
    await monter(mockApi)
    let repondre!: (events: HarnessTraceEvent[]) => void
    mockApi.causalTrace.mockReturnValueOnce(
      new Promise<HarnessTraceEvent[]>((resolve) => (repondre = resolve))
    )
    for (let i = 0; i < 4; i += 1) {
      await evenementEnDirect()
      await patienter(60)
    }
    expect(mockApi.causalTrace).toHaveBeenCalledTimes(2)
    await act(async () => repondre(TROIS_TOURS))
    await patienter()
    expect(mockApi.causalTrace).toHaveBeenCalledTimes(3)
  })

  it('ne relit rien écran masqué, puis rattrape une seule fois au retour', async () => {
    const mockApi = api()
    await monter(mockApi)
    await rendre(false)
    await patienter()
    const traces = mockApi.causalTrace.mock.calls.length
    const appels = mockApi.promptCalls.mock.calls.length
    for (let i = 0; i < 5; i += 1) {
      await evenementEnDirect()
      await patienter(60)
    }
    expect(mockApi.causalTrace).toHaveBeenCalledTimes(traces)
    expect(mockApi.promptCalls).toHaveBeenCalledTimes(appels)

    await rendre(true)
    await patienter()
    expect(mockApi.causalTrace).toHaveBeenCalledTimes(traces + 1)
  })

  it('compte dans la tuile « Erreurs » les événements que retient le filtre « Erreurs »', async () => {
    const mockApi = api()
    mockApi.causalTrace.mockResolvedValue([
      ...TROIS_TOURS,
      { ...evenement('tour-d', 'outil raté', 4), type: 'tool-call', status: 'failed' },
      { ...evenement('tour-e', 'contrôle annulé', 5), type: 'gate', status: 'cancelled' }
    ])
    await monter(mockApi)
    const tuile = (): string | null | undefined =>
      vue.querySelector('[data-metric="errors"]')?.firstChild?.textContent
    expect(tuile()).toBe('2')

    const filtre = [...vue.querySelectorAll('button')].find((b) => b.textContent === 'Erreurs')
    await act(async () => filtre?.click())
    expect(vue.querySelectorAll('.observatory-event')).toHaveLength(2)
    // La tuile décrit la conversation : filtrer la chronologie ne la change pas.
    expect(tuile()).toBe('2')
  })

  it('garde à chaque tour son numéro quand un filtre en masque d’autres', async () => {
    await monter(api())
    const numeros = (): string[] =>
      [...vue.querySelectorAll('.observatory-turn')].map(
        (tour) =>
          `${tour.querySelector('header span')?.textContent} ${tour.textContent?.match(/alpha|beta|gamma/)?.[0]}`
      )
    expect(numeros()).toEqual(['TOUR 3 gamma', 'TOUR 2 beta', 'TOUR 1 alpha'])
    const recherche = vue.querySelector<HTMLInputElement>('.observatory-toolbar input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        recherche,
        'alpha'
      )
      recherche.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(numeros()).toEqual(['TOUR 1 alpha'])
  })
})
