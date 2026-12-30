import { describe, expect, it } from 'vitest'
import {
  ajouterLots,
  creerPlan,
  empreintePlan,
  lirePlanDeLots,
  noterDecision,
  type PlanDeLots
} from './plan-de-lots'

/* Chaque borne se lit des deux côtés : la dernière valeur admise passe, la suivante est refusée. */

const CONTEXTE =
  'Passer chaque domaine au modèle neuf, un lot par domaine. Décidé : chaque lot écrit sa migration et son import.'

const lot = (n: number, champs: Record<string, unknown> = {}): Record<string, unknown> => ({
  titre: `Domaine ${n}`,
  demande: `/build passe le domaine ${n} au modèle neuf`,
  critere: 'le domaine lit le modèle neuf et son contrôle rend 0',
  fichiers: [`src/domaine-${n}.ts`],
  ...champs
})
const lire = (
  premier: Record<string, unknown> = {},
  plan: Record<string, unknown> = {}
): ReturnType<typeof lirePlanDeLots> =>
  lirePlanDeLots({ contexte: CONTEXTE, lots: [lot(1, premier), lot(2)], ...plan })
const erreur = (lu: { ok: boolean }): string => (lu as { erreur?: string }).erreur ?? ''

function plan(nombre = 2, champs: Partial<PlanDeLots> = {}): PlanDeLots {
  const lu = lirePlanDeLots({
    contexte: CONTEXTE,
    lots: Array.from({ length: nombre }, (_, i) => lot(i + 1))
  })
  if (!lu.ok) throw new Error(lu.erreur)
  return {
    ...creerPlan(lu.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 0 }),
    statut: 'en-cours',
    ...champs
  }
}

describe('lirePlanDeLots : les bornes de chaque champ', () => {
  it('« avant » est refusé au dépôt, dès le premier lot', () => {
    expect(erreur(lire({ avant: [2] }))).toMatch(/^lot 1 : « avant » ne sert qu’à l’ajout/)
    expect(lire().ok).toBe(true)
  })

  it('contexte : 80 à 3 000 caractères', () => {
    const avec = (n: number): string => erreur(lire({}, { contexte: 'c'.repeat(n) }))
    expect(avec(79)).toContain('contexte de 79 caractères : 80 au moins')
    expect(avec(80)).toBe('')
    expect(avec(3_000)).toBe('')
    expect(avec(3_001)).toBe('contexte de 3001 caractères : 3000 au plus.')
  })

  it('parallélisme : 20 tel quel, 21 ramené à 20 et dit', () => {
    const avec = (parallele: number): unknown => {
      const lu = lire({}, { parallele })
      return lu.ok ? [lu.plan.parallele, lu.avertissements] : lu.erreur
    }
    expect(avec(1)).toEqual([1, []])
    expect(avec(20)).toEqual([20, []])
    expect(avec(21)).toEqual([20, ['parallélisme 21 ramené à 20.']])
    expect(avec(0)).toBe('parallélisme « 0 » : entier de 1 à 20 attendu.')
  })

  it('motif d’attente : 20 à 300 caractères', () => {
    const avec = (n: number): boolean => lire({ motifApres: 'm'.repeat(n) }).ok
    expect([19, 20, 300, 301].map(avec)).toEqual([false, true, true, false])
  })

  it('critère : 20 à 600 caractères, le refus donne la longueur lue', () => {
    const avec = (n: number): string => erreur(lire({ critere: 'k'.repeat(n) }))
    expect(avec(19)).toContain('lot 1 : critere de 19 caractères, 20 au moins')
    expect(avec(20)).toBe('')
    expect(avec(600)).toBe('')
    expect(avec(601)).toBe('lot 1 : critere de 601 caractères, 600 au plus.')
  })

  it('fichiers : 40 au plus, demande : 4 000 caractères au plus', () => {
    const fichiers = (n: number): boolean =>
      lire({ fichiers: Array.from({ length: n }, (_, i) => `a/${i}.ts`) }).ok
    expect([40, 41].map(fichiers)).toEqual([true, false])
    const demande = (n: number): boolean => lire({ demande: 'd'.repeat(n) }).ok
    expect([4_000, 4_001].map(demande)).toEqual([true, false])
  })
})

