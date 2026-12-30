import { describe, expect, it } from 'vitest'
import {
  callsLabel,
  costRowLabel,
  formatDuration,
  formatUsd,
  sharePercent,
  spendingRows,
  summarizeConversationCost,
  timeSharePercent,
  type CostRow
} from './conversation-cost'

const ligne = (plus: Partial<CostRow> = {}): CostRow => ({
  key: 'agent',
  calls: 1,
  costUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheHitRatio: 0,
  unpricedCalls: 0,
  ...plus
})

describe('résumé d’un fil — tarif retrouvé', () => {
  const sansPrix = {
    unpricedCalls: 1,
    inputTokens: 1_000_000,
    outputTokens: 1_000,
    model: 'claude-sonnet-4-5',
    provider: 'claude'
  }

  it('un seul modèle : le montant s’estime ; deux modèles ou deux services : il ne s’invente pas', () => {
    const un = summarizeConversationCost([ligne(sansPrix), ligne(sansPrix)])
    expect(un.coverage.estimatedUsd).toBeGreaterThan(0)
    const deuxModeles = [ligne(sansPrix), ligne({ ...sansPrix, model: 'claude-haiku-4-5' })]
    expect(summarizeConversationCost(deuxModeles).coverage.estimatedUsd).toBeUndefined()
    expect(summarizeConversationCost(deuxModeles).label).toBe(
      costRowLabel({ costUsd: 0, unpricedCalls: 2 })
    )
  })
})

describe('résumé d’un fil — lignes abîmées et bornes', () => {
  it('une ligne négative est écartée en entier, une valeur illisible vaut zéro', () => {
    const r = summarizeConversationCost([
      ligne({ costUsd: -1, calls: 9, durationMs: 9 }),
      ligne({ costUsd: Number.NaN, calls: 'x' as never, durationMs: 5 }),
      ligne({ key: 'juge', costUsd: 2, calls: 3 })
    ])
    expect(r).toMatchObject({ totalUsd: 2, calls: 3, durationMs: 5, topKey: 'juge' })
  })

  it('à dépense égale, le premier poste reste le plus cher ; sans dépense, aucun', () => {
    const r = [ligne({ key: 'a', costUsd: 1 }), ligne({ key: 'b', costUsd: 1 })]
    expect(summarizeConversationCost(r).topKey).toBe('a')
    expect(summarizeConversationCost([ligne()])).not.toHaveProperty('topKey')
    expect(summarizeConversationCost([])).toMatchObject({ totalUsd: 0, cacheHitRatio: 0 })
  })

  it('le contexte réécrit s’alerte dès 20 000, et seulement au-delà de 70 % de neuf', () => {
    const alerte = (inputTokens: number, cacheReadTokens: number, ecrits = 0): boolean =>
      summarizeConversationCost([
        ligne({ inputTokens, cacheReadTokens, cacheCreationTokens: ecrits })
      ]).rewritingContext
    expect(alerte(20_000, 0)).toBe(true)
    expect(alerte(19_999, 0)).toBe(false)
    expect(alerte(100_000, 40_000)).toBe(false)
    expect(alerte(100_000, 20_000)).toBe(true)
    expect(alerte(100_000, 0, 40_000)).toBe(false)
  })

  it('la part relue du cache se pondère par le volume et ne dépasse pas tout', () => {
    const r = summarizeConversationCost([
      ligne({ inputTokens: 900, cacheReadTokens: 0 }),
      ligne({ inputTokens: 100, cacheReadTokens: 100, cacheCreationTokens: 7 })
    ])
    expect(r.cacheHitRatio).toBeCloseTo(0.1)
    expect(r.cacheWriteTokens).toBe(7)
    expect(
      summarizeConversationCost([ligne({ inputTokens: 10, cacheReadTokens: 50 })]).cacheHitRatio
    ).toBe(1)
  })
})

describe('libellé d’une dépense', () => {
  it('montant connu, estimé, et ce qui reste sans chiffre', () => {
    expect(costRowLabel({ costUsd: 7, unpricedCalls: 0 })).toBe(formatUsd(7))
    const tout = costRowLabel({
      costUsd: 7,
      unpricedCalls: 3,
      estimatedCalls: 1,
      estimatedUsd: 8
    })
    expect(tout).toContain(`${formatUsd(7)} + `)
    expect(tout).toContain(formatUsd(8))
    expect(tout).toContain(' · 2 ')
    expect(costRowLabel({ costUsd: 0, unpricedCalls: 0 })).toBe(formatUsd(0))
  })

  it('un seul appel sans chiffre s’accorde au singulier', () => {
    const un = costRowLabel({ costUsd: 0, unpricedCalls: 1 })
    const deux = costRowLabel({ costUsd: 0, unpricedCalls: 2 })
    expect(un).toContain('1 ')
    expect(deux.replace('2', '1')).not.toBe(un)
    expect(callsLabel(2).replace('2', '1')).not.toBe(callsLabel(1))
    expect(callsLabel(0).replace('0', '1')).toBe(callsLabel(1))
  })
})

describe('lignes de dépense, parts et durées', () => {
  it('garde ce qui a coûté ou reste sans prix, du plus cher au moins cher', () => {
    const lignes = [
      ligne({ key: 'rien' }),
      ligne({ key: 'x1', unpricedCalls: 1 }),
      ligne({ key: 'x3', unpricedCalls: 3 }),
      ligne({ key: 'un', costUsd: 1 }),
      ligne({ key: 'deux', costUsd: 2 })
    ]
    expect(spendingRows(lignes).map((l) => l.key)).toEqual(['deux', 'un', 'x3', 'x1'])
  })

  it('part d’argent et part de temps, nulles sans total', () => {
    expect(sharePercent(ligne({ costUsd: 1 }), 3)).toBe(33)
    expect(sharePercent(ligne({ costUsd: 1 }), 0)).toBe(0)
    expect(timeSharePercent(ligne({ durationMs: 1 }), 4)).toBe(25)
    expect(timeSharePercent(ligne({ durationMs: 1 }), 0)).toBe(0)
    expect(timeSharePercent(ligne(), 4)).toBe(0)
  })

  it('la durée change d’unité à la borne exacte', () => {
    expect(formatDuration(0)).toBeUndefined()
    expect(formatDuration(Number.NaN)).toBeUndefined()
    expect(formatDuration(999)).toBe('999 ms')
    expect(formatDuration(1000)).toMatch(/^1[,.]0 s$/)
    expect(formatDuration(60_000)).toBe('1 min')
    expect(formatDuration(61_000)).toBe('1 min 1 s')
    expect(formatDuration(59 * 60_000)).toBe('59 min')
    expect(formatDuration(65 * 60_000)).toBe('1 h 05')
  })
})
