// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  abonnerAuRepos,
  estAuRepos,
  fenetreAuRepos,
  installerReposFenetre,
  REPOS_SANS_FOCUS_MS,
  REPOS_SANS_GESTE_MS
} from './repos-fenetre'

describe('le repos de la fenêtre', () => {
  let desinstaller: () => void
  let focus = true
  beforeEach(() => {
    vi.useFakeTimers()
    focus = true
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focus)
    desinstaller = installerReposFenetre()
  })
  afterEach(() => {
    desinstaller()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('la fenêtre qu’on regarde garde sa pleine cadence bien plus longtemps', () => {
    expect(estAuRepos(REPOS_SANS_FOCUS_MS, 0, true)).toBe(false)
    expect(estAuRepos(REPOS_SANS_FOCUS_MS, 0, false)).toBe(true)
    expect(estAuRepos(REPOS_SANS_GESTE_MS, 0, true)).toBe(true)
  })

  it('un autre logiciel a le focus : repos après le délai, réveil au premier geste', () => {
    const vus: boolean[] = []
    const desabonner = abonnerAuRepos((r) => vus.push(r))
    focus = false
    vi.advanceTimersByTime(REPOS_SANS_FOCUS_MS - 1_000)
    expect(fenetreAuRepos()).toBe(false)
    vi.advanceTimersByTime(2_000)
    expect(fenetreAuRepos()).toBe(true)
    window.dispatchEvent(new Event('pointermove'))
    expect(fenetreAuRepos()).toBe(false)
    expect(vus).toEqual([true, false])
    desabonner()
  })

  it('le retour du focus réveille sans attendre un geste', () => {
    focus = false
    vi.advanceTimersByTime(REPOS_SANS_FOCUS_MS + 1_000)
    window.dispatchEvent(new Event('focus'))
    expect(fenetreAuRepos()).toBe(false)
  })
})
