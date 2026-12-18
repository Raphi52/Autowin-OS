import { describe, expect, it, vi } from 'vitest'
import { DETAIL_RUN_SUSPENDU, RunWorktreeCoordinator } from './run-worktree-coordinator'

/**
 * UN RUN ARRÊTÉ PAR LE MUR DE QUOTA GARDE SA COPIE (2026-10-13).
 *
 * Sa reprise rouvre CETTE copie (`resumeExisting`). La finalisation rouge ordinaire libère une copie
 * vide et classe « triée » une copie pleine : sur un run suspendu, la première fait échouer la
 * reprise (« copie durable absente »), la seconde fait taire un travail qui n'a pas été refusé.
 * Les deux jumeaux (`end`, `endAsync`) sont couverts : ce fichier a déjà payé un correctif posé sur
 * un seul des deux.
 */
const managerDouble = (fichiers: string[]) => {
  const marquerTravailTrie = vi.fn().mockReturnValue(true)
  const preserverEtLiberer = vi.fn().mockReturnValue({ outcome: 'libere' })
  const manager = {
    acquire: (id: string) => `/tmp/agent__${id}`,
    listAgentIds: () => [],
    remove: () => undefined,
    changedFiles: () => fichiers,
    changedFilesAsync: async () => fichiers,
    finalize: () => ({ ok: true, files: [] }),
    finalizeAsync: async () => ({ ok: true, files: [] }),
    describe: (id: string) => ({
      workspacePath: '/repo',
      worktreePath: `/tmp/agent__${id}`,
      baseBranch: 'main',
      baseSha: '2'.repeat(40)
    }),
    marquerTravailTrie,
    preserverEtLiberer
  } as unknown as ConstructorParameters<typeof RunWorktreeCoordinator>[0]['manager']
  return { manager, marquerTravailTrie, preserverEtLiberer }
}

describe('run suspendu par le mur de quota', () => {
  it('copie VIDE : gardée pour la reprise', async () => {
    const { manager, preserverEtLiberer, marquerTravailTrie } = managerDouble([])
    const co = new RunWorktreeCoordinator({ manager, nowFn: () => 1 })
    co.begin('run-mur', 'Run coupé en phase frame', true)
    await co.endAsync('run-mur', { merge: false, suspendu: true })
    expect(preserverEtLiberer).not.toHaveBeenCalled()
    expect(marquerTravailTrie).not.toHaveBeenCalled()
    expect(co.activity()[0]).toMatchObject({ state: 'ready', verdict: 'red' })
  })

  it('copie PLEINE : ni libérée ni classée triée, et le motif est dit', async () => {
    const { manager, preserverEtLiberer, marquerTravailTrie } = managerDouble([
      'src/main/app/os.ts'
    ])
    const co = new RunWorktreeCoordinator({ manager, nowFn: () => 1 })
    co.begin('run-mur', 'Run coupé en phase clean', true)
    await co.endAsync('run-mur', { merge: false, suspendu: true })
    expect(preserverEtLiberer).not.toHaveBeenCalled()
    expect(marquerTravailTrie).not.toHaveBeenCalled()
    expect(co.activity()[0]).toMatchObject({ state: 'ready', verdict: 'red' })
  })

  it('témoin : un run rouge ordinaire vide est toujours libéré', async () => {
    const { manager, preserverEtLiberer } = managerDouble([])
    const co = new RunWorktreeCoordinator({ manager, nowFn: () => 1 })
    co.begin('run-rouge', 'Run refusé', true)
    await co.endAsync('run-rouge', { merge: false })
    expect(preserverEtLiberer).toHaveBeenCalledWith('run-rouge')
  })

  it.each(['refus', 'conflit'])(
    'attend le rangement sans bloquer la fenêtre après %s',
    async (cas) => {
      const { manager, preserverEtLiberer } = managerDouble([])
      let range = false
      const ranger = vi.fn(async () => {
        await new Promise<void>((fin) => setImmediate(fin))
        range = true
        return { outcome: 'libere' as const }
      })
      const co = new RunWorktreeCoordinator({
        manager: {
          ...manager,
          hasActiveProcesses: () => false,
          preserverEtLibererAsync: ranger,
          finalizeAsync: async () => ({
            outcome: 'conflict' as const,
            agentId: 'run-test',
            files: ['fichier.ts'],
            baseSha: '2'.repeat(40),
            agentSha: '3'.repeat(40)
          })
        },
        nowFn: () => 1
      })
      co.begin('run-test', 'Rangement', true)
      await co.endAsync('run-test', { merge: cas === 'conflit' })
      expect(preserverEtLiberer).not.toHaveBeenCalled()
      expect(ranger).toHaveBeenCalledWith('run-test')
      expect(range).toBe(true)
    }
  )

  it('le libellé dit pourquoi la copie attend', () => {
    expect(DETAIL_RUN_SUSPENDU).toMatch(/mur de quota/)
  })
})
