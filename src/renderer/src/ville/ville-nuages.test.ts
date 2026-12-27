import { describe, expect, it } from 'vitest'
import { former, quartierPrincipal } from './ville-nuages'

describe('les nuages', () => {
  it('une demande monte sur le nuage du quartier où elle a le plus écrit', () => {
    const quartierDe = new Map([
      ['ecrans/a.ts', 0],
      ['modele/b.ts', 3],
      ['modele/c.ts', 3]
    ])
    const principal = (fichiers: [string, number[] | null][]): number | null =>
      quartierPrincipal(new Map(fichiers), quartierDe)
    expect(
      principal([
        ['ecrans/a.ts', [40, 2]],
        ['modele/b.ts', [30]],
        ['modele/c.ts', [30]]
      ])
    ).toBe(3)
    // Nul ne sait combien de lignes : elle a quand même son quartier.
    expect(principal([['modele/b.ts', null]])).toBe(3)
    expect(principal([['ailleurs.ts', [5]]])).toBeNull()
    expect(principal([])).toBeNull()
  })

  it('de un à deux cents, chaque animal a sa place, sans se marcher dessus', () => {
    for (const n of [1, 2, 6, 25, 80, 240]) {
      const { places, taille, large } = former(n)
      expect(places).toHaveLength(n)
      const pres = places.flatMap((p, i) =>
        places.slice(i + 1).map((q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z))
      )
      expect(Math.min(9, ...pres)).toBeGreaterThan(0.6 * taille)
      expect(Math.max(...places.map((p) => Math.abs(p.x)))).toBeLessThan(large)
    }
  })
})
