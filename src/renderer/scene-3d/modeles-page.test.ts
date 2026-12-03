// @vitest-environment happy-dom
/*
 * MODÈLES DE RÉPONSE DANS LA PAGE (`modeles-page.mjs`), joués par le MÊME chemin que le fil : la page
 * qu'écrit `composer_reponse` (pageDesBlocs) passe par `afficher` (react-page.js), qui la compile et
 * la rend avec le vrai React.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un modèle du catalogue sans rendu (il s'annoncerait
 * « inconnu ») ; un bloc libre, imbriqué ou non, qui ne s'affiche pas ou perd ses hooks ; **gras** et
 * `puce` laissés en texte brut ; un lien qui ne mène pas au fil ; un filet de trop ou de moins.
 */
import { act } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { MODELES_DE_REPONSE, pageDesBlocs, type Bloc } from '../../shared/modeles-de-reponse'
import { afficher } from './react-page.js'

let element: HTMLDivElement
let erreurs: unknown[]

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  element = document.createElement('div')
  document.body.appendChild(element)
})

afterAll(() => element.remove())

beforeEach(() => {
  erreurs = []
  ;(globalThis as { autowin?: Record<string, unknown> }).autowin = {
    remplirSaisie: () => true,
    graphique: (cible: HTMLElement, options: { titre?: string }) => {
      cible.textContent = `graphique ${options.titre ?? ''}`
    }
  }
})

function page(blocs: Bloc[], composants: Map<Bloc, string> = new Map()): void {
  const source = pageDesBlocs(blocs, (b) => composants.get(b) ?? '')
  let issue: { erreur?: unknown } = {}
  act(() => {
    issue = afficher(element, source, true, (e: unknown) => erreurs.push(e))
  })
  expect(issue.erreur).toBeUndefined()
  expect(erreurs).toEqual([])
}

const texteDe = (): string => (element.textContent ?? '').replace(/\s+/gu, ' ')

describe('autowin.Modele', () => {
  it('rend chaque modèle du catalogue, un filet entre deux blocs de premier niveau', () => {
    const exemples = Object.values(MODELES_DE_REPONSE).map((m) => m.exemple as Bloc)
    page(exemples)
    expect(texteDe()).not.toMatch(/inconnu|introuvable/u)
    expect(element.querySelectorAll('hr.aw-filet')).toHaveLength(exemples.length - 1)
    expect(texteDe()).toContain('Tests unitaires491/491')
    expect(texteDe()).toContain('npm run typecheck')
    expect(texteDe()).toContain('✅ Fait')
    expect(texteDe()).toContain('👉 Recommandé : Relire la capture.')
    expect(element.querySelectorAll('table tbody tr')).toHaveLength(2)
    expect(element.querySelector('[role=tablist]')?.textContent).toBe('RésuméDétail')
  })

  it('met **gras** et `puce` en forme, et fait des liens vers le fil', () => {
    page([
      { modele: 'entete', titre: 'Les **13 options** passent', sous: 'main `e14e9de`' },
      { modele: 'liens', liens: ['Détail de la correction 2'] }
    ])
    expect(element.querySelector('b')?.textContent).toBe('13 options')
    expect(element.querySelector('.aw-chip')?.textContent).toBe('e14e9de')
    expect(element.querySelector('a')?.getAttribute('href')).toBe('#autowin-prompt')
    expect(element.querySelector('a')?.textContent).toBe('Détail de la correction 2')
  })

  it('pose les liens de suite en BOUTONS, dont le libellé seul part au fil', () => {
    // conv-2343 : « au lieu d'avoir ce bloc on ait des boutons dans la réponse » — le bloc « Aller
    // plus loin » montrait des liens soulignés. Le bouton reste une ancre `#autowin-prompt` : c'est
    // elle que l'amorce intercepte, et son texte est exactement ce qui part (aucun glyphe dedans).
    page([
      {
        modele: 'liens',
        titre: 'Aller plus loin',
        liens: ['Trie les 356 exécutions', 'Explique les rouges']
      }
    ])
    const boutons = [...element.querySelectorAll('a')]
    expect(boutons.map((b) => b.textContent)).toEqual([
      'Trie les 356 exécutions',
      'Explique les rouges'
    ])
    for (const bouton of boutons) {
      expect(bouton.getAttribute('href')).toBe('#autowin-prompt')
      expect(bouton.getAttribute('role')).toBe('button')
      const style = getComputedStyle(bouton)
      expect(style.textDecorationLine || style.textDecoration).toMatch(/^none/u)
      expect(style.borderTopStyle).toBe('solid')
    }
  })

  it('affiche un bloc libre à sa place, même dans une colonne, hooks compris', () => {
    const carte: Bloc = {
      modele: 'libre',
      code: 'function Carte() {\n  const [n] = useState(7)\n  return <i id="carte">{n} cartes</i>\n}'
    }
    page(
      [
        { modele: 'libre', jsx: '<span id="dessin">dessin</span>' },
        { modele: 'colonnes', colonnes: [[{ modele: 'texte', texte: 'gauche' }], [carte]] }
      ],
      new Map([[carte, 'Carte']])
    )
    expect(element.querySelector('#dessin')?.textContent).toBe('dessin')
    expect(element.querySelector('#carte')?.textContent).toBe('7 cartes')
    expect(texteDe()).toContain('gauche')
  })

  it('un statut « ok:corrigé » s’affiche avec son mot, et une liste « - » devient une liste', () => {
    page([
      { modele: 'texte', titre: 'Correction', statut: 'ok:corrigé', texte: 'avant\n- un\n- deux' }
    ])
    expect(element.querySelector('.aw-ok')?.textContent).toBe('corrigé')
    expect([...element.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['un', 'deux'])
  })

  it('des données de travers ne cassent rien : modèle inconnu annoncé, liste absente vide', () => {
    page([{ modele: 'statuts' } as Bloc, { modele: 'inexistant' } as Bloc])
    expect(texteDe()).toContain('Modèle « inexistant » inconnu dans cette page.')
  })
})
