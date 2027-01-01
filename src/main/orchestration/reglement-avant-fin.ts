import {
  commandesDePreuve,
  detailDuConflitRegle,
  phraseDuConflitRegle,
  type RepriseDuBuild
} from '../store/reglement-de-conflit'
import type { ExecutionQuote } from './execution-quote'
import {
  costOfTrace,
  type OrchestrationResult,
  type OrchestrationStep,
  type RunWorktrees
} from './orchestrator-contrats'

/**
 * Un lot n'a droit à aucune réparation, et sa dépense peut être bloquée. L'appel du règlement est donc
 * accordé ici, explicitement et un par un : une place de plus, et la part de dépense d'UN appel du
 * devis. `maxRecoveries` ne bouge pas, aucune autre reprise ne s'ouvre.
 */
export function accorderUnAppelDePlus({ limits }: Pick<ExecutionQuote, 'limits'>): void {
  if (limits.spendEnforcement === 'blocking') {
    const part = Math.max(1, limits.maxProviderCalls)
    limits.maxTotalTokens += Math.ceil(limits.maxTotalTokens / part)
    limits.maxFreshTokens += Math.ceil(limits.maxFreshTokens / part)
    if (limits.maxUsd !== null) limits.maxUsd += limits.maxUsd / part
  }
  limits.maxProviderCalls += 1
  limits.maxAgents += 1
}

/**
 * Avant la fin d'un travail validé : si la branche principale a changé les mêmes lignes, l'agent qui
 * l'a écrit règle ces zones. Rend la raison quand le conflit n'a pas pu être réglé : le refus habituel
 * suit alors, avec elle. Rejette si l'utilisateur arrête le travail.
 */
export async function reglerAvantLaFin(e: {
  worktrees?: RunWorktrees
  runId: string
  task: string
  result: OrchestrationResult
  reprendre?: RepriseDuBuild
  signal?: AbortSignal
  quote?: ExecutionQuote
  onStep?: (step: OrchestrationStep) => void
}): Promise<string | undefined> {
  const { result, reprendre, quote } = e
  if (!e.worktrees?.reglerLeConflit) return undefined
  const issue = await e.worktrees.reglerLeConflit(e.runId, {
    task: e.task,
    preuves: commandesDePreuve(result.phaseOutputs.flatMap((p) => p.executionEvidence ?? [])),
    ...(reprendre
      ? {
          reprendre: (consigne, signal) => {
            if (quote) accorderUnAppelDePlus(quote)
            return reprendre(consigne, signal)
          }
        }
      : {}),
    ...(e.signal ? { signal: e.signal } : {})
  })
  // Un règlement refusé a été payé lui aussi.
  result.costUsd = costOfTrace(result.trace)
  if (issue.etat === 'sans-conflit') return undefined
  const detail =
    issue.etat === 'regle'
      ? detailDuConflitRegle(issue.conflit)
      : `Conflit non réglé avant l’entrée : ${issue.motif}.`
  const etape: OrchestrationStep = { step: 'gate', role: 'gate', detail, auJournal: true }
  result.trace.push(etape)
  e.onStep?.(etape)
  if (issue.etat === 'refuse') return detail
  // Un second règlement, après l'attente dans la file, s'ajoute au premier.
  const phrase = phraseDuConflitRegle(issue.conflit)
  result.conflitRegle = result.conflitRegle ? `${result.conflitRegle}\n${phrase}` : phrase
  return undefined
}

/** Un conflit réglé n'est annoncé que si le travail est vraiment entré. */
export function annoncerLeReglement(result: OrchestrationResult, integre: boolean): boolean {
  if (!result.conflitRegle) return false
  if (!integre) {
    delete result.conflitRegle
    return false
  }
  result.result = `${result.result.trimEnd()}\n\n${result.conflitRegle}`
  return true
}
