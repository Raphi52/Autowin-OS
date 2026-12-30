// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSurcouchesDuFil, useTravailNonPublie } from './chat-view-bandeaux'
import type { AppNotice } from './chat-view-outils'
import { monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

let demonter = (): void => undefined
const monter = <R>(crochet: () => R): ReturnType<typeof monterCrochet<R>> => {
  const vue = monterCrochet(crochet)
  demonter = vue.demonter
  return vue
}
const taper = (touche: KeyboardEventInit): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { cancelable: true, ...touche })
  act(() => void document.dispatchEvent(event))
  return event
}
afterEach(() => {
  demonter()
  demonter = () => undefined
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('recherche dans le fil', () => {
  it.each([
    [{ key: 'f', ctrlKey: true }, true],
    [{ key: 'F', metaKey: true }, true],
    [{ key: 'f' }, false],
    [{ key: 'f', ctrlKey: true, altKey: true }, false],
    [{ key: 'g', ctrlKey: true }, false]
  ])('%j → ouverte : %s', (touche, ouverte) => {
    const vue = monter(() => useSurcouchesDuFil({ appNotice: null }))
    expect(taper(touche).defaultPrevented).toBe(ouverte)
    expect(vue.lire().rechercheFilOuverte).toBe(ouverte)
  })

  it('déjà ouverte, reprend le mot cherché ; démontée, n’écoute plus', () => {
    const champ = Object.assign(document.createElement('input'), { className: 'chat-find-input' })
    const select = vi.spyOn(champ, 'select')
    document.body.append(champ)
    monter(() => useSurcouchesDuFil({ appNotice: null }))
    taper({ key: 'f', ctrlKey: true })
    expect(select).toHaveBeenCalledOnce()
    demonter()
    expect(taper({ key: 'f', ctrlKey: true }).defaultPrevented).toBe(false)
  })
})

describe('image agrandie', () => {
  it('fige la page, se ferme avec Échap seulement, puis rend le défilement', () => {
    document.body.style.overflow = 'auto'
    const vue = monter(() => useSurcouchesDuFil({ appNotice: null }))
    expect(document.body.style.overflow).toBe('auto')
    act(() => vue.lire().setOpenImage({ src: 's', name: 'n' }))
    expect(document.body.style.overflow).toBe('hidden')
    taper({ key: 'a' })
    expect(vue.lire().openImage).not.toBeNull()
    taper({ key: 'Escape' })
    expect(vue.lire().openImage).toBeNull()
    expect(document.body.style.overflow).toBe('auto')
  })
})

describe('avis passager', () => {
  const images: FrameRequestCallback[] = []
  const montrer = (appNotice: AppNotice | null, api: Record<string, unknown>): void => {
    images.length = 0
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => images.push(fn))
    vi.stubGlobal('cancelAnimationFrame', (n: number) => (images[n - 1] = () => undefined))
    poserPont(api)
    monter(() => useSurcouchesDuFil({ appNotice }))
  }

  it('n’est acquitté qu’une fois peint, même le numéro 0', async () => {
    const acquitter = vi.fn().mockRejectedValue(new Error('x'))
    montrer({ text: 't', noticeId: 0 }, { workflowProfileAcknowledgeNotice: acquitter })
    expect(acquitter).not.toHaveBeenCalled()
    images.forEach((fn) => fn(0))
    await suites()
    expect(acquitter).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('démonté avant d’être peint, ou sans numéro : pas d’acquittement', () => {
    const acquitter = vi.fn(async () => undefined)
    montrer({ text: 't', noticeId: 1 }, { workflowProfileAcknowledgeNotice: acquitter })
    demonter()
    images.forEach((fn) => fn(0))
    montrer({ text: 't' }, { workflowProfileAcknowledgeNotice: acquitter })
    images.forEach((fn) => fn(0))
    expect(acquitter).not.toHaveBeenCalled()
  })
})

describe('travail non publié', () => {
  const agent = (id: string): unknown => ({ agentId: id, travailNonPublie: true })
  const passer = (ms: number): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  it('se relit toutes les 30 s ; une panne garde le dernier message', async () => {
    vi.useFakeTimers()
    const lire = vi.fn(async () => [agent('un')])
    poserPont({ getWorktreeActivity: lire })
    const vue = monter(() => useTravailNonPublie({ isActive: true }))
    await passer(0)
    expect(vue.lire().travailNonPublie).toContain('un')
    lire.mockRejectedValueOnce(new Error('x'))
    await passer(29_999)
    expect(lire).toHaveBeenCalledOnce()
    await passer(1)
    expect(lire).toHaveBeenCalledTimes(2)
    expect(vue.lire().travailNonPublie).toContain('un')
    lire.mockResolvedValueOnce([])
    await passer(30_000)
    expect(vue.lire().travailNonPublie).toBeNull()
    demonter()
    await passer(60_000)
    expect(lire).toHaveBeenCalledTimes(3)
  })

  it('vue cachée ou canal absent : aucun message', async () => {
    vi.useFakeTimers()
    const lire = vi.fn(async () => [agent('un')])
    poserPont({ getWorktreeActivity: lire })
    monter(() => useTravailNonPublie({ isActive: false }))
    await passer(30_000)
    expect(lire).not.toHaveBeenCalled()
    demonter()
    poserPont({})
    const vue = monter(() => useTravailNonPublie({ isActive: true }))
    await passer(0)
    expect(vue.lire().travailNonPublie).toBeNull()
  })
})
