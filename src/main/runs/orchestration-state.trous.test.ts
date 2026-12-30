import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  loadOrchestrationStates,
  saveOrchestrationState,
  saveOrchestrationStateAsync,
  type OrchestrationRunState
} from './orchestration-state'

/** Un état incohérent se refuse à l'écriture : enregistré, il serait illisible à la reprise. */
describe('checkpoint de run — un état invalide se refuse, il ne se perd pas en silence', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it.each([
    ['tout de suite', saveOrchestrationState],
    ['hors du fil principal', saveOrchestrationStateAsync]
  ])('écriture %s', async (_mode, enregistrer) => {
    root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    const etat = {
      runId: 'run-invalide',
      task: 'tâche',
      phaseOutputs: 'pas une liste',
      startedAt: 1,
      updatedAt: 2
    } as unknown as OrchestrationRunState
    await expect(async () => enregistrer(root, etat)).rejects.toThrow('causalement invalide')
    expect(loadOrchestrationStates(root)).toEqual([])
    expect(readdirSync(root)).toEqual([])
    // Jumeau : le même état, bien formé, s'enregistre.
    await enregistrer(root, { ...etat, phaseOutputs: [] })
    expect(loadOrchestrationStates(root).map(({ runId }) => runId)).toEqual(['run-invalide'])
  })

  it('un identifiant qui sort du dossier est refusé, rien n’est écrit', async () => {
    root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    const etat = { runId: '../dehors', task: 't', phaseOutputs: [], startedAt: 1, updatedAt: 2 }
    await expect(async () => saveOrchestrationStateAsync(root, etat)).rejects.toThrow()
    expect(readdirSync(root)).toEqual([])
  })

  it('le dossier des états se crée à la première écriture', async () => {
    root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    const dossier = join(root, 'jamais', 'créé')
    const etat = { runId: 'run-neuf', task: 't', phaseOutputs: [], startedAt: 1, updatedAt: 2 }
    await saveOrchestrationStateAsync(dossier, etat)
    expect(readdirSync(dossier)).toEqual(['run-neuf.json'])
  })
})
