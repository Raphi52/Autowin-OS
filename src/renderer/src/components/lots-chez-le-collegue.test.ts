import { describe, expect, it } from 'vitest'
import type { EtatDuLotPartage, FilDeLIndex } from '../../../shared/fils-partages'
import {
  lignesDuCollegue,
  lotsDesChefs,
  planDuCollegue,
  signeDuChef,
  titreSansRang
} from './lots-chez-le-collegue'

const fil = (id: string, lot?: { chef: string; rang: number }): FilDeLIndex => ({
  conversationId: id,
  titre: id,
  projet: { cle: 'p', libelle: 'P' },
  derniereActivite: '2026-12-10T10:00:00.000Z',
  nbMessages: 2,
  ...(lot ? { lot: { ...lot, total: 3 } } : {})
})

/** Un chef et ses 3 lots, un fil seul, et le lot d'un chef absent de la liste. */
const FILS = [
  fil('lot-2', { chef: 'chef', rang: 2 }),
  fil('chef'),
  fil('seul'),
  fil('lot-1', { chef: 'chef', rang: 1 }),
  fil('orphelin', { chef: 'parti', rang: 1 }),
  fil('lot-3', { chef: 'chef', rang: 3 })
]

describe('les lots d’un collègue rangés sous leur chef', () => {
  it('sans recherche, un lot dont le chef est là n’a pas de ligne ; l’orphelin garde la sienne', () => {
    expect(lignesDuCollegue(FILS, false).map((f) => f.conversationId)).toEqual([
      'chef',
      'seul',
      'orphelin'
    ])
  })

  it('une recherche montre tout, lots compris', () => {
    expect(lignesDuCollegue(FILS, true)).toHaveLength(FILS.length)
  })

  it('chaque chef présent mène à ses lots, par rang', () => {
    const lots = lotsDesChefs(FILS)
    expect(lots.get('chef')?.map((f) => f.conversationId)).toEqual(['lot-1', 'lot-2', 'lot-3'])
    expect(lots.has('parti')).toBe(false)
  })

  it('le titre d’un lot perd son rang de tête, déjà affiché à côté', () => {
    expect(titreSansRang('Lot 2/3 — Fil d’un collègue ouvert')).toBe('Fil d’un collègue ouvert')
    expect(titreSansRang('Batch 1/6 - Export')).toBe('Export')
    expect(titreSansRang('Export renommé')).toBe('Export renommé')
    expect(titreSansRang('Lot 1/2 — ')).toBe('Lot 1/2 — ')
  })

  it('le chef ouvert, ou un de ses lots, montre le même plan ; un fil seul n’en montre aucun', () => {
    const duChef = planDuCollegue(FILS, 'chef')
    expect(duChef?.plan.chef).toBe('chef')
    expect(duChef?.onglet).toBe('chef')
    expect(duChef?.plan.lots.map((l) => l.fil)).toEqual(['lot-1', 'lot-2', 'lot-3'])
    const duLot = planDuCollegue(FILS, 'lot-2')
    expect(duLot?.plan.chef).toBe('chef')
    expect(duLot?.onglet).toBe(2)
    expect(planDuCollegue(FILS, 'seul')).toBeNull()
    expect(planDuCollegue(FILS, 'orphelin')).toBeNull()
    expect(planDuCollegue(FILS, null)).toBeNull()
  })

  it('le plan a un lot par rang, au plus grand total connu : un rang sans fil reste « à faire »', () => {
    const grandi = [
      fil('chef'),
      { ...fil('lot-1', { chef: 'chef', rang: 1 }), lot: { chef: 'chef', rang: 1, total: 17 } },
      { ...fil('lot-24', { chef: 'chef', rang: 24 }), lot: { chef: 'chef', rang: 24, total: 48 } }
    ]
    const { plan } = planDuCollegue(grandi, 'chef')!
    expect(plan.lots.map((l) => l.rang)).toEqual(Array.from({ length: 48 }, (_, i) => i + 1))
    expect(plan.lots[1]).toMatchObject({ rang: 2, etat: 'a-faire' })
    expect(plan.lots[1].fil).toBeUndefined()
    expect(plan.lots[23].fil).toBe('lot-24')
    expect(planDuCollegue(FILS, 'chef')?.plan.lots).toHaveLength(3)
  })

  it('chaque lot prend l’état que son partage dit, sous le nom du plan, et son titre sans rang', () => {
    const avec = (id: string, rang: number, etat?: EtatDuLotPartage): FilDeLIndex => ({
      ...fil(id),
      titre: `Lot ${rang}/6 — Titre ${rang}`,
      lot: { chef: 'chef', rang, total: 6, ...(etat ? { etat } : {}) }
    })
    const fils = [
      { ...fil('chef'), titre: 'Refonte' },
      avec('l1', 1, 'fini'),
      avec('l2', 2, 'cours'),
      avec('l3', 3, 'question'),
      avec('l4', 4, 'echec'),
      avec('l5', 5, 'arret'),
      avec('l6', 6)
    ]
    const vue = planDuCollegue(fils, 'chef')!
    expect(vue.plan.titre).toBe('Refonte')
    expect(vue.plan.lots.map((l) => l.etat)).toEqual([
      'fait',
      'en-cours',
      'attend-chef',
      'echec',
      'interrompu',
      'a-faire'
    ])
    expect(vue.plan.lots[0].titre).toBe('Titre 1')
    // Le lot qui attend sa réponse : la ligne du plan porte l'animation de question, comme chez moi.
    expect([...vue.questions]).toEqual(['l3'])
  })

  it('le signe d’un chef : un segment par rang du plan, le compte des finis, le premier lot qui attend', () => {
    const avec = (
      id: string,
      rang: number,
      total: number,
      etat?: EtatDuLotPartage
    ): FilDeLIndex => ({
      ...fil(id),
      lot: { chef: 'chef', rang, total, ...(etat ? { etat } : {}) }
    })
    // Un plan de 5 qui a grandi : le lot 1 a noté 3, le lot 4 n'a pas d'état, le 5 n'a pas de fil.
    const lots = [
      avec('lot-1', 1, 3, 'fini'),
      avec('lot-2', 2, 5, 'question'),
      avec('lot-3', 3, 5, 'question'),
      avec('lot-4', 4, 5)
    ]
    expect(signeDuChef(lots)).toEqual({
      segments: ['fini', 'question', 'question', 'afaire', 'afaire'],
      finis: 1,
      total: 5,
      question: { rang: 2, fil: 'lot-2' }
    })
    expect(signeDuChef([avec('lot-1', 1, 1, 'fini')])).toEqual({
      segments: ['fini'],
      finis: 1,
      total: 1
    })
  })
})
