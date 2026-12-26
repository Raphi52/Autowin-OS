/**
 * LE SUIVI DES RUNS — l'état que se partagent l'acquisition, la finalisation, la récupération et la
 * réconciliation des copies de travail : quels runs existent, lesquels attendent, ce qu'en dit le disque.
 *
 * Ce module ne connaît aucun des quatre autres. Ils dépendent de lui, jamais l'inverse : c'est ce qui
 * évite les références circulaires. Ce qu'il doit déclencher chez eux (relancer les reprises, prévenir
 * l'interface) lui est donné à la construction.
 */
import { existsSync } from 'node:fs'
import { raisonDeLErreur } from '../../shared/raison-de-l-erreur'
import type { WorktreeAgentActivity, WorktreeState } from '../../shared/worktree-activity-model'
import { delaiDeReprise, ESSAIS_MAX } from './delai-de-reprise'
import type { WorktreeManager, WorktreeRunContext } from './worktree-manager'
import {
  accepteConflit,
  type WorktreePublicationState,
  type WorktreeRunRecord,
  type WorktreeRunStateStore,
  type WorktreeRunVerdict
} from './worktree-run-state'

/** Les gestes du gestionnaire de copies dont le coordinateur a besoin ; un double de test en donne le minimum. */
export type CopiesDesRuns = Pick<
  WorktreeManager,
  | 'acquire'
  | 'finalize'
  | 'changedFiles'
  | 'remove'
  | 'listAgentIds'
  | 'markProcess'
  | 'markSpawnIntent'
  | 'confirmSpawn'
  | 'hasActiveProcesses'
  | 'describe'
  | 'validateRecoveryContext'
> &
  Partial<
    Pick<
      WorktreeManager,
      // Le dépôt de base : la fusion y lève un `index.lock` orphelin avant d'entrer (`fusionner`).
      | 'baseRepo'
      // La copie d'un run : son travail s'y lit pour l'entrée groupée.
      | 'pathFor'
      | 'commitDejaReference'
      | 'commitsDejaReferences'
      | 'commitsDejaReferencesAsync'
      | 'travauxNonPublies'
      | 'bureauPeutPorterDuTravail'
      | 'marquerTravailTrie'
      | 'oublierTravailTrie'
      | 'shaTravailTrie'
      | 'apercuTravauxNonPublies'
      | 'patchTravailNonPublie'
      | 'restaurerCopieDepuisSecours'
      | 'restaurerCopieDepuisSecoursAsync'
      // Ranger une copie en PRÉSERVANT son travail.
      | 'preserverEtLiberer'
      | 'preserverEtLibererAsync'
      | 'balayerLesCoquilles'
      | 'reconcileResidues'
      | 'reconcileResiduesAsync'
      | 'cleanupPublished'
      | 'readConflictDiff'
      | 'prepareAsync'
      | 'changedFilesAsync'
      | 'fichiersDuTravailDeLaCopie'
      | 'fichiersDuTravailDeLaCopieAsync'
      | 'finalizeAsync'
      | 'cleanupPublishedAsync'
      | 'acknowledgePublication'
      | 'acknowledgePublicationAsync'
      | 'operationsAreIsolated'
      | 'recoveryInventoryAsync'
      | 'describeAsync'
      | 'describeForLaunch'
      | 'decrireCopieExistante'
      | 'hasActiveProcessesAsync'
      | 'validateRecoveryContextAsync'
      | 'readConflictDiffAsync'
      | 'discardAsync'
      | 'sweepAbandonedAgentCopiesAsync'
      | 'recensementNonPubliesAsync'
      | 'baseDirtyFiles'
      | 'baseDirtyFilesAsync'
      // Copies que le balayage doit garder (point de reprise vivant). Écrit par la réconciliation.
      | 'copiesProtegees'
    >
  >

/** Ce que la garde du gestionnaire vérifie avant de rouvrir ou de publier une copie, et ce qu'elle répond. */
export type ContexteAValider = Parameters<CopiesDesRuns['validateRecoveryContext']>[1]
export type VerdictDeReprise = ReturnType<CopiesDesRuns['validateRecoveryContext']>

