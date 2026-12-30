import { describe, expect, it } from 'vitest'
import {
  deciderRepriseSurcharge,
  estReponseDeSurcharge,
  estSurchargeFournisseur,
  libelleRenoncement,
  libelleReprise
} from './reprise-surcharge'

describe('une surcharge du fournisseur : textes absents, longueur, accords', () => {
  it('un texte absent ou vide n’est jamais une surcharge', () => {
    for (const texte of [undefined, null, '', '  ']) {
      expect(estSurchargeFournisseur(texte)).toBe(false)
      expect(estReponseDeSurcharge(texte)).toBe(false)
    }
  })

  it('une réponse d’erreur brute fait 400 caractères au plus', () => {
    const de = (longueur: number): string => 'API Error: overloaded '.padEnd(longueur, 'x')
    expect(estReponseDeSurcharge(de(400))).toBe(true)
    expect(estReponseDeSurcharge(de(401))).toBe(false)
    expect(estReponseDeSurcharge('Le serveur était overloaded hier.')).toBe(false)
  })

  it('au singulier pour une reprise, au pluriel pour deux', () => {
    expect(libelleRenoncement(1)).toMatch(/ : 1 reprise automatique ont/)
    expect(libelleRenoncement(2)).toMatch(/ : 2 reprises automatiques ont/)
    expect(libelleReprise(2)).toBe('Reprise 2/3 après surcharge du modèle.')
  })

  const tour = { ok: false, cancelled: false, erreur: 'overloaded_error' }
  it('trois reprises, de plus en plus espacées, puis l’abandon', () => {
    const essais = [0, 1, 2, 3].map((tentativesDejaFaites) =>
      deciderRepriseSurcharge({ ...tour, tentativesDejaFaites })
    )
    expect(essais).toEqual([
      { action: 'forker-et-reprendre', tentative: 1, attenteMs: 30_000 },
      { action: 'forker-et-reprendre', tentative: 2, attenteMs: 60_000 },
      { action: 'forker-et-reprendre', tentative: 3, attenteMs: 120_000 },
      { action: 'renoncer', raison: 'plafond-atteint' }
    ])
    expect(deciderRepriseSurcharge({ ...tour, tentativesDejaFaites: 3, max: 5 })).toMatchObject({
      tentative: 4,
      attenteMs: 120_000
    })
    expect(deciderRepriseSurcharge({ ...tour, tentativesDejaFaites: -2 })).toMatchObject({
      tentative: 1
    })
  })

  it('succès, arrêt et autre erreur ne reprennent pas ; une surcharge rendue comme réponse, si', () => {
    const decide = (champs: object): unknown =>
      deciderRepriseSurcharge({ ...tour, tentativesDejaFaites: 0, ...champs })
    const renonce = (raison: string): object => ({ action: 'renoncer', raison })
    expect(decide({ ok: true, texteRendu: 'Voilà.' })).toEqual(renonce('succes'))
    expect(decide({ cancelled: true })).toEqual(renonce('annule'))
    expect(decide({ ok: true, cancelled: true })).toEqual(renonce('annule'))
    expect(decide({ erreur: 'fichier absent' })).toEqual(renonce('pas-une-surcharge'))
    expect(decide({ ok: true, texteRendu: 'API Error: 529 overloaded' })).toMatchObject({
      action: 'forker-et-reprendre'
    })
  })
})
