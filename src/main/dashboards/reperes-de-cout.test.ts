import { describe, expect, it } from 'vitest'
import { CostAggregator } from './cost'
import { ReperesDeCoutEnCours } from './reperes-de-cout'

const ligne = (
  conversationId: string,
  turnId: string,
  role: string,
  costUsd: number
): Parameters<ReperesDeCoutEnCours['ajouter']>[0] => ({
  provider: 'claude',
  role,
  conversationId,
  turnId,
  costUsd,
  inputTokens: 0,
  outputTokens: 0
})

describe('repères de coût servis à chaque tour', () => {
  it('dit ce que le fil a coûté, exécutions comprises, et compte ses tours de chat une fois', () => {
    const r = new ReperesDeCoutEnCours()
    r.ajouter(ligne('conv-1', 't1', 'supervisor', 0.5))
    r.ajouter(ligne('conv-1', 't1', 'supervisor', 0.25))
    r.ajouter(ligne('conv-1', 't1', 'subagent', 30))
    r.ajouter(ligne('conv-1', 't1', 'judge', 4))
    r.ajouter(ligne('conv-2', 'x', 'subagent', 999))
    expect(r.reperes('conv-1').ceFil).toEqual({
      depenseUsd: 35,
      dontExecutionsUsd: 34,
      toursDeChat: 1
    })
    expect(r.reperes('conv-3').ceFil).toBeUndefined()
  })

  it('ne donne aucun prix prévu, même avec beaucoup de mesures', () => {
    const r = new ReperesDeCoutEnCours()
    for (let i = 1; i <= 10; i++) {
      r.ajouter(ligne(`conv-${i}`, 't', 'subagent', i))
      r.ajouter(ligne(`conv-${i}`, 't2', 'supervisor', 0.4))
    }
    expect(Object.keys(r.reperes('conv-1')).sort()).toEqual(['ceFil', 'legende'])
  })

  it('le registre des coûts les tient à jour à chaque ligne, sans relire le fichier', () => {
    const cost = new CostAggregator()
    cost.add(ligne('conv-7', 't1', 'supervisor', 0.3))
    expect(cost.reperesDeCout('conv-7').ceFil?.depenseUsd).toBe(0.3)
    cost.add(ligne('conv-7', 't1', 'subagent', 12))
    expect(cost.reperesDeCout('conv-7').ceFil).toEqual({
      depenseUsd: 12,
      dontExecutionsUsd: 12,
      toursDeChat: 1
    })
  })

  it('rend la dépense brute d’un fil aux plans de lots, non arrondie, et rien pour un fil inconnu', () => {
    const r = new ReperesDeCoutEnCours()
    r.ajouter(ligne('conv-lot', 't1', 'supervisor', 0.333))
    r.ajouter(ligne('conv-lot', 't1', 'subagent', 89.4))
    expect(r.depenseDuFil('conv-lot')).toBeCloseTo(89.733, 3)
    expect(r.depenseDuFil('conv-inconnu')).toBeUndefined()
  })
})
