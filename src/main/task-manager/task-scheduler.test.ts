import { describe, expect, it, vi } from 'vitest'
import { TaskStore } from './task-store'
import {
  TaskScheduler,
  type SchedulerClock,
  type TaskDispatcher,
  type WindowsRelay
} from './task-scheduler'
import type { ScheduledTaskInput, WatchdogSignal } from './types'

function input(
  mode: ScheduledTaskInput['mode'],
  overrides: Partial<ScheduledTaskInput> = {}
): ScheduledTaskInput {
  return {
    title: `Tâche ${mode}`,
    prompt: 'Exécute ce prompt.',
    enabled: true,
    mode,
    destination: { kind: 'existing', conversationId: 'conv-1' },
    schedule: {
      startDate: '2026-08-03',
      time: '09:30',
      timeZone: 'Europe/Paris',
      recurrence: { unit: 'day', interval: 1 }
    },
    ...overrides
  }
}

function harness(now: number): {
  store: TaskStore
  clock: SchedulerClock
  advanceTo: (value: number) => Promise<void>
  dispatch: TaskDispatcher
  relay: WindowsRelay
  dispatched: string[]
  relayCalls: Array<{ scheduledFor: number | null; occurrenceId: string | null }>
} {
  let current = now
  let timer:
    | {
        at: number
        callback: () => void
      }
    | undefined
  const dispatched: string[] = []
  const relayCalls: Array<{ scheduledFor: number | null; occurrenceId: string | null }> = []
  const store = new TaskStore({
    now: () => current,
    id: (() => {
      let sequence = 0
      return () => `id-${++sequence}`
    })()
  })
  return {
    store,
    clock: {
      now: () => current,
      setTimer: (callback, delayMs) => {
        timer = { at: current + delayMs, callback }
        return timer
      },
      clearTimer: (handle) => {
        if (timer === handle) timer = undefined
      }
    },
    advanceTo: async (value) => {
      current = value
      if (timer && timer.at <= current) {
        const callback = timer.callback
        timer = undefined
        callback()
        await vi.waitFor(() =>
          expect(timer?.at ?? Number.POSITIVE_INFINITY).toBeGreaterThan(current)
        )
      }
    },
    dispatch: {
      run: async (_task, occurrence) => {
        dispatched.push(occurrence.id)
        return { status: 'completed', conversationId: 'conv-1', turnId: 'turn-1' }
      }
    },
    relay: {
      arm: async (scheduledFor, occurrenceId) => {
        relayCalls.push({ scheduledFor, occurrenceId })
        return {
          available: true,
          scheduledFor,
          wakeToRun: true,
          startWhenAvailable: false,
          multipleInstances: 'IgnoreNew'
        }
      }
    },
    dispatched,
    relayCalls
  }
}

