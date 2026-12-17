import { buildWatchdogPrompt, parseWatchdogOutcome } from './watchdog-prompt'
import { extractMailReply } from './watchdog-mail'
import type { DispatchResult, TaskDispatcher } from './task-scheduler'
import type {
  ScheduledTask,
  TaskOccurrence,
  TaskUsageSettlementSink,
  WatchdogMutationClaimsSink,
  WatchdogOrchestrationRequest
} from './types'
import type { ReasoningEffort } from '../profil/roles'
import type { Attachment } from '../providers/types'
import { usesAgentStudioDefault } from '../../shared/task-provider'
import { canonicalProjectPath, estCheminDeDossier } from '../../shared/project-path'

type ScheduledTaskRoleBinding = {
  provider: string
  model?: string
  reasoningEffort?: ReasoningEffort
}

export interface ScheduledChatRuntime {
  /** Résout le rôle orchestrateur Agent Studio au moment de CHAQUE run planifié. */
  agentStudioBinding?(): ScheduledTaskRoleBinding
  hasConversation(conversationId: string): boolean
  createConversation(input: {
    title: string
    category: string
    provider: string
    /** Dossier de travail de la conversation créée ; absent = dossier global d'Autowin. */
    projectPath?: string
  }): { id: string }
  /**
   * Le dossier personnel, « This computer » du choix du dossier de travail : là où travaille un
   * agent réveillé sans chemin choisi (2026-10-28). Absent = dossier global, comme avant.
   */
  dossierPersonnel?(): string | undefined
  bindConversation(taskId: string, conversationId: string): void
  /**
   * Range la conversation sur le dossier global COURANT d'Autowin. Appelé à chaque déclenchement
   * d'une tâche dont la destination ne nomme aucun dossier (semis maintenance / gc / curate) : sans
   * cela, la conversation réutilisée d'un jour à l'autre gardait le dossier figé à sa création
   * (constat : maintenance sur un ancien clone au lieu du dépôt courant).
   */
  alignerSurDossierGlobal?(conversationId: string): void
  /**
   * Range la conversation dans le dossier de travail CHOISI pour la tâche (`destination.dossier`),
   * à chaque déclenchement : il prime sur le dossier global, et le reprend s'il a été déplacé.
   */
  alignerSurDossier?(conversationId: string, dossier: string): void
  isConversationBusy(conversationId: string): boolean
  interruptAndWait(conversationId: string, reason: string): Promise<boolean>
  /** Attend sans interruption que le travail interactif se termine. `false` signifie timeout. */
  waitForInteractiveIdle?(timeoutMs: number): Promise<boolean>
  /** Rend le lease d'inactivite pris par `waitForInteractiveIdle`. */
  releaseInteractiveIdle?(): void
  /** Envoie le compte rendu en reponse au mail qui a reveille la regle `outlook-mail`. */
  replyToMail?(itemId: string, body: string): Promise<{ ok: boolean; erreur?: string }>
  runPrompt(
    conversationId: string,
    prompt: string,
    binding?: { provider: string; model?: string; reasoningEffort?: ReasoningEffort },
    policy?: {
      readOnly: boolean
      maxIterations: number
      background?: boolean
      maxBudgetUsd?: number
    },
    onLateUsageSettlement?: TaskUsageSettlementSink,
    /** Images jointes au message du tour. */
    images?: readonly Attachment[]
  ): Promise<{
    ok: boolean
    cancelled?: boolean
    turnId?: string
    error?: string
    /**
     * Réponse de l'agent, quand le runtime peut la fournir. Sert UNIQUEMENT à lire le tri d'un
     * réveil ; absente, l'issue reste non renseignée plutôt que devinée.
     */
    text?: string
    mutatedPaths?: readonly string[]
    mutatedLineFingerprints?: Record<string, readonly string[]>
    mutatedPathGenerationMarkers?: Record<string, string>
    knownCostUsd?: number
    totalTokens?: number
    unpricedCalls?: number
    resolvedModel?: string
  }>
  /**
   * Lance le PIPELINE complet (scout/frame/terrain/build/clean/judge) sur une tâche, au lieu d'un
   * simple tour de conversation. C'est ce qui apporte l'analyse, le correctif ET la vérification
   * (gate à preuve + juge) sans qu'un déclencheur ait à les redévelopper.
   *
   * Optionnelle : un runtime qui ne sait pas orchestrer fait retomber la règle sur un tour de chat
   * plutôt que d'échouer.
   */
  runOrchestration?(
    conversationId: string,
    request: WatchdogOrchestrationRequest,
    scheduledTask: ScheduledTask,
    onLateMutationClaims?: WatchdogMutationClaimsSink
  ): Promise<{
    ok: boolean
    cancelled?: boolean
    turnId?: string
    error?: string
    text?: string
    mutatedPaths?: readonly string[]
    mutatedLineFingerprints?: Record<string, readonly string[]>
    mutatedPathGenerationMarkers?: Record<string, string>
    knownCostUsd?: number
    totalTokens?: number
    unpricedCalls?: number
    resolvedModel?: string
  }>
}

