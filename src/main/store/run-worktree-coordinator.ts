import { join } from 'node:path'
import type {
  WorktreeAgentActivity,
  WorktreeConflictDiffResult,
  WorktreeConflictResolutionChoice,
  WorktreeConflictResolutionResult
} from '../../shared/worktree-activity-model'
import { ensureAutowinAppData } from '../app/app-data'
import { pendantOperation } from '../gel/gel-main'
import {
  clorePointDeRepriseJete,
  pointsDeRepriseVivantsHorsFil,
  pointsDeRepriseVivantsSur
} from '../runs/orchestration-state'
import type { ControleDeLaFusionDuRun } from './controle-de-la-fusion-du-run'
import {
  detailApresLesReprises,
  INTERVALLE_BALAYAGE_MS,
  plusDeRepriseAutomatique
} from './repechage-automatique'
import {
  AcquisitionDesCopies,
  type MetadonneesDeDepart,
  type PreparerCopie
} from './run-worktree-acquisition'
import {
  FinalisationDesRuns,
  type OptionsDeFin,
  type PublicationRecuperee,
  type RefusDIntegration
} from './run-worktree-finalisation'
import { RecensementDesTravaux, type TravailNonPublie } from './run-worktree-recensement'
import {
  reglerLeConflit,
  rendreUnReglementInterrompu,
  type DemandeDeReglement,
  type IssueDuReglement
} from './reglement-de-conflit'
import {
  corrigerLeRouge,
  type DemandeDeCorrection,
  type IssueDeLaCorrection
} from './rouge-a-la-fusion'
import { ReconciliationDesCopies } from './run-worktree-reconciliation'
import { RecuperationDesRuns } from './run-worktree-recuperation'
import {
  copiePresente,
  SuiviDesRuns,
  type CopiesDesRuns,
  type RunSuivi
} from './run-worktree-suivi'
import type { FinalizeResult } from './worktree-manager'
import type { WorktreeRunRecord, WorktreeRunStateStore } from './worktree-run-state'

export { DETAIL_RUN_SUSPENDU } from './run-worktree-finalisation'

/**
 * Coordinateur worktree AU NIVEAU RUN (le "flip live" du volet B).
 *
 * L'orchestrateur appelle `begin(runId, agentName, isMutation)` avant d'exécuter un run et
 * `endAsync(runId)` après. Le coordinateur :
 *  - donne à un run de MUTATION une copie isolée (worktree) → cwd renvoyé par begin ;
 *  - à la fin, fusionne AUTOMATIQUEMENT (full-auto) ou, en cas de conflit, ne fusionne pas et
 *    conserve la copie (garde-fou) ;
 *  - tient à jour la liste d'ACTIVITÉ (WorktreeAgentActivity) consommée par le cockpit UI.
 *
 * Un run NON-mutation (lecture/cadrage) ne prend pas de copie : begin renvoie undefined → l'appelant
 * retombe sur son workspace de base (comportement historique, zéro effet de bord).
 *
 * Cette classe est la PORTE : elle assemble et délègue. Chaque responsabilité a son module —
 * `run-worktree-acquisition.ts` (donner ou rouvrir une copie), `run-worktree-finalisation.ts` (publier ou
 * retenir), `run-worktree-recuperation.ts` (reprendre après un incident), `run-worktree-reconciliation.ts`
 * (rebâtir l'état au démarrage), `run-worktree-recensement.ts` (travaux non publiés). Tous partagent
 * `run-worktree-suivi.ts`, et aucun n'importe ce fichier.
 *
 * `nowFn` est injectable (tests) ; défaut = Date.now.
 */
