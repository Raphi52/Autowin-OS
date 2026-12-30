import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { mesuresDeLAppelRepris } from '../agent-pilot/evenements'
import type { DirectChatRecovery, RunPilotChatDeps } from './run-pilot-chat'
import type { RoleBinding } from '../profil/roles'
import type { TraceStore } from '../activity/trace-store'
import { estLigneDAttente } from '../../shared/attente-du-tour'
import { randomUUID } from 'node:crypto'
import { ChatTurnCostRecorder } from './chat-cost-recording'
import { terminalDuTour } from './chat-turn-arret'
import { occupationDeFenetre } from '../../shared/occupation-fenetre'
import { seedTraceActionOrdinal, traceActionEventId } from '../activity/trace-event'
import { appendConvActivity } from '../activity/conv-activity'
import {
  persistChatUsageSettlement,
  persistRecoveredChatProviderUsage
} from '../activity/chat-usage-settlement'
import { taskUsageMetricsFromExecution } from '../activity/task-usage-metrics'
import {
  sameExecutionUsage,
  type ExecutionUsageSnapshot
} from '../orchestration/execution-supervisor'
import { appendPromptCall } from '../activity/prompt-observability'
import { promptCallToTraceEvents } from '../activity/prompt-call-trace'
import { pilotActionToTraceEvent } from '../activity/pilot-action-trace'
import { authorityReceiptToTraceEvent } from '../activity/authority-receipt-trace'
import { chatArtifactToTraceEvent } from '../activity/chat-artifact-trace'
import { reasoningToTraceEvent } from '../activity/reasoning-trace'
import { appendObservedOrchestrationOutcome } from '../activity/orchestration-outcome-trace'
import {
  evenementDemandeRecue,
  evenementGesteAgent,
  gesteDeLaLigne
} from '../activity/chat-turn-trace'
import { rebaseTraceSequence } from '../activity/trace-store'
import { latestBrainTraceId } from '../activity/brain-trace-spool'
import type { TaskUsageSettlementSink } from '../task-manager/types'
import { cibleEntiereDe, statutComplet } from '../../shared/chat-turn'
import type { TurnJournalEvent } from '../runs/turn-journal'

type Depenses = Pick<
  RunPilotChatDeps,
  'broadcast' | 'scheduledTasks' | 'watchdogEngine' | 'causalTrace'
> & {
  os: Pick<RunPilotChatDeps['os'], 'cost' | 'executionSupervisor'>
  turnId: string
  conversationId?: string
  turnRuntimeBinding: RoleBinding
  recovery?: DirectChatRecovery
  turnStartedAtMs: number
  signal: AbortSignal
  onLateTaskUsageSettlement?: TaskUsageSettlementSink
  extrait: () => string
}

type Mesures = ReturnType<typeof taskUsageMetricsFromExecution> & { resolvedModel?: string }
type Identite = { provider: string; model?: string; reasoningEffort?: string }

/** Un seul collecteur par tour, y compris si le coût définitif arrive après la réponse. */
export class DepensesDuPilote {
  private readonly chatCostRecorder: ChatTurnCostRecorder
  private turnPromptIdentity?: Identite
  private turnResolvedModel?: string
  private derniereEntree?: number
  private derniereEntreeCache?: number
  private supervisedUsage?: ExecutionUsageSnapshot
  private persistedSupervisedUsage?: ExecutionUsageSnapshot
  private usagePersistenceReady = false
  private activityLabel = 'tour agent'

  constructor(private readonly contexte: Depenses) {
    const { os } = contexte
    this.chatCostRecorder = new ChatTurnCostRecorder(os.cost)
  }

  get identite(): Identite {
    const { turnPromptIdentity, turnResolvedModel } = this
    const { turnRuntimeBinding } = this.contexte
    const provider = turnPromptIdentity?.provider ?? turnRuntimeBinding.provider
    // Le modèle du fil ne dit rien d'un relais joué chez un autre fournisseur.
    const duFil = provider === turnRuntimeBinding.provider ? turnRuntimeBinding : undefined
    return {
      provider,
      model: turnResolvedModel ?? turnPromptIdentity?.model ?? duFil?.model,
      reasoningEffort: turnPromptIdentity?.reasoningEffort ?? duFil?.reasoningEffort
    }
  }

