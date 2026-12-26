import { describe, expect, it, vi } from 'vitest'
import type { IssueDeSuiteComplete } from '../orchestration/suite-complete-du-plan'
import { parseTaskInput } from './task-manager-ipc'
import { dispatcherAvecSuiteDeNuit, seedSuiteDeNuit, suiteDeNuitSeed } from './suite-de-nuit'
import type { TaskDispatcher } from './task-scheduler'
import { TaskStore } from './task-store'
import type { ScheduledTask, TaskOccurrence } from './types'

const store = (): TaskStore => {
  let n = 0
  return new TaskStore({ now: () => Date.parse('2026-12-26T15:00:00Z'), id: () => `t${++n}` })
}
const occurrence = { id: 'o1' } as TaskOccurrence

describe('seedSuiteDeNuit', () => {
  it('pose une tâche chaque nuit à 3 h, une seule fois, même supprimée', () => {
    const taches = store()
    const id = seedSuiteDeNuit(taches, true)!
    expect(taches.getTask(id)?.nextRunAt).toBe(Date.parse('2026-12-27T02:00:00Z'))
    taches.remove(id)
    expect(seedSuiteDeNuit(taches, true)).toBeUndefined()
  })

  it('n’en pose pas dans un projet sans envoi allégé, et la posera s’il le devient', () => {
    const taches = store()
    expect(seedSuiteDeNuit(taches, false)).toBeUndefined()
    expect(seedSuiteDeNuit(taches, true)).toBeDefined()
  })

  it('l’écran des tâches sait l’enregistrer', () => {
    expect(parseTaskInput(suiteDeNuitSeed()).action).toBe('suite-complete')
  })
})

describe('dispatcherAvecSuiteDeNuit', () => {
  const nuit: ScheduledTask = {
    ...suiteDeNuitSeed(),
    id: 't1',
    nextRunAt: null,
    createdAt: 1,
    updatedAt: 1
  }
  const monter = (
    jouer: () => Promise<IssueDeSuiteComplete>
  ): { d: TaskDispatcher; run: ReturnType<typeof vi.fn<TaskDispatcher['run']>> } => {
    const run = vi.fn<TaskDispatcher['run']>(async () => ({
      status: 'completed',
      conversationId: 'conv-1'
    }))
    const envoisDuJour = async (): Promise<string> => 'abc123 fix(git): x'
    return { d: dispatcherAvecSuiteDeNuit({ suivant: { run }, jouer, envoisDuJour }), run }
  }

  it('verte : aucun fil', async () => {
    const { d, run } = monter(async () => ({ etat: 'verte', commit: 'a', detail: '' }))
    expect(await d.run(nuit, occurrence)).toEqual({ status: 'completed' })
    expect(run).not.toHaveBeenCalled()
  })

  const echecs: [string, () => Promise<IssueDeSuiteComplete>, string][] = [
    ['rouge', async () => ({ etat: 'rouge', detail: 'src/a.test.ts' }), 'src/a.test.ts'],
    ['non jouée', async () => ({ etat: 'indisponible', detail: 'coupée' }), 'coupée'],
    ['en panne', () => Promise.reject(new Error('disque plein')), 'disque plein']
  ]
  it.each(echecs)(
    '%s : un fil, avec la cause et les envois du jour',
    async (_cas, jouer, attendu) => {
      const { d, run } = monter(jouer)
      expect(await d.run(nuit, occurrence)).toMatchObject({ conversationId: 'conv-1' })
      const { prompt } = run.mock.calls[0][0]
      expect(prompt).toContain(attendu)
      expect(prompt).toContain('abc123 fix(git): x')
      expect(prompt).toContain(nuit.prompt)
    }
  )

  it('laisse passer toute autre tâche, inchangée', async () => {
    const jouer = vi.fn<() => Promise<IssueDeSuiteComplete>>()
    const { d, run } = monter(jouer)
    const autre: ScheduledTask = { ...nuit, action: undefined }
    await d.run(autre, occurrence)
    expect(run).toHaveBeenCalledWith(autre, occurrence)
    expect(jouer).not.toHaveBeenCalled()
  })
})
