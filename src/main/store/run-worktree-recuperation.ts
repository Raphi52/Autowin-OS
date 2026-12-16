/**
 * LA RÉCUPÉRATION APRÈS INCIDENT — un run dont la publication n'a pas abouti : processus encore vivant,
 * base occupée, application arrêtée au milieu, refus réparé depuis. Trois déclencheurs, une seule reprise :
 * la minuterie des attentes, le bouton « Reprendre » du Hub, et le balayage automatique.
 *
 * La reprise publie seulement ce qu'un verdict VERT durable autorise, et seulement si la garde du
 * gestionnaire reconnaît la copie. Sinon elle dit pourquoi, et laisse la copie en place.
 */
import { motifDeBlocagePublication } from '../../shared/blocage-git-verrou'
import { raisonDeLErreur } from '../../shared/raison-de-l-erreur'
import { etatBureauRecupere } from '../../shared/worktree-activity-model'
import { CAUSES_REESSAYABLES, estRepechable, travauxARepecher } from './repechage-automatique'
import {
  messageSansSigneDeVie,
  runsSansSigneDeVie,
  SILENCE_SUSPECT_MS
} from './run-sans-signe-de-vie'
import { optionsDeFusion, type FinalisationDesRuns } from './run-worktree-finalisation'
import {
  reprisesEpuisees,
  suiviRecupere,
  type ContexteAValider,
  type CopiesDesRuns,
  type PublicationExacte,
  type RunSuivi,
  type SuiviDesRuns,
  type VerdictDeReprise
} from './run-worktree-suivi'
import type { FinalizeResult } from './worktree-manager'
import type { WorktreeRunRecord } from './worktree-run-state'

type DecisionDeReprise = Extract<VerdictDeReprise, { ok: true }>['decision']

/** Les publications où le travail est déjà sur la branche : il ne reste que la copie à ranger. */
const RESTE_LE_RANGEMENT: ReadonlySet<string> = new Set([
  'published',
  'cleanup-pending',
  'complete'
])

/** Comment finir une publication interrompue : ranger la copie, ou rejouer la fusion. */
export interface PlanDeReprise {
  /** Le travail est déjà publié sous cette SHA : on range, on ne refusionne JAMAIS. */
  rangement?: { publishedSha: string; agent: string[] }
  baseBranch?: string
  /** La fusion n'accepte que ce commit d'agent, déjà préparé avant l'incident. */
  expectedAgentSha?: string
  /** Les bornes déjà connues de la publication, à livrer une fois le rangement fini. */
  preparee?: PublicationExacte
}

/** Le contexte que la reprise soumet à la garde, tiré du manifeste. */
function contexteDeValidationRecuperee(record: WorktreeRunRecord): ContexteAValider {
  const complete = record.publication === 'complete'
  const publishedSha = record.publishedSha ?? (complete ? record.baseSha : undefined)
  return {
    worktreePath: record.worktreePath,
    baseBranch: record.baseBranch,
    baseSha: record.baseSha,
    sourceSha: record.sourceSha,
    canonicalBaseRef: record.canonicalBaseRef,
    excludedDirtyFiles: record.excludedDirtyFiles,
    publication: (complete ? 'published' : record.publication) as ContexteAValider['publication'],
    ...(publishedSha ? { publishedSha } : {}),
    ...(record.publicationAgentSha ? { agentSha: record.publicationAgentSha } : {})
  }
}

export function planDeReprise(
  record: WorktreeRunRecord | undefined,
  tracked: RunSuivi,
  decision: DecisionDeReprise | undefined
): PlanDeReprise {
  const baseBranch = record?.baseBranch ?? tracked.baseBranch
  const agentSha = record?.publicationAgentSha ?? tracked.publicationAgentSha
  const publishedSha =
    record?.publishedSha ??
    tracked.publishedSha ??
    (record?.publication === 'complete' ? record.baseSha : undefined)
  const publicationConclue =
    decision === 'cleanup-only' ||
    (decision === undefined && record !== undefined && RESTE_LE_RANGEMENT.has(record.publication))
  if (!publishedSha) return { baseBranch, expectedAgentSha: agentSha }
  const baseSha = record?.publicationBaseSha ?? tracked.publicationBaseSha
  const aRanger =
    publicationConclue ||
    tracked.publication === 'cleanup-pending' ||
    tracked.publication === 'published'
  return {
    baseBranch,
    expectedAgentSha: agentSha,
    ...(aRanger
      ? {
          rangement: {
            publishedSha,
            agent: agentSha && agentSha !== publishedSha ? [agentSha] : []
          }
        }
      : {}),
    ...(publicationConclue && baseSha ? { preparee: { baseSha, agentSha: publishedSha } } : {})
  }
}

