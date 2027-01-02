import type { ApparenceDuPoste } from '../shared/apparence-du-poste'
import type { DemandeDeTimeline, PageDeTimeline } from '../shared/timeline-multi-fils'
import type {
  ContenuDeLaCorbeille,
  IssueMiseEnCorbeille,
  IssueRestauration
} from '../shared/corbeille-conversations'
import type { ReponseServeursMcp, ServeurMcpUtilisateur } from '../main/providers/mcp-servers'
import type { EtatCoffre, ReponseGesteCoffre } from '../main/app/coffre-cles'
import type { InventaireDisque } from '../main/store/inventaire-disque'
import type { MessageAffiche as MessageEntreFilsAffiche } from '../main/conversations/messages-entre-fils-app'
import type {
  GestePlanDeLots,
  ReponsePlansDeLots,
  SelectionAPlanifier
} from '../shared/plan-de-lots'
import type {
  EtatPhraseProd,
  ReponseAutorisation as ReponseAutorisationProd,
  ReponseDefinition as ReponseDefinitionPhrase
} from '../main/prod/prod-passphrase-ipc'
import type { DemandeProdPubliee as DemandeAutorisationProd } from '../main/prod/prod-guichet'
import type {
  EtatPorteProd,
  NiveauProtectionProd,
  PropositionAutoriteProd
} from '../shared/prod-protection'
import type { RapportRetention } from '../shared/rapport-retention'
import type {
  ResultatDEnvoiDeFil,
  ResultatExportDeFil,
  ResultatImportDeFil
} from '../shared/export-de-fil'
import type { FicheDeDemande, FichesDesDemandes } from '../shared/fiche-de-demande'
import type { AffichageSession } from '../shared/affichage-session'
import type { ApiNavigateur, RectNavigateur } from '../shared/navigateur'
import type { ApiTerminal } from '../shared/terminal'
import type { StockVeille } from '../main/veille/candidats-store'
import type {
  WorktreeAgentActivity,
  WorktreeConflictDiffResult,
  WorktreeConflictResolutionChoice,
  WorktreeConflictResolutionResult,
  WorktreeRuntimeStatus
} from '../shared/worktree-activity-model'
import type { CompteEnService } from '../shared/compte-en-service'
import type { MargeDuCompte, ModelQuotaSnapshot } from '../shared/model-quotas'
import type { ClaudeResetClaimResult, ClaudeResetsStatus } from '../shared/claude-resets'
import type { AttenteDeRedemarrage, UpdateStrategy } from '../shared/update-contract'
import type { ChatArtifact, ArtifactEncoding } from '../shared/artifacts'
import type {
  ChatAttachment,
  AgentTopology,
  ExecutionWorkspaceState,
  BrainPersoState,
  BrainAffectationsState,
  BrainReglageState,
  NativePreflightTrace
} from '../shared/preload-contracts'
import type { Conversation, ConversationSummary, ModeleDeConversation } from '../main/store/conversations'
import type { Affectation } from '../main/brain/brain-affectation'
import type {
  BilanDesMentions,
  CarteDesBesoins,
  ResultatDuRattachement
} from '../shared/carte-des-besoins'
import type { EtatDuDossierDuBoard, EtatManuelDuBoard } from '../shared/board-dossier'
import type { BoardsDesCollegues } from '../shared/board-collegues'
import type {
  AgentAPublier,
  AnimalAgent,
  EtatDeLaPresence,
  PresencesDesCollegues,
  TenueAgent
} from '../shared/quartier-presence'
import type {
  CibleDeLaDemande,
  FilPartage,
  ChangementDeReglage,
  FilsDesCollegues,
  ResultatCopieDUnFil,
  ResultatDeReglage
} from '../shared/fils-partages'
import type {
  EnvoiSuivi,
  EtatDesDemandesRecues,
  ResultatDeDemande
} from '../main/board/demandes-entre-postes'
import type { EtatWhisper } from '../main/media/whisper-local'
import type { EtatPiper } from '../main/media/piper-local'
import type { OrchestrationStep, OrchestrationResult } from '../main/orchestration/orchestrator'
import type { VizGraph } from '../main/viz/graph'
import type { BrainGraphRef, BrainTheme } from '../main/viz/fs-brains'
import type { BrainSearchEnvelope } from '../main/brain/brain-search-envelope'
import type { InboxCandidate, InboxMove } from '../main/brain/brain-inbox'
import type { RunEntry } from '../main/dashboards/runs-scan'
import type { CapabilityItem } from '../main/gardes/capability-controls'
import type { SkillRegistryItem } from '../main/skills/skill-registry'
import type { BehaviourFile } from '../main/behaviour/behaviour-files'
import type { ImportedModel } from '../main/modeles/models'
import type { PromptCallRecord, CostBreakdownRow } from '../main/activity/prompt-observability'
import type { ProviderDisplayStatus, ProviderStatus } from '../main/providers/provider-status'
import type { ProviderState } from '../main/providers/provider-state-store'
import type { SemanticTemporalProjectionV1 } from '../main/knowledge/semantic-temporal-projection'
import type { BehaviourComposition } from '../main/behaviour/behaviour-composition'
import type { BrainTrace } from '../main/activity/brain-trace-spool'
import type { ConversationFileTrace } from '../main/activity/conversation-file-trace-spool'
import type { BrainInjectionInventory } from '../main/activity/brain-injection-inventory'
import type { PreflightResult } from '../main/preflight/preflight'
import type { PreflightRepairOutcome } from '../main/preflight/preflight-repair'
import type { TaskManagerSnapshot, ScheduledTask } from '../main/task-manager/types'
import type { AutoCloseReport } from '../main/runs/run-autoclose'
import type { FabricNodeSummary } from '../main/compute-fabric/control-plane'
import type { Role, RoleBinding } from '../main/profil/roles'
import type { WorkflowProfilesFile } from '../main/workflow/workflow-profiles'
import type { AutowinProfile } from '../main/profil/profile-store'
import type { ShadowRouteResult } from '../main/modeles/shadow-router'
import type { ShadowRoutingPilotState } from '../main/modeles/model-routing-shadow-setting'
import type { PersistedCheckpoint, CheckpointForkManifest } from '../main/topologie/wire-checkpoint-fork'
import type { OrchestrationRunState } from '../main/runs/orchestration-state'
import type { CommandResult, AppSnapshot } from '../main/commands/commands'
import type { TraceEventV1, TracePayload } from '../main/activity/trace-event'
import type { SessionMeta, SessionActivity } from '../main/activity/transcripts'
import type { ClaudeHookItem } from '../main/providers/claude-hooks'
import type { ConvActivityEntry } from '../main/activity/conv-activity'
import type { BureauTv, GesteTv, ImageTv, ResultatGeste } from '../main/bureau/hdesk-tv'
import type {
  DemandeCreationBureau,
  ResultatChoixExe,
  ResultatCreationBureau,
  ResultatFermetureGeree,
  ResultatListeBureaux
} from '../shared/hdesk-gestion'
export interface ClaudeAccountEntry {
  id: string
  displayName: string
  /** Niveau d'abonnement (« team », « max »…) : ce qui distingue deux comptes de meme email. */
  tier: string
  email?: string
  active: boolean
  /** Compte d'une autre personne, servi en dernier par la bascule automatique (comptes Claude seuls). */
  autrePersonne?: boolean
}
export interface ClaudeAccountsPayload {
  activeId: string
  accounts: ClaudeAccountEntry[]
}
/** Comptes Gemini (agy) : la charge des comptes Claude, `tier` valant « gratuit », « payant » ou « ». */
export interface AgyAccountsPayload extends ClaudeAccountsPayload {
  /** Une connexion `agy login` est ouverte pour ajouter un compte, pas encore revenue. */
  addPending: boolean
}

