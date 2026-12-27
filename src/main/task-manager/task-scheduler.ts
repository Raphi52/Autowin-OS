import { occurrenceIdFor, resolveNextOccurrence } from './schedule'
import type { TaskStore } from './task-store'
import type {
  ScheduledTask,
  TaskUsageSettlement,
  TaskUsageSettlementSink,
  TaskOccurrence,
  WatchdogMutationClaimsSink,
  WatchdogOutcome,
  WatchdogSignal
} from './types'

export interface SchedulerClock {
  now(): number
  setTimer(callback: () => void, delayMs: number): unknown
  clearTimer(handle: unknown): void
}

export interface DispatchResult {
  status: 'completed' | 'failed' | 'cancelled'
  conversationId?: string
  turnId?: string
  error?: string
  knownCostUsd?: number
  totalTokens?: number
  unpricedCalls?: number
  requestedModel?: string
  resolvedModel?: string
  /** Le tri conclu par un agent réveillé, quand il a pu être lu dans sa réponse. */
  outcome?: WatchdogOutcome
  /** Fichiers réellement attribués à ce tour par les preuves d'exécution. */
  mutatedPaths?: readonly string[]
  /** Empreintes des lignes écrites par le tour, indexées par chemin absolu. */
  mutatedLineFingerprints?: Record<string, readonly string[]>
  mutatedPathGenerationMarkers?: Record<string, string>
}

export interface TaskDispatcher {
  run(
    task: ScheduledTask,
    occurrence: TaskOccurrence,
    onLateMutationClaims?: WatchdogMutationClaimsSink,
    onLateUsageSettlement?: TaskUsageSettlementSink
  ): Promise<DispatchResult>
}

export interface RelayState {
  available: boolean
  scheduledFor: number | null
  wakeToRun: boolean
  startWhenAvailable: boolean
  multipleInstances: 'IgnoreNew'
  error?: string
}

export interface WindowsRelay {
  arm(scheduledFor: number | null, occurrenceId: string | null): Promise<RelayState>
}

const systemClock: SchedulerClock = {
  now: () => Date.now(),
  setTimer: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs)
    timer.unref?.()
    return timer
  },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

const WINDOWS_RELAY_GRACE_MS = 5 * 60_000

/** Le rattrapage est long et lourd : il laisse d'abord l'app finir de s'ouvrir. */
const DELAI_DU_RATTRAPAGE_MS = 3 * 60_000

export class TaskScheduler {
  private timer: unknown
  private rattrapage: unknown
  private running = false
  private processing = false
  private relayState: RelayState = {
    available: false,
    scheduledFor: null,
    wakeToRun: true,
    startWhenAvailable: false,
    multipleInstances: 'IgnoreNew'
  }
  private lastRelayKey: string | undefined
  private unsubscribeStore: (() => void) | undefined

  constructor(
    private readonly store: TaskStore,
    private readonly dispatcher: TaskDispatcher,
    private readonly relay: WindowsRelay,
    private readonly clock: SchedulerClock = systemClock
  ) {}

  state(): { running: boolean; nextWakeAt: number | null; relay: RelayState } {
    const enabled = this.store.listTasks().filter((task) => task.enabled && task.nextRunAt !== null)
    return {
      running: this.running,
      nextWakeAt:
        enabled.length === 0 ? null : Math.min(...enabled.map((task) => task.nextRunAt as number)),
      relay: structuredClone(this.relayState)
    }
  }

  async start(requestedOccurrenceId?: string): Promise<void> {
    if (this.running) return
    const startedAt = this.clock.now()
    this.running = true
    this.store.recoverInterrupted('Autowin a été interrompu avant la fin du prompt planifié.')
    // Le relais peut arriver quelques secondes après son échéance. La réserver avant de
    // compter les retards permet de programmer la suite sans attendre la fin du prompt.
    const requested = requestedOccurrenceId
      ? this.claimWindowsOccurrence(requestedOccurrenceId, startedAt)
      : undefined
    this.markStartupMisses(startedAt)
    this.prevoirLeRattrapage()
    /*
     * REPLANIFIER A CHAQUE CHANGEMENT DU STORE — constat du 2026-09-29 : le minuteur n'etait arme
     * que par start() et par les appels explicites a refresh() de l'IPC. Les semis du demarrage
     * (/maintenance, /gc, /curate, index.ts) creent leurs taches APRES start() et n'appelaient pas
     * refresh() : l'app lancee le 26/09 a 19:29:41 a pose ses 3 taches a 19:29:58 et n'en a execute
     * aucune en trois jours. S'abonner au store couvre TOUT createur de tache, present ou futur.
     * Pendant processLiveDue, son `finally` replanifie deja : on n'y ajoute pas de replanification.
     */
    this.unsubscribeStore ??= this.store.subscribe(() => {
      if (!this.running || this.processing) return
      this.plan().catch((error: unknown) => {
        console.error('[task-manager] replanification apres changement de tache impossible', error)
      })
    })
    await Promise.all([
      this.plan(),
      requested && this.execute(requested.task, requested.occurrence)
    ])
  }