export interface RunWorktreeCoordinatorDeps {
  manager: CopiesDesRuns
  /**
   * Runs dont le point de reprise (checkpoint d'orchestration) existe encore : leur copie ne part pas
   * au balayage, même propre et inactive. Par défaut, lu dans le dossier `run-state` de l'application,
   * le même que la reprise au réveil ; un test injecte le sien.
   */
  pointsDeRepriseVivants?: () => ReadonlySet<string>
  /** Dossier où lire les points de reprise quand `pointsDeRepriseVivants` est absent ; un test le place ailleurs. */
  racinePointsDeReprise?: string
  stateStore?: WorktreeRunStateStore
  nowFn?: () => number
  /** Appelé à chaque changement d'activité → l'app pousse vers le renderer (IPC). */
  onActivity?: (activity: WorktreeAgentActivity[]) => void
  /**
   * PREVENIR quand un travail est ABANDONNE apres epuisement des reprises.
   *
   * Verifie le 2026-08-23 : aucune notification n'existait dans toute l'application. Un travail
   * fini pouvait donc mourir en silence, et trois l'ont fait le meme jour. Le seuil est
   * DELIBERE -- l'abandon, jamais un refus ordinaire : les traces comptent 1649 refus, et en
   * notifier une fraction noierait le signal.
   */
  onAbandon?: (info: { runId: string; tache?: string; raison?: string }) => void
  /**
   * PRÉPARER une copie d'agent FRAÎCHE (2026-09-28, `scripts-copie-main.ts`) : fichiers locaux et
   * script déclarés dans `.autowin/scripts.json` du dépôt. Joué ICI, sur le fil principal en
   * asynchrone, et non dans le Worker git : son délai (~34 s par opération) couperait un `npm ci`.
   * Rend une phrase pour la trace, ou `undefined` quand rien n'est déclaré. Ne bloque jamais le run.
   */
  preparerCopie?: PreparerCopie
  /**
   * Un refus d'integration vient de se produire. Emis a CHAQUE tentative, y compris les reessais :
   * le consommateur distingue incidents (agentId distincts) et churn (evenements). Existe parce que
   * RIEN ne comptait ces refus — cadrage du 2026-08-22, trois instruments essayes, trois invalides.
   */
  onRefusIntegration?: (refus: RefusDIntegration) => void
  /** Publication reprise après redémarrage, quand le callback mémoire du run n'existe plus. */
  onRecoveredPublication?: (publication: PublicationRecuperee) => void | Promise<void>
  /** Contrôle de l'arbre fusionné avant d'entrer dans la base (`controle-de-la-fusion-du-run.ts`). */
  controlerLaFusion?: ControleDeLaFusionDuRun
  /**
   * Reporte la réconciliation des copies existantes jusqu'à la résolution de cette promesse, au lieu
   * de la faire SYNCHRONEMENT dans le constructeur. Absente = comportement inchangé.
   *
   * Pourquoi une option et non un défaut : la réconciliation synchrone est un contrat OBSERVÉ —
   * plusieurs tests construisent ce coordinateur et lisent immédiatement l'état réconcilié. Les
   * basculer en asynchrone reviendrait à réécrire leurs attentes pour accommoder un correctif, ce qui
   * affaiblirait la couverture au lieu de l'adapter.
   *
   * En production le report est vital : ce coordinateur naît de `new AutowinOS()`, au premier niveau
   * du module principal, et la réconciliation énumère synchroniquement les copies git sur disque.
   *
   * Une PROMESSE et non un délai, parce que le délai a été essayé et mesuré : reporté de 1 500 ms, le
   * travail synchrone occupait le fil principal juste avant la micro-tâche de `app.whenReady`, qui
   * arrivait alors à 26 047 ms. Le blocage avait été déplacé, pas supprimé. Voir `startup-gate.ts`.
   */
  deferRecoveryUntil?: Promise<unknown>
  /**
   * Aucune récupération : instance de TEST isolée (`--isolated-test-instance`). Elle a son propre
   * dossier de données mais partage le `.git` du vrai dépôt : sa récupération y adoptait les branches
   * `autowin/recovery/*`, et le balayage rejouait `git worktree add` sur le VRAI dépôt, sans aucun
   * clic. Vécu le 29/10 (`lot5nav`) et le 30/10 (`sonde-fondu-conv-1322`).
   */
  sansRecuperation?: boolean
  /**
   * Surveille les références git du dépôt et appelle `siChange` quand elles bougent ; rend la
   * fonction qui arrête la surveillance (`surveillance-references-git.ts`).
   *
   * Sans elle, la liste des travaux non publiés ne se refait que sur NOS gestes (fin de run,
   * publication, tri) : une référence supprimée ou créée en ligne de commande y restait figée
   * jusqu'au redémarrage — constaté le 2026-10-19 après un /salvage. Absente = ce
   * comportement d'avant, gardé pour les tests qui n'ont pas de dépôt.
   */
  surveillerReferences?: (siChange: () => void) => (() => void) | undefined
}