export interface RunSuivi {
  runId: string
  agentName: string
  isMutation: boolean
  startedAtMs: number
  endedAtMs?: number
  /**
   * Dernier signe de vie observé, écrit à CHAQUE `persist` : le seul battement dont ce niveau dispose.
   * Sans lui, un run `working` est indistinguable d'un run mort (un run l'a affiché six minutes).
   */
  derniereVieMs?: number
  state: WorktreeState
  files: { path: string; kind: 'add' | 'mod' | 'del' }[]
  conflictWith?: string[]
  conflictFile?: string
  conflictBaseSha?: string
  conflictAgentSha?: string
  publishedSha?: string
  publicationAgentSha?: string
  publicationBaseSha?: string
  causalPublicationDeliveredAtMs?: number
  attentionReason?: WorktreeAgentActivity['attentionReason']
  task?: string
  role?: string
  conversationId?: string
  turnId?: string
  causalWatchPaths?: readonly string[]
  workspacePath?: string
  worktreePath?: string
  worktreeAvailable?: boolean
  baseBranch?: string
  baseSha?: string
  sourceSha?: string
  canonicalBaseRef?: string
  excludedDirtyFiles?: string[]
  excludedDirtyFileCount?: number
  excludedDirtyFilesTruncated?: boolean
  verdict?: WorktreeRunVerdict
  publication?: WorktreePublicationState
  recovered?: boolean
  detail?: string
}

/** Les deux bouts d'une publication : d'où la branche est partie, ce qui y est entré. */
export interface PublicationExacte {
  baseSha: string
  agentSha: string
}

/**
 * Le repli quand le barème ne propose plus rien (tous les runs en attente ont épuisé leurs essais) : une
 * minuterie COURTE plutôt qu'aucune. `waitingForProcess` contient aussi des runs qui attendent la fin
 * d'un processus, pas un réessai : sans réveil, ils resteraient figés.
 */
const DELAI_REPRISE_PLANCHER_MS = 5_000

/**
 * La copie est-elle encore sur disque ? `undefined` quand la question n'a pas de sens (aucun chemin
 * connu) : on ne répond jamais `false` faute d'information, ce serait affirmer une disparition.
 */
export function copiePresente(worktreePath: string | undefined): boolean | undefined {
  if (!worktreePath) return undefined
  try {
    return existsSync(worktreePath)
  } catch {
    // Un disque qui refuse de répondre ne prouve pas une disparition.
    return undefined
  }
}

export function fichiersModifies(chemins: readonly string[]): RunSuivi['files'] {
  return chemins.map((path) => ({ path, kind: 'mod' as const }))
}

/** Plus aucune reprise automatique pour ce run : son budget d'essais est dépensé, et c'est noté. */
export function reprisesEpuisees(record: WorktreeRunRecord | undefined): boolean {
  return record?.attentionReason === 'retry-exhausted' && (record.retryCount ?? 0) >= ESSAIS_MAX
}

/** Qui a demandé ce run, tel que son manifeste le garde. */
export function origineConnue(
  record: WorktreeRunRecord | undefined
): Pick<RunSuivi, 'task' | 'role' | 'conversationId' | 'turnId' | 'causalWatchPaths'> {
  return {
    task: record?.task,
    role: record?.role,
    conversationId: record?.conversationId,
    turnId: record?.turnId,
    causalWatchPaths: record?.causalWatchPaths
  }
}

/** Ce qu'on sait de la copie : le manifeste d'abord, à défaut ce que git a décrit de la copie orpheline. */
export function copieConnue(
  record: WorktreeRunRecord | undefined,
  orpheline?: WorktreeRunContext
): Partial<RunSuivi> {
  return {
    worktreePath: record?.worktreePath ?? orpheline?.worktreePath,
    worktreeAvailable: record?.worktreeAvailable,
    baseBranch: record?.baseBranch ?? orpheline?.baseBranch,
    baseSha: record?.baseSha ?? orpheline?.baseSha,
    sourceSha: record?.sourceSha ?? orpheline?.sourceSha,
    canonicalBaseRef: record?.canonicalBaseRef ?? orpheline?.canonicalBaseRef,
    excludedDirtyFiles: record?.excludedDirtyFiles ?? orpheline?.excludedDirtyFiles,
    excludedDirtyFileCount: record?.excludedDirtyFileCount ?? orpheline?.excludedDirtyFileCount,
    excludedDirtyFilesTruncated:
      record?.excludedDirtyFilesTruncated ?? orpheline?.excludedDirtyFilesTruncated
  }
}

/** Où en était la publication à la dernière écriture du manifeste. */
function publicationConnue(record: WorktreeRunRecord | undefined): Partial<RunSuivi> {
  return {
    conflictBaseSha: record?.conflictBaseSha,
    conflictAgentSha: record?.conflictAgentSha,
    publishedSha: record?.publishedSha,
    publicationAgentSha: record?.publicationAgentSha,
    publicationBaseSha: record?.publicationBaseSha,
    causalPublicationDeliveredAtMs: record?.causalPublicationDeliveredAtMs,
    attentionReason: record?.attentionReason as RunSuivi['attentionReason'],
    verdict: record?.verdict,
    publication: record?.publication,
    detail: record?.detail
  }
}

/**
 * L'état suivi d'un run RÉCUPÉRÉ après redémarrage, rebâti depuis son manifeste, ou depuis ce que git décrit
 * d'une copie qui n'en a pas.
 */
