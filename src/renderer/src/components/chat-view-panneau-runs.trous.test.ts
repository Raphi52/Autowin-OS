// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginRunsResize,
  rechargerRunsEtFiches,
  refreshFiches,
  refreshRuns,
  useRunOuvert,
  type PanneauRunsCtx
} from './chat-view-panneau-runs'
import { CHAT_PANE_LIMITS } from './chat-view-model'
import { demanderFicheAOuvrir, runDeLaFiche } from './fiches-du-fil'
import type { FicheDeDemande } from '../../../shared/fiche-de-demande'
import type { RunEntry } from './chat-view-types'
import { etat, fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

const banc = (valeurs: Partial<PanneauRunsCtx> = {}): PanneauRunsCtx =>
  fauxCtx<PanneauRunsCtx>({
    activeRef: { current: 'a' },
    fichesRequestRef: { current: 0 },
    runsRequestRef: { current: { id: 4, scope: 'conv', convId: null } } as never,
    ...valeurs
  })
const fiche = { chemin: 'C:/d/RUN.md', titre: 't' } as unknown as FicheDeDemande

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined))
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('les runs du fil', () => {
  it('sont relus ; sans fil, la liste se vide sans rien lire', async () => {
    const runs = [{ path: 'r' }]
    const conversationRuns = vi.fn(async () => runs)
    poserPont({ conversationRuns })
    const ctx = banc()
    await refreshRuns(ctx)
    expect(conversationRuns).toHaveBeenCalledWith('a')
    expect(ctx.runsRequestRef.current).toMatchObject({ id: 5, convId: 'a' })
    expect(ctx.setRuns).toHaveBeenCalledWith(runs)
    const vide = banc({ activeRef: { current: null } })
    await refreshRuns(vide)
    expect(vide.setRuns).toHaveBeenCalledWith([])
    expect(conversationRuns).toHaveBeenCalledOnce()
  })

  it('une lecture dépassée par une autre, ou par un changement de fil, est jetée', async () => {
    const ctx = banc()
    poserPont({ conversationRuns: vi.fn(async () => [{ path: 'r' }]) })
    await Promise.all([refreshRuns(ctx), refreshRuns(ctx)])
    expect(ctx.setRuns).toHaveBeenCalledOnce()
    const parti = banc()
    const lecture = refreshRuns(parti)
    parti.activeRef.current = 'b'
    await lecture
    expect(parti.setRuns).not.toHaveBeenCalled()
  })

  it('un rechargement relit les deux', async () => {
    const ctx = banc()
    rechargerRunsEtFiches(ctx)
    await suites()
    expect(ctx.refreshRuns).toHaveBeenCalledOnce()
    expect(ctx.refreshFiches).toHaveBeenCalledOnce()
  })
})

describe('les fiches du fil', () => {
  it('sont lues ; une panne ou un fil absent vide la liste', async () => {
    poserPont({ fichesDuFil: vi.fn(async () => [fiche]) })
    const ctx = banc()
    await refreshFiches(ctx)
    expect(ctx.setFiches).toHaveBeenCalledWith([fiche])
    expect(ctx.setShowRuns).not.toHaveBeenCalled()
    poserPont({ fichesDuFil: vi.fn().mockRejectedValue(new Error('x')) })
    await refreshFiches(ctx)
    expect(ctx.setFiches).toHaveBeenLastCalledWith([])
    expect(console.warn).toHaveBeenCalledOnce()
    const sansFil = banc({ activeRef: { current: null } })
    await refreshFiches(sansFil)
    expect(sansFil.setFiches).toHaveBeenCalledWith([])
  })

  it('une lecture dépassée est jetée', async () => {
    poserPont({ fichesDuFil: vi.fn(async () => [fiche]) })
    const ctx = banc()
    await Promise.all([refreshFiches(ctx), refreshFiches(ctx)])
    expect(ctx.setFiches).toHaveBeenCalledOnce()
    const parti = banc()
    const lecture = refreshFiches(parti)
    parti.activeRef.current = 'b'
    await lecture
    expect(parti.setFiches).not.toHaveBeenCalled()
  })

  it('une fiche demandée depuis le Board s’ouvre dans le panneau, une seule fois', async () => {
    poserPont({ fichesDuFil: vi.fn(async () => [fiche]) })
    const onglet = etat<{ tab: 'runs'; jeton: number } | null>(null)
    const ctx = banc({ setOngletPanneau: onglet.poser })
    demanderFicheAOuvrir('a', 'C:/d/RUN.md')
    await refreshFiches(ctx)
    expect(ctx.setShowRuns).toHaveBeenCalledWith(true)
    expect(onglet.valeur).toEqual({ tab: 'runs', jeton: 1 })
    expect(ctx.viewRun).toHaveBeenCalledWith(runDeLaFiche(fiche))
    await refreshFiches(ctx)
    expect(ctx.viewRun).toHaveBeenCalledOnce()
    demanderFicheAOuvrir('a', 'C:/absente/RUN.md')
    await refreshFiches(ctx)
    expect(ctx.viewRun).toHaveBeenCalledOnce()
  })
})

