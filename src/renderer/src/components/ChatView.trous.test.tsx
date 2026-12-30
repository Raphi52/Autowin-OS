// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  avancerHorloge,
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

/** Gestes du chat dont rien ne vérifiait la suite à l'écran : montage réel de la vue, vrais clics. */
describe('ChatView — la suite d’un geste se voit', () => {
  let vue: ChatHarness | undefined

  beforeAll(installRafShim)
  beforeEach(() => window.localStorage.clear())
  afterEach(async () => {
    await vue?.unmount()
    vue = undefined
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const filOuvert = (): string | null | undefined =>
    vue!.container
      .querySelector('[data-testid="chat-view"]')
      ?.getAttribute('data-active-conversation-id')
  const avis = (): string =>
    vue!.container.querySelector('[data-testid="chat-workflow-notice"]')?.textContent ?? ''

  // Le geste enregistre le repère, mais seule la RELECTURE de la liste le montre.
  it.each([
    ['poser', false],
    ['retirer', true]
  ])('%s le surlignage : la ligne change sans autre geste', async (_geste, depart) => {
    let enregistre = depart
    vue = await mountChat(
      chatApi({
        conversations: vi.fn(async () => [{ ...conversation('A'), surlignee: enregistre }]),
        conversationsSetHighlight: vi.fn(async (_id: string, on: boolean) => (enregistre = on))
      })
    )
    const surlignee = (): boolean =>
      vue!.container.querySelector('.conv-item')!.classList.contains('surlignee')
    expect(surlignee()).toBe(depart)
    await vue.click('.conv-menu-trigger')
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-testid="conv-menu-highlight"]')!.click()
    )
    await vi.waitFor(() => expect(surlignee()).toBe(!depart))
  })

  it('un modèle qui ne se pose pas sur un fil ne retient pas les autres, et le compte est juste', async () => {
    const coupe = (id: string): Record<string, unknown> => ({
      ...conversation(id),
      lastMessageRole: 'assistant',
      lastAssistantStatus: 'failed',
      lastAssistantError:
        "Claude a interrompu l'appel : You've reached your Fable limit. Switch to another model to continue."
    })
    const console_ = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true, cancelled: false, turnId: 't' })
    const modele = (id: string, label: string): object => ({
      id,
      provider: 'claude',
      model: id,
      label
    })
    vue = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([coupe('F'), coupe('G')]),
        models: vi
          .fn()
          .mockResolvedValue([
            modele('claude-fable-5', 'Claude Fable 5'),
            modele('claude-opus-5', 'Claude Opus 5')
          ]),
        conversationSetModel: vi.fn(async (id: string, provider: string, model: string) => {
          if (id === 'F') throw new Error('pont coupé')
          return { provider, model }
        }),
        resumePilotChat
      })
    )
    await vue.click('[data-testid="conv-reprise-pastille"]')
    const choix = vue.container.querySelector<HTMLSelectElement>(
      '[data-testid="conv-reprise-modele-choix"]'
    )!
    await act(async () => {
      choix.value = 'claude:claude-opus-5'
      choix.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await vue.click('[data-testid="conv-reprise-bouton"]')
    const notice = (): string | null | undefined =>
      vue!.container.querySelector('[data-testid="conv-reprise-quota-notice"]')?.textContent
    await vi.waitFor(() => expect(notice()).toContain('Claude Opus 5 n’a pas été retenu : 1 non'))
    expect(resumePilotChat.mock.calls.map(([id]) => id)).toEqual(['G'])
    expect(console_).toHaveBeenCalledWith(
      expect.stringContaining('reprise-limite-modele'),
      expect.any(Error)
    )
  })

  it('« nettoyer un Brain » ouvre un fil neuf, la demande dans la saisie et rien d’envoyé', async () => {
    const api = chatApi()
    vue = await mountChat(api)
    await vue.click('.conv-pick')
    expect(filOuvert()).toBe('A')
    const demander = (detail: object): Promise<void> =>
      act(async () => {
        window.dispatchEvent(new CustomEvent('autowin:brainwash', { detail }))
      })
    // Jumeau : sans demande, le fil ouvert reste ouvert.
    await demander({})
    expect(filOuvert()).toBe('A')
    await demander({ prompt: 'Nettoie le Brain « Métier »' })
    expect(filOuvert()).not.toBe('A')
    expect(vue.textarea().value).toBe('Nettoie le Brain « Métier »')
    expect(api.pilotChat).not.toHaveBeenCalled()
  })

  it('« Revenir à ce tour » dont la branche échoue : la raison est dite, le fil reste ouvert', async () => {
    const fil = conversation('A', [
      { role: 'user', content: 'première', ts: 1, messageId: 'm1' },
      {
        role: 'assistant',
        content: 'a1',
        ts: 1,
        messageId: 'm2',
        turnId: 't1',
        status: 'completed',
        parts: [{ kind: 'text', text: 'a1' }]
      },
      { role: 'user', content: 'seconde', ts: 2, messageId: 'm3' }
    ])
    vue = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([fil]),
        conversation: vi.fn().mockResolvedValue(fil),
        conversationRevenirAuTour: vi
          .fn()
          .mockResolvedValue({ ok: true, chemin: 'D:/copies/retour', deja: false, quand: 1 }),
        conversationsFork: vi.fn().mockRejectedValue(new Error('disque plein'))
      })
    )
    await vue.click('.conv-pick')
    const boutons = vue.container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Revenir à ce tour, code et fil"]'
    )
    await act(async () => boutons[boutons.length - 1].click())
    await vi.waitFor(() => expect(avis()).toContain('disque plein'))
    expect(filOuvert()).toBe('A')
    expect(vue.textarea().value).toBe('')
  })

  it('une trace d’exécution illisible laisse le panneau ouvert et la panne se retrouve', async () => {
    const console_ = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const panne = new Error('trace illisible')
    vue = await mountChat(chatApi({ causalTrace: vi.fn().mockRejectedValue(panne) }))
    await vue.click('.conv-pick')
    await vue.click('button[title="Détails de l’exécution"]')
    await vi.waitFor(() =>
      expect(console_).toHaveBeenCalledWith(expect.stringContaining('live-action-trace'), panne)
    )
    expect(filOuvert()).toBe('A')
  })

  // Un fil peut COMMENCER par une réponse de l'app : la première bulle se clôt comme les autres.
  it.each([
    ['seule dans le fil', []],
    ['après une demande', [{ role: 'user', content: 'lance', ts: 1 }]]
  ])('un tour mort relu à l’ouverture se lit « interrompu » (%s)', async (_place, avant) => {
    const bulle = {
      role: 'assistant',
      status: 'streaming',
      parts: [{ kind: 'action', name: 'orchestrate', args: { task: 'x' } }]
    }
    vue = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([conversation('A', [...avant, bulle])]),
        pilotChatActive: vi.fn().mockResolvedValue({ active: false })
      })
    )
    await vi.waitFor(() =>
      expect(vue!.container.textContent).toContain('Réponse interrompue avant la fin')
    )
  })

  // Le bouton « ↓ Dernière réponse » dit qu'il reste du texte hors champ : ni oublié, ni pour rien.
  it.each([
    ['arrivé en bas : aucun bouton', true],
    ['resté au-dessus du bas : le bouton le dit', false]
  ])('fin de tour, fil %s', async (_cas, atteintLeBas) => {
    vi.useFakeTimers()
    let finir: (retour: unknown) => void = () => undefined
    vue = await mountChat(
      chatApi({ pilotChat: vi.fn(() => new Promise((resolve) => (finir = resolve))) })
    )
    await vue.click('.conv-pick')
    await avancerHorloge(5_000)
    await vue.type('un message')
    await vue.click('[data-testid="composer-send"]')
    await avancerHorloge(5_000)
    const bouton = (): string | null | undefined =>
      vue!.container.querySelector('.chat-jump-latest')?.textContent
    expect(bouton()).toBeUndefined()

    const fil = vue.container.querySelector<HTMLElement>('.chat-scroll')!
    Object.defineProperty(fil, 'clientHeight', { value: 500, configurable: true })
    Object.defineProperty(fil, 'scrollHeight', { value: 5000, configurable: true })
    fil.scrollTo = (({ top }: ScrollToOptions) => {
      if (atteintLeBas) fil.scrollTop = (top ?? 0) - 500
    }) as HTMLElement['scrollTo']
    await act(async () => finir({ ok: true }))
    // `act` ne redessine qu'à sa sortie : la fin du tour d'abord, la descente qu'elle lance ensuite.
    await avancerHorloge(5_000)
    await avancerHorloge(5_000)
    expect(vue.container.querySelector('[data-testid="composer-stop"]')).toBeNull()
    if (atteintLeBas) expect(bouton()).toBeUndefined()
    else expect(bouton()).toContain('Dernière réponse')
  })
})