export class RunWorktreeCoordinator {
  private readonly manager: CopiesDesRuns
  private readonly suivi: SuiviDesRuns
  private readonly runs: ReadonlyMap<string, RunSuivi>
  private readonly recensement: RecensementDesTravaux
  private readonly acquisition: AcquisitionDesCopies
  private readonly finalisation: FinalisationDesRuns
  private readonly recuperation: RecuperationDesRuns
  private readonly reconciliation: ReconciliationDesCopies
  /** Les essais du seul balayage automatique (`RecuperationDesRuns`), comptés pour la session. */
  private readonly essaisAutomatiques = new Map<string, number>()
  private arreterSurveillance?: () => void
  private balayageTimer?: ReturnType<typeof setInterval>

  constructor(deps: RunWorktreeCoordinatorDeps) {
    const now = deps.nowFn ?? Date.now
    const emit = (): void => deps.onActivity?.(this.activity())
    const racinePoints = (): string =>
      deps.racinePointsDeReprise ?? join(ensureAutowinAppData(), 'run-state')

    this.manager = deps.manager
    this.suivi = new SuiviDesRuns({
      manager: deps.manager,
      stateStore: deps.stateStore,
      now,
      emit,
      reprendreLesAttentes: () => this.recuperation.reprendreLesAttentes()
    })
    this.runs = this.suivi.runs
    this.recensement = new RecensementDesTravaux(deps.manager, this.runs, emit)
    this.acquisition = new AcquisitionDesCopies(this.suivi, deps.preparerCopie)
    this.finalisation = new FinalisationDesRuns(this.suivi, this.recensement, {
      onRefusIntegration: deps.onRefusIntegration,
      onRecoveredPublication: deps.onRecoveredPublication,
      // Même racine que la lecture : on ne ferme jamais un point de reprise qu'on n'a pas lu.
      fermerLePointDeRepriseJete: (runId) => clorePointDeRepriseJete(racinePoints(), runId, now()),
      controlerLaFusion: deps.controlerLaFusion
    })
    this.recuperation = new RecuperationDesRuns(this.suivi, this.finalisation, {
      retryRun: (runId) => this.retryRunAsync(runId),
      essaisAutomatiques: this.essaisAutomatiques,
      baseDirtyFiles: () => this.baseDirtyFilesAsync()
    })
    this.reconciliation = new ReconciliationDesCopies(
      this.suivi,
      this.finalisation,
      this.recuperation,
      {
        pointsDeRepriseVivants:
          deps.pointsDeRepriseVivants ??
          (() => pointsDeRepriseVivantsSur(racinePoints(), Date.now())),
        pointsDeRepriseVivantsHorsFil: async () =>
          deps.pointsDeRepriseVivants?.() ??
          (await pointsDeRepriseVivantsHorsFil(racinePoints(), Date.now())),
        onAbandon: deps.onAbandon
      }
    )

    this.arreterSurveillance = deps.surveillerReferences?.(() => this.referencesGitChangees())
    // Le balayage ET le recensement partent d'ici : couper un seul laisserait l'autre agir.
    if (deps.sansRecuperation) return
    // ARMER LE FILET DÈS LA CONSTRUCTION : le cas observé est « l'application démarre et quatorze travaux
    // dorment déjà », où aucun événement ne viendrait déclencher un repêchage.
    this.demarrerLeBalayageAutomatique()
    this.reconciliation.demarrer(deps.deferRecoveryUntil)
  }

