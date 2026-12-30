import { describe, expect, it } from 'vitest'
import { creerPlan, lirePlanDeLots, type PlanDeLots } from './plan-de-lots'
import { annonceDAccord, correctionDuJuge } from './plan-de-lots-correction'
import {
  butDuPlan,
  planAvecMaquette,
  raisonDAttenteDePublication,
  verifierPreuveEtEcart
} from './plan-de-lots-preuves'

const CONTEXTE =
  'Passer chaque domaine au modèle neuf, un lot par domaine. Décidé : chaque lot écrit sa migration et son import.'

function plan(champs: Partial<PlanDeLots> = {}): PlanDeLots {
  const lu = lirePlanDeLots({
    titre: 'Domaines',
    contexte: CONTEXTE,
    lots: [1, 2].map((n) => ({
      titre: `Domaine ${n}`,
      demande: `/build passe le domaine ${n} au modèle neuf`,
      critere: 'le domaine lit le modèle neuf et son contrôle rend 0',
      fichiers: [`src/domaine-${n}.ts`]
    }))
  })
  if (!lu.ok) throw new Error(lu.erreur)
  return {
    ...creerPlan(lu.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 0 }),
    statut: 'en-cours',
    ...champs
  }
}

describe('raisonDAttenteDePublication : ce que l’utilisateur lit', () => {
  it('accorde selon le nombre de fichiers, et dit à qui le commit est demandé', () => {
    expect(raisonDAttenteDePublication([])).toContain(
      ': des fichiers sont modifiés sans commit dans le dossier partagé'
    )
    expect(raisonDAttenteDePublication(['a.ts'])).toContain(': a.ts est modifié sans commit')
    const deux = raisonDAttenteDePublication(['a.ts', 'b.ts'], ['conv-2', 'conv-3'])
    expect(deux).toContain(': a.ts, b.ts sont modifiés sans commit')
    expect(deux).toMatch(
      /Il partira seul dès qu’ils seront commités\. Commit demandé à conv-2, conv-3\.$/
    )
    expect(raisonDAttenteDePublication(['a.ts'], [])).toMatch(
      / À commiter par l’utilisateur : aucun fil connu ne les tient\.$/
    )
  })
})

describe('butDuPlan et planAvecMaquette', () => {
  it('400 caractères entiers, coupés au-delà', () => {
    expect(butDuPlan(plan({ contexte: `But : ${'b'.repeat(400)}\nsuite` }))).toBe('b'.repeat(400))
    expect(butDuPlan(plan({ contexte: 'b'.repeat(401) }))).toBe(`${'b'.repeat(399)}…`)
  })

  it('sans contexte, le but est le titre et aucune maquette n’est supposée', () => {
    const nu = plan({ contexte: undefined })
    expect(butDuPlan(nu)).toBe('Domaines')
    expect(planAvecMaquette(nu)).toBe(false)
    expect(planAvecMaquette({ ...nu, titre: 'Suivre la Maquette' })).toBe(true)
    expect(planAvecMaquette(plan({ contexte: 'comparer à la maquette' }))).toBe(true)
  })
})

describe('verifierPreuveEtEcart : bornes', () => {
  const verifier = (preuve: unknown, ecart: unknown): ReturnType<typeof verifierPreuveEtEcart> =>
    verifierPreuveEtEcart(plan(), { du: 'du lot 1', sujet: 'le lot 1' }, preuve, ecart)

  it('la preuve fait 20 caractères au moins, espaces resserrés', () => {
    expect(verifier('p'.repeat(20), 'aucun').ok).toBe(true)
    expect(verifier('p'.repeat(19), 'aucun').ok).toBe(false)
    expect(verifier(`${'p'.repeat(10)}          ${'p'.repeat(8)}`, 'aucun').ok).toBe(false)
  })

  it('l’écart tient 300 caractères, coupé au-delà ; « aucun » n’en laisse pas', () => {
    const lu = (ecart: string): unknown => {
      const r = verifier('p'.repeat(20), ecart)
      return r.ok ? r.champs.sousLeBut : r.erreur
    }
    expect(lu('e'.repeat(300))).toBe('e'.repeat(300))
    expect(lu('e'.repeat(301))).toBe(`${'e'.repeat(299)}…`)
    expect(lu('Aucun.')).toBeUndefined()
    expect(lu('aucun, sauf le menu')).toMatch(/« ecart » ambigu/)
  })
})

describe('la correction demandée par le contrôle final', () => {
  const refuse = (corrections?: number, objections = ['le menu manque']): PlanDeLots => {
    const p = plan({
      statut: 'bloque',
      jugementFinal: { etat: 'refuse', detail: 'des défauts', objections },
      ...(corrections === undefined ? {} : { correctionsDuJuge: corrections })
    })
    return { ...p, lots: p.lots.map((l) => ({ ...l, etat: 'fait' })) }
  }

  it('le rappel d’un essai manqué ne vient qu’à partir du deuxième ; trois essais au plus', () => {
    const rappel = 'La correction précédente n’a pas suffi'
    const premier = correctionDuJuge(refuse())
    expect(premier?.plan.lots[2].demande).not.toContain(rappel)
    expect(premier?.plan.correctionsDuJuge).toBe(1)
    expect(premier?.annonce).toContain('1 défaut à corriger')
    const second = correctionDuJuge(refuse(1, ['le menu manque', 'le titre est faux']))
    expect(second?.plan.lots[2].demande).toContain(rappel)
    expect(second?.annonce).toContain('2 défauts à corriger')
    expect(correctionDuJuge(refuse(2))?.plan.correctionsDuJuge).toBe(3)
    expect(correctionDuJuge(refuse(3))).toBeUndefined()
  })

  it('l’annonce garde 400 caractères d’un défaut, coupé au-delà', () => {
    expect(correctionDuJuge(refuse(0, ['D'.repeat(400)]))?.annonce).toMatch(/1\. D{400}$/)
    expect(correctionDuJuge(refuse(0, ['D'.repeat(401)]))?.annonce).toMatch(/1\. D{400}…$/)
  })

  it('l’accord compte les corrections, au singulier puis au pluriel', () => {
    const accord = (n?: number): string | undefined =>
      annonceDAccord(
        plan({ jugementFinal: { etat: 'accepte', detail: 'bon' }, correctionsDuJuge: n })
      )
    expect(accord()).toBeUndefined()
    expect(accord(1)).toContain('après 1 correction. Le plan « Domaines » est terminé.')
    expect(accord(2)).toContain('après 2 corrections. Le plan')
  })
})