interface ChatApi {
  captureTestPage: () => Promise<string>
  capturerElement?: (rect: RectNavigateur) => Promise<string | null>
  seedArtifactPreviewsTest: (htmlOnly?: boolean) => Promise<{
    conversationId: string
    turnId: string
  }>
  resumePilotChat: (conversationId: string) => Promise<{
    ok: boolean
    cancelled: boolean
    turnId: string
    text?: string
    error?: string
  }>
  identiteUtilisateur: () => Promise<string>
  storageMigration: () => Promise<Record<string, string>>
  completeStorageMigration: () => Promise<boolean>
  hdeskTvBureaux: (conversationId?: string) => Promise<BureauTv[]>
  hdeskTvImage: (id: string) => Promise<ImageTv>
  hdeskTvArreter: () => Promise<void>
  hdeskTvAct: (geste: GesteTv) => Promise<ResultatGeste>
  hdeskTvBasculer: (id: string) => Promise<{ ok: boolean; message?: string }>
  hdeskGestionBureaux: () => Promise<ResultatListeBureaux>
  hdeskGestionFermer: (id: string) => Promise<ResultatFermetureGeree>
  hdeskGestionCreer: (demande: DemandeCreationBureau) => Promise<ResultatCreationBureau>
  hdeskGestionChoisirExe: () => Promise<ResultatChoixExe>
  /** Navigateur intégré du chat : la forme est celle du contrat partagé. */
  navigateur: ApiNavigateur
  /** Terminal intégré du chat : la forme est celle du contrat partagé. */
  terminal: ApiTerminal
  prodPassphraseEtat: () => Promise<EtatPhraseProd>
  prodPassphraseDefinir: (
    phrase: string,
    phraseActuelle?: string
  ) => Promise<ReponseDefinitionPhrase>
  prodPorteEtat: () => Promise<EtatPorteProd>
  /** Liste de production PROPOSÉE depuis le catalogue SQL — un contenu à recopier, rien n'est écrit. */
  prodAutoriteProposition: () => Promise<PropositionAutoriteProd>
  prodPorteNiveau: (niveau: NiveauProtectionProd) => Promise<{ ok: boolean; erreur?: string }>
  prodAutorisationConfirmer: (id: string) => Promise<{ ok: boolean }>
  prodPassphraseAutoriser: (
    phrase: string,
    demande: { cible: string; operation: string }
  ) => Promise<ReponseAutorisationProd>
  onProdAutorisationDemandee: (cb: (demande: DemandeAutorisationProd) => void) => () => void
  onProdAutorisationClose: (cb: (id: string) => void) => () => void
  prodAutorisationDeposer: (id: string, jeton: string) => Promise<{ ok: boolean }>
  prodAutorisationAnnuler: (id: string) => Promise<{ ok: boolean }>
  prodAutorisationEnAttente: () => Promise<DemandeAutorisationProd[]>
  orchestrate: (
    task: string,
    conversationId?: string
  ) => Promise<{ ok: boolean; result?: OrchestrationResult; error?: string }>
  onOrchestrateStep: (cb: (step: OrchestrationStep) => void) => () => void
  onPreflight: (cb: (result: PreflightResult) => void) => () => void
  getPreflight: () => Promise<PreflightResult | null>
  repairPreflight: (checkId: string) => Promise<PreflightRepairOutcome>
  recheckPreflight: (force?: boolean) => Promise<PreflightResult>
  /** Réglages › Diagnostic : les outils qui bloquent le plus de fils, et les gênes signalées. */
  genesDesAgents: () => Promise<import('../shared/genes').GenesDesAgents>
  /** L'app arrête-t-elle une commande figée ? Avec `permis`, l'enregistre d'abord. */
  attentesAgir: (permis?: boolean) => Promise<boolean>
  /** Le moteur qui tourne contient-il encore les sources ? Voir `shared/moteur-perime`. */
  etatDuMoteur: () => Promise<import('../shared/moteur-perime').EtatDuMoteurAffiche>
  /** Redémarrer dès la fin des agents en cours, ou laisser repartir ceux que l'attente retient. */
  redemarrerLeMoteur: (
    geste: import('../shared/moteur-perime').GesteDeRedemarrage
  ) => Promise<{ ok: boolean }>
  /** Opt-in persistant du pilote de routage shadow (mesure verte/coût par route). */
  shadowRoutingPilot: () => Promise<ShadowRoutingPilotState>
  setShadowRoutingPilot: (enabled: boolean) => Promise<ShadowRoutingPilotState>
  getGitState: (repoPath?: string) => Promise<import('../shared/git-read').GitReadResult>
  getGitBranch: (repoPath?: string) => Promise<import('../shared/git-read').GitBranchResult>
  getGitBranches: (repoPath?: string) => Promise<string[]>
  checkoutGitBranch: (
    branch: string,
    repoPath?: string
  ) => Promise<{ ok: true; branch: string } | { ok: false; reason: string }>
  conversationGitState: (
    conversationId: string
  ) => Promise<import('../shared/git-read').GitReadResult>
  conversationGitDiff: (
    conversationId: string,
    path: string,
    workspaceRoot: string
  ) => Promise<import('../shared/git-read').GitDiffResult>
  /** Historique git de la vue Worktrees — la frise de commits. Lecture seule. */
  getGitGraph: (repoPath?: string) => Promise<import('../shared/git-graph').GitGraphSnapshot>
  /**
   * Le geste de glisser-deposer du graphe, traduit en commande git PAR le processus principal.
   * Liste blanche de deux gestes en avant ; aucune reecriture d'histoire n'en sort.
   */
  runGitAction: (
    demande:
      | { type: 'merge'; source: string; cible: string }
      | { type: 'cherry-pick'; commit: string; cible: string },
    repoPath?: string
  ) => Promise<{ ok: true; commande: string; sortie: string } | { ok: false; raison: string }>
  getGitDiff: (
    path: string,
    repoPath?: string
  ) => Promise<import('../shared/git-read').GitDiffResult>
  pickGitRepo: () => Promise<string | null>
  /** « Créer l'historique local » : le dossier du fil est-il sans git, et sa création au clic. */
  historiqueLocalEtat: (
    conversationId: string
  ) => Promise<import('../shared/historique-local').EtatHistoriqueLocal>
  historiqueLocalCreer: (
    conversationId: string
  ) => Promise<import('../shared/historique-local').HistoriqueLocalCree>
  /**
   * Le guide au-dessus de la saisie : le chemin, la fiche et l'essai du projet du fil. `accord` est le
   * texte que l'utilisateur vient d'accepter ; sans lui, une commande nouvelle revient en `accord`.
   */
  guideLire: (
    conversationId: string
  ) => Promise<import('../shared/guide-du-projet').LectureDuGuide>
  guideEssayer: (
    conversationId: string,
    accord?: string
  ) => Promise<import('../shared/guide-du-projet').EtatDeLEssai>
  guideArreter: (
    conversationId: string
  ) => Promise<import('../shared/guide-du-projet').EtatDeLEssai>
  onGuideEssai: (
    cb: (maj: {
      conversationId: string
      essai: import('../shared/guide-du-projet').EtatDeLEssai
    }) => void
  ) => () => void
  /**
   * Bouton « Lancer » (panneau Fichiers) : état, démarrage, arrêt du lancement déclaré pour le
   * dossier de la conversation, et mises à jour poussées pendant qu'il tourne.
   */
  lancementEtat: (
    conversationId: string
  ) => Promise<import('../shared/scripts-copie').EtatLancement>
  lancementDemarrer: (
    conversationId: string
  ) => Promise<import('../shared/scripts-copie').EtatLancement>
  lancementArreter: (
    conversationId: string
  ) => Promise<import('../shared/scripts-copie').EtatLancement>
  onLancement: (
    cb: (maj: {
      conversationId: string
      etat: import('../shared/scripts-copie').EtatLancement
    }) => void
  ) => () => void
  /** Onglet « Projet » : racine du projet, arborescence par dossier, lecture/ecriture d'un fichier. */
  projectRoot: (conversationId?: string) => Promise<string>
  /** Ouvre tout le projet courant dans VS Code (commande `code`). */
  openProjectInVscode: (conversationId?: string) => Promise<{ ok: true; installe: boolean } | { ok: false; raison: string }>
  /** Lecture seule : le fichier existe-t-il ? `null` = chemin relatif sans base connue. */
  fichierExiste?: (path: string, base?: string) => Promise<boolean | null>
  listProjectDir: (path?: string, conversationId?: string) => Promise<import('../main/fichiers/project-files').ProjectListResult>
  readProjectFile: (path: string, conversationId?: string) => Promise<import('../main/fichiers/project-files').ProjectReadResult>
  writeProjectFile: (
    path: string,
    content: string,
    conversationId?: string
  ) => Promise<import('../main/fichiers/project-files').ProjectWriteResult>
  testProjects: () => Promise<
    Array<
      import('../shared/test-projects').TestProject & {
        runner: import('../shared/test-projects').TestRunner
        runnable: boolean
        reason?: string
      }
    >
  >
  saveTestProjects: (
    projects: Array<{ root: string; label?: string }>
  ) => ReturnType<Api['testProjects']>
  pickTestProject: () => Promise<string | null>
  runProjectTests: (
    root: string,
    filter?: string
  ) => Promise<{
    root: string
    runner: import('../shared/test-projects').TestRunner
    exitCode: number | null
    durationMs: number
    totals: import('../shared/test-projects').TestTotals
    report: import('../shared/test-projects').TestReport
  }>
  perfTurnLatency: (
    derniers?: number
  ) => Promise<
    import('../shared/perf-lag').RapportLatence & { disponible: boolean; source: string }
  >
  /** Ce qu'Autowin occupe sur le disque, par famille, plus le menage deja fait au demarrage. */
  osDiskUsage: () => Promise<InventaireDisque>
  perfGels: (
    derniers?: number
  ) => Promise<
    import('../shared/gel-detector').ResumeGels & {
      disponible: boolean
      source: string
      /** Le journal des sessions de Windows a-t-il pu nommer les gels du Bureau à distance ? */
      bascules?: import('../shared/gels-sessions').EtatDesBascules
      /** Memoire et CPU de chaque processus : dernier releve, total et pic. */
      memoire?: import('../main/brain/releve-memoire').EtatReleveMemoire
    }
  >
  /** Duels d'arene deja mesures, agreges par nom de workflow. Aucun duel n'est rejoue. */
  arenaDuelsParWorkflow: (
    derniers?: number
  ) => Promise<Record<string, import('../main/orchestration/arena-duels').AgregatDuels>>
  /** Ce que chaque workflow a réellement donné (runs aboutis, en échec, interrompus), par nom. */
  workflowResultatsReels: () => Promise<
    Record<string, import('../main/activity/resultats-reels-workflows').ResultatsReelsWorkflow>
  >
  getAutoClose: () => Promise<{ enabled: boolean; gitApresFil?: boolean; last?: AutoCloseReport }>
  setAutoClose: (enabled: boolean) => Promise<{ enabled: boolean; last?: AutoCloseReport }>
  setGitApresFil: (
    enabled: boolean
  ) => Promise<{ enabled: boolean; gitApresFil: boolean; last?: AutoCloseReport }>
  unfinishedTurns: () => Promise<
    Array<{ conversationId: string; turnId: string; events: number; updatedAt: number }>
  >
  turnJournal: (conversationId: string, turnId: string) => Promise<Array<Record<string, unknown>>>
  /** Consigne à rejouer après un redémarrage demandé par l'agent, rendue une seule fois. */
  repriseEnAttente: () => Promise<{
    conversationId: string
    consigne: string
    raison?: string
    poseeA: number
  } | null>
  /** Couleur des boutons réduire / agrandir / fermer, que Windows peint hors de la page. */
  signalerRunsVivants: (etat: {
    runsActifs: number
    etapesFaites: number
    etapesTotales: number
  }) => Promise<boolean>
  /** Connecté à distance ? Sur un écran de téléphone ? */
  affichageSession: () => Promise<AffichageSession>
  onAffichageSession: (cb: (etat: AffichageSession) => void) => () => void
  /** La mascotte du bureau : affichée ou masquée, choix gardé par le moteur. */
  mascotteAffichee: () => Promise<boolean>
  afficherMascotte: (affichee: boolean) => Promise<boolean>
  /** Le style de la mascotte du bureau : le magicien ou la bille basique. */
  styleMascotte: () => Promise<'magicien' | 'basique' | 'machine' | 'panda' | 'claude'>
  choisirStyleMascotte: (
    style: 'magicien' | 'basique' | 'machine' | 'panda' | 'claude'
  ) => Promise<'magicien' | 'basique' | 'machine' | 'panda' | 'claude'>
  themeMascotte: (theme: string) => Promise<boolean>
  /** La vraie page de la mascotte, pour l'accueil d'un fil vide. */
  mascottePage: () => Promise<{ html: string; largeur: number; hauteur: number }>
  /** La feuille d'humeur à poser sur cette page. */
  mascotteFeuilleAccueil: (humeur: string, agents: number) => Promise<string>
  setTitlebarSymbolColor: (couleur: string) => Promise<boolean>
  setColorScheme: (schema: 'dark' | 'light') => Promise<boolean>
  /** Les couleurs du thème choisi, pour la carte de fin de tour en bas à droite. */
  setPaletteCarteFinDeTour: (palette: Record<string, string>) => Promise<boolean>
  /** La langue choisie dans Settings · Interface ; rend celle que le moteur a enregistrée. */
  setLangue: (langue: 'fr' | 'en') => Promise<'fr' | 'en'>
  /** Le thème et l'apparence gardés dans un fichier ; `null` tant que rien n'a été choisi. */
  lireApparence: () => Promise<ApparenceDuPoste | null>
  ecrireApparence: (apparence: ApparenceDuPoste) => Promise<void>
  checkUpdate: () => Promise<{
    available: boolean
    behind: number
    branch?: string
    reference?: string
    /** Travail en cours : la mise a jour est tentee telle quelle et refusee si elle entre en conflit (aucun stash). */
    dirty?: boolean
    strategies?: UpdateStrategy[]
    /** Mise a jour posee, l'app attend pour redemarrer. */
    attenteRedemarrage?: AttenteDeRedemarrage
    error?: string
  }>
  applyUpdate: (strategy?: UpdateStrategy) => Promise<{
    ok: boolean
    relaunch?: boolean
    reload?: boolean
    effect?: 'none' | 'reload' | 'relaunch'
    npmInstalled?: boolean
    error?: string
    strategy?: UpdateStrategy
    /** Rien n'a ete touche faute d'intention explicite : une QUESTION, pas un echec. */
    needsChoice?: boolean
    strategies?: UpdateStrategy[]
    /** Mise a jour posee, l'app attend pour redemarrer. */
    attenteRedemarrage?: AttenteDeRedemarrage
  }>
  ticketSources: () => Promise<import('../shared/tickets').TicketSourceSummary[]>
  saveTicketSource: (
    profile: import('../shared/tickets').TicketSourceProfile
  ) => Promise<import('../shared/tickets').TicketSourceSummary[]>
  listTickets: (
    request: import('../shared/tickets').TicketListRequest
  ) => Promise<import('../shared/tickets').TicketPage>
  getTicket: (
    request: import('../main/tickets/tickets-ipc').TicketGetIpcRequest
  ) => Promise<import('../shared/tickets').TicketItem>
  updateTicket: (
    request: import('../main/tickets/tickets-ipc').TicketUpdateIpcRequest
  ) => Promise<import('../shared/tickets').TicketItem>
  cancelTickets: (requestId: string) => Promise<boolean>
  listTicketPeople: (source: unknown) => Promise<string[]>
  getWorktreeActivity: (conversationId?: string) => Promise<WorktreeAgentActivity[]>
  /** Travaux terminés mais jamais publiés — lecture seule, sur geste explicite. */
  getTravauxNonPublies?: () => Promise<Array<{ agentId: string; date: string; fichiers: string[] }>>
  /** Les travaux finis qui entrent dans leur projet. Absent : préchargement plus ancien que l'interface. */
  getIntegrationsEnCours?: () => Promise<
    import('../shared/integration-en-cours').IntegrationEnCours[]
  >
  /** Dernier rapport du balayage de retention. `undefined` = aucune passe encore faite. */
  getRapportRetention?: () => Promise<RapportRetention | undefined>
  getPatchTravailNonPublie?: (agentId: string) => Promise<{ patch: string; tronque: boolean }>
  getWorktreeStatus: () => Promise<WorktreeRuntimeStatus>
  getWorktreeConflictDiff: (agentId: string) => Promise<WorktreeConflictDiffResult>
  resolveWorktreeConflict: (
    agentId: string,
    choice: WorktreeConflictResolutionChoice
  ) => Promise<WorktreeConflictResolutionResult>
  retryWorktreeRecovery: (agentId: string) => Promise<WorktreeAgentActivity | undefined>
  /** « Reprendre tout » : relance les runs interrompus la ou ils se sont arretes. */
  resumeAllRuns?: () => Promise<{
    dejaEnCours: boolean
    relances: string[]
    ignores: Array<{ runId: string; raison: string }>
  }>
  discardHeldWorktree: (agentId: string) => Promise<boolean>
  setWorktreeFixture: (fixture: {
    activity: WorktreeAgentActivity[]
    status: WorktreeRuntimeStatus
  }) => Promise<boolean>
  onWorktreeActivity: (cb: (activity: WorktreeAgentActivity[]) => void) => () => void
  /** Workflows nommés : lire, créer/modifier, supprimer, sélectionner. */
  workflowProfiles: () => Promise<WorkflowProfilesFile>
  workflowProfileNotice: () => Promise<{ id: number; text: string } | null>
  workflowProfileAcknowledgeNotice: (id: number) => Promise<boolean>
  workflowProfileSave: (profile: unknown) => Promise<WorkflowProfilesFile>
  workflowProfileRemove: (id: string) => Promise<WorkflowProfilesFile>
  workflowProfileSelect: (id: string | null) => Promise<WorkflowProfilesFile>
  /** `id` nul = tout le fichier ; un id = ce seul workflow, pour en partager un sans donner le reste. */
  workflowProfilesExport: (
    id: string | null
  ) => Promise<{ ok: boolean; reason?: string; path?: string; count?: number }>
  workflowProfilesImport: () => Promise<{
    ok: boolean
    reason?: string
    imported?: number
    rejected?: string[]
    file?: WorkflowProfilesFile
  }>
  /** Ce que le moteur ne peut pas jouer d'un graphe composé, plus son pire cas. */
  checkWorkflowGraph: (graph: unknown) => Promise<{
    defects: { target?: string; message: string }[]
    worstCaseNodeExecutions: number | null
  }>
  roles: () => Promise<Record<Role, RoleBinding>>
  semanticTimeline: (conversationId: string) => Promise<SemanticTemporalProjectionV1>
  setRole: (
    role: string,
    provider: string,
    model?: string,
    reasoningEffort?: string
  ) => Promise<Record<Role, RoleBinding>>
  models: (force?: boolean) => Promise<ImportedModel[]>
  fabricNodes: () => Promise<FabricNodeSummary[]>
  installIsolatedFabricFixture: () => Promise<{ summary: FabricNodeSummary; model: ImportedModel }>
  /**
   * Résultat d'exécution d'un provider — hétérogène par construction (`ProviderAdapter['send']`
   * délègue au provider réel, dont la forme du résultat varie ; aucun oracle local ne le contraint).
   */
  sendIsolatedFabricFixture: (execution?: boolean) => Promise<unknown>
  refreshFabricNode: (nodeId: string) => Promise<FabricNodeSummary>
  checkpointForks: () => Promise<Array<PersistedCheckpoint<OrchestrationRunState>>>
  createCheckpointFork: (
    checkpointId: string,
    forkId: string
  ) => Promise<CheckpointForkManifest<OrchestrationRunState>>
  shadowRouteRecommendation: (
    phase: string,
    champion: { provider: string; model: string }
  ) => Promise<ShadowRouteResult>
  modelQuotas: (force?: boolean, compteDuFil?: string) => Promise<ModelQuotaSnapshot>
  margesDesComptes: (fil?: string) => Promise<MargeDuCompte[]>
  compteEnService: (fournisseur: string, fil?: string) => Promise<CompteEnService | undefined>
  claudeResets: (compteDuFil?: string) => Promise<ClaudeResetsStatus>
  claudeResetClaim: (grantId: string, compteDuFil?: string) => Promise<ClaudeResetClaimResult>
  profiles: () => Promise<AutowinProfile[]>
  saveProfile: (profile: unknown) => Promise<AutowinProfile[]>
  applyProfile: (id: string) => Promise<{ topology: AgentTopology }>
  deleteProfile: (id: string) => Promise<AutowinProfile[]>
  providerLogin: (provider: string) => Promise<{ ok: true }>
  /** Compte Claude propre a une conversation (`null` = compte de l'application). */
  conversationSetClaudeAccount: (id: string, accountId: string | null) => Promise<string | null>
  /**
   * Modele propre a une conversation (`provider === null` = modele par defaut de l'application).
   * Rend le choix retenu, ou null. Refuse (rejet) un modele absent du catalogue.
   */
  conversationSetModel: (
    id: string,
    provider: string | null,
    model?: string,
    reasoningEffort?: string
  ) => Promise<ModeleDeConversation | null>
  /** null rétablit « Identique au chat » pour les sous-agents de ce fil. */
  conversationSetSubagentModel: (
    id: string,
    provider: string | null,
    model?: string,
    reasoningEffort?: string
  ) => Promise<ModeleDeConversation | null>
  /** Comptes Claude multiples : un CLAUDE_CONFIG_DIR par compte, bascule sans re-login. */
  claudeAccounts: () => Promise<ClaudeAccountsPayload>
  claudeAccountAdd: (label?: string) => Promise<ClaudeAccountsPayload>
  claudeAccountSwitch: (id: string) => Promise<ClaudeAccountsPayload>
  claudeAccountRemove: (id: string) => Promise<ClaudeAccountsPayload>
  /** Marque le compte d'une autre personne : la bascule automatique ne s'en sert qu'après tous les autres. */
  claudeAccountAutrePersonne: (id: string, oui: boolean) => Promise<ClaudeAccountsPayload>
  /**
   * Comptes Gemini (agy) : une seule session active, les autres rangées dans le coffre Windows.
   * Un refus (agy encore en cours, compte actif à retirer) rejette avec un message déjà rédigé.
   * `refresh` de portée `agyAccounts` après chaque changement.
   */
  agyAccounts: () => Promise<AgyAccountsPayload>
  agyAccountAdd: () => Promise<AgyAccountsPayload>
  agyAccountSwitch: (id: string) => Promise<AgyAccountsPayload>
  agyAccountRemove: (id: string) => Promise<AgyAccountsPayload>
  /**
   * Comptes ChatGPT (Codex) multiples : un CODEX_HOME par compte, bascule sans reconnexion. Même
   * charge que les comptes Claude, `tier` valant le forfait (« plus », « pro »…).
   * `refresh` de portée `codexAccounts` à chaque changement du compte actif.
   */
  codexAccounts: () => Promise<ClaudeAccountsPayload>
  codexAccountAdd: () => Promise<ClaudeAccountsPayload>
  codexAccountSwitch: (id: string) => Promise<ClaudeAccountsPayload>
  codexAccountRemove: (id: string) => Promise<ClaudeAccountsPayload>
  topology: () => Promise<AgentTopology>
  setTopology: (topology: AgentTopology) => Promise<AgentTopology>
  capabilityControls: (kind: 'skills' | 'hooks' | 'tools' | 'plugins' | 'gates') => Promise<CapabilityItem[]>
  skills: () => Promise<SkillRegistryItem[]>
  promptCalls: (conversationId: string) => Promise<PromptCallRecord[]>
  // fix-ok: golden test src/main/activity/cost-breakdown.test.ts asserts this file's source text
  // contains the literal 'cacheHitRatio' (see CostBreakdownRow) — keep the substring even after typing.
  costBreakdown: (
    dimension?: 'actor' | 'model' | 'provider',
    conversationId?: string
  ) => Promise<CostBreakdownRow[]>
  brainTraces: (conversationId: string) => Promise<BrainTrace[]>
  /** Chemins lus et ecrits pendant la conversation, avec le tour et l'auteur du geste. */
  conversationFileTraces: (conversationId: string) => Promise<ConversationFileTrace[]>
  brainInjectionInventory: (conversationId: string) => Promise<BrainInjectionInventory>
  behaviourComposition: (workspace?: string) => Promise<
    BehaviourComposition & {
      inspection: { workspace: string; files: Array<BehaviourFile & { excerpt?: string }> }
    }
  >
  installIsolatedBehaviourFixture: () => Promise<string>
  providerStatus: () => Promise<ProviderStatus[]>
  providerTest: (provider: string) => Promise<{ provider: string; status: ProviderDisplayStatus }>
  setProviderMode: (
    provider: string,
    mode: 'active' | 'standby'
  ) => Promise<{ mode: 'active' | 'standby' }>
  setProviderFastMode: (provider: string, fastMode: boolean) => Promise<ProviderState>
  setProviderReveil: (provider: string, actif: boolean) => Promise<unknown>
  promptTraceSummary: () => Promise<NativePreflightTrace[]>
  authorizeDiagnostics: () => Promise<string | null>
  promptTracesGlobal: (capability: string) => Promise<NativePreflightTrace[]>
  causalTrace: (conversationId: string) => Promise<TraceEventV1[]>
  /** Une page de la vue « Toutes les conversations » : rappeler avec `reste` tant qu'il n'est pas vide. */
  timelineDesFils: (demande: DemandeDeTimeline) => Promise<PageDeTimeline>
  /** La trace SANS contenus, pour le graphe du chat (relue chaque seconde en direct). */
  causalTraceGraphe: (conversationId: string) => Promise<TraceEventV1[]>
  /** Les charges entières des événements nommés, aux seuls genres demandés (détail d'une étape). */
  causalTraceCharges: (
    conversationId: string,
    eventIds: string[],
    kinds: string[]
  ) => Promise<Record<string, TracePayload[]>>
  activitySessions: () => Promise<SessionMeta[]>
  activitySession: (meta: { id: string; project: string }) => Promise<SessionActivity>
  activityImage: (
    session: { id: string; project: string },
    path: string
  ) => Promise<{ dataUrl: string }>
  claudeHooks: () => Promise<ClaudeHookItem[]>
  codexHooks: () => Promise<ClaudeHookItem[]>
  agyHooks: () => Promise<ClaudeHookItem[]>
  setCapabilityTool: (
    name: string,
    enabled: boolean
  ) => Promise<{ items: CapabilityItem[]; restartRequired: true }>
  chooseBehaviourWorkspace: () => Promise<string | null>
  /** Les consignes tapees PENDANT un tour, avec le tour qu'elles ont inflechi. Lecture seule. */
  orientationsDeConversation: (
    conversationId: string
  ) => Promise<Array<{ ts: number; texte: string; turnId?: string }>>
  executionWorkspace: () => Promise<ExecutionWorkspaceState>
  chooseExecutionWorkspace: () => Promise<ExecutionWorkspaceState>
  resetExecutionWorkspace: () => Promise<ExecutionWorkspaceState>
  /** Optionnel : un preload plus ancien que l'écran n'a pas ce canal. */
  choisirCopieParFil?: (actif: boolean) => Promise<ExecutionWorkspaceState>
  /** Le Brain renseigné dans les Réglages : chemin et/ou dépôt git (`src/main/brain/brain-reglage.ts`). */
  brainReglage: () => Promise<BrainReglageState>
  choisirDossierBrain: () => Promise<string | null>
  enregistrerBrainReglage: (entree: { chemin?: string; depot?: string }) => Promise<BrainReglageState>
  resetBrainReglage: () => Promise<BrainReglageState>
  /** Le Brain PERSO, privé, à côté de celui de l'équipe (`src/main/brain/brain-perso.ts`). */
  brainPerso: () => Promise<BrainPersoState>
  // Serveurs MCP de l'utilisateur : le preload les exposait sans type (lot 1).
  mcpServersList: () => Promise<ReponseServeursMcp>
  mcpServersSave: (serveur: ServeurMcpUtilisateur) => Promise<ReponseServeursMcp>
  mcpServersDelete: (id: string) => Promise<ReponseServeursMcp>
  mcpServersToggle: (id: string, actif: boolean) => Promise<ReponseServeursMcp>
  /** Coffre à clés : noms, origines, dates et longueurs — jamais une valeur (`src/main/coffre-cles.ts`). */
  coffreLister: () => Promise<EtatCoffre>
  /** Ajoute ou remplace une clé saisie par l'utilisateur ; l'import du poste ne l'écrasera plus. */
  coffreAjouter: (nom: string, valeur: string) => Promise<ReponseGesteCoffre>
  /** Retire une clé ; l'import du poste ne la ramène pas. */
  coffreRetirer: (nom: string) => Promise<ReponseGesteCoffre>
  /** Relit les clés du poste (HKCU, HKLM, environnement) ; le bilan donne des nombres. */
  coffreReimporter: () => Promise<ReponseGesteCoffre>
  enregistrerBrainPerso: (entree: { chemin?: string; depot?: string }) => Promise<BrainPersoState>
  resetBrainPerso: () => Promise<BrainPersoState>
  /** Les affectations dossier de travail → Brain (`src/main/brain/brain-affectation-canaux.ts`). */
  brainAffectations: () => Promise<BrainAffectationsState>
  enregistrerBrainAffectation: (entree: Affectation) => Promise<BrainAffectationsState>
  retirerBrainAffectation: (entree: { cwd: string }) => Promise<BrainAffectationsState>
  toolUsage: () => Promise<
    Array<{ id: string; label: string; description: string; enabled: boolean; mutable: boolean }>
  >
  ouvrirReglagesMicro: () => Promise<{ ouvert: boolean; raison?: string }>
  whisperEtat: () => Promise<EtatWhisper>
  whisperInstaller: () => Promise<EtatWhisper>
  whisperTranscrire: (wav: Uint8Array) => Promise<string>
  piperEtat: () => Promise<EtatPiper>
  piperInstaller: () => Promise<EtatPiper>
  piperParler: (texte: string) => Promise<Uint8Array>
  transcriptDemarrer: () => Promise<{ id: string; nom: string; chemin: string }>
  transcriptAjouter: (id: string, texte: string) => Promise<{ octets: number }>
  transcriptTerminer: (id: string) => Promise<{ chemin: string } | null>
  transcriptLister: (
    max?: number
  ) => Promise<Array<{ nom: string; chemin: string; octets: number; le: number }>>
  transcriptRevealer: (chemin: string) => Promise<{ ok: true }>
  conversations: () => Promise<ConversationSummary[]>
  /** La carte des besoins : les demandes de TOUS les fils, par projet, sans modèle. */
  carteDesBesoins: (options?: {
    /** Les états posés à la main sur le Board, joints pour la copie vers son dossier. */
    etatsManuels?: Record<string, EtatManuelDuBoard>
  }) => Promise<CarteDesBesoins>
  /** L'onglet « Quêtes » : le travail de tous les fils en checklists, sans modèle. */
  quetes: () => Promise<import('../shared/quetes').Quete[]>
  /** Les quêtes qu'un modèle propose après avoir étudié un projet ; l'ouvrir peut lancer une étude. */
  quetesProposees: () => Promise<import('../shared/quetes-proposees').ProjetAQuetes[]>
  quetesProposeesEtudier: (
    cle: string
  ) => Promise<import('../shared/quetes-proposees').ProjetAQuetes[]>
  quetesProposeesEcarter: (
    cle: string,
    id: string
  ) => Promise<import('../shared/quetes-proposees').ProjetAQuetes[]>
  quetesProposeesLancer: (
    cle: string,
    id: string
  ) => Promise<import('../shared/quetes-proposees').ProjetAQuetes[]>
  quetesProposeesEnchainer: (
    cle: string,
    oui: boolean
  ) => Promise<import('../shared/quetes-proposees').ProjetAQuetes[]>
  /** La ville de l'Accueil : par projet, les demandes et les fichiers qu'elles ont écrits. */
  ville: () => Promise<import('../shared/ville').VilleDuPoste>
  /** La dernière ville mesurée sur ce poste, rendue sans calcul ; `null` si aucune n'est gardée. */
  villeGardee: () => Promise<import('../shared/ville').VilleDuPoste | null>
  /** Le dossier où le Board est recopié, choisi sur ce poste. */
  boardDossier: () => Promise<EtatDuDossierDuBoard>
  /** La liste des dossiers de travail du Chat, la seule que le Board montre ; absent =
   *  preload d'avant redémarrage. */
  boardDossiersDuChat?: (dossiers: string[], retires?: string[]) => Promise<boolean>
  boardDossierChoisir: () => Promise<EtatDuDossierDuBoard>
  boardDossierEffacer: () => Promise<EtatDuDossierDuBoard>
  /** Les projets recopiés dans le dossier du Board, `null` = tous. */
  boardDossierProjets: (projets: string[] | null) => Promise<EtatDuDossierDuBoard>
  /** Le nom de ce poste sur le Board, `null` = le compte Windows ; absent = preload
   *  d'avant redémarrage. */
  boardDossierNom?: (nom: string | null) => Promise<EtatDuDossierDuBoard>
  /** Les Boards des collègues relus dans le dossier du Board, en lecture seule. */
  boardCollegues: () => Promise<BoardsDesCollegues>
  boardFicheCollegue: (poste: string, fiche: string) => Promise<string | null>
  /** L'instantané des tanukis de ce poste, publié filtré dans le village commun ; absent
   *  = preload d'avant redémarrage. */
  quartierPresence?: (agents: AgentAPublier[]) => Promise<void>
  /** Coupe (`false`) ou rétablit le partage de la présence du poste (D6). */
  quartierPresencePartager?: (actif: boolean) => Promise<EtatDuDossierDuBoard>
  /** L'animal des agents du poste, vu aussi par les collègues (`null` = le défaut) ;
   *  absent = preload d'avant redémarrage. */
  quartierPresenceAnimal?: (animal: AnimalAgent | null) => Promise<EtatDuDossierDuBoard>
  /** La couleur de tenue des agents du poste, vue aussi par les collègues (`null` = d'origine)
   *  Absent = preload d'avant redémarrage. */
  quartierPresenceTenue?: (tenue: TenueAgent | null) => Promise<EtatDuDossierDuBoard>
  /** « Afficher mes agents à » : les postes à qui ce poste masque ses agents ; absent =
   *  preload d'avant redémarrage. */
  quartierPresenceMasques?: (postes: string[]) => Promise<EtatDuDossierDuBoard>
  /** Où et quand `presence.json` a été écrit, et le dernier échec. */
  quartierPresenceEtat?: () => Promise<EtatDeLaPresence>
  /** Les tanukis des AUTRES postes, relus sur le partage et validés (lot 2) ; absent =
   *  preload d'avant redémarrage. */
  presenceDesCollegues?: () => Promise<PresencesDesCollegues>
  /** Les fils des AUTRES postes (index seul), relus sur le partage du Board, et l'état des
   *  miens ; absent = preload d'avant redémarrage. */
  filsDesCollegues?: () => Promise<FilsDesCollegues>
  /** Un fil entier d'un collègue, `null` = absent ou illisible ; absent = preload d'avant
   *  redémarrage. */
  filDUnCollegue?: (compte: string, conversationId: string) => Promise<FilPartage | null>
  /** « Importer chez moi » : son fil copié dans MA liste ; absent = preload d'avant redémarrage. */
  filDUnCollegueImporter?: (compte: string, conversationId: string) => Promise<ResultatCopieDUnFil>
  /** Le modèle ou le compte que je choisis pour SON fil, appliqué par son Autowin sans lui demander ;
   *  absent = preload d'avant redémarrage. */
  filDUnCollegueRegler?: (
    compte: string,
    conversationId: string,
    changement: ChangementDeReglage
  ) => Promise<ResultatDeReglage>
  /** Coupe (`false`) ou rétablit « Partager mes fils » ; absent = preload d'avant redémarrage. */
  partagerMesFils?: (actif: boolean) => Promise<EtatDuDossierDuBoard>
  /** Écrit une demande dans l'Autowin d'un collègue, déposée dans MON sous-dossier du partage ;
   *  absent = preload d'avant redémarrage. */
  envoyerDemandeAUnPoste?: (
    a: string,
    texte: string,
    cible: CibleDeLaDemande
  ) => Promise<ResultatDeDemande<{ id: string }>>
  /** Les demandes des collègues qui attendent, et mes réglages de l'accord ; absent = preload
   *  d'avant redémarrage. */
  demandesRecues?: () => Promise<EtatDesDemandesRecues>
  /** Lance le tour de la demande, puis répond « acceptee » ; absent = preload d'avant
   *  redémarrage. */
  accepterDemande?: (
    compte: string,
    id: string
  ) => Promise<ResultatDeDemande<{ conversationId: string }>>
  /** Répond « refusee », rien ne part ; absent = preload d'avant redémarrage. */
  refuserDemande?: (compte: string, id: string) => Promise<ResultatDeDemande>
  /** Mes demandes et ce que leurs destinataires en ont fait ; absent = preload d'avant
   *  redémarrage. */
  mesEnvois?: () => Promise<{ envois: EnvoiSuivi[]; erreur?: string }>
  /** Ajoute (`true`) ou retire un compte de ma liste locale « autoriser sans demander » ;
   *  absent = preload d'avant redémarrage. */
  autoriserSansDemander?: (
    compte: string,
    actif: boolean
  ) => Promise<ResultatDeDemande<{ autorises: string[] }>>
  /** Lance sans demander (`true`, par défaut) ou fait attendre mon accord les demandes de tous ;
   *  absent = preload d'avant redémarrage. */
  accepterToutSansDemander?: (
    actif: boolean
  ) => Promise<ResultatDeDemande<{ toutAccepter: boolean }>>
  /** Les demandes en attente ont changé ; rend de quoi se désabonner. Absent = preload d'avant
   *  redémarrage. */
  onDemandesRecues?: (cb: (etat: EtatDesDemandesRecues) => void) => () => void
  /** Lier une demande de la carte à un work item, lu à la source avant d'être posé. */
  carteLierWorkItem: (cible: {
    conversationId: string
    demande: string
    saisie: string
    sourceId?: string
  }) => Promise<ResultatDuRattachement>
  /** Détacher un work item d'une demande ; un lien automatique détaché ne revient pas. */
  carteDelierWorkItem: (cible: {
    conversationId: string
    demande: string
    sourceId: string
    id: string
  }) => Promise<{ ok: true } | { ok: false; raison: string }>
  /** Lire à la source les `#1234` des prompts, et poser ceux qui existent. */
  carteVerifierMentions: () => Promise<BilanDesMentions>
  /** Ids des conversations dont le CONTENU porte le terme (+ extrait a montrer). */
  conversationsSearchContent: (
    terme: string
  ) => Promise<Array<{ id: string; extrait: string; occurrences: number }>>
  conversation: (id: string) => Promise<Conversation | null>
  conversationsCreate: (p: {
    title: string
    category: string
    provider: string
    modeleChoisi?: ModeleDeConversation
    modeleSousAgents?: ModeleDeConversation
    /** Dossier de travail dès la création ; un non-chemin est refusé. */
    projectPath?: string
  }) => Promise<{
    id: string
    title: string
    category: string
    provider: string
    modeleChoisi?: ModeleDeConversation
    modeleSousAgents?: ModeleDeConversation
    projectPath?: string
  }>
  /** Renomme et rend le titre RELU (`undefined` = id inconnu, rien renomme). */
  conversationsRename: (
    id: string,
    title: string
  ) => Promise<{ id: string; title: string } | undefined>
  /** Range une conversation dans un dossier. Chemin omis → sélecteur natif ; `null` → « Divers ». */
  conversationsSetProject: (id: string, path?: string | null) => Promise<string | null>
  /** Pose (`true`) ou retire (`false`) le repère visuel d'une conversation. */
  conversationsSetHighlight: (id: string, on: boolean) => Promise<boolean>
  /**
   * Projets connus de claude.exe (profil CLI), déjà filtrés — pour la liste des dossiers du Chat.
   * fix-ok: cause mesurée — le pont n'exposait aucun accès aux projets du profil CLI ; sans cette
   * déclaration, ChatView ne pouvait pas typer l'appel (tsc rouge avant ajout, vert après).
   */
  dossiersClaudeCli: () => Promise<string[]>
  /** Le dossier personnel (cible de « This computer ») ; absent d'un preload d'avant redémarrage. */
  dossierPersonnel?: () => Promise<string>
  conversationsSetInactive: (id: string, on: boolean) => Promise<boolean>
  /**
   * Marque (`true`) ou démarque (`false`) un fil privé pour le village commun (D6) : son
   * tanuki reste chez les collègues, sans titre. Absent d'un preload d'avant redémarrage.
   */
  conversationsSetPrive?: (id: string, on: boolean) => Promise<boolean>
  /**
   * Exporte le fil et, s'il mène un plan de lots ou en fait partie, le plan entier avec chaque fil
   * de lot, dans un fichier `.autowin-fil`. Absent d'un preload d'avant redémarrage.
   */
  filsExporter?: (conversationId: string) => Promise<ResultatExportDeFil>
  /** Importe un fichier `.autowin-fil` choisi par l'utilisateur. Absent d'un preload d'avant redémarrage. */
  filsImporter?: () => Promise<ResultatImportDeFil>
  /**
   * Collègue choisi : dépose un fichier `.autowin-fil` choisi par l'utilisateur dans SA liste, par le
   * partage du Board ; son Autowin l'importe sans rien lui demander. Absent d'un preload d'avant redémarrage.
   */
  filsEnvoyerAUnCollegue?: (compte: string) => Promise<ResultatDEnvoiDeFil>
  /**
   * Allume (`true`) ou éteint (`false`) les réponses en page React du fil ; rend l'état retenu.
   * Absent d'un preload d'avant redémarrage.
   */
  conversationsSetUiGenerative?: (id: string, on: boolean) => Promise<boolean>
  /** `dossier` : la copie séparée où la branche travaille dès sa création. */
  conversationsFork: (
    id: string,
    messageId: string,
    options?: { dossier?: string }
  ) => Promise<Conversation>
  /** Ce que l'agent a retenu dans ce fil (carnet du fil) ; absent d'un preload ancien. */
  conversationMemoire?: (
    id: string
  ) => Promise<Array<{ title: string; body: string; state?: 'depose' | 'inconnu' | 'local' }>>
  /** Retire un fait barré dans le carnet : l'agent ne le relit plus. */
  conversationOublierFait?: (id: string, title: string) => Promise<boolean>
  /** Rouvre le code du début du tour d'un message dans une copie séparée. */
  conversationRevenirAuTour?: (
    id: string,
    messageId: string
  ) => Promise<
    { ok: true; chemin: string; deja: boolean; quand: number } | { ok: false; raison: string }
  >
  /**
   * Importe une session Claude Code de l'inventaire en conversation Autowin. Rend un résumé.
   * fix-ok: cause mesurée des retouches — la signature a suivi le contrat réel du canal
   * `os:conversations:importSession` (ref {id, project} puis résumé avec projectPath optionnel),
   * calé sur le retour effectif de importSession() côté store après le test rouge→vert.
   */
  conversationsImportSession: (ref: {
    id: string
    project: string
  }) => Promise<{ id: string; title: string; messageCount: number; projectPath?: string }>
  conversationsRemove: (id: string) => Promise<boolean>
  /** Suppression en lot : les ids RÉELLEMENT supprimés (inconnus ignorés) et ceux qui ont échoué. */
  conversationsRemoveMany: (ids: readonly string[]) => Promise<IssueMiseEnCorbeille>
  /** Les fils supprimés depuis moins de 30 jours. */
  conversationsCorbeille: () => Promise<ContenuDeLaCorbeille>
  conversationsRestaurer: (id: string) => Promise<IssueRestauration>
  /** Efface un fil de la corbeille pour de bon, avec ses images et ses journaux. */
  conversationsEffacerDefinitivement: (id: string) => Promise<boolean>
  readChatArtifact: (
    conversationId: string,
    turnId: string,
    artifactId: string
  ) => Promise<{
    ok: boolean
    artifact?: ChatArtifact
    encoding?: ArtifactEncoding
    content?: string
    error?: string
  }>
  revealChatArtifact: (
    conversationId: string,
    turnId: string,
    artifactId: string
  ) => Promise<{ ok: boolean; error?: string }>
  /** Stock de veille concurrents : candidats sources + sources muettes de la derniere passe. */
  veilleSnapshot: () => Promise<StockVeille>
  veilleMarquer: (id: string, statut: 'nouveau' | 'ecarte' | 'prompte') => Promise<StockVeille>
  /** Lance la passe INTERNE (scout local) et rend le résultat ; le stock est réécrit côté main. */
  veilleGenerer: (conversationId?: string) => Promise<{ retenus: number; stock: StockVeille }>
  taskManagerSnapshot: () => Promise<TaskManagerSnapshot>
  outlookSnapshot: (force?: boolean) => Promise<unknown>
  outlookOuvrir: (id: string) => Promise<{ ok: boolean; erreur?: string }>
  /** Ouvre une pièce jointe REÇUE (copiée par Outlook dans un dossier temporaire, ouverte par Windows). */
  outlookOuvrirPiece: (
    id: string,
    rang: number | null,
    nom: string
  ) => Promise<{ ok: boolean; erreur?: string }>
  /**
   * Envoie une réponse à un message Outlook, et ses pièces jointes éventuelles.
   * Irréversible : à confirmer avant l'appel.
   *
   * Les pièces voyagent en CONTENU (base64), pas en chemin : un fichier glissé depuis Outlook
   * n'existe pas sur le disque, et Electron ne rend plus `File.path`.
   */
  outlookRepondre: (
    id: string,
    corps: string,
    pieces?: ReadonlyArray<{ nom: string; taille: number; contenuBase64: string }>
  ) => Promise<{ ok: boolean; erreur?: string }>
  /** Marque des messages Outlook comme lus. Ecrit dans la boite : reserve a un geste utilisateur. */
  outlookMarquerLu: (ids: readonly string[]) => Promise<{ ok: boolean; erreur?: string }>
  /**
   * Envoie un message NEUF (adresse + objet + corps, et ses pièces jointes éventuelles).
   * Irréversible : à confirmer avant l'appel.
   *
   * Les pièces voyagent en CONTENU (base64), pas en chemin : un fichier glissé depuis Outlook
   * n'existe pas sur le disque, et Electron ne rend plus `File.path`.
   */
  outlookNouveauMessage: (
    adresse: string,
    objet: string,
    corps: string,
    pieces?: ReadonlyArray<{ nom: string; taille: number; contenuBase64: string }>
  ) => Promise<{ ok: boolean; erreur?: string }>
  taskManagerCreate: (task: unknown) => Promise<ScheduledTask>
  taskManagerUpdate: (id: string, task: unknown) => Promise<ScheduledTask>
  taskManagerRemove: (id: string) => Promise<boolean>
  taskManagerAcknowledge: (alertId: string) => Promise<boolean>
  taskManagerRunNow: (id: string) => Promise<{ started: boolean }>
  // fix-ok: mesure 2026-09-26 — sans ces deux declarations, `npm run typecheck:web` rend 2
  // (TS2339 sur TaskManagerView.tsx:724 et :738) : l'ecran appelle ces deux fonctions du pont.
  /** Coupe (`false`) ou retablit UNE personne d'une regle mails / Teams. */
  taskManagerSetSender: (id: string, key: string, enabled: boolean) => Promise<ScheduledTask>
  /** « Connecter Teams » : le code a saisir sur la page Microsoft, ou la raison de l'echec. */
  taskManagerTeamsConnect: () => Promise<
    | { ok: true; userCode: string; verificationUri: string; expiresAt: number }
    | { ok: false; erreur: string }
  >
  openFolder: (path: string) => Promise<void>
  /** Ouvre un fichier cite par un agent (`[a.ts:80](src/main/a.ts:80)`). Chemin resolu cote main. */
  revealFile: (path: string, line?: number) => Promise<{ ok: boolean; reason?: string }>
  appState: () => Promise<AppSnapshot>
  appCommand: (name: string, args?: Record<string, unknown>) => Promise<CommandResult>
  /** Messages entre fils du même dépôt, envoyés et reçus par ce fil. Lecture seule. */
  messagesEntreFils: (conversationId: string) => Promise<MessageEntreFilsAffiche[]>
  /**
   * Plan de lots d'un fil chef : le voir, et les gestes ; `lot` pour « relancer ».
   * « tous » : tous les plans en un appel, SANS fil, pour ranger la liste.
   */
  plansDeLots: {
    (geste: 'tous'): Promise<ReponsePlansDeLots>
    (
      geste: GestePlanDeLots,
      conversationId: string,
      planId?: string,
      lot?: number
    ): Promise<ReponsePlansDeLots>
    /** Le bouton du workflow intelligent : la sélection devient un plan, et part. */
    (
      geste: 'lancer-selection',
      conversationId: string,
      planId: undefined,
      lot: undefined,
      selection: SelectionAPlanifier
    ): Promise<ReponsePlansDeLots>
  }
  modelesCouncil: (conversationId?: string) => Promise<import('../shared/council').ModeleCouncil[]>
  pilotChat: (
    messages: Array<{
      role: 'user' | 'assistant'
      content: string
      attachments?: ChatAttachment[]
      council?: import('../shared/council').MembreCouncil[]
      tentativeCouncil?: string
      automatique?: boolean
      suiteDuModeAuto?: boolean
    }>,
    conversationId?: string
  ) => Promise<{
    ok: boolean
    cancelled: boolean
    turnId: string
    councilNonEnregistre?: true
    text?: string
    error?: string
    verification?: { complete: boolean; evidence: string }
  }>
  cancelPilotChat: (conversationId: string) => Promise<{ ok: boolean }>
  /** Un tour pilote est-il REELLEMENT en vol cote main pour cette conversation ? */
  pilotChatActive: (
    conversationId: string,
    tentativeCouncil?: string
  ) => Promise<import('../shared/council').EtatTour>
  cancelOrchestration: (conversationId: string) => Promise<{ ok: boolean }>
  injectDirective: (
    conversationId: string,
    directive: string,
    attachments?: ChatAttachment[],
    origine?: 'mode-auto'
  ) => Promise<{
    ok: boolean
    messageId?: string
    /** Refus : pourquoi le texte n'a pas rejoint le tour (il repart en file, rien n'est perdu). */
    motif?: 'vide' | 'commande' | 'hors-tour'
    /** Commande de skill reconnue (`scout`, `judge`…) quand `motif` vaut `commande`. */
    commande?: string
  }>
  /** Déclare, avant l'envoi, qu'une personne a tapé « ultrathink » dans ce texte (seul cas qui monte la réflexion). */
  declarerUltrathinkTape: (texte: string) => Promise<{ ok: boolean }>
  /** Écrit le texte de l'utilisateur sur disque AVANT son envoi — filet contre les textes sans tour. */
  journaliserSaisie: (
    conversationId: string,
    texte: string,
    voie: 'message' | 'orientation',
    origine?: import('../shared/envoi-du-mode-auto').OrigineDeSaisie
  ) => Promise<{ ok: boolean }>