  async stop(): Promise<void> {
    this.running = false
    this.unsubscribeStore?.()
    this.unsubscribeStore = undefined
    if (this.timer !== undefined) this.clock.clearTimer(this.timer)
    this.timer = undefined
    if (this.rattrapage !== undefined) this.clock.clearTimer(this.rattrapage)
    this.rattrapage = undefined
    await this.syncRelay(null, null)
  }

  async processLiveDue(): Promise<void> {
    if (!this.running || this.processing) return
    this.processing = true
    try {
      const now = this.clock.now()
      for (const listedTask of this.store.listTasks()) {
        if (listedTask.mode !== 'active-only') continue
        let task = this.store.getTask(listedTask.id)
        while (task?.enabled && task.nextRunAt !== null && task.nextRunAt <= now) {
          const scheduledFor = task.nextRunAt
          const occurrenceId = occurrenceIdFor(task.id, scheduledFor)
          const claim = this.store.claim(task.id, occurrenceId, scheduledFor)
          this.advanceTask(task, scheduledFor)
          if (claim.claimed) await this.execute(task, claim.occurrence)
          task = this.store.getTask(task.id)
        }
      }
    } finally {
      this.processing = false
      await this.plan()
    }
  }

  async runOccurrence(occurrenceId: string): Promise<boolean> {
    const claimed = this.claimWindowsOccurrence(occurrenceId, this.clock.now())
    if (claimed) await this.execute(claimed.task, claimed.occurrence)
    if (this.running) await this.plan()
    return Boolean(claimed)
  }

  private claimWindowsOccurrence(
    occurrenceId: string,
    now: number
  ): { task: ScheduledTask; occurrence: TaskOccurrence } | undefined {
    const parsed = parseOccurrenceId(occurrenceId)
    if (!parsed) return undefined
    const task = this.store.getTask(parsed.taskId)
    if (
      !task?.enabled ||
      task.mode !== 'windows' ||
      task.nextRunAt !== parsed.scheduledFor ||
      parsed.scheduledFor > now
    ) {
      return undefined
    }
    if (now - parsed.scheduledFor > WINDOWS_RELAY_GRACE_MS) {
      this.store.markMissed(
        task.id,
        occurrenceId,
        parsed.scheduledFor,
        'Le relais Windows a démarré trop tard ; le prompt n’a pas été rattrapé.'
      )
      this.advanceTask(task, parsed.scheduledFor)
      return undefined
    }
    const claim = this.store.claim(task.id, occurrenceId, parsed.scheduledFor)
    if (!claim.claimed) return undefined
    this.advanceTask(task, parsed.scheduledFor)
    return { task, occurrence: claim.occurrence }
  }

  async runNow(taskId: string): Promise<boolean> {
    const task = this.store.getTask(taskId)
    if (!task?.enabled) return false
    const scheduledFor = this.clock.now()
    const occurrenceId = `${task.id}@manual-${scheduledFor}`
    const claim = this.store.claim(task.id, occurrenceId, scheduledFor, { trigger: 'manual' })
    if (!claim.claimed) return false
    await this.execute(task, claim.occurrence)
    if (this.running) await this.plan()
    return true
  }

  /**
   * Entree EVENEMENTIELLE. Volontairement batie sur le meme claim et le meme dispatch que les
   * echeances horaires : un reveil ajoute une facon d'ENTRER dans l'execution, pas un second moteur.
   * Une occurrence de reveil ne touche jamais `nextRunAt` — il n'y a pas d'echeance a avancer.
   */
  async runWatchdog(
    taskId: string,
    signal: WatchdogSignal,
    onLateMutationClaims?: WatchdogMutationClaimsSink,
    onLateUsageSettlement?: TaskUsageSettlementSink
  ): Promise<{
    fired: boolean
    eventId?: string
    mutatedPaths?: readonly string[]
    mutatedLineFingerprints?: Record<string, readonly string[]>
    mutatedPathGenerationMarkers?: Record<string, string>
    knownCostUsd?: number
    unpricedCalls?: number
  }> {
    const task = this.store.getTask(taskId)
    if (!task?.enabled || !task.watchdog) return { fired: false }
    const observedAt = signal.observedAt || this.clock.now()
    const occurrenceId = `${task.id}@watchdog-${observedAt}-${occurrenceSalt(signal.signature)}`
    const claim = this.store.claim(task.id, occurrenceId, observedAt, {
      trigger: 'watchdog',
      watchdog: signal
    })
    if (!claim.claimed) return { fired: false }
    const result = await this.execute(
      task,
      claim.occurrence,
      onLateMutationClaims,
      onLateUsageSettlement
    )
    return {
      fired: true,
      eventId: occurrenceId,
      ...(result.mutatedPaths ? { mutatedPaths: result.mutatedPaths } : {}),
      ...(result.mutatedLineFingerprints
        ? { mutatedLineFingerprints: result.mutatedLineFingerprints }
        : {}),
      ...(result.mutatedPathGenerationMarkers
        ? { mutatedPathGenerationMarkers: result.mutatedPathGenerationMarkers }
        : {}),
      ...(result.knownCostUsd === undefined ? {} : { knownCostUsd: result.knownCostUsd }),
      ...(result.unpricedCalls === undefined ? {} : { unpricedCalls: result.unpricedCalls })
    }
  }