  /** Démarre un run. Renvoie le dossier isolé (modification) ou `undefined` (aucune copie : la base). */
  begin(
    runId: string,
    agentName: string,
    isMutation: boolean,
    metadata: MetadonneesDeDepart = {}
  ): string | undefined {
    return this.acquisition.begin(runId, agentName, isMutation, metadata)
  }

  /** Variante production : les commandes git lourdes vivent dans un Worker et ne figent pas la fenêtre. */
  async beginAsync(
    runId: string,
    agentName: string,
    isMutation: boolean,
    metadata: MetadonneesDeDepart = {}
  ): Promise<string | undefined> {
    const copie = await this.acquisition.beginAsync(runId, agentName, isMutation, metadata)
    const { baseRepo } = this.manager
    if (metadata.resumeExisting && copie && baseRepo)
      await rendreUnReglementInterrompu(baseRepo, copie, runId)
    return copie
  }

  /**
   * Avant la fin d'un travail validé : pose la branche principale dans SA copie et fait régler les
   * zones en conflit. Hors de la file des entrées : les autres travaux entrent pendant ce temps.
   */
  async reglerLeConflit(runId: string, demande: DemandeDeReglement): Promise<IssueDuReglement> {
    const { baseRepo } = this.manager
    const copie = this.runs.get(runId)?.worktreePath
    if (!baseRepo || !copie) return { etat: 'sans-conflit' }
    return reglerLeConflit({ ...demande, repo: baseRepo, copie, runId })
  }

  /** Un contrôle d'entrée rouge : réunit la branche à la copie et rappelle l'agent qui l'a écrite. */
  async corrigerLeRouge(runId: string, demande: DemandeDeCorrection): Promise<IssueDeLaCorrection> {
    const { baseRepo } = this.manager
    const copie = this.runs.get(runId)?.worktreePath
    if (!baseRepo || !copie) return { etat: 'refuse', motif: 'le travail n’a pas de copie' }
    return corrigerLeRouge({ ...demande, repo: baseRepo, copie, runId })
  }

  /** Termine un run : publie, ou retient son travail (`merge: false`). Sans effet si le run est inconnu. */
  async endAsync(runId: string, options: OptionsDeFin = {}): Promise<FinalizeResult | undefined> {
    return this.finalisation.endAsync(runId, options)
  }

  /** Lie la durée de vie réelle du CLI à la copie, y compris entre deux processus Autowin. */
  process(runId: string, pid: number, active: boolean): void {
    this.manager.markProcess(runId, pid, active)
  }

  spawnIntent(runId: string, token: string, active: boolean): void {
    this.manager.markSpawnIntent(runId, token, active)
  }

  spawned(runId: string, token: string, pid: number): void {
    this.manager.confirmSpawn(runId, token, pid)
  }

  /** Rejouable par la minuterie et les tests : reprend uniquement les copies dont le CLI est terminé. */
  async retryRecoveryAsync(): Promise<void> {
    await this.recuperation.retryRecoveryAsync()
  }

  /** Le bouton « Reprendre » : remet un seul travail refusé en route. `undefined` = rien à reprendre. */
  async retryRunAsync(runId: string): Promise<WorktreeAgentActivity | undefined> {
    return (await this.recuperation.retryRunAsync(runId)) ? this.activiteDe(runId) : undefined
  }

  /**
   * Pré-vol LECTURE SEULE relayé à la base : fichiers non enregistrés de l'utilisateur. Un gestionnaire qui
   * ne l'expose pas (doubles de test au contrat minimal) rend une liste vide : pas de refus inventé.
   */
  baseDirtyFiles(): readonly string[] {
    return this.manager.baseDirtyFiles?.() ?? []
  }