function optionsDeReprise(
  tracked: RunSuivi,
  plan: PlanDeReprise
): ReturnType<typeof optionsDeFusion> & { expectedAgentSha?: string } {
  return {
    ...optionsDeFusion({ task: tracked.task, baseBranch: plan.baseBranch }),
    ...(plan.expectedAgentSha ? { expectedAgentSha: plan.expectedAgentSha } : {})
  }
}

export class RecuperationDesRuns {
  /** Quand chaque run a été repêché AUTOMATIQUEMENT pour la dernière fois, pour ne pas le marteler. */
  private readonly derniersRepechages = new Map<string, number>()

  constructor(
    private readonly suivi: SuiviDesRuns,
    private readonly finalisation: FinalisationDesRuns,
    private readonly deps: {
      /** La reprise que le balayage déclenche : celle du bouton, jamais une voie à part. */
      retryRun: (runId: string) => Promise<unknown>
      /**
       * Combien de fois le BALAYAGE a retenté chaque run. Distinct de `retryCounts`, que la reprise remet à
       * zéro à chaque appel : sans ce compteur à lui, le balayage n'avait aucun plafond et recréait des
       * copies pour des travaux impubliables.
       */
      essaisAutomatiques: Map<string, number>
      baseDirtyFiles: () => Promise<ReadonlySet<string> | undefined>
    }
  ) {}

  /** Joué par la minuterie : la voie qui ne fige pas la fenêtre dès que git a son propre Worker. */
  reprendreLesAttentes(): void {
    if (this.suivi.manager.operationsAreIsolated?.()) {
      void this.retryRecoveryAsync().catch((error) => this.suivi.recordRecoveryFailure(error))
    } else this.retryRecovery()
  }

  /** Reprend uniquement les copies dont le CLI est terminé. */
  retryRecovery(): void {
    for (const attente of [this.suivi.waitingForProcess, this.suivi.waitingForRetry]) {
      for (const runId of [...attente]) {
        if (this.suivi.manager.hasActiveProcesses(runId)) continue
        attente.delete(runId)
        this.finalizeRecovered(runId)
      }
    }
    this.suivi.emit()
    this.suivi.scheduleRecoveryRetry()
  }

  /** Variante production : chaque sonde et chaque finalisation git passe par le Worker dédié. */
  async retryRecoveryAsync(): Promise<void> {
    for (const attente of [this.suivi.waitingForProcess, this.suivi.waitingForRetry]) {
      for (const runId of [...attente]) {
        if (await this.suivi.processusActifs(runId)) continue
        attente.delete(runId)
        await this.finalizeRecoveredAsync(runId)
      }
    }
    this.suivi.emit()
    this.suivi.scheduleRecoveryRetry()
  }

  /** Rend `false` quand ce run n'a rien à reprendre. */
  retryRun(runId: string): boolean {
    const tracked = this.rearmer(runId)
    if (!tracked) return false
    if (this.suivi.manager.hasActiveProcesses(runId)) this.suivi.waitingForProcess.add(runId)
    else this.finalizeRecovered(runId)
    this.suivi.emit()
    this.suivi.scheduleRecoveryRetry()
    return true
  }

  async retryRunAsync(runId: string): Promise<boolean> {
    const tracked = this.rearmer(runId)
    if (!tracked) return false
    // Le ménage a pu ranger la copie depuis le refus ; sans elle, la reprise repartirait en `merge-failed`.
    await this.suivi.restaurerSiDisparue(tracked)
    if (await this.suivi.processusActifs(runId)) this.suivi.waitingForProcess.add(runId)
    else await this.finalizeRecoveredAsync(runId)
    this.suivi.emit()
    this.suivi.scheduleRecoveryRetry()
    return true
  }

