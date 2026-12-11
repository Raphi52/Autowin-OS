// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlanDeLots } from '../../../shared/plan-de-lots'
import { BandeauSuperConv } from './SuperConvMosaique'

/*
 * LE PLAN D'UN COLLÈGUE DANS MA VUE DU PLAN (2026-12-11 : « pk t'as refait la vue plan de lot au
 * lieu de reprendre ce que j'avais déjà »). Le fil chef d'un collègue montrait une liste à part,
 * titre et rang seuls. Il prend maintenant le bandeau de mes fils chefs, avec deux différences que
 * le partage impose : ce poste ne tient ni ses coûts ni ses phrases (les mêmes identifiants y
 * désignent MES fils), et rien ici ne pilote son plan.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST SI LA CORRECTION EST FAUSSE : un bouton « Relancer » sur
 * son lot en échec, ou une lecture de MES coûts, phrases ou anciens plans pour ses identifiants.
 */
const PLAN: PlanDeLots = {
  id: 'collegue:alice/chef',
  chef: 'chef',
  cle: '',
  titre: 'Refonte',
  parallele: 1,
  plafondTours: 0,
  toursLances: 0,
  statut: 'interrompu',
  avertissements: [],
  creeLe: 0,
  lots: [
    { rang: 1, titre: 'Moteur', demande: '', fichiers: [], etat: 'fait', fil: 'l1' },
    { rang: 2, titre: 'Panneau', demande: '', fichiers: [], etat: 'echec', fil: 'l2' },
    { rang: 3, titre: 'Preuve', demande: '', fichiers: [], etat: 'a-faire' }
  ]
}

const plansDeLots = vi.fn(async () => ({ ok: true }))
const costBreakdown = vi.fn(async () => [])

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  plansDeLots.mockClear()
  costBreakdown.mockClear()
  ;(window as unknown as { api: unknown }).api = { plansDeLots, costBreakdown }
})

afterEach(() => {
  document.body.innerHTML = ''
})

async function monter(
  props: Partial<React.ComponentProps<typeof BandeauSuperConv>> = {}
): Promise<HTMLElement> {
  const hote = document.createElement('div')
  document.body.appendChild(hote)
  await act(async () => {
    createRoot(hote).render(
      <BandeauSuperConv
        plan={PLAN}
        onglet="chef"
        chezUnCollegue
        onOuvrirLot={() => {}}
        onRetour={() => {}}
        {...props}
      />
    )
  })
  return hote
}

describe('le plan d’un collègue dans ma vue du plan', () => {
  it('montre mes chiffres et une ligne par lot, comme mes fils chefs', async () => {
    const hote = await monter()
    expect(hote.querySelector('[data-testid="scm-frise"]')).not.toBeNull()
    expect(hote.querySelector('[data-testid="scm-chiffre-faits"]')?.textContent).toContain('1/3')
    expect(hote.querySelectorAll('[data-testid^="scm-piste-"][role="listitem"]')).toHaveLength(3)
    expect(hote.querySelector('[data-testid="scm-piste-2"]')?.textContent).toContain('2 · Panneau')
  })

  it('n’offre aucun geste sur son plan : ni Relancer, ni Arrêter, ni Reprendre', async () => {
    const hote = await monter({ gestesDuPlan: true })
    expect(hote.querySelector('[data-testid="scm-piste-2-relancer"]')).toBeNull()
    expect(hote.querySelector('[data-testid="scm-arreter"]')).toBeNull()
    expect(hote.querySelector('[data-testid="scm-reprendre"]')).toBeNull()
  })

  it('ne lit pas MES coûts, phrases ni anciens plans pour ses identifiants', async () => {
    await monter()
    expect(costBreakdown).not.toHaveBeenCalled()
    expect(plansDeLots).not.toHaveBeenCalled()
  })

  it('n’invente pas l’enchaînement de ses lots : le partage ne dit ni dépendances ni départs', async () => {
    const hote = await monter()
    for (const rang of [1, 2, 3])
      expect(
        hote.querySelector(`[data-testid="scm-piste-${rang}-enchainement"]`)?.textContent
      ).toBe('')
  })

  it('un lot sans fil chez lui garde un titre : « — »', async () => {
    const hote = await monter({
      plan: { ...PLAN, lots: [...PLAN.lots.slice(0, 2), { ...PLAN.lots[2], titre: '' }] }
    })
    expect(hote.querySelector('[data-testid="scm-piste-3"] .scm-nom')?.textContent).toBe('3 · —')
  })

  it('ses tours, inconnus sur ce poste, s’écrivent « — » et non « 0/0 »', async () => {
    const hote = await monter()
    const chiffres = hote.querySelector('.scm-chiffres')?.textContent ?? ''
    expect(chiffres).not.toContain('0/0')
    expect(chiffres).toContain('—')
  })

  it('une ligne ouvre son lot par le rappel donné, et un lot ouvert ramène au chef', async () => {
    const onOuvrirLot = vi.fn()
    const hote = await monter({ onOuvrirLot })
    await act(async () => {
      hote.querySelector<HTMLButtonElement>('[data-testid="scm-piste-2"] .scm-nom')?.click()
    })
    expect(onOuvrirLot).toHaveBeenCalledWith(2)
    const onRetour = vi.fn()
    const lot = await monter({ onglet: 2, onRetour })
    await act(async () => {
      lot.querySelector<HTMLButtonElement>('[data-testid="scm-retour"]')?.click()
    })
    expect(onRetour).toHaveBeenCalled()
    expect(lot.querySelector('[data-testid="scm-piste-2-relancer"]')).toBeNull()
  })
})