  get mesures(): Mesures {
    return {
      ...(this.turnResolvedModel ? { resolvedModel: this.turnResolvedModel } : {}),
      ...taskUsageMetricsFromExecution(this.supervisedUsage)
    }
  }

  /** Un tour repris après un redémarrage se compte depuis son vrai départ, pas depuis la reprise. */
  private get dureeMs(): number {
    const { recovery, turnStartedAtMs } = this.contexte
    const debut = recovery?.call.debutDuTour
    return debut === undefined
      ? Math.round(performance.now() - turnStartedAtMs)
      : Math.max(0, Date.now() - debut)
  }

  private rapprocher(metrics: Mesures): void {
    const { conversationId, turnId, scheduledTasks, watchdogEngine } = this.contexte
    if (!conversationId) return
    const occurrence = scheduledTasks.reconcileUsageForTurn(conversationId, turnId, metrics)
    if (occurrence?.trigger === 'watchdog')
      watchdogEngine()?.rememberRecoveredUsage(occurrence.taskId, {
        ...metrics,
        eventId: occurrence.id,
        conversationId,
        turnId
      })
  }

  readonly regler = (usage: ExecutionUsageSnapshot): void => {
    this.supervisedUsage = usage
    if (this.usagePersistenceReady) this.persister(usage)
    const metrics = taskUsageMetricsFromExecution(usage)
    this.contexte.onLateTaskUsageSettlement?.(metrics)
    this.rapprocher(metrics)
  }

  private persister(usage: ExecutionUsageSnapshot): void {
    const { conversationId, turnId, recovery, signal, causalTrace, broadcast, extrait } =
      this.contexte
    const { persistedSupervisedUsage, chatCostRecorder, derniereEntree, derniereEntreeCache } = this
    if (!conversationId || sameExecutionUsage(persistedSupervisedUsage, usage)) return
    this.persistedSupervisedUsage = persistChatUsageSettlement({
      conversationId,
      turnId,
      usage,
      previous: persistedSupervisedUsage,
      ...this.identite,
      model: this.turnResolvedModel ?? recovery?.providerCall.result?.model ?? this.identite.model,
      label: this.activityLabel,
      ...(derniereEntree !== undefined ? { derniereEntree } : {}),
      ...(derniereEntreeCache !== undefined ? { derniereEntreeCache } : {}),
      arretVoulu:
        signal.aborted &&
        terminalDuTour({ aborted: true, reason: signal.reason }).kind === 'cancelled',
      durationMs: this.dureeMs,
      text: extrait() || undefined,
      traceStore: causalTrace
    })
    chatCostRecorder.record(
      {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheCreationTokens: usage.cacheCreationTokens,
        costUsd: usage.knownCostUsd
      },
      { ...this.identite, conversationId, turnId }
    )
    broadcast({ type: 'refresh', scope: 'workflows' })
  }

  surAppel(pilotEvent: PilotEvent): void {
    // Un cumul de plusieurs appels ne mesure pas l'occupation de la fenêtre.
    if (pilotEvent.callUsage) {
      const occupation = occupationDeFenetre(pilotEvent.callUsage)
      if (!occupation.replicumul) {
        this.derniereEntree = occupation.entree
        this.derniereEntreeCache = occupation.cache
      }
    }
    const { prompt, status } = pilotEvent
    // Un compte vide passe la main à un autre fournisseur en plein tour : compte celui qui a répondu.
    if (status === 'completed' && prompt && prompt.provider !== this.identite.provider) {
      this.turnPromptIdentity = undefined
      this.turnResolvedModel = undefined
    }
    if (pilotEvent.resolvedModel) this.turnResolvedModel = pilotEvent.resolvedModel
    if (pilotEvent.prompt) {
      const reasoningEffort = pilotEvent.prompt.options.reasoningEffort
      this.turnPromptIdentity ??= {
        provider: pilotEvent.prompt.provider,
        model: pilotEvent.prompt.model,
        reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : undefined
      }
    }
    const usage = this.contexte.os.executionSupervisor.currentSnapshot()
    if (usage) {
      this.supervisedUsage = usage
      this.persister(usage)
    }
  }

  commencer(libelle: string): void {
    this.activityLabel = libelle
    this.compterReprise()
  }