export function suiviRecupere(
  runId: string,
  record: WorktreeRunRecord | undefined,
  constat: { maintenant: number; files: RunSuivi['files']; contexte?: WorktreeRunContext }
): RunSuivi {
  return {
    runId,
    agentName: record?.agentName ?? 'Agent récupéré',
    isMutation: true,
    startedAtMs: record?.createdAtMs ?? constat.maintenant,
    state: 'working',
    files: constat.files,
    workspacePath: constat.contexte?.workspacePath,
    ...origineConnue(record),
    ...copieConnue(record, constat.contexte),
    ...publicationConnue(record),
    recovered: true
  }
}

/** Les champs qui disent quelque chose : ni absent, ni texte vide, ni liste vide. `0` et `false` restent. */
function renseignes<T extends object>(champs: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(champs).filter(
      ([, valeur]) =>
        valeur !== undefined &&
        valeur !== null &&
        valeur !== '' &&
        !(Array.isArray(valeur) && valeur.length === 0)
    )
  ) as Partial<T>
}

/** Le manifeste durable d'un run. Un champ que le suivi ignore garde sa dernière valeur connue. */
export function manifesteDuSuivi(
  tracked: RunSuivi,
  previous: WorktreeRunRecord | undefined,
  entree: {
    verdict: WorktreeRunVerdict
    publication: WorktreePublicationState
    retryCount: number
    maintenant: number
  }
): WorktreeRunRecord {
  return {
    version: 1,
    repoId: previous?.repoId ?? '',
    runId: tracked.runId,
    agentName: tracked.agentName,
    worktreePath: tracked.worktreePath ?? previous?.worktreePath ?? '',
    baseBranch: tracked.baseBranch ?? previous?.baseBranch ?? '',
    baseSha: tracked.baseSha ?? previous?.baseSha ?? '',
    ...renseignes({
      role: tracked.role,
      task: tracked.task,
      conversationId: tracked.conversationId,
      turnId: tracked.turnId,
      causalWatchPaths: tracked.causalWatchPaths && [...tracked.causalWatchPaths],
      worktreeAvailable: tracked.worktreeAvailable ?? previous?.worktreeAvailable,
      sourceSha: tracked.sourceSha ?? previous?.sourceSha,
      canonicalBaseRef: tracked.canonicalBaseRef ?? previous?.canonicalBaseRef,
      excludedDirtyFiles: tracked.excludedDirtyFiles ?? previous?.excludedDirtyFiles,
      excludedDirtyFileCount: tracked.excludedDirtyFileCount ?? previous?.excludedDirtyFileCount,
      excludedDirtyFilesTruncated:
        tracked.excludedDirtyFilesTruncated ?? previous?.excludedDirtyFilesTruncated,
      conflictFile: tracked.conflictFile,
      conflictBaseSha: tracked.conflictBaseSha,
      conflictAgentSha: tracked.conflictAgentSha,
      publishedSha: tracked.publishedSha,
      publicationAgentSha: tracked.publicationAgentSha,
      publicationBaseSha: tracked.publicationBaseSha,
      causalPublicationDeliveredAtMs: tracked.causalPublicationDeliveredAtMs,
      attentionReason: tracked.attentionReason,
      detail: tracked.detail
    }),
    verdict: entree.verdict,
    publication: entree.publication,
    files: tracked.files,
    retryCount: entree.retryCount,
    createdAtMs: previous?.createdAtMs ?? tracked.startedAtMs,
    updatedAtMs: entree.maintenant
  }
}

export class SuiviDesRuns {
  readonly manager: CopiesDesRuns
  readonly stateStore?: WorktreeRunStateStore
  readonly now: () => number
  /** Pousse l'activité courante vers l'interface. */
  readonly emit: () => void
  readonly runs = new Map<string, RunSuivi>()
  readonly waitingForProcess = new Set<string>()
  readonly waitingForRetry = new Set<string>()
  readonly retryCounts = new Map<string, number>()
  private readonly reprendreLesAttentes: () => void
  private recoveryTimer?: ReturnType<typeof setTimeout>

  constructor(deps: {
    manager: CopiesDesRuns
    stateStore?: WorktreeRunStateStore
    now: () => number
    emit: () => void
    /** Joué par la minuterie de reprise, quand au moins un run attend. */
    reprendreLesAttentes: () => void
  }) {
    this.manager = deps.manager
    this.stateStore = deps.stateStore
    this.now = deps.now
    this.emit = deps.emit
    this.reprendreLesAttentes = deps.reprendreLesAttentes
  }

