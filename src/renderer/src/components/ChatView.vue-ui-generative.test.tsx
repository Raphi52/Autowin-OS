// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { chatApi, installRafShim, mountChat, type ChatHarness } from './ChatView.harness'

/**
 * Les explorations de la vue « UI générative » sont de vraies conversations, menées par le même
 * agent, mais elles vivent dans leur vue : la liste du chat ne les montre pas, et le chat ne les
 * ouvre jamais au démarrage, même quand l'une d'elles est la plus récente.
 */
describe('ChatView — les explorations de la vue UI générative restent hors du chat', () => {
  let harness: ChatHarness | undefined

  beforeAll(() => installRafShim())
  afterEach(async () => {
    await harness?.unmount()
    harness = undefined
    localStorage.clear()
  })

  const conversations = [
    { id: 'chat', title: 'Fil du chat', provider: 'claude', updatedAt: 100 },
    {
      id: 'exploration',
      title: 'Exploration météo',
      provider: 'claude',
      updatedAt: 300,
      vue: 'ui-generative'
    }
  ]
  const api = () =>
    chatApi({
      conversations: async () => conversations,
      conversation: async (id: string) => conversations.find((c) => c.id === id) ?? null
    })
  const titres = (selecteur: string): string[] => [
    ...new Set(
      Array.from(harness!.container.querySelectorAll(selecteur)).map(
        (element) => element.querySelector('.conv-label')?.textContent ?? ''
      )
    )
  ]

  it("la liste ne montre que les fils du chat, et le démarrage n'ouvre pas l'exploration", async () => {
    harness = await mountChat(api())

    expect(titres('.conv-item')).toEqual(['Fil du chat'])
    expect(titres('.conv-item.active')).toEqual(['Fil du chat'])
  })
})
