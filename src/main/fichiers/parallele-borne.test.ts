import { describe, expect, it, vi } from 'vitest'
import { enParallele } from './parallele-borne'

const pause = (ms: number): Promise<void> => new Promise((fin) => setTimeout(fin, ms))

describe('enParallele — plusieurs travaux à la fois, en nombre borné', () => {
  it('jamais plus que la limite en même temps, mais bien la limite', async () => {
    let enCours = 0
    let maximum = 0
    await enParallele(Array.from({ length: 20 }), 6, async () => {
      maximum = Math.max(maximum, ++enCours)
      await pause(1)
      enCours -= 1
    })
    expect({ maximum, enCours }).toEqual({ maximum: 6, enCours: 0 })
  })

  it('rend les résultats dans l’ordre des éléments, même finis dans le désordre', async () => {
    const fins: number[] = []
    const resultats = await enParallele([30, 1, 15], 3, async (ms) => {
      await pause(ms)
      fins.push(ms)
      return `fini ${ms}`
    })
    expect(resultats).toEqual(['fini 30', 'fini 1', 'fini 15'])
    expect(fins).not.toEqual([30, 1, 15])
  })

  it('prend les éléments un à un dans l’ordre, chacun une seule fois', async () => {
    const pris: string[] = []
    await enParallele(['a', 'b', 'c', 'd'], 2, async (nom) => {
      pris.push(nom)
      await pause(nom === 'a' ? 20 : 1)
    })
    expect(pris).toEqual(['a', 'b', 'c', 'd'])
  })

  it('une limite au-dessus du nombre d’éléments ne lance rien de trop ; sans élément, rien', async () => {
    const pris: number[] = []
    const noter = async (n: number): Promise<number> => pris.push(n)
    expect(await enParallele([7, 8], 50, noter)).toEqual([1, 2])
    expect(await enParallele([], 8, noter)).toEqual([])
    expect(pris).toEqual([7, 8])
  })

  it('un échec remonte tel quel et aussitôt, sans arrêter les autres travaux', async () => {
    const echec = new Error('git a refusé')
    const finis: string[] = []
    const tout = enParallele(['refus', 'lent', 'suivant'], 2, async (nom) => {
      if (nom === 'refus') throw echec
      await pause(20)
      finis.push(nom)
    })
    await expect(tout).rejects.toBe(echec)
    expect(finis).toEqual([])
    await vi.waitFor(() => expect(finis).toEqual(['lent', 'suivant']))
  })
})
