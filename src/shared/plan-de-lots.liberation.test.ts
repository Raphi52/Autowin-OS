import { describe, expect, it } from 'vitest'
import {
  attenteDuLot,
  creerPlan,
  lirePlanDeLots,
  lotsAPartir,
  marquerLance,
  noterFinDeTour,
  type PlanDeLots
} from './plan-de-lots'

const CONTEXTE =
  'Rendre les écrans fonctionnels, un lot par famille. Décidé : chaque lot écrit son lecteur et son écrivain dans le même dossier du socle.'

const lot = (n: number, fichiers: string[]): Record<string, unknown> => ({
  titre: `Lot ${n}`,
  demande: `/build branche la famille ${n}`,
  critere: 'les écrans de la famille lisent la base et leurs gestes sont relus',
  fichiers
})

function planEnCours(lots: Record<string, unknown>[]): PlanDeLots {
  const r = lirePlanDeLots({ contexte: CONTEXTE, lots })
  if (!r.ok) throw new Error(r.erreur)
  const plan = creerPlan(r.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 1000 })
  return { ...plan, statut: 'en-cours' }
}

function lancerCeQuiPart(plan: PlanDeLots): PlanDeLots {
  let p = plan
  for (const rang of lotsAPartir(p)) p = marquerLance(p, rang, `conv-1${rang}0`, 2000)
  return p
}

describe('libération des fichiers du lot après ses contrôles', () => {
  const DOSSIER = 'Serveur/Socle/EcransGeneres/'

  it('le lot suivant au même dossier part dès la fin des contrôles du premier', () => {
    let p = lancerCeQuiPart(planEnCours([lot(4, [DOSSIER]), lot(5, [DOSSIER])]))
    expect(p.lots.map((l) => l.etat)).toEqual(['en-cours', 'a-faire'])
    expect(attenteDuLot(p, p.lots[1])).toEqual({ genre: 'fichiers', rang: 1, fichiers: [DOSSIER] })

    p = noterFinDeTour(p, 'conv-110', { ok: true, orchestrationReussie: true }, 2500).plan

    expect(p.lots[0]).toMatchObject({ etat: 'fait', fin: 2500 })
    expect(attenteDuLot(p, p.lots[1])).toBeUndefined()
    expect(lotsAPartir(p)).toEqual([2])
  })

  it('un lot relancé reconstruit : il reprend ses fichiers', () => {
    let p = lancerCeQuiPart(planEnCours([lot(1, ['src/a.ts']), lot(2, ['src/a.ts'])]))
    p = noterFinDeTour(p, 'conv-110', { ok: false }, 2500).plan
    p = marquerLance(p, 1, 'conv-110', 3000)
    expect(p.lots[0].etat).toBe('en-cours')
    expect(lotsAPartir(p)).toEqual([])
  })

  it('un signal de juge enregistré par une ancienne version ne libère plus le dossier', () => {
    const p = lancerCeQuiPart(planEnCours([lot(1, ['src/a.ts']), lot(2, ['src/a.ts'])]))
    const ancien = { ...p.lots[0], fichiersLiberes: 2500 }
    expect(lotsAPartir({ ...p, lots: [ancien, p.lots[1]] })).toEqual([])
  })
})
