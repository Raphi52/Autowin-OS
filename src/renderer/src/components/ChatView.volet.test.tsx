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

const fils = [
  { ...conversation('A'), projectPath: 'D:/Atelier', lastAssistantAsksUser: true },
  {
    ...conversation('B'),
    title: 'Export audio',
    projectPath: 'D:/Bureau',
    lastAssistantStatus: 'failed'
  },
  { ...conversation('C'), projectPath: 'D:/Atelier', lastAssistantStatus: 'completed' },
  { ...conversation('D'), projectPath: 'D:/Bureau', hasStreamingTurn: true },
  {
    ...conversation('E'),
    title: 'Inventaire ancien',
    projectPath: 'D:/Atelier',
    lastAssistantStatus: 'cancelled'
  }
].map((fil) => ({ ...fil, messageCount: 2, lastMessageRole: 'assistant' }))

describe('Chat — volet flottant des conversations', () => {
  beforeAll(installRafShim)
  let h: ChatHarness
  afterEach(async () => {
    await h?.unmount()
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  const cloche = '[data-testid="volet-tous"]'
  const projet = '[data-projet="D:/Atelier"]'
  const liste = (): string[] =>
    Array.from(h.container.querySelectorAll<HTMLElement>('.conv-list .conv-item'), (el) =>
      String(el.dataset.conversationId)
    )
  const bouton = (selecteur: string): HTMLElement =>
    h.container.querySelector<HTMLElement>(selecteur)!
  const monter = async (api = {}): Promise<void> => {
    h = await mountChat(chatApi({ conversations: vi.fn().mockResolvedValue(fils), ...api }))
  }

  it('ouvre sur tous les projets, sans doublons, puis filtre par projet et par état', async () => {
    await monter()
    expect(bouton(cloche)?.getAttribute('aria-expanded')).toBe('false')
    expect(bouton(cloche).textContent).toContain('3')
    expect(bouton(projet).textContent).toContain('2')
    await h.click(cloche)
    expect(bouton(cloche).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(bouton('.conv-search input'))
    expect(liste()).toEqual(['A', 'B', 'C', 'D'])
    expect(bouton('[data-conversation-id="C"]').textContent).toContain('Atelier')
    await h.click(projet)
    expect(liste()).toEqual(['A', 'C', 'E'])
    expect(bouton('.conv-search input').getAttribute('placeholder')).toContain('Atelier')
    await h.click('[data-testid="volet-en-cours"]')
    expect(liste()).toEqual(['D'])
    await h.click('.volet-voile')
    expect(h.container.querySelector('.volet-voile')).toBeNull()
    await h.click(cloche)
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(document.activeElement).toBe(bouton(cloche))
    expect(bouton(cloche).getAttribute('aria-expanded')).toBe('false')
  })

  it('marque vu sans quitter le fil, relance uniquement la cible et ouvre une question', async () => {
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true })
    await monter({ resumePilotChat })
    await h.click(cloche)
    await h.click('[data-conversation-id="C"] .volet-action')
    expect(bouton(cloche).textContent).toContain('2')
    expect(liste()).not.toContain('C')
    expect(bouton(cloche).getAttribute('aria-expanded')).toBe('true')
    await h.click('[data-conversation-id="B"] .volet-action')
    expect(resumePilotChat).toHaveBeenCalledExactlyOnceWith('B')
    await h.click('[data-conversation-id="A"] .volet-action')
    expect(bouton('[data-testid="chat-view"]').dataset.activeConversationId).toBe('A')
    expect(bouton(cloche).getAttribute('aria-expanded')).toBe('false')
  })

  it('crée dans le dossier du volet et conserve le brouillon lors d’une simple consultation', async () => {
    const conversationsSetProject = vi.fn().mockResolvedValue('D:/Atelier')
    await monter({
      conversationsSetProject,
      conversationsCreate: vi.fn().mockResolvedValue(conversation('neuf')),
      conversation: vi.fn(async (id: string) => conversation(id))
    })
    await h.type('brouillon du fil')
    await h.click(cloche)
    await h.click('.conv-pane-fermer-tel')
    expect(h.textarea().value).toBe('brouillon du fil')
    await h.click(projet)
    await h.click('.volet-creer')
    expect(bouton(projet).getAttribute('aria-expanded')).toBe('false')
    expect(bouton('[data-testid="chat-project-dot"]').textContent).toContain('Atelier')
    await h.type('un premier tour')
    await h.click('.composer-send')
    expect(conversationsSetProject).toHaveBeenCalledWith('neuf', 'D:/Atelier')
  })

  it('garde la recherche dans le projet et retrouve les terminés même repliés', async () => {
    await monter()
    await h.click(projet)
    const champ = bouton('.conv-search input')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        champ,
        'Export audio'
      )
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(liste()).toEqual([])
    expect(bouton('.conv-search-empty')).toBeTruthy()
    await h.click(cloche)
    expect(bouton('.volet-section-termine button').getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        champ,
        'Inventaire ancien'
      )
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(liste()).toEqual(['E'])
    await h.click('.conv-search button')
    await h.click('.volet-section-termine button')
    expect(liste()).toContain('E')
    await h.click('[data-conversation-id="E"] .conv-pick')
    expect(bouton(cloche).getAttribute('aria-expanded')).toBe('false')
    expect(bouton('[data-testid="chat-view"]').dataset.activeConversationId).toBe('E')
  })
})
