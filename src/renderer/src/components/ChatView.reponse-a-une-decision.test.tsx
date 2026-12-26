// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'
import { oublierLesDecisions } from './decisions-en-attente'

/**
 * RÉPONSE DONNÉE DEPUIS LA BOÎTE « À DÉCIDER », CÔTÉ CHAT. Une version fausse l'enverrait dans le fil
 * AFFICHÉ, viderait le brouillon du fil visé, ou l'enverrait deux fois.
 */
const enQuestion = (id: string): Record<string, unknown> => ({
  ...conversation(id),
  messageCount: 2,
  lastMessageRole: 'assistant',
  lastAssistantStatus: 'completed',
  lastAssistantAsksUser: true,
  questionOuverte: {
    question: 'On publie ?',
    depuis: 1,
    decision: { question: 'On publie ?', options: [{ libelle: 'Oui' }, { libelle: 'Non' }] }
  }
})
const attendre = (ms: number): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
const q = (selecteur: string): HTMLElement | null => document.querySelector(selecteur)

describe('ChatView — réponse depuis « À décider »', () => {
  let h: ChatHarness | undefined
  beforeAll(installRafShim)
  afterEach(async () => {
    await h?.unmount()
    h = undefined
    oublierLesDecisions()
    window.localStorage.clear()
  })

  const monter = async (): Promise<ReturnType<typeof vi.fn>> => {
    const pilotChat = vi.fn().mockResolvedValue({ ok: true, messages: [] })
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([enQuestion('A'), conversation('B')]),
        conversation: vi.fn(async (id: string) => conversation(id)),
        pilotChat
      })
    )
    const choix = [...h.container.querySelectorAll<HTMLElement>('.conv-pick')]
    await act(async () => choix.find((e) => e.textContent?.includes('Conversation B'))?.click())
    await attendre(0)
    await act(async () => q('[data-testid="decisions-bouton"]')!.click())
    return pilotChat
  }
  const filAffiche = (): string | null | undefined =>
    q('[data-testid="chat-view"]')?.getAttribute('data-active-conversation-id')

  it('part une fois dans le fil de la question, sans changer le fil affiché ni son brouillon', async () => {
    window.localStorage.setItem('autowin.chat.brouillons', JSON.stringify({ A: 'brouillon de A' }))
    const pilotChat = await monter()
    const non = document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="decisions-panneau"] button.askd-choix'
    )[1]
    await act(async () => {
      non.click()
      non.click()
    })
    await attendre(50)
    expect(pilotChat).toHaveBeenCalledTimes(1)
    expect(pilotChat.mock.calls[0][1]).toBe('A')
    const envoyes = pilotChat.mock.calls[0][0] as Array<{ role: string; content: string }>
    expect(envoyes.at(-1)).toMatchObject({ role: 'user', content: 'Non' })
    expect(filAffiche()).toBe('B')
    expect(JSON.parse(window.localStorage.getItem('autowin.chat.brouillons') ?? '{}').A).toBe(
      'brouillon de A'
    )
  })

  it('« Ouvrir le fil » affiche le fil de la question', async () => {
    await monter()
    expect(filAffiche()).toBe('B')
    await act(async () => q('[data-testid="decisions-ouvrir"]')!.click())
    await attendre(20)
    expect(filAffiche()).toBe('A')
    expect(q('[data-testid="decisions-panneau"]')).toBeNull()
  })

  it('en mosaïque, « Ouvrir le fil » ouvre sa fenêtre', async () => {
    window.localStorage.setItem('autowin.chat.conversationsViewMode', 'mosaic')
    window.localStorage.setItem('autowin.chat.mosaicOpenIds', '[]')
    await monter()
    expect(q('.chat-mosaic-window[data-conv-id="A"]')).toBeNull()
    await act(async () => q('[data-testid="decisions-ouvrir"]')!.click())
    await attendre(20)
    expect(q('.chat-mosaic-window[data-conv-id="A"]')).not.toBeNull()
  })
})
