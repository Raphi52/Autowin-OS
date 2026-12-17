import { describe, expect, it, vi } from 'vitest'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import { publicationExacte } from './run-worktree-finalisation'
import type { FinalizeResult } from './worktree-manager'

const BASE = '1'.repeat(40)
const PUBLIE = '3'.repeat(40)

function coordinateur(gestes: Record<string, unknown>): RunWorktreeCoordinator {
  return new RunWorktreeCoordinator({
    manager: {
      listAgentIds: () => [],
      hasActiveProcesses: () => false,
      changedFiles: () => ['a.ts'],
      changedFilesAsync: async () => ['a.ts'],
      describe: () => ({ workspacePath: '/repo', baseBranch: 'main', baseSha: BASE }),
      acquire: (runId: string) => `/wt/${runId}`,
      ...gestes
    } as never,
    sansRecuperation: true
  })
}

describe('la tâche du run décrit le changement dans l’historique', () => {
  const merged = (agentId: string): FinalizeResult => ({
    outcome: 'merged',
    agentId,
    committed: true
  })

  it.each(['finalize', 'finalizeAsync'] as const)('%s la reçoit', async (geste) => {
    const fusion = vi.fn((runId: string, _options: object) => merged(runId))
    const co = coordinateur({ [geste]: fusion })
    co.begin('run-decrit', 'Builder', true, { task: 'Corriger le glossaire' })

    await co.endAsync('run-decrit')

    expect(fusion.mock.calls[0][1]).toMatchObject({
      baseBranch: 'main',
      task: 'Corriger le glossaire'
    })
  })
})

describe('retenir un travail sans jamais le perdre', () => {
  it('une copie qu’on n’a pas pu mesurer n’est pas une copie vide : elle n’est pas rangée', async () => {
    const preserverEtLiberer = vi.fn(() => ({ outcome: 'libere' }))
    const co = coordinateur({
      finalizeAsync: vi.fn(),
      changedFilesAsync: async () => {
        throw new Error('git ne répond pas')
      },
      preserverEtLiberer
    })
    co.begin('run-illisible', 'Builder', true)

    await expect(co.endAsync('run-illisible', { merge: false })).rejects.toThrow(
      'git ne répond pas'
    )
    expect(preserverEtLiberer).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'copie vide rangée, pleine triée, solution retenue et run suspendu intacts (Worker git : %s)',
    async (worker) => {
      let fichiers: string[] = []
      const preserverEtLiberer = vi.fn((_runId: string) => ({ outcome: 'libere' }))
      const marquerTravailTrie = vi.fn((_runId: string) => true)
      const finalize = vi.fn()
      const co = coordinateur({
        finalize,
        finalizeAsync: worker ? finalize : undefined,
        changedFiles: () => fichiers,
        changedFilesAsync: worker ? async () => fichiers : undefined,
        preserverEtLiberer,
        marquerTravailTrie
      })
      const finir = async (runId: string, ecrits: string[], options: object): Promise<void> => {
        fichiers = ecrits
        co.begin(runId, 'Builder', true)
        await co.endAsync(runId, { merge: false, ...options })
      }

      await finir('vide', [], {})
      await finir('plein', ['a.ts'], {})
      await finir('suspendu-vide', [], { suspendu: true })
      await finir('retenu-vide', [], { retainGreen: true })
      await finir('suspendu-plein', ['a.ts'], { suspendu: true })

      expect(preserverEtLiberer.mock.calls).toEqual([['vide']])
      expect(marquerTravailTrie.mock.calls).toEqual([['plein']])
      expect(finalize).not.toHaveBeenCalled()
    }
  )
})

describe('publicationExacte — des bornes prouvées, ou rien', () => {
  const preparee = { baseSha: BASE, agentSha: '2'.repeat(40) }
  const merged = { outcome: 'merged', agentId: 'r', committed: true } as const
  const reste: FinalizeResult = {
    outcome: 'cleanup-pending',
    agentId: 'r',
    files: [],
    publishedSha: PUBLIE
  }

  it('la fusion dit ses deux bornes : elles priment', () => {
    const issue = { ...merged, baseSha: '9'.repeat(40), publishedSha: PUBLIE }
    expect(publicationExacte({}, issue, preparee)).toEqual({
      baseSha: '9'.repeat(40),
      agentSha: PUBLIE
    })
  })

  it('une fusion muette retombe sur ce qui a été préparé', () => {
    expect(publicationExacte({}, merged, preparee)).toBe(preparee)
    expect(publicationExacte({}, merged, undefined)).toBeUndefined()
  })

  it('copie restante : la base connue la plus sûre, sinon aucune livraison', () => {
    expect(publicationExacte({}, reste, preparee)).toEqual({ baseSha: BASE, agentSha: PUBLIE })
    expect(publicationExacte({ publicationBaseSha: BASE }, reste, undefined)).toEqual({
      baseSha: BASE,
      agentSha: PUBLIE
    })
    expect(publicationExacte({}, reste, undefined)).toBeUndefined()
  })
})
