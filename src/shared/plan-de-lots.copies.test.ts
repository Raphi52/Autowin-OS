import { describe, expect, it } from 'vitest'
import {
  attenteDuLot,
  creerPlan,
  lirePlanDeLots,
  lotsAPartir,
  marquerLance,
  promptDuLot,
  type PlanDeLots
} from './plan-de-lots'
import { refusDAttenteSansMotif } from './plan-de-lots-enchainement'

const CONTEXTE =
  'Passer chaque domaine au modèle neuf, un lot par domaine. Décidé : chaque lot écrit sa migration et son import.'
const IMPORT = 'Serveur/Import'

const lot = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  titre: `Domaine ${n}`,
  demande: `/build passe le domaine ${n} au modèle neuf`,
  critere: 'le domaine lit le modèle neuf et son contrôle rend 0',
  fichiers: [IMPORT],
  ...extra
})

function lire(lots: Record<string, unknown>[]): ReturnType<typeof lirePlanDeLots> {
  return lirePlanDeLots({ contexte: CONTEXTE, lots })
}

function plan(lots: Record<string, unknown>[], copiesSeparees?: boolean): PlanDeLots {
  const r = lire(lots)
  if (!r.ok) throw new Error(r.erreur)
  const cree = creerPlan(r.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 1000 })
  return {
    ...cree,
    statut: 'en-cours',
    ...(copiesSeparees === undefined ? {} : { copiesSeparees })
  }
}

describe('lots dans leurs copies : un fichier commun ne fait plus attendre', () => {
  it('six lots au même dossier partent ensemble, et aucun ne dit attendre un fichier', () => {
    const p = plan(
      [1, 2, 3, 4, 5, 6].map((n) => lot(n)),
      true
    )
    expect(lotsAPartir(p)).toEqual([1, 2, 3, 4, 5, 6])
    const unParti = marquerLance(p, 1, 'conv-10', 2000)
    expect(lotsAPartir(unParti)).toEqual([2, 3, 4, 5, 6])
    expect(attenteDuLot(unParti, unParti.lots[1])).toBeUndefined()
  })

  it('dans un seul dossier pour tous, ils passent toujours l’un après l’autre', () => {
    for (const copies of [undefined, false]) {
      const p = marquerLance(plan([lot(1), lot(2)], copies), 1, 'conv-10', 2000)
      expect(lotsAPartir(p)).toEqual([])
      expect(attenteDuLot(p, p.lots[1])).toMatchObject({ genre: 'fichiers', rang: 1 })
    }
  })

  it('un prérequis et le nombre de places retiennent toujours', () => {
    const p = marquerLance(plan([lot(1), lot(2, { apres: [1] })], true), 1, 'conv-10', 2000)
    expect(lotsAPartir(p)).toEqual([])
    const serre = { ...plan([lot(1), lot(2), lot(3)], true), parallele: 2 }
    expect(lotsAPartir(serre)).toEqual([1, 2])
  })

  it('le lot apprend quels voisins modifient les mêmes fichiers, pour ne pas les réécrire', () => {
    const p = plan([lot(1), lot(2), lot(3, { fichiers: ['docs/autre.md'] })], true)
    const message = promptDuLot(p, p.lots[0])
    expect(message).toContain(`Le lot 2 modifie aussi ${IMPORT}`)
    expect(message).toContain('ne reformate pas')
    expect(message).not.toContain('Le lot 3 modifie aussi')
    expect(promptDuLot(p, p.lots[2])).not.toContain('modifie aussi')
  })
})

describe('refusDAttenteSansMotif : un lot n’en attend un autre que pour son résultat', () => {
  const refus = (lots: Record<string, unknown>[], dejaLa = 0): string | undefined => {
    const r = lire(lots)
    if (!r.ok) throw new Error(r.erreur)
    const ranges = r.plan.lots.map((l, i) => ({ ...l, rang: i + 1 }))
    return refusDAttenteSansMotif(ranges, dejaLa)
  }

  it('refuse une file de lots qui ne partagent que des fichiers, en les nommant tous', () => {
    const texte = refus([lot(1), lot(2, { apres: [1] }), lot(3, { apres: [2] })])
    expect(texte).toContain('lot 2 après 1')
    expect(texte).toContain('lot 3 après 2')
    expect(texte).toContain(IMPORT)
    expect(texte).toContain('motifApres')
  })

  it('accepte l’attente dès que le chef dit quel résultat elle sert', () => {
    expect(
      refus([
        lot(1),
        lot(2, { apres: [1], motifApres: 'écrit par-dessus les tables que le lot 1 crée' })
      ])
    ).toBeUndefined()
  })

  it('ne demande rien quand les lots n’ont aucun fichier en commun', () => {
    expect(refus([lot(1), lot(2, { apres: [1], fichiers: ['docs/bilan.md'] })])).toBeUndefined()
  })

  it('à l’ajout, ne regarde que les lots ajoutés', () => {
    expect(refus([lot(1), lot(2, { apres: [1] }), lot(3)], 2)).toBeUndefined()
    expect(refus([lot(1), lot(2, { apres: [1] }), lot(3, { apres: [2] })], 2)).toContain(
      'lot 3 après 2'
    )
  })

  it('un motif vide de sens est refusé à la lecture', () => {
    const r = lire([lot(1), lot(2, { apres: [1], motifApres: 'ordre' })])
    expect(r).toMatchObject({ ok: false })
  })
})
