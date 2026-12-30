import { describe, expect, it } from 'vitest'
import type { PlanDeLots } from './plan-de-lots'
import { RELECTURES_REFAITES_MAX, relectureARefaire } from './plan-de-lots-veille'

/** Un contrôle final muet se refait seul, un nombre de fois COMPTÉ : un compteur faux en ferait trop ou trop peu. */
describe('refaire seul un contrôle final resté sans avis', () => {
  const FIN = 1_000
  const plan = (champs: Partial<PlanDeLots> = {}): PlanDeLots =>
    ({
      id: 'p',
      chef: 'conv-1',
      titre: 'P',
      cle: 'c',
      creeLe: 0,
      parallele: 1,
      toursLances: 1,
      statut: 'bloque',
      lots: [{ rang: 1, titre: 'A', demande: 'Lire', fichiers: [], etat: 'fait', fin: FIN }],
      jugementFinal: { etat: 'indisponible', detail: 'juge muet' },
      ...champs
    }) as unknown as PlanDeLots

  it('le compte part de 1 et s’arrête au plafond', () => {
    let courant = plan()
    const comptes: unknown[] = []
    for (;;) {
      const refait = relectureARefaire(courant, FIN + 1)
      if (!refait) break
      expect(refait.jugementFinal).toBeUndefined()
      comptes.push(refait.relecturesRefaites)
      courant = plan({ relecturesRefaites: refait.relecturesRefaites })
    }
    expect(comptes).toEqual(Array.from({ length: RELECTURES_REFAITES_MAX }, (_, i) => i + 1))
  })

  it('un avis défavorable, lui, ne se redemande pas', () => {
    const refuse = { etat: 'refuse', detail: 'non' } as PlanDeLots['jugementFinal']
    expect(relectureARefaire(plan({ jugementFinal: refuse }), FIN + 1)).toBeUndefined()
  })
})
