import { ESSAIS_MAX } from './delai-de-reprise'
import { classifierRefusDeReprise } from '../runs/resume-refusal'
import { describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import type { FinalizeResult } from './worktree-manager'
import { WorktreeRunStateStore } from './worktree-run-state'
import { attendreFichier, depotEnCours } from '../gel/ecriture-hors-fil'
import { pointsDeRepriseVivantsSur, saveOrchestrationState } from '../runs/orchestration-state'

const TEST_SHA = '1'.repeat(40)
const PUBLISHED_SHA = 'a'.repeat(40)

async function retirerDossierDeTest(racine: string): Promise<void> {
  // Les manifestes sont écrits hors du fil principal. Un renommage encore en cours
  // pourrait recréer le dossier ou empêcher sa suppression sous Windows.
  expect(await attendreFichier()).toBe(true)
  rmSync(racine, { recursive: true, force: true })
}

function fakeManager(
  over: Partial<{
    acquire: (
      id: string,
      context?: {
        workspacePath: string
        worktreePath: string
        baseBranch: string
        baseSha: string
      }
    ) => string
    finalize: (
      id: string,
      options?: {
        baseBranch?: string
        expectedAgentSha?: string
        onPrepared?: (agentSha: string, baseSha: string) => void
      }
    ) => FinalizeResult
    cleanupPublished: (id: string, sha: string, baseBranch?: string) => FinalizeResult
    readConflictDiff: (
      id: string,
      snapshot: { files: string[]; baseSha: string; agentSha: string }
    ) => { available: true; agentId: string; paths: string[]; diff: string }
    changedFiles: (id: string) => string[]
    remove: (id: string) => void
    listAgentIds: () => string[]
    markProcess: (id: string, pid: number, active: boolean) => void
    markSpawnIntent: (id: string, token: string, active: boolean) => void
    confirmSpawn: (id: string, token: string, pid: number) => void
    hasActiveProcesses: (id: string) => boolean
    validateRecoveryContext: (
      id: string,
      context: {
        worktreePath: string
        baseBranch: string
        baseSha: string
        publication: 'pending' | 'integrating' | 'published' | 'cleanup-pending'
        publishedSha?: string
      }
    ) =>
      { ok: true; decision?: 'resume-publication' | 'cleanup-only' } | { ok: false; detail: string }
    describe: (id: string) => {
      workspacePath: string
      worktreePath: string
      baseBranch: string
      baseSha: string
    }
  }> = {}
) {
  return {
    acquire: over.acquire ?? ((id: string) => `/wt/${id}`),
    finalize:
      over.finalize ??
      ((id: string) => ({ outcome: 'merged', agentId: id, committed: true }) as FinalizeResult),
    cleanupPublished:
      over.cleanupPublished ??
      ((id: string) => ({ outcome: 'merged', agentId: id, committed: false }) as FinalizeResult),
    ...(over.readConflictDiff ? { readConflictDiff: over.readConflictDiff } : {}),
    changedFiles: over.changedFiles ?? (() => ['os.ts']),
    remove: over.remove ?? (() => {}),
    listAgentIds: over.listAgentIds ?? (() => []),
    markProcess: over.markProcess ?? (() => {}),
    markSpawnIntent: over.markSpawnIntent ?? (() => {}),
    confirmSpawn: over.confirmSpawn ?? (() => {}),
    hasActiveProcesses: over.hasActiveProcesses ?? (() => false),
    validateRecoveryContext: over.validateRecoveryContext ?? (() => ({ ok: true as const })),
    describe:
      over.describe ??
      ((id: string) => ({
        workspacePath: '/repo',
        worktreePath: `/wt/${id}`,
        baseBranch: 'main',
        baseSha: '1111111'
      }))
  }
}

describe('RunWorktreeCoordinator (flip live)', () => {
  it('reprend exactement la copie durable du run au lieu de recréer un bureau vide', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-worktree-'))
    try {
      const runId = 'run-resume'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'interrupted',
        publication: 'blocked',
        files: [{ path: 'src/feature.ts', kind: 'mod' }],
        createdAtMs: 10,
        updatedAtMs: 20
      })
      const acquire = vi.fn(
        (_id: string, context?: { worktreePath: string }) => context?.worktreePath ?? ''
      )
      const coordinator = new RunWorktreeCoordinator({
        manager: fakeManager({
          acquire,
          listAgentIds: () => [runId],
          describe: (id) => ({
            workspacePath: '/repo',
            worktreePath: join(root, `agent__${id}`),
            baseBranch: 'main',
            baseSha: '2'.repeat(40)
          })
        }),
        stateStore,
        nowFn: () => 30
      })

      expect(
        coordinator.begin(runId, 'Builder', true, {
          task: 'corrige',
          role: 'build',
          resumeExisting: true
        })
      ).toBe(worktreePath)
      expect(acquire).toHaveBeenCalledWith(
        runId,
        expect.objectContaining({ worktreePath, baseSha: TEST_SHA })
      )
      expect(coordinator.activity()[0]).toMatchObject({
        agentId: runId,
        state: 'working',
        worktreePath,
        baseSha: TEST_SHA,
        endedAtMs: undefined
      })
      expect(stateStore.get(runId)).toMatchObject({
        verdict: 'running',
        publication: 'not-requested',
        worktreePath,
        baseSha: TEST_SHA
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('reprend en worker un run green bloqué sans republier ses anciens champs de conflit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-resume-blocked-worktree-'))
    try {
      const runId = 'run-resume-blocked'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'blocked',
        files: [{ path: 'src/feature.ts', kind: 'mod' }],
        conflictFile: 'src/feature.ts',
        conflictBaseSha: '2'.repeat(40),
        conflictAgentSha: '3'.repeat(40),
        publicationBaseSha: '2'.repeat(40),
        publicationAgentSha: '3'.repeat(40),
        attentionReason: 'conflict',
        detail: 'conflit précédent',
        createdAtMs: 10,
        updatedAtMs: 20
      })
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({
            listAgentIds: () => [runId],
            describe: () => context
          }),
          describeAsync: vi.fn(async () => context),
          prepareAsync: vi.fn(async () => ({ context, path: worktreePath })),
          validateRecoveryContextAsync: vi.fn(async () => ({ ok: true as const }))
        },
        stateStore,
        nowFn: () => 30
      })

      await expect(
        coordinator.beginAsync(runId, 'Builder', true, {
          task: 'reprends',
          role: 'build',
          resumeExisting: true
        })
      ).resolves.toBe(worktreePath)
      expect(stateStore.get(runId)).toMatchObject({
        verdict: 'running',
        publication: 'not-requested',
        worktreePath,
        baseSha: TEST_SHA
      })
      expect(stateStore.get(runId)).not.toMatchObject({
        conflictFile: expect.anything(),
        conflictBaseSha: expect.anything(),
        conflictAgentSha: expect.anything(),
        publicationBaseSha: expect.anything(),
        publicationAgentSha: expect.anything()
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('refuse deux reprises worker concurrentes du même worktree', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-double-resume-worktree-'))
    let releaseFirst: (() => void) | undefined
    try {
      const runId = 'run-double-resume'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'interrupted',
        publication: 'blocked',
        files: [],
        createdAtMs: 10,
        updatedAtMs: 20
      })
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      let firstEntered!: () => void
      const firstEnteredPromise = new Promise<void>((resolve) => {
        firstEntered = resolve
      })
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      const prepareAsync = vi
        .fn()
        .mockImplementationOnce(async () => {
          firstEntered()
          await firstGate
          return { context, path: worktreePath }
        })
        .mockResolvedValue({ context, path: worktreePath })
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [runId], describe: () => context }),
          describeAsync: vi.fn(async () => context),
          prepareAsync,
          validateRecoveryContextAsync: vi.fn(async () => ({ ok: true as const })),
          hasActiveProcessesAsync: vi.fn(async () => false)
        },
        stateStore,
        nowFn: () => 30
      })

      const first = coordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      await firstEnteredPromise
      const second = coordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      // Refusée pendant que la première tient encore : si elle l'attendait, ce refus ne viendrait jamais.
      await expect(second).rejects.toThrow()
      expect(prepareAsync).toHaveBeenCalledTimes(1)
      releaseFirst?.()
      await expect(first).resolves.toBe(worktreePath)
    } finally {
      releaseFirst?.()
      await retirerDossierDeTest(root)
    }
  })

  it('refuse une reprise sync ou worker tant que le CLI du run est actif', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-active-resume-worktree-'))
    try {
      const runId = 'run-active-resume'
      const worktreePath = join(root, `agent__${runId}`)
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      const saveRecord = (): WorktreeRunStateStore => {
        const stateStore = new WorktreeRunStateStore(root, 'repo-a')
        stateStore.save({
          version: 1,
          repoId: 'repo-a',
          runId,
          agentName: 'Builder',
          worktreePath,
          baseBranch: 'main',
          baseSha: TEST_SHA,
          verdict: 'interrupted',
          publication: 'blocked',
          files: [],
          createdAtMs: 10,
          updatedAtMs: 20
        })
        return stateStore
      }
      const acquire = vi.fn(() => worktreePath)
      const syncCoordinator = new RunWorktreeCoordinator({
        manager: fakeManager({
          acquire,
          listAgentIds: () => [runId],
          describe: () => context,
          hasActiveProcesses: () => true
        }),
        stateStore: saveRecord(),
        nowFn: () => 30
      })

      expect(() => syncCoordinator.begin(runId, 'Builder', true, { resumeExisting: true })).toThrow(
        /déjà actif|processus.*actif/i
      )
      expect(acquire).not.toHaveBeenCalled()

      const prepareAsync = vi.fn(async () => ({ context, path: worktreePath }))
      const asyncCoordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [runId], describe: () => context }),
          describeAsync: vi.fn(async () => context),
          prepareAsync,
          validateRecoveryContextAsync: vi.fn(async () => ({ ok: true as const })),
          hasActiveProcessesAsync: vi.fn(async () => true)
        },
        stateStore: saveRecord(),
        nowFn: () => 30
      })

      await expect(
        asyncCoordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      ).rejects.toThrow(/processus.*actif/i)
      expect(prepareAsync).not.toHaveBeenCalled()
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('autorise la reprise récupérée quand le CLI vient de finir malgré un état working périmé', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-stale-working-resume-'))
    try {
      const runId = 'run-stale-working'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'blocked',
        files: [{ path: 'src/feature.ts', kind: 'mod' }],
        conflictFile: 'src/feature.ts',
        conflictBaseSha: '2'.repeat(40),
        conflictAgentSha: '3'.repeat(40),
        createdAtMs: 10,
        updatedAtMs: 20
      })
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      let active = true
      const prepareAsync = vi.fn(async () => ({ context, path: worktreePath }))
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({
            listAgentIds: () => [runId],
            describe: () => context,
            hasActiveProcesses: () => active
          }),
          describeAsync: vi.fn(async () => context),
          prepareAsync,
          validateRecoveryContextAsync: vi.fn(async () => ({ ok: true as const })),
          hasActiveProcessesAsync: vi.fn(async () => active)
        },
        stateStore,
        nowFn: () => 30
      })
      expect(coordinator.activity()[0]).toMatchObject({ agentId: runId, state: 'working' })

      active = false
      await expect(
        coordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      ).resolves.toBe(worktreePath)
      await expect(
        coordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      ).rejects.toThrow(/déjà actif/i)
      expect(prepareAsync).toHaveBeenCalledTimes(1)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('ne rouvre jamais comme pending un résidu déjà publié', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-published-residue-resume-'))
    try {
      const runId = 'run-published-residue'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      const prepareAsync = vi.fn(async () => ({ context, path: worktreePath }))
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [], describe: () => context }),
          describeAsync: vi.fn(async () => context),
          prepareAsync,
          validateRecoveryContextAsync: vi.fn(async () => ({ ok: true as const })),
          hasActiveProcessesAsync: vi.fn(async () => false)
        },
        stateStore,
        nowFn: () => 30
      })
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        worktreeAvailable: true,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'published',
        files: [{ path: 'src/human-after-publish.ts', kind: 'mod' }],
        publishedSha: '4'.repeat(40),
        publicationBaseSha: TEST_SHA,
        publicationAgentSha: '5'.repeat(40),
        attentionReason: 'post-publish-change',
        createdAtMs: 10,
        updatedAtMs: 20
      })

      await expect(
        coordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      ).rejects.toThrow(/publication.*published|déjà publiée/i)
      expect(prepareAsync).not.toHaveBeenCalled()
      expect(stateStore.get(runId)).toMatchObject({
        publication: 'published',
        publishedSha: '4'.repeat(40),
        files: [{ path: 'src/human-after-publish.ts', kind: 'mod' }]
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('traduit le verdict « cleanup-only » de la garde en refus classé « publication acquise » (unitaire, garde simulée)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-acquise-resume-'))
    try {
      const runId = 'run-acquise-sur-branche'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      const prepareAsync = vi.fn(async () => ({ context, path: worktreePath }))
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [], describe: () => context }),
          describeAsync: vi.fn(async () => context),
          prepareAsync,
          // La garde a vu la SHA préparée déjà sur `main` : elle répond « cleanup-only ».
          validateRecoveryContextAsync: vi.fn(async () => ({
            ok: true as const,
            decision: 'cleanup-only' as const,
            publishedSha: PUBLISHED_SHA
          })),
          hasActiveProcessesAsync: vi.fn(async () => false)
        },
        stateStore,
        nowFn: () => 30
      })
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        worktreeAvailable: true,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'blocked',
        files: [],
        createdAtMs: 10,
        updatedAtMs: 20
      })

      const refus = await coordinator
        .beginAsync(runId, 'Builder', true, { resumeExisting: true })
        .then(
          () => undefined,
          (error: unknown) => error
        )
      expect(refus).toBeInstanceOf(Error)
      expect(classifierRefusDeReprise((refus as Error).message)).toBe('publication-acquise')
      expect(prepareAsync).not.toHaveBeenCalled()
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('reprend une copie que la garde ne prouve pas publiée (jumeau accepté)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-non-acquise-resume-'))
    try {
      const runId = 'run-non-acquise'
      const worktreePath = join(root, `agent__${runId}`)
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA
      }
      const prepareAsync = vi.fn(async () => ({ context, path: worktreePath }))
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [], describe: () => context }),
          describeAsync: vi.fn(async () => context),
          prepareAsync,
          validateRecoveryContextAsync: vi.fn(async () => ({ ok: true as const })),
          hasActiveProcessesAsync: vi.fn(async () => false)
        },
        stateStore,
        nowFn: () => 30
      })
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        agentName: 'Builder',
        worktreePath,
        worktreeAvailable: true,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'blocked',
        files: [],
        createdAtMs: 10,
        updatedAtMs: 20
      })

      await expect(
        coordinator.beginAsync(runId, 'Builder', true, { resumeExisting: true })
      ).resolves.toBe(worktreePath)
      expect(prepareAsync).toHaveBeenCalledTimes(1)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('récupère l’inventaire Git en worker sans bloquer le heartbeat du main', async () => {
    const listAgentIds = vi.fn(() => {
      throw new Error('le chemin synchrone ne doit pas être appelé')
    })
    let heartbeat = false
    setTimeout(() => {
      heartbeat = true
    }, 5)
    const coordinator = new RunWorktreeCoordinator({
      manager: {
        ...fakeManager({ listAgentIds }),
        operationsAreIsolated: () => true,
        recoveryInventoryAsync: () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  residues: { cleaned: 0, recovered: [], blocked: [] },
                  agents: []
                }),
              25
            )
          )
      }
    })

    expect(coordinator.activity()).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 35))
    expect(heartbeat).toBe(true)
    expect(listAgentIds).not.toHaveBeenCalled()
  })

  it('run MUTATION → acquiert une copie et renvoie son cwd', () => {
    const acquire = vi.fn((id: string) => `/wt/${id}`)
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ acquire }), nowFn: () => 1 })
    const cwd = co.begin('run-1', 'Builder', true)
    expect(cwd).toBe('/wt/run-1')
    expect(acquire).toHaveBeenCalledWith('run-1', {
      workspacePath: '/repo',
      worktreePath: '/wt/run-1',
      baseBranch: 'main',
      baseSha: '1111111'
    })
    expect(co.activity()[0]).toMatchObject({ agentId: 'run-1', state: 'working' })
  })

  it('prépare atomiquement la base fraîche puis persiste le contexte complet', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-async-begin-'))
    try {
      const runId = 'run-async-begin'
      const worktreePath = join(root, `agent__${runId}`)
      const context = {
        workspacePath: root,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        excludedDirtyFiles: Array.from({ length: 500 }, (_, index) => `dirty-${index}.txt`),
        excludedDirtyFileCount: 501,
        excludedDirtyFilesTruncated: true
      }
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const prepareAsync = vi.fn(async () => ({ context, path: worktreePath }))
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ describe: () => context }),
          describeAsync: vi.fn(async () => context),
          prepareAsync
        },
        stateStore,
        nowFn: () => 10
      })

      await expect(coordinator.beginAsync(runId, 'Builder', true)).resolves.toBe(worktreePath)
      expect(prepareAsync).toHaveBeenCalledWith(runId, undefined)
      const stored = stateStore.get(runId)
      expect(stored).toMatchObject({
        runId,
        worktreePath,
        baseBranch: 'main',
        baseSha: TEST_SHA,
        excludedDirtyFileCount: 501,
        excludedDirtyFilesTruncated: true,
        verdict: 'running'
      })
      expect(stored?.excludedDirtyFiles).toHaveLength(500)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('ne masque pas une erreur de préparation atomique par un manifeste vide', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-async-describe-error-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager(),
          prepareAsync: vi.fn(async () => {
            throw new Error('description Git indisponible')
          })
        },
        stateStore,
        nowFn: () => 10
      })

      await expect(coordinator.beginAsync('run-describe-error', 'Builder', true)).rejects.toThrow(
        'description Git indisponible'
      )
      expect(stateStore.get('run-describe-error')).toBeUndefined()
      expect(coordinator.activity()[0]).toMatchObject({
        agentId: 'run-describe-error',
        state: 'blocked'
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('impose le SHA du checkpoint a la copie au lieu de relire la branche courante', () => {
    const acquire = vi.fn((id: string) => `/wt/${id}`)
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ acquire }), nowFn: () => 1 })
    co.begin('run-checkpoint', 'Contrefactuel', true, {
      sourceWorkspacePath: '/repo',
      sourceBaseSha: TEST_SHA
    })

    expect(acquire).toHaveBeenCalledWith(
      'run-checkpoint',
      expect.objectContaining({ workspacePath: '/repo', baseSha: TEST_SHA })
    )
  })

  it('run NON-mutation → pas de copie, cwd undefined (retombe sur la base)', () => {
    const acquire = vi.fn()
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ acquire }), nowFn: () => 1 })
    expect(co.begin('run-2', 'Scout', false)).toBeUndefined()
    expect(acquire).not.toHaveBeenCalled()
  })

  it('end fusionne en full-auto et marque merged', async () => {
    const co = new RunWorktreeCoordinator({ manager: fakeManager(), nowFn: () => 5 })
    co.begin('run-1', 'Builder', true)
    const res = await co.endAsync('run-1')
    expect(res?.outcome).toBe('merged')
    expect(co.activity()[0]).toMatchObject({ state: 'merged', endedAtMs: 5 })
  })

  it('retient un run vert de tournoi sans appeler finalize et persiste green/held', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-held-'))
    try {
      const finalize = vi.fn()
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const co = new RunWorktreeCoordinator({
        manager: fakeManager({
          finalize,
          changedFiles: () => ['a.ts'],
          acquire: (id) => join(root, `agent__${id}`),
          describe: (id) => ({
            workspacePath: root,
            worktreePath: join(root, `agent__${id}`),
            baseBranch: 'main',
            baseSha: TEST_SHA
          })
        }),
        stateStore,
        nowFn: () => 5
      })
      co.begin('run-held', 'Tournoi', true)
      await co.endAsync('run-held', { merge: false, retainGreen: true })

      expect(finalize).not.toHaveBeenCalled()
      expect(co.activity()[0]).toMatchObject({
        state: 'ready',
        verdict: 'green',
        publication: 'held',
        files: [{ path: 'a.ts', kind: 'mod' }]
      })
      expect(stateStore.get('run-held')).toMatchObject({ verdict: 'green', publication: 'held' })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('supprime uniquement un bureau explicitement retenu et le retire de l’activité', async () => {
    const discardAsync = vi.fn().mockResolvedValue(undefined)
    const coordinator = new RunWorktreeCoordinator({
      manager: { ...fakeManager(), discardAsync }
    })
    coordinator.begin('held-run', 'Tournoi', true)
    await coordinator.endAsync('held-run', { merge: false, retainGreen: true })

    await expect(coordinator.discardHeldAsync('held-run')).resolves.toBe(true)
    expect(discardAsync).toHaveBeenCalledWith('held-run')
    expect(coordinator.activity()).toEqual([])
    await expect(coordinator.discardHeldAsync('missing')).resolves.toBe(false)
  })

  it('un jet volontaire clôt le point de reprise du run : la relance ne le retient plus', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-jet-point-'))
    try {
      saveOrchestrationState(racine, {
        runId: 'held-run',
        task: 'Tournoi',
        phaseOutputs: [{ phase: 'build' as never, text: 'livrable build' }],
        startedAt: 1_000,
        updatedAt: 2_000
      })
      const discardAsync = vi.fn().mockResolvedValue(undefined)
      const coordinator = new RunWorktreeCoordinator({
        manager: { ...fakeManager(), discardAsync },
        racinePointsDeReprise: racine,
        nowFn: () => 3_000
      })
      coordinator.begin('held-run', 'Tournoi', true)
      await coordinator.endAsync('held-run', { merge: false, retainGreen: true })
      expect(pointsDeRepriseVivantsSur(racine, 3_000).has('held-run')).toBe(true)

      await expect(coordinator.discardHeldAsync('held-run')).resolves.toBe(true)

      expect(discardAsync).toHaveBeenCalledWith('held-run')
      expect(pointsDeRepriseVivantsSur(racine, 3_000).has('held-run')).toBe(false)
    } finally {
      await retirerDossierDeTest(racine)
    }
  })

  it('end attend le CLI encore vivant avant de fusionner et supprimer sa copie', async () => {
    let active = true
    const finalize = vi.fn((id: string): FinalizeResult => ({
      outcome: 'merged',
      agentId: id,
      committed: true
    }))
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize, hasActiveProcesses: () => active }),
      nowFn: () => 5
    })
    co.begin('run-1', 'Builder', true)

    expect(await co.endAsync('run-1')).toMatchObject({ outcome: 'deferred' })
    expect(finalize).not.toHaveBeenCalled()
    expect(co.activity()[0]).toMatchObject({ state: 'working', endedAtMs: undefined })

    active = false
    await co.retryRecoveryAsync()
    expect(finalize).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({ baseBranch: 'main', onPrepared: expect.any(Function) })
    )
    expect(co.activity()[0]).toMatchObject({ state: 'merged', endedAtMs: 5 })
  })

  it('conserve le callback causal jusqu a une publication differee', async () => {
    let active = true
    const finalize = vi.fn(
      (
        id: string,
        options?: { onPrepared?: (agentSha: string, baseSha: string) => void }
      ): FinalizeResult => {
        options?.onPrepared?.(PUBLISHED_SHA, TEST_SHA)
        return { outcome: 'merged', agentId: id, committed: true }
      }
    )
    const onPublished = vi.fn()
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize, hasActiveProcesses: () => active }),
      nowFn: () => 5
    })
    co.begin('run-deferred', 'Builder', true)

    expect(await co.endAsync('run-deferred', { onPublished })).toMatchObject({
      outcome: 'deferred'
    })
    active = false
    await co.retryRecoveryAsync()

    expect(onPublished).toHaveBeenCalledTimes(1)
    expect(onPublished).toHaveBeenCalledWith({ baseSha: TEST_SHA, agentSha: PUBLISHED_SHA })
  })

  it('restaure la publication causale durable quand le callback memoire est mort', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-causal-restart-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      let active = true
      const context = (id: string) => ({
        workspacePath: '/repo',
        worktreePath: join(root, `agent__${id}`),
        baseBranch: 'main',
        baseSha: TEST_SHA
      })
      const first = new RunWorktreeCoordinator({
        manager: fakeManager({
          acquire: (id) => join(root, `agent__${id}`),
          describe: context,
          hasActiveProcesses: () => active
        }),
        stateStore,
        nowFn: () => 10
      })
      first.begin('run-restart', 'Builder', true, {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        causalWatchPaths: ['C:/repo/app.log']
      })
      expect(await first.endAsync('run-restart', { onPublished: vi.fn() })).toMatchObject({
        outcome: 'deferred'
      })

      active = false
      const onRecoveredPublication = vi.fn()
      new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-restart'],
          describe: context,
          hasActiveProcesses: () => active,
          finalize: (id, options) => {
            options?.onPrepared?.(PUBLISHED_SHA, TEST_SHA)
            return { outcome: 'merged', agentId: id, committed: true }
          }
        }),
        stateStore,
        nowFn: () => 20,
        onRecoveredPublication
      })

      await attendreQue(() => onRecoveredPublication.mock.calls.length > 0)
      expect(onRecoveredPublication).toHaveBeenCalledWith({
        runId: 'run-restart',
        conversationId: 'conv-1',
        turnId: 'turn-1',
        causalWatchPaths: ['C:/repo/app.log'],
        baseSha: TEST_SHA,
        agentSha: PUBLISHED_SHA
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('restaure la publication causale apres un crash entre fusion Git et callback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-causal-post-publication-crash-'))
    try {
      const runId = 'run-post-publication-crash'
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        conversationId: 'conv-1',
        turnId: 'turn-1',
        causalWatchPaths: ['C:/repo/app.log'],
        agentName: 'Builder',
        worktreePath: join(root, `agent__${runId}`),
        baseBranch: 'main',
        baseSha: TEST_SHA,
        publicationBaseSha: TEST_SHA,
        verdict: 'green',
        publication: 'integrating',
        files: [{ path: 'app.log', kind: 'mod' }],
        publishedSha: PUBLISHED_SHA,
        createdAtMs: 10,
        updatedAtMs: 11
      })
      const cleanupPublished = vi.fn((id: string): FinalizeResult => ({
        outcome: 'merged',
        agentId: id,
        committed: false
      }))
      const onRecoveredPublication = vi.fn()

      new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => [runId],
          cleanupPublished,
          validateRecoveryContext: () => ({ ok: true, decision: 'cleanup-only' })
        }),
        stateStore,
        nowFn: () => 20,
        onRecoveredPublication
      })

      await attendreQue(() => onRecoveredPublication.mock.calls.length > 0)
      expect(cleanupPublished).toHaveBeenCalledWith(runId, PUBLISHED_SHA, 'main')
      expect(onRecoveredPublication).toHaveBeenCalledWith({
        runId,
        conversationId: 'conv-1',
        turnId: 'turn-1',
        causalWatchPaths: ['C:/repo/app.log'],
        baseSha: TEST_SHA,
        agentSha: PUBLISHED_SHA
      })
      expect(stateStore.get(runId)).toMatchObject({ publication: 'complete' })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('rejoue puis acquitte un callback perdu apres le manifeste complete sans worktree', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-causal-complete-crash-'))
    try {
      const runId = 'run-complete-callback-crash'
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        conversationId: 'conv-complete',
        turnId: 'turn-complete',
        causalWatchPaths: ['C:/repo/app.log'],
        agentName: 'Builder',
        worktreePath: join(root, `agent__${runId}`),
        baseBranch: 'main',
        baseSha: '2'.repeat(40),
        publicationBaseSha: TEST_SHA,
        verdict: 'green',
        publication: 'complete',
        files: [{ path: 'app.log', kind: 'mod' }],
        publishedSha: PUBLISHED_SHA,
        createdAtMs: 10,
        updatedAtMs: 11
      })
      const onRecoveredPublication = vi.fn()

      new RunWorktreeCoordinator({
        manager: fakeManager({ listAgentIds: () => [] }),
        stateStore,
        nowFn: () => 20,
        onRecoveredPublication
      })

      expect(onRecoveredPublication).toHaveBeenCalledTimes(1)
      expect(onRecoveredPublication).toHaveBeenCalledWith({
        runId,
        conversationId: 'conv-complete',
        turnId: 'turn-complete',
        causalWatchPaths: ['C:/repo/app.log'],
        baseSha: TEST_SHA,
        agentSha: PUBLISHED_SHA
      })
      expect(stateStore.get(runId)).toMatchObject({ causalPublicationDeliveredAtMs: 20 })

      const replayAfterAck = vi.fn()
      new RunWorktreeCoordinator({
        manager: fakeManager({ listAgentIds: () => [] }),
        stateStore,
        nowFn: () => 30,
        onRecoveredPublication: replayAfterAck
      })
      expect(replayAfterAck).not.toHaveBeenCalled()
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('reprend une auto-publication sans trace causale et ne l acquitte qu apres le push async', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-autoclose-recovery-'))
    try {
      const runId = 'run-autoclose-recovery'
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        task: 'Corriger la publication',
        agentName: 'Builder',
        worktreePath: join(root, `agent__${runId}`),
        baseBranch: 'main',
        baseSha: '2'.repeat(40),
        publicationBaseSha: TEST_SHA,
        verdict: 'green',
        publication: 'complete',
        files: [],
        publishedSha: PUBLISHED_SHA,
        createdAtMs: 10,
        updatedAtMs: 11
      })
      let finishPush!: () => void
      const pendingPush = new Promise<void>((resolve) => {
        finishPush = resolve
      })
      const onRecoveredPublication = vi.fn(() => pendingPush)
      const onActivity = vi.fn()

      new RunWorktreeCoordinator({
        manager: fakeManager({ listAgentIds: () => [] }),
        stateStore,
        nowFn: () => 20,
        onRecoveredPublication,
        onActivity
      })

      expect(onRecoveredPublication).toHaveBeenCalledWith({
        runId,
        task: 'Corriger la publication',
        causalWatchPaths: [],
        baseSha: TEST_SHA,
        agentSha: PUBLISHED_SHA
      })
      expect(stateStore.get(runId)?.causalPublicationDeliveredAtMs).toBeUndefined()
      const eventsBeforePush = onActivity.mock.calls.length

      finishPush()
      await attendreQue(() => stateStore.get(runId)?.causalPublicationDeliveredAtMs === 20)
      expect(onActivity.mock.calls.length).toBeGreaterThan(eventsBeforePush)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('rejoue au redemarrage une publication distante rejetee', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-autoclose-rejected-'))
    try {
      const runId = 'run-autoclose-rejected'
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        task: 'Publier apres panne',
        agentName: 'Builder',
        worktreePath: join(root, `agent__${runId}`),
        baseBranch: 'main',
        baseSha: '2'.repeat(40),
        publicationBaseSha: TEST_SHA,
        verdict: 'green',
        publication: 'complete',
        files: [],
        publishedSha: PUBLISHED_SHA,
        createdAtMs: 10,
        updatedAtMs: 11
      })
      const failedPush = vi.fn().mockRejectedValue(new Error('reseau indisponible'))

      new RunWorktreeCoordinator({
        manager: fakeManager({ listAgentIds: () => [] }),
        stateStore,
        nowFn: () => 20,
        onRecoveredPublication: failedPush
      })

      await attendreQue(() => failedPush.mock.calls.length === 1)
      expect(stateStore.get(runId)?.causalPublicationDeliveredAtMs).toBeUndefined()

      const recoveredPush = vi.fn().mockResolvedValue(undefined)
      new RunWorktreeCoordinator({
        manager: fakeManager({ listAgentIds: () => [] }),
        stateStore,
        nowFn: () => 30,
        onRecoveredPublication: recoveredPush
      })

      await attendreQue(() => stateStore.get(runId)?.causalPublicationDeliveredAtMs === 30)
      expect(recoveredPush).toHaveBeenCalledTimes(1)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('n invente pas la base causale d un ancien manifeste qui ne l a jamais persistee', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-causal-legacy-publication-'))
    try {
      const runId = 'run-legacy-publication'
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId,
        conversationId: 'conv-legacy',
        turnId: 'turn-legacy',
        causalWatchPaths: ['C:/repo/app.log'],
        agentName: 'Builder',
        worktreePath: join(root, `agent__${runId}`),
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'integrating',
        files: [{ path: 'app.log', kind: 'mod' }],
        publishedSha: PUBLISHED_SHA,
        createdAtMs: 10,
        updatedAtMs: 11
      })
      const onRecoveredPublication = vi.fn()

      new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => [runId],
          validateRecoveryContext: () => ({ ok: true, decision: 'cleanup-only' })
        }),
        stateStore,
        nowFn: () => 20,
        onRecoveredPublication
      })

      await attendreQue(() => stateStore.get(runId)?.publication === 'complete')
      expect(onRecoveredPublication).not.toHaveBeenCalled()
      expect(stateStore.get(runId)).toMatchObject({ publication: 'complete' })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('end en CONFLIT → state conflict + fichier remonté (pas d’écrasement)', async () => {
    const finalize = (id: string): FinalizeResult => ({
      outcome: 'conflict',
      agentId: id,
      files: ['os.ts'],
      baseSha: 'base111',
      agentSha: 'agent222'
    })
    const readConflictDiff = vi.fn(() => ({
      available: true as const,
      agentId: 'run-1',
      paths: ['os.ts'],
      diff: '-base\n+agent'
    }))
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize, readConflictDiff }),
      nowFn: () => 9
    })
    co.begin('run-1', 'Judge', true)
    const res = await co.endAsync('run-1')
    expect(res?.outcome).toBe('conflict')
    const a = co.activity()[0]
    expect(a.state).toBe('conflict')
    expect(a.conflictFile).toBe('os.ts')
    expect(co.conflictDiff('run-1')).toMatchObject({ available: true, paths: ['os.ts'] })
    expect(readConflictDiff).toHaveBeenCalledWith('run-1', {
      files: ['os.ts'],
      baseSha: 'base111',
      agentSha: 'agent222'
    })
  })

  it('end BLOQUÉ par la base sale → état d’attention distinct, jamais merged', async () => {
    const finalize = (id: string): FinalizeResult => ({
      outcome: 'blocked',
      agentId: id,
      files: ['os.ts'],
      reason: 'base-dirty'
    })
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ finalize }), nowFn: () => 9 })
    co.begin('run-1', 'Builder', true)

    expect((await co.endAsync('run-1'))?.outcome).toBe('blocked')
    expect(co.activity()[0]).toMatchObject({
      state: 'blocked',
      files: [{ path: 'os.ts', kind: 'mod' }],
      attentionReason: 'base-dirty'
    })
  })

  it('préserve le motif d’une opération déjà en cours jusqu’à l’activité renderer', async () => {
    const finalize = (id: string): FinalizeResult => ({
      outcome: 'blocked',
      agentId: id,
      files: ['a.txt'],
      reason: 'base-in-progress'
    })
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ finalize }), nowFn: () => 9 })
    co.begin('run-1', 'Builder', true)

    expect((await co.endAsync('run-1'))?.outcome).toBe('blocked')
    expect(co.activity()[0]).toMatchObject({
      state: 'blocked',
      files: [{ path: 'os.ts', kind: 'mod' }],
      attentionReason: 'base-in-progress'
    })
  })

  it('échec de compensation durable → conserve la provenance des fichiers agent', async () => {
    const finalize = (id: string): FinalizeResult => ({
      outcome: 'blocked',
      agentId: id,
      files: ['a.txt', 'b.txt'],
      reason: 'merge-failed',
      preserveAgentFiles: true
    })
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize, changedFiles: () => ['b.txt'] }),
      nowFn: () => 9
    })
    co.begin('run-compensation', 'Builder', true)

    expect(await co.endAsync('run-compensation')).toMatchObject({ outcome: 'blocked' })
    expect(co.activity()[0]).toMatchObject({
      files: [{ path: 'b.txt', kind: 'mod' }],
      attentionReason: 'merge-failed'
    })
  })

  it('réessaie automatiquement un blocage transitoire puis converge vers merged', async () => {
    const finalize = vi
      .fn<(id: string) => FinalizeResult>()
      .mockReturnValueOnce({
        outcome: 'blocked',
        agentId: 'run-1',
        files: ['a.txt'],
        reason: 'base-in-progress'
      })
      .mockReturnValueOnce({
        outcome: 'merged',
        agentId: 'run-1',
        committed: true
      })
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ finalize }), nowFn: () => 9 })
    co.begin('run-1', 'Builder', true)

    expect((await co.endAsync('run-1'))?.outcome).toBe('blocked')
    await co.retryRecoveryAsync()

    expect(finalize).toHaveBeenCalledTimes(2)
    expect(co.activity()[0]).toMatchObject({ state: 'merged' })
  })

  it('réarme manuellement une publication épuisée après libération de la base', async () => {
    const blocked = {
      outcome: 'blocked' as const,
      agentId: 'run-busy',
      files: ['a.txt'],
      reason: 'base-in-progress' as const
    }
    // Refuser EXACTEMENT jusqu'au plafond, puis accepter : la liste était écrite à la main pour six
    // essais, donc le septième tombait sur « fusionné » et le test mesurait le contraire de son nom.
    let finalize = vi.fn<(id: string) => FinalizeResult>()
    for (let index = 0; index < ESSAIS_MAX; index += 1) {
      finalize = finalize.mockReturnValueOnce(blocked)
    }
    finalize.mockReturnValueOnce({
      outcome: 'merged',
      agentId: 'run-busy',
      committed: true
    })
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ finalize }), nowFn: () => 9 })
    co.begin('run-busy', 'Builder', true)
    await co.endAsync('run-busy')
    // Une itération de plus que le plafond : on veut prouver que ça S'ARRÊTE, pas que ça compte.
    for (let index = 0; index < ESSAIS_MAX + 1; index += 1) await co.retryRecoveryAsync()

    expect(finalize).toHaveBeenCalledTimes(ESSAIS_MAX)
    expect(co.activity()[0]).toMatchObject({
      state: 'blocked',
      publication: 'pending',
      attentionReason: 'retry-exhausted',
      retryCount: ESSAIS_MAX
    })

    expect(await co.retryRunAsync('run-busy')).toMatchObject({
      state: 'merged',
      publication: 'complete'
    })
    // Le plafond, plus la reprise manuelle qui aboutit.
    expect(finalize).toHaveBeenCalledTimes(ESSAIS_MAX + 1)
  })

  it("réessaie manuellement une publication verte bloquée après correction de l'environnement", async () => {
    const finalize = vi
      .fn<(id: string) => FinalizeResult>()
      .mockReturnValueOnce({
        outcome: 'blocked',
        agentId: 'run-environment-fixed',
        files: ['tsconfig.web.tsbuildinfo'],
        reason: 'ignored-deliverables',
        detail: 'La copie contient des fichiers ignorés non régénérables.'
      })
      .mockReturnValueOnce({
        outcome: 'merged',
        agentId: 'run-environment-fixed',
        committed: true
      })
    const co = new RunWorktreeCoordinator({ manager: fakeManager({ finalize }), nowFn: () => 9 })
    co.begin('run-environment-fixed', 'Builder', true)

    expect(await co.endAsync('run-environment-fixed')).toMatchObject({ outcome: 'blocked' })
    expect(co.activity()[0]).toMatchObject({
      state: 'blocked',
      publication: 'blocked',
      // Le motif nomme la CAUSE (fichiers ignorés), il ne parle plus d'une fusion jamais tentée.
      attentionReason: 'ignored-deliverables'
    })

    expect(await co.retryRunAsync('run-environment-fixed')).toMatchObject({
      state: 'merged',
      publication: 'complete'
    })
    expect(finalize).toHaveBeenCalledTimes(2)
  })

  it('reprend seulement le rangement après une publication déjà réussie', async () => {
    const finalize = vi.fn<(id: string) => FinalizeResult>().mockReturnValue({
      outcome: 'cleanup-pending',
      agentId: 'run-1',
      files: ['a.txt'],
      publishedSha: 'abc123'
    })
    const cleanupPublished = vi
      .fn<(id: string, sha: string, baseBranch?: string) => FinalizeResult>()
      .mockReturnValue({
        outcome: 'merged',
        agentId: 'run-1',
        committed: false
      })
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize, cleanupPublished }),
      nowFn: () => 9
    })
    co.begin('run-1', 'Builder', true)

    expect((await co.endAsync('run-1'))?.outcome).toBe('cleanup-pending')
    expect(co.activity()[0]).toMatchObject({
      state: 'ready',
      publication: 'cleanup-pending'
    })
    await co.retryRecoveryAsync()

    expect(finalize).toHaveBeenCalledTimes(1)
    expect(cleanupPublished).toHaveBeenCalledWith('run-1', 'abc123', 'main')
    expect(co.activity()[0]).toMatchObject({ state: 'merged', publication: 'complete' })
  })

  /**
   * BOUCLE MESURÉE le 2026-11-13 : deux copies publiées dont le dossier a perdu son `.git` (depuis
   * le 05/10 et le 18/10). Leur rangement est refusé, car git remonte sur l'arbre partagé, et aucun
   * essai ne peut y changer quoi que ce soit. Classé « réessayable », il repartait pour sept essais à
   * chaque repêchage, trois repêchages par démarrage, et chaque essai réécrivait la fiche du run sur
   * le disque : l'une de ces écritures a gelé l'app 12,7 s.
   */
  it('ne réessaie pas le rangement d’une copie qui n’est plus une copie git', async () => {
    const refus: FinalizeResult = {
      outcome: 'cleanup-pending',
      agentId: 'run-1',
      files: [],
      publishedSha: 'abc123',
      detail:
        'La copie D:\\Autowin\\.autowin-data\\autowin-os\\worktrees\\e266078474bea37a\\agent__run-1 n’est pas une racine de travail : git remonte sur d:/autowin (arbre partagé) — aucune écriture n’y est faite.'
    }
    const finalize = vi.fn<(id: string) => FinalizeResult>().mockReturnValue(refus)
    const cleanupPublished = vi
      .fn<(id: string, sha: string, baseBranch?: string) => FinalizeResult>()
      .mockReturnValue(refus)
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize, cleanupPublished }),
      nowFn: () => 9
    })
    co.begin('run-1', 'Builder', true)

    expect((await co.endAsync('run-1'))?.outcome).toBe('cleanup-pending')
    await co.retryRecoveryAsync()

    expect(cleanupPublished).not.toHaveBeenCalled()
    expect(co.activity()[0]).toMatchObject({
      publication: 'cleanup-pending',
      attentionReason: 'retry-exhausted'
    })
    // Au plafond, le démarrage suivant classe ses essais comme épuisés et ne relance rien.
    expect(co.activity()[0]?.retryCount).toBe(ESSAIS_MAX)
  })

  it('expose séparément une publication réussie avec du travail tardif conservé', async () => {
    const finalize = vi.fn<(id: string) => FinalizeResult>().mockReturnValue({
      outcome: 'published-residue',
      agentId: 'run-1',
      files: ['late.tmp'],
      publishedSha: PUBLISHED_SHA,
      detail: 'travail plus récent conservé'
    })
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({ finalize }),
      nowFn: () => 9
    })
    co.begin('run-1', 'Builder', true)

    expect((await co.endAsync('run-1'))?.outcome).toBe('published-residue')
    expect(co.activity()[0]).toMatchObject({
      state: 'ready',
      publication: 'published',
      publishedSha: PUBLISHED_SHA,
      attentionReason: 'post-publish-change',
      files: [{ path: 'late.tmp', kind: 'mod' }]
    })
  })

  it('après redémarrage ne republie jamais un retour dont seul le rangement restait', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-cleanup-restart-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const first = new RunWorktreeCoordinator({
        manager: fakeManager({
          acquire: (id) => join(root, `agent__${id}`),
          describe: (id) => ({
            workspacePath: '/repo',
            worktreePath: join(root, `agent__${id}`),
            baseBranch: 'main',
            baseSha: TEST_SHA
          }),
          finalize: (id) => ({
            outcome: 'cleanup-pending',
            agentId: id,
            files: ['a.txt'],
            publishedSha: PUBLISHED_SHA
          })
        }),
        stateStore,
        nowFn: () => 10
      })
      first.begin('run-cleanup', 'Builder', true)
      await first.endAsync('run-cleanup')

      const finalize = vi.fn<(id: string) => FinalizeResult>()
      const cleanupPublished = vi.fn<
        (id: string, sha: string, baseBranch?: string) => FinalizeResult
      >(() => ({
        outcome: 'merged',
        agentId: 'run-cleanup',
        committed: false
      }))
      const restarted = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-cleanup'],
          finalize,
          cleanupPublished,
          describe: (id) => ({
            workspacePath: '/repo',
            worktreePath: join(root, `agent__${id}`),
            baseBranch: 'main',
            baseSha: TEST_SHA
          })
        }),
        stateStore,
        nowFn: () => 20
      })

      await attendreQue(() => restarted.activity()[0]?.state === 'merged')
      expect(finalize).not.toHaveBeenCalled()
      expect(cleanupPublished).toHaveBeenCalledWith('run-cleanup', PUBLISHED_SHA, 'main')
      expect(restarted.activity()[0]).toMatchObject({
        state: 'merged',
        publication: 'complete',
        recovered: true
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('recontrôle une ref réapparue derrière un manifeste complete', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-complete-ref-restart-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      stateStore.save({
        version: 1,
        repoId: 'repo-a',
        runId: 'run-complete',
        agentName: 'Builder',
        worktreePath: join(root, 'agent__run-complete'),
        baseBranch: 'main',
        baseSha: TEST_SHA,
        verdict: 'green',
        publication: 'complete',
        files: [],
        publishedSha: PUBLISHED_SHA,
        createdAtMs: 1,
        updatedAtMs: 2
      })
      const cleanupPublished = vi.fn<
        (id: string, sha: string, baseBranch?: string) => FinalizeResult
      >(() => ({
        outcome: 'published-residue',
        agentId: 'run-complete',
        files: ['late.txt'],
        publishedSha: PUBLISHED_SHA
      }))

      const restarted = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-complete'],
          cleanupPublished
        }),
        stateStore,
        nowFn: () => 3
      })

      await attendreQue(() => restarted.activity()[0]?.publication === 'published')
      expect(cleanupPublished).toHaveBeenCalledWith('run-complete', PUBLISHED_SHA, 'main')
      expect(restarted.activity()[0]).toMatchObject({
        state: 'ready',
        publication: 'published',
        attentionReason: 'post-publish-change',
        files: [{ path: 'late.txt', kind: 'mod' }]
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  // Le CONTRAT est que les reprises soient BORNÉES, pas qu'elles soient six : le chiffre découle du
  // barème d'attentes (`delai-de-reprise.ts`). L'écrire en dur ici a fait rougir ce test le jour où
  // le barème est passé à sept — un test qui code une constante d'un autre module la fige à son insu.
  it('borne durablement les retries de rangement au plafond du barème', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-cleanup-budget-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const finalize = vi.fn<(id: string) => FinalizeResult>(() => ({
        outcome: 'cleanup-pending',
        agentId: 'run-budget',
        files: ['a.txt'],
        publishedSha: PUBLISHED_SHA,
        worktreeAvailable: false
      }))
      const cleanupPublished = vi.fn<
        (id: string, sha: string, baseBranch?: string) => FinalizeResult
      >(() => ({
        outcome: 'cleanup-pending',
        agentId: 'run-budget',
        files: ['a.txt'],
        publishedSha: PUBLISHED_SHA,
        worktreeAvailable: false
      }))
      const manager = fakeManager({
        acquire: (id) => join(root, `agent__${id}`),
        describe: (id) => ({
          workspacePath: '/repo',
          worktreePath: join(root, `agent__${id}`),
          baseBranch: 'main',
          baseSha: TEST_SHA
        }),
        finalize,
        cleanupPublished
      })
      const first = new RunWorktreeCoordinator({ manager, stateStore, nowFn: () => 10 })
      first.begin('run-budget', 'Builder', true)
      await first.endAsync('run-budget')
      for (let index = 0; index < 10; index += 1) await first.retryRecoveryAsync()

      expect(finalize).toHaveBeenCalledTimes(1)
      expect(cleanupPublished).toHaveBeenCalledTimes(ESSAIS_MAX - 1)
      expect(first.activity()[0]).toMatchObject({
        publication: 'cleanup-pending',
        retryCount: ESSAIS_MAX,
        attentionReason: 'retry-exhausted',
        worktreeAvailable: false
      })

      const cleanupAfterRestart = vi.fn<
        (id: string, sha: string, baseBranch?: string) => FinalizeResult
      >(() => {
        // Le vrai rangement rematérialise la copie avant d'annoncer ce résidu (`restoreRecoveryWorktree`).
        mkdirSync(join(root, 'agent__run-budget'), { recursive: true })
        return {
          outcome: 'published-residue',
          agentId: 'run-budget',
          files: ['late.txt'],
          publishedSha: PUBLISHED_SHA
        }
      })
      const restarted = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-budget'],
          cleanupPublished: cleanupAfterRestart
        }),
        stateStore,
        nowFn: () => 20
      })

      expect(cleanupAfterRestart).not.toHaveBeenCalled()
      expect(restarted.activity()[0]).toMatchObject({
        state: 'ready',
        publication: 'cleanup-pending',
        retryCount: ESSAIS_MAX,
        attentionReason: 'retry-exhausted',
        worktreeAvailable: false
      })

      expect(await restarted.retryRunAsync('run-budget')).toMatchObject({
        state: 'ready',
        publication: 'published',
        attentionReason: 'post-publish-change',
        worktreeAvailable: true,
        retryCount: undefined
      })
      expect(cleanupAfterRestart).toHaveBeenCalledTimes(1)
      expect(cleanupAfterRestart).toHaveBeenCalledWith('run-budget', PUBLISHED_SHA, 'main')
      expect(stateStore.get('run-budget')).toMatchObject({
        publication: 'published',
        attentionReason: 'post-publish-change',
        retryCount: 0,
        worktreeAvailable: true
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('notifie onActivity à chaque changement (pour l’IPC → renderer)', async () => {
    const onActivity = vi.fn()
    const co = new RunWorktreeCoordinator({ manager: fakeManager(), nowFn: () => 1, onActivity })
    co.begin('run-1', 'Builder', true)
    await co.endAsync('run-1')
    expect(onActivity).toHaveBeenCalled()
    // dernier appel = état final merged
    const last = onActivity.mock.calls.at(-1)![0]
    expect(last[0].state).toBe('merged')
  })

  it('end sur run inconnu → undefined, ne jette pas', async () => {
    const co = new RunWorktreeCoordinator({ manager: fakeManager() })
    expect(await co.endAsync('nope')).toBeUndefined()
  })

  it('conserve au démarrage les copies orphelines sans verdict durable et ne les fusionne jamais', () => {
    const finalize = vi.fn<(id: string) => FinalizeResult>()
    const co = new RunWorktreeCoordinator({
      manager: fakeManager({
        listAgentIds: () => ['run-old', 'run-conflict'],
        finalize,
        changedFiles: (id) => (id === 'run-conflict' ? ['src/main/app/os.ts'] : [])
      }),
      nowFn: () => 42
    })

    expect(finalize).not.toHaveBeenCalled()
    expect(co.activity()).toEqual([
      expect.objectContaining({
        agentId: 'run-old',
        state: 'blocked',
        attentionReason: 'merge-failed',
        endedAtMs: 42
      }),
      expect.objectContaining({
        agentId: 'run-conflict',
        state: 'blocked',
        attentionReason: 'merge-failed',
        files: [{ path: 'src/main/app/os.ts', kind: 'mod' }],
        endedAtMs: 42
      })
    ])
  })

  it('bloque et rend actionnable une copie sans manifeste dès le démarrage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-orphan-no-manifest-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const worktreePath = join(root, 'agent__run-orphan')
      const finalize = vi.fn<(id: string) => FinalizeResult>()
      const recovered = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-orphan'],
          changedFiles: () => ['orphan.txt'],
          describe: () => ({
            workspacePath: '/repo',
            worktreePath,
            baseBranch: 'main',
            baseSha: TEST_SHA
          }),
          finalize
        }),
        stateStore,
        nowFn: () => 30
      })

      expect(finalize).not.toHaveBeenCalled()
      expect(recovered.activity()[0]).toMatchObject({
        state: 'blocked',
        worktreePath,
        verdict: 'unknown',
        publication: 'blocked',
        attentionReason: 'merge-failed',
        endedAtMs: 30
      })
      expect(stateStore.get('run-orphan')).toMatchObject({
        verdict: 'unknown',
        publication: 'blocked'
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('sort de working une copie sans manifeste quand son processus disparaît', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-orphan-process-exit-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const worktreePath = join(root, 'agent__run-orphan-live')
      let active = true
      const finalize = vi.fn<(id: string) => FinalizeResult>()
      const recovered = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-orphan-live'],
          hasActiveProcesses: () => active,
          describe: () => ({
            workspacePath: '/repo',
            worktreePath,
            baseBranch: 'main',
            baseSha: TEST_SHA
          }),
          finalize
        }),
        stateStore,
        nowFn: () => 30
      })

      expect(recovered.activity()[0]).toMatchObject({ state: 'working', worktreePath })
      active = false
      await recovered.retryRecoveryAsync()

      expect(finalize).not.toHaveBeenCalled()
      expect(recovered.activity()[0]).toMatchObject({
        state: 'blocked',
        worktreePath,
        verdict: 'unknown',
        publication: 'blocked',
        attentionReason: 'merge-failed',
        endedAtMs: 30
      })
      expect(stateStore.get('run-orphan-live')).toMatchObject({
        verdict: 'unknown',
        publication: 'blocked'
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('persiste un verdict rouge et le conserve après deux redémarrages', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-coordinator-restart-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      const finalize = vi.fn((id: string): FinalizeResult => ({
        outcome: 'merged',
        agentId: id,
        committed: true
      }))
      const manager = fakeManager({
        finalize,
        listAgentIds: () => ['run-red'],
        acquire: (id) => join(root, `agent__${id}`),
        describe: (id) => ({
          workspacePath: '/repo',
          worktreePath: join(root, `agent__${id}`),
          baseBranch: 'main',
          baseSha: TEST_SHA
        })
      })
      const first = new RunWorktreeCoordinator({ manager, stateStore, nowFn: () => 10 })
      first.begin('run-red', 'Builder', true, { task: 'corrige', role: 'build' })
      await first.endAsync('run-red', { merge: false })

      const second = new RunWorktreeCoordinator({ manager, stateStore, nowFn: () => 20 })
      const third = new RunWorktreeCoordinator({ manager, stateStore, nowFn: () => 30 })

      expect(finalize).not.toHaveBeenCalled()
      expect(stateStore.get('run-red')).toMatchObject({
        verdict: 'red',
        publication: 'not-requested'
      })
      expect(second.activity()[0]).toMatchObject({ agentId: 'run-red', state: 'ready' })
      expect(third.activity()[0]).toMatchObject({ agentId: 'run-red', state: 'ready' })
    } finally {
      await retirerDossierDeTest(root)
    }
  })
  it.each([
    ['red', 'not-requested', 'ready'],
    ['cancelled', 'not-requested', 'ready'],
    ['unknown', 'blocked', 'blocked'],
    // Un run coupé par un arrêt de l'application converge vers `interrupted`, pas `blocked` :
    // il n'a été refusé par rien. Le reste de l'assertion (sortie de `working`, aucune
    // finalisation, verdict persisté) est inchangé — seul le libellé cessait d'être vrai.
    ['interrupted', 'blocked', 'interrupted'],
    ['running', 'not-requested', 'interrupted']
  ] as const)(
    'fait converger un run %s récupéré dès que son processus disparaît',
    async (verdict, publication, expectedState) => {
      const root = mkdtempSync(join(tmpdir(), `autowin-${verdict}-process-exit-`))
      try {
        const stateStore = new WorktreeRunStateStore(root, 'repo-a')
        stateStore.save({
          version: 1,
          repoId: 'repo-a',
          runId: `run-${verdict}`,
          agentName: 'Builder',
          worktreePath: join(root, `agent__run-${verdict}`),
          baseBranch: 'main',
          baseSha: TEST_SHA,
          verdict,
          publication,
          files: [{ path: 'a.txt', kind: 'mod' }],
          createdAtMs: 10,
          updatedAtMs: 20
        })
        let active = true
        const finalize = vi.fn<(id: string) => FinalizeResult>()
        const recovered = new RunWorktreeCoordinator({
          manager: fakeManager({
            listAgentIds: () => [`run-${verdict}`],
            hasActiveProcesses: () => active,
            finalize
          }),
          stateStore,
          nowFn: () => 30
        })

        expect(recovered.activity()[0]).toMatchObject({ state: 'working', recovered: true })
        active = false
        await recovered.retryRecoveryAsync()

        expect(finalize).not.toHaveBeenCalled()
        expect(recovered.activity()[0]).toMatchObject({
          state: expectedState,
          endedAtMs: 30,
          recovered: true
        })
        if (verdict === 'running') {
          expect(stateStore.get(`run-${verdict}`)).toMatchObject({
            verdict: 'interrupted',
            publication: 'blocked'
          })
        }
      } finally {
        await retirerDossierDeTest(root)
      }
    }
  )

  it('ne finalise jamais un manifeste vert forge au redemarrage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-forged-restart-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      mkdirSync(join(root, '.runs'), { recursive: true })
      writeFileSync(
        stateStore.pathFor('forged-green'),
        JSON.stringify({
          version: 1,
          repoId: 'repo-a',
          runId: 'forged-green',
          agentName: 'Intrus',
          worktreePath: '',
          baseBranch: '',
          baseSha: '',
          verdict: 'green',
          publication: 'pending',
          files: [],
          createdAtMs: 10,
          updatedAtMs: 20
        })
      )
      const finalize = vi.fn<(id: string) => FinalizeResult>()

      const restarted = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['forged-green'],
          finalize
        }),
        stateStore,
        nowFn: () => 30
      })

      expect(finalize).not.toHaveBeenCalled()
      expect(restarted.activity()[0]).toMatchObject({
        agentId: 'forged-green',
        state: 'blocked',
        verdict: 'unknown',
        publication: 'blocked'
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('bloque une reprise structurellement valide que Git ne peut pas prouver', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-unproven-restart-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      mkdirSync(join(root, '.runs'), { recursive: true })
      writeFileSync(
        stateStore.pathFor('unproven-green'),
        JSON.stringify({
          version: 1,
          repoId: 'repo-a',
          runId: 'unproven-green',
          agentName: 'Intrus',
          worktreePath: join(root, 'agent__unproven-green'),
          baseBranch: 'main',
          baseSha: TEST_SHA,
          verdict: 'green',
          publication: 'pending',
          files: [],
          createdAtMs: 10,
          updatedAtMs: 20
        })
      )
      const finalize = vi.fn<(id: string) => FinalizeResult>()
      const validateRecoveryContext = vi.fn(() => ({
        ok: false as const,
        detail: 'contexte Git non prouve'
      }))

      const restarted = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['unproven-green'],
          finalize,
          validateRecoveryContext
        }),
        stateStore,
        nowFn: () => 30
      })

      await attendreQue(() => restarted.activity()[0]?.state === 'blocked')
      expect(validateRecoveryContext).toHaveBeenCalledOnce()
      expect(finalize).not.toHaveBeenCalled()
      expect(restarted.activity()[0]).toMatchObject({
        agentId: 'unproven-green',
        state: 'blocked',
        verdict: 'green',
        publication: 'blocked',
        detail: 'contexte Git non prouve'
      })
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  /**
   * WORKTREE ORPHELIN D'UN RUN INTERROMPU. Le redemarrage marque deja `interrupted` un run dont le
   * processus a disparu (`verdict: 'running'` -> `interrupted`), mais RIEN ne permettait de savoir
   * quelles copies isolees restaient sur le disque a cause de ca : elles restaient noyees dans
   * l'activite generale. On les LISTE — jamais on ne les supprime : le travail d'un agent tue par la
   * fermeture de l'app est recuperable, et une suppression est irreversible.
   */
  it('liste les copies isolees des runs interrompus, sans jamais les supprimer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-interrupted-worktrees-'))
    try {
      const stateStore = new WorktreeRunStateStore(root, 'repo-a')
      for (const [runId, verdict] of [
        ['run-zombie', 'running'],
        ['run-fini', 'green']
      ] as const) {
        stateStore.save({
          version: 1,
          repoId: 'repo-a',
          runId,
          agentName: 'Builder',
          task: 'une tache interrompue',
          conversationId: 'conv-1056',
          worktreePath: join(root, `agent__${runId}`),
          baseBranch: 'main',
          baseSha: TEST_SHA,
          verdict,
          publication: verdict === 'green' ? 'complete' : 'not-requested',
          files: [{ path: 'a.txt', kind: 'mod' }],
          createdAtMs: 10,
          updatedAtMs: 20
        })
      }
      const remove = vi.fn()
      const coordinator = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => ['run-zombie', 'run-fini'],
          hasActiveProcesses: () => false,
          remove
        }),
        stateStore,
        nowFn: () => 30
      })

      const orphelins = coordinator.interruptedWorktrees()

      expect(orphelins).toEqual([
        {
          runId: 'run-zombie',
          worktreePath: join(root, 'agent__run-zombie'),
          task: 'une tache interrompue',
          conversationId: 'conv-1056'
        }
      ])
      // Contrainte dure : lister n'est pas nettoyer. Une suppression ici serait irreversible.
      expect(remove).not.toHaveBeenCalled()
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  /** P0-4 : la résolution humaine d'un conflit repasse par la transaction protégée. */
  describe('resolveConflictAsync (décision humaine sur un conflit)', () => {
    async function conflictedCoordinator(
      arbitrage: (id: string, options?: unknown) => Promise<FinalizeResult>
    ): Promise<{ co: RunWorktreeCoordinator; arbitrer: ReturnType<typeof vi.fn> }> {
      const enConflit = async (id: string): Promise<FinalizeResult> => ({
        outcome: 'conflict',
        agentId: id,
        files: ['os.ts'],
        baseSha: 'base111',
        agentSha: 'agent222'
      })
      const arbitrer = vi.fn(arbitrage).mockImplementationOnce(enConflit)
      const manager = {
        ...fakeManager(),
        finalizeAsync: arbitrer,
        changedFilesAsync: async () => ['os.ts']
      }
      const co = new RunWorktreeCoordinator({ manager, nowFn: () => 9 })
      co.begin('run-1', 'Judge', true)
      await co.endAsync('run-1')
      return { co, arbitrer }
    }

    it('« garder la version de l’agent » rejoue l’intégration avec la stratégie theirs', async () => {
      const finalizeAsync = async (id: string): Promise<FinalizeResult> =>
        ({
          outcome: 'merged',
          agentId: id,
          committed: true,
          publishedSha: PUBLISHED_SHA
        }) as FinalizeResult
      const { co, arbitrer } = await conflictedCoordinator(finalizeAsync)

      const result = await co.resolveConflictAsync('run-1', 'agent')

      expect(result).toEqual({ resolved: true, agentId: 'run-1', outcome: 'merged' })
      expect(arbitrer).toHaveBeenLastCalledWith(
        'run-1',
        expect.objectContaining({ conflictStrategy: 'theirs' })
      )
      expect(co.activity()[0].state).toBe('merged')
    })

    it('« garder ma version » utilise la stratégie ours sans toucher au workspace autrement', async () => {
      const finalizeAsync = async (id: string): Promise<FinalizeResult> =>
        ({ outcome: 'merged', agentId: id, committed: true }) as FinalizeResult
      const { co, arbitrer } = await conflictedCoordinator(finalizeAsync)

      await co.resolveConflictAsync('run-1', 'mine')

      expect(arbitrer).toHaveBeenLastCalledWith(
        'run-1',
        expect.objectContaining({ conflictStrategy: 'ours' })
      )
    })

    it('un refus de la base ne prétend jamais avoir résolu', async () => {
      const finalizeAsync = async (id: string): Promise<FinalizeResult> =>
        ({
          outcome: 'blocked',
          agentId: id,
          files: ['os.ts'],
          reason: 'base-dirty'
        }) as FinalizeResult
      const { co } = await conflictedCoordinator(finalizeAsync)

      const result = await co.resolveConflictAsync('run-1', 'agent')

      expect(result).toMatchObject({ resolved: false, reason: 'blocked' })
      expect(co.activity()[0]).toMatchObject({ state: 'blocked', attentionReason: 'base-dirty' })
    })

    it('refuse un bureau qui n’est pas en conflit', async () => {
      const co = new RunWorktreeCoordinator({ manager: fakeManager(), nowFn: () => 9 })
      co.begin('run-2', 'Builder', true)

      expect(await co.resolveConflictAsync('run-2', 'agent')).toEqual({
        resolved: false,
        reason: 'not-conflict'
      })
      expect(await co.resolveConflictAsync('inconnu', 'agent')).toEqual({
        resolved: false,
        reason: 'invalid-agent'
      })
    })
  })
})

