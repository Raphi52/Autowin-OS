/**
 * UN « RESTE À FAIRE » CONFIÉ À UN LOT N'EST PAS À LANCER. Les phrases viennent de vraies réponses.
 * Entrées qui doivent faire échouer ces tests : « lancer » offert sur un travail en cours, une étape
 * cochée par un lot fini avant elle ou par le lot d'un autre plan, un défaut « du lot 3 » cru pris en charge.
 */
import { describe, expect, it } from 'vitest'
import type { EtatDuLot, PlanDeLots, StatutDuPlan } from '../../shared/plan-de-lots-contrats'
import type { EtapeDeQuete } from '../../shared/quetes'
import { travailDejaConfie } from './travail-deja-confie'

const etape = (titre: string, surplus: Partial<EtapeDeQuete> = {}): EtapeDeQuete => ({
  cle: titre,
  titre,
  etat: 'a-faire',
  quand: 100,
  conversationId: 'conv-1',
  ...surplus
})
const plan = (
  etats: EtatDuLot[],
  statut: StatutDuPlan = 'en-cours',
  surplus: Partial<PlanDeLots> = {}
): PlanDeLots =>
  ({
    id: 'p',
    chef: 'conv-1',
    statut,
    creeLe: 10,
    lots: etats.map((etat, i) => ({
      rang: i + 1,
      etat,
      fil: `conv-${i + 11}`,
      ...(etat === 'fait' ? { fin: 200 } : {})
    })),
    ...surplus
  }) as PlanDeLots
const lire = (
  titre: string,
  plans: PlanDeLots[],
  auTravail: string[] = []
): ReturnType<typeof travailDejaConfie> =>
  travailDejaConfie(etape(titre), plans, new Set(auTravail))

describe('travailDejaConfie', () => {
  it.each([
    'Le lot 2 doit finir son parcours et rendre ces quatre essais du mode auto.',
    'Lot 2 : suite complète sur l’ensemble réuni, puis mise en ligne.',
    'Lots 1 à 3 du plan.',
    'Terminer le lot 2, puis faire la relecture commune.',
    'La mise en ligne, au lot 2.'
  ])('un lot s’en occupe : %s', (titre) => {
    expect(lire(titre, [plan(['fait', 'en-cours', 'a-faire'])])).toEqual({
      etat: 'en-cours',
      preuve: 'en-cours',
      conversationId: 'conv-12'
    })
  })

  it.each(['Corriger un test trop lent, hors de ce plan.', 'Lot 9 : un rang que le plan n’a pas.'])(
    'personne ne s’en occupe : %s',
    (titre) => {
      expect(lire(titre, [plan(['fait', 'en-cours'])])).toBeUndefined()
    }
  )

  it('ce que le chef a laissé sans nommer de lot attend la fin de son plan, pas au-delà', () => {
    for (const titre of [
      'finir les étapes restantes, essayer chaque promesse à part.',
      'Il doit aussi corriger le guide.',
      'Lotir le terrain 2.',
      'Corriger un défaut du lot 2 dans la page.'
    ]) {
      expect(lire(titre, [plan(['en-cours'])])).toEqual({
        etat: 'en-cours',
        preuve: 'plan',
        conversationId: 'conv-1'
      })
      expect(lire(titre, [plan(['fait'], 'termine')])).toBeUndefined()
      expect(
        travailDejaConfie(
          etape(titre, { conversationId: 'conv-11' }),
          [plan(['en-cours'])],
          new Set()
        )
      ).toBeUndefined()
    }
  })

  it('un lot en échec, ou un plan arrêté, laisse l’étape à lancer', () => {
    expect(lire('Le lot 1 doit finir.', [plan(['echec'])])).toBeUndefined()
    expect(lire('Le lot 1 doit finir.', [plan(['a-faire'], 'arrete')])).toBeUndefined()
  })

  it('le lot validé coche l’étape, sauf s’il était fini avant qu’elle soit écrite', () => {
    const fini = [plan(['fait'], 'termine')]
    expect(lire('Le lot 1 doit finir.', fini)).toMatchObject({ etat: 'faite', quand: 200 })
    expect(
      travailDejaConfie(etape('Lot 1 : la carte compte double.', { quand: 300 }), fini, new Set())
    ).toBeUndefined()
  })

  it('le lot est cherché dans le plan d’alors, pas dans un plan déposé après', () => {
    const plans = [
      plan(['en-cours'], 'arrete'),
      plan(['en-cours'], 'en-cours', { id: 'neuf', creeLe: 500 })
    ]
    expect(lire('Le lot 1 doit finir.', plans)).toBeUndefined()
  })

  it('le contrôle final du plan se lance seul', () => {
    for (const titre of [
      'La relecture d’ensemble du plan se lance toute seule.',
      'la relecture commune à la fin du plan.'
    ]) {
      expect(lire(titre, [plan(['en-cours'])])?.etat).toBe('en-cours')
      expect(lire(titre, [plan(['fait'], 'termine')])?.etat).toBe('faite')
      expect(lire(titre, [plan(['fait'], 'bloque')])).toBeUndefined()
    }
  })

  it('un autre fil nommé en tête compte tant qu’il travaille', () => {
    const titre = 'dans conv-477, finir la construction.'
    expect(lire(titre, [], ['conv-477'])).toMatchObject({ conversationId: 'conv-477' })
    expect(lire(titre, [], ['conv-4'])).toBeUndefined()
    expect(lire('Publier conv-477 quand il aura fini.', [], ['conv-477'])).toBeUndefined()
  })
})
