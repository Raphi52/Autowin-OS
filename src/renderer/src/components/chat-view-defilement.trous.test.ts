// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRepriseDeLecture, type RepriseDeLectureCtx } from './chat-view-defilement'
import { fauxCtx, monterCrochet } from './chat-view-ctx.test-helpers'

let images: Map<number, () => void>
let numero: number
beforeEach(() => {
  vi.useFakeTimers()
  images = new Map()
  numero = 0
  vi.stubGlobal('requestAnimationFrame', (suite: () => void) => {
    images.set(++numero, suite)
    return numero
  })
  vi.stubGlobal('cancelAnimationFrame', (n: number) => images.delete(n))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
/** Joue les images demandées, et celles qu'elles demandent, jusqu'au repos. */
const jouer = (max = 200): void =>
  act(() => {
    for (let i = 0; i < max && images.size; i++) {
      const [n, suite] = [...images][0]!
      images.delete(n)
      suite()
    }
  })

function fil(over: Partial<RepriseDeLectureCtx> = {}): {
  ctx: RepriseDeLectureCtx
  zone: HTMLDivElement
  demonter: () => void
} {
  const zone = document.createElement('div')
  document.body.appendChild(zone)
  Object.defineProperties(zone, {
    scrollHeight: { value: 1000 },
    clientHeight: { value: 100 }
  })
  zone.scrollTop = 300
  zone.scrollTo = ((ou: ScrollToOptions) => {
    zone.scrollTop = Math.min(ou.top!, 900)
  }) as never
  const ctx = fauxCtx<RepriseDeLectureCtx>({
    activeDirectiveReceipts: [],
    atterrissageDemande: 0,
    basculeConvRef: { current: true },
    descenteEnVolRef: { current: false },
    dernierScrollTopRef: { current: 0 },
    followTailRef: { current: true },
    gesteLecteurRef: { current: true },
    messages: [],
    scrollRef: { current: zone },
    ...over
  })
  const { demonter } = monterCrochet(() => useRepriseDeLecture(ctx))
  return { ctx, zone, demonter }
}

describe('suivre le bas du fil', () => {
  it('un message neuf y descend, et le lecteur y est de nouveau', () => {
    const { ctx, zone, demonter } = fil()
    expect(zone.scrollTop).toBe(300)
    act(() => {
      const [n, suite] = [...images][0]!
      images.delete(n)
      suite()
    })
    expect(ctx.gesteLecteurRef.current).toBe(false)
    expect(ctx.descenteEnVolRef.current).toBe(true)
    expect(ctx.dernierScrollTopRef.current).toBe(300)
    jouer()
    act(() => vi.runAllTimers())
    jouer()
    expect(zone.scrollTop).toBe(900)
    expect(ctx.setHasNewActivity).toHaveBeenLastCalledWith(false)
    expect(ctx.setScrolledAwayFromTail).toHaveBeenCalledWith(false)
    expect(ctx.descenteEnVolRef.current).toBe(false)
    expect(ctx.basculeConvRef.current).toBe(false)
    demonter()
  })

  it('le lecteur qui remonte garde la main, et apprend qu’il y a du neuf', () => {
    const { ctx, zone, demonter } = fil()
    jouer(1)
    ctx.gesteLecteurRef.current = true
    zone.scrollTop = 200
    jouer()
    expect(zone.scrollTop).toBe(200)
    expect(ctx.setHasNewActivity).toHaveBeenLastCalledWith(true)
    demonter()
  })

  it('un lecteur remonté n’est pas déplacé : seulement prévenu', () => {
    const { ctx, demonter } = fil({ followTailRef: { current: false } })
    expect(ctx.setHasNewActivity).toHaveBeenCalledExactlyOnceWith(true)
    expect(ctx.basculeConvRef.current).toBe(false)
    expect(images.size).toBe(0)
    demonter()
  })

  it('la descente s’abandonne si le lecteur remonte avant l’image, ou si le fil se ferme', () => {
    const { ctx, zone, demonter } = fil()
    ctx.followTailRef.current = false
    jouer()
    expect(zone.scrollTop).toBe(300)
    expect(ctx.setHasNewActivity).not.toHaveBeenCalled()
    demonter()
    const autre = fil()
    autre.demonter()
    expect(images.size).toBe(0)
    const partie = fil()
    jouer(1)
    partie.demonter()
    partie.zone.scrollTop = 300
    jouer()
    expect(partie.zone.scrollTop).toBe(300)
  })

  it('sans fil à l’écran, rien ne se passe', () => {
    const { ctx, demonter } = fil({ scrollRef: { current: null } })
    expect(images.size).toBe(0)
    expect(ctx.setHasNewActivity).not.toHaveBeenCalled()
    demonter()
  })
})

describe('retrouver sa place dans un fil rouvert', () => {
  const reprendre = (): ReturnType<typeof fil> =>
    fil({ positionARestaurerRef: { current: { index: 0, decalage: 0 } as never } })

  it('remonte au message lu, une seule fois, et rend l’écran', () => {
    const { ctx, demonter } = reprendre()
    expect(ctx.positionARestaurerRef.current).toBeNull()
    expect(ctx.followTailRef.current).toBe(false)
    expect(ctx.gesteLecteurRef.current).toBe(false)
    expect(ctx.setScrolledAwayFromTail).toHaveBeenCalledWith(true)
    expect(vi.mocked(ctx.setRepriseEnCours).mock.calls).toEqual([[true]])
    jouer()
    expect(ctx.setRepriseEnCours).toHaveBeenLastCalledWith(false)
    expect(ctx.basculeConvRef.current).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(ctx.setRepriseEnCours).toHaveBeenCalledTimes(2)
    demonter()
  })

  it('au bout de 800 ms sans image (fenêtre cachée), l’écran est rendu quand même', () => {
    const { ctx, demonter } = reprendre()
    vi.advanceTimersByTime(799)
    expect(ctx.setRepriseEnCours).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(ctx.setRepriseEnCours).toHaveBeenLastCalledWith(false)
    expect(ctx.basculeConvRef.current).toBe(false)
    demonter()
  })
})
