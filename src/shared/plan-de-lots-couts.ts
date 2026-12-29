import type { PlanDeLots } from './plan-de-lots-contrats'

/**
 * LA DÉPENSE RÉELLE D'UN PLAN, montrée au chef à chaque réveil. Aucune estimation ni alerte de
 * dépassement (choix de l'utilisateur, 2026-12-29 : estimer un budget ne lui sert à rien) : ces
 * calculs constatent, ils ne prévoient et ne bloquent rien.
 */
export interface CoutDuPlan {
  /** Dépensé dans les fils des lots de ce plan. */
  lotsUsd: number
  /** Dépensé dans le fil chef depuis sa création (il peut porter des tours d'avant le plan). */
  chefUsd?: number
}

/** Ce que coûte la dépense d'un fil, telle que le registre des coûts la tient ; `undefined` : rien. */
export type DepenseDuFil = (fil: string) => number | undefined

const dollars = (usd: number): string =>
  usd >= 10 ? `${Math.round(usd)} $` : `${(Math.round(usd * 100) / 100).toFixed(2)} $`

/**
 * La dépense réelle d'un plan : ses fils de lots, et le fil chef à part. Un plan importé d'un autre
 * poste y ajoute ce qui y a été dépensé avant l'export (`depenseAvantImport`).
 */
export function coutDuPlan(plan: PlanDeLots, depense: DepenseDuFil): CoutDuPlan {
  const fils = new Set(plan.lots.map((l) => l.fil).filter((f): f is string => Boolean(f)))
  let lotsUsd = plan.depenseAvantImport?.lotsUsd ?? 0
  for (const fil of fils) lotsUsd += depense(fil) ?? 0
  const ici = depense(plan.chef)
  const avant = plan.depenseAvantImport?.chefUsd
  const chefUsd = ici === undefined && avant === undefined ? undefined : (ici ?? 0) + (avant ?? 0)
  return { lotsUsd, ...(chefUsd !== undefined ? { chefUsd } : {}) }
}

/** La ligne du réveil : ce que le plan a dépensé. */
export function texteCoutDuPlan(cout: CoutDuPlan): string {
  return (
    `Dépensé jusqu’ici : ${dollars(cout.lotsUsd)} dans les fils des lots` +
    (cout.chefUsd !== undefined ? `, plus ${dollars(cout.chefUsd)} dans ton fil.` : '.')
  )
}
