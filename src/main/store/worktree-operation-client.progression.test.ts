import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { fichiersDesCopies } from './progression-de-copie'
import { WorktreeOperationClient } from './worktree-operation-client'

/** Un worker muet jusqu'à `apres` ms, puis qui répond ; sans `apres`, il ne répond jamais. */
function client(apres?: number): WorktreeOperationClient {
  const worker = Object.assign(new EventEmitter(), {
    postMessage: () => {
      if (apres !== undefined)
        setTimeout(
          () => worker.emit('message', { type: 'result', value: 42, termineA: Date.now() }),
          apres
        )
    },
    terminate: async () => 0
  })
  return new WorktreeOperationClient('worker.js', { timeoutMs: 30, workerFactory: () => worker })
}
const PREPARE = { operation: 'prepare', agentId: 'run-x-1' } as const

describe('une opération lente mais qui avance n’est plus coupée', () => {
  it('va au bout quand des fichiers continuent d’arriver', async () => {
    let fichiers = 0
    await expect(
      client(140).run(PREPARE, {}, { progression: async () => (fichiers += 50) })
    ).resolves.toBe(42)
  })

  it('est coupée dès qu’une période entière passe sans rien de neuf', async () => {
    const debut = Date.now()
    await expect(client().run(PREPARE, {}, { progression: async () => 120 })).rejects.toThrow(
      /Opération worktree interrompue après .*sans progrès/
    )
    // La première période constate 120 fichiers, la seconde qu'ils sont toujours 120.
    expect(Date.now() - debut).toBeLessThan(1_000)
  })

  it('reste bornée par son plafond, même si elle avance toujours', async () => {
    let fichiers = 0
    await expect(
      client().run(PREPARE, {}, { progression: async () => ++fichiers, plafondMs: 100 })
    ).rejects.toThrow(/Opération worktree interrompue/)
  })

  it('une mesure illisible ne compte pas comme un progrès', async () => {
    await expect(
      client().run(PREPARE, {}, { progression: async () => Promise.reject(new Error('EPERM')) })
    ).rejects.toThrow(/interrompue/)
  })

  it('sans mesure de progression, le délai reste celui d’avant', async () => {
    await expect(client(140).run(PREPARE)).rejects.toThrow(/après 30 ms/)
  })
})

describe('fichiersDesCopies', () => {
  let racine = ''
  afterEach(() => supprimerArbre(racine))

  it('compte la copie de l’agent et sa copie d’intégration, sans suivre node_modules ni un autre run', async () => {
    racine = mkdtempSync(join(tmpdir(), 'progression-copie-'))
    const copie = join(racine, 'run-x-1')
    const partage = join(racine, 'partage')
    for (const d of ['run-x-1/src', 'integration__run-x-1__abc', 'run-y-1', 'partage'])
      mkdirSync(join(racine, d), { recursive: true })
    for (const f of [
      'run-x-1/a',
      'run-x-1/src/b',
      'integration__run-x-1__abc/c',
      'run-y-1/d',
      'partage/e'
    ])
      writeFileSync(join(racine, f), '')
    symlinkSync(partage, join(copie, 'node_modules'), 'junction')
    // a, src, src/b, node_modules (le lien seul), puis c.
    expect(await fichiersDesCopies(copie, racine, 'run-x-1')).toBe(5)
    const absente = join(racine, 'absente')
    expect(await fichiersDesCopies(absente, absente, 'run-x-1')).toBe(0)
  })
})
