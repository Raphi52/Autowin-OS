import { describe, expect, it } from 'vitest'
import {
  coupuresParLimiteDeModele,
  estMurDeQuota,
  estUneRepriseApresQuota,
  instantDeRetourAnnonce,
  MARQUE_REPRISE_APRES_QUOTA,
  modeleDeLaLimite,
  tourDuFil
} from './reprise-quota'

/** Une heure de retour déjà atteinte ne se rend jamais : la reprise partirait aussitôt, dans le vide. */
describe('instantDeRetourAnnonce : à la seconde près', () => {
  const lire = (texte: string, quand: string): string | undefined => {
    const instant = instantDeRetourAnnonce(texte, new Date(quand))
    return instant === undefined ? undefined : new Date(instant).toISOString()
  }

  it('heure du jour : atteinte, elle désigne le lendemain ; une seconde avant, elle tient', () => {
    const texte = "You've hit your limit · resets 6pm (Europe/Paris)"
    expect(lire(texte, '2026-11-01T17:00:00Z')).toBe('2026-11-02T17:00:00.000Z')
    expect(lire(texte, '2026-11-01T16:59:59Z')).toBe('2026-11-01T17:00:00.000Z')
  })

  it('date écrite : atteinte, elle n’annonce plus rien ; une seconde avant, elle tient', () => {
    const texte = "You've hit your weekly limit · resets Nov 3, 2am (Europe/Paris)"
    expect(lire(texte, '2026-11-03T01:00:00Z')).toBeUndefined()
    expect(lire(texte, '2026-11-03T00:59:59Z')).toBe('2026-11-03T01:00:00.000Z')
  })

  it('date écrite : 31 jours d’attente au plus', () => {
    const texte = 'limit · resets Dec 2, 2am (Europe/Paris)'
    expect(lire(texte, '2026-11-01T01:00:00Z')).toBe('2026-12-02T01:00:00.000Z')
    expect(lire(texte, '2026-11-01T00:59:59Z')).toBeUndefined()
  })

  it('le 31 du mois est une date comme une autre', () => {
    expect(lire('limit · resets Dec 31, 11pm (Europe/Paris)', '2026-12-05T10:00:00Z')).toBe(
      '2026-12-31T22:00:00.000Z'
    )
  })

  it('délai relatif : de une seconde à 31 jours, sinon rien', () => {
    const t = '2026-11-01T10:00:00Z'
    expect(lire('quota reached. Resets in 1s.', t)).toBe('2026-11-01T10:00:01.000Z')
    expect(lire('quota reached. Resets in 31d.', t)).toBe('2026-12-02T10:00:00.000Z')
    expect(lire('quota reached. Resets in 0s.', t)).toBeUndefined()
    expect(lire('quota reached. Resets in 32d.', t)).toBeUndefined()
  })

  it.each([
    ['resets 23:59', '2026-11-01T22:59:00.000Z'],
    ['resets 24:00', undefined],
    ['resets 11:60pm', undefined],
    ['resets 12pm', '2026-11-01T11:00:00.000Z'],
    ['resets 12am', '2026-11-01T23:00:00.000Z'],
    ['resets 1am', '2026-11-02T00:00:00.000Z'],
    ['resets 0am', undefined],
    ['resets 13pm', undefined],
    ['resets Nov 1, 11pm', '2026-11-01T22:00:00.000Z'],
    ['resets Nov 0, 11pm', undefined],
    ['resets Nov 31, 11pm', undefined],
    ['resets Oct 31, 11pm', undefined]
  ])('« %s » lu à 11 h à Paris le 1er novembre', (texte, attendu) => {
    expect(lire(`${texte} (Europe/Paris)`, '2026-11-01T10:00:00Z')).toBe(attendu)
  })
})

describe('textes absents, fuseau illisible, premier message', () => {
  it('un texte absent n’est ni un mur, ni une limite de modèle, ni une reprise, ni une heure', () => {
    for (const texte of [undefined, null, '']) {
      expect(estMurDeQuota(texte)).toBe(false)
      expect(modeleDeLaLimite(texte)).toBeUndefined()
      expect(estUneRepriseApresQuota(texte)).toBe(false)
      expect(instantDeRetourAnnonce(texte)).toBeUndefined()
    }
    expect(estUneRepriseApresQuota(`  ${MARQUE_REPRISE_APRES_QUOTA} suite`)).toBe(true)
  })

  it('un fuseau inconnu n’annonce aucune heure, plutôt qu’une fausse', () => {
    const t = new Date('2026-11-01T10:00:00Z')
    expect(instantDeRetourAnnonce('resets 6pm (Mars/Olympus)', t)).toBeUndefined()
    expect(instantDeRetourAnnonce('resets 6pm (Europe/Paris)', t)).toBeDefined()
    expect(instantDeRetourAnnonce('resets 6pm (Europe/Paris)', new Date(NaN))).toBeUndefined()
  })

  it('« resets in » sans durée lisible retombe sur l’heure écrite plus loin', () => {
    const t = new Date('2026-11-01T10:00:00Z')
    const lu = instantDeRetourAnnonce('resets in a while; resets 6pm (Europe/Paris)', t)
    expect(lu && new Date(lu).toISOString()).toBe('2026-11-01T17:00:00.000Z')
  })

  it('tourDuFil saute les consignes ajoutées en cours de tour, jusqu’au premier message', () => {
    const [premier, consigne, suivant]: { id: number; orientation?: boolean }[] = [
      { id: 1 },
      { id: 2, orientation: true },
      { id: 3 }
    ]
    expect(tourDuFil([premier, consigne])).toBe(premier)
    expect(tourDuFil([premier, suivant])).toBe(suivant)
    expect(tourDuFil([consigne])).toBeUndefined()
  })

  it('les fils coupés se rangent par modèle épuisé ; ni un fil qui tourne, ni un tour réussi', () => {
    const fil = (id: string, modele: string, lastAssistantStatus = 'failed'): never =>
      ({
        id,
        lastAssistantStatus,
        lastAssistantError: `You've reached your ${modele} limit`
      }) as never
    expect(
      coupuresParLimiteDeModele(
        [
          fil('a', 'Fable 5'),
          fil('b', 'Opus'),
          fil('c', 'Fable 5'),
          fil('d', 'Opus', 'completed'),
          fil('e', 'Opus'),
          fil('f', 'weekly')
        ],
        new Set(['e'])
      )
    ).toEqual([
      { modele: 'Fable 5', ids: ['a', 'c'] },
      { modele: 'Opus', ids: ['b'] }
    ])
  })
})
