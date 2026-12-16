import { describe, expect, it } from 'vitest'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import { WorktreeRunStateStore, type WorktreeRunRecord } from './worktree-run-state'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SHA = 'a'.repeat(40)

const enregistrementEnConflit = (runId: string, racine: string) => ({
  version: 1 as const,
  repoId: 'depot-test',
  runId,
  agentName: 'Agent',
  worktreePath: join(racine, `agent__${runId}`),
  baseBranch: 'main',
  baseSha: SHA,
  verdict: 'green' as const,
  publication: 'blocked' as const,
  conflictFile: 'src/a.ts',
  conflictBaseSha: 'b'.repeat(40),
  conflictAgentSha: 'c'.repeat(40),
  files: [{ path: 'src/a.ts', kind: 'mod' as const }],
  createdAtMs: 1,
  updatedAtMs: 2
})

function horsReprise(): never {
  throw new Error('Opération Git inattendue pendant la reprise')
}

// Le suivi doit retirer le conflit avant la sauvegarde. Le magasin doit toujours refuser
// une écriture directe incohérente, même si les références de publication sont identiques.
describe('manifeste pendant la résolution d’un conflit', () => {
  it.each(['automatique', 'manuelle'])(
    'reprise %s du conflit de run-88dbb45b2816-1 : onPrepared enregistre la fusion sans le conflit',
    async (reprise) => {
      const racine = mkdtempSync(join(tmpdir(), 'wt-reprise-conflit-'))
      const runId = 'run-88dbb45b2816-1'
      const repoId = 'c8c45d39125c47f0'
      const store = new WorktreeRunStateStore(racine, repoId, { racineCopiesDeTaches: racine })
      const agentSha = '864693d1d1204c2259749bd694198e5f0944bb11'
      const baseSha = '99a608f873a4b982e6ecced9c9df31bea9e69e31'
      const conflit = {
        conflictFile: 'azure-pipelines.yml',
        conflictBaseSha: baseSha,
        conflictAgentSha: agentSha
      }
      const publication = { publicationBaseSha: baseSha, publicationAgentSha: agentSha }
      // Données de reprise du manifeste réel, sans le texte de la tâche ni les identifiants du fil.
      const initial: WorktreeRunRecord = {
        version: 1,
        repoId,
        runId,
        agentName: 'Agent',
        role: 'build',
        worktreePath: join(racine, runId),
        worktreeAvailable: true,
        baseBranch: 'main',
        baseSha: '17826276bee62e15f2d6feffa2ceb554ea2c9ba4',
        sourceSha: '309fbc1dbdd5e69c3ddfd85e9d99313b56bebc5a',
        canonicalBaseRef: 'origin/main',
        excludedDirtyFileCount: 0,
        excludedDirtyFilesTruncated: false,
        verdict: 'green',
        publication: 'blocked',
        files: [
          { path: conflit.conflictFile, kind: 'mod' },
          { path: 'deploiement/README.md', kind: 'mod' }
        ],
        ...conflit,
        ...publication,
        retryCount: 0,
        createdAtMs: 1797358917102,
        updatedAtMs: 1797423914094
      }
      let actif = reprise === 'automatique'
      let avantPreparation: WorktreeRunRecord | undefined
      let enIntegration: WorktreeRunRecord | undefined
      let co: RunWorktreeCoordinator | undefined
      try {
        store.save(initial)
        expect(await attendreFichier(store.pathFor(runId))).toBe(true)
        expect(store.get(runId)).toEqual(initial)
        co = new RunWorktreeCoordinator({
          stateStore: store,
          pointsDeRepriseVivants: () => new Set<string>(),
          manager: {
            acquire: horsReprise,
            describe: horsReprise,
            remove: horsReprise,
            markProcess: horsReprise,
            markSpawnIntent: horsReprise,
            confirmSpawn: horsReprise,
            finalize: horsReprise,
            listAgentIds: () => [runId],
            hasActiveProcesses: () => actif,
            changedFiles: () => initial.files.map((f) => f.path),
            validateRecoveryContext: () => ({ ok: true }),
            finalizeAsync: async (agentId, options) => {
              avantPreparation = store.get(agentId)
              options?.onPrepared?.(agentSha, baseSha)
              enIntegration = store.get(agentId)
              return { outcome: 'merged', agentId, committed: true, publishedSha: agentSha }
            }
          }
        })
        if (actif) {
          // Au démarrage, la reprise automatique attend la fin du processus encore actif.
          actif = false
          await co.retryRecoveryAsync()
        } else {
          expect(co.activity()[0].conflictFile).toBe(conflit.conflictFile)
          await co.retryRunAsync(runId)
        }
        expect(enIntegration, co.activity()[0].detail).toMatchObject({
          verdict: 'green',
          publication: 'integrating',
          ...publication
        })
        if (reprise === 'automatique') expect(avantPreparation).toMatchObject(initial)
        else expect(avantPreparation).toMatchObject({ publication: 'pending', ...publication })
        for (const champ of Object.keys(conflit)) {
          if (reprise === 'manuelle') expect(avantPreparation).not.toHaveProperty(champ)
          expect(enIntegration).not.toHaveProperty(champ)
        }
        expect(co.activity()[0]).toMatchObject({ state: 'merged', conflictFile: undefined })
        expect(store.get(runId)).toMatchObject({ publication: 'complete', ...publication })
      } finally {
        co?.arreterLeBalayageAutomatique()
        expect(await attendreFichier(store.pathFor(runId))).toBe(true)
        rmSync(racine, { recursive: true, force: true })
      }
    }
  )

  it('accepte l’état bloqué porteur des deux SHA de conflit', () => {
    const racine = mkdtempSync(join(tmpdir(), 'wt-conflit-'))
    try {
      const store = new WorktreeRunStateStore(racine, 'depot-test')
      expect(() => store.save(enregistrementEnConflit('run-a', racine))).not.toThrow()
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })

  it('accepte le passage à « integrating » une fois les SHA de conflit effacés', () => {
    const racine = mkdtempSync(join(tmpdir(), 'wt-conflit-'))
    try {
      const store = new WorktreeRunStateStore(racine, 'depot-test')
      const base = enregistrementEnConflit('run-b', racine)
      const enResolution = {
        ...base,
        publication: 'integrating' as const,
        conflictFile: undefined,
        conflictBaseSha: undefined,
        conflictAgentSha: undefined
      }
      expect(() => store.save(enResolution)).not.toThrow()
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })

  it('REFUSE « integrating » tant que les SHA de conflit traînent — l’invariant qui piégeait', () => {
    const racine = mkdtempSync(join(tmpdir(), 'wt-conflit-'))
    try {
      const store = new WorktreeRunStateStore(racine, 'depot-test')
      const piege = {
        ...enregistrementEnConflit('run-c', racine),
        publication: 'integrating' as const
      }
      expect(() => store.save(piege)).toThrow(/Manifeste de bureau invalide/)
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })
})
