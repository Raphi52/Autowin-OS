import { describe, expect, it } from 'vitest'
import { lireLargeurs, verdictLargeurs } from './ui-capture-largeurs.mjs'

const ligne = (largeur, plus = {}) => ({
  largeur,
  boite: { x: 0, y: 0, largeur: 800, hauteur: 58 },
  rangees: 1,
  deborde: 0,
  coupes: [],
  ...plus
})

describe('ui-capture --largeurs', () => {
  it('lit une liste de largeurs, triées et sans doublon', () => {
    expect(lireLargeurs('900, 1300,900')).toEqual([1300, 900])
  })

  it('refuse une liste vide ou illisible au lieu de ne rien mesurer', () => {
    expect(lireLargeurs('')).toBeUndefined()
    expect(lireLargeurs('large')).toBeUndefined()
    expect(lireLargeurs('900,-3')).toBeUndefined()
  })

  it('est vert quand chaque largeur tient sur une rangée sans rien couper', () => {
    expect(verdictLargeurs('.barre', [ligne(1300), ligne(700)])).toEqual({ ok: true, echecs: [] })
  })

  it('nomme la largeur où la barre passe à la ligne, déborde ou manque', () => {
    const { ok, echecs } = verdictLargeurs('.barre', [
      ligne(1300),
      ligne(900, { rangees: 2 }),
      ligne(700, { deborde: 14 }),
      { largeur: 500, boite: null }
    ])
    expect(ok).toBe(false)
    expect(echecs).toEqual([
      'plusieurs-rangees(900 px, 2)',
      'debordement(700 px, 14 px)',
      'element-absent(500 px, .barre)'
    ])
  })

  it('rapporte un texte coupé sans en faire un échec : un titre long se raccourcit exprès', () => {
    expect(verdictLargeurs('.barre', [ligne(900, { coupes: ['Mon très long titre'] })]).ok).toBe(
      true
    )
  })

  it('ne mesure rien = rouge', () => {
    expect(verdictLargeurs('.barre', []).ok).toBe(false)
  })
})
