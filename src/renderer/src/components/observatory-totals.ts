import type { HarnessTimelineEvent } from './harness-timeline-model'
import { matchesQuickFilter } from './observatory-quick-filters'

/**
 * Agrégats d'une liste d'appels modèle, SOURCE UNIQUE pour le bandeau d'Observatory et pour
 * l'export. Ils vivaient en ligne dans `ObservatoryView.tsx` et ne sommaient que input/output/
 * cache/cost : la durée (portée par chaque appel, `PromptCallRecord.durationMs`) et les échecs
 * étaient jetés, alors que l'en-tête promet « les durées et les erreurs ».
 */
export interface ObservatoryTotalsCall {
  usage?: {
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    costUsd?: number
  }
  durationMs?: number
}

export interface ObservatoryTotals {
  calls: number
  input: number
  output: number
  cache: number
  cost: number
  /** Somme des durées MESURÉES. 0 avec des appels = durée non exposée, jamais « instantané ». */
  durationMs: number
  /** Événements que retient le filtre « Erreurs » : la tuile et la liste ne se contredisent pas. */
  errors: number
}

export function computeObservatoryTotals(
  // Volontairement TOLERANT : la vue passe des PromptCall, l export des objets deja serialises.
  // On ne LIT que les champs nommes ci-dessus.
  calls: readonly ObservatoryTotalsCall[],
  events: readonly HarnessTimelineEvent[]
): ObservatoryTotals {
  return calls.reduce<ObservatoryTotals>(
    (sum, call) => ({
      calls: sum.calls + 1,
      input: sum.input + (call.usage?.inputTokens ?? 0),
      output: sum.output + (call.usage?.outputTokens ?? 0),
      cache: sum.cache + (call.usage?.cacheReadTokens ?? 0),
      cost: sum.cost + (call.usage?.costUsd ?? 0),
      durationMs: sum.durationMs + (call.durationMs ?? 0),
      errors: sum.errors
    }),
    {
      calls: 0,
      input: 0,
      output: 0,
      cache: 0,
      cost: 0,
      durationMs: 0,
      errors: events.filter((event) => matchesQuickFilter(event, 'errors')).length
    }
  )
}

/** Durée lisible : « 1,2 s », « 3 min 04 s », « 7 h 03 min ». Rien à afficher si aucune durée n'est mesurée. */
export function formatObservatoryDuration(durationMs: number): string {
  if (durationMs <= 0) return ''
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`
  const dixiemes = Math.round(durationMs / 100)
  if (dixiemes < 600) return `${(dixiemes / 10).toFixed(1).replace('.', ',')} s`
  // Arrondi AVANT le découpage : sinon 119,6 s donnait « 1 min 60 s ».
  const secondes = Math.round(durationMs / 1000)
  const minutes = Math.floor(secondes / 60)
  if (minutes < 60) return `${minutes} min ${String(secondes % 60).padStart(2, '0')} s`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}
