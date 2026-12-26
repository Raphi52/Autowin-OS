import { describe, expect, it } from 'vitest'
import {
  classerParagraphes,
  composerLaConsigne,
  lirePlancher,
  messageDeRefus,
  partiesTropLourdes,
  peserParties
} from './consigne-servie.mjs'

describe('consigne servie — le plafond ne fait que baisser', () => {
  it('la consigne du dépôt tient sous le plafond de chacune de ses parties', () => {
    const fautes = partiesTropLourdes(composerLaConsigne().parties, lirePlancher())
    expect(fautes, messageDeRefus(fautes)).toEqual([])
  })

  it('un octet de trop est refusé, au plafond exact c’est accepté', () => {
    const { parties } = composerLaConsigne()
    const plafond = peserParties(parties)
    expect(partiesTropLourdes(parties, plafond)).toEqual([])
    const grossie = { ...parties, constitution: `${parties.constitution}x` }
    const fautes = partiesTropLourdes(grossie, plafond)
    expect(fautes.map((f) => f.chemin)).toEqual(['constitution'])
    expect(messageDeRefus(fautes)).toContain('ne relève pas le plafond')
  })

  it('une règle ajoutée à la consigne RÉELLE dépasse le plafond enregistré', () => {
    const { parties } = composerLaConsigne()
    const plancher = lirePlancher()
    for (const partie of Object.keys(plancher)) {
      const grossie = { ...parties, [partie]: parties[partie] + '\nRÈGLE NEUVE : '.repeat(40) }
      expect(partiesTropLourdes(grossie, plancher).map((f) => f.chemin)).toEqual([partie])
    }
  })

  it('un outil de plus au catalogue n’est pas une règle de plus : accepté', () => {
    const { parties } = composerLaConsigne()
    const plafond = peserParties(parties)
    expect(partiesTropLourdes({ ...parties, outils: `${parties.outils}, neuf` }, plafond)).toEqual(
      []
    )
  })
})

describe('consigne servie — classement des paragraphes', () => {
  const REGLE = 'Une question ouverte appelle plusieurs options chiffrées, jamais un renvoi.'
  const parties = {
    constitution: `9. Agis seulement sur la cible nommée par la personne, sans rien renommer autour.\n${REGLE}`,
    style:
      'Réponds court.\nQuestion ouverte : donne des options chiffrées, plusieurs, et aucun renvoi vers la personne.'
  }
  const reflexes = [
    {
      numero: 9,
      controles: [{ symbole: 'ciblesNommees' }],
      jugement: 'la cible est-elle la bonne ?'
    }
  ]

  it('range du plus lourd au plus léger', () => {
    const poids = classerParagraphes({ parties }).map((p) => p.octets)
    expect(poids).toHaveLength(4)
    expect(poids).toEqual([...poids].sort((a, b) => b - a))
  })

  it('signale une règle redite en d’autres mots, et laisse les autres tranquilles', () => {
    const redits = classerParagraphes({ parties }).filter((p) => p.redites.length)
    expect(redits.some((p) => p.redites.some((r) => r.phrase === REGLE))).toBe(true)
    expect(redits.some((p) => p.debut.startsWith('9. Agis'))).toBe(false)
  })

  it('nomme le contrôle du code qui tient un réflexe, et ce qui reste à juger', () => {
    const classes = classerParagraphes({ parties, reflexes })
    const neuf = classes.find((p) => p.debut.startsWith('9. Agis'))
    expect(neuf.controles).toEqual(['ciblesNommees'])
    expect(neuf.resteAJuger).toEqual(['la cible est-elle la bonne ?'])
    expect(classes.filter((p) => p.controles.length)).toHaveLength(1)
  })

  it('sur la vraie consigne : trouve des contrôles et des redites', () => {
    const classes = classerParagraphes(composerLaConsigne())
    expect(classes.filter((p) => p.controles.length).length).toBeGreaterThan(10)
    expect(classes.some((p) => p.redites.length)).toBe(true)
  })
})
