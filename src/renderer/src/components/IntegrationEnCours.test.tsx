// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationEnCours } from '../../../shared/integration-en-cours'
import { IntegrationDuFil } from './IntegrationEnCours'
import { INTEGRATIONS_A_RELIRE } from './integrations-a-relire'

let enCours: IntegrationEnCours[] = []

let root: Root
let hote: HTMLDivElement

beforeEach(() => {
  ;(globalThis as never as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  hote = document.createElement('div')
  root = createRoot(hote)
  vi.useFakeTimers({ now: 10 * 60_000 })
  Object.assign(window, { api: { getIntegrationsEnCours: vi.fn(async () => enCours) } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

const afficher = async (fil: string): Promise<void> => {
  await act(async () => {
    root.render(<IntegrationDuFil fil={fil} />)
  })
}
const ligne = (): string | undefined =>
  hote.querySelector('[data-testid="chat-integration"]')?.textContent ?? undefined

describe('la ligne « ton travail entre dans son projet »', () => {
  it('dit depuis quand les contrôles tournent, avance seule, et part quand c’est fini', async () => {
    enCours = [{ conversationId: 'conv-1', depuis: 5 * 60_000, avant: 0 }]
    await afficher('conv-1')
    expect(ligne()).toContain('depuis 5 min')
    expect(ligne()).toContain('Inutile de redémarrer')
    act(() => vi.advanceTimersByTime(60_000))
    expect(ligne()).toContain('depuis 6 min')
    enCours = []
    await act(async () => void window.dispatchEvent(new CustomEvent(INTEGRATIONS_A_RELIRE)))
    expect(ligne()).toBeUndefined()
  })

  it('dit combien de travaux passent avant', async () => {
    enCours = [
      { conversationId: 'conv-2', depuis: 10 * 60_000, avant: 0 },
      { conversationId: 'conv-1', depuis: 10 * 60_000, avant: 1 }
    ]
    await afficher('conv-1')
    expect(ligne()).toContain('1 autre passe avant')
    expect(ligne()).not.toContain('depuis')
  })

  it('ne dit rien dans un fil sans intégration', async () => {
    enCours = [{ conversationId: 'conv-2', depuis: 0, avant: 0 }]
    await afficher('conv-1')
    expect(ligne()).toBeUndefined()
  })
})