const WATCHDOG_INTERACTIVE_IDLE_TIMEOUT_MS = 30_000

export function scheduledTaskBinding(
  task: ScheduledTask,
  agentStudioBinding?: ScheduledTaskRoleBinding
): ScheduledTaskRoleBinding | undefined {
  const provider = task.destination.provider
  if (!provider) return undefined
  if (usesAgentStudioDefault(provider)) return agentStudioBinding
  return {
    provider,
    ...(task.destination.model ? { model: task.destination.model } : {}),
    ...(task.destination.reasoningEffort
      ? { reasoningEffort: task.destination.reasoningEffort }
      : {})
  }
}

/** Les alias Claude sont volontaires (`haiku`, `sonnet`, `opus`) : le provider rend un id versionne. */
function requestedClaudeFamily(model: string): 'haiku' | 'sonnet' | 'opus' | undefined {
  const normalized = model.toLowerCase()
  return (['haiku', 'sonnet', 'opus'] as const).find((family) => normalized.includes(family))
}

function watchdogProviderBudgetUsd(task: ScheduledTask): number | undefined {
  const guards = task.watchdog?.guards
  const dailyBudget = guards?.maxKnownCostUsdPerDay
  if (!guards || !Number.isFinite(dailyBudget) || (dailyBudget as number) <= 0) return undefined
  const maximumDailyAdmissions = Math.max(
    1,
    guards.maxTriggersPerDay ?? guards.maxTriggersPerHour * 24
  )
  return (dailyBudget as number) / maximumDailyAdmissions
}

export class ScheduledChatDispatcher implements TaskDispatcher {
  constructor(private readonly runtime: ScheduledChatRuntime) {}

