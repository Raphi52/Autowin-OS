// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

const { chatApi, conversation, installRafShim, mountChat } = await import('./ChatView.harness')
type Harness = Awaited<ReturnType<typeof mountChat>>

/**
 * INTERRUPTEUR « PAGE REACT » DE LA SAISIE : allumé, le fil répond en page React. Il se règle sur
 * le fil ouvert, et s'arme sur un fil neuf pour se poser sur la conversation créée AVANT son
 * premier tour (sinon ce premier tour partirait sans la consigne de la page).
 */
describe('ChatView — interrupteur page React', () => {
  beforeAll(installRafShim)
  let h: Harness | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  const bouton = (): Element | null =>
    h!.container.querySelector('[data-testid="composer-page-react"]')
  const attendre = async (): Promise<void> => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
  }

  it('allume puis éteint le fil ouvert', async () => {
    const conversationsSetUiGenerative = vi.fn(async (_id: string, on: boolean) => on)
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([conversation('A')]),
        conversation: vi.fn(async (id: string) => conversation(id)),
        conversationsSetUiGenerative
      })
    )
    await h.click('.conv-item .conv-pick')
    await attendre()
    expect(bouton()?.getAttribute('aria-pressed')).toBe('false')
    // Son nom pour l'utilisateur (conv-2337) : « Mode dynamique », 3D comprise.
    expect(bouton()?.getAttribute('aria-label')).toBe('Mode dynamique')
    expect(bouton()?.getAttribute('title')).toMatch(/^Mode dynamique : .*scènes 3D/u)

    await h.click('[data-testid="composer-page-react"]')
    await attendre()
    expect(conversationsSetUiGenerative).toHaveBeenLastCalledWith('A', true)
    expect(bouton()?.getAttribute('aria-pressed')).toBe('true')

    await h.click('[data-testid="composer-page-react"]')
    await attendre()
    expect(conversationsSetUiGenerative).toHaveBeenLastCalledWith('A', false)
    expect(bouton()?.getAttribute('aria-pressed')).toBe('false')
  })

  it('un fil déjà allumé s’ouvre avec le bouton allumé', async () => {
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([{ ...conversation('A'), uiGenerative: true }]),
        conversation: vi.fn(async (id: string) => ({ ...conversation(id), uiGenerative: true })),
        conversationsSetUiGenerative: vi.fn(async (_id: string, on: boolean) => on)
      })
    )
    await h.click('.conv-item .conv-pick')
    await attendre()
    expect(bouton()?.getAttribute('aria-pressed')).toBe('true')
  })

  it('sur un fil neuf, il s’arme puis se pose sur la conversation créée avant son premier tour', async () => {
    const ordre: string[] = []
    const conversationsCreate = vi.fn(async () => {
      ordre.push('creation')
      return { id: 'NEUF', title: 'neuf' }
    })
    const conversationsSetUiGenerative = vi.fn(async (id: string, on: boolean) => {
      ordre.push(`interrupteur:${id}:${on}`)
      return on
    })
    const pilotChat = vi.fn(async () => {
      ordre.push('tour')
      return { ok: true }
    })
    h = await mountChat(
      chatApi({
        conversationsCreate,
        conversationsSetUiGenerative,
        pilotChat,
        conversations: vi.fn().mockResolvedValue([])
      })
    )
    await h.click('[data-testid="composer-page-react"]')
    expect(bouton()?.getAttribute('aria-pressed')).toBe('true')
    expect(conversationsSetUiGenerative).not.toHaveBeenCalled()

    await h.type('les 5 derniers fils sur le Brain')
    await h.click('[data-testid="composer-send"]')
    await attendre()
    expect(ordre.slice(0, 3)).toEqual(['creation', 'interrupteur:NEUF:true', 'tour'])
  })
})