  /** Même pré-vol, sans tenir la boucle (balayage de fond). `undefined` = base illisible. */
  async baseDirtyFilesAsync(): Promise<ReadonlySet<string> | undefined> {
    const fichiers = this.manager.baseDirtyFilesAsync
      ? await this.manager.baseDirtyFilesAsync()
      : this.baseDirtyFiles()
    return fichiers === undefined ? undefined : new Set(fichiers)
  }

  /** Les références git ont bougé, par l'application ou à la main : le relevé des travaux se refait. */
  referencesGitChangees(): void {
    this.recensement.referencesGitChangees()
  }

  /** Arrête la surveillance des références : fermeture, ou test qui ne veut pas de veilleur vivant. */
  arreterLaSurveillanceDesReferences(): void {
    this.arreterSurveillance?.()
    this.arreterSurveillance = undefined
  }

  invaliderRecensement(): void {
    this.recensement.invalider()
  }

  marquerTravailTrie(agentId: string): boolean {
    return this.recensement.marquerTrie(agentId)
  }

  oublierTravailTrie(agentId: string): boolean {
    return this.recensement.oublierTrie(agentId)
  }

  /** Le SHA marqué TRIÉ pour ce travail, ou `undefined`. */
  shaTravailTrie(agentId: string): string | undefined {
    return this.manager.shaTravailTrie?.(agentId)
  }

  /** La liste bornée et gardée en mémoire, pour les chemins CHAUDS (`get_state`, injection de prompt). */
  travauxNonPubliesBornes(): Array<{ agentId: string; date: string; fichiers: string[] }> {
    return this.recensement.bornes()
  }

  /**
   * Cette copie PRÉCISE peut-elle porter du travail ? Coût borné à UNE copie, là où le recensement complet
   * coûte une commande par branche. Faute de réponse, `true` : on ne saute JAMAIS le recensement sur une
   * ignorance.
   */
  bureauPeutPorterDuTravail(agentId: string): boolean {
    return this.manager.bureauPeutPorterDuTravail?.(agentId) ?? true
  }

  travauxNonPublies(): TravailNonPublie[] {
    return this.recensement.tous()
  }

  async travauxNonPubliesAsync(): Promise<TravailNonPublie[]> {
    return this.recensement.tousAsync()
  }

  /** Le patch d'un travail non publié, pour le lire avant d'en décider. */
  patchTravailNonPublie(agentId: string): { patch: string; tronque: boolean } {
    return this.manager.patchTravailNonPublie?.(agentId) ?? { patch: '', tronque: false }
  }

  /**
   * Fichiers changés dans la copie du run, mesurés MAINTENANT (contrat `RunWorktrees`, orchestrator.ts).
   * Sans le `try/catch` de `changedFilesAsync` : une erreur doit remonter, car l'appelant en déduit
   * qu'une copie n'a rien produit, et un « [] » par défaut ouvrirait cette porte à tort.
   *
   * La mesure compte aussi le travail DÉJÀ COMMITÉ dans la copie : `git status` seul l'ignorait, et
   * run-bc699a65bae7-1 (2026-10-22) — 35 fichiers commités par l'agent, fusion refusée
   * `base-dirty` — a été déclaré intégré, sans que la cause atteigne le RUN.md. Les deux voies de
   * repli ne servent qu'un gestionnaire qui ne connaît pas encore cette mesure.
   */
  async fichiersChangesDeLaCopie(runId: string): Promise<readonly string[]> {
    if (this.manager.fichiersDuTravailDeLaCopieAsync) {
      return await this.manager.fichiersDuTravailDeLaCopieAsync(runId)
    }
    if (this.manager.fichiersDuTravailDeLaCopie) {
      return this.manager.fichiersDuTravailDeLaCopie(runId)
    }
    return this.manager.changedFilesAsync
      ? await this.manager.changedFilesAsync(runId)
      : this.manager.changedFiles(runId)
  }

