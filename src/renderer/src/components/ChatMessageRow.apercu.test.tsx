// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
/**
 * La bulle d'un tour EN COURS montre l'aperçu d'une page React (`apercu`) : la page apparaît pendant
 * qu'elle s'écrit, au lieu d'attendre la fin du tour. Un tour fini ne le montre plus.
 */
import { describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatMessageRow } from './ChatMessageRow'
import type { Msg } from './chat-view-types'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

async function rendre(message: Msg): Promise<{ host: HTMLElement; fin: () => Promise<void> }> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(ChatMessageRow, { message, index: 0 } as never))
  })
  return {
    host,
    fin: async () => {
      await act(async () => root.unmount())
      host.remove()
    }
  }
}

const APERCU =
  'Je mets en page.\n```page-react\nfunction SectionEntete() {\n  return <h1>Météo</h1>\n}\n'

describe('ChatMessageRow — aperçu d’une page React', () => {
  it('un tour en cours affiche la page qui s’écrit', async () => {
    const { host, fin } = await rendre({
      role: 'assistant',
      content: '',
      parts: [],
      done: false,
      apercu: APERCU
    } as unknown as Msg)
    expect(host.querySelector('[data-testid="page-react-cadre"]')).not.toBeNull()
    expect(host.textContent).toContain('Je mets en page.')
    await fin()
  })

  it('jumeau : un tour fini ne montre plus l’aperçu', async () => {
    const { host, fin } = await rendre({
      role: 'assistant',
      content: '',
      parts: [],
      done: true,
      status: 'done',
      apercu: APERCU
    } as unknown as Msg)
    expect(host.querySelector('[data-testid="page-react-cadre"]')).toBeNull()
    await fin()
  })
})
