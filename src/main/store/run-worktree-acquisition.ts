/**
 * L'ACQUISITION D'UNE COPIE — donner à un run de modification sa copie isolée : une neuve, ou CELLE qu'il
 * avait quand il reprend. Un run qui ne modifie rien n'en reçoit pas et travaille sur la base.
 *
 * Deux voies (synchrone, et celle de production dont git tourne dans un Worker) qui ne diffèrent que par
 * l'attente : les refus, le contexte et l'état écrit viennent des mêmes méthodes.
 */
import { existsSync } from 'node:fs'
import { motifDeBlocagePublication } from '../../shared/blocage-git-verrou'
import { raisonDeLErreur } from '../../shared/raison-de-l-erreur'
import { pointDeDepartEnAvance } from '../git/avance-des-lots'
import { avertissementCollisionProbable } from './avertissement-collision-probable'
import {
  copieConnue,
  origineConnue,
  type ContexteAValider,
  type RunSuivi,
  type SuiviDesRuns,
  type VerdictDeReprise
} from './run-worktree-suivi'
import type { WorktreeRunContext } from './worktree-manager'
import type { WorktreeRunRecord } from './worktree-run-state'

export interface MetadonneesDeDepart {
  task?: string
  role?: string
  conversationId?: string
  turnId?: string
  causalWatchPaths?: readonly string[]
  sourceWorkspacePath?: string
  sourceBaseSha?: string
  /** Rouvre la copie durable portant ce run ; interdit toute recréation depuis la base courante. */
  resumeExisting?: boolean
  /** Avec `resumeExisting` : aucune étape du run n'est encore payée, il peut donc repartir de zéro. */
  rienDAcquis?: boolean
}

type MetadonneesSuivies = Omit<
  MetadonneesDeDepart,
  'sourceWorkspacePath' | 'sourceBaseSha' | 'resumeExisting' | 'rienDAcquis'
>

export type PreparerCopie = (
  copie: { runId: string; depot: string; chemin: string },
  signaler: (texte: string) => void
) => Promise<string | undefined>

/** Le run tel que son manifeste le décrit, prêt à être rouvert. */
function suiviARouvrir(record: WorktreeRunRecord): RunSuivi {
  return {
    runId: record.runId,
    agentName: record.agentName,
    isMutation: true,
    startedAtMs: record.createdAtMs,
    endedAtMs: record.updatedAtMs,
    state: 'blocked',
    files: record.files,
    ...origineConnue(record),
    ...copieConnue(record),
    verdict: record.verdict,
    publication: record.publication,
    // Sans ces deux SHA, la garde ne voit jamais un travail déjà publié.
    publicationAgentSha: record.publicationAgentSha,
    publishedSha: record.publishedSha,
    recovered: true,
    detail: record.detail
  }
}

/** Le contexte de la copie à rouvrir : celui que le RUN a gardé prime sur ce que git décrit aujourd'hui. */
function contexteDeReprise(tracked: RunSuivi, decrit: WorktreeRunContext): WorktreeRunContext {
  return {
    ...decrit,
    worktreePath: tracked.worktreePath!,
    baseBranch: tracked.baseBranch!,
    baseSha: tracked.baseSha!,
    sourceSha: tracked.sourceSha,
    canonicalBaseRef: tracked.canonicalBaseRef,
    excludedDirtyFiles: tracked.excludedDirtyFiles,
    excludedDirtyFileCount: tracked.excludedDirtyFileCount,
    excludedDirtyFilesTruncated: tracked.excludedDirtyFilesTruncated
  }
}

/**
 * Ce que la garde de reprise vérifie. Les SHA de publication du suivi en font partie : sans elles, elle ne
 * peut pas reconnaître une copie dont le travail est déjà sur la branche.
 */
function contexteAValider(context: WorktreeRunContext, tracked: RunSuivi): ContexteAValider {
  return {
    worktreePath: context.worktreePath,
    baseBranch: context.baseBranch,
    baseSha: context.baseSha,
    sourceSha: context.sourceSha,
    canonicalBaseRef: context.canonicalBaseRef,
    excludedDirtyFiles: context.excludedDirtyFiles,
    publication: 'pending',
    ...(tracked.publishedSha ? { publishedSha: tracked.publishedSha } : {}),
    ...(tracked.publicationAgentSha ? { agentSha: tracked.publicationAgentSha } : {})
  }
}

