import { describe, expect, it } from 'vitest'
import { attendreElement } from './ui-capture.mjs'

/*
 * --scroll ATTEND SA CIBLE, COMME --attendre.
 *
 * Constat : `--view settings --click <onglet Providers> --scroll '[data-provider="codex"]'` sortait
 * en 9 « scroll-cible-absente » alors que la carte existait : la page Providers rend ses cartes une
 * fois les statuts lus, APRES le clic, et la cible etait cherchee une seule fois, juste apres lui.
 * `--attendre` ne pouvait pas servir : il joue AVANT le clic.
 */

/** Horloge simulee : `dormir` avance le temps, rien n'attend vraiment. */
function horloge() {
  let t = 0
  return { maintenant: () => t, dormir: async (ms) => void (t += ms) }
}

describe('attendreElement', () => {
  it('une cible qui arrive apres quelques lectures est trouvee', async () => {
    const h = horloge()
    let lectures = 0
    const trouve = await attendreElement(async () => ++lectures >= 4, { ...h, pasMs: 250 })
    expect(trouve).toBe(true)
    expect(lectures).toBe(4)
  })

  it('une cible presente des la premiere lecture ne fait rien attendre', async () => {
    const h = horloge()
    expect(await attendreElement(async () => true, h)).toBe(true)
    expect(h.maintenant()).toBe(0)
  })

  it('une cible qui n’arrive jamais : faux au bout du delai, pas avant', async () => {
    const h = horloge()
    let lectures = 0
    const trouve = await attendreElement(
      async () => {
        lectures++
        return false
      },
      { ...h, delaiMs: 1000, pasMs: 250 }
    )
    expect(trouve).toBe(false)
    expect(h.maintenant()).toBe(1000)
    expect(lectures).toBe(5)
  })
})