describe('Task Manager — ordonnanceur durable', () => {
  it('exécute une échéance live une seule fois puis programme la suivante', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('active-only'))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    await h.advanceTo(due)

    expect(h.dispatched).toEqual([`${task.id}@${due}`])
    expect(h.store.getOccurrence(`${task.id}@${due}`)).toMatchObject({ status: 'completed' })
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(Date.parse('2026-08-04T07:30:00.000Z'))

    await scheduler.processLiveDue()
    expect(h.dispatched).toHaveLength(1)
  })

  it('arme une tâche créée APRÈS le démarrage, sans appel explicite à refresh()', async () => {
    // Constat du 2026-09-29 : l'app a démarré le 26/09 à 19:29:41 (planification sur une liste VIDE),
    // puis les semis /maintenance, /gc et /curate ont créé leurs tâches à 19:29:58 sans réarmer
    // personne — trois jours sans une seule exécution, ni même une échéance marquée manquée.
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    const task = h.store.create(input('active-only'))
    await h.advanceTo(due)

    expect(h.dispatched).toEqual([`${task.id}@${due}`])
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(Date.parse('2026-08-04T07:30:00.000Z'))
  })

  it('ne réarme plus rien une fois arrêté', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    await scheduler.stop()
    h.store.create(input('active-only'))
    await h.advanceTo(due)

    expect(h.dispatched).toEqual([])
  })

  it('agrège au démarrage les échéances passées sans les rattraper', async () => {
    const firstDue = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(Date.parse('2026-08-03T07:00:00.000Z'))
    const task = h.store.create(input('active-only'))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await h.advanceTo(Date.parse('2026-08-05T08:00:00.000Z'))
    await scheduler.start()

    expect(h.dispatched).toEqual([])
    expect(h.store.listOccurrences(task.id)).toEqual([
      expect.objectContaining({
        status: 'missed',
        scheduledFor: firstDue,
        lastMissedFor: Date.parse('2026-08-05T07:30:00.000Z'),
        missedCount: 3
      })
    ])
    expect(h.store.listAlerts()).toHaveLength(1)
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(Date.parse('2026-08-06T07:30:00.000Z'))
  })

  it('ne compte que les minutes strictement antérieures au démarrage', async () => {
    const debut = Date.parse('2026-08-03T09:30:00+02:00')
    const h = harness(debut - 120_000)
    const task = h.store.create(
      input('active-only', {
        schedule: {
          ...input('active-only').schedule!,
          time: '09:29',
          recurrence: { unit: 'minute', interval: 1 }
        }
      })
    )
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await h.advanceTo(debut)
    await scheduler.start()
    await h.advanceTo(debut)

    expect(h.store.listOccurrences(task.id)).toEqual([
      expect.objectContaining({ scheduledFor: debut, status: 'completed' }),
      expect.objectContaining({ scheduledFor: debut - 60_000, status: 'missed', missedCount: 1 })
    ])
    expect(h.dispatched).toEqual([`${task.id}@${debut}`])
  })

  it('agrège 24 heures de retards à la minute en une seule occurrence', async () => {
    const firstDue = Date.parse('2026-08-03T07:30:00.000Z')
    const scenario = async (
      heures: number
    ): Promise<{ h: ReturnType<typeof harness>; task: { id: string }; ms: number }> => {
      const h = harness(firstDue - 60_000)
      const task = h.store.create(
        input('active-only', {
          schedule: {
            ...input('active-only').schedule!,
            recurrence: { unit: 'minute', interval: 1 }
          }
        })
      )
      const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)
      // La dernière minute doit déjà être passée au démarrage pour compter parmi les retards.
      await h.advanceTo(firstDue + heures * 60 * 60_000 + 1)
      const depart = performance.now()
      await scheduler.start()
      return { h, task, ms: performance.now() - depart }
    }
    /*
     * REPETE POUR SORTIR DU BRUIT D'HORLOGE. Un seul rattrapage coute ~0,1 ms — sous cette barre,
     * `performance.now()` mesure surtout sa propre resolution, et un rapport sur une mesure unique
     * varierait au hasard. On cumule donc 30 scenarios NEUFS par horizon : le total passe au-dessus
     * de la milliseconde, la ou le rapport redevient interpretable. Le banc d'essai est purement en
     * memoire, donc repeter est quasi gratuit.
     */
    const REPETITIONS = 30
    const cumuler = async (heures: number): Promise<number> => {
      let total = 0
      for (let essai = 0; essai < REPETITIONS; essai += 1) total += (await scenario(heures)).ms
      return total
    }
    /*
     * CHAUFFE AVANT DE COMPARER. Mesure du 2026-09-09 : sans elle, le premier horizon paie la
     * compilation a chaud et le rapport tombait a 0,6-0,74 — un 24 h APPAREMMENT moins cher qu'un
     * 12 h. Flatteur, et dangereux : ce credit d'environ 0,65 se multiplierait au rapport d'une
     * vraie regression quadratique (~4x) pour la ramener a ~2,6, sous le plafond de 3. Le biais
     * aurait donc masque exactement le defaut surveille.
     */
    await cumuler(12)
    await cumuler(24)
    const douzeHeures = await cumuler(12)
    const vingtQuatreHeures = await cumuler(24)
    const { h, task } = await scenario(24)

    expect(h.store.listOccurrences(task.id)).toEqual([
      expect.objectContaining({ missedCount: 1_441, lastMissedFor: firstDue + 24 * 60 * 60_000 })
    ])
    expect(h.store.listAlerts()).toHaveLength(1)
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(firstDue + 24 * 60 * 60_000 + 60_000)
    /*
     * LE RATTRAPAGE NE DOIT PAS COUTER PLUS CHER PARCE QU'IL Y A PLUS DE RETARDS.
     *
     * Cette assertion etait `< 250 ms`. Marge reelle mesuree le 2026-09-09 : 0,101 ms, soit 2478x.
     * A ce point elle n'attrapait RIEN — une regression rendant le rattrapage quadratique tiendrait
     * encore sous 250 ms pour 1 441 occurrences tres legeres, et le defaut n'apparaitrait qu'en
     * vrai, sur une semaine de retards. Un budget en millisecondes mesurait la machine, pas le code.
     *
     * Ce qui compte est l'ECHELLE : 12 h de retards a la minute font 721 occurrences, 24 h en font
     * 1 441 — deux fois plus. Le scheduler les AGREGE (une seule occurrence rendue, `missedCount`
     * arithmetique) : son cout doit donc rester quasi PLAT, pas doubler. Un plafond a 3 laisse
     * passer un doublement franc et le bruit residuel, mais une quadratique (~4x pour 2x l'entree,
     * et bien pire au-dela) le franchit.
     *
     * ENTREE QUI DOIT LE FAIRE ECHOUER : remplacer l'agregation par une boucle qui cree une
     * occurrence par minute manquee.
     */
    expect(vingtQuatreHeures / Math.max(douzeHeures, 0.5)).toBeLessThan(3)
  })

  it("ne rattrape pas les échéances d'une tâche réactivée après plusieurs jours", async () => {
    const now = Date.parse('2026-08-05T08:00:00.000Z')
    const h = harness(now)
    const task = h.store.create(input('active-only', { enabled: false }))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    h.store.update(task.id, { enabled: true })
    await scheduler.refresh()
    await h.advanceTo(now)

    expect(h.dispatched).toEqual([])
    expect(h.store.listOccurrences(task.id)).toEqual([])
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(Date.parse('2026-08-06T07:30:00.000Z'))
  })

  it('programme une nouvelle tâche récurrente passée à sa première échéance future', () => {
    const h = harness(Date.parse('2026-08-05T08:00:00.000Z'))
    const task = h.store.create(input('active-only'))

    expect(task.nextRunAt).toBe(Date.parse('2026-08-06T07:30:00.000Z'))
  })

  it("marque l'échéance Windows dépassée avant un passage en actif uniquement", async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const now = Date.parse('2026-08-03T08:00:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('windows'))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    await h.advanceTo(now)
    h.store.update(task.id, { mode: 'active-only' })
    await scheduler.refresh()
    await h.advanceTo(now)

    expect(h.dispatched).toEqual([])
    expect(h.store.getOccurrence(`${task.id}@${due}`)).toMatchObject({
      mode: 'windows',
      status: 'missed'
    })
    expect(h.store.listAlerts()).toHaveLength(1)
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(Date.parse('2026-08-04T07:30:00.000Z'))
  })

  it('exécute 09:31 pendant que la tâche Windows de 09:30 tourne jusqu’à 09:32', async () => {
    const debut = Date.parse('2026-08-03T09:30:00+02:00')
    const h = harness(debut - 60_000)
    const a = h.store.create(input('windows'))
    const b = h.store.create(
      input('active-only', { schedule: { ...input('active-only').schedule!, time: '09:31' } })
    )
    const demandee = `${a.id}@${debut}`
    const suivante = `${b.id}@${debut + 60_000}`
    const envois = vi.spyOn(h.dispatch, 'run').mockImplementationOnce(async () => {
      await h.advanceTo(debut + 60_000)
      await h.advanceTo(debut + 120_000)
      return { status: 'completed' }
    })
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await h.advanceTo(debut)
    await scheduler.start(demandee)

    expect(h.store.getOccurrence(suivante)).toMatchObject({
      status: 'completed',
      startedAt: debut + 60_000
    })
    expect(h.store.getOccurrence(demandee)).toMatchObject({
      status: 'completed',
      startedAt: debut,
      finishedAt: debut + 120_000
    })
    expect(envois.mock.calls.map(([, occurrence]) => occurrence.id)).toEqual([demandee, suivante])
    expect(h.store.listAlerts()).toEqual([])
  })

  it('honore l’occurrence demandée par le relais Windows puis refuse son doublon', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('windows'))
    const occurrenceId = `${task.id}@${due}`
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await h.advanceTo(due + 5_000)
    await scheduler.start(occurrenceId)
    await scheduler.runOccurrence(occurrenceId)

    expect(h.dispatched).toEqual([occurrenceId])
    expect(h.store.getOccurrence(occurrenceId)?.status).toBe('completed')
    expect(h.relayCalls.at(-1)).toEqual({
      scheduledFor: Date.parse('2026-08-04T07:30:00.000Z'),
      occurrenceId: `${task.id}@${Date.parse('2026-08-04T07:30:00.000Z')}`
    })
  })

  it('refuse un relais Windows reçu trop tard et alerte sans envoyer le prompt', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('windows'))
    const occurrenceId = `${task.id}@${due}`
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await h.advanceTo(due + 6 * 60_000)
    await scheduler.start(occurrenceId)

    expect(h.dispatched).toEqual([])
    expect(h.store.getOccurrence(occurrenceId)).toMatchObject({
      mode: 'windows',
      status: 'missed'
    })
    expect(h.store.listAlerts()).toHaveLength(1)
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(Date.parse('2026-08-04T07:30:00.000Z'))
  })

  it('réserve les tâches Windows au relais et ne les exécute pas avec le timer interne', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('windows'))
    const occurrenceId = `${task.id}@${due}`
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    await h.advanceTo(due)

    expect(h.dispatched).toEqual([])
    expect(h.store.getTask(task.id)?.nextRunAt).toBe(due)

    await scheduler.runOccurrence(occurrenceId)
    expect(h.dispatched).toEqual([occurrenceId])
  })

  it('identifie explicitement un lancement manuel dans son occurrence', async () => {
    const now = Date.parse('2026-08-03T08:00:00.000Z')
    const h = harness(now)
    const task = h.store.create(input('active-only'))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.runNow(task.id)

    expect(h.store.getOccurrence(`${task.id}@manual-${now}`)).toMatchObject({
      status: 'completed',
      trigger: 'manual'
    })
  })

  it('rattache un reglement provider tardif a l occurrence deja terminee', async () => {
    const now = Date.parse('2026-08-03T08:00:00.000Z')
    const h = harness(now)
    const task = h.store.create(input('active-only'))
    let settleLate:
      | ((usage: { knownCostUsd?: number; totalTokens?: number; unpricedCalls?: number }) => void)
      | undefined
    const dispatch: TaskDispatcher = {
      run: async (_task, _occurrence, _claims, onLateUsageSettlement) => {
        settleLate = onLateUsageSettlement
        return { status: 'completed', knownCostUsd: 0.01, totalTokens: 100 }
      }
    }
    const scheduler = new TaskScheduler(h.store, dispatch, h.relay, h.clock)

    await scheduler.runNow(task.id)
    settleLate?.({ knownCostUsd: 0.03, totalTokens: 300 })

    expect(h.store.getOccurrence(`${task.id}@manual-${now}`)).toMatchObject({
      status: 'completed',
      knownCostUsd: 0.03,
      totalTokens: 300
    })
  })

  it('conserve le canal de causalite tardive sur le chemin watchdog uniquement', async () => {
    const now = Date.parse('2026-08-03T08:00:00.000Z')
    const h = harness(now)
    const task = h.store.create(
      input('active-only', {
        schedule: undefined,
        watchdog: {
          source: { kind: 'app-event', events: ['orchestration-red'] },
          guards: { dedupWindowMs: 0, maxTriggersPerHour: 12, maxChainDepth: 0, maxPerRoot: 20 }
        }
      })
    )
    const onLateMutationClaims = vi.fn()
    const dispatch = {
      run: vi.fn(async (_task, _occurrence, _onLateMutationClaims) => ({
        status: 'completed' as const
      }))
    } satisfies TaskDispatcher
    const scheduler = new TaskScheduler(h.store, dispatch, h.relay, h.clock)

    await scheduler.runWatchdog(
      task.id,
      {
        signature: 'red',
        rootSignature: 'red@1',
        context: 'red',
        depth: 0,
        source: 'app-event',
        observedAt: now
      },
      onLateMutationClaims
    )

    expect(dispatch.run.mock.calls[0][2]).toBe(onLateMutationClaims)
  })
})

