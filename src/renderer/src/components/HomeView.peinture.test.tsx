// @vitest-environment happy-dom
/**
 * L'ACCUEIL GARDE LE VILLAGE DES TANUKIS, quel que soit le thème ou le fond choisi (demande de
 * l'utilisateur du 2026-12-23). Une peinture des réglages d'apparence ne s'affiche que dans les autres vues.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un thème ou un fond qui remplace le village, ses tours
 * (les tuiles y attendent) ou le choix « Mes agents / Toute l'équipe ».
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { choisirApparence, choisirTheme, PANNEAUX } from '../apparence/apparence'
import { FONDS } from '../apparence/fonds'
import { oublierTuilesSorties } from '../quartier/quartier-tuiles'
import { THEMES } from '../theme-mode'
import { HomeView } from './HomeView'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let racine: Root
let hote: HTMLElement

/** Ce qui fait le village : son décor annoncé aux feuilles, des tours qui gardent les tuiles, ses habitants. */
const village = (): Record<string, unknown> => ({
  fond: hote.querySelector<HTMLElement>('[data-testid="home-view"]')?.dataset.fond,
  tuilesHorsDesTours: hote.querySelectorAll('.home-tile').length,
  habitants: hote.querySelector('.home-view__village') !== null
})
const LE_VILLAGE = { fond: 'falaise', tuilesHorsDesTours: 0, habitants: true }

beforeEach(async () => {
  window.localStorage.clear()
  oublierTuilesSorties()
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

describe('Accueil : le village des tanukis reste', () => {
  it('sous chaque thème', async () => {
    for (const { id } of THEMES) {
      await act(async () => choisirTheme(id))
      expect(village(), id).toEqual(LE_VILLAGE)
    }
  })

  it('sur chaque fond, avec chaque sorte de panneaux', async () => {
    for (const { code } of FONDS)
      for (const panneaux of PANNEAUX) {
        await act(async () => choisirApparence({ fond: code, panneaux }))
        expect(village(), `${code}, ${panneaux}`).toEqual(LE_VILLAGE)
      }
  })
})
