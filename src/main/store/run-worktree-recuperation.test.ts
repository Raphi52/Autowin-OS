import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import { planDeReprise } from './run-worktree-recuperation'
import type { RunSuivi } from './run-worktree-suivi'
import type { FinalizeResult } from './worktree-manager'
import type { WorktreeRunRecord } from './worktree-run-state'

const BASE = '1'.repeat(40)
const AGENT = '2'.repeat(40)
const PUBLIE = '3'.repeat(40)

function manifeste(runId: string, de: Partial<WorktreeRunRecord> = {}): WorktreeRunRecord {
  return {
    version: 1,
    repoId: 'depot',
    runId,
    agentName: 'Builder',
    worktreePath: `C:/absent/agent__${runId}`,
    baseBranch: 'main',
    baseSha: BASE,
    verdict: 'green',
    publication: 'pending',
    files: [],
    createdAtMs: 1,
    updatedAtMs: 2,
    ...de
  }
}

const ouverts: RunWorktreeCoordinator[] = []

/** Un coordinateur sur des manifestes en mémoire, dont git « tourne dans un Worker ». */
function demarrer(
  manifestes: WorktreeRunRecord[],
  gestes: Record<string, unknown>
): RunWorktreeCoordinator {
  const etat = new Map(manifestes.map((record) => [record.runId, record]))
  const coordinateur = new RunWorktreeCoordinator({
    manager: {
      listAgentIds: () => [...etat.keys()],
      hasActiveProcesses: () => false,
      changedFiles: () => [],
      changedFilesAsync: async () => [],
      validateRecoveryContext: () => ({ ok: true }),
      operationsAreIsolated: () => true,
      recoveryInventoryAsync: async () => ({
        residues: { cleaned: 0, recovered: [], blocked: [] },
        agents: [...etat.keys()].map((agentId) => ({ agentId, active: false, changedFiles: [] }))
      }),
      ...gestes
    } as never,
    stateStore: {
      list: () => [...etat.values()],
      get: (id: string) => etat.get(id),
      getAsync: async (id: string) => etat.get(id),
      dernierConnu: (id: string) => etat.get(id),
      save: (record: WorktreeRunRecord) => etat.set(record.runId, record),
      remove: (id: string) => etat.delete(id)
    } as never,
    pointsDeRepriseVivants: () => new Set<string>()
  })
  ouverts.push(coordinateur)
  return coordinateur
}

afterEach(() => {
  for (const coordinateur of ouverts.splice(0)) coordinateur.arreterLeBalayageAutomatique()
})

describe('publications reprises après un incident', () => {
  it('attendent leur tour, entre elles et avec une fin de run : jamais deux dans la base', async () => {
    let enCours = 0
    let maximum = 0
    const ordre: string[] = []
    const co = demarrer([manifeste('repris-1'), manifeste('repris-2')], {
      prepareAsync: async (runId: string) => ({
        path: `/wt/${runId}`,
        context: { workspacePath: '/repo', baseBranch: 'main', baseSha: BASE }
      }),
      finalizeAsync: async (runId: string): Promise<FinalizeResult> => {
        maximum = Math.max(maximum, ++enCours)
        await new Promise((resoudre) => setTimeout(resoudre, 10))
        enCours--
        ordre.push(runId)
        return { outcome: 'merged', agentId: runId, committed: true, publishedSha: PUBLIE }
      }
    })
    await co.beginAsync('neuf', 'Builder', true)

    const fin = co.endAsync('neuf')
    await vi.waitFor(() => expect(ordre).toHaveLength(3))

    expect(await fin).toMatchObject({ outcome: 'merged' })
    expect([...ordre].sort()).toEqual(['neuf', 'repris-1', 'repris-2'])
    expect(maximum).toBe(1)
  })

  it('un échec dans la file ne retient pas la reprise suivante', async () => {
    const co = demarrer([manifeste('casse'), manifeste('sain')], {
      finalizeAsync: async (runId: string): Promise<FinalizeResult> => {
        if (runId === 'casse') throw new Error('disque plein')
        return { outcome: 'merged', agentId: runId, committed: true, publishedSha: PUBLIE }
      }
    })
    const etat = (runId: string): unknown =>
      co.activity().find((entree) => entree.agentId === runId)

    await vi.waitFor(() => expect(etat('sain')).toMatchObject({ state: 'merged' }))
    expect(etat('casse')).toMatchObject({
      state: 'blocked',
      attentionReason: 'merge-failed',
      detail: 'disque plein'
    })
  })
})

describe('planDeReprise — ranger ce qui est publié, ne refusionner que le reste', () => {
  const suivi = (de: Partial<RunSuivi> = {}): RunSuivi => ({
    runId: 'r',
    agentName: 'Builder',
    isMutation: true,
    startedAtMs: 1,
    state: 'working',
    files: [],
    ...de
  })

  it('travail préparé, jamais publié : la fusion n’accepte que CE commit', () => {
    const record = manifeste('r', { publication: 'integrating', publicationAgentSha: AGENT })
    expect(planDeReprise(record, suivi(), 'resume-publication')).toEqual({
      baseBranch: 'main',
      expectedAgentSha: AGENT
    })
  })

  it.each(['published', 'cleanup-pending'] as const)(
    'déjà publié (%s) : seulement le rangement, avec les bornes à livrer',
    (publication) => {
      const record = manifeste('r', {
        publication,
        publishedSha: PUBLIE,
        publicationAgentSha: AGENT,
        publicationBaseSha: BASE
      })
      expect(planDeReprise(record, suivi(), undefined)).toMatchObject({
        rangement: { publishedSha: PUBLIE, agent: [AGENT] },
        preparee: { baseSha: BASE, agentSha: PUBLIE }
      })
    }
  )

  it('la garde prouve la publication : rangement, même si le manifeste disait « en cours »', () => {
    const record = manifeste('r', { publication: 'integrating', publicationAgentSha: PUBLIE })
    const plan = planDeReprise(record, suivi({ publishedSha: PUBLIE }), 'cleanup-only')
    expect(plan.rangement).toEqual({ publishedSha: PUBLIE, agent: [] })
    // Une base de départ jamais enregistrée ne s'invente pas : rien à livrer.
    expect(plan.preparee).toBeUndefined()
  })

  it('la garde demande de refusionner : une ancienne SHA publiée ne suffit pas à ranger', () => {
    const record = manifeste('r', { publication: 'published', publishedSha: PUBLIE })
    const plan = planDeReprise(record, suivi({ publication: 'integrating' }), 'resume-publication')
    expect(plan.rangement).toBeUndefined()
  })

  it('un ancien manifeste « complete » sans SHA se range sur sa base', () => {
    const record = manifeste('r', { publication: 'complete' })
    expect(planDeReprise(record, suivi(), undefined).rangement).toEqual({
      publishedSha: BASE,
      agent: []
    })
  })
})
