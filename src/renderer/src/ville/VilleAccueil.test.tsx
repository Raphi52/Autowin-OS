// @vitest-environment happy-dom
/**
 * LE MODE VILLE : choisir un projet, une personne, une demande ; suivre un tour en direct.
 * La 3D demande une carte graphique : sa scène est simulée ici, et se prouve par capture de l'app.
 */
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DemandeDeVille, VilleDuPoste } from '../../../shared/ville'

const scene = vi.hoisted(() => ({
  poser: vi.fn(),
  montrer: vi.fn(),
  marges: vi.fn(),
  isoler: vi.fn(),
  survoler: vi.fn(),
  agents: vi.fn(),
  cibleSous: vi.fn(),
  recadrer: vi.fn(),
  activer: vi.fn(),
  liberer: vi.fn()
}))
/** Libérer une scène détruit le contexte WebGL de sa toile : aucune autre ne peut plus s'y monter. */
const toiles = vi.hoisted(() => ({ perdues: new WeakSet<object>() }))
vi.mock('./ville-scene', () => ({
  creerSceneDeVille: (toile: HTMLCanvasElement) => {
    if (toiles.perdues.has(toile)) throw new Error('contexte WebGL perdu')
    return {
      ...scene,
      liberer: () => {
        toiles.perdues.add(toile)
        scene.liberer()
      }
    }
  }
}))

import { HomeView } from '../components/HomeView'
import { reinitialiserModeAccueil } from './mode-accueil'
import VilleAccueil from './VilleAccueil'
import { noterEvenement, reinitialiserLeDirect } from './ville-en-direct'

const demande = (id: string, d: Partial<DemandeDeVille> = {}): DemandeDeVille => ({
  cle: `${id}/m`,
  conversationId: id,
  titreDuFil: `Fil ${id}`,
  titre: `Demande ${id}`,
  statut: 'prouve',
  personne: { cle: 'moi', nom: 'Raph' },
  fichiers: ['src/a.ts'],
  ...d
})
const VILLE: VilleDuPoste = {
  projets: [
    {
      cle: 'boutique',
      nom: 'Boutique',
      demandes: [
        demande('c1'),
        demande('c9', { personne: { cle: 'collegue:pc2', nom: 'Léa' }, collegue: 'PC2' }),
        demande('c2')
      ]
    },
    { cle: 'jeu', nom: 'Jeu', demandes: [demande('c3')] }
  ],
  fils: { c1: { projet: 'boutique', dossier: 'C:/dev/boutique', titre: 'Fil c1' } }
}

let racine: Root | null = null
let hote: HTMLElement
const ouvrir = vi.fn()
const trouver = <T extends HTMLElement>(id: string): T =>
  hote.querySelector<T>(`[data-testid="${id}"]`) as T