describe('largeur du panneau', () => {
  const bouger = (type: string, clientX = 0): void =>
    void window.dispatchEvent(Object.assign(new Event(type), { clientX }))

  it('grandit vers la gauche, reste entre ses bornes et se retient', () => {
    const { min, max } = CHAT_PANE_LIMITS.workflows
    const ctx = banc({ runsPaneWidth: min + 10 })
    const preventDefault = vi.fn()
    beginRunsResize(ctx, { clientX: 1000, preventDefault } as never)
    expect(preventDefault).toHaveBeenCalledOnce()
    const largeur = (): number => vi.mocked(ctx.setRunsPaneWidth).mock.lastCall?.[0] as number
    bouger('pointermove', 995)
    expect(largeur()).toBe(min + 15)
    bouger('pointermove', 1000 + max)
    expect(largeur()).toBe(min)
    bouger('pointermove', 1000 - 2 * max)
    expect(largeur()).toBe(max)
    bouger('pointerup')
    expect(localStorage.getItem('autowin.chat.runsPaneWidth')).toBe(String(max))
    localStorage.clear()
    bouger('pointermove', 990)
    bouger('pointerup')
    expect(ctx.setRunsPaneWidth).toHaveBeenCalledTimes(3)
    expect(localStorage.getItem('autowin.chat.runsPaneWidth')).toBeNull()
  })
})

describe('le run ouvert', () => {
  const runs = [
    { path: 'C:/vieux-r1/RUN.md', mtime: 1 },
    { path: 'C:/neuf-r2/RUN.md', mtime: 2 }
  ] as RunEntry[]
  const monter = (liste = runs) => {
    const setShowRuns = vi.fn()
    const vue = monterCrochet(() => useRunOuvert({ runsRef: { current: liste }, setShowRuns }))
    return { vue, setShowRuns }
  }

  it('son chemin suit le run déplié', () => {
    const { vue } = monter()
    act(() => vue.lire().setOpenRun({ path: 'p', content: '' }))
    expect(vue.lire().openRunPathRef.current).toBe('p')
    act(() => vue.lire().setOpenRun(null))
    expect(vue.lire().openRunPathRef.current).toBeNull()
  })

  it('l’action en cours ouvre l’onglet et cadre sa carte, à chaque clic', () => {
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
      fn(0)
      return 1
    })
    const { vue, setShowRuns } = monter()
    const scrollIntoView = vi.fn()
    vue.lire().liveRunCardRef.current = { scrollIntoView } as never
    act(() => vue.lire().revealLiveAction())
    act(() => vue.lire().revealLiveAction())
    expect(setShowRuns).toHaveBeenCalledWith(true)
    expect(vue.lire().ongletPanneau).toEqual({ tab: 'runs', jeton: 2 })
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })

  it('une action passée ouvre la trace du bon run ; sans run, rien ne s’ouvre', () => {
    const { vue } = monter()
    const viewRun = vi.fn(async () => undefined)
    vue.lire().viewRunRef.current = viewRun
    act(() => vue.lire().revealLiveAction('history', 'r1'))
    expect(viewRun).toHaveBeenCalledExactlyOnceWith(runs[0])
    const vide = monter([])
    vide.vue.lire().viewRunRef.current = viewRun
    act(() => vide.vue.lire().revealLiveAction('history', 'r1'))
    expect(viewRun).toHaveBeenCalledOnce()
  })
})