  persist(
    tracked: RunSuivi,
    verdict: WorktreeRunVerdict,
    publication: WorktreePublicationState,
    detail?: string
  ): void {
    tracked.verdict = verdict
    tracked.publication = publication
    tracked.detail = detail
    // Une reprise peut passer directement du conflit à la préparation de la fusion.
    // Seules les références de publication restent utiles une fois le blocage levé.
    if (!accepteConflit(verdict, publication)) {
      tracked.conflictFile = undefined
      tracked.conflictBaseSha = undefined
      tracked.conflictAgentSha = undefined
    }
    // BATTEMENT, posé avant le retour anticipé : sinon un run sans copie n'en aurait jamais.
    tracked.derniereVieMs = this.now()
    if (!this.stateStore || !tracked.isMutation) return
    // Le store remplace toujours l'identité du dépôt par celle de son espace lors d'un `save` local.
    this.stateStore.save(
      manifesteDuSuivi(tracked, this.stateStore.dernierConnu(tracked.runId), {
        verdict,
        publication,
        retryCount: this.retryCounts.get(tracked.runId) ?? 0,
        maintenant: this.now()
      })
    )
  }

  async processusActifs(runId: string): Promise<boolean> {
    return this.manager.hasActiveProcessesAsync
      ? await this.manager.hasActiveProcessesAsync(runId)
      : this.manager.hasActiveProcesses(runId)
  }

  changedFiles(runId: string): RunSuivi['files'] {
    try {
      return fichiersModifies(this.manager.changedFiles(runId))
    } catch {
      return []
    }
  }

  async changedFilesAsync(runId: string): Promise<RunSuivi['files']> {
    try {
      return fichiersModifies(
        this.manager.changedFilesAsync
          ? await this.manager.changedFilesAsync(runId)
          : this.manager.changedFiles(runId)
      )
    } catch {
      return []
    }
  }

  /**
   * Range la copie d'un run, en mettant son travail à l'abri d'abord : `preserverEtLiberer` pose le
   * travail sur `autowin/recovery/<id>`, et garde la copie si cette mise à l'abri échoue.
   *
   * Muet en cas d'échec À DESSEIN : ranger le disque ne doit jamais faire échouer la publication ou la
   * reprise qu'on est en train de conclure. Une copie non libérée reste visible dans le Hub.
   */
  async libererLaCopieAsync(runId: string): Promise<void> {
    if (!this.manager.preserverEtLibererAsync) return this.libererLaCopie(runId)
    try {
      await this.manager.preserverEtLibererAsync(runId)
    } catch (error) {
      this.recordRecoveryFailure(error)
    }
  }

  libererLaCopie(runId: string): void {
    try {
      this.manager.preserverEtLiberer?.(runId)
    } catch (error) {
      this.recordRecoveryFailure(error)
    }
  }

  /**
   * Remet sur le disque une copie rangée, depuis sa branche de secours, avant de la publier ou de
   * l'arbitrer. Si la restauration échoue, la suite échouera proprement, comme sans elle.
   *
   * On INTERROGE le disque : `worktreeAvailable` n'est calculé qu'à l'affichage et vaut `undefined` ici.
   */
  async restaurerSiDisparue(tracked: RunSuivi): Promise<void> {
    if (copiePresente(tracked.worktreePath)) return
    if (this.manager.restaurerCopieDepuisSecoursAsync) {
      await this.manager.restaurerCopieDepuisSecoursAsync(tracked.runId)
    } else {
      this.manager.restaurerCopieDepuisSecours?.(tracked.runId)
    }
  }

  /** Un échec de récupération se voit dans la liste des copies, au lieu de se perdre dans un journal. */
  recordRecoveryFailure(error: unknown): void {
    const timestamp = this.now()
    this.runs.set('recovery-inventory', {
      runId: 'recovery-inventory',
      agentName: 'Récupération Git',
      isMutation: true,
      startedAtMs: timestamp,
      endedAtMs: timestamp,
      state: 'blocked',
      files: [],
      attentionReason: 'merge-failed',
      verdict: 'unknown',
      publication: 'blocked',
      recovered: true,
      detail: raisonDeLErreur(error)
    })
    this.emit()
  }

  /**
   * Arme l'unique minuterie de reprise, partagée par tous les runs en attente.
   *
   * L'attente CROÎT avec le nombre d'essais déjà faits, et suit le MOINS avancé d'entre eux : sinon un
   * run patient (30 min) retarderait un run tout frais qui n'a besoin que de cinq secondes.
   */
  scheduleRecoveryRetry(): void {
    const enAttente = [...this.waitingForRetry, ...this.waitingForProcess]
    if (enAttente.length === 0 || this.recoveryTimer) return
    const essaisDuMoinsAvance = Math.min(
      ...enAttente.map((runId) => this.retryCounts.get(runId) ?? 0)
    )
    this.recoveryTimer = setTimeout(
      () => {
        this.recoveryTimer = undefined
        this.reprendreLesAttentes()
      },
      delaiDeReprise(essaisDuMoinsAvance) ?? DELAI_REPRISE_PLANCHER_MS
    )
    this.recoveryTimer.unref?.()
  }
}