  async run(
    task: ScheduledTask,
    occurrence: TaskOccurrence,
    onLateMutationClaims?: WatchdogMutationClaimsSink,
    onLateUsageSettlement?: TaskUsageSettlementSink
  ): Promise<DispatchResult> {
    // L'autorite de fond appartient a la REGLE, pas a son declencheur : cliquer "Executer" sur une
    // regle Watchdog ne doit pas soudain lui donner le droit d'interrompre le travail humain.
    const isWatchdogTask = Boolean(task.watchdog || occurrence.watchdog)
    let idleLeaseHeld = false
    if (isWatchdogTask && this.runtime.waitForInteractiveIdle) {
      const idle = await this.runtime.waitForInteractiveIdle(WATCHDOG_INTERACTIVE_IDLE_TIMEOUT_MS)
      if (!idle) {
        return {
          status: 'cancelled',
          error: "Reveil Watchdog annule : l'activite interactive n'a pas cesse dans le delai."
        }
      }
      idleLeaseHeld = true
    }

    try {
      const followsAgentStudio = usesAgentStudioDefault(task.destination.provider)
      const binding = scheduledTaskBinding(
        task,
        followsAgentStudio ? this.runtime.agentStudioBinding?.() : undefined
      )
      if (followsAgentStudio && !binding) {
        return {
          status: 'failed',
          error:
            "Modèle par défaut de l'app : aucun n'est réglé. Choisis un modèle dans le menu en tête d'une conversation, ou dans la tâche."
        }
      }
      const executionTask =
        followsAgentStudio && binding
          ? {
              ...task,
              destination: { ...task.destination, ...binding }
            }
          : task
      const conversationId = this.resolveConversation(task, binding)
      if (!conversationId) {
        return {
          status: 'failed',
          error:
            task.destination.kind === 'existing'
              ? `Conversation cible introuvable: ${task.destination.conversationId}`
              : 'Impossible de créer la conversation dédiée.'
        }
      }

      if (this.runtime.isConversationBusy(conversationId)) {
        if (isWatchdogTask) {
          // fix-ok: un reveil de fond ne prend jamais autorite sur un tour existant, meme si une course
          // rend la cible occupee juste apres que l'attente globale a signale l'inactivite.
          return {
            status: 'cancelled',
            conversationId,
            error: 'Reveil Watchdog annule : la conversation cible est occupee.'
          }
        }
        await this.runtime.interruptAndWait(conversationId, 'scheduled-task')
      }

      // Une règle en action `orchestration` passe par le pipeline complet : l'analyse, le correctif et
      // la VÉRIFICATION y existent déjà. Si le runtime ne sait pas orchestrer, on retombe sur le tour
      // de conversation plutôt que d'échouer — dégradé annoncé, jamais silencieux.
      const wantsOrchestration = isWatchdogTask && task.watchdog?.action === 'orchestration'
      // Le texte observé reste dans une enveloppe NON FIABLE séparée. Il ne peut donc jamais changer
      // le routage, le régime ou le sandbox calculés depuis la règle enregistrée par l'utilisateur.
      const orchestrationRequest: WatchdogOrchestrationRequest = {
        instruction: task.prompt,
        ...(occurrence.watchdog
          ? { evidence: { trust: 'untrusted' as const, signal: occurrence.watchdog } }
          : {})
      }
      // Le chat de tri reçoit le contexte brut, mais dans l'enveloppe NON FIABLE de
      // `buildWatchdogPrompt` : une donnée, jamais un ordre. L'orchestration, y compris son fallback
      // sans runtime dédié, ne reçoit comme ordre que le prompt de la règle.
      const prompt =
        occurrence.watchdog && !wantsOrchestration
          ? buildWatchdogPrompt(task.prompt, occurrence.watchdog)
          : task.prompt
      const maxBudgetUsd =
        binding?.provider === 'claude' ? watchdogProviderBudgetUsd(task) : undefined
      // Une surveillance doit FAIRE ce qu'on lui demande : mode auto (ecriture permise, plusieurs
      // iterations), toujours en fond et borne par le budget de la regle. C'etait reserve aux regles
      // mail ; les autres tournaient en triage LECTURE SEULE d'un seul appel, sans aucune commande.
      // Levee sur demande de l'utilisateur (2026-11-05) : une surveillance « /git a la
      // fin du tour » ne pouvait rien publier (des fils le 30/10, puis des fils
      // le 05/11) et payait un tour pour un rapport « rien n'a ete publie ».
      const isMailTask = task.watchdog?.source?.kind === 'outlook-mail'
      const readOnlyPolicy =
        isMailTask ||
        ((occurrence.watchdog || task.watchdog) && task.watchdog?.action !== 'orchestration')
          ? {
              readOnly: false,
              maxIterations: 6,
              background: true,
              ...(maxBudgetUsd === undefined ? {} : { maxBudgetUsd })
            }
          : undefined
      const backgroundFallbackPolicy = isWatchdogTask
        ? (readOnlyPolicy ?? { readOnly: false, maxIterations: 6, background: true })
        : undefined
      const result =
        wantsOrchestration && this.runtime.runOrchestration
          ? await this.runtime.runOrchestration(
              conversationId,
              orchestrationRequest,
              executionTask,
              onLateMutationClaims
            )
          : binding
            ? backgroundFallbackPolicy
              ? await this.runtime.runPrompt(
                  conversationId,
                  prompt,
                  binding,
                  backgroundFallbackPolicy,
                  onLateUsageSettlement
                )
              : await this.runtime.runPrompt(conversationId, prompt, binding)
            : backgroundFallbackPolicy
              ? await this.runtime.runPrompt(
                  conversationId,
                  prompt,
                  undefined,
                  backgroundFallbackPolicy,
                  onLateUsageSettlement
                )
              : await this.runtime.runPrompt(conversationId, prompt)
      const metering = {
        ...(result.knownCostUsd === undefined ? {} : { knownCostUsd: result.knownCostUsd }),
        ...(result.totalTokens === undefined ? {} : { totalTokens: result.totalTokens }),
        ...(result.unpricedCalls === undefined ? {} : { unpricedCalls: result.unpricedCalls }),
        ...(binding?.model ? { requestedModel: binding.model } : {}),
        ...(result.resolvedModel ? { resolvedModel: result.resolvedModel } : {})
      }
      if (result.cancelled) {
        return {
          status: 'cancelled',
          conversationId,
          turnId: result.turnId,
          ...metering,
          error: result.error
        }
      }
      if (!result.ok) {
        return {
          status: 'failed',
          conversationId,
          turnId: result.turnId,
          ...metering,
          error: result.error ?? 'Le tour Chat planifié a échoué.'
        }
      }
      const requestedFamily =
        binding?.provider === 'claude' && binding.model
          ? requestedClaudeFamily(binding.model)
          : undefined
      if (task.watchdog && requestedFamily && !result.resolvedModel) {
        return {
          status: 'failed',
          conversationId,
          turnId: result.turnId,
          ...metering,
          error:
            `Modele Watchdog invérifiable : ${binding?.model ?? requestedFamily} demande, ` +
            'modele reel non expose par le provider.'
        }
      }
      if (
        task.watchdog &&
        requestedFamily &&
        result.resolvedModel &&
        !result.resolvedModel.toLowerCase().includes(requestedFamily)
      ) {
        return {
          status: 'failed',
          conversationId,
          turnId: result.turnId,
          ...metering,
          error:
            `Modele Watchdog non conforme : ${binding?.model ?? requestedFamily} demande, ` +
            `${result.resolvedModel} execute.`
        }
      }
      const mailItemId = occurrence.watchdog?.mail?.itemId
      if (isMailTask && mailItemId && this.runtime.replyToMail) {
        const reply = extractMailReply(result.text)
        if (reply) {
          const sent = await this.runtime.replyToMail(mailItemId, reply)
          if (!sent.ok) {
            return {
              status: 'failed',
              conversationId,
              turnId: result.turnId,
              ...metering,
              error: `Compte rendu non envoyé : ${sent.erreur ?? 'échec Outlook'}`
            }
          }
        }
      }
      return {
        status: 'completed',
        conversationId,
        ...metering,
        ...(occurrence.watchdog ? { outcome: parseWatchdogOutcome(result.text) } : {}),
        mutatedPaths: result.mutatedPaths,
        mutatedLineFingerprints: result.mutatedLineFingerprints,
        mutatedPathGenerationMarkers: result.mutatedPathGenerationMarkers,
        turnId: result.turnId
      }
    } finally {
      if (idleLeaseHeld) this.runtime.releaseInteractiveIdle?.()
    }
  }

