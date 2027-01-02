import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { WorktreeManager } from './worktree-manager'

/** Un worker qui finit une commande git toutes les 40 ms, sans jamais poser de fichier. */
function gestionnaire(commandes: number, repond: boolean): WorktreeManager {
  const worker = Object.assign(new EventEmitter(), {
    postMessage: () => {
      for (let id = 1; id <= commandes; id += 1) {
        const commande = { type: 'etape', id, commande: 'git rev-parse' }
        setTimeout(() => {
          worker.emit('message', { ...commande, phase: 'debut', ms: Date.now() })
          worker.emit('message', { ...commande, phase: 'fin', code: 0 })
        }, id * 40)
      }
      if (!repond) return
      setTimeout(
        () => worker.emit('message', { type: 'result', value: { ok: true }, termineA: Date.now() }),
        (commandes + 1) * 40
      )
    },
    terminate: async () => 0
  })
  return new WorktreeManager({
    baseRepo: tmpdir(),
    worktreeRoot: tmpdir(),
    racineCopiesDeTaches: tmpdir(),
    operationTimeoutMs: 100,
    operationWorkerFactory: () => worker
  } as unknown as ConstructorParameters<typeof WorktreeManager>[0])
}
const CONTEXTE = {} as Parameters<WorktreeManager['validateRecoveryContextAsync']>[1]

describe('valider une reprise sur un poste lent', () => {
  it('va au bout tant que ses commandes git se terminent, même au-delà du délai', async () => {
    await expect(
      gestionnaire(8, true).validateRecoveryContextAsync('run-x-1', CONTEXTE)
    ).resolves.toEqual({ ok: true })
  })

  it('lire la copie suit la même règle', async () => {
    await expect(gestionnaire(8, true).describeAsync('run-x-1')).resolves.toEqual({ ok: true })
  })

  it('reste coupée quand plus aucune commande ne finit', async () => {
    await expect(
      gestionnaire(1, false).validateRecoveryContextAsync('run-x-1', CONTEXTE)
    ).rejects.toThrow(/sans progrès/)
  })
})