  /** Activité courante, prête pour le cockpit. */
  activity(): WorktreeAgentActivity[] {
    // UNE seule interrogation git pour tout le lot, pas une par entree : la question est posee a
    // chaque affichage, elle doit rester gratuite.
    const { ids: nonPublies, apercu } = this.recensement.lire()
    return [...this.runs.values()].map((t) => ({
      agentId: t.runId,
      agentName: t.agentName,
      state: t.state,
      files: t.files,
      startedAtMs: t.startedAtMs,
      conversationId: t.conversationId,
      turnId: t.turnId,
      endedAtMs: t.endedAtMs,
      conflictWith: t.conflictWith,
      conflictFile: t.conflictFile,
      attentionReason: t.attentionReason,
      task: t.task,
      role: t.role,
      workspacePath: t.workspacePath,
      worktreePath: t.worktreePath,
      /*
       * DIRE si la copie est encore la, au lieu de laisser `undefined` -- « on n'a jamais regarde ».
       * Ce champ n'etait ecrit qu'a `true`, sur les chemins heureux : rien ne le mettait jamais a
       * `false`. Mesure sur l'app le 2026-08-23 : 21 des 22 entrees « bloquees » le portaient a
       * `undefined`, donc rien ne distinguait une copie presente d'une copie balayee depuis deux
       * jours -- et l'app annoncait 26 worktrees pour 4 dossiers reels.
       *
       * On NE SUPPRIME rien : ni la branche de secours (elle porte peut-etre du travail), ni
       * l'entree (elle reste l'adresse d'une reprise). On repond juste honnetement a la question.
       * Un `true` date de la creation de la copie, que le balayage retire ensuite : le disque le corrige.
       * Un `false` pose par le flux normal reste.
       */
      worktreeAvailable:
        t.worktreeAvailable === false
          ? false
          : (copiePresente(t.worktreePath) ?? t.worktreeAvailable),
      travailNonPublie: nonPublies.has(t.runId) || undefined,
      fichiersNonPublies: apercu.get(t.runId)?.fichiers,
      dateNonPublie: apercu.get(t.runId)?.date,
      baseBranch: t.baseBranch,
      baseSha: t.baseSha,
      sourceSha: t.sourceSha,
      canonicalBaseRef: t.canonicalBaseRef,
      excludedDirtyFiles: t.excludedDirtyFiles,
      excludedDirtyFileCount: t.excludedDirtyFileCount,
      excludedDirtyFilesTruncated: t.excludedDirtyFilesTruncated,
      publishedSha: t.publishedSha,
      verdict: t.verdict,
      publication: t.publication,
      recovered: t.recovered,
      detail: detailApresLesReprises(t, this.essaisAutomatiques.get(t.runId) ?? 0),
      plusDeReprise:
        plusDeRepriseAutomatique(t, this.essaisAutomatiques.get(t.runId) ?? 0) || undefined,
      retryCount: this.suivi.retryCounts.get(t.runId)
    }))
  }

  /**
   * Issues des runs TERMINÉS, lues sur disque et non dans la mémoire du coordinateur.
   *
   * `this.runs` n'est peuplé qu'après la réconciliation, elle-même reportée jusqu'à l'affichage en
   * production. Au chargement des conversations — bien avant — seul l'état persisté répond.
   */
  runRecords(): WorktreeRunRecord[] {
    return this.suivi.stateStore?.list() ?? []
  }

  /**
   * Copies isolées laissées par un run INTERROMPU (l'app est morte pendant son travail).
   *
   * Le redémarrage marque déjà ces runs `interrupted`, mais rien ne permettait de les RETROUVER :
   * elles restaient noyées dans l'activité générale, donc invisibles et jamais nettoyées. On les
   * énumère ici — et seulement ça. Supprimer serait irréversible alors que le travail de l'agent
   * est récupérable : le nettoyage reste une décision humaine, prise sur cette liste.
   */
  interruptedWorktrees(): Array<{
    runId: string
    worktreePath?: string
    task?: string
    conversationId?: string
  }> {
    return [...this.runs.values()]
      .filter((tracked) => tracked.isMutation && tracked.verdict === 'interrupted')
      .map((tracked) => ({
        runId: tracked.runId,
        ...(tracked.worktreePath ? { worktreePath: tracked.worktreePath } : {}),
        ...(tracked.task ? { task: tracked.task } : {}),
        ...(tracked.conversationId ? { conversationId: tracked.conversationId } : {})
      }))
  }

