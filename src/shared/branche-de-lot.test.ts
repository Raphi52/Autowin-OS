import { describe, expect, it } from 'vitest'
import { estUneBrancheDeLot, lireBrancheDuLot, nomDuDossierDeBrancheDeLot } from './branche-de-lot'
import {
  ajouterLots,
  creerPlan,
  lirePlanDeLots,
  lotsAPartir,
  promptDuLot,
  type PlanDeLots
} from './plan-de-lots'

/*
 * LA BRANCHE D'UN LOT (conv-727, 2026-12-08) : « une branche et une PR par US ». Un lot qui donne
 * `branche` + `base` travaille dans SA copie git, sur sa branche ; sans eux, rien ne change.
 */

const CRITERE = 'la PR est ouverte et ses tests passent en local'

const lot = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  titre: `US ${n}`,
  demande: `/build réalise l’US ${n}`,
  critere: CRITERE,
  fichiers: ['Directory.Packages.props'],
  ...extra
})

describe('lireBrancheDuLot', () => {
  it('sans branche ni base : rien ne change', () => {
    expect(lireBrancheDuLot({}, 1)).toEqual({ ok: true })
  })

  it('branche et base valides sont lues, espaces retirés', () => {
    expect(lireBrancheDuLot({ branche: ' Feature/Ventes/Verrou ', base: 'origin/dev' }, 1)).toEqual(
      {
        ok: true,
        branche: 'Feature/Ventes/Verrou',
        base: 'origin/dev'
      }
    )
  })

  it('l’une sans l’autre est refusée, en nommant ce qui manque', () => {
    const sansBase = lireBrancheDuLot({ branche: 'Feature/A' }, 2)
    expect(sansBase.ok).toBe(false)
    if (!sansBase.ok) expect(sansBase.erreur).toMatch(/lot 2 : branche sans base/)
    const sansBranche = lireBrancheDuLot({ base: 'origin/dev' }, 3)
    expect(sansBranche.ok).toBe(false)
    if (!sansBranche.ok) expect(sansBranche.erreur).toMatch(/lot 3 : base sans branche/)
  })

  it.each(['a..b', 'a b', '-a', 'a/', 'a.lock', 'a@{1}', 'a//b', ''])(
    'nom de branche git invalide refusé : « %s »',
    (nom) => {
      expect(lireBrancheDuLot({ branche: nom, base: 'origin/dev' }, 1).ok).toBe(false)
    }
  )

  it('une branche qui se fait passer pour un distant ou une référence est refusée', () => {
    for (const nom of ['origin/dev', 'refs/heads/x', 'HEAD'])
      expect(lireBrancheDuLot({ branche: nom, base: 'origin/dev' }, 1).ok).toBe(false)
  })
})

describe('le dossier de la copie d’un lot à branche', () => {
  it('nom court et unique par plan et par rang', () => {
    expect(nomDuDossierDeBrancheDeLot('plan-5e2a57e7', 12)).toBe('5e2a57e7-12')
  })

  it('reconnu seulement sous branches-de-lots dans les données de l’app', () => {
    expect(
      estUneBrancheDeLot(
        'D:\\Outils\\Autowin-OS\\.autowin-data\\autowin-os\\branches-de-lots\\5e2a57e7-1'
      )
    ).toBe(true)
    expect(estUneBrancheDeLot('D:/Projets/un-depot')).toBe(false)
    expect(
      estUneBrancheDeLot(
        'D:\\Outils\\Autowin-OS\\.autowin-data\\autowin-os\\copies-de-taches\\conv-1'
      )
    ).toBe(false)
    expect(estUneBrancheDeLot('D:\\branches-de-lots\\x')).toBe(false)
    expect(estUneBrancheDeLot(undefined)).toBe(false)
  })
})

