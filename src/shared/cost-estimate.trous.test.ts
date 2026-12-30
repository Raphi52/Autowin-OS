import { describe, expect, it } from 'vitest'
import {
  estimateCostUsd,
  estimerAuTarifAppris,
  formatCostCoverage,
  formatCostEquivalent,
  formatUsd,
  resolveCostCoverage,
  sousLePalierLong,
  splitInputTokens,
  tokensPonderes
} from './cost-estimate'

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

describe('compter les tokens : la moindre unité compte, le négatif et l’absent jamais', () => {
  it('découpe l’entrée en neuf, écrit et relu, sans dépasser le total', () => {
    const lire = (inputTokens: number, cacheCreationTokens?: number, cacheReadTokens?: number) =>
      splitInputTokens({ inputTokens, outputTokens: 0, cacheCreationTokens, cacheReadTokens })
    expect(lire(10, 3, 5)).toEqual({ fresh: 2, cacheWrite: 3, cacheRead: 5 })
    expect(lire(10, 8, 5)).toEqual({ fresh: 0, cacheWrite: 8, cacheRead: 2 })
    expect(lire(1)).toEqual({ fresh: 1, cacheWrite: 0, cacheRead: 0 })
    expect(lire(-4, Number.NaN, 2)).toEqual({ fresh: 0, cacheWrite: 0, cacheRead: 0 })
  })

  const sol = (inputTokens: number, outputTokens: number, champs: object = {}) => ({
    provider: 'codex',
    model: 'gpt-sol',
    inputTokens,
    outputTokens,
    ...champs
  })
  it('un prix connu : entrée 5, sortie 30, cache relu au dixième, cache écrit majoré', () => {
    const M = 1_000_000
    expect(estimateCostUsd(sol(M, 0))).toBeCloseTo(5)
    expect(estimateCostUsd(sol(0, M))).toBeCloseTo(30)
    expect(estimateCostUsd(sol(M, 0, { cacheReadTokens: M }))).toBeCloseTo(0.5)
    expect(estimateCostUsd(sol(M, 0, { cacheCreationTokens: M }))).toBeCloseTo(6.25)
    expect(
      estimateCostUsd(sol(M, 0, { cacheCreationTokens: M, cacheCreation1hTokens: M }))
    ).toBeCloseTo(10)
    expect(estimateCostUsd(sol(0, 0))).toBeUndefined()
    expect(estimateCostUsd({ inputTokens: 1, outputTokens: 1 })).toBeUndefined()
  })

  it('tarif appris : nul, négatif ou sans token, aucune estimation', () => {
    const inconnu = { inputTokens: 10, outputTokens: 2 }
    expect(tokensPonderes(inconnu)).toBe(20)
    expect(estimerAuTarifAppris(inconnu, 0.5)).toBe(10)
    for (const taux of [0, -1, Number.NaN, Infinity])
      expect(estimerAuTarifAppris(inconnu, taux)).toBeUndefined()
    expect(estimerAuTarifAppris({ inputTokens: 0, outputTokens: 0 }, 0.5)).toBeUndefined()
    expect(sousLePalierLong(inconnu)).toBe(true)
  })

  it('un montant connu, même nul, écarte l’estimation ; le total donné prime sur la somme', () => {
    expect(
      resolveCostCoverage({ ...sol(3, 4), knownCostUsd: 0, unpricedCalls: 1.9 })
    ).toMatchObject({ knownUsd: 0, unpricedCalls: 1, tokens: 7 })
    const estime = resolveCostCoverage({ ...sol(3, 4), knownCostUsd: null, totalTokens: 9 })
    expect(estime.tokens).toBe(9)
    expect(estime).not.toHaveProperty('knownUsd')
    expect(estime.estimatedUsd).toBeGreaterThan(0)
  })

  it('accorde les appels non chiffrés et sépare connu, estimé et abonnement', () => {
    const base = { tokens: 0, unpricedCalls: 1, subscription: false }
    expect(formatCostCoverage({ ...base, knownUsd: 2 })).toBe('2,00 $ connus · 1 appel non chiffré')
    expect(formatCostCoverage({ ...base, knownUsd: 2, unpricedCalls: 0 })).toBe('2,00 $')
    expect(formatCostCoverage({ ...base, estimatedUsd: 2, unpricedCalls: 2 })).toBe(
      '≈ 2,00 $ estimés · 2 appels non chiffrés'
    )
    expect(formatCostCoverage({ ...base, subscription: true })).toBe(
      'inclus (abo) · 1 appel non chiffré'
    )
    const abo = { ...base, subscription: true }
    expect(formatCostEquivalent({ ...abo, estimatedUsd: 3 })).toBe("≈ 3,00 $ si facturé à l'usage")
    expect(formatCostEquivalent({ ...base, estimatedUsd: 3 })).toBeUndefined()
    expect(formatCostEquivalent(abo)).toBeUndefined()
  })
})