  conflictDiff(agentId: string): WorktreeConflictDiffResult {
    const conflit = this.conflitOuvert(agentId)
    return conflit && this.manager.readConflictDiff
      ? this.manager.readConflictDiff(agentId, conflit)
      : { available: false, reason: 'not-conflict' }
  }

  async conflictDiffAsync(agentId: string): Promise<WorktreeConflictDiffResult> {
    const conflit = this.conflitOuvert(agentId)
    return conflit && this.manager.readConflictDiffAsync
      ? this.manager.readConflictDiffAsync(agentId, conflit)
      : { available: false, reason: 'not-conflict' }
  }

  /** Tranche un conflit sur décision HUMAINE, en rejouant l'intégration protégée. */
  async resolveConflictAsync(
    runId: string,
    choice: WorktreeConflictResolutionChoice
  ): Promise<WorktreeConflictResolutionResult> {
    return this.finalisation.resolveConflictAsync(runId, choice)
  }

  /** Jette un travail RETENU vert, et lui seul. */
  async discardHeldAsync(runId: string): Promise<boolean> {
    return this.finalisation.discardHeldAsync(runId)
  }

  /** Libère UNE copie en PRÉSERVANT son travail : la voie sûre, exposée à l'interface. */
  preserverEtLiberer(agentId: string): { outcome: string; branche?: string; detail?: string } {
    return this.finalisation.preserverEtLiberer(agentId)
  }

  /** La fiche enregistrée d'une exécution, même finie et sortie du suivi. */
  ficheEnregistree(runId: string): WorktreeRunRecord | undefined {
    return this.suivi.stateStore?.get(runId)
  }

  async balayerLesCopiesAbandonnees(): Promise<string[]> {
    return this.reconciliation.balayerLesCopiesAbandonnees()
  }

  async repecherLesTravauxEnAttente(): Promise<string[]> {
    return this.recuperation.repecherLesTravauxEnAttente()
  }

  /**
   * Arme le filet. Idempotent : deux appels ne créent pas deux minuteries. `unref()` : un balayage de fond
   * n'est pas une raison de ne pas pouvoir quitter l'application.
   */
  demarrerLeBalayageAutomatique(): void {
    if (this.balayageTimer) return
    this.balayageTimer = setInterval(() => {
      // DÉCLARÉ au détecteur de gel : un gel anonyme ne se corrige pas.
      void pendantOperation('timer:coordinator:repecherTravauxEnAttente', () =>
        this.repecherLesTravauxEnAttente().catch((error) => this.suivi.recordRecoveryFailure(error))
      )
    }, INTERVALLE_BALAYAGE_MS)
    this.balayageTimer.unref?.()
  }

  /** Désarme le filet : fermeture de l'application, ou test qui ne veut pas d'une minuterie vivante. */
  arreterLeBalayageAutomatique(): void {
    if (!this.balayageTimer) return
    clearInterval(this.balayageTimer)
    this.balayageTimer = undefined
  }

  private activiteDe(runId: string): WorktreeAgentActivity | undefined {
    return this.activity().find((activity) => activity.agentId === runId)
  }

  /** Ce qu'il faut pour montrer un conflit, ou `undefined` si ce run n'en a pas d'ouvert et de complet. */
  private conflitOuvert(
    agentId: string
  ): { files: string[]; baseSha: string; agentSha: string } | undefined {
    const tracked = this.runs.get(agentId)
    if (tracked?.state !== 'conflict' || tracked.publication !== 'blocked') return undefined
    const { conflictBaseSha: baseSha, conflictAgentSha: agentSha } = tracked
    if (!baseSha || !agentSha || tracked.files.length === 0) return undefined
    return { files: tracked.files.map((file) => file.path), baseSha, agentSha }
  }
}
