import { describe, expect, it } from 'vitest'
import { libelleTravail } from './travail-non-publie'

describe('nommer un travail non publié dans la liste', () => {
  it('montre le chemin complet — dans une liste, on a la place, contrairement au bandeau', () => {
    expect(
      libelleTravail({ agentId: 'x', date: '2026-08-20', fichiers: ['src/main/activity/spool.ts'] })
    ).toBe('src/main/activity/spool.ts')
  })

  it('dit combien de fichiers accompagnent le premier', () => {
    expect(libelleTravail({ agentId: 'x', date: '', fichiers: ['a.ts', 'b.ts', 'c.ts'] })).toBe(
      'a.ts +2 fichiers'
    )
  })

  it('retombe sur l’identifiant quand les fichiers sont inconnus, jamais sur du vide', () => {
    expect(libelleTravail({ agentId: 'run-7', date: '', fichiers: [] })).toBe('run-7')
  })
})
