import { describe, expect, it } from 'vitest'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import { CoordinateurDesPlans } from './plans-de-lots-app'

/** Le vrai coordinateur sur de faux fils, sans aucun appel de modèle. */
function banc(): {
  coord: CoordinateurDesPlans
  ecrit: () => string
  lances: Array<{ fil: string; prompt: string }>
} {
  const lances: Array<{ fil: string; prompt: string }> = []
  let contenu = ''
  let n = 0
  return {
    ecrit: () => contenu,
    lances,
    coord: new CoordinateurDesPlans({
      jugerPlan: async () => ({ ok: true, detail: 'Le plan tient ses critères.' }),
      creerFil: () => 'conv-100',
      lancer: async (fil, prompt) => {
        lances.push({ fil, prompt })
        return { ok: true, turnId: 'tour-1' }
      },
      tourActif: () => false,
      existe: (fil) => fil === 'conv-1',
      ecrire: () => undefined,
      nouvelId: () => `neuf${++n}`,
      stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) }
    })
  }
}

const recu = {
  id: 'plan-recu',
  chef: 'conv-1',
  titre: 'Venu d’un autre poste',
  cle: 'abc',
  creeLe: 10,
  parallele: 2,
  toursLances: 1,
  statut: 'interrompu',
  lots: [{ rang: 1, titre: 'A', demande: 'Lire', fichiers: [], etat: 'a-faire' }]
} as unknown as PlanDeLots

describe('importer un plan venu d’un autre poste', () => {
  it.each([
    ['sans liste de lots', { ...recu, lots: undefined }, /illisible : import refusé/],
    ['au statut inconnu', { ...recu, statut: 'autre' }, /illisible : import refusé/],
    ['dont le chef manque ici', { ...recu, chef: 'conv-9' }, /fil chef conv-9 absent/]
  ])('%s : refusé, rien n’est enregistré', (_nom, plan, motif) => {
    const b = banc()
    expect(() => b.coord.importer(plan as unknown as PlanDeLots)).toThrow(motif)
    expect(b.coord.plans()).toEqual([])
    expect(b.ecrit()).toBe('')
  })

  it('déjà présent : refusé, le plan d’ici reste tel quel ; un identifiant libre est proposé', () => {
    const b = banc()
    b.coord.importer(recu)
    const avant = b.ecrit()
    expect(() => b.coord.importer({ ...recu, titre: 'Doublon' })).toThrow(
      /plan-recu existe déjà sur ce poste/
    )
    expect(b.coord.plans().map((p) => p.titre)).toEqual(['Venu d’un autre poste'])
    expect(b.ecrit()).toBe(avant)
    expect(b.coord.idDePlanLibre('plan-autre')).toBe('plan-autre')
    expect(b.coord.idDePlanLibre('plan-recu')).toBe('plan-neuf1')
  })
  it('un lot déjà rendu réveille le chef à la fin de son prochain tour ; sans lui, rien ne part', async () => {
    const lot = recu.lots[0]
    const rendu = { ...lot, etat: 'a-recevoir', fil: 'conv-1' } as PlanDeLots['lots'][number]
    for (const [lots, attendus] of [
      [[rendu, { ...lot, rang: 2 }], ['conv-1']],
      [[lot], []]
    ] as const) {
      const b = banc()
      b.coord.importer({ ...recu, lots: [...lots] })
      expect(b.lances).toEqual([])
      await b.coord.surFinDeTour('conv-1', { ok: true })
      expect(b.lances.map((l) => l.fil)).toEqual(attendus)
    }
  })
})
