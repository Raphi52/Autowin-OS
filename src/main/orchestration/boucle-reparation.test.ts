import { describe, expect, it } from 'vitest'
import { deciderDuPassage, type EtatDeBoucleDeReparation } from './boucle-reparation'
import { PLAFOND_FERME_REPARATIONS } from './orchestration-budget'

/**
 * Plafond ferme de la boucle de réparation avant escalade avec motif explicite.
 *
 * Entrées qui feraient échouer ces tests si la correction était fausse :
 * - `jusquAuVert: true` avec des refus qui changent à chaque passage (ex. code de sortie distinct)
 *   pendant `PLAFOND_FERME_REPARATIONS` passages : échoue si `deciderDuPassage` laisse tourner sans
 *   borne en mode jusqu'au vert ;
 * - alternance A → B → A → B (jamais 3 refus identiques consécutifs) jusqu'au plafond ferme : échoue
 *   si seul le détecteur de refus identiques consécutifs arrête la boucle ;
 * - `plafondFerme: Number.POSITIVE_INFINITY` : échoue si un appelant peut neutraliser la borne ;
 * - jumeau juste sous la borne (`attempt = plafondFerme - 2`) avec un refus qui change : échoue si
 *   le plafond coupe un passage trop tôt.
 */
function jouerJusquAuPlafond(
  refusDuPassage: (attempt: number) => readonly string[],
  options: { plafondFerme?: number; jusquAuVert?: boolean; plafondDur?: number; max?: number } = {}
) {
  const max = options.max ?? PLAFOND_FERME_REPARATIONS + 10
  let etat: EtatDeBoucleDeReparation = { motifsPrecedents: [], refusIdentiquesConsecutifs: 0 }
  for (let attempt = 0; attempt < max; attempt++) {
    const passage = deciderDuPassage({
      attempt,
      reparationsAccordees: 2,
      plafondDur: options.plafondDur ?? 24,
      motifsCourants: refusDuPassage(attempt),
      etat,
      jusquAuVert: options.jusquAuVert ?? true,
      ...(options.plafondFerme === undefined ? {} : { plafondFerme: options.plafondFerme })
    })
    if (passage.arret) return { passages: attempt + 1, arret: passage.arret }
    etat = passage.etatSuivant
  }
  return { passages: max, arret: undefined }
}

describe('boucle de réparation — plafond ferme avant escalade', () => {
  it('PLAFOND_FERME_REPARATIONS est un entier strictement positif et fini dans orchestration-budget', () => {
    expect(Number.isInteger(PLAFOND_FERME_REPARATIONS)).toBe(true)
    expect(PLAFOND_FERME_REPARATIONS).toBeGreaterThan(0)
    expect(Number.isFinite(PLAFOND_FERME_REPARATIONS)).toBe(true)
  })

  it('mode jusqu au vert : un refus qui change à chaque passage s’arrête au plafond ferme avec motif d’escalade', () => {
    const { passages, arret } = jouerJusquAuPlafond((attempt) => [
      `Vérification en échec : la commande de contrôle a rendu le code ${attempt + 1} (0 = réussi).`
    ])
    expect(passages).toBe(PLAFOND_FERME_REPARATIONS)
    expect(arret).toMatch(/plafond ferme/i)
    expect(arret).toMatch(/escalade/i)
    expect(arret).toContain(`${PLAFOND_FERME_REPARATIONS}`)
  })

  it('mode jusqu au vert : une alternance A / B / A / B s’arrête au plafond ferme configuré', () => {
    const { passages, arret } = jouerJusquAuPlafond(
      (attempt) => [attempt % 2 === 0 ? 'Vérification en échec : typecheck' : 'Vérification en échec : lint'],
      { plafondFerme: 6, max: 20 }
    )
    expect(passages).toBe(6)
    expect(arret).toMatch(/plafond ferme de 6 passage\(s\) atteint/i)
    expect(arret).toMatch(/escalade/i)
  })

  it('jumeau : juste sous le plafond ferme, un refus qui change continue', () => {
    const passage = deciderDuPassage({
      attempt: 4,
      reparationsAccordees: 2,
      plafondDur: 24,
      motifsCourants: ['Vérification en échec : code 5'],
      etat: { motifsPrecedents: ['Vérification en échec : code 4'], refusIdentiquesConsecutifs: 0 },
      jusquAuVert: true,
      plafondFerme: 6
    })
    expect(passage.arret).toBeUndefined()
  })

  it('une borne non finie (Infinity) retombe sur PLAFOND_FERME_REPARATIONS', () => {
    const { passages, arret } = jouerJusquAuPlafond(
      (attempt) => [`Vérification en échec : erreur ${attempt + 1}`],
      { plafondFerme: Number.POSITIVE_INFINITY }
    )
    expect(passages).toBe(PLAFOND_FERME_REPARATIONS)
    expect(arret).toMatch(/plafond ferme/i)
  })
})
