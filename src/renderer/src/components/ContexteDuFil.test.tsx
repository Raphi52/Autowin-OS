// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContexteDuFil } from './ContexteDuFil'

beforeAll(() => {
  ;(globalThis as never as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

function monter(element: React.JSX.Element): HTMLElement {
  const hote = document.createElement('div')
  document.body.append(hote)
  act(() => createRoot(hote).render(element))
  return hote
}
const zone = (hote: HTMLElement): HTMLElement =>
  hote.querySelector<HTMLElement>('[data-testid="chat-contexte"]')!
const bouton = (hote: HTMLElement): HTMLButtonElement => zone(hote).querySelector('button')!
const panneau = (hote: HTMLElement): Element | null => hote.querySelector('#panneau')
const survoler = (hote: HTMLElement, type: 'pointerover' | 'pointerout'): void =>
  act(() => void zone(hote).dispatchEvent(new PointerEvent(type, { bubbles: true })))
const AVEC_PANNEAU = (
  <ContexteDuFil ratio={0.544} title="Contexte : 108 800" panelNode={<div id="panneau" />} />
)

describe('le contexte dans la barre du haut du fil', () => {
  it('écrit la part occupée et remplit la jauge d’autant', () => {
    const hote = monter(AVEC_PANNEAU)
    expect(zone(hote).textContent).toBe('📚contexte54 %')
    expect(hote.querySelector<HTMLElement>('.barre-fil-jauge > i')?.style.width).toBe('54%')
  })

  it('ne montre rien quand l’occupation est inconnue : 0 % dirait que le fil est vide', () => {
    expect(monter(<ContexteDuFil />).childElementCount).toBe(0)
  })

  it('le clic ouvre le détail et le garde ouvert ; Échap et un clic ailleurs le referment', () => {
    const hote = monter(AVEC_PANNEAU)
    act(() => bouton(hote).click())
    expect(panneau(hote)).not.toBeNull()
    expect(bouton(hote).getAttribute('aria-expanded')).toBe('true')
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(panneau(hote)).toBeNull()
    act(() => bouton(hote).click())
    act(() => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(panneau(hote)).toBeNull()
  })

  it('un survol posé l’ouvre, une souris qui ne fait que passer non ; il laisse le temps d’y descendre', () => {
    const hote = monter(AVEC_PANNEAU)
    survoler(hote, 'pointerover')
    act(() => void vi.advanceTimersByTime(100))
    survoler(hote, 'pointerout')
    act(() => void vi.advanceTimersByTime(1000))
    expect(panneau(hote)).toBeNull()
    survoler(hote, 'pointerover')
    act(() => void vi.advanceTimersByTime(1000))
    expect(panneau(hote)).not.toBeNull()
    survoler(hote, 'pointerout')
    act(() => void vi.advanceTimersByTime(100))
    expect(panneau(hote)).not.toBeNull()
    act(() => void vi.advanceTimersByTime(1000))
    expect(panneau(hote)).toBeNull()
  })

  it('Échap et un second clic le ferment même si la souris est encore dessus', () => {
    const hote = monter(AVEC_PANNEAU)
    const ouvrir = (): void => {
      survoler(hote, 'pointerover')
      act(() => bouton(hote).click())
      act(() => void vi.advanceTimersByTime(1000))
      expect(panneau(hote)).not.toBeNull()
    }
    ouvrir()
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(panneau(hote)).toBeNull()
    ouvrir()
    act(() => bouton(hote).click())
    expect(panneau(hote)).toBeNull()
  })

  it('un clic dans le détail ne le referme pas', () => {
    const hote = monter(AVEC_PANNEAU)
    act(() => bouton(hote).click())
    act(() => panneau(hote)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(panneau(hote)).not.toBeNull()
  })
})