  /** La reprise peut finir avant la première mesure du superviseur. Sa clé
   * distingue l'appel interrompu des nouveaux appels du même tour. */
  private compterReprise(durationMs?: number): void {
    const { conversationId, turnId, recovery, broadcast } = this.contexte
    const { usage, model: modeleServi } = recovery
      ? mesuresDeLAppelRepris(recovery.providerCall)
      : {}
    if (!recovery || !usage) return
    const { chatCostRecorder } = this
    const provider = recovery.call.provider
    // L'appel repris garde SON modèle : après un relais, celui du tour est celui d'un autre compte.
    const model = modeleServi ?? this.turnResolvedModel ?? this.identite.model
    if (durationMs === undefined)
      chatCostRecorder.record(usage, {
        provider,
        model,
        conversationId,
        turnId,
        appelId: recovery.call.token
      })
    if (!conversationId) return
    const ajoute = persistRecoveredChatProviderUsage({
      conversationId,
      turnId,
      usageCallId: recovery.call.token,
      provider,
      model,
      reasoningEffort: this.identite.reasoningEffort,
      label: this.activityLabel,
      usage,
      ...(durationMs !== undefined ? { durationMs } : {})
    })
    if (!ajoute || durationMs !== undefined) return
    this.rapprocher({
      knownCostUsd: usage.costUsd,
      totalTokens: usage.inputTokens + usage.outputTokens,
      unpricedCalls: usage.costUsd === undefined ? 1 : 0,
      resolvedModel: modeleServi
    })
    broadcast({ type: 'refresh', scope: 'workflows' })
  }

  terminer(usage?: PilotEvent['usage']): void {
    const { conversationId, turnId, extrait } = this.contexte
    const { chatCostRecorder } = this
    const durationMs = this.dureeMs
    if (conversationId) {
      this.compterReprise(durationMs)
      if (!this.supervisedUsage) {
        appendConvActivity(conversationId, {
          kind: 'chat',
          label: this.activityLabel,
          ...this.identite,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          costUsd: usage?.costUsd,
          turnId,
          durationMs,
          text: extrait()
        })
        if (usage) chatCostRecorder.record(usage, { ...this.identite, conversationId, turnId })
      }
    }
    this.solder()
  }

  solder(): void {
    this.usagePersistenceReady = true
    if (this.supervisedUsage) this.persister(this.supervisedUsage)
  }
}

interface CibleTrace {
  causalTrace: TraceStore
  bus: Pick<RunPilotChatDeps['bus'], 'catalog'>
  conversationId?: string
  turnId: string
}

/** Les numéros des actions restent monotones au-delà d'un appel, y compris à la reprise.
 * Seul l'index de secours du pilote repart à zéro à chaque nouvel appel. */
export class TraceDuPilote {
  private traceSequence = 0
  private traceParentId?: string
  /** Commandes déjà tracées et leur instant de départ : leur retour en tire sa durée. */
  private readonly commandes = new Map<string, number>()
  private traceActionOrdinal = 0
  private traceArtifactOrdinal = 0
  traceActionIndex = 0

  constructor(private readonly cible: CibleTrace) {}

  commencer(reprise: boolean): void {
    const { causalTrace, conversationId, turnId } = this.cible
    if (conversationId) void causalTrace.preparerEcriture(conversationId)
    this.traceSequence = conversationId ? causalTrace.nextSequence(conversationId) : 0
    if (reprise && conversationId) {
      const traces = causalTrace.readConversationBestEffort(conversationId)
      this.traceActionOrdinal = seedTraceActionOrdinal(traces, turnId)
      for (const { id, type, timestamp } of traces) {
        if (type === 'tool-call' && id.startsWith(`${turnId}:action:`))
          this.commandes.set(id, Date.parse(timestamp))
        if (id.startsWith(`${turnId}:artifact:`)) this.traceArtifactOrdinal++
      }
    }
  }

  private prochaineSequence(): number {
    const { causalTrace, conversationId } = this.cible
    if (conversationId)
      this.traceSequence = rebaseTraceSequence(causalTrace, conversationId, this.traceSequence)
    return this.traceSequence++
  }

  demande(
    last: { role: string; content: string } | undefined,
    recovery: boolean,
    continuation: boolean
  ): void {
    const { causalTrace, conversationId, turnId } = this.cible
    // LA DEMANDE ENTRE DANS LA TRACE avant le premier appel. Une reprise l'a déjà.
    if (conversationId && !recovery && !continuation && last?.role === 'user') {
      try {
        const traceSequence = this.prochaineSequence()
        causalTrace.append(
          evenementDemandeRecue({
            conversationId,
            turnId,
            sequence: traceSequence,
            at: Date.now(),
            contenu: last.content
          })
        )
      } catch (erreur) {
        console.warn('[trace] demande non enregistrée', erreur)
      }
    }
  }

