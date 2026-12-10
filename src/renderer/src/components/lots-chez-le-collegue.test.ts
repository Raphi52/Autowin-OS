import { describe, expect, it } from 'vitest'
import type { FilDeLIndex } from '../../../shared/fils-partages'
import {
  lignesDuCollegue,
  lotsDesChefs,
  planDuFilDuCollegue,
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
    const duChef = planDuFilDuCollegue(FILS, 'chef')
    expect(duChef?.chef.conversationId).toBe('chef')
    expect(duChef?.lots).toHaveLength(3)
    expect(planDuFilDuCollegue(FILS, 'lot-2')?.chef.conversationId).toBe('chef')
    expect(planDuFilDuCollegue(FILS, 'seul')).toBeNull()
    expect(planDuFilDuCollegue(FILS, 'orphelin')).toBeNull()
    expect(planDuFilDuCollegue(FILS, null)).toBeNull()
  })

  it('le total du plan est le plus grand connu : un lot créé avant que le plan grandisse en garde un plus petit', () => {
    const grandi = [
      fil('chef'),
      { ...fil('lot-1', { chef: 'chef', rang: 1 }), lot: { chef: 'chef', rang: 1, total: 17 } },
      { ...fil('lot-24', { chef: 'chef', rang: 24 }), lot: { chef: 'chef', rang: 24, total: 48 } }
    ]
    expect(planDuFilDuCollegue(grandi, 'chef')?.total).toBe(48)
    expect(planDuFilDuCollegue(FILS, 'chef')?.total).toBe(3)
  })
})
