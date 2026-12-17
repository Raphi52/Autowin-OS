import { describe, expect, it } from 'vitest'
import type { ModelQuotaWindow } from '../../shared/model-quotas'
import { compte } from '../providers/fixtures/banc-de-relais'
import { margesDesComptes } from './marge-des-comptes'

const MAINTENANT = Date.parse('2026-12-17T10:00:00.000Z')
const A_14H = '2026-12-17T14:00:00.000Z'
const VENDREDI = '2026-12-18T09:00:00.000Z'

const fenetre = (
  id: 'five-hour' | 'seven-day',
  usedPercent: number,
  plus: Partial<ModelQuotaWindow> = {}
): ModelQuotaWindow => ({
  id,
  label: id,
  usedPercent,
  remainingPercent: 100 - usedPercent,
  ...plus
})

const marge = (
  fenetres: ModelQuotaWindow[] | undefined,
  refus: Parameters<typeof margesDesComptes>[0]['refus'] = []
): ReturnType<typeof margesDesComptes>[number] =>
  margesDesComptes(
    { comptes: [compte('claude', 'A', undefined, fenetres && { fenetres })], refus },
    MAINTENANT
  )[0]

describe('margesDesComptes', () => {
  it('rend le restant des deux fenêtres, et un compte non mesuré sans chiffre inventé', () => {
    expect(marge([fenetre('five-hour', 63), fenetre('seven-day', 18)])).toEqual({
      fournisseur: 'claude',
      compte: 'A',
      nom: 'A@exemple.fr',
      cinqHeures: 37,
      septJours: 82
    })
    expect(marge(undefined)).toEqual({ fournisseur: 'claude', compte: 'A', nom: 'A@exemple.fr' })
  })

  it('juste sous le seuil : libre ; au seuil : presque vide ; à 100 % : vide', () => {
    expect(marge([fenetre('five-hour', 94, { resetsAt: A_14H })]).vide).toBeUndefined()
    expect(marge([fenetre('five-hour', 95, { resetsAt: A_14H })]).vide).toEqual({
      presque: true,
      jusqua: A_14H
    })
    expect(marge([fenetre('five-hour', 100, { resetsAt: A_14H })]).vide).toEqual({
      presque: false,
      jusqua: A_14H
    })
  })

  it('deux fenêtres pleines : la date est celle de la dernière levée, sinon aucune', () => {
    const cinqHeures = fenetre('five-hour', 100, { resetsAt: A_14H })
    expect(
      marge([cinqHeures, fenetre('seven-day', 100, { resetsAt: VENDREDI })]).vide?.jusqua
    ).toBe(VENDREDI)
    expect(marge([cinqHeures, fenetre('seven-day', 100)]).vide).toEqual({ presque: false })
  })

  it('un refus reçu vide le compte, même sans mesure, jusqu’à l’heure qu’il annonce', () => {
    const refus = (murJusqua: number | 'inconnu', id = 'A'): [ReturnType<typeof compte>] => [
      compte('claude', id, undefined, { murJusqua })
    ]
    expect(marge(undefined, refus(Date.parse(A_14H))).vide).toEqual({
      presque: false,
      jusqua: A_14H
    })
    expect(marge(undefined, refus('inconnu')).vide).toEqual({ presque: false })
    expect(marge(undefined, refus('inconnu', 'B')).vide).toBeUndefined()
  })

  it('la limite d’un seul modèle, ou une consommation sans plafond, ne vide pas le compte', () => {
    const lu = marge([
      fenetre('five-hour', 10),
      fenetre('seven-day', 100, { modelFamily: 'Opus' }),
      fenetre('seven-day', 100, { limitKnown: false })
    ])
    expect(lu).toMatchObject({ cinqHeures: 90 })
    expect(lu.septJours).toBeUndefined()
    expect(lu.vide).toBeUndefined()
  })

  it('marque le seul compte qui a pris le relais, fournisseur compris', () => {
    const marges = margesDesComptes(
      {
        comptes: [compte('claude', 'default', 99), compte('codex', 'default', 10)],
        refus: [],
        relais: { fournisseur: 'codex', compte: 'default' }
      },
      MAINTENANT
    )
    expect(marges.map(({ relais }) => relais)).toEqual([undefined, true])
  })
})
