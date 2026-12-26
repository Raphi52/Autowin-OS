// @vitest-environment happy-dom
/** « 12 min, d'habitude 21 à 48 min » : pendant le travail seulement, jamais d'heure de fin. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThinkingBlock } from './ThinkingBlock'
import { fourchetteEnMinutes } from './thinking-block-corps'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const MIN = 60_000
const ICI = Date.parse('2026-12-25T12:12:00Z')
let root: Root
let hote: HTMLDivElement
const lire = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(ICI)
  lire.mockReset().mockResolvedValue({ basMs: 21.4 * MIN, hautMs: 48.4 * MIN, tours: 31 })
  Object.defineProperty(window, 'api', { configurable: true, value: { dureeHabituelle: lire } })
  hote = document.createElement('div')
  document.body.append(hote)
  root = createRoot(hote)
})
afterEach(() => {
  act(() => root.unmount())
  hote.remove()
  vi.useRealTimers()
})

let numero = 0
async function rendre(props: Record<string, unknown> = {}): Promise<string | null> {
  const complet = {
    text: 'je pense',
    done: false,
    turnId: `habitude-${numero}`,
    debutDuTour: ICI - 12 * MIN,
    ...props
  }
  await act(async () => root.render(createElement(ThinkingBlock, complet)))
  await act(async () => vi.advanceTimersByTime(1))
  return hote.querySelector('[data-testid="thinking-block-secondes"]')?.textContent ?? null
}
beforeEach(() => void (numero += 1))

describe('durée habituelle à côté du compteur', () => {
  it('pendant le travail : le temps écoulé, puis la fourchette', async () => {
    expect(await rendre()).toBe('12 min, d’habitude 21 à 48 min')
    expect(lire).toHaveBeenCalledWith(`habitude-${numero}`)
  })

  it('se lit une fois, pas à chaque seconde', async () => {
    await rendre()
    await act(async () => vi.advanceTimersByTime(10_000))
    expect(lire).toHaveBeenCalledTimes(1)
  })

  it('disparaît une fois le tour fini', async () => {
    await rendre()
    expect(await rendre({ done: true })).toBe('12 min')
  })

  it('absente sur une pensée relayée', async () => {
    expect(await rendre({ finDuRaisonnement: ICI })).toBe('12 min')
  })

  it('absente sans mesure, et si la lecture échoue', async () => {
    lire.mockResolvedValue(null)
    expect(await rendre()).toBe('12 min')
    lire.mockRejectedValue(new Error('panne'))
    expect(await rendre({ turnId: 'autre-tour' })).toBe('12 min')
  })
})

describe('fourchetteEnMinutes', () => {
  it.each([
    [21.4, 48.4, 'entre', 21, 48],
    [5, 5, 'autour', 5, 5],
    [4.8, 5.2, 'autour', 5, 5],
    [0.5, 5, 'jusqua', 0, 5],
    [0.2, 0.9, 'court', 0, 0],
    [1, 2, 'entre', 1, 2]
  ])('%d à %d min → %s', (bas, haut, cle, b, h) => {
    expect(fourchetteEnMinutes({ basMs: bas * MIN, hautMs: haut * MIN })).toEqual({
      cle: `pensee.habitude.${cle}`,
      bas: b,
      haut: h
    })
  })
})
