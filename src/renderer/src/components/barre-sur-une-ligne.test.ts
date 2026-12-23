// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { DERNIER_PALIER, ancreSousLaBarre, choisirPalier, poserPalier } from './barre-sur-une-ligne'

/** Une barre fictive : elle tient dès le palier `besoin`. */
const tientDes =
  (besoin: number, essais: number[] = []) =>
  (palier: number) => {
    essais.push(palier)
    return palier >= besoin
  }

describe('la barre du haut du fil tient sur une seule ligne', () => {
  it('se resserre d’un cran à la fois, jusqu’au premier qui tient', () => {
    expect(choisirPalier(0, tientDes(0))).toBe(0)
    expect(choisirPalier(0, tientDes(3))).toBe(3)
  })

  it('rend la place dès qu’elle revient, sans dépasser le cran utile', () => {
    expect(choisirPalier(5, tientDes(2))).toBe(2)
    expect(choisirPalier(DERNIER_PALIER, tientDes(0))).toBe(0)
  })

  it('s’arrête au dernier cran même s’il manque encore de la place', () => {
    expect(choisirPalier(1, () => false)).toBe(DERNIER_PALIER)
  })

  it('part du cran courant : une fenêtre qui bouge peu ne remesure pas tout', () => {
    const essais: number[] = []
    expect(choisirPalier(4, tientDes(4, essais))).toBe(4)
    expect(essais).toEqual([4, 3])
  })

  it('écrit le cran courant et tous ceux d’avant, que la feuille de style cumule', () => {
    const capsule = document.createElement('div')
    poserPalier(capsule, 2)
    expect(capsule.dataset.palier).toBe('0 1 2')
  })

  it('ouvre un menu sous la barre entière, pour n’en cacher aucune info', () => {
    const boite = (element: Element, left: number, bottom: number): void => {
      element.getBoundingClientRect = () => ({ left, bottom }) as DOMRect
    }
    const capsule = document.createElement('div')
    capsule.className = 'barre-fil-capsule'
    const bouton = capsule.appendChild(document.createElement('button'))
    boite(capsule, 0, 83)
    boite(bouton, 240, 67)
    expect(ancreSousLaBarre(bouton)).toEqual({ left: 240, top: 89 })
    // Une info du volet « +N » est plus bas que la barre : le menu suit le bouton.
    boite(bouton, 240, 180)
    expect(ancreSousLaBarre(bouton).top).toBe(186)
    // Le même sélecteur sert hors de la barre (fil d'un collègue).
    capsule.className = ''
    boite(bouton, 240, 40)
    expect(ancreSousLaBarre(bouton).top).toBe(46)
  })
})
