import { describe, expect, it } from 'vitest'
import type { TurnCost } from './cost'
import { ReperesDeCoutEnCours } from './reperes-de-cout'

const ligne = (plus: Partial<TurnCost>): TurnCost =>
  ({ conversationId: 'conv-1', role: 'supervisor', turnId: 't1', costUsd: 1, ...plus }) as TurnCost

const avec = (...lignes: Partial<TurnCost>[]): ReperesDeCoutEnCours => {
  const r = new ReperesDeCoutEnCours()
  for (const l of lignes) r.ajouter(ligne(l))
  return r
}

describe('repères de dépense d’un fil', () => {
  it('arrondit au cent sous dix, à l’unité à partir de dix', () => {
    expect(avec({ costUsd: 9.996 }).reperes('conv-1').ceFil?.depenseUsd).toBe(10)
    expect(avec({ costUsd: 9.876 }).reperes('conv-1').ceFil?.depenseUsd).toBe(9.88)
    expect(avec({ costUsd: 10.4 }).reperes('conv-1').ceFil?.depenseUsd).toBe(10)
    expect(avec({ costUsd: 10.6 }).reperes('conv-1').ceFil?.depenseUsd).toBe(11)
  })

  it.each(['subagent', 'judge', 'orchestrator'])('le rôle %s compte comme exécution', (role) => {
    expect(avec({ role: role as never, costUsd: 2 }).reperes('conv-1').ceFil).toEqual({
      depenseUsd: 2,
      dontExecutionsUsd: 2,
      toursDeChat: 0
    })
  })

  it('un tour de chat sans identifiant ne se compte pas, ni une ligne sans rôle comme exécution', () => {
    expect(
      avec({ turnId: undefined }, { role: undefined }, { turnId: 't2' }, { turnId: 't2' }).reperes(
        'conv-1'
      ).ceFil
    ).toEqual({ depenseUsd: 4, dontExecutionsUsd: 0, toursDeChat: 1 })
  })

  it('un montant absent ou illisible vaut zéro et n’abîme pas le total', () => {
    const r = avec({ costUsd: undefined }, { costUsd: Number.NaN }, { costUsd: 0.5 })
    expect(r.depenseDuFil('conv-1')).toBe(0.5)
    expect(avec({ costUsd: undefined }).depenseDuFil('conv-1')).toBe(0)
  })

  it('une ligne sans fil n’est rangée nulle part ; sans fil demandé, seule la légende sort', () => {
    const r = avec({ conversationId: undefined })
    expect(r.depenseDuFil(undefined as never)).toBeUndefined()
    expect(Object.keys(r.reperes())).toEqual(['legende'])
    expect(Object.keys(r.reperes('inconnu'))).toEqual(['legende'])
  })
})
