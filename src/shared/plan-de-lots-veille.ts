import {
  REPARATIONS_DE_LOT_MAX,
  type LotDuPlan,
  type PlanDeLots,
  type StatutDuPlan
} from './plan-de-lots-contrats'
import { attendLaRepriseDeLApp, echecQueLAppReprend } from './plan-de-lots-preuves'
import { refaireLaRelecture, relancerLot } from './plan-de-lots-transitions'

/**
 * UN PLAN NE S'ENDORT PAS (2026-12-30, demande de l'utilisateur : « je ne veux jamais qu'un lot se bloque
 * pour un redémarrage ou n'importe quelle raison »). Chaque reprise du plan partait d'un événement : fin
 * d'un tour, publication, démarrage. L'événement manqué, plus rien ne bougeait et l'utilisateur
 * débloquait à la main. Une passe périodique regarde donc l'état lui-même et relance ce qui est à l'arrêt.
 *
 * Restent immobiles : ce que l'utilisateur a arrêté, un refus sans relance, et ce qui est trop ancien.
 */

/** Au-delà, l'utilisateur est passé à autre chose : un vieux plan ne se réveille pas tout seul. */
export const VEILLE_ANCIENNETE_MAX_MS = 24 * 60 * 60_000
/** Un échec s'essaie de nouveau après ce répit : une panne passagère (disque lent, git) l'a peut-être causé. */
export const REPIT_AVANT_RELANCE_MS = 5 * 60_000
/** Une reprise encore en file après ce délai est remplacée par un lancement direct. */
export const REPRISE_EN_FILE_MAX_MS = 30 * 60_000
/** Un lot « en cours » que personne ne fait avancer depuis ce délai a perdu son agent. */
export const LOT_SANS_AGENT_MS = 10 * 60_000
export const RAPPEL_AU_CHEF_MS = 30 * 60_000
export const RAPPELS_AU_CHEF_MAX = 3
export const RELECTURES_REFAITES_MAX = 3

const VIVANTS: ReadonlySet<StatutDuPlan> = new Set(['en-cours', 'bloque'])

const recent = (instant: number | undefined, maintenant: number): boolean =>
  instant !== undefined && maintenant - instant < VEILLE_ANCIENNETE_MAX_MS

/** Le lot repart à la place de son agent perdu ; la reprise d'origine, si elle arrive, ne part plus. */
function relancerSansAgent(plan: PlanDeLots, lot: LotDuPlan): PlanDeLots | undefined {
  const r = relancerLot(
    {
      ...plan,
      lots: plan.lots.map((l) => (l.rang === lot.rang ? { ...l, etat: 'interrompu' } : l))
    },
    lot.rang
  )
  if (!r.ok) return undefined
  return {
    ...r.plan,
    lots: r.plan.lots.map((l) =>
      l.rang === lot.rang && lot.tour && !l.reprisesAbandonnees?.includes(lot.tour)
        ? { ...l, reprisesAbandonnees: [...(l.reprisesAbandonnees ?? []), lot.tour] }
        : l
    )
  }
}

/**
 * Le plan, une fois remis en file tout lot à l'arrêt que l'app sait reprendre ; le même objet si rien ne
 * change. `sansAgent` : rangs « en cours » dont le fil est muet depuis `LOT_SANS_AGENT_MS`.
 */
export function reveillerLesLots(
  plan: PlanDeLots,
  maintenant: number,
  sansAgent: ReadonlySet<number> = new Set()
): { plan: PlanDeLots; relances: number[] } {
  if (!VIVANTS.has(plan.statut)) return { plan, relances: [] }
  let suivant = plan
  const relances: number[] = []
  for (const lot of plan.lots) {
    let relance: PlanDeLots | undefined
    if (lot.etat === 'interrompu') {
      const r = relancerLot(suivant, lot.rang)
      relance = r.ok ? r.plan : undefined
    } else if (lot.etat === 'echec') relance = relancerApresRepit(suivant, lot, maintenant)
    else if (lot.etat === 'en-cours' && sansAgent.has(lot.rang))
      relance = relancerSansAgent(suivant, lot)
    if (!relance) continue
    suivant = relance
    relances.push(lot.rang)
  }
  return { plan: suivant, relances }
}