  markResponseDisplayed: (
    conversationId: string,
    content: string
  ) => Promise<{ ok: boolean; eventId: string }>
  onPilotEvent: (
    cb: (e: {
      kind: string
      conversationId?: string
      turnId?: string
      streamId?: string
      actionId?: string
      iteration?: number
      text?: string
      name?: string
      args?: unknown
      ok?: boolean
      data?: unknown
    }) => void
  ) => () => void
  onAppEvent: (
    cb: (e: {
      type: string
      tab?: string
      origin?: string
      scope?: string
      text?: string
      noticeId?: number
      convId?: string
      runPath?: string
      task?: string
      status?: string
      step?: OrchestrationStep
      phase?: { step: string; provider?: string; role?: string }
      deltaStep?: 'exec' | 'judge'
      delta?: string
      /**
       * Activite courante de la phase, hors livrable : « Bash en cours — 2 min 30 s ».
       * Voyage sur `orchestrate-delta` mais dans son propre champ — le texte est la reponse et
       * finit persiste, la note dit seulement que le sous-agent travaille encore.
       */
      note?: string
      /**
       * Fragment du raisonnement du sous-agent (`orchestrate-delta`), a ACCUMULER sous sa phase —
       * jamais a afficher seul comme ligne d'etat (2026-10-13).
       */
      reasoning?: string
      /** Phase en cours quand ce fragment de raisonnement a ete emis. */
      reasoningPhase?: string
      /** Affirmations non verifiees sur lesquelles le cadrage repose (evenement `orchestrate-hypotheses`). */
      hypotheses?: { affirmation: string; source: 'confiance' | 'besoin' }[]
      /** Orientations non lues a la fin d'un tour, renvoyees a l'ecran pour repartir en file (evenement `directives-orphelines`). */
      textes?: string[]
      rangsModeAuto?: number[]
      /** Suite a envoyer dans ce fil, pressee sur la notification de fin de tour (evenement `suite-depuis-notification`). */
      texte?: string
    }) => void
  ) => () => void
  emitIsolatedTestAppEvent: (event: Record<string, unknown> & { type: string }) => Promise<boolean>
  isolatedTestConversationReadCount: (reset?: boolean) => Promise<number>
  conversationRuns: (convId: string) => Promise<RunEntry[]>
  /** Les RUN.md légers qu'un fil a nourris. */
  fichesDuFil: (convId: string) => Promise<FicheDeDemande[]>
  /** La fiche de chaque demande, par fil puis par message. */
  fichesDesDemandes: () => Promise<FichesDesDemandes>
  deleteConversationRun: (
    convId: string,
    path: string
  ) => Promise<{ ok: boolean; kind: 'deleted' | 'detached' }>
  conversationActivity: (convId: string) => Promise<ConvActivityEntry[]>
  runTrace: (path: string) => Promise<OrchestrationStep[] | null>
  setActiveConversation: (convId: string | null) => Promise<{ ok: boolean }>
  listBrains: () => Promise<BrainGraphRef[]>
  loadBrainGraph: (path: string, lod?: number, community?: number) => Promise<VizGraph>
  loadBrainGraphPreview: (path: string, lod?: number) => Promise<VizGraph>
  /** Les deux Brains dans un graphe, reliés par leurs ponts perso → équipe. */
  loadBrainGraphReunis: (lod?: number) => Promise<VizGraph>
  loadBrainThemes: (path: string) => Promise<BrainTheme[]>
  loadBrainThemeNodes: (path: string, themeIds: string[]) => Promise<VizGraph['nodes']>
  loadBrainNeighborhood: (path: string, nodeId: string) => Promise<VizGraph>
  readNodeFile: (path: string, vaultRoot?: string) => Promise<{ path: string; content: string }>
  searchBrain: (path: string, query: string) => Promise<BrainSearchEnvelope>
  refreshBrain: (path: string) => Promise<{ ok: boolean }>
  listInbox: (path: string) => Promise<InboxCandidate[]>
  readInboxCandidateBody: (path: string, id: string) => Promise<{ id: string; body: string }>
  promoteInbox: (path: string, id: string) => Promise<InboxMove>
  rejectInbox: (path: string, id: string) => Promise<InboxMove>
  retractKnowledge: (path: string, id: string) => Promise<InboxMove>
  supersedeKnowledge: (
    path: string,
    obsoleteId: string,
    replacementId: string
  ) => Promise<InboxMove>
  outcomeLearning: () => Promise<{
    mode: 'off' | 'shadow' | 'inbox' | 'auto'
    events: Array<{ kind: string; value: Record<string, unknown> }>
  }>
  outcomeLearningCurations: (
    offset?: number,
    limit?: number
  ) => Promise<{
    events: Array<{ kind: 'curation'; value: Record<string, unknown> }>
    total: number
  }>
  setOutcomeLearningMode: (
    mode: 'off' | 'shadow' | 'inbox' | 'auto'
  ) => Promise<{ mode: 'off' | 'shadow' | 'inbox' | 'auto' }>
  undoOutcomeLearningCuration: (eventId: string) => Promise<InboxMove>
  listRuns: () => Promise<RunEntry[]>
  deleteRun: (path: string) => Promise<{ ok: boolean }>

  getZoomFactor: () => number
  setZoomFactor: (factor: number) => void
}

declare global {
  interface Window {
    api: ChatApi
  }
}