  finalizeRecovered(runId: string): void {
    const { manager } = this.suivi
    const record = this.suivi.stateStore?.get(runId)
    if (this.arreterSansPublier(runId, record)) return
    const timestamp = this.suivi.now()
    const tracked =
      this.suivi.runs.get(runId) ??
      suiviRecupere(runId, record, {
        maintenant: timestamp,
        files: this.suivi.changedFiles(runId)
      })
    this.inscrire(tracked, timestamp)
    const accord = this.passerLaGarde(
      tracked,
      record && manager.validateRecoveryContext(runId, contexteDeValidationRecuperee(record))
    )
    if (!accord) return
    try {
      const plan = planDeReprise(record, tracked, accord.decision)
      const { rangement, baseBranch } = plan
      const publication = this.finalisation.suivreLaPublication(tracked, plan.preparee)
      const result =
        rangement && manager.cleanupPublished
          ? manager.cleanupPublished(runId, rangement.publishedSha, baseBranch, ...rangement.agent)
          : manager.finalize(runId, { ...optionsDeReprise(tracked, plan), ...publication.rappels })
      this.finalisation.conclure(tracked, result, publication.preparee())
    } catch (error) {
      this.bloquerLaReprise(tracked, error)
    }
  }

  async finalizeRecoveredAsync(runId: string): Promise<void> {
    const record = await this.suivi.stateStore?.getAsync(runId)
    if (this.arreterSansPublier(runId, record)) return
    const timestamp = this.suivi.now()
    const tracked =
      this.suivi.runs.get(runId) ??
      suiviRecupere(runId, record, {
        maintenant: timestamp,
        files: await this.suivi.changedFilesAsync(runId)
      })
    this.inscrire(tracked, timestamp)
    const accord = this.passerLaGarde(tracked, record && (await this.valider(record)))
    if (!accord) return
    try {
      const plan = planDeReprise(record, tracked, accord.decision)
      const publication = this.finalisation.suivreLaPublication(tracked, plan.preparee)
      const options = { ...optionsDeReprise(tracked, plan), ...publication.rappels }
      // fix-ok: cause mesurée — chaque opération git a son propre Worker, et les reprises ne passaient pas par
      // la file : deux runs verts repris au démarrage et une fin de run publiaient à trois dans la base
      // (`run-worktree-recuperation.test.ts`, « expected 3 to be 1 » sans cette ligne).
      const result = await this.finalisation.enFilePublication(() =>
        this.rejouerAsync(runId, plan, options)
      )
      await this.finalisation.conclureAsync(tracked, result, publication.preparee())
    } catch (error) {
      this.bloquerLaReprise(tracked, error)
    }
  }

  /**
   * Repêcher, sans qu'on le demande, les travaux qui dorment : republier n'existait QUE comme un bouton, et
   * des travaux finis attendaient qu'un humain devine qu'il fallait le cliquer, une fois par travail.
   *
   * Le tri est délégué à `travauxARepecher`, testé à part : c'est lui qui est risqué. Ici on exécute, en
   * série, car chaque reprise touche l'arbre git. Un échec n'interrompt pas le lot.
   */
  async repecherLesTravauxEnAttente(): Promise<string[]> {
    const causeEncoreLa = await this.observerLesFichiersOccupes()
    const aRepecher = travauxARepecher(
      [...this.suivi.runs.values()],
      this.derniersRepechages,
      this.suivi.now(),
      this.deps.essaisAutomatiques,
      causeEncoreLa
    )
    for (const runId of aRepecher) {
      // Marquer AVANT de tenter : si la reprise jette, le run doit quand même respecter le délai, sinon le
      // balayage suivant le reprend aussitôt et boucle sur le même échec.
      this.derniersRepechages.set(runId, this.suivi.now())
      this.deps.essaisAutomatiques.set(runId, (this.deps.essaisAutomatiques.get(runId) ?? 0) + 1)
      try {
        await this.deps.retryRun(runId)
      } catch (error) {
        this.suivi.recordRecoveryFailure(error)
      }
    }
    this.signalerLesRunsSansSigneDeVie()
    return aRepecher
  }

