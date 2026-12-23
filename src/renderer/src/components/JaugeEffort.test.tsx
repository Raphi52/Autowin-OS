// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { JaugeEffort } from './JaugeEffort'

beforeAll(() => {
  ;(globalThis as never as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

function monter(element: React.JSX.Element): HTMLButtonElement[] {
  const hote = document.createElement('div')
  document.body.append(hote)
  act(() => createRoot(hote).render(element))
  return [...hote.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
}
const EFFORTS = ['high', 'none', 'low', 'max', 'medium', 'xhigh']

describe('la jauge d’effort de la barre du haut', () => {
  it('dessine un cran par niveau du modèle, du plus léger au plus fort, remplis jusqu’au niveau choisi', () => {
    const crans = monter(<JaugeEffort efforts={EFFORTS} effort="high" onChoisir={vi.fn()} />)
    expect(crans.map((c) => c.title)).toEqual(['Léger', 'Moyen', 'Élevé', 'Très élevé', 'Max'])
    expect(crans.map((c) => c.classList.contains('est-plein'))).toEqual([
      true,
      true,
      true,
      false,
      false
    ])
    expect(crans.map((c) => c.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
      'false',
      'false'
    ])
  })

  it('règle l’effort au clic sur un cran, et rien quand on clique le cran déjà choisi', () => {
    const choisir = vi.fn()
    const crans = monter(<JaugeEffort efforts={EFFORTS} effort="high" onChoisir={choisir} />)
    act(() => crans[1].click())
    act(() => crans[2].click())
    expect(choisir.mock.calls).toEqual([['medium']])
  })

  it('pendant un tour, garde le niveau visible, refuse le clic et dit pourquoi', () => {
    const choisir = vi.fn()
    const crans = monter(
      <JaugeEffort efforts={EFFORTS} effort="low" onChoisir={choisir} verrou="Tour en cours" />
    )
    act(() => crans[3].click())
    expect(choisir).not.toHaveBeenCalled()
    expect(crans[0].classList.contains('est-plein')).toBe(true)
    expect(crans[3].title).toBe('Très élevé — Tour en cours')
  })

  it('ne dessine rien pour un modèle sans niveau d’effort', () => {
    expect(monter(<JaugeEffort efforts={['none']} onChoisir={vi.fn()} />)).toEqual([])
  })
})
