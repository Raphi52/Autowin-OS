import { describe, expect, it } from 'vitest'
import { controlees, quantile, reconstituer } from './duree-des-integrations.mjs'

const MIN = 60_000
const fins = (objet) =>
  new Map(Object.entries(objet).map(([fil, t]) => [fil, t.map((x) => x * MIN)]))
const issue = (fil, a, sorte = 'entre') => ({ fil, a: a * MIN, sorte })
const enMinutes = (lignes) =>
  lignes.map((l) => [l.fil, l.attente / MIN, l.controles / MIN, l.reprise])

describe('durée des intégrations', () => {
  it('seule dans la file : tout le temps est du contrôle', () => {
    const lignes = reconstituer({ fins: fins({ a: [0] }), issues: [issue('a', 6)], demarrages: [] })
    expect(enMinutes(lignes)).toEqual([['a', 0, 6, false]])
  })

  it('finie pendant une autre : elle attend l’issue de la première, refusée ou non', () => {
    const lignes = reconstituer({
      fins: fins({ a: [0], b: [2] }),
      issues: [issue('b', 13), issue('a', 10, 'refuse')],
      demarrages: []
    })
    expect(enMinutes(lignes)).toEqual([
      ['a', 0, 10, false],
      ['b', 8, 3, false]
    ])
  })

  it('une file par projet depuis sa bascule ; avant, une seule pour tous', () => {
    const deux = (depart) => ({
      fins: fins({ a: [depart], b: [depart + 2] }),
      issues: [
        { ...issue('a', depart + 10), depot: 'autowin' },
        { ...issue('b', depart + 13), depot: 'jeu' }
      ],
      demarrages: [],
      parProjetDepuis: 100 * MIN
    })
    expect(enMinutes(reconstituer(deux(0)))[1]).toEqual(['b', 8, 3, false])
    expect(enMinutes(reconstituer(deux(100)))[1]).toEqual(['b', 0, 11, false])
  })

  it('un redémarrage entre la fin du tour et l’issue, ou un second résultat : une reprise', () => {
    const coupee = reconstituer({
      fins: fins({ a: [0] }),
      issues: [issue('a', 30)],
      demarrages: [5 * MIN]
    })
    expect(coupee[0].reprise).toBe(true)
    const refaite = reconstituer({
      fins: fins({ a: [0] }),
      issues: [issue('a', 4, 'refuse'), issue('a', 60)],
      demarrages: []
    })
    expect(refaite.map((l) => l.reprise)).toEqual([false, true])
  })

  it('sans fin de tour avant elle, une issue n’est pas mesurable', () => {
    expect(
      reconstituer({ fins: fins({ a: [9] }), issues: [issue('a', 3)], demarrages: [] })
    ).toEqual([])
  })

  it('une issue rendue sans contrôle, ou une reprise, ne compte pas dans les durées', () => {
    const lignes = reconstituer({
      fins: fins({ interdit: [0], a: [1], b: [20] }),
      issues: [issue('interdit', 0.05, 'refuse'), issue('a', 9), issue('b', 40)],
      demarrages: [30 * MIN]
    })
    expect(controlees(lignes).map((l) => l.fil)).toEqual(['a'])
  })

  it('quantile : la valeur sous laquelle tombe la part demandée', () => {
    expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3)
    expect(quantile([], 0.9)).toBe(0)
  })
})
