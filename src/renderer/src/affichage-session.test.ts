// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LARGEUR_FENETRE_ETROITE,
  appliquerAffichage,
  useAffichageSession
} from './affichage-session'
import { lireFeuille } from './feuille-resolue.harness'

/**
 * L'AFFICHAGE SELON LA CONNEXION — côté interface. À distance, rien ne se coupe : ni le décor de
 * l'Accueil (vérifié par `App.decor-accueil.test.tsx`), ni les animations.
 */
describe('affichage selon la connexion — interface', () => {
  let racine: Root | null = null

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(() => {
    act(() => racine?.unmount())
    racine = null
    document.documentElement.removeAttribute('data-session')
    document.documentElement.removeAttribute('data-ecran')
    vi.restoreAllMocks()
  })

  it('pose puis retire les attributs lus par la feuille de style', () => {
    const element = document.createElement('div')
    appliquerAffichage(element, { distante: true, telephone: true })
    expect(element.getAttribute('data-session')).toBe('distante')
    expect(element.getAttribute('data-ecran')).toBe('telephone')

    appliquerAffichage(element, { distante: false, telephone: false })
    expect(element.hasAttribute('data-session')).toBe(false)
    expect(element.hasAttribute('data-ecran')).toBe(false)
  })

  it('une fenêtre réduite en largeur prend la mise en page téléphone, en direct', () => {
    let largeur = 1400
    const abonnes = new Set<() => void>()
    // Lit la borne DANS la requête : écrite autrement mais équivalente, elle reste comprise.
    vi.spyOn(window, 'matchMedia').mockImplementation((requete: string) => {
      const borne = Number(/max-width:\s*(\d+)px/.exec(requete)?.[1])
      return {
        get matches() {
          return largeur <= borne
        },
        addEventListener: (_: string, abonne: () => void) => abonnes.add(abonne),
        removeEventListener: (_: string, abonne: () => void) => abonnes.delete(abonne)
      } as unknown as MediaQueryList
    })
    const redimensionner = (px: number): void =>
      act(() => {
        largeur = px
        for (const abonne of abonnes) abonne()
      })
    const ecran = (): string | null => document.documentElement.getAttribute('data-ecran')

    const Sonde = (): null => {
      useAffichageSession()
      return null
    }
    racine = createRoot(document.createElement('div'))
    act(() => racine!.render(createElement(Sonde)))
    expect(ecran()).toBeNull()

    redimensionner(LARGEUR_FENETRE_ETROITE)
    expect(ecran()).toBe('telephone')
    redimensionner(LARGEUR_FENETRE_ETROITE + 1)
    expect(ecran()).toBeNull()

    act(() => racine!.unmount())
    racine = null
    expect(abonnes.size).toBe(0)
  })

  it('à distance, aucune règle ne fige les animations ni les transitions', () => {
    const css = lireFeuille('assets/affichage-session.css').texte
    // Aucune règle ne vise la session distante : seul l'écran de téléphone change la page.
    expect(css).not.toMatch(/^:root\[data-session=/m)
    expect(css).not.toMatch(/animation-duration|transition-duration|animation-iteration-count/)
  })
})
