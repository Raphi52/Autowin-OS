// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMosaic, type ChatMosaicWindow } from './ChatMosaic'

/** Le cadre doré d'une fenêtre : son tour vient de finir et l'utilisateur n'y est pas revenu. */
const fenetre = (id: string, titre: string, busy = false): ChatMosaicWindow => ({
  id,
  title: titre,
  messages: [{ role: 'user', content: 'bonjour' }],
  busy
})

const composerFactice = (id: string): React.ReactNode => <textarea data-testid={`c-${id}`} />

let hote: HTMLElement
let racine: ReturnType<typeof createRoot>

function rendre(fenetres: ChatMosaicWindow[]): void {
  act(() => {
    racine.render(
      <ChatMosaic
        fenetres={fenetres}
        onClose={vi.fn()}
        onOuvrirSeule={vi.fn()}
        rendreComposer={composerFactice}
        onNouvelleConversation={vi.fn()}
      />
    )
  })
}

beforeEach(() => {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
})

afterEach(() => {
  act(() => racine.unmount())
  hote.remove()
})

const dorees = (): (string | undefined)[] =>
  [...hote.querySelectorAll<HTMLElement>('[data-conv-id]')]
    .filter((cadre) => cadre.querySelector('.chat-mosaic-window-anneau'))
    .map((cadre) => cadre.dataset.convId)

describe('ChatMosaic — cadre doré', () => {
  it('dore la fenêtre dont le tour se TERMINE, pas celle qui tourne encore', () => {
    rendre([fenetre('a', 'Alpha', true), fenetre('b', 'Beta', true)])
    expect(dorees()).toEqual([])
    rendre([fenetre('a', 'Alpha'), fenetre('b', 'Beta', true)])
    expect(dorees()).toEqual(['a'])
  })

  it("retire le cadre dès que l'utilisateur touche SA fenêtre", () => {
    rendre([fenetre('a', 'Alpha', true), fenetre('b', 'Beta', true)])
    rendre([fenetre('a', 'Alpha'), fenetre('b', 'Beta')])
    expect(dorees()).toEqual(['a', 'b'])
    const fenetreA = hote.querySelector('[data-conv-id="a"]') as HTMLElement
    act(() => {
      fenetreA.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(dorees()).toEqual(['b'])
  })
})