  /**
   * Au démarrage, range sur son dossier choisi le fil déjà créé de chaque tâche. Le réveil le fait
   * aussi, mais une fois par jour : un dossier qui vient de changer (réglage, semis mis à jour)
   * laissait le fil dans l'ancien dossier, et dans le village des collègues, jusqu'au lendemain.
   */
  alignerSurLeursDossiers(tasks: readonly ScheduledTask[]): void {
    for (const task of tasks) {
      const destination = task.destination
      if (destination.kind !== 'new' || !destination.conversationId) continue
      if (!estCheminDeDossier(destination.dossier)) continue
      const dossier = canonicalProjectPath(destination.dossier)
      if (dossier && this.runtime.hasConversation(destination.conversationId))
        this.runtime.alignerSurDossier?.(destination.conversationId, dossier)
    }
  }

  private resolveConversation(
    task: ScheduledTask,
    binding?: ScheduledTaskRoleBinding
  ): string | undefined {
    if (task.destination.kind === 'existing') {
      return this.runtime.hasConversation(task.destination.conversationId)
        ? task.destination.conversationId
        : undefined
    }
    const category = task.destination.category
    // Le dossier choisi dans le formulaire de la tâche passe avant toute règle tirée de la catégorie.
    const choisi = estCheminDeDossier(task.destination.dossier)
      ? canonicalProjectPath(task.destination.dossier)
      : undefined
    const suitLeGlobal = !choisi && !estCheminDeDossier(category)
    if (
      task.destination.conversationId &&
      this.runtime.hasConversation(task.destination.conversationId)
    ) {
      if (choisi) this.runtime.alignerSurDossier?.(task.destination.conversationId, choisi)
      else if (suitLeGlobal) this.runtime.alignerSurDossierGlobal?.(task.destination.conversationId)
      return task.destination.conversationId
    }
    // Sans chemin choisi, l'agent réveillé travaille sur « This computer », jamais dans le dépôt
    // d'Autowin qu'on ne lui a pas confié. Demande de l'utilisateur, (2026-10-28) :
    // « quand un agent se réveille il doit pas avoir de CWD il doit être sur this computer ».
    const dossier =
      choisi ?? (estCheminDeDossier(category) ? category.trim() : this.runtime.dossierPersonnel?.())
    const created = this.runtime.createConversation({
      title: task.destination.title,
      category,
      provider: binding?.provider ?? task.destination.provider,
      // La catégorie d'une tâche « nouvelle conversation » porte, selon son origine, un libellé
      // (semis : « Qualite »), le doublon historique du moteur (formulaire : « claude ») ou un
      // chemin de projet. Seul le CHEMIN désigne sans ambiguïté un dossier de travail : c'est la
      // même frontière de forme que le rangement d'une conversation (`estCheminDeDossier`).
      // fix-ok: mesuré le 2026-10-09 — la catégorie n'atteignait jamais la conversation créée, qui tournait donc dans le dossier global d'Autowin au lieu du projet demandé.
      ...(dossier ? { projectPath: dossier } : {})
    })
    this.runtime.bindConversation(task.id, created.id)
    if (suitLeGlobal) this.runtime.alignerSurDossierGlobal?.(created.id)
    return created.id
  }
}