describe('empreintePlan : la clé qui reconnaît un plan déjà déposé', () => {
  it('un modèle ou une base vides valent un champ absent', () => {
    const lu = lire()
    if (!lu.ok) throw new Error(lu.erreur)
    const avec = (champs: object): string =>
      empreintePlan({ ...lu.plan, lots: lu.plan.lots.map((l) => ({ ...l, ...champs })) })
    expect(avec({ modele: '' })).toBe(avec({}))
    expect(avec({ modele: 'sonnet' })).not.toBe(avec({}))
    expect(avec({ branche: 'b', base: '' })).toBe(avec({ branche: 'b' }))
    expect(avec({ branche: 'b', base: 'main' })).not.toBe(avec({ branche: 'b' }))
  })
})

describe('noterDecision : longueur, numéro remplacé, place à faire', () => {
  const decision = (
    texte: string,
    le: number,
    de = 'chef'
  ): { texte: string; de: string; le: number } => ({
    texte,
    de,
    le
  })

  it('600 caractères au plus', () => {
    expect(noterDecision(plan(), 'd'.repeat(600), 'chef', 1).ok).toBe(true)
    expect(erreur(noterDecision(plan(), 'd'.repeat(601), 'chef', 1))).toContain(
      'decision de 601 caractères : 600 au plus'
    )
  })

  it('« remplace » va du numéro 1 au dernier noté', () => {
    const p = plan(2, { decisions: [decision('la première', 1), decision('la seconde', 2)] })
    const avec = (n: number): unknown => {
      const r = noterDecision(p, 'la neuve', 'chef', 3, n)
      return r.ok ? [r.remplacee, r.plan.decisions?.map((d) => d.texte)] : r.erreur
    }
    const refus = 'remplace : numéro d’une décision notée attendu (1 à 2).'
    expect(avec(0)).toBe(refus)
    expect(avec(1)).toEqual(['la première', ['la seconde', 'la neuve']])
    expect(avec(2)).toEqual(['la seconde', ['la première', 'la neuve']])
    expect(avec(3)).toBe(refus)
  })

  it('30 décisions : la première des plus anciennes périmées laisse sa place', () => {
    const p = plan()
    p.lots[0].etat = 'fait'
    p.decisions = Array.from({ length: 30 }, (_, i) =>
      decision(i < 3 ? `Lot 1 — choix ${i}` : `Tous les lots — règle ${i}`, i === 0 ? 9 : 5)
    )
    const r = noterDecision(p, 'la neuve', 'chef', 10)
    expect(r).toMatchObject({ ok: true, remplacee: 'Lot 1 — choix 1' })
    const place = noterDecision({ ...p, decisions: p.decisions.slice(1) }, 'la neuve', 'chef', 10)
    expect(place).toMatchObject({ ok: true })
    expect(place).not.toHaveProperty('remplacee')
  })

  it('aucune périmée : le refus les numérote, coupées après 90 caractères', () => {
    const p = plan()
    p.decisions = Array.from({ length: 30 }, (_, i) => decision(`règle ${i}`, i))
    p.decisions[0].texte = 'a'.repeat(90)
    p.decisions[1].texte = 'b'.repeat(91)
    const lignes = erreur(noterDecision(p, 'la neuve', 'chef', 40)).split('\n')
    expect(lignes[1]).toBe(`1. ${'a'.repeat(90)} (chef)`)
    expect(lignes[2]).toBe(`2. ${'b'.repeat(89)}… (chef)`)
    expect(lignes[30]).toBe('30. règle 29 (chef)')
  })
})

describe('ajouterLots : 20 lots ouverts au plus', () => {
  it('le vingtième entre, le suivant est refusé ; un lot fait libère sa place', () => {
    const p = plan(19)
    expect(ajouterLots(p, [lot(20)]).ok).toBe(true)
    expect(erreur(ajouterLots(p, [lot(20), lot(21)]))).toContain(
      '19 lots encore ouverts + 2 ajouté(s) : 20 lots ouverts au plus'
    )
    p.lots[0].etat = 'fait'
    expect(ajouterLots(p, [lot(20), lot(21)]).ok).toBe(true)
  })
})
