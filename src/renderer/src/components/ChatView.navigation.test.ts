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

type Emettre = (evenement: Record<string, unknown>) => Promise<void>

/** Capture l'abonné d'un canal du pont, pour jouer les évènements que le moteur enverrait. */
function canal(): { brancher: ReturnType<typeof vi.fn>; emettre: Emettre } {
  const abonnes: ((evenement: Record<string, unknown>) => void)[] = []
  return {
    brancher: vi.fn((abonne: (evenement: Record<string, unknown>) => void) => {
      abonnes.push(abonne)
      return vi.fn()
    }),
    emettre: (evenement) =>
      act(async () => {
        for (const abonne of abonnes) abonne(evenement)
        await new Promise((fin) => setTimeout(fin, 20))
      })
  }
}

/** Un tour qui ne finit pas : la réponse reste en cours pendant tout le test. */
const sansFin = (): Promise<never> => new Promise(() => undefined)

describe('navigation pendant une réponse', () => {
  beforeAll(installRafShim)
  let h: ChatHarness | null = null

  afterEach(async () => {
    await h?.unmount()
    h = null
    document.body.innerHTML = ''
    localStorage.clear()
    vi.restoreAllMocks()
  })

  const nouveau = (): HTMLButtonElement =>
    h!.container.querySelector('.conv-new-row') as HTMLButtonElement
  const fil = (): string => h!.container.querySelector('.chat-scroll')?.textContent ?? ''

  it('laisse Nouveau ouvrir un fil vierge pendant une réponse, sans y verser la suite', async () => {
    const pilote = canal()
    h = await mountChat(chatApi({ pilotChat: vi.fn(sansFin), onPilotEvent: pilote.brancher }))
    await h.click('.conv-pick')
    await h.type('question du fil A')
    await h.click('.composer-send')
    // Témoin : tant que le fil A est affiché, sa réponse s'y écrit bien.
    await pilote.emettre({
      conversationId: 'A',
      kind: 'delta',
      text: 'début du fil A',
      streamId: 's'
    })
    expect(fil()).toContain('début du fil A')

    expect(nouveau().disabled).toBe(false)
    await h.click('.conv-new-row')
    expect(fil()).not.toContain('question du fil A')

    // La réponse du fil quitté continue d'arriver : elle va dans SON fil, jamais dans le neuf.
    await pilote.emettre({
      conversationId: 'A',
      kind: 'delta',
      text: 'suite du fil A',
      streamId: 's'
    })
    expect(fil()).not.toContain('suite du fil A')
  })

  it('étiquette un fil neuf avec le fournisseur réel, relu quand les rôles changent', async () => {
    const app = canal()
    const roles = vi.fn().mockResolvedValue({ orchestrator: { provider: 'kimi', model: 'k2' } })
    const conversationsCreate = vi
      .fn()
      .mockResolvedValueOnce(conversation('B'))
      .mockResolvedValueOnce(conversation('C'))
    h = await mountChat(
      chatApi({
        roles,
        models: vi.fn().mockResolvedValue([
          { id: 'k2', provider: 'kimi', model: 'k2' },
          { id: 'gpt', provider: 'codex', model: 'gpt' }
        ]),
        conversationsCreate,
        onAppEvent: app.brancher
      })
    )
    await h.click('.conv-new-row')
    await h.type('premier fil')
    await h.click('.composer-send')
    expect(conversationsCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: 'kimi', provider: 'kimi' })
    )

    for (const scope of ['roles', 'claudeAccounts']) {
      const lectures = roles.mock.calls.length
      await app.emettre({ type: 'refresh', scope })
      expect(roles.mock.calls.length, scope).toBeGreaterThan(lectures)
    }

    roles.mockResolvedValue({ orchestrator: { provider: 'codex', model: 'gpt' } })
    await h.click('.conv-new-row')
    await h.type('second fil')
    await h.click('.composer-send')
    expect(conversationsCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: 'codex', provider: 'codex' })
    )
  })

  it('garde un Stop dédié, même avec un texte dans la saisie', async () => {
    // Un bouton unique ne redevenait Stop que saisie VIDE : arrêter exigeait d'effacer son texte.
    const cancelPilotChat = vi.fn().mockResolvedValue({ ok: true })
    h = await mountChat(chatApi({ pilotChat: vi.fn(sansFin), cancelPilotChat }))
    await h.click('.conv-pick')
    expect(h.container.querySelector('[data-testid="composer-stop"]')).toBeNull()
    await h.type('tour en cours')
    await h.click('.composer-send')
    await h.type('texte écrit pendant le tour')

    expect(h.container.querySelectorAll('[data-testid="composer-send"]')).toHaveLength(1)
    expect(h.container.querySelectorAll('[data-testid="composer-stop"]')).toHaveLength(1)
    expect(cancelPilotChat).not.toHaveBeenCalled()
    await h.click('[data-testid="composer-stop"]')
    expect(cancelPilotChat).toHaveBeenCalledWith('A')
  })
})
