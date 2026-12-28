import { describe, expect, it } from 'vitest'
import {
  batimentLointain,
  EMBLEME,
  implanter,
  MODELES_LOINTAINS,
  RAYON_DES_TOURS,
  SOL_DE_LA_COTE,
  TAILLE_DE_TOUR,
  toursDesWidgets,
  tourDuWidget,
  WIDGETS_DES_TOURS
} from './ville-lointain'
import { MER } from './ville-monde'
import type { BufferGeometry } from 'three'

const triangles = (g: BufferGeometry): number => g.attributes.position.count / 3
/** Les vitres allumées portent une couleur au-delà du blanc : c'est à elle que la matière les reconnaît. */
const vitres = (g: BufferGeometry): number => {
  const c = g.attributes.color
  let n = 0
  for (let i = 0; i < c.count; i += 1) if (c.getX(i) > 1) n += 1
  return n / 6
}
const formes = MODELES_LOINTAINS.map((_, i) => batimentLointain(i))
const tours = WIDGETS_DES_TOURS.map(tourDuWidget)

describe('la ville au loin', () => {
  it('éclaire des fenêtres sur chaque bâtiment, tours des widgets comprises', () => {
    for (const g of [...formes, ...tours]) expect(vitres(g)).toBeGreaterThanOrEqual(2)
  })

  it('donne une silhouette différente à chaque tour de widget', () => {
    const corps = tours.map((g) => {
      const p = g.attributes.position
      // La largeur du corps à plusieurs hauteurs, sous l’emblème.
      return [0.6, 1.2, 1.8, 2.4, 3]
        .map((y) => {
          let large = 0
          for (let i = 0; i < p.count; i += 1)
            if (Math.abs(p.getY(i) - y) < 0.2) large = Math.max(large, Math.abs(p.getX(i)))
          return large.toFixed(2)
        })
        .join()
    })
    expect(new Set(corps).size).toBeGreaterThanOrEqual(5)
  })

  it('ne pose aucun bâtiment sur une face du sol : elles clignoteraient', () => {
    for (const { y, modele, echelle } of implanter()) {
      expect(y).toBeLessThan(SOL_DE_LA_COTE)
      const haut = formes[modele].boundingBox?.max.y ?? 0
      expect(y + haut * echelle).toBeGreaterThan(SOL_DE_LA_COTE + 2)
    }
  })

  it('laisse le ciel derrière chaque emblème', () => {
    const batiments = implanter()
    for (const t of toursDesWidgets())
      for (const b of batiments) {
        const ecart = Math.abs(Math.atan2(Math.sin(b.angle - t.angle), Math.cos(b.angle - t.angle)))
        if (ecart * RAYON_DES_TOURS > 6) continue
        const haut = b.y + (formes[b.modele].boundingBox?.max.y ?? 0) * b.echelle
        expect(haut).toBeLessThan(MER + 2.4 + EMBLEME * TAILLE_DE_TOUR)
      }
  })

  it('ne fait pas entrer deux bâtiments d’une même rangée l’un dans l’autre', () => {
    const batiments = implanter()
    const demi = (b: (typeof batiments)[number]): number =>
      (formes[b.modele].boundingBox?.max.x ?? 0) * b.echelle
    for (const rangee of new Set(batiments.map((b) => b.rangee))) {
      const siens = batiments.filter((b) => b.rangee === rangee)
      siens.forEach((b, i) => {
        const suivant = siens[i + 1]
        if (!suivant) return
        const ecart = Math.hypot(b.x - suivant.x, b.z - suivant.z)
        expect(ecart).toBeGreaterThan(demi(b) + demi(suivant) - 0.8)
      })
    }
  })

  it('tient dans son budget : le fond se dessine deux fois par image, reflet compris', () => {
    const fond = implanter().reduce((s, b) => s + triangles(formes[b.modele]), 0)
    const devant = toursDesWidgets().reduce(
      (s, t) => s + triangles(tours[WIDGETS_DES_TOURS.indexOf(t.widget)]),
      0
    )
    expect(fond + devant).toBeLessThan(260_000)
  })
})
