import { describe, expect, it } from 'vitest'
import { lireBrancheDuLot } from './branche-de-lot'

describe('lireBrancheDuLot : la longueur d’un nom de branche', () => {
  it.each(['branche', 'base'] as const)('%s : 200 caractères acceptés, 201 refusés', (champ) => {
    const lire = (n: number): ReturnType<typeof lireBrancheDuLot> =>
      lireBrancheDuLot({ branche: 'feature/a', base: 'dev', [champ]: 'a'.repeat(n) }, 4)
    expect(lire(200)).toMatchObject({ ok: true, [champ]: 'a'.repeat(200) })
    const refus = lire(201)
    expect(refus.ok).toBe(false)
    if (!refus.ok) expect(refus.erreur).toContain(`lot 4 : ${champ} «`)
  })
})
