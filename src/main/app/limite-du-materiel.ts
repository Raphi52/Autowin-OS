/**
 * LA LIMITE DU MATÉRIEL — la seule règle qui dit à Autowin jusqu'où il peut charger le poste.
 *
 * Tout ce qui lance du travail seul (lots d'un plan, quêtes enchaînées) va aussi vite que cette limite le
 * permet, sans autre frein de nombre. Une limite de charge ne s'écrit nulle part ailleurs.
 *
 *  - Processeur : Windows le tient pour tous les agents réunis (`survivable-spawn.ts`, qui lit
 *    `PART_AUTORISEE`). Un départ de plus ralentit les autres sans rien saturer : il n'a pas à attendre.
 *  - Mémoire : Windows ne la borne pas sans tuer l'agent qui dépasse. Elle se contrôle donc AVANT un départ.
 */
import { freemem, totalmem } from 'node:os'

/** Part du processeur et de la mémoire qu'Autowin peut occuper, en pour cent. */
export const PART_AUTORISEE = 80

/** Ce qu'un agent prend avec ses contrôles : un typage seul occupe 1,1 Go. */
const MEMOIRE_D_UN_AGENT = 1.5 * 1024 ** 3
/** Un agent met ce temps à occuper sa mémoire : d'ici là, la mesure ne le voit pas. */
const MONTEE_MS = 2 * 60_000

export interface LimiteDuMateriel {
  /** Un agent de plus tient-il sous la limite ? Oui : sa place est comptée, il doit partir aussitôt. */
  prendrePlace: () => boolean
}

export function creerLimiteDuMateriel(
  mesures: { libre: () => number; total: () => number; maintenant: () => number } = {
    libre: freemem,
    total: totalmem,
    maintenant: Date.now
  }
): LimiteDuMateriel {
  let departs: number[] = []
  return {
    prendrePlace: () => {
      const maintenant = mesures.maintenant()
      departs = departs.filter((depart) => maintenant - depart < MONTEE_MS)
      const total = mesures.total()
      const prise = total - mesures.libre() + (departs.length + 1) * MEMOIRE_D_UN_AGENT
      if (prise > (total * PART_AUTORISEE) / 100) return false
      departs.push(maintenant)
      return true
    }
  }
}

/** Celle du poste : une seule pour toute l'app, sinon deux lanceurs compteraient chacun la même place libre. */
export const limiteDuMateriel = creerLimiteDuMateriel()
