// @vitest-environment happy-dom
/**
 * L'ACCUEIL SUR UNE PEINTURE (réglages d'apparence) : ni tours ni habitants, toutes les tuiles sont là.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un Accueil vide parce que les tuiles attendent dans des
 * tours qui n'existent pas, une tuile masquée ici qui bouge aussi sur le Quartier, ou l'inverse.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { choisirApparence, choisirTheme } from '../apparence/apparence'
import {
  CLE_TUILES_SORTIES,
  oublierTuilesSorties,
  tuilesMasquees
} from '../quartier/quartier-tuiles'
import { HOME_WIDGET_IDS } from './home-layout'
import { HomeView } from './HomeView'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let racine: Root
let hote: HTMLElement

const tuiles = (): number => hote.querySelectorAll('.home-tile').length
const fond = (): string | undefined =>
  hote.querySelector<HTMLElement>('[data-testid="home-view"]')?.dataset.fond

beforeEach(async () => {
  window.localStorage.clear()
  oublierTuilesSorties()
  tuilesMasquees.oublier()
  choisirApparence({ fond: 'glacier', panneaux: 'fond', icones: 'autowin' })
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  await act(async () =>
    racine.render(createElement(HomeView, { active: true, onNavigate: vi.fn() }))
  )
})

afterEach(async () => {
  await act(async () => racine.unmount())
  hote.remove()
})

describe('Accueil sur une peinture', () => {
  it('montre toutes les tuiles, sans les icônes tant que le jeu est celui d Autowin', async () => {
    expect(fond()).toBe('peinture')
    expect(tuiles()).toBe(HOME_WIDGET_IDS.length)
    expect(hote.querySelectorAll('.home-tile .icone-jeu')).toHaveLength(0)
    await act(async () => choisirApparence({ icones: 'trait' }))
    expect(hote.querySelectorAll('.home-tile .icone-jeu')).toHaveLength(HOME_WIDGET_IDS.length)
  })

  it('masquer une tuile ici ne touche pas aux tours du Quartier', async () => {
    await act(async () =>
      hote.querySelector<HTMLButtonElement>('[data-testid="home-rentrer-agenda"]')?.click()
    )
    expect(hote.querySelector('[data-testid="home-widget-agenda"]')).toBeNull()
    expect(tuiles()).toBe(HOME_WIDGET_IDS.length - 1)
    expect(localStorage.getItem(CLE_TUILES_SORTIES)).toBeNull()
  })

  it('le fond Le Quartier et les autres thèmes gardent leurs tours', async () => {
    await act(async () => choisirApparence({ fond: 'quartier' }))
    expect(fond()).toBe('falaise')
    expect(tuiles()).toBe(0)
    await act(async () => {
      choisirApparence({ fond: 'glacier' })
      choisirTheme('ninja-claude')
    })
    expect(fond()).toBe('falaise')
  })
})