/** Un point de départ imposé se donne en entier (dossier ET révision), ou pas du tout. */
function checkpoint(
  workspacePath: string | undefined,
  baseSha: string | undefined
): Pick<WorktreeRunContext, 'workspacePath' | 'baseSha' | 'sourceSha'> | undefined {
  if (Boolean(workspacePath) !== Boolean(baseSha)) {
    throw new Error('Checkpoint worktree incomplet.')
  }
  return workspacePath && baseSha ? { workspacePath, baseSha, sourceSha: baseSha } : undefined
}

/**
 * DIRE MAINTENANT ce qu'on découvrirait à l'arrivée : les changements non enregistrés que la copie a
 * écartés sont les candidats à la collision. Ni refus ni prédiction (`avertissement-collision-probable.ts`).
 */
function avertissementDeDepart(tracked: RunSuivi): string {
  return avertissementCollisionProbable(tracked.excludedDirtyFiles, {
    total: tracked.excludedDirtyFileCount,
    tronquee: tracked.excludedDirtyFilesTruncated
  })
}

export class AcquisitionDesCopies {
  private readonly resumeClaims = new Set<string>()

  constructor(
    private readonly suivi: SuiviDesRuns,
    private readonly preparerCopie?: PreparerCopie
  ) {}

  begin(
    runId: string,
    agentName: string,
    isMutation: boolean,
    metadata: MetadonneesDeDepart = {}
  ): string | undefined {
    const { manager } = this.suivi
    const { sourceWorkspacePath, sourceBaseSha, resumeExisting, rienDAcquis, ...suivies } = metadata
    const reprise = resumeExisting && !(rienDAcquis && this.jamaisInscrit(runId))
    if (isMutation && reprise) return this.rouvrir(runId, agentName, suivies)
    const tracked = this.inscrire(runId, agentName, isMutation, suivies)
    if (isMutation) {
      try {
        const depart = checkpoint(sourceWorkspacePath, sourceBaseSha)
        const context = depart
          ? { ...manager.describe(runId), ...depart }
          : (manager.describeForLaunch?.(runId) ?? manager.describe(runId))
        Object.assign(tracked, context)
        this.suivi.persist(tracked, 'running', 'not-requested')
        this.mettreAuTravail(tracked, manager.acquire(runId, context))
        const avertissement = avertissementDeDepart(tracked)
        this.suivi.persist(tracked, 'running', 'not-requested', avertissement || undefined)
      } catch (error) {
        this.bloquerLeDepart(tracked, error)
        throw error
      }
    }
    this.suivi.emit()
    return tracked.worktreePath
  }

  /** Variante production : les commandes git lourdes vivent dans un Worker et ne figent pas la fenêtre. */
  async beginAsync(
    runId: string,
    agentName: string,
    isMutation: boolean,
    metadata: MetadonneesDeDepart = {}
  ): Promise<string | undefined> {
    const { manager } = this.suivi
    if (!isMutation || !manager.prepareAsync) {
      return this.begin(runId, agentName, isMutation, metadata)
    }
    const { sourceWorkspacePath, sourceBaseSha, resumeExisting, rienDAcquis, ...suivies } = metadata
    const reprise = resumeExisting && !(rienDAcquis && this.jamaisInscrit(runId))
    if (reprise) return this.rouvrirAsync(runId, agentName, suivies)
    const tracked = this.inscrire(runId, agentName, isMutation, suivies)
    try {
      const depart =
        checkpoint(sourceWorkspacePath, sourceBaseSha) ?? (await this.departEnAvance(suivies))
      const context = depart ? { ...(await this.decrire(runId)), ...depart } : undefined
      const prepared = await manager.prepareAsync(runId, context)
      Object.assign(tracked, prepared.context)
      this.mettreAuTravail(tracked, prepared.path)
      const avertissement = avertissementDeDepart(tracked)
      const preparation = await this.jouerPreparation(tracked, prepared, avertissement)
      const detail = [avertissement, preparation].filter(Boolean).join('\n')
      this.suivi.persist(tracked, 'running', 'not-requested', detail || undefined)
      this.suivi.emit()
      return prepared.path
    } catch (error) {
      this.bloquerLeDepart(tracked, error)
      throw error
    }
  }

  /**
   * L'app a été fermée PENDANT la préparation de la copie : celle-ci n'est inscrite qu'une fois prête, et aucun
   * agent n'a démarré. Rouvrir échouait (« copie durable absente ») et perdait la tâche : cinq runs, dont le lot
   * renvoyé en correction dans conv-454 le 2026-12-26.
   */
  private jamaisInscrit(runId: string): boolean {
    const { manager, runs, stateStore } = this.suivi
    if (runs.has(runId) || stateStore?.get(runId)) return false
    // Une copie à moitié posée ne se réutilise pas : ses fichiers manquants passeraient pour des suppressions.
    return !existsSync(manager.describe(runId).worktreePath)
  }

