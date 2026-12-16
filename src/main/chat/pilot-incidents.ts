import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { isDeliveredOrchestrationOutcome } from '../../shared/orchestration-outcome'
import { incidentFromPilotEvent } from './pilot-incident'
import type { RunPilotChatDeps } from './run-pilot-chat'

export function signalerIncident(
  pilotEvent: PilotEvent,
  conversationId: string | undefined,
  {
    activeChatTurns,
    notifyWatchdogWorkflowIncident
  }: Pick<RunPilotChatDeps, 'activeChatTurns' | 'notifyWatchdogWorkflowIncident'>
): void {
  if (!conversationId) return
  const structuredIncident = incidentFromPilotEvent({
    kind: pilotEvent.kind,
    name: pilotEvent.name,
    text: pilotEvent.kind === 'prompt-call' ? pilotEvent.error : pilotEvent.text,
    ok: pilotEvent.ok,
    data: pilotEvent.data,
    status: pilotEvent.kind === 'prompt-call' ? pilotEvent.status : undefined
  })
  // Un arrêt volontaire n'est pas une panne à réparer.
  if (structuredIncident && !activeChatTurns.wasDeliberatelyStopped(conversationId))
    notifyWatchdogWorkflowIncident(structuredIncident, conversationId)
}

/**
 * Pourquoi une orchestration `failed` a échoué. Un refus du contrôle final n'a pas de champ `error` :
 * ses motifs sont dans `gateReasons`. Sans eux, l'échec passait inaperçu et un lot de plan resté
 * dans sa copie était noté « fait », donc impossible à relancer.
 */
function raisonDeLEchec(issue: Record<string, unknown>): string {
  if (typeof issue.error === 'string' && issue.error.trim()) return issue.error
  const motifs = Array.isArray(issue.gateReasons)
    ? issue.gateReasons.filter((m): m is string => typeof m === 'string' && m.trim() !== '')
    : []
  if (motifs.length) return `refusé par le contrôle final : ${motifs.join(' ; ')}`
  return 'le travail lancé a échoué sans message'
}

interface Verification {
  complete: boolean
  evidence: string
}

function preuveDuResultat(event: PilotEvent): Verification | undefined {
  if (
    event.name !== 'orchestrate' ||
    event.ok === false ||
    !event.data ||
    typeof event.data !== 'object'
  )
    return
  const outcome = event.data as Record<string, unknown>
  if (!isDeliveredOrchestrationOutcome(outcome)) return
  const preuve = outcome.controleDuLot === true ? 'contrôles du lot réussis' : 'judge vert'
  return {
    complete: true,
    evidence:
      typeof outcome.runPath === 'string'
        ? `${preuve}, RUN ${outcome.runPath}`
        : `${preuve} et gate validée`
  }
}

/** L'issue du travail lancé et celle du tour qui en rend compte sont indépendantes. */
export class BilanDuPilote {
  verification?: Verification
  private echecOrchestration?: string
  private orchestrationReussie = false

  recevoir(event: PilotEvent): void {
    if (event.kind === 'result') this.verification = preuveDuResultat(event) ?? this.verification
    if (event.kind !== 'done' || !event.outcome) return
    const issue = event.outcome
    if (issue.status === 'failed') this.echecOrchestration = raisonDeLEchec(issue)
    if (isDeliveredOrchestrationOutcome(issue)) {
      const verdict = issue.verdictDuJuge as { valide?: unknown } | undefined
      this.orchestrationReussie = verdict?.valide !== false
    }
  }

  resultat(): {
    verification?: Verification
    echecOrchestration?: string
    orchestrationReussie?: boolean
  } {
    const { verification, echecOrchestration, orchestrationReussie } = this
    return {
      verification,
      ...(echecOrchestration ? { echecOrchestration } : {}),
      ...(orchestrationReussie && !echecOrchestration ? { orchestrationReussie } : {})
    }
  }
}
