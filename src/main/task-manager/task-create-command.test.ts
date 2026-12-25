import { describe, expect, it, vi } from 'vitest'
import {
  createTaskFromCommand,
  deleteTaskFromCommand,
  listTasksFromCommand,
  updateTaskFromCommand,
  type TaskCreateDeps
} from './task-create-command'
import { TaskStore } from './task-store'
import type { TaskOccurrence } from './types'

const valide = {
  title: 'Rapport',
  prompt: 'Prepare le rapport.',
  enabled: true,
  mode: 'active-only',
  destination: { kind: 'existing', conversationId: 'conv-1' },
  schedule: {
    startDate: '2099-08-09',
    time: '09:00',
    timeZone: 'Europe/Paris',
    recurrence: { unit: 'day', interval: 1 }
  }
}

function banc(): {
  store: TaskStore
  deps: TaskCreateDeps
  refresh: ReturnType<typeof vi.fn>
  onChanged: ReturnType<typeof vi.fn>
} {
  const store = new TaskStore()
  const refresh = vi.fn(async () => {})
  const onChanged = vi.fn()
  return {
    store,
    refresh,
    onChanged,
    deps: {
      create: (i) => store.create(i),
      list: () => store.listTasks(),
      occurrences: (id) => store.listOccurrences(id),
      get: (id) => store.getTask(id),
      update: (id, i) => store.update(id, i),
      remove: (id) => store.remove(id),
      refresh,
      onChanged
    }
  }
}

describe('task_update / task_delete — mêmes gestes que les boutons de l’écran', () => {
  it('modifie partiellement (patch en objet ou en texte JSON), réarme, rend la tâche relue', async () => {
    const { store, deps, refresh, onChanged } = banc()
    const created = store.create(valide as never)
    const r = await updateTaskFromCommand({ id: created.id, patch: { title: 'Nouveau' } }, deps)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.task.title).toBe('Nouveau')
    expect(r.task.prompt).toBe(valide.prompt)
    const r2 = await updateTaskFromCommand({ id: created.id, patch: '{"enabled": false}' }, deps)
    expect(r2.ok && r2.task.enabled).toBe(false)
    expect(store.getTask(created.id)?.nextRunAt).toBeNull()
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(onChanged).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['champ inconnu', { patch: { titre: 'x' } }],
    ['patch vide', { patch: {} }],
    ['patch illisible', { patch: '{pas json' }],
    ['valeur invalide', { patch: { mode: 'toujours' } }]
  ])('task_update refuse (%s) sans rien écrire', async (_cas, extra) => {
    const { store, deps, refresh } = banc()
    const created = store.create(valide as never)
    const r = await updateTaskFromCommand({ id: created.id, ...extra }, deps)
    expect(r.ok).toBe(false)
    expect(store.getTask(created.id)?.title).toBe('Rapport')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('identifiant inconnu : échec franc qui cite les identifiants proches', async () => {
    const { store, deps } = banc()
    const created = store.create(valide as never)
    const mauvais = created.id.slice(0, -1) + 'Z'
    for (const r of [
      await updateTaskFromCommand({ id: mauvais, patch: { title: 'x' } }, deps),
      await deleteTaskFromCommand({ id: mauvais }, deps)
    ]) {
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toContain(created.id)
    }
    expect(store.listTasks()).toHaveLength(1)
  })

  it('task_delete supprime, réarme, et un doublon de nom reste intact', async () => {
    const { store, deps, refresh, onChanged } = banc()
    const a = store.create(valide as never)
    const b = store.create(valide as never)
    const r = await deleteTaskFromCommand({ id: a.id }, deps)
    expect(r.ok).toBe(true)
    expect(store.listTasks().map((t) => t.id)).toEqual([b.id])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('sans Task Manager (ou sans les gestes câblés) : refus nommé', async () => {
    expect((await updateTaskFromCommand({ id: 'x', patch: {} }, undefined)).ok).toBe(false)
    const { deps } = banc()
    const sansEdition = { ...deps, get: undefined, remove: undefined, update: undefined }
    const r = await deleteTaskFromCommand({ id: 'x' }, sansEdition)
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/indisponible/) })
  })
})

