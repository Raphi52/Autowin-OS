// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./components/ChatView', () => ({
  ChatView: () =>
    createElement(
      'div',
      null,
      createElement('div', { className: 'conv-search' }, createElement('input')),
      createElement('textarea', { className: 'saisie' }),
      createElement('div', { className: 'xterm' }, createElement('textarea'))
    )
}))
vi.mock('./components/ObservatoryView', () => ({ ObservatoryView: () => null }))
vi.mock('./components/TicketsView', () => ({ TicketsView: () => null }))
vi.mock('./components/WorkflowProfilesView', () => ({ WorkflowProfilesView: () => null }))
vi.mock('./components/KnowledgeView', () => ({ KnowledgeView: () => null }))
vi.mock('./components/SettingsView', () => ({ SettingsView: () => null }))

import { MainApp } from './App'

describe('Ctrl+K depuis une zone de saisie', () => {
  let root: Root
  let container: HTMLElement
  const appCommand = vi.fn().mockResolvedValue({ ok: true })

  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  beforeEach(async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        storageMigration: vi.fn().mockResolvedValue({}),
        completeStorageMigration: vi.fn().mockResolvedValue(true),
        appCommand,
        appState: vi.fn(async () => ({ tab: 'chat' })),
        onAppEvent: vi.fn(() => vi.fn())
      }
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root.render(createElement(MainApp))
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(container.querySelector('.saisie')).not.toBeNull())
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    localStorage.clear()
  })

  async function taper(depuis: string, touche: KeyboardEventInit): Promise<KeyboardEvent> {
    const champ = container.querySelector<HTMLElement>(depuis)!
    champ.focus()
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...touche })
    await act(async () => void champ.dispatchEvent(event))
    return event
  }

  const recherche = (): Element | null => container.querySelector('.conv-search input')

  it.each([{ ctrlKey: true }, { metaKey: true }])('arrive dans la recherche (%o)', async (mod) => {
    const event = await taper('.saisie', { key: 'k', ...mod })
    expect(document.activeElement).toBe(recherche())
    expect(event.defaultPrevented).toBe(true)
  })

  it('laisse Ctrl+Maj+K et Ctrl+1 à la zone de saisie', async () => {
    appCommand.mockClear()
    for (const touche of [{ key: 'K', shiftKey: true }, { key: '1' }]) {
      const event = await taper('.saisie', { ctrlKey: true, ...touche })
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(container.querySelector('.saisie'))
    }
    expect(appCommand.mock.calls.filter(([nom]) => nom === 'navigate')).toEqual([])
  })

  // Dans un shell, Ctrl+K efface la fin de la ligne.
  it('laisse Ctrl+K au terminal intégré', async () => {
    const event = await taper('.xterm textarea', { key: 'k', ctrlKey: true })
    expect(event.defaultPrevented).toBe(false)
    expect(document.activeElement).not.toBe(recherche())
  })
})