  /** Rouvre LA copie du run, sans jamais en recréer une depuis la base du jour. */
  private rouvrir(runId: string, agentName: string, suivies: MetadonneesSuivies): string {
    const { manager } = this.suivi
    this.claimResume(runId)
    try {
      const tracked = this.resumeCandidate(runId, agentName, suivies)
      this.assertNoActiveResume(tracked, manager.hasActiveProcesses(runId))
      const context = contexteDeReprise(tracked, manager.describe(runId))
      const aValider = contexteAValider(context, tracked)
      this.exigerRepriseAcceptee(runId, manager.validateRecoveryContext(runId, aValider))
      const cwd = manager.acquire(runId, context)
      this.activateResumed(tracked, context, cwd)
      return cwd
    } finally {
      this.resumeClaims.delete(runId)
    }
  }

  private async rouvrirAsync(
    runId: string,
    agentName: string,
    suivies: MetadonneesSuivies
  ): Promise<string> {
    const { manager } = this.suivi
    this.claimResume(runId)
    try {
      const tracked = this.resumeCandidate(runId, agentName, suivies)
      this.assertNoActiveResume(tracked, await this.suivi.processusActifs(runId))
      const context = contexteDeReprise(tracked, await this.decrire(runId))
      const aValider = contexteAValider(context, tracked)
      this.exigerRepriseAcceptee(
        runId,
        manager.validateRecoveryContextAsync
          ? await manager.validateRecoveryContextAsync(runId, aValider)
          : manager.validateRecoveryContext(runId, aValider)
      )
      const prepared = await manager.prepareAsync!(runId, context)
      this.activateResumed(tracked, prepared.context, prepared.path)
      return prepared.path
    } finally {
      this.resumeClaims.delete(runId)
    }
  }

  /** Un lot parti en avance travaille sur le résultat de son prérequis, que la branche n'a pas encore. */
  private async departEnAvance({
    role,
    conversationId
  }: MetadonneesSuivies): Promise<Pick<WorktreeRunContext, 'baseSha' | 'sourceSha'> | undefined> {
    const repo = this.suivi.manager.baseRepo
    // Une commande ou un passage de porte n'est pas le travail du lot : il se pose sur la branche.
    if (role !== 'build' || !repo) return undefined
    const depart = await pointDeDepartEnAvance(conversationId, repo)
    return depart && { baseSha: depart.base, sourceSha: depart.commit }
  }

  private async decrire(runId: string): Promise<WorktreeRunContext> {
    const { manager } = this.suivi
    return manager.describeAsync ? await manager.describeAsync(runId) : manager.describe(runId)
  }

  private inscrire(
    runId: string,
    agentName: string,
    isMutation: boolean,
    suivies: MetadonneesSuivies
  ): RunSuivi {
    const tracked: RunSuivi = {
      runId,
      agentName,
      isMutation,
      startedAtMs: this.suivi.now(),
      state: isMutation ? 'isolated' : 'working',
      files: [],
      ...suivies
    }
    this.suivi.runs.set(runId, tracked)
    return tracked
  }

  private mettreAuTravail(tracked: RunSuivi, worktreePath: string): void {
    tracked.worktreePath = worktreePath
    tracked.worktreeAvailable = true
    tracked.state = 'working'
  }

  private bloquerLeDepart(tracked: RunSuivi, error: unknown): void {
    tracked.state = 'blocked'
    tracked.endedAtMs = this.suivi.now()
    tracked.detail = raisonDeLErreur(error)
    // Le motif se lit dans ce que git a dit : un VERROU tenu par une publication concurrente n'est pas une
    // fusion refusée.
    tracked.attentionReason = motifDeBlocagePublication(tracked.detail)
    // La description peut échouer avant que le contexte durable existe. Enregistrer fabriquerait alors trois
    // chaînes vides et masquerait l'erreur git par « manifeste invalide ».
    if (tracked.worktreePath && tracked.baseBranch && tracked.baseSha) {
      this.suivi.persist(tracked, 'interrupted', 'blocked', tracked.detail)
    }
    this.suivi.emit()
  }

  /**
   * Joue la préparation d'une copie FRAÎCHE d'agent. Pas pour `role: 'command'` : ces copies sont jetables
   * et courtes, une installation à chacune doublerait le coût de chaque vérification. Pas non plus à la
   * reprise d'une copie, déjà préparée. Une préparation qui jette est DITE, jamais propagée : le run démarre
   * quand même.
   */
  private async jouerPreparation(
    tracked: RunSuivi,
    prepared: { context: { workspacePath: string }; path: string },
    avertissement: string
  ): Promise<string | undefined> {
    if (!this.preparerCopie || tracked.role === 'command') return undefined
    const signaler = (texte: string): void => {
      tracked.detail = [avertissement, texte].filter(Boolean).join('\n')
      this.suivi.emit()
    }
    try {
      return await this.preparerCopie(
        { runId: tracked.runId, depot: prepared.context.workspacePath, chemin: prepared.path },
        signaler
      )
    } catch (erreur) {
      return `Préparation de la copie impossible : ${raisonDeLErreur(erreur)}`
    }
  }

