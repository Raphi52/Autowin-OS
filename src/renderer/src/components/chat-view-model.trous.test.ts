import { describe, expect, it } from 'vitest'
import { turnCostEq } from './chat-view-model'

/** Un fournisseur ne rend pas toujours les deux compteurs : celui qui manque vaut zéro. */
describe('turnCostEq — compteur absent', () => {
  it.each([
    [{ inputTokens: 3000 }, 3000],
    [{ outputTokens: 500 }, 2500],
    [{}, 0],
    [null, 0]
  ])('%j → %i', (usage, attendu) => {
    expect(turnCostEq(usage)).toBe(attendu)
  })
})
