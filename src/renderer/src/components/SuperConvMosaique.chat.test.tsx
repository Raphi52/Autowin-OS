// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PlanDeLots } from '../../../shared/plan-de-lots'
import { SuperConvDuChat } from './SuperConvMosaique'

/*
 * ChatView se redessine à chaque mot d'un flux. La frise du panneau de chat ne doit
 * pas suivre, sinon chaque image redemande toutes les phrases des pistes (le gel mesuré sur la
 * mosaïque).
 */
const T0 = Date.UTC(2026, 9, 30, 13, 0)
const PLAN: PlanDeLots = {
  id: 'plan-1',
  chef: 'conv-c',
  cle: 'k',
  titre: 'Super conv',
  parallele: 3,
  toursLances: 1,
  statut: 'en-cours',
  avertissements: [],
  creeLe: T0,
  lots: [{ rang: 1, titre: 'Lot', demande: 'x', fichiers: [], etat: 'fait', fil: 'conv-l1' }]
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  ;(window as unknown as { api?: unknown }).api = undefined
})

describe('SuperConvDuChat', () => {
  it('un rendu de la vue aux mêmes valeurs ne redemande pas les phrases', async () => {
    const plansDeLots = vi.fn(async () => ({ ok: true as const, phrases: { 1: 'Livré.' } }))
    ;(window as unknown as { api: unknown }).api = { plansDeLots }
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    const racine = createRoot(hote)
    const rendre = (): Promise<void> =>
      act(async () => {
        racine.render(<SuperConvDuChat plan={PLAN} onglet="chef" />)
      })
    await rendre()
    const lectures = plansDeLots.mock.calls.length
    expect(lectures).toBeGreaterThan(0)
    expect(hote.querySelector('[data-testid="scm-piste-1"]')?.textContent).toContain('Livré.')
    await rendre()
    await rendre()
    expect(plansDeLots.mock.calls.length).toBe(lectures)
    await act(async () => racine.unmount())
  })

  it('la frise du chat ne double pas Arrêter et Reprendre : ils restent au bas du fil', async () => {
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    const racine = createRoot(hote)
    await act(async () => {
      racine.render(<SuperConvDuChat plan={PLAN} onglet="chef" />)
    })
    expect(hote.querySelector('[data-testid="scm-arreter"]')).toBeNull()
    expect(hote.querySelector('[data-testid="scm-reprendre"]')).toBeNull()
    await act(async () => racine.unmount())
  })

  it('une ligne ouvre le fil du lot, et Retour celui du chef, par le canal du chat', async () => {
    const ouverts: unknown[] = []
    const ecouter = (e: Event): void => {
      ouverts.push((e as CustomEvent).detail)
    }
    window.addEventListener('autowin:open-conversation', ecouter)
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    const racine = createRoot(hote)
    await act(async () => {
      racine.render(<SuperConvDuChat plan={PLAN} onglet="chef" />)
    })
    await act(async () => {
      hote.querySelector<HTMLElement>('[data-testid="scm-piste-1"] .scm-nom')?.click()
    })
    expect(ouverts).toEqual(['conv-l1'])
    await act(async () => {
      racine.render(<SuperConvDuChat plan={PLAN} onglet={1} />)
    })
    await act(async () => {
      hote.querySelector<HTMLElement>('[data-testid="scm-retour"]')?.click()
    })
    expect(ouverts).toEqual(['conv-l1', 'conv-c'])
    window.removeEventListener('autowin:open-conversation', ecouter)
    await act(async () => racine.unmount())
  })

  /*
   * UNE FLÈCHE À LA PLACE DU MOT (2026-11-26 : « remplace le bouton réduire par une flèche up
   * down »). Le bouton n'écrit plus « Réduire » / « Agrandir » : il garde ce nom pour un lecteur
   * d'écran et dans l'infobulle, et la frise se replie toujours au clic.
   */
  it('le bouton réduire est une flèche, nommée, qui replie puis rouvre la liste', async () => {
    window.localStorage.clear()
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    const racine = createRoot(hote)
    await act(async () => {
      racine.render(<SuperConvDuChat plan={PLAN} onglet="chef" />)
    })
    const bouton = (): HTMLButtonElement =>
      hote.querySelector<HTMLButtonElement>('[data-testid="scm-reduire"]')!
    expect(bouton().textContent).toBe('')
    expect(bouton().querySelector('.scm-reduire-fleche')).not.toBeNull()
    expect(bouton().getAttribute('aria-label')).toBe('Réduire')
    expect(bouton().getAttribute('aria-expanded')).toBe('true')
    expect(hote.querySelector('[data-testid="scm-lignes"]')).not.toBeNull()

    await act(async () => bouton().click())
    expect(bouton().getAttribute('aria-label')).toBe('Agrandir')
    expect(bouton().getAttribute('aria-expanded')).toBe('false')
    expect(hote.querySelector('[data-testid="scm-frise"]')?.classList).toContain('is-reduit')
    expect(hote.querySelector('[data-testid="scm-lignes"]')).toBeNull()

    await act(async () => bouton().click())
    expect(hote.querySelector('[data-testid="scm-lignes"]')).not.toBeNull()
    window.localStorage.clear()
    await act(async () => racine.unmount())
  })

  /*
   * TOUTE LA LIGNE EST LA CIBLE : la flèche fait 22 px au bout d'une ligne de 1500. Un clic sur le
   * titre, un chiffre ou le vide replie et rouvre ; la flèche ne doit pas compter double (son clic
   * remonte à la ligne), et surligner un chiffre pour le copier ne replie rien.
   */
  it('un clic n’importe où sur la ligne des chiffres replie puis rouvre la liste', async () => {
    window.localStorage.clear()
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    const racine = createRoot(hote)
    await act(async () => {
      racine.render(<SuperConvDuChat plan={PLAN} onglet="chef" />)
    })
    const liste = (): Element | null => hote.querySelector('[data-testid="scm-lignes"]')
    const cliquer = (cible: string): Promise<void> =>
      act(async () => hote.querySelector<HTMLElement>(cible)!.click())

    for (const cible of ['.scm-chiffres', '.scm-kicker', '.scm-chiffre b', '.scm-actions']) {
      await cliquer(cible)
      expect(liste(), `replié par ${cible}`).toBeNull()
      await cliquer(cible)
      expect(liste(), `rouvert par ${cible}`).not.toBeNull()
    }
    await cliquer('.scm-reduire-fleche')
    expect(liste(), 'la flèche ne bascule qu’une fois').toBeNull()
    await cliquer('.scm-reduire-fleche')

    window.getSelection()?.selectAllChildren(hote.querySelector('.scm-chiffre b')!)
    await cliquer('.scm-chiffre b')
    expect(liste(), 'un texte surligné ne replie rien').not.toBeNull()
    window.getSelection()?.removeAllRanges()

    window.localStorage.clear()
    await act(async () => racine.unmount())
  })
})
