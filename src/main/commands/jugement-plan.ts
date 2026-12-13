import {
  isDeliveredOrchestrationOutcome,
  type OrchestrationOutcome
} from '../../shared/orchestration-outcome'
import type { AppCommandBus } from './commands'

// Un argument JSON du modèle ne peut ni désactiver son juge ni se faire passer pour le plan.
const appelFinal = Symbol('jugement du plan réuni')

export function jugementDuTour(
  bus: AppCommandBus,
  fil: string,
  tour: string | undefined,
  origine?: unknown
): 'lot' | 'final' | undefined {
  if (origine === appelFinal) return 'final'
  const vu = bus.plansDeLots?.planDuFil?.(fil)
  if (vu?.role !== 'enfant') return
  const lot = vu.plan.lots.find((l) => l.rang === vu.rang && l.fil === fil)
  // Le premier appel peut précéder le retour de lancerDansConversation et donc la pose du tour.
  return lot?.etat === 'en-cours' && (!lot.tour || lot.tour === tour) ? 'lot' : undefined
}

/** Le compte rendu d'une relecture peut être livré même si le travail relu a été refusé. */
export async function jugerPlan(
  bus: Pick<AppCommandBus, 'exec'>,
  chef: string,
  tache: string
): Promise<{ ok: boolean; detail: string }> {
  const reponse = await bus.exec('orchestrate', { task: tache, origine: appelFinal }, chef)
  if (!reponse.ok) throw new Error(reponse.error || 'Juge du plan indisponible.')
  const issue = (reponse.data ?? {}) as OrchestrationOutcome
  const verdict = issue.verdictDuJuge as { valide?: unknown } | undefined
  const motifs = Array.isArray(issue.gateReasons) ? issue.gateReasons.join(' · ') : ''
  const resultat = typeof issue.result === 'string' ? issue.result.trim() : ''
  if (verdict?.valide === true && isDeliveredOrchestrationOutcome(issue))
    return { ok: true, detail: 'Le juge a validé le plan réuni.' }
  const detail = [motifs, resultat].filter(Boolean).join(' — ').slice(0, 2000)
  if (verdict?.valide !== false)
    throw new Error(motifs || 'Aucune validation exploitable du plan par le juge.')
  return { ok: false, detail: detail || 'Le juge a refusé le travail réuni.' }
}
