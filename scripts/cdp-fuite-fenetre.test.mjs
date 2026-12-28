import { describe, expect, it } from 'vitest'
import { memoireDeLaFenetre, pentes } from './cdp-fuite-fenetre.mjs'

describe('pentes', () => {
  it('mesure la hausse par tour', () => {
    expect(pentes([0, 5, 10, 15, 20, 25].map((noeuds) => ({ noeuds })))).toEqual({ noeuds: 5 })
  })

  it('ne prend pas un cache qui se remplit puis se stabilise pour une fuite', () => {
    expect(pentes([0, 400, 700, 700, 700, 700].map((tasKo) => ({ tasKo })))).toEqual({ tasKo: 0 })
  })

  it('écarte ce qui n’est pas un nombre et ne conclut pas sur un seul relevé', () => {
    expect(pentes([1, 2, 3, 4].map((n) => ({ n, racines: [] })))).toEqual({ n: 1 })
    expect(pentes([{ n: 1 }])).toEqual({})
  })
})

describe('memoireDeLaFenetre', () => {
  const nom = (pid, name) => ({ ph: 'M', name: 'process_name', pid, args: { name } })
  const releve = (pid, privee, toiles) => ({
    ph: 'v',
    pid,
    args: {
      dumps: {
        process_totals: { private_footprint_bytes: privee },
        ...(toiles && { allocators: { canvas: { attrs: { size: { value: toiles } } } } })
      }
    }
  })

  it('prend la fenêtre la plus lourde, jamais le moteur ni la carte graphique', () => {
    expect(
      memoireDeLaFenetre([
        nom(1, 'Browser'),
        nom(2, 'Renderer'),
        nom(3, 'Renderer'),
        releve(1, '40000000'),
        releve(2, '6400000', 'a00000'),
        releve(3, '1900000')
      ])
    ).toEqual({ priveeMo: 100, toilesMo: 10 })
  })

  it('ne rend rien sans processus d’affichage', () => {
    expect(memoireDeLaFenetre([nom(1, 'Browser'), releve(1, '100000')])).toBeUndefined()
  })
})
