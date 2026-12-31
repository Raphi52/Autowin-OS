import { describe, expect, it } from 'vitest'
import type { PlanDansLaListe } from '../../../shared/plan-de-lots'
import type { DemandeDeVille } from '../../../shared/ville'
import { plansEnVille } from './lots-de-ville'

const demande = (fil: string, d: Partial<DemandeDeVille> = {}): DemandeDeVille => ({
  cle: fil,
  conversationId: fil,
  titreDuFil: fil,
  titre: fil,
  statut: 'prouve',
  personne: { cle: 'moi', nom: '' },
  fichiers: [],
  ...d
})
const plan = (id: string, fils: string[], total = fils.length): PlanDansLaListe => ({
  id,
  chef: 'chef',
  titre: `Plan ${id}`,
  total,
  actuel: true,
  lots: fils.map((fil, i) => ({ rang: i + 1, fil }))
})
const reunir = (
  plans: PlanDansLaListe[],
  demandes: DemandeDeVille[],
  montrees = demandes.map((d) => d.cle)
): ReturnType<typeof plansEnVille> =>
  plansEnVille(
    plans,
    demandes,
    demandes.map((d) => d.cle),
    new Set(montrees)
  )

describe('le gros panda d’un plan de lots', () => {
  it('réunit les fichiers et les lignes de tous ses lots, ceux des autres jours compris', () => {
    const [p, ...reste] = reunir(
      [plan('p', ['a', 'b'], 3)],
      [
        demande('a', { fichiers: ['src/X.ts'], ecrites: { 'src/x.ts': [4] }, debut: 10 }),
        demande('b', {
          fichiers: ['src/x.ts', 'src/y.ts'],
          ecrites: { 'src/x.ts': [1, 2] },
          debut: 20,
          dernierSigne: 30
        }),
        demande('ailleurs', { fichiers: ['src/z.ts'] })
      ],
      ['b']
    )
    expect(reste).toEqual([])
    expect(p.d.fichiers).toEqual(['src/X.ts', 'src/y.ts'])
    expect(p.d.ecrites).toEqual({ 'src/x.ts': [5, 2] })
    expect(p.d).toMatchObject({
      conversationId: 'chef',
      titre: 'Plan p',
      debut: 10,
      dernierSigne: 30
    })
    expect([...p.membres]).toEqual(['a', 'b'])
    expect([p.lots, p.total]).toEqual([2, 3])
  })

  it('son état est le moins bon de ses lots', () => {
    const etat = (...statuts: DemandeDeVille['statut'][]): string =>
      reunir(
        [plan('p', ['a', 'b'])],
        statuts.map((statut, i) => demande('ab'[i], { statut }))
      )[0].d.statut
    expect(etat('prouve', 'prouve')).toBe('prouve')
    expect(etat('prouve', 'refuse')).toBe('refuse')
    expect(etat('refuse', 'en-cours')).toBe('en-cours')
  })

  it('un lot validé dans le plan ne compte plus comme refusé, mais son travail en cours reste dit', () => {
    const p = plan('p', ['a'])
    p.lots[0].fait = true
    expect(reunir([p], [demande('a', { statut: 'refuse' })])[0].d.statut).toBe('prouve')
    expect(reunir([p], [demande('a', { statut: 'en-cours' })])[0].d.statut).toBe('en-cours')
  })

  it('aucun lot montré, un fil de collègue ou le fil chef : pas de panda', () => {
    expect(reunir([plan('p', ['a'])], [demande('a')], [])).toEqual([])
    expect(reunir([plan('p', ['a'])], [demande('a', { collegue: 'PC2' })])).toEqual([])
    expect(reunir([plan('p', ['chef'])], [demande('chef')])).toEqual([])
  })

  it('un fil repris par un autre plan suit le plus récent', () => {
    expect(
      reunir([plan('vieux', ['a']), plan('neuf', ['a'])], [demande('a')]).map((p) => p.cle)
    ).toEqual(['plan/neuf'])
  })
})
