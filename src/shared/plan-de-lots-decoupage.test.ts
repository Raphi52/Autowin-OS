import { describe, expect, it } from 'vitest'
import { ajouterLots, creerPlan, lirePlanDeLots } from './plan-de-lots'
import { alertesDeDecoupage, chaineLaPlusLongue } from './plan-de-lots-decoupage'
import village from './plan-de-lots-decoupage.village.fixture.json'

const lot = (fichiers: string[], apres: number[] = []): Record<string, unknown> => ({
  titre: 'Un lot',
  demande: 'Faire sa part du chantier.',
  critere: 'La commande de test du lot rend le code 0.',
  fichiers,
  apres,
  ...(apres.length ? { motifApres: 'il prend au lot attendu la base qu’il livre' } : {})
})
const plan = (lots: unknown[]): unknown => ({ titre: 'Essai', contexte: 'c'.repeat(90), lots })
const avertissementsDe = (lots: unknown[]): string[] => {
  const lu = lirePlanDeLots(plan(lots), true)
  if (!lu.ok) throw new Error(lu.erreur)
  return lu.avertissements
}

describe('alertes de découpage', () => {
  it('le plan du village rejoué déclenche les trois alertes, même avec une copie par lot', () => {
    const alertes = avertissementsDe(village.map((l) => lot(l.fichiers, l.apres)))
    expect(alertes).toHaveLength(3)
    expect(alertes[0]).toMatch(
      /^chaîne la plus longue : 6 lots à la suite \(1 → 12 → 2 → 3 → 7 → 10\)/
    )
    expect(alertes[1]).toContain('lot 3 (20 fichiers)')
    expect(alertes[2]).toMatch(/^fichiers très partagés : .*partie\.gd/)
  })

  it('un plan sain ne dit rien', () => {
    expect(avertissementsDe([lot(['a.ts']), lot(['a.ts', 'b.ts'], [1]), lot(['c.ts'])])).toEqual([])
  })

  it('un fichier annoncé deux fois par un lot, ou par un lot à branche, n’est pas partagé', () => {
    const lots = [1, 2, 3].map((rang) => ({ rang, fichiers: ['a.ts', './a.ts', 'A.ts'] }))
    expect(alertesDeDecoupage([...lots, { rang: 4, fichiers: ['a.ts'], branche: 'x' }])).toEqual([])
  })

  it('un prérequis absent de la liste ne compte pas dans la chaîne', () => {
    expect(chaineLaPlusLongue([{ rang: 5, fichiers: [], apres: [4] }])).toEqual([5])
  })

  it('un ajout ne redit pas ce que le plan disait déjà, et signale ce qu’il aggrave', () => {
    const lu = lirePlanDeLots(plan([lot(['a.ts']), lot(['a.ts']), lot(['a.ts'])]), true)
    if (!lu.ok) throw new Error(lu.erreur)
    const cree = creerPlan(lu.plan, { id: 'p', chef: 'c', maintenant: 1, copiesSeparees: true })
    const ouvert = { ...cree, statut: 'en-cours' as const }
    const neutre = ajouterLots(ouvert, [lot(['b.ts'])])
    expect(neutre.ok && neutre.avertissements).toEqual([])
    const aggrave = ajouterLots(ouvert, [lot(['a.ts'])])
    expect(aggrave.ok && aggrave.avertissements).toEqual([
      expect.stringContaining('a.ts (les lots 1, 2, 3 et 4)')
    ])
    // Le lot fini ne croise plus personne.
    const fini = {
      ...ouvert,
      lots: ouvert.lots.map((l) => (l.rang === 1 ? { ...l, etat: 'fait' as const } : l))
    }
    const apres = ajouterLots(fini, [lot(['a.ts'])])
    expect(apres.ok && apres.avertissements).toEqual([])
  })
})