  /**
   * Remet un travail refusé en route, sur un GESTE (bouton du Hub, balayage), sans jamais republier sa SHA.
   *
   * TOUTES les causes de blocage se réparent hors de l'application (base rangée, opération finie), donc
   * toutes sont réessayables : `CAUSES_REESSAYABLES` est la seule liste, partagée avec le balayage.
   *
   * Seul `red` interdit : celui-là a été jugé, négativement. `unknown` veut dire « JAMAIS JUGÉ » ; l'exclure
   * condamnait les éditions demandées dans le chat, qui ne passent devant aucun juge. La porte qui DÉTRUIT
   * (`discardHeldAsync`) reste, elle, sur `green`.
   */
  private rearmer(runId: string): RunSuivi | undefined {
    const tracked = this.suivi.runs.get(runId)
    if (!tracked || tracked.verdict === 'red') return undefined
    const { publication, attentionReason = '' } = tracked
    const bloquee = publication === 'blocked' && CAUSES_REESSAYABLES.has(attentionReason)
    const epuisee =
      (publication === 'pending' || publication === 'cleanup-pending') &&
      attentionReason === 'retry-exhausted'
    if (!bloquee && !epuisee) return undefined
    this.suivi.retryCounts.set(runId, 0)
    tracked.attentionReason = undefined
    this.suivi.waitingForRetry.delete(runId)
    this.suivi.persist(
      tracked,
      'green',
      publication === 'cleanup-pending' ? 'cleanup-pending' : 'pending',
      'Nouvel essai de recréation demandé depuis le Hub.'
    )
    return tracked
  }

  /**
   * Rend `true` quand RIEN n'autorise à publier : pas de manifeste durable, verdict autre que vert, ou
   * budget de reprises dépensé. Le run dit alors son état réel ; sa copie reste en place.
   */
  private arreterSansPublier(runId: string, record: WorktreeRunRecord | undefined): boolean {
    const tracked = this.suivi.runs.get(runId)
    if (!record && tracked?.recovered) {
      tracked.endedAtMs = this.suivi.now()
      tracked.state = 'blocked'
      tracked.attentionReason = 'merge-failed'
      tracked.verdict = 'unknown'
      tracked.publication = 'blocked'
      tracked.detail = 'Copie récupérée sans manifeste durable.'
      return true
    }
    if (!this.suivi.stateStore) return false
    if (record?.verdict === 'green' && !reprisesEpuisees(record)) return false
    if (record && tracked) this.direLEtatReel(tracked, record)
    return true
  }

  private direLEtatReel(tracked: RunSuivi, record: WorktreeRunRecord): void {
    tracked.endedAtMs = this.suivi.now()
    if (record.verdict === 'red' || record.verdict === 'cancelled') {
      tracked.state = 'ready'
      tracked.attentionReason = undefined
    } else if (record.verdict === 'green') {
      tracked.state = 'ready'
      tracked.attentionReason = 'retry-exhausted'
    } else {
      // Source unique partagée avec la vue : un run coupé par un arrêt de l'application est « interrompu »,
      // pas « fusion refusée ». Aucune fusion n'a été tentée.
      const etat = etatBureauRecupere({
        verdict: record.verdict,
        attentionReason: record.attentionReason as RunSuivi['attentionReason']
      })
      tracked.state = etat.state
      tracked.attentionReason = etat.attentionReason
    }
    if (record.verdict === 'running') {
      this.suivi.persist(
        tracked,
        'interrupted',
        'blocked',
        'Processus interrompu après redémarrage'
      )
    }
  }

  private async rejouerAsync(
    runId: string,
    { rangement, baseBranch }: PlanDeReprise,
    options: Parameters<CopiesDesRuns['finalize']>[1]
  ): Promise<FinalizeResult> {
    const { manager } = this.suivi
    if (rangement && manager.cleanupPublishedAsync) {
      const { publishedSha, agent } = rangement
      return manager.cleanupPublishedAsync(runId, publishedSha, baseBranch, ...agent)
    }
    return manager.finalizeAsync
      ? manager.finalizeAsync(runId, options)
      : manager.finalize(runId, options)
  }

  private inscrire(tracked: RunSuivi, timestamp: number): void {
    tracked.endedAtMs = timestamp
    this.suivi.runs.set(tracked.runId, tracked)
  }