function planEnCours(lots: Array<Record<string, unknown>>): PlanDeLots {
  const lu = lirePlanDeLots({ titre: 'Sprint', parallele: 4, lots })
  if (!lu.ok) throw new Error(lu.erreur)
  const plan = creerPlan(lu.plan, { id: 'plan-abcdef12', chef: 'conv-1', maintenant: 1000 })
  return { ...plan, statut: 'en-cours' }
}

describe('un plan aux lots à branche', () => {
  it('le dépôt garde branche et base sur chaque lot, et refuse un lot à moitié rempli', () => {
    const plan = planEnCours([
      lot(1, { branche: 'Feature/A', base: 'origin/dev' }),
      lot(2, { branche: 'Feature/B', base: 'Feature/A', apres: [1] })
    ])
    expect(plan.lots.map((l) => [l.branche, l.base])).toEqual([
      ['Feature/A', 'origin/dev'],
      ['Feature/B', 'Feature/A']
    ])
    const refuse = lirePlanDeLots({ lots: [lot(1, { branche: 'Feature/A' }), lot(2)] })
    expect(refuse.ok).toBe(false)
  })

  it('des lots à branche partent ensemble même s’ils annoncent le même fichier', () => {
    const plan = planEnCours([
      lot(1, { branche: 'Feature/A', base: 'origin/dev' }),
      lot(2, { branche: 'Feature/B', base: 'origin/dev' })
    ])
    expect(lotsAPartir(plan)).toEqual([1, 2])
  })

  it('le dépôt n’annonce d’attente que si aucun des deux lots n’a sa copie', () => {
    const avertissements = (lots: Array<Record<string, unknown>>): string => {
      const lu = lirePlanDeLots({ lots })
      if (!lu.ok) throw new Error(lu.erreur)
      return lu.avertissements.join(' ')
    }
    const branche = (n: number): Record<string, unknown> =>
      lot(n, { branche: `Feature/U${n}`, base: 'origin/dev' })
    expect(avertissements([branche(1), branche(2)])).not.toMatch(/même fichier/)
    expect(avertissements([branche(1), lot(2)])).not.toMatch(/même fichier/)
    expect(avertissements([lot(1), lot(2)])).toMatch(/lots 1 et 2 .*même fichier/)
  })

  it('l’ajout n’annonce d’attente que si aucun des deux lots n’a sa copie', () => {
    const plan = planEnCours([lot(1, { branche: 'Feature/A', base: 'origin/dev' }), lot(2)])
    const ajout = (extra: Record<string, unknown>): string => {
      const r = ajouterLots(plan, [lot(3, extra)])
      if (!r.ok) throw new Error(r.erreur)
      return r.avertissements.join(' ')
    }
    expect(ajout({ branche: 'Feature/C', base: 'Feature/A' })).not.toMatch(/annonce un fichier/)
    expect(ajout({})).toMatch(/lot 3 annonce un fichier du lot 2/)
  })

  it('sans branche, le même fichier fait toujours attendre le second lot', () => {
    const plan = planEnCours([lot(1), lot(2)])
    expect(lotsAPartir(plan)).toEqual([1])
  })

  it('le fil du lot apprend son dossier, sa branche et qu’il publie lui-même', () => {
    const plan = planEnCours([lot(1, { branche: 'Feature/A', base: 'origin/dev' }), lot(2)])
    const [avecBranche, sansBranche] = plan.lots
    const dossier = 'D:\\data\\.autowin-data\\branches-de-lots\\abcdef12-1'
    const texte = promptDuLot(plan, avecBranche!, dossier)
    expect(texte).toContain(dossier)
    expect(texte).toContain('sur la branche Feature/A, partie de origin/dev')
    expect(texte).toContain('git push -u origin Feature/A')
    expect(texte).not.toContain('d’autres fils travaillent en même temps dans ce dossier')
    expect(promptDuLot(plan, sansBranche!)).toContain(
      'd’autres fils travaillent en même temps dans ce dossier'
    )
  })
})
