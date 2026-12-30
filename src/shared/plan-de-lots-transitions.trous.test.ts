import { describe, expect, it } from 'vitest'
import { creerPlan, lirePlanDeLots, type PlanDeLots } from './plan-de-lots'
import { promptDeLenteur } from './plan-de-lots-messages'
import {
  LOT_QUI_TRAINE_MS,
  lotsQuiTrainent,
  marquerLance,
  noterRepriseEnFile,
  relancerLot,
  repriseAbandonnee,
  travailDuLot
} from './plan-de-lots-transitions'

/* Défauts introduits exprès dans ces fonctions sans qu'aucun test ne rougisse : chaque cas en ferme une. */

const CONTEXTE =
  'Passer chaque domaine au modèle neuf, un lot par domaine. Décidé : chaque lot écrit sa migration et son import.'

function plan(): PlanDeLots {
  const lots = [1, 2].map((n) => ({
    titre: `Domaine ${n}`,
    demande: `/build passe le domaine ${n} au modèle neuf`,
    critere: 'le domaine lit le modèle neuf et son contrôle rend 0',
    fichiers: [`src/domaine-${n}.ts`],
    ...(n === 2 ? { apres: [1] } : {})
  }))
  const lu = lirePlanDeLots({ contexte: CONTEXTE, lots })
  if (!lu.ok) throw new Error(lu.erreur)
  return {
    ...creerPlan(lu.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 0 }),
    statut: 'en-cours'
  }
}

const avec = (p: PlanDeLots, change: Partial<PlanDeLots['lots'][number]>): PlanDeLots => ({
  ...p,
  lots: p.lots.map((l) => (l.rang === 1 ? { ...l, ...change } : l))
})

describe('marquerLance : le temps de travail s’additionne d’un passage à l’autre', () => {
  it('ne compte rien au premier départ, puis le passage fini, jamais l’attente', () => {
    const premier = marquerLance(plan(), 1, 'conv-10', 1_000)
    expect(premier.lots[0].travailAvant).toBeUndefined()
    expect(travailDuLot(premier.lots[0], 1_400)).toBe(400)

    const second = marquerLance(avec(premier, { fin: 1_500 }), 1, 'conv-10', 9_000)
    expect(second.lots[0]).toMatchObject({ debut: 1_000, passage: 9_000, travailAvant: 500 })

    const troisieme = marquerLance(avec(second, { fin: 9_250 }), 1, 'conv-10', 20_000)
    expect(troisieme.lots[0].travailAvant).toBe(750)
    expect(travailDuLot(troisieme.lots[0], 20_010)).toBe(760)
    expect(troisieme.toursLances).toBe(3)
  })

  it('un lot rendu exactement à une heure de travail est signalé, pas une milliseconde avant', () => {
    const p = marquerLance(plan(), 1, 'conv-10', 0)
    expect(lotsQuiTrainent(p, 60 * 60_000 - 1)).toEqual([])
    expect(lotsQuiTrainent(p, LOT_QUI_TRAINE_MS).map((l) => l.rang)).toEqual([1])
  })

  it('des lots en file sur une base partagée : le chef cherche ce qui impose l’attente et lève la limite', () => {
    const p = marquerLance(plan(), 1, 'conv-10', 0)
    const texte = promptDeLenteur(p, [p.lots[0]], LOT_QUI_TRAINE_MS, [p])
    expect(texte).toContain('au travail depuis 1 h 00')
    expect(texte).toMatch(/un seul à la fois.*lève la limite maintenant/)
  })
})

describe('relancerLot : la reprise en file remplacée ne repart plus', () => {
  const enFile = (tour?: string): PlanDeLots =>
    noterRepriseEnFile(
      avec(marquerLance(plan(), 1, 'conv-10', 0), { etat: 'interrompu' }),
      'conv-10',
      tour,
      100
    )

  it.each([undefined, 'tour-1'])('reprise du tour « %s »', (tour) => {
    const r = relancerLot(enFile(tour), 1)
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.lots[0]).toMatchObject({ etat: 'a-faire', repriseEnFile: undefined })
    expect(repriseAbandonnee(r.plan, 'conv-10', tour)).toBe(true)
    expect(repriseAbandonnee(r.plan, 'conv-10', 'un-autre-tour')).toBe(false)
    expect(repriseAbandonnee(r.plan, 'conv-11', tour)).toBe(false)
  })
})
