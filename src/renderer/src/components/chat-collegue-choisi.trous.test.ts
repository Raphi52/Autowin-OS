// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  choisirCollegue,
  compteQuiPartageLeFil,
  lireCollegueChoisi,
  lireLesFilsDesCollegues,
  ouvrirChezLeCollegue,
  reinitialiserCollegueChoisi,
  RELECTURE_DES_COLLEGUES_MS,
  useAfficheALEcran,
  useCollegueChoisi,
  useRelectureDesCollegues
} from './chat-collegue-choisi'
import type { FilsDesCollegues } from '../../../shared/fils-partages'
import { monterCrochet, poserPont } from './chat-view-ctx.test-helpers'

const partage = {
  collegues: [
    { compte: 'Alice', fils: [{ conversationId: 'c1' }] },
    { compte: 'Bob', fils: [{ conversationId: 'c2' }] }
  ]
} as unknown as FilsDesCollegues

beforeEach(() => void vi.useFakeTimers({ now: 1_000 }))
afterEach(() => {
  reinitialiserCollegueChoisi()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('le collègue choisi', () => {
  it('ouvrir un fil choisit son auteur ; changer de collègue le referme', () => {
    const vue = monterCrochet(useCollegueChoisi)
    const selection = { compte: 'Alice', conversationId: 'c1', nouveau: false } as const
    act(() => ouvrirChezLeCollegue(selection))
    expect(vue.lire()).toMatchObject({ compte: 'Alice', selection })
    act(() => choisirCollegue('Alice'))
    expect(vue.lire().selection).toBe(selection)
    act(() => choisirCollegue('Bob'))
    expect(vue.lire()).toMatchObject({ compte: 'Bob', selection: null })
    vue.demonter()
    expect(() => choisirCollegue(null)).not.toThrow()
    expect(lireCollegueChoisi().compte).toBeNull()
  })
})

describe('lire le partage', () => {
  it('garde la lecture et son heure ; une panne suivante la garde et se dit', async () => {
    const lire = vi.fn(async () => partage)
    poserPont({ filsDesCollegues: lire })
    expect(await lireLesFilsDesCollegues()).toBe(partage)
    expect(lireCollegueChoisi()).toMatchObject({ donnees: partage, luA: 1_000, erreur: null })
    lire.mockRejectedValueOnce(new Error('réseau'))
    expect(await lireLesFilsDesCollegues()).toBeNull()
    expect(lireCollegueChoisi().donnees).toBe(partage)
    expect(lireCollegueChoisi().erreur).toContain('réseau')
    await lireLesFilsDesCollegues()
    expect(lireCollegueChoisi().erreur).toBeNull()
  })

  it.each([[null], [{}]])('une réponse %j est une panne', async (rendu) => {
    poserPont({ filsDesCollegues: vi.fn(async () => rendu) })
    expect(await lireLesFilsDesCollegues()).toBeNull()
    expect(lireCollegueChoisi().erreur).toContain('illisible')
    expect(lireCollegueChoisi().donnees).toBeNull()
  })

  it('une réponse dont on ne veut plus, bonne ou en panne, ne pose rien', async () => {
    poserPont({ filsDesCollegues: vi.fn(async () => partage) })
    expect(await lireLesFilsDesCollegues(() => false)).toBeNull()
    poserPont({ filsDesCollegues: vi.fn().mockRejectedValue(new Error('x')) })
    await lireLesFilsDesCollegues(() => false)
    expect(lireCollegueChoisi()).toMatchObject({ donnees: null, erreur: null })
  })

  it('sans le canal, ne dit pas de panne', async () => {
    poserPont({})
    expect(await lireLesFilsDesCollegues()).toBeNull()
    expect(lireCollegueChoisi().erreur).toBeNull()
  })

  it('retrouve qui partage un fil, sans la casse, et seulement ce fil', () => {
    expect(compteQuiPartageLeFil(partage, ' ALICE ', 'c1')).toBe('Alice')
    expect(compteQuiPartageLeFil(partage, 'alice', 'c2')).toBeNull()
    expect(compteQuiPartageLeFil(null, 'alice', 'c1')).toBeNull()
  })
})

describe('relecture régulière', () => {
  const passer = (ms: number): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  it('tout de suite, puis à chaque période, jusqu’au démontage', async () => {
    const lire = vi.fn(async () => partage)
    poserPont({ filsDesCollegues: lire })
    const vue = monterCrochet(() => useRelectureDesCollegues(true))
    await passer(0)
    expect(lire).toHaveBeenCalledOnce()
    await passer(RELECTURE_DES_COLLEGUES_MS)
    expect(lire).toHaveBeenCalledTimes(2)
    vue.demonter()
    await passer(RELECTURE_DES_COLLEGUES_MS * 2)
    expect(lire).toHaveBeenCalledTimes(2)
  })

  it('une lecture lente n’en empile pas d’autre, et tombe à l’eau au démontage', async () => {
    let rendre = (_: unknown): void => undefined
    const lire = vi.fn(() => new Promise((ok) => (rendre = ok)))
    poserPont({ filsDesCollegues: lire })
    const vue = monterCrochet(() => useRelectureDesCollegues(true))
    await passer(RELECTURE_DES_COLLEGUES_MS * 3)
    expect(lire).toHaveBeenCalledOnce()
    vue.demonter()
    rendre(partage)
    await passer(0)
    expect(lireCollegueChoisi().donnees).toBeNull()
  })

  it('cachée, ou sans canal, ne lit rien', async () => {
    const lire = vi.fn(async () => partage)
    poserPont({ filsDesCollegues: lire })
    monterCrochet(() => useRelectureDesCollegues(false))
    await passer(RELECTURE_DES_COLLEGUES_MS)
    expect(lire).not.toHaveBeenCalled()
    poserPont({})
    expect(() => monterCrochet(() => useRelectureDesCollegues(true))).not.toThrow()
  })
})

describe('la liste est-elle à l’écran ?', () => {
  it('suit la dernière observation, puis cesse d’observer', () => {
    let prevenir = (_: { isIntersecting: boolean }[]): void => undefined
    const observateur = { observe: vi.fn(), disconnect: vi.fn() }
    vi.stubGlobal(
      'IntersectionObserver',
      vi.fn((fn: typeof prevenir) => {
        prevenir = fn
        return observateur
      })
    )
    const element = document.createElement('div')
    const ref = { current: element }
    const vue = monterCrochet(() => useAfficheALEcran(ref))
    expect(vue.lire()).toBe(true)
    expect(observateur.observe).toHaveBeenCalledWith(element)
    act(() => prevenir([{ isIntersecting: true }, { isIntersecting: false }]))
    expect(vue.lire()).toBe(false)
    act(() => prevenir([]))
    expect(vue.lire()).toBe(false)
    vue.demonter()
    expect(observateur.disconnect).toHaveBeenCalledOnce()
  })

  it('sans observateur ni élément, est réputée affichée', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const ref = { current: document.createElement('div') }
    expect(monterCrochet(() => useAfficheALEcran(ref)).lire()).toBe(true)
  })
})