const lignes = (): HTMLButtonElement[] => [
  ...hote.querySelectorAll<HTMLButtonElement>('.ville__demandes > li > button')
]
async function changer(id: string, valeur: string): Promise<void> {
  await act(async () => {
    const liste = trouver<HTMLSelectElement>(id)
    liste.value = valeur
    liste.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function monter(
  element: React.JSX.Element = createElement(VilleAccueil, {
    actif: true,
    ouvrirConversation: ouvrir
  })
): Promise<void> {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  await act(async () => racine?.render(element))
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.localStorage.clear()
  reinitialiserModeAccueil()
  Object.assign(window, { api: { ville: vi.fn(async () => VILLE) } })
})
afterEach(async () => {
  await act(async () => racine?.unmount())
  hote.remove()
  reinitialiserLeDirect()
  Reflect.deleteProperty(window, 'api')
  vi.clearAllMocks()
})

describe('le mode Ville', () => {
  it('garde sa vue 3D quand React la monte deux fois, comme dans l’app de développement', async () => {
    await monter(
      createElement(
        StrictMode,
        null,
        createElement(VilleAccueil, { actif: true, ouvrirConversation: ouvrir })
      )
    )
    expect(scene.liberer).toHaveBeenCalledTimes(1)
    expect(trouver('ville-toile').hidden).toBe(false)
    expect(trouver('ville-toile').querySelectorAll('canvas')).toHaveLength(1)
  })

  it('un projet = une ville : on choisit laquelle, et le choix est retenu', async () => {
    await monter()
    expect(lignes().map((l) => l.querySelector('.ville__titre')?.textContent)).toEqual([
      'Demande c2',
      'Demande c9',
      'Demande c1'
    ])
    await changer('ville-projet', 'jeu')
    expect(lignes()).toHaveLength(1)
    await act(async () => racine?.unmount())
    hote.remove()
    await monter()
    expect(trouver<HTMLSelectElement>('ville-projet').value).toBe('jeu')
  })

  it('une personne, puis une demande : seules leurs briques gardent leur couleur', async () => {
    await monter()
    await changer('ville-personne', 'collegue:pc2')
    expect(scene.isoler).toHaveBeenLastCalledWith(new Set([1]))
    expect(lignes()).toHaveLength(1)
    await changer('ville-personne', '')
    await act(async () => lignes()[2].click())
    expect(scene.isoler).toHaveBeenLastCalledWith(new Set([0]))
    await act(async () => trouver('ville-ouvrir-fil').click())
    expect(ouvrir).toHaveBeenCalledWith('c1')
  })

  it('le fil d’un collègue non partagé se dit, et n’ouvre jamais un des miens', async () => {
    await monter()
    await act(async () => lignes()[1].click())
    await act(async () => trouver('ville-ouvrir-fil').click())
    expect(ouvrir).not.toHaveBeenCalled()
    expect(hote.textContent).toContain('Léa ne partage pas ce fil')
  })

  it('un fichier écrit pendant un tour monte aussitôt en étage « En cours »', async () => {
    await monter()
    await act(async () =>
      noterEvenement({
        kind: 'provider-status',
        conversationId: 'c1',
        text: 'Write · C:/dev/boutique/src/neuf.ts'
      })
    )
    expect(lignes()).toHaveLength(4)
    expect(lignes()[0].textContent).toContain('En cours')
    expect(scene.montrer).toHaveBeenLastCalledWith(4, true)
  })

  it('revenir en arrière : le bilan compte ce qui est bâti à ce moment, et le début se nomme', async () => {
    await monter()
    const bilan = (): string => hote.querySelector('.ville__bilan')?.textContent ?? ''
    const moment = (): string => hote.querySelector('.ville__moment')?.textContent ?? ''
    const reculer = (n: string): Promise<void> =>
      act(async () => {
        const barre = trouver<HTMLInputElement>('ville-temps')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(barre, n)
        barre.dispatchEvent(new Event('input', { bubbles: true }))
      })
    expect([bilan(), moment()]).toEqual(['3 demandes · 1 fichiers', 'Maintenant'])
    await reculer('1')
    expect([bilan(), moment()]).toEqual(['1 demandes · 1 fichiers', 'Demande c1'])
    await reculer('0')
    expect([bilan(), moment()]).toEqual(['0 demandes · 0 fichiers', 'Avant la première demande'])
  })

  it('un pont d’avant redémarrage le dit au lieu de charger sans fin', async () => {
    Object.assign(window, { api: {} })
    await monter()
    expect(hote.textContent).toContain('prochain redémarrage')
  })
})

describe('l’Accueil', () => {
  it('passe du village à la ville, retient le mode et libère la scène au retour', async () => {
    await monter(createElement(HomeView, { active: true }))
    expect(trouver('ville')).toBeNull()
    await act(async () => trouver('home-mode-ville').click())
    await vi.waitFor(() => expect(trouver('ville')).not.toBeNull())
    expect(window.localStorage.length).toBeGreaterThan(0)
    await act(async () => trouver('home-mode-village').click())
    expect(trouver('ville')).toBeNull()
    expect(scene.liberer).toHaveBeenCalled()
  })
})
