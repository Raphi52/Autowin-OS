import { describe, expect, it } from 'vitest'
import { etatDuManifeste, motifDuManifeste } from './run-worktree-reconciliation'
import type { WorktreeRunRecord } from './worktree-run-state'

const manifeste = (de: Partial<WorktreeRunRecord>): WorktreeRunRecord => ({
  version: 1,
  repoId: 'depot',
  runId: 'r',
  agentName: 'Builder',
  worktreePath: '/wt/r',
  baseBranch: 'main',
  baseSha: '1'.repeat(40),
  verdict: 'green',
  publication: 'blocked',
  files: [],
  createdAtMs: 1,
  updatedAtMs: 2,
  ...de
})
const conflit = { conflictBaseSha: '1'.repeat(40), conflictAgentSha: '2'.repeat(40) }

describe('ce qu’un manifeste dit au redémarrage', () => {
  it.each([
    ['copie sans manifeste', undefined, 'blocked', 'merge-failed'],
    ['publication complète', { publication: 'complete' }, 'merged', undefined],
    ['fusion refusée', { detail: 'CONFLICT (content)' }, 'blocked', 'merge-failed'],
    [
      'verrou tenu par une autre publication',
      { detail: "Unable to create 'x/.git/index.lock': File exists" },
      'blocked',
      'base-in-progress'
    ],
    ['motif enregistré', { attentionReason: 'base-dirty' }, 'blocked', 'base-dirty'],
    ['conflit complet', conflit, 'conflict', 'merge-failed'],
    [
      'conflit sans ses deux bornes',
      { conflictBaseSha: '1'.repeat(40) },
      'blocked',
      'merge-failed'
    ],
    // Aucune fusion n'a eu lieu : on n'en invente pas le refus.
    ['run coupé par un arrêt', { verdict: 'interrupted' }, 'interrupted', undefined],
    ['run encore noté en cours', { verdict: 'running' }, 'interrupted', undefined],
    [
      'run refusé, copie gardée',
      { verdict: 'red', publication: 'not-requested' },
      'ready',
      undefined
    ],
    ['solution retenue', { publication: 'held' }, 'ready', undefined]
  ] as Array<[string, Partial<WorktreeRunRecord> | undefined, string, string | undefined]>)(
    '%s',
    (_cas, de, etat, motif) => {
      const record = de && manifeste(de)
      expect([etatDuManifeste(record), motifDuManifeste(record)]).toEqual([etat, motif])
    }
  )
})
