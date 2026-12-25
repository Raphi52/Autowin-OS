import type { ChatTurnStatus } from '../../shared/chat-turn'
import type { WorktreeAgentActivity } from '../../shared/worktree-activity-model'

const TERMINAL_PUBLICATIONS = new Set<NonNullable<WorktreeAgentActivity['publication']>>([
  'complete',
  'published',
  'cleanup-pending',
  'held'
])

export interface PublishedWorktreeProof {
  publication: 'complete' | 'published' | 'cleanup-pending' | 'held'
  publishedSha?: string
}

/**
 * Preuve durable ecrite par le coordinateur AVANT qu'une publication Git puisse declencher le
 * hot-reload du main. Un checkpoint de phases ne doit jamais l'emporter sur cette frontiere.
 */
export function publishedWorktreeProofForResume(
  runId: string,
  activity: readonly WorktreeAgentActivity[]
): PublishedWorktreeProof | undefined {
  const run = activity.find((candidate) => candidate.agentId === runId)
  if (run?.verdict !== 'green' || !run.publication || !TERMINAL_PUBLICATIONS.has(run.publication)) {
    return undefined
  }
  return {
    publication: run.publication as PublishedWorktreeProof['publication'],
    ...(run.publishedSha ? { publishedSha: run.publishedSha } : {})
  }
}

/**
 * UN TRAVAIL DÉJÀ RENDU, DONT LA COPIE N'EXISTE PLUS, N'A RIEN À REPRENDRE.
 *
 * Un run refusé à l'entrée (conflit, fichier non commité) garde son point de reprise. Quand un autre fil
 * réunit ce travail à la main puis range la copie, la reprise au démarrage ne pouvait qu'échouer, et elle
 * repeignait en échec un tour conclu depuis des heures. Un lot de sept heures, déjà dans main, a été relancé
 * en entier sur cette foi (23/12/2026).
 *
 * Un tour coupé par la mort de l'app n'est pas concerné : son échec doit se dire une fois.
 */
export function repriseSansObjet(
  runId: string,
  statutDuTour: ChatTurnStatus | undefined,
  activity: readonly WorktreeAgentActivity[],
  existe: (chemin: string) => boolean
): boolean {
  if (statutDuTour !== 'completed' && statutDuTour !== 'failed') return false
  const copie = activity.find((candidate) => candidate.agentId === runId)?.worktreePath
  return copie !== undefined && !existe(copie)
}
