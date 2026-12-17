import { describe, expect, it } from 'vitest'
import type { ConversationLike } from './conversation-groups'
import {
  dateDeLigne,
  groupeDeLEtat,
  grouperParEtat,
  grouperParJour,
  lireVueDesFils,
  type GroupeDEtat
} from './vue-des-fils'

type Fil = ConversationLike & { date: number; etat?: GroupeDEtat }
const fil = (id: string, date: number, etat?: GroupeDEtat, autoKaizen?: boolean): Fil => ({
  id,
  date,
  ...(etat ? { etat } : {}),
  ...(autoKaizen ? { autoKaizen: {} } : {})
})
/** Jeudi 17 décembre 2026, 10 h, heure du poste. */
const MAINTENANT = new Date(2026, 11, 17, 10, 0).getTime()
const le = (jour: number, heure = 9, mois = 11, annee = 2026): number =>
  new Date(annee, mois, jour, heure, 5).getTime()
const lus = (groupes: Array<{ label: string; items: Fil[] }>): Array<[string, string[]]> =>
  groupes.map((g) => [g.label, g.items.map((f) => f.id)])

describe('la vue choisie', () => {
  it('reprend un choix connu, sinon la vue par état', () => {
    expect(lireVueDesFils('jour')).toBe('jour')
    expect(lireVueDesFils('projet')).toBe('projet')
    expect(lireVueDesFils(null)).toBe('etat')
    expect(lireVueDesFils('sept-touches')).toBe('etat')
  })
})

describe('par état', () => {
  const par = (fils: Fil[]): Array<[string, string[]]> =>
    lus(grouperParEtat(fils, (f) => f.etat ?? 'a-jour', 'fr'))

  it('met ce qui attend en tête, garde l’ordre reçu et tait les groupes vides', () => {
    expect(
      par([
        fil('lu', 5, 'a-jour'),
        fil('tourne', 4, 'cours'),
        fil('fini', 3, 'non-lu'),
        fil('demande', 2, 'question'),
        fil('lu-avant', 1, 'a-jour')
      ])
    ).toEqual([
      ['Ta réponse attendue', ['demande']],
      ['En cours', ['tourne']],
      ['Terminé, non lu', ['fini']],
      ['À jour', ['lu', 'lu-avant']]
    ])
  })

  it('range erreur, interruption, arrêt et sans réponse sous « À reprendre », jamais « À jour »', () => {
    for (const etat of ['failed', 'interrupted', 'cancelled', 'waiting'] as const)
      expect(groupeDeLEtat(etat)).toBe('reprendre')
    expect(par([fil('rate', 1, 'reprendre')])).toEqual([['À reprendre', ['rate']]])
  })

  it('laisse les analyses automatiques à part, en dernier', () => {
    expect(par([fil('auto', 9, 'question', true), fil('lu', 1, 'a-jour')])).toEqual([
      ['À jour', ['lu']],
      ['Auto-kaizen', ['auto']]
    ])
  })
})

describe('par jour', () => {
  const par = (fils: Fil[], langue: 'fr' | 'en' = 'fr'): Array<[string, string[]]> =>
    lus(grouperParJour(fils, (f) => f.date, MAINTENANT, langue))

  it('nomme aujourd’hui, hier, les jours de la semaine, puis les mois', () => {
    expect(
      par([
        fil('nov', le(3, 9, 10)),
        fil('hier-soir', le(16, 23)),
        fil('ce-matin', le(17, 0)),
        fil('vendredi', le(11)),
        fil('jeudi-d-avant', le(10)),
        fil('an-dernier', le(20, 9, 11, 2025))
      ])
    ).toEqual([
      ['Aujourd’hui', ['ce-matin']],
      ['Hier', ['hier-soir']],
      ['Vendredi', ['vendredi']],
      ['Décembre', ['jeudi-d-avant']],
      ['Novembre', ['nov']],
      ['Décembre 2025', ['an-dernier']]
    ])
    expect(par([fil('a', le(16)), fil('b', le(15))], 'en')).toEqual([
      ['Yesterday', ['a']],
      ['Tuesday', ['b']]
    ])
  })

  it('trie par date même si la liste reçue ne l’est pas, et garde une date inconnue en dernier', () => {
    expect(par([fil('sans', 0), fil('tot', le(17, 7)), fil('tard', le(17, 9))])).toEqual([
      ['Aujourd’hui', ['tard', 'tot']],
      ['Divers', ['sans']]
    ])
  })
})

describe('la date d’une ligne', () => {
  const age = (date: number): string => dateDeLigne(date, 'etat', MAINTENANT, 'fr')
  const MIN = 60_000

  it('donne l’ancienneté en un chiffre par état et par projet', () => {
    expect(age(MAINTENANT)).toBe('0 min')
    expect(age(MAINTENANT + 5 * MIN)).toBe('0 min')
    expect(age(MAINTENANT - 59 * MIN)).toBe('59 min')
    expect(age(MAINTENANT - 60 * MIN)).toBe('1 h')
    expect(age(MAINTENANT - 24 * 60 * MIN)).toBe('1 j')
    expect(age(MAINTENANT - 40 * 24 * 60 * MIN)).toBe('1 mois')
    expect(age(0)).toBe('')
  })

  it('donne l’heure par jour, puis la date une fois la semaine passée', () => {
    expect(dateDeLigne(le(17), 'jour', MAINTENANT, 'fr')).toBe('09:05')
    expect(dateDeLigne(le(11), 'jour', MAINTENANT, 'fr')).toBe('09:05')
    expect(dateDeLigne(le(8), 'jour', MAINTENANT, 'fr')).toBe('8 déc.')
  })
})