describe('Task Manager — surveillance « une seule fois »', () => {
  const signal = (observedAt: number): WatchdogSignal => ({
    signature: `fin@${observedAt}`,
    rootSignature: `fin@${observedAt}`,
    context: 'fin de tour',
    depth: 0,
    source: 'app-event',
    observedAt
  })
  const surveillance = (once?: boolean): Partial<ScheduledTaskInput> => ({
    schedule: undefined,
    watchdog: {
      source: { kind: 'app-event', events: ['chat-turn-done'], conversationId: 'conv-9' },
      guards: { dedupWindowMs: 0, maxTriggersPerHour: 12, maxChainDepth: 0, maxPerRoot: 20 },
      ...(once ? { once } : {})
    }
  })

  it('se coupe au premier succès : un second événement ne réveille plus rien', async () => {
    const h = harness(1_000)
    const task = h.store.create(input('active-only', surveillance(true)))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    expect((await scheduler.runWatchdog(task.id, signal(1_000))).fired).toBe(true)
    expect(h.store.getTask(task.id)?.enabled).toBe(false)
    expect((await scheduler.runWatchdog(task.id, signal(2_000))).fired).toBe(false)
    expect(h.dispatched).toHaveLength(1)
  })

  it('enregistre le succès et la coupure ensemble', async () => {
    const h = harness(1_000)
    const task = h.store.create(input('active-only', surveillance(true)))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)
    const armeApresSucces: boolean[] = []
    h.store.subscribe((etat) => {
      if (etat.occurrences.some(({ status }) => status === 'completed'))
        armeApresSucces.push(etat.tasks[0].enabled)
    })

    await scheduler.runWatchdog(task.id, signal(1_000))

    expect(armeApresSucces.length).toBeGreaterThan(0)
    expect(armeApresSucces).not.toContain(true)
  })

  it('reste armée après un échec, puis se coupe au succès suivant', async () => {
    const h = harness(1_000)
    const task = h.store.create(input('active-only', surveillance(true)))
    const run = vi
      .fn<TaskDispatcher['run']>()
      .mockResolvedValueOnce({ status: 'failed', error: 'connexion expirée' })
      .mockResolvedValueOnce({ status: 'completed' })
    const scheduler = new TaskScheduler(h.store, { run }, h.relay, h.clock)

    await scheduler.runWatchdog(task.id, signal(1_000))
    expect(h.store.getTask(task.id)?.enabled).toBe(true)
    await scheduler.runWatchdog(task.id, signal(2_000))
    expect(h.store.getTask(task.id)?.enabled).toBe(false)
  })

  it('jumeau : sans l’option, chaque événement réveille', async () => {
    const h = harness(1_000)
    const task = h.store.create(input('active-only', surveillance()))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.runWatchdog(task.id, signal(1_000))
    await scheduler.runWatchdog(task.id, signal(2_000))

    expect(h.dispatched).toHaveLength(2)
    expect(h.store.getTask(task.id)?.enabled).toBe(true)
  })
})

