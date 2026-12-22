// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { choisirTheme, etatApparence, montrerPanneauApparence } from './apparence'
import { BoutonApparence, PanneauApparence } from './PanneauApparence'

/**
 * LA POPUP DE L'APPARENCE, pilotée comme par l'utilisateur.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un clic sur un fond qui remet les panneaux ou les icônes à
 * leur défaut, une popup qu'on ne peut plus fermer, des panneaux cliquables sans effet sous un autre
 * thème, ou un thème qu'on ne peut plus quitter.
 */
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let racine: Root
let boite: HTMLDivElement

const trouver = <T extends HTMLElement = HTMLButtonElement>(id: string): T => {
  const element = boite.querySelector<T>(`[data-testid="${id}"]`)
  if (!element) throw new Error(`absent : ${id}`)
  return element
}
const cliquer = (id: string): Promise<void> => act(async () => trouver(id).click())
const presse = (id: string): string | null => trouver(id).getAttribute('aria-pressed')

beforeEach(async () => {
  localStorage.clear()
  boite = document.createElement('div')
  document.body.append(boite)
  racine = createRoot(boite)
  await act(async () =>
    racine.render(
      createElement('div', null, createElement(BoutonApparence), createElement(PanneauApparence))
    )
  )
  await cliquer('ouvrir-apparence')
})

afterEach(async () => {
  await act(async () => {
    montrerPanneauApparence(false)
    racine.unmount()
  })
  boite.remove()
})

describe('la popup de l apparence', () => {
  it('propose les trente fonds, six jeux d icônes, quatre panneaux', () => {
    const nombre = (debut: string): number =>
      boite.querySelectorAll(`button[data-testid^="${debut}"]`).length
    expect(nombre('apparence-fond-')).toBe(30)
    expect(nombre('apparence-icones-')).toBe(6)
    expect(nombre('apparence-panneaux-')).toBe(4)
  })

  it('le fond, les panneaux et les icônes ne se défont pas entre eux', async () => {
    await cliquer('apparence-fond-orange')
    await cliquer('apparence-panneaux-sombre')
    await cliquer('apparence-icones-vives')
    await cliquer('apparence-fond-glacier')
    expect(presse('apparence-fond-glacier')).toBe('true')
    expect(presse('apparence-fond-orange')).toBe('false')
    expect(presse('apparence-panneaux-sombre')).toBe('true')
    expect(presse('apparence-icones-vives')).toBe('true')
    expect(etatApparence().theme).toBe('tableaux-sombre')
  })

  it('sous un autre thème, aucun fond n est pressé et les panneaux attendent un fond', async () => {
    await act(async () => choisirTheme('ninja-claude'))
    expect(
      boite.querySelectorAll('[data-testid^="apparence-fond-"][aria-pressed="true"]')
    ).toHaveLength(0)
    expect(trouver('apparence-panneaux-verre').disabled).toBe(true)
    await cliquer('apparence-fond-aurore')
    expect(trouver('apparence-panneaux-verre').disabled).toBe(false)
  })

  it('la liste des thèmes permet de quitter les tableaux', async () => {
    await cliquer('apparence-fond-aurore')
    const liste = trouver<HTMLSelectElement>('apparence-theme')
    await act(async () => {
      liste.value = 'nebuleuse-verre'
      liste.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(etatApparence().theme).toBe('nebuleuse-verre')
  })

  it('se ferme par Échap et par un clic ailleurs', async () => {
    const ouverte = (): boolean => boite.querySelector('[role="dialog"]') !== null
    expect(ouverte()).toBe(true)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(ouverte()).toBe(false)
    await cliquer('ouvrir-apparence')
    await act(async () => boite.querySelector<HTMLElement>('.apparence__voile')?.click())
    expect(ouverte()).toBe(false)
  })
})