  geste(pilotEvent: PilotEvent): void {
    const { causalTrace, conversationId, turnId } = this.cible
    if (pilotEvent.kind === 'provider-status' && pilotEvent.text) {
      const geste = gesteDeLaLigne(pilotEvent.text)
      if (!conversationId || !geste) return
      try {
        causalTrace.append(
          evenementGesteAgent({
            conversationId,
            turnId,
            id: `${turnId}:geste:${randomUUID()}`,
            sequence: this.prochaineSequence(),
            finAt: Date.now(),
            geste,
            detail: pilotEvent.detail
          })
        )
      } catch (erreur) {
        console.warn('[trace] geste non enregistré', erreur)
      }
    }
  }

  private appel(pilotEvent: PilotEvent, conversationId: string): void {
    if (!pilotEvent.prompt) return
    const { causalTrace, turnId } = this.cible
    this.traceSequence = rebaseTraceSequence(causalTrace, conversationId, this.traceSequence)
    const promptCall = appendPromptCall({
      conversationId,
      turnId,
      brainTraceId: latestBrainTraceId(conversationId, turnId),
      iteration: pilotEvent.iteration ?? 0,
      actor: 'orchestrator',
      provider: pilotEvent.prompt.provider,
      model: pilotEvent.prompt.model,
      resolvedModel: pilotEvent.resolvedModel,
      transport: pilotEvent.prompt.transport,
      boundary: 'Autowin OS -> provider adapter',
      limitation: pilotEvent.prompt.limitation,
      system: pilotEvent.prompt.system,
      // Le chemin CHAT jetait les deux decompositions : `systemBlocks` etait pourtant calcule
      // par `agent-pilot` depuis F6, mais ce site ne le recopiait pas. L'Observatory affichait
      // donc les tours de chat — les plus nombreux — sans aucune injection nommee.
      systemBlocks: pilotEvent.prompt.systemBlocks,
      contextBlocks: pilotEvent.prompt.contextBlocks,
      messages: pilotEvent.prompt.messages,
      options: pilotEvent.prompt.options,
      response: pilotEvent.response ?? '',
      status: pilotEvent.status,
      error: pilotEvent.error,
      usage: pilotEvent.callUsage,
      durationMs: pilotEvent.callDurationMs,
      sessionId: pilotEvent.sessionId
    })
    const promptTraceEvents = promptCallToTraceEvents(
      promptCall,
      this.traceSequence,
      this.traceParentId
    )
    for (const traceEvent of promptTraceEvents) causalTrace.append(traceEvent)
    this.traceParentId = `${promptCall.id}:3`
    this.traceSequence += promptTraceEvents.length
    this.traceActionIndex = 0
  }

  private recu(id: string, command: string, conversationId: string): void {
    const { causalTrace, turnId, bus } = this.cible
    try {
      const specification = bus.catalog().find((c) => c.name === command)
      causalTrace.append(
        authorityReceiptToTraceEvent({
          id: `${id}:authority`,
          conversationId,
          turnId,
          parentId: id,
          timestamp: new Date().toISOString(),
          sequence: this.traceSequence++,
          command,
          annotations: specification?.annotations,
          mode: 'auto'
        })
      )
    } catch (erreur) {
      console.warn(`[trace] reçu d'autorité non écrit pour ${command}`, erreur)
    }
  }

  private parentAction(event: PilotEvent): string | undefined {
    if (event.kind === 'result' && event.actionId) {
      // Le lien explicite survit à une coupure entre la commande et son retour.
      const id = traceActionEventId({
        turnId: this.cible.turnId,
        kind: 'command',
        actionId: event.actionId,
        ordinal: this.traceActionOrdinal
      })
      if (this.commandes.has(id)) return id
    }
    return this.traceParentId
  }