/**
 * Defaut vecu : les deux chemins symetriques de finalisation recuperee attrapaient l'exception de
 * publication avec un `catch {}` NU. Ils persistaient bien « bloque · merge-failed », mais la CAUSE
 * reelle etait jetee — l'utilisateur lisait un echec sans savoir quoi reparer. La classification
 * n'est pas en cause : c'est le message qui manquait, en plus d'elle.
 */
describe('RunWorktreeCoordinator — cause conservee quand la reprise de publication jette', () => {
  const SENTINELLE = 'sentinelle-cause-publication-9f3c2a7e'

  function manifesteVertEnAttente(root: string, runId: string): WorktreeRunStateStore {
    const stateStore = new WorktreeRunStateStore(root, 'repo-a')
    stateStore.save({
      version: 1,
      repoId: 'repo-a',
      runId,
      agentName: 'Builder',
      worktreePath: join(root, `agent__${runId}`),
      baseBranch: 'main',
      baseSha: TEST_SHA,
      verdict: 'green',
      publication: 'pending',
      files: [{ path: 'a.txt', kind: 'mod' as const }],
      createdAtMs: 10,
      updatedAtMs: 20
    })
    return stateStore
  }

  /** ORACLE COMMUN aux deux gestionnaires : celui dont git tourne dans un Worker, et celui qui n'en a pas. */
  async function laCauseEstConservee(
    coordinator: RunWorktreeCoordinator,
    stateStore: WorktreeRunStateStore,
    runId: string,
    cause: string
  ): Promise<void> {
    await attendreQue(() => coordinator.activity()[0]?.attentionReason === 'merge-failed')
    // 1. L'activite (ce que lit l'IPC -> renderer, et l'orchestrateur via `finalActivity`).
    expect(coordinator.activity()[0]).toMatchObject({
      agentId: runId,
      state: 'blocked',
      attentionReason: 'merge-failed',
      detail: cause
    })
    // get() peut encore lire la valeur en mémoire. Attendre son écriture prouve la persistance
    // et évite de supprimer le dossier pendant que le manifeste y est renommé.
    const chemin = stateStore.pathFor(runId)
    expect(await attendreFichier(chemin)).toBe(true)
    expect(depotEnCours(chemin)).toBeUndefined()
    expect(stateStore.get(runId)).toMatchObject({
      publication: 'blocked',
      attentionReason: 'merge-failed',
      detail: cause
    })
  }

  it('sans Worker git — conserve `merge-failed` ET le message de l’exception', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-cause-sync-'))
    try {
      const runId = 'run-cause-sync'
      const stateStore = manifesteVertEnAttente(root, runId)
      const coordinator = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => [runId],
          finalize: () => {
            throw new Error(SENTINELLE)
          }
        }),
        stateStore,
        nowFn: () => 30
      })

      await laCauseEstConservee(coordinator, stateStore, runId, SENTINELLE)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('avec Worker git — meme invariant, sans quoi la production reste muette', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-cause-async-'))
    try {
      const runId = 'run-cause-async'
      const stateStore = manifesteVertEnAttente(root, runId)
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [runId] }),
          operationsAreIsolated: () => true,
          recoveryInventoryAsync: async () => ({
            residues: { cleaned: 0, recovered: [], blocked: [] },
            agents: [{ agentId: runId, active: false, changedFiles: ['a.txt'] }]
          }),
          finalizeAsync: async () => {
            throw new Error(SENTINELLE)
          }
        },
        stateStore,
        nowFn: () => 30
      })

      await laCauseEstConservee(coordinator, stateStore, runId, SENTINELLE)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('une valeur jetee qui n’est pas une Error reste lisible (String), jamais « [object Object] »', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-cause-non-error-'))
    try {
      const runId = 'run-cause-non-error'
      const stateStore = manifesteVertEnAttente(root, runId)
      const coordinator = new RunWorktreeCoordinator({
        manager: fakeManager({
          listAgentIds: () => [runId],
          finalize: () => {
            throw SENTINELLE
          }
        }),
        stateStore,
        nowFn: () => 30
      })

      await laCauseEstConservee(coordinator, stateStore, runId, SENTINELLE)
    } finally {
      await retirerDossierDeTest(root)
    }
  })

  it('avec Worker git — conserve aussi une valeur jetee non-Error via String', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-cause-async-non-error-'))
    try {
      const runId = 'run-cause-async-non-error'
      const stateStore = manifesteVertEnAttente(root, runId)
      const coordinator = new RunWorktreeCoordinator({
        manager: {
          ...fakeManager({ listAgentIds: () => [runId] }),
          operationsAreIsolated: () => true,
          recoveryInventoryAsync: async () => ({
            residues: { cleaned: 0, recovered: [], blocked: [] },
            agents: [{ agentId: runId, active: false, changedFiles: ['a.txt'] }]
          }),
          finalizeAsync: async () => {
            throw SENTINELLE
          }
        },
        stateStore,
        nowFn: () => 30
      })

      await laCauseEstConservee(coordinator, stateStore, runId, SENTINELLE)
    } finally {
      await retirerDossierDeTest(root)
    }
  })
})
