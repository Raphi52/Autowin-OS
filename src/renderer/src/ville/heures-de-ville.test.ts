import { describe, expect, it } from 'vitest'
import type { DemandeDeVille } from '../../../shared/ville'
import { dernierSigneDe, ETAGES, friseDesHeures } from './heures-de-ville'

const a = (heure: number, minute = 0, jour = 27): number =>
  new Date(2026, 11, jour, heure, minute).getTime()
const signe = (cle: string, moment: number): { cle: string; moment: number } => ({ cle, moment })
const heures = (f: ReturnType<typeof friseDesHeures>): number[] =>
  f.graduations.map((g) => new Date(g.moment).getHours())

describe('friseDesHeures', () => {
  it('ne montre que les heures vécues, et y pose chaque demande à la sienne', () => {
    const f = friseDesHeures([signe('b', a(11, 30)), signe('a', a(9, 15))], a(14), 900)
    expect(heures(f)).toEqual(expect.arrayContaining([9, 10, 11, 12]))
    expect(f.graduations[0].part).toBe(0)
    expect(f.graduations.at(-1)?.part).toBe(1)
    expect(f.reperes.map((r) => [r.cle, r.part, r.etage])).toEqual([
      ['a', 0.25 / 3, 0],
      ['b', 2.5 / 3, 0]
    ])
  })

  it('deux demandes proches s’empilent ; une foule reste dans les étages', () => {
    const proches = friseDesHeures([signe('a', a(9)), signe('b', a(9, 1))], a(0), 600)
    expect(proches.reperes.map((r) => r.etage)).toEqual([0, 1])
    const foule = Array.from({ length: 50 }, (_, i) => signe(`${i}`, a(9, i)))
    const { reperes } = friseDesHeures(foule, a(0), 200)
    expect(reperes).toHaveLength(50)
    expect(Math.max(...reperes.map((r) => r.etage))).toBe(ETAGES - 1)
  })

  it('les heures écrites s’espacent quand la place manque', () => {
    const jour = [signe('a', a(0, 5)), signe('b', a(23, 50))]
    expect(friseDesHeures(jour, a(0), 1700).graduations).toHaveLength(25)
    expect(heures(friseDesHeures(jour, a(0), 300))).toEqual([0, 6, 12, 18, 0])
  })

  it('un travail fini après minuit reste sur la frise ; des jours plus tard, il se pose au bout', () => {
    const f = friseDesHeures([signe('a', a(22)), signe('nuit', a(1, 0, 28))], a(12), 900)
    expect(f.reperes[1].part).toBe(1)
    expect(heures(f).at(-1)).toBe(1)
    const tard = friseDesHeures([signe('a', a(22)), signe('tard', a(12, 0, 30))], a(12), 900)
    expect(tard.reperes[1]).toMatchObject({ part: 1, moment: a(12, 0, 30) })
    expect(heures(tard).at(-1)).toBe(6)
  })

  it('sans demande, ou sans largeur mesurée, la frise est vide', () => {
    expect(friseDesHeures([], a(0), 900).reperes).toEqual([])
    expect(friseDesHeures([signe('a', a(1))], a(0), 0).reperes).toEqual([])
  })
})

it('dernierSigneDe : au travail = maintenant ; sinon le dernier signe connu, ou le début', () => {
  const d = { statut: 'prouve', debut: 10 } as DemandeDeVille
  expect(dernierSigneDe({ ...d, statut: 'en-cours', dernierSigne: 20 }, 99)).toBe(99)
  expect(dernierSigneDe({ ...d, dernierSigne: 20 }, 99)).toBe(20)
  expect(dernierSigneDe(d, 99)).toBe(10)
})
