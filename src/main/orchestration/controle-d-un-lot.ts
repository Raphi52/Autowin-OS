import type { PlanDeLots, VuePlanDeLots } from '../../shared/plan-de-lots-contrats'
import { cleDuProjet } from '../git/file-par-projet'
import type { VerificationAvantPublication } from '../runs/run-autoclose'

/** Un plan arrêté ou remplacé ne jouera pas sa suite de fin : ses lots gardent la suite entière. */
const PLAN_QUI_FINIRA: ReadonlySet<string> = new Set([
  'en-cours',
  'suspendu-quota',
  'interrompu',
  'bloque'
])

/**
 * Tout le travail qui entre vient-il de lots de plan encore ouverts ? Seule leur suite de fin de plan
 * rattrape ce que des tests ciblés ne voient pas : le moindre doute rend `false`, donc la suite entière.
 * Un lot à branche n'entre pas dans la branche réunie que cette suite juge.
 */
export function vientDeLotsOuverts(
  planDuFil: ((fil: string) => VuePlanDeLots | undefined) | undefined,
  fils: readonly string[] | undefined
): fils is readonly string[] {
  if (!planDuFil || !fils?.length) return false
  return fils.every((fil) => {
    const vu = planDuFil(fil)
    if (vu?.role !== 'enfant' || !PLAN_QUI_FINIRA.has(vu.plan.statut)) return false
    const lot = vu.plan.lots.find((l) => l.rang === vu.rang)
    return lot !== undefined && lot.etat !== 'fait' && !lot.branche
  })
}

/** Des lots de plan travaillent-ils, ou attendent-ils d'entrer, dans le projet `cle` (`cleDuProjet`) ? */
export function desLotsTravaillent(plans: readonly PlanDeLots[], cle: string): boolean {
  return plans.some(
    ({ statut, dossier, lots }) =>
      dossier !== undefined &&
      PLAN_QUI_FINIRA.has(statut) &&
      lots.some(({ etat }) => etat === 'en-cours' || etat === 'attend-publication') &&
      cleDuProjet(dossier) === cle
  )
}

export interface ControleDUnLot {
  /** Le dernier contrôle vert de ce lot a joué toute la suite de son projet. */
  suiteEntiere: boolean
  /** Fichiers partis sans test ciblé : la suite de fin de plan les juge. */
  nonCouverts?: string[]
}

/** Ce qu'un contrôle laisse à faire à la fin du plan ; `undefined` : il n'apprend rien. */
export function controleANoter(v: VerificationAvantPublication): ControleDUnLot | undefined {
  if (v.statut === 'vert')
    return v.suiteDuProjet && !v.sansTest?.length
      ? { suiteEntiere: true }
      : {
          suiteEntiere: false,
          ...(v.aLaSuiteComplete?.length ? { nonCouverts: v.aLaSuiteComplete } : {})
        }
  if (v.statut === 'sans-objet' && v.aLaSuiteComplete?.length)
    return { suiteEntiere: false, nonCouverts: v.aLaSuiteComplete }
  return undefined
}
