import { describe, expect, it } from 'vitest'
import { formatCostCoverage, formatUsd } from './cost-estimate'

describe('les montants et les volumes affichés, aux bornes', () => {
  it.each([
    [1, '1 tokens'],
    [999, '999 tokens'],
    [1_000, '1k tokens'],
    [999_000, '999k tokens'],
    [1_000_000, '1.0M tokens'],
    [2_500_000, '2.5M tokens']
  ])('%i tokens sans tarif connu s’affichent « %s »', (tokens, attendu) => {
    expect(formatCostCoverage({ tokens, unpricedCalls: 0, subscription: false })).toBe(
      `${attendu} · tarif non exposé`
    )
    expect(formatCostCoverage({ tokens, unpricedCalls: 0, subscription: true })).toBe(
      `${attendu} · inclus (abo)`
    )
  })

  it('zéro token ne s’affiche pas, avec ou sans abonnement', () => {
    const rien = { tokens: 0, unpricedCalls: 0 }
    expect(formatCostCoverage({ ...rien, subscription: false })).toBe('coût non exposé')
    expect(formatCostCoverage({ ...rien, subscription: true })).toBe('inclus (abo)')
  })

  it.each([
    [0, '0 $'],
    [0.009, '0,009 $'],
    [0.01, '0,01 $'],
    [-0.004, '-0,004 $'],
    [Number.NaN, '—']
  ])('%d $ s’affiche « %s »', (montant, attendu) => {
    expect(formatUsd(montant)).toBe(attendu)
  })
})