  private resumeCandidate(runId: string, agentName: string, suivies: MetadonneesSuivies): RunSuivi {
    const record = this.suivi.stateStore?.get(runId)
    const tracked = this.suivi.runs.get(runId) ?? (record && suiviARouvrir(record))
    if (
      !tracked?.worktreePath ||
      !tracked.baseBranch ||
      !tracked.baseSha ||
      tracked.worktreeAvailable === false
    ) {
      throw new Error(
        `Reprise du worktree impossible pour ${runId} : copie durable absente ou incomplète.`
      )
    }
    // Avant l'inscription : refusé mais inscrit, ce run passait au démarrage pour « né ici » et l'inventaire
    // ne reprenait jamais son envoi coupé.
    this.assertResumePublicationIsOpen(tracked)
    tracked.agentName = agentName
    Object.assign(tracked, suivies)
    this.suivi.runs.set(runId, tracked)
    return tracked
  }

  /** Une seule reprise à la fois : deux agents ne partagent jamais une copie. */
  private claimResume(runId: string): void {
    if (this.resumeClaims.has(runId)) {
      throw new Error(`Reprise du worktree déjà en cours pour ${runId}.`)
    }
    this.resumeClaims.add(runId)
  }

  private assertResumePublicationIsOpen(tracked: RunSuivi): void {
    if (tracked.publication !== 'blocked' && tracked.publication !== 'not-requested') {
      throw new Error(
        `Reprise du worktree refusée pour ${tracked.runId} : publication ${tracked.publication ?? 'inconnue'} déjà engagée.`
      )
    }
  }

  private assertNoActiveResume(tracked: RunSuivi, processusActif: boolean): void {
    if (processusActif) {
      throw new Error(
        `Reprise du worktree refusée pour ${tracked.runId} : processus agent encore actif.`
      )
    }
    // `working` et en attente de processus : celui qu'on attendait vient de finir, l'état est périmé.
    const recoveredProcessJustEnded =
      tracked.state === 'working' && this.suivi.waitingForProcess.has(tracked.runId)
    if (
      tracked.state === 'isolated' ||
      (tracked.state === 'working' && !recoveredProcessJustEnded)
    ) {
      throw new Error(`Reprise du worktree refusée pour ${tracked.runId} : run déjà actif.`)
    }
  }

  /**
   * NE PAS GARDER UNE COPIE QUE LA GARDE CONDAMNE POUR DE BON : refusées à chaque tentative pour la même
   * raison définitive, vingt-et-une copies occupaient le disque pour rien. Elle est rangée, son travail mis
   * à l'abri d'abord. La reprise, elle, est refusée dans tous les cas.
   *
   * « Déjà publiée » garde la forme que `resume-refusal.ts` classe « publication-acquise ». L'état écrit est
   * « published », le verdict de la garde, et non `tracked.publication`.
   */
  private exigerRepriseAcceptee(runId: string, validation: VerdictDeReprise): void {
    if (validation.ok && validation.decision !== 'cleanup-only') return
    if (validation.ok) {
      throw new Error(
        `Reprise du worktree refusée pour ${runId} : publication published déjà engagée.`
      )
    }
    if (validation.definitif) this.suivi.libererLaCopie(runId)
    throw new Error(`Reprise du worktree refusée : ${validation.detail}`)
  }

  private activateResumed(tracked: RunSuivi, context: WorktreeRunContext, cwd: string): void {
    Object.assign(tracked, context)
    this.mettreAuTravail(tracked, cwd)
    tracked.endedAtMs = undefined
    tracked.conflictWith = undefined
    tracked.publishedSha = undefined
    tracked.publicationAgentSha = undefined
    tracked.publicationBaseSha = undefined
    tracked.causalPublicationDeliveredAtMs = undefined
    tracked.attentionReason = undefined
    tracked.detail = undefined
    tracked.recovered = true
    this.suivi.waitingForProcess.delete(tracked.runId)
    this.suivi.waitingForRetry.delete(tracked.runId)
    this.suivi.retryCounts.delete(tracked.runId)
    this.suivi.persist(tracked, 'running', 'not-requested')
    this.suivi.emit()
  }
}