  private action(pilotEvent: PilotEvent, conversationId: string): void {
    const { causalTrace, turnId } = this.cible
    if (
      pilotEvent.kind !== 'command' &&
      pilotEvent.kind !== 'result' &&
      pilotEvent.kind !== 'error' &&
      pilotEvent.kind !== 'retry' &&
      pilotEvent.kind !== 'cancellation'
    )
      return
    this.traceActionIndex++
    const maintenant = Date.now()
    const parentId = this.parentAction(pilotEvent)
    const depart =
      (pilotEvent.kind === 'result' || pilotEvent.kind === 'error') && parentId
        ? this.commandes.get(parentId)
        : undefined
    const action = pilotActionToTraceEvent({
      id: traceActionEventId({
        turnId,
        kind: pilotEvent.kind,
        actionId: pilotEvent.actionId,
        iteration: pilotEvent.iteration,
        ordinal: this.traceActionOrdinal++
      }),
      conversationId,
      turnId,
      parentId,
      timestamp: new Date(maintenant).toISOString(),
      sequence: this.prochaineSequence(),
      kind: pilotEvent.kind,
      name: pilotEvent.name,
      data: pilotEvent.kind === 'command' ? pilotEvent.args : (pilotEvent.data ?? pilotEvent.text),
      ok: pilotEvent.ok,
      ...(depart == null ? {} : { durationMs: Math.max(0, maintenant - depart) })
    })
    causalTrace.append(action)
    this.traceParentId = action.id
    if (pilotEvent.kind === 'command') this.commandes.set(action.id, maintenant)
    if (pilotEvent.kind === 'command' && pilotEvent.name)
      this.recu(action.id, pilotEvent.name, conversationId)
  }

  private artefact(artifact: NonNullable<PilotEvent['artifact']>, conversationId: string): void {
    const { causalTrace, turnId } = this.cible
    try {
      const evenement = chatArtifactToTraceEvent({
        id: `${turnId}:artifact:${this.traceArtifactOrdinal++}`,
        conversationId,
        turnId,
        parentId: this.traceParentId,
        timestamp: new Date().toISOString(),
        sequence: this.prochaineSequence(),
        artifact: artifact as Parameters<typeof chatArtifactToTraceEvent>[0]['artifact']
      })
      causalTrace.append(evenement)
      this.traceParentId = evenement.id
    } catch (erreur) {
      console.warn('[trace] fichier non enregistré', erreur)
    }
  }

  recevoir(event: PilotEvent): void {
    const { conversationId } = this.cible
    if (!conversationId) return
    if (event.kind === 'prompt-call') this.appel(event, conversationId)
    else if (event.kind === 'artifact' && event.artifact)
      this.artefact(event.artifact, conversationId)
    else this.action(event, conversationId)
  }

  conclure(raisonnement: string, issue?: PilotEvent['outcome']): void {
    const { conversationId, turnId, causalTrace } = this.cible
    if (!conversationId) return
    if (raisonnement) {
      try {
        const reasoningEvent = reasoningToTraceEvent({
          id: `${turnId}:reasoning`,
          conversationId,
          turnId,
          parentId: this.traceParentId,
          timestamp: new Date().toISOString(),
          sequence: this.prochaineSequence(),
          text: raisonnement
        })
        causalTrace.append(reasoningEvent)
        this.traceParentId = reasoningEvent.id
      } catch (erreur) {
        console.warn('[trace] raisonnement non enregistré', erreur)
      }
    }
    if (issue && Object.keys(issue).length) {
      try {
        const outcomeEvent = appendObservedOrchestrationOutcome(causalTrace, {
          conversationId,
          turnId,
          timestamp: new Date().toISOString(),
          outcome: issue
        })
        this.traceSequence = Math.max(this.traceSequence, outcomeEvent.sequence + 1)
        this.traceParentId = outcomeEvent.id
      } catch (erreur) {
        console.warn('[trace] résultat non enregistré', erreur)
      }
    }
  }
}

export function noterLigne(lignes: string[], texte: string, data: unknown): void {
  if (estLigneDAttente(texte)) return
  const ligne = statutComplet(texte, cibleEntiereDe(data))
  if (lignes.at(-1) !== ligne) lignes.push(ligne)
}

/** Reprend les lignes déjà visibles sans réémettre leurs gestes ni leurs traces. */
export function actionsAvantReprise(journal: readonly TurnJournalEvent[]): string[] {
  const lignes: string[] = []
  for (const event of journal)
    if (event.kind === 'provider-status' && typeof event.text === 'string' && event.text)
      noterLigne(lignes, event.text, event.data)
  return lignes
}
