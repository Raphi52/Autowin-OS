// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'
import { ChatMessageRow } from './ChatMessageRow'
import type { Msg } from './chat-view-types'

const rendus = new Map<string, number>()
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => {
    rendus.set(text, (rendus.get(text) ?? 0) + 1)
    return createElement('span', null, text)
  },
  extractRecommendation: (): string | null => null
}))

let h: ChatHarness | undefined
beforeAll(installRafShim)
afterEach(async () => {
  await h?.unmount()
  h = undefined
})

it('une ligne dont rien n’a changé ne se redessine pas avec la vue qui la porte', () => {
  // La mosaïque rend ces lignes sans cache au-dessus : seule la ligne elle-même peut s'abstenir.
  const message = {
    role: 'assistant',
    content: 'ligne stable',
    parts: [{ kind: 'text', text: 'ligne stable' }],
    status: 'completed',
    done: true
  } as unknown as Msg
  const racine = createRoot(document.createElement('div'))
  const dessiner = (): void =>
    act(() =>
      racine.render(
        createElement(ChatMessageRow, { message, conversationId: 'A', onFork: vi.fn() })
      )
    )
  dessiner()
  const avant = rendus.get('ligne stable')
  expect(avant).toBeGreaterThan(0)
  dessiner()
  expect(rendus.get('ligne stable')).toBe(avant)
  act(() => racine.unmount())
})

it('une réponse qui s’écrit ne redessine pas les anciennes lignes du fil', async () => {
  let abonne: ((evenement: unknown) => void) | undefined
  const reponse = (texte: string, ts: number): Record<string, unknown> => ({
    role: 'assistant',
    content: texte,
    ts,
    status: 'completed',
    parts: [{ kind: 'text', text: texte }]
  })
  h = await mountChat(
    chatApi({
      conversations: vi
        .fn()
        .mockResolvedValue([
          conversation('A', [
            { role: 'user', content: 'question ancienne', ts: 1 },
            reponse('réponse ancienne', 2)
          ])
        ]),
      pilotChat: vi.fn(() => new Promise(() => undefined)),
      onPilotEvent: vi.fn((f: (evenement: unknown) => void) => {
        abonne = f
        return vi.fn()
      })
    })
  )
  const ecrire = (text: string): Promise<void> =>
    act(async () => {
      abonne!({ conversationId: 'A', kind: 'delta', text, streamId: 's' })
      await new Promise((fin) => setTimeout(fin, 20))
    })
  await h.click('.conv-pick')
  await h.type('nouvelle question')
  await h.click('.composer-send')
  await ecrire('un')

  const avant = rendus.get('réponse ancienne')
  expect(avant).toBeGreaterThan(0)
  await ecrire(' deux')
  await ecrire(' trois')
  expect(h.container.querySelector('.chat-scroll')?.textContent).toContain('un deux trois')
  expect(rendus.get('réponse ancienne')).toBe(avant)
})