  async refresh(): Promise<void> {
    if (!this.running) return
    await this.plan()
  }

  private async execute(
    task: ScheduledTask,
    occurrence: TaskOccurrence,
    onLateMutationClaims?: WatchdogMutationClaimsSink,
    onLateUsageSettlement?: TaskUsageSettlementSink
  ): Promise<DispatchResult> {
    this.store.markRunning(occurrence.id)
    const reconcileUsage = (usage: TaskUsageSettlement): void => {
      const identified = { ...usage, eventId: occurrence.id }
      this.store.reconcileUsage(occurrence.id, identified)
      onLateUsageSettlement?.(identified)
    }
    try {
      /*
       * « Exactement une fois, même après redémarrage » : la revendication s'écrit hors du fil
       * principal, elle doit donc être sur le disque avant le départ, sinon un plantage
       * juste après rejouerait la tâche. Attendre ici retarde la tâche, jamais la fenêtre.
       */
      if (this.store.attendrePersistance && !(await this.store.attendrePersistance())) {
        throw new Error('revendication non posée sur le disque : tâche non lancée')
      }
      const result = await this.dispatcher.run(
        task,
        occurrence,
        onLateMutationClaims,
        reconcileUsage
      )
      this.store.finish(occurrence.id, result.status, {
        conversationId: result.conversationId,
        turnId: result.turnId,
        error: result.error,
        knownCostUsd: result.knownCostUsd,
        totalTokens: result.totalTokens,
        unpricedCalls: result.unpricedCalls,
        requestedModel: result.requestedModel,
        resolvedModel: result.resolvedModel,
        outcome: result.outcome
      })
      reconcileUsage(result)
      return result
    } catch (error) {
      const failed: DispatchResult = {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error)
      }
      this.store.finish(occurrence.id, 'failed', {
        error: failed.error
      })
      return failed
    }
  }

  private advanceTask(task: ScheduledTask, scheduledFor: number): void {
    if (!task.schedule) {
      this.store.setNextRunAt(task.id, null)
      return
    }
    const next = resolveNextOccurrence(task.schedule, scheduledFor)
    this.store.setNextRunAt(task.id, task.enabled ? next : null)
    /*
     * PLUS AUCUNE OCCURRENCE = LA TACHE S'ETEINT.
     *
     * `resolveNextOccurrence` rend `null` pour deux fins de vie : une recurrence `none` qui vient de
     * jouer son unique echeance, et une recurrence arrivee a sa date de fin. Dans les deux cas la
     * tache ne se declenchera PLUS JAMAIS — mais `enabled` restait a `true`, et la vue affichait
     * « Aucune échéance » a cote d'un interrupteur ON.
     *
     * Constat du 2026-09-16 dans `scheduled-tasks.json` : les 4 taches enregistrees sont des reprises
     * apres quota des 31/08 et 01/09, toutes deja jouees (occurrences `completed` ou `cancelled`),
     * toutes encore `enabled: true` et sans echeance — seize jours plus tard. La liste des taches
     * montrait donc comme actif ce qui etait mort.
     *
     * On eteint sur la CAUSE (`next === null`) et non sur la seule recurrence `none` : c'est la meme
     * fin de vie, ecrite par la meme ligne. Une tache deja eteinte par l'utilisateur ne change pas.
     */
    if (next === null && task.enabled) this.store.setEnabled(task.id, false)
  }

  private markStartupMisses(startedAt: number): void {
    // markMissedThrough inclut sa borne. À l'instant du démarrage, Autowin est déjà actif.
    const cutoff = startedAt - 1
    for (const listedTask of this.store.listTasks()) {
      if (!listedTask.enabled || listedTask.nextRunAt === null || listedTask.nextRunAt > cutoff)
        continue
      this.store.markMissedThrough(
        listedTask.id,
        cutoff,
        listedTask.mode === 'active-only'
          ? 'Autowin n’était pas actif à l’échéance.'
          : 'Le relais Windows n’a pas exécuté cette échéance.'
      )
    }
  }

  /**
   * LA SUITE DE NUIT MANQUÉE SE RATTRAPE UNE FOIS. L'envoi allégé compte sur elle : sur un poste éteint
   * la nuit, elle ne jouerait jamais. Les autres tâches manquées restent seulement signalées.
   *
   * Rien n'est réservé avant le départ : une app refermée d'ici là la doit toujours à l'ouverture
   * suivante. Une fois partie, elle ne repart pas, même coupée : la nuit d'après prend le relais.
   */
  private prevoirLeRattrapage(): void {
    if (this.echeancesARattraper().length === 0) return
    this.rattrapage = this.clock.setTimer(() => {
      this.rattrapage = undefined
      this.rattraper().catch((error: unknown) => {
        console.error('[task-manager] rattrapage de la suite de nuit impossible', error)
      })
    }, DELAI_DU_RATTRAPAGE_MS)
  }

  private echeancesARattraper(): { task: ScheduledTask; manquee: TaskOccurrence }[] {
    return this.store.listTasks().flatMap((task) => {
      if (!task.enabled || task.action !== 'suite-complete') return []
      const passages = this.store.listOccurrences(task.id)
      if (passages.length === 0) return []
      const dernier = passages.reduce((a, b) => (b.claimedAt > a.claimedAt ? b : a))
      return dernier.status === 'missed' ? [{ task, manquee: dernier }] : []
    })
  }

  private async rattraper(): Promise<void> {
    for (const { task, manquee } of this.echeancesARattraper()) {
      const claim = this.store.claim(
        task.id,
        `${task.id}@rattrapage-${manquee.scheduledFor}`,
        manquee.scheduledFor,
        { trigger: 'rattrapage' }
      )
      if (claim.claimed) await this.execute(task, claim.occurrence)
    }
  }

  private async plan(): Promise<void> {
    if (!this.running) return
    if (this.timer !== undefined) this.clock.clearTimer(this.timer)
    this.timer = undefined
    const tasks = this.store
      .listTasks()
      .filter((task) => task.enabled && task.nextRunAt !== null)
      .sort((left, right) => (left.nextRunAt as number) - (right.nextRunAt as number))
    const next = tasks.find((task) => task.mode === 'active-only')
    if (next?.nextRunAt !== null && next?.nextRunAt !== undefined) {
      const delay = Math.max(0, Math.min(2_147_000_000, next.nextRunAt - this.clock.now()))
      this.timer = this.clock.setTimer(() => void this.processLiveDue(), delay)
    }
    const nextWindows = tasks.find((task) => task.mode === 'windows')
    await this.syncRelay(
      nextWindows?.nextRunAt ?? null,
      nextWindows?.nextRunAt === null || nextWindows?.nextRunAt === undefined
        ? null
        : occurrenceIdFor(nextWindows.id, nextWindows.nextRunAt)
    )
  }

  private async syncRelay(scheduledFor: number | null, occurrenceId: string | null): Promise<void> {
    const key = `${scheduledFor ?? 'none'}:${occurrenceId ?? 'none'}`
    if (this.lastRelayKey === key) return
    this.lastRelayKey = key
    try {
      this.relayState = await this.relay.arm(scheduledFor, occurrenceId)
    } catch (error) {
      this.lastRelayKey = undefined
      this.relayState = {
        available: false,
        scheduledFor,
        wakeToRun: true,
        startWhenAvailable: false,
        multipleInstances: 'IgnoreNew',
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }
}

function parseOccurrenceId(
  occurrenceId: string
): { taskId: string; scheduledFor: number } | undefined {
  const separator = occurrenceId.lastIndexOf('@')
  if (separator <= 0) return undefined
  const taskId = occurrenceId.slice(0, separator)
  const scheduledFor = Number(occurrenceId.slice(separator + 1))
  if (!taskId || !Number.isSafeInteger(scheduledFor) || scheduledFor < 0) return undefined
  return { taskId, scheduledFor }
}

/**
 * Deux signaux DIFFERENTS observes a la meme milliseconde doivent produire deux occurrences
 * distinctes : sans ce discriminant, le second serait avale par le claim du premier et l'incident
 * disparaitrait en silence.
 */
function occurrenceSalt(signature: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < signature.length; i += 1) {
    hash ^= signature.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}