describe('task_create — rien que l’utilisateur ne puisse supprimer dans le Task Manager', () => {
  it('crée dans le stockage de l’écran, réarme le minuteur, et la suppression manuelle marche', async () => {
    const { store, deps, refresh, onChanged } = banc()
    const r = await createTaskFromCommand({ task: JSON.stringify(valide) }, deps)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(store.listTasks().map((t) => t.id)).toEqual([r.task.id])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(store.remove(r.task.id)).toBe(true)
    expect(store.listTasks()).toEqual([])
  })

  it('accepte une règle de surveillance (objet passé tel quel)', async () => {
    const { store, deps } = banc()
    const { schedule: _s, ...sansHoraire } = valide
    const r = await createTaskFromCommand(
      {
        task: {
          ...sansHoraire,
          watchdog: {
            source: { kind: 'app-event', events: ['task-failed'] },
            guards: {
              dedupWindowMs: 60_000,
              maxTriggersPerHour: 4,
              maxChainDepth: 0,
              maxPerRoot: 20
            },
            action: 'orchestration'
          }
        }
      },
      deps
    )
    expect(r.ok).toBe(true)
    expect(store.listTasks()[0]?.watchdog?.source.kind).toBe('app-event')
  })

  it('deux appels identiques = deux tâches distinctes, toutes deux supprimables', async () => {
    const { store, deps } = banc()
    await createTaskFromCommand({ task: valide }, deps)
    await createTaskFromCommand({ task: valide }, deps)
    const ids = store.listTasks().map((t) => t.id)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(store.remove(id)).toBe(true)
  })

  it.each([
    ['argument absent', undefined],
    ['texte non JSON', { task: '{pas du json' }],
    ['pas un objet', { task: '42' }],
    ['titre vide', { task: { ...valide, title: '   ' } }],
    ['ni horaire ni surveillance', { task: { ...valide, schedule: undefined } }],
    ['mode inconnu', { task: { ...valide, mode: 'toujours' } }],
    ['action inconnue', { task: { ...valide, action: 'shell' } }]
  ])('refuse (%s) sans rien écrire ni réarmer', async (_cas, args) => {
    const { store, deps, refresh, onChanged } = banc()
    const r = await createTaskFromCommand(args as { task?: unknown } | undefined, deps)
    expect(r.ok).toBe(false)
    expect(store.listTasks()).toEqual([])
    expect(refresh).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('task_list signale une surveillance « une seule fois », et elle seule', async () => {
    const { deps } = banc()
    const watchdog = {
      source: { kind: 'app-event', events: ['chat-turn-done'], conversationId: 'conv-9' },
      guards: {}
    }
    const { schedule: _horaire, ...sansHoraire } = valide
    await createTaskFromCommand(
      { task: { ...sansHoraire, watchdog: { ...watchdog, once: true } } },
      deps
    )
    await createTaskFromCommand({ task: { ...sansHoraire, watchdog } }, deps)
    const liste = listTasksFromCommand(deps)
    if (!liste.ok) throw new Error(liste.reason)
    expect(liste.tasks.map(({ once }) => once ?? false).sort()).toEqual([false, true])
  })

  it('sans Task Manager câblé : refus nommé', async () => {
    const r = await createTaskFromCommand({ task: valide }, undefined)
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/indisponible/) })
  })
})

describe('task_list — le dernier passage réussi', () => {
  const passage = (
    jour: number,
    status: TaskOccurrence['status'],
    conversationId?: string
  ): TaskOccurrence => ({
    id: `o${jour}`,
    taskId: 't',
    scheduledFor: Date.UTC(2026, 9, jour, 8, 30),
    finishedAt: Date.UTC(2026, 9, jour, 8, 40),
    claimedAt: 0,
    mode: 'active-only',
    status,
    ...(conversationId ? { conversationId } : {})
  })
  const lire = (occurrences: TaskOccurrence[]): unknown => {
    const { store, deps } = banc()
    store.create({
      ...valide,
      destination: { kind: 'existing', conversationId: 'conv-neuf' }
    } as never)
    const r = listTasksFromCommand({ ...deps, occurrences: () => occurrences })
    if (!r.ok) throw new Error(r.reason)
    expect(r.tasks[0].conversationId).toBe('conv-neuf')
    return r.tasks[0].dernierPassageReussi
  }

  it('rend l’ancien fil, même quand la tâche est attachée à un fil neuf en cours', () => {
    expect(
      lire([passage(31, 'running', 'conv-neuf'), passage(30, 'completed', 'conv-ancien')])
    ).toEqual({ le: '2026-10-30T08:40:00.000Z', conversationId: 'conv-ancien' })
  })

  it('plusieurs réussis : le plus récent, quel que soit l’ordre reçu', () => {
    const reussis = [passage(10, 'completed', 'a'), passage(20, 'completed', 'b')]
    expect(lire(reussis)).toMatchObject({ conversationId: 'b' })
    expect(lire([...reussis].reverse())).toMatchObject({ conversationId: 'b' })
  })

  it('un réussi sans fil noté laisse la place au précédent qui en a un', () => {
    expect(lire([passage(20, 'completed'), passage(10, 'completed', 'a')])).toMatchObject({
      conversationId: 'a'
    })
  })

  it.each(['claimed', 'running', 'failed', 'cancelled', 'missed'] as const)(
    'un passage « %s » n’est pas un bulletin : champ absent',
    (statut) => expect(lire([passage(20, statut, 'a')])).toBeUndefined()
  )

  it('aucun passage : champ absent', () => {
    expect(lire([])).toBeUndefined()
  })
})
