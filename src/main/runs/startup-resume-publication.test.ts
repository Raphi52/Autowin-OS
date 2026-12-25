import { describe, expect, it } from 'vitest'
import type { WorktreeAgentActivity } from '../../shared/worktree-activity-model'
import { publishedWorktreeProofForResume, repriseSansObjet } from './startup-resume-publication'

function activity(
  publication: WorktreeAgentActivity['publication'],
  verdict: WorktreeAgentActivity['verdict'] = 'green'
): WorktreeAgentActivity {
  return {
    agentId: 'run-published',
    agentName: 'terrain',
    state: 'merged',
    files: [],
    startedAtMs: 1,
    verdict,
    publication,
    publishedSha: 'a'.repeat(40)
  }
}

describe('reprise au démarrage - un travail déjà rendu dont la copie est rangée', () => {
  const copie = { ...activity('blocked'), worktreePath: 'D:/copies/run-published' }
  const sansObjet = (
    statut: Parameters<typeof repriseSansObjet>[1],
    copies = [copie],
    existe = false
  ): boolean => repriseSansObjet('run-published', statut, copies, () => existe)

  it.each(['completed', 'failed'] as const)('ne rouvre pas un tour %s', (statut) => {
    expect(sansObjet(statut)).toBe(true)
  })

  it('reprend tant que la copie est là : son travail attend peut-être d’entrer', () => {
    expect(sansObjet('completed', [copie], true)).toBe(false)
  })

  it.each(['streaming', 'interrupted', undefined] as const)(
    'laisse dire l’échec d’un tour coupé avant sa fin (%s)',
    (statut) => {
      expect(sansObjet(statut)).toBe(false)
    }
  )

  it('ne conclut rien sans fiche de copie', () => {
    expect(sansObjet('completed', [])).toBe(false)
  })
})

describe('reprise au demarrage - preuve de publication worktree', () => {
  it.each(['complete', 'published', 'cleanup-pending', 'held'] as const)(
    'interdit de relancer un pipeline deja terminal (%s)',
    (publication) => {
      expect(publishedWorktreeProofForResume('run-published', [activity(publication)])).toEqual({
        publication,
        publishedSha: 'a'.repeat(40)
      })
    }
  )

  it.each(['pending', 'integrating', 'blocked', 'not-requested'] as const)(
    'laisse reprenable un pipeline non publie (%s)',
    (publication) => {
      expect(
        publishedWorktreeProofForResume('run-published', [activity(publication)])
      ).toBeUndefined()
    }
  )

  it('ne croit jamais une publication terminale si le verdict nest pas vert', () => {
    expect(
      publishedWorktreeProofForResume('run-published', [activity('complete', 'interrupted')])
    ).toBeUndefined()
  })
})