/**
 * UNE TACHE QUI NE SE DECLENCHERA PLUS JAMAIS NE DOIT PLUS S'AFFICHER COMME ACTIVE.
 *
 * Constat du 2026-09-16 dans `.autowin-data/autowin-os/scheduled-tasks.json` : les 4 tâches
 * enregistrées sont des reprises après quota des 31/08 et 01/09, toutes déjà jouées (occurrences
 * `completed` ou `cancelled`), toutes encore `enabled: true` et `nextRunAt: null` — seize jours plus
 * tard. La vue les affichait « Aucune échéance » à côté d'un interrupteur ON.
 */
describe('Task Manager — fin de vie d’une tâche', () => {
  const unSeulCoup = {
    startDate: '2026-08-03',
    time: '09:30',
    timeZone: 'Europe/Paris',
    recurrence: { unit: 'none' as const, interval: 1 }
  }

  it('éteint une tâche SANS récurrence après son unique échéance', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('active-only', { schedule: unSeulCoup }))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    await h.advanceTo(due)

    const apres = h.store.listTasks().find((t) => t.id === task.id)!
    expect(h.dispatched).toHaveLength(1) // elle a bien joué
    expect(apres.nextRunAt).toBeNull()
    expect(apres.enabled).toBe(false) // …et elle ne se présente plus comme active
  })

  it('laisse une tâche RÉCURRENTE active tant qu’une échéance reste', async () => {
    const due = Date.parse('2026-08-03T07:30:00.000Z')
    const h = harness(due - 60_000)
    const task = h.store.create(input('active-only'))
    const scheduler = new TaskScheduler(h.store, h.dispatch, h.relay, h.clock)

    await scheduler.start()
    await h.advanceTo(due)

    const apres = h.store.listTasks().find((t) => t.id === task.id)!
    expect(apres.enabled).toBe(true)
    expect(apres.nextRunAt).not.toBeNull()
  })
})