  private async valider(record: WorktreeRunRecord): Promise<VerdictDeReprise> {
    const { manager } = this.suivi
    const context = contexteDeValidationRecuperee(record)
    return manager.validateRecoveryContextAsync
      ? await manager.validateRecoveryContextAsync(record.runId, context)
      : manager.validateRecoveryContext(record.runId, context)
  }

  /** `undefined` : la garde ne reconnaît pas la copie. Rien n'est publié, et le motif est enregistré. */
  private passerLaGarde(
    tracked: RunSuivi,
    validation: VerdictDeReprise | undefined
  ): { decision?: DecisionDeReprise } | undefined {
    if (!validation) return {}
    if (!validation.ok) {
      tracked.state = 'blocked'
      tracked.attentionReason = 'merge-failed'
      this.suivi.persist(tracked, 'green', 'blocked', validation.detail)
      return undefined
    }
    if (validation.publishedSha) {
      tracked.publishedSha = validation.publishedSha
      this.suivi.persist(tracked, 'green', 'integrating')
    }
    return { decision: validation.decision }
  }

  /**
   * `merge-failed` ne dit PAS quoi réparer : le message réel est conservé EN PLUS du motif, et le motif se
   * lit dans ce que git a dit (un verrou tenu par une publication concurrente n'est pas une fusion refusée).
   */
  private bloquerLaReprise(tracked: RunSuivi, error: unknown): void {
    const message = raisonDeLErreur(error)
    tracked.state = 'blocked'
    tracked.attentionReason = motifDeBlocagePublication(message)
    this.suivi.persist(tracked, 'green', 'blocked', message)
  }

  /**
   * L'OBSERVATEUR — « la cause de CE blocage est-elle toujours là ? » : l'intersection entre les fichiers
   * que le run voulait publier et ceux en cours de modification dans la base. Un fichier SANS RAPPORT ne
   * fait pas attendre ce run, et un fichier encore occupé ne déclenche pas un échec à l'identique.
   *
   * UN SEUL `git status`, ASYNCHRONE, avant le tri, et seulement si un travail repêchable attend une base
   * propre : relancé par candidat et en synchrone, il a figé la fenêtre une minute. Une base ILLISIBLE fait
   * jeter l'observateur : `travauxARepecher` retombe alors sur plafond et délai, jamais sur une conclusion
   * inventée.
   */
  private async observerLesFichiersOccupes(): Promise<
    (candidat: { runId: string; attentionReason?: string }) => boolean
  > {
    let occupes: ReadonlySet<string> | undefined = new Set<string>()
    const attendUneBasePropre = [...this.suivi.runs.values()].some(
      (run) => estRepechable(run) && run.attentionReason === 'base-dirty' && run.files.length > 0
    )
    if (attendUneBasePropre) {
      try {
        occupes = await this.deps.baseDirtyFiles()
      } catch {
        occupes = undefined
      }
    }
    return (candidat) => {
      if (candidat.attentionReason !== 'base-dirty') return true
      const voulus = this.suivi.runs.get(candidat.runId)?.files ?? []
      if (voulus.length === 0) return true
      if (occupes === undefined) throw new Error('base illisible : etat des fichiers inconnu')
      return voulus.some((fichier) => occupes.has(fichier.path))
    }
  }

  /**
   * DIRE qu'un run affiche « en cours » alors que plus rien ne le porte. On n'annule RIEN et on ne conclut
   * pas à la mort : un run peut attendre le modèle sans processus. On écrit un fait vérifiable dans
   * `detail`, là où l'interface le lit déjà, et l'humain tranche.
   */
  private signalerLesRunsSansSigneDeVie(): void {
    const suspects = runsSansSigneDeVie(
      [...this.suivi.runs.values()],
      (runId) => {
        try {
          return this.suivi.manager.hasActiveProcesses(runId) === true
        } catch {
          // Une sonde de processus indisponible ne doit pas transformer un run sain en suspect.
          return true
        }
      },
      this.suivi.now()
    )
    if (!suspects.length) return
    for (const runId of suspects) {
      const tracked = this.suivi.runs.get(runId)
      // Ne pas écraser un détail déjà posé, ni re-signaler en boucle le même run.
      if (tracked && !tracked.detail) tracked.detail = messageSansSigneDeVie(SILENCE_SUSPECT_MS)
    }
    this.suivi.emit()
  }
}