function relancerApresRepit(
  plan: PlanDeLots,
  lot: LotDuPlan,
  maintenant: number
): PlanDeLots | undefined {
  const essai = lot.reparation?.essai ?? 0
  if (!echecQueLAppReprend(lot) || essai >= REPARATIONS_DE_LOT_MAX) return undefined
  if (!recent(lot.fin, maintenant) || maintenant - (lot.fin ?? 0) < REPIT_AVANT_RELANCE_MS)
    return undefined
  const r = relancerLot(plan, lot.rang)
  if (!r.ok) return undefined
  const reparation = { essai: essai + 1, raison: lot.raison ?? '' }
  return {
    ...r.plan,
    lots: r.plan.lots.map((l) => (l.rang === lot.rang ? { ...l, reparation } : l))
  }
}

/** Les lots « en cours » dont plus rien ne prouve qu'un agent travaille : à confirmer dans le temps. */
export function lotsMuets(plan: PlanDeLots, filOccupe: (fil: string) => boolean): LotDuPlan[] {
  if (!VIVANTS.has(plan.statut)) return []
  return plan.lots.filter((l) => l.etat === 'en-cours' && l.fil && !filOccupe(l.fil))
}

/** Un lot que seul le chef peut faire avancer, et combien de rappels il vaut. */
function rappelsPermis(lot: LotDuPlan): number {
  if (lot.relanceManuelle) return 0
  if (lot.etat === 'a-recevoir') return RAPPELS_AU_CHEF_MAX
  if (lot.etat === 'echec') return echecDuRessortDuChef(lot) ? RAPPELS_AU_CHEF_MAX : 0
  // Le chef attend peut-être lui-même l'utilisateur : un rappel suffit.
  if (lot.etat === 'attend-chef') return 1
  if (lot.etat === 'attend-publication') return attendLaRepriseDeLApp(lot.raison) ? 0 : 1
  return 0
}

const echecDuRessortDuChef = (lot: LotDuPlan): boolean =>
  echecQueLAppReprend(lot) || /^le fil se déclare bloqué/u.test(lot.raison ?? '')

/** Les lots qui attendent le chef depuis trop longtemps, un palier de `RAPPEL_AU_CHEF_MS` par rappel. */
export function lotsARappeler(plan: PlanDeLots, maintenant: number): number[] {
  if (!VIVANTS.has(plan.statut) || plan.chefArrete) return []
  return plan.lots
    .filter((lot) => {
      const faits = lot.rappelsAuChef ?? 0
      return (
        faits < rappelsPermis(lot) &&
        recent(lot.fin, maintenant) &&
        maintenant - (lot.fin ?? 0) >= RAPPEL_AU_CHEF_MS * (faits + 1)
      )
    })
    .map((l) => l.rang)
}

export function noterRappels(plan: PlanDeLots, rangs: readonly number[]): PlanDeLots {
  return {
    ...plan,
    lots: plan.lots.map((l) =>
      rangs.includes(l.rang) ? { ...l, rappelsAuChef: (l.rappelsAuChef ?? 0) + 1 } : l
    )
  }
}

/**
 * Le contrôle final qui n'a pas pu se prononcer (juge muet, suite qui n'a pas démarré) se refait seul.
 * Un avis défavorable, lui, a parlé : `correctionDuJuge` s'en charge.
 */
export function relectureARefaire(plan: PlanDeLots, maintenant: number): PlanDeLots | undefined {
  const faites = plan.relecturesRefaites ?? 0
  if (plan.jugementFinal?.etat !== 'indisponible' || faites >= RELECTURES_REFAITES_MAX)
    return undefined
  if (!recent(Math.max(...plan.lots.map((l) => l.fin ?? 0)), maintenant)) return undefined
  const r = refaireLaRelecture(plan)
  return r.ok ? { ...r.plan, relecturesRefaites: faites + 1 } : undefined
}