describe('Task Manager — suite de nuit manquée', () => {
  const NUIT = Date.parse('2026-12-27T02:00:00Z')
  const MATIN = Date.parse('2026-12-27T07:00:00Z')
  const JOUR = 86_400_000
  type Minuteur = { at: number; f: () => void }

  /** Une app ouverte sur ce magasin ; `avancer` fait passer le temps et tirer les minuteurs dus. */
  const ouvrir = (
    store: TaskStore,
    heure: { t: number }
  ): { ordonnanceur: TaskScheduler; joues: number[]; avancer: (ms: number) => Promise<void> } => {
    const minuteurs = new Set<Minuteur>()
    const joues: number[] = []
    const ordonnanceur = new TaskScheduler(
      store,
      {
        run: async (_tache, occurrence) => {
          joues.push(occurrence.scheduledFor)
          return { status: 'completed' }
        }
      },
      {
        arm: async () => ({
          available: true,
          scheduledFor: null,
          wakeToRun: true,
          startWhenAvailable: false,
          multipleInstances: 'IgnoreNew'
        })
      },
      {
        now: () => heure.t,
        setTimer: (f, delai) => {
          const m = { at: heure.t + delai, f }
          minuteurs.add(m)
          return m
        },
        clearTimer: (m) => void minuteurs.delete(m as Minuteur)
      }
    )
    const avancer = async (ms: number): Promise<void> => {
      heure.t += ms
      for (const m of [...minuteurs]) if (m.at <= heure.t && minuteurs.delete(m)) m.f()
      await new Promise((r) => setTimeout(r, 5))
    }
    return { ordonnanceur, joues, avancer }
  }
  const magasin = (heure: { t: number }, action?: 'suite-complete'): TaskStore => {
    let n = 0
    const store = new TaskStore({ now: () => heure.t, id: () => `n${++n}` })
    store.create(
      input('active-only', {
        ...(action ? { action } : {}),
        schedule: {
          startDate: '2026-12-27',
          time: '03:00',
          timeZone: 'Europe/Paris',
          recurrence: { unit: 'day', interval: 1 }
        }
      })
    )
    heure.t = MATIN
    return store
  }

  it('est rejouée une seule fois, un peu après la réouverture, même si l’app rouvre encore', async () => {
    const heure = { t: NUIT - JOUR / 2 }
    const store = magasin(heure, 'suite-complete')
    const matin = ouvrir(store, heure)
    await matin.ordonnanceur.start()
    expect(matin.joues).toEqual([])
    await matin.avancer(5 * 60_000)
    expect(matin.joues).toEqual([NUIT])
    expect(store.listOccurrences().map((o) => [o.trigger, o.status])).toContainEqual([
      'rattrapage',
      'completed'
    ])
    await matin.ordonnanceur.stop()

    const encore = ouvrir(store, heure)
    await encore.ordonnanceur.start()
    await encore.avancer(5 * 60_000)
    expect(encore.joues).toEqual([])
    await encore.ordonnanceur.stop()
  })

  it('app refermée avant le rattrapage : il reste dû à l’ouverture suivante', async () => {
    const heure = { t: NUIT - JOUR / 2 }
    const store = magasin(heure, 'suite-complete')
    const bref = ouvrir(store, heure)
    await bref.ordonnanceur.start()
    await bref.ordonnanceur.stop()
    await bref.avancer(60 * 60_000)
    expect(bref.joues).toEqual([])
    const suivant = ouvrir(store, heure)
    await suivant.ordonnanceur.start()
    await suivant.avancer(5 * 60_000)
    expect(suivant.joues).toEqual([NUIT])
    await suivant.ordonnanceur.stop()
  })

  it('une tâche ordinaire manquée n’est pas rejouée', async () => {
    const heure = { t: NUIT - JOUR / 2 }
    const app = ouvrir(magasin(heure), heure)
    await app.ordonnanceur.start()
    await app.avancer(5 * 60_000)
    expect(app.joues).toEqual([])
    await app.ordonnanceur.stop()
  })

  it('une nuit jouée depuis efface l’ancien manque', async () => {
    const heure = { t: NUIT - JOUR / 2 }
    const store = magasin(heure, 'suite-complete')
    const id = store.listTasks()[0].id
    store.markMissedThrough(id, heure.t, 'fermée')
    heure.t += JOUR
    store.claim(id, `${id}@nuit-suivante`, NUIT + JOUR)
    store.finish(`${id}@nuit-suivante`, 'completed')
    store.setNextRunAt(id, NUIT + 2 * JOUR)
    const app = ouvrir(store, heure)
    await app.ordonnanceur.start()
    await app.avancer(5 * 60_000)
    expect(app.joues).toEqual([])
    await app.ordonnanceur.stop()
  })
})
