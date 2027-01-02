import type { DemandeDeTimeline, PageDeTimeline } from '../shared/timeline-multi-fils'
import type {
  ContenuDeLaCorbeille,
  IssueMiseEnCorbeille,
  IssueRestauration
} from '../shared/corbeille-conversations'
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { ApparenceDuPoste } from '../shared/apparence-du-poste'
import type { ReponseServeursMcp, ServeurMcpUtilisateur } from '../main/providers/mcp-servers'
import type { EtatCoffre, ReponseGesteCoffre } from '../main/app/coffre-cles'
import type { InventaireDisque } from '../main/store/inventaire-disque'
import type { Affectation } from '../main/brain/brain-affectation'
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
import type {
  EtatPorteProd,
  NiveauProtectionProd,
  PropositionAutoriteProd
} from '../shared/prod-protection'
import type { DemandeProdPubliee as DemandeAutorisationProd } from '../main/prod/prod-guichet'
import type { GitGraphSnapshot } from '../shared/git-graph'
import type {
  ChatAttachment,
  AgentTopology,
  ExecutionWorkspaceState,
  BrainPersoState,
  BrainAffectationsState,
  BrainReglageState,
  NativePreflightTrace
} from '../shared/preload-contracts'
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
import type { RapportRetention } from '../shared/rapport-retention'
import type {
  ResultatDEnvoiDeFil,
  ResultatExportDeFil,
  ResultatImportDeFil
} from '../shared/export-de-fil'
import type { FicheDeDemande, FichesDesDemandes } from '../shared/fiche-de-demande'
import {
  CANAL_AFFICHAGE_SESSION,
  CANAL_AFFICHAGE_SESSION_MAJ,
  type AffichageSession
} from '../shared/affichage-session'
import type {
  AttenteDeRedemarrage,
  EchecDeMiseAJour,
  IncomingCommit,
  UpdateAction,
  UpdateStrategy
} from '../shared/update-contract'
import type { GitBranchResult, GitReadResult, GitDiffResult } from '../shared/git-read'
import type {
  ProjectListResult,
  ProjectReadResult,
  ProjectWriteResult
} from '../main/fichiers/project-files'
import type {
  TicketItem,
  TicketSourceSummary,
  TicketSourceProfile,
  TicketListRequest,
  TicketPage
} from '../shared/tickets'
import type { TicketGetIpcRequest, TicketUpdateIpcRequest } from '../main/tickets/tickets-ipc'
import type { Conversation, ConversationSummary, ModeleDeConversation } from '../main/store/conversations'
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
  ChangementDeReglage,
  CibleDeLaDemande,
  FilPartage,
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
import type { EtatDiarisation } from '../main/media/diarisation'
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

export interface ClaudeAccountEntry {
  id: string
  displayName: string
  /** Niveau d'abonnement (« team », « max »…) : ce qui distingue deux comptes de meme email. */
  tier: string
  email?: string
  active: boolean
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
import type {
  PersistedCheckpoint,
  CheckpointForkManifest
} from '../main/topologie/wire-checkpoint-fork'
import type { OrchestrationRunState } from '../main/runs/orchestration-state'
import type { CommandResult, AppSnapshot } from '../main/commands/commands'
import type { TraceEventV1, TracePayload } from '../main/activity/trace-event'
import type { SessionMeta, SessionActivity } from '../main/activity/transcripts'
import type { ClaudeHookItem } from '../main/providers/claude-hooks'
import type { ConvActivityEntry } from '../main/activity/conv-activity'
import type { ChatArtifact, ArtifactEncoding } from '../shared/artifacts'
import type { BureauTv, GesteTv, ImageTv, ResultatGeste } from '../main/bureau/hdesk-tv'
import type {
  DemandeCreationBureau,
  ResultatChoixExe,
  ResultatCreationBureau,
  ResultatFermetureGeree,
  ResultatListeBureaux
} from '../shared/hdesk-gestion'
import {
  CANAUX_NAVIGATEUR,
  type ApiNavigateur,
  type EtatNavigateur,
  type RectNavigateur
} from '../shared/navigateur'
import { CANAUX_QUESTION_A_COTE, type ApiQuestionACote } from '../shared/question-a-cote'
import {
  CANAUX_TERMINAL,
  type ApiTerminal,
  type DonneesTerminal,
  type EtatTerminal
} from '../shared/terminal'

/**
 * NAVIGATEUR INTÉGRÉ DU CHAT (lot 2/5) : la forme est celle du contrat `ApiNavigateur`,
 * les noms de canaux viennent de `CANAUX_NAVIGATEUR` — aucun n'est réécrit ici.
 */
const navigateur: ApiNavigateur = {
  etat: (conversationId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.etat, conversationId),
  afficherFil: (conversationId) =>
    ipcRenderer.invoke(CANAUX_NAVIGATEUR.afficherFil, conversationId),
  ouvrir: (conversationId, url) =>
    ipcRenderer.invoke(CANAUX_NAVIGATEUR.ouvrir, conversationId, url),
  naviguer: (ongletId, url) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.naviguer, ongletId, url),
  reculer: (ongletId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.reculer, ongletId),
  avancer: (ongletId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.avancer, ongletId),
  recharger: (ongletId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.recharger, ongletId),
  arreter: (ongletId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.arreter, ongletId),
  activerOnglet: (ongletId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.activerOnglet, ongletId),
  fermerOnglet: (ongletId) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.fermerOnglet, ongletId),
  poserCadre: (rect, zoom) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.poserCadre, rect, zoom),
  basculerMode: (mode) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.basculerMode, mode),
  prendreElementsChoisis: (conversationId) =>
    ipcRenderer.invoke(CANAUX_NAVIGATEUR.prendreElementsChoisis, conversationId),
  reglages: {
    lire: () => ipcRenderer.invoke(CANAUX_NAVIGATEUR.reglagesLire),
    ecrire: (reglages) => ipcRenderer.invoke(CANAUX_NAVIGATEUR.reglagesEcrire, reglages)
  },
  effacerDonnees: () => ipcRenderer.invoke(CANAUX_NAVIGATEUR.effacerDonnees),
  ouvrirDansNavigateurParDefaut: (url) =>
    ipcRenderer.invoke(CANAUX_NAVIGATEUR.ouvrirDansNavigateurParDefaut, url),
  piloter: (conversationId, ordre) =>
    ipcRenderer.invoke(CANAUX_NAVIGATEUR.piloter, conversationId, ordre),
  // Un écouteur par abonnement, retiré par la fonction rendue : un panneau démonté n'écoute plus.
  surEtat: (rappel) => {
    const ecouteur = (_e: unknown, etat: EtatNavigateur): void => rappel(etat)
    ipcRenderer.on(CANAUX_NAVIGATEUR.evenementEtat, ecouteur)
    return () => {
      ipcRenderer.removeListener(CANAUX_NAVIGATEUR.evenementEtat, ecouteur)
    }
  }
}

/** QUESTION À CÔTÉ : les noms de canaux viennent de `CANAUX_QUESTION_A_COTE`. */
const questionACote: ApiQuestionACote = {
  poser: (conversationId, question) =>
    ipcRenderer.invoke(CANAUX_QUESTION_A_COTE.poser, conversationId, question),
  annuler: (conversationId) => ipcRenderer.invoke(CANAUX_QUESTION_A_COTE.annuler, conversationId)
}

/**
 * TERMINAL INTÉGRÉ DU CHAT (lot 3/3) : la forme est celle du contrat `ApiTerminal`, les
 * noms de canaux viennent de `CANAUX_TERMINAL`. Un écouteur par abonnement, retiré par la fonction
 * rendue : un panneau démonté n'écoute plus.
 */
const terminal: ApiTerminal = {
  etat: (conversationId) => ipcRenderer.invoke(CANAUX_TERMINAL.etat, conversationId),
  ouvrir: (conversationId, taille) =>
    ipcRenderer.invoke(CANAUX_TERMINAL.ouvrir, conversationId, taille),
  ecrire: (terminalId, donnees) => ipcRenderer.invoke(CANAUX_TERMINAL.ecrire, terminalId, donnees),
  redimensionner: (terminalId, taille) =>
    ipcRenderer.invoke(CANAUX_TERMINAL.redimensionner, terminalId, taille),
  fermer: (terminalId) => ipcRenderer.invoke(CANAUX_TERMINAL.fermer, terminalId),
  tampon: (terminalId) => ipcRenderer.invoke(CANAUX_TERMINAL.tampon, terminalId),
  surDonnees: (rappel) => {
    const ecouteur = (_e: unknown, morceau: DonneesTerminal): void => rappel(morceau)
    ipcRenderer.on(CANAUX_TERMINAL.evenementDonnees, ecouteur)
    return () => {
      ipcRenderer.removeListener(CANAUX_TERMINAL.evenementDonnees, ecouteur)
    }
  },
  surEtat: (rappel) => {
    const ecouteur = (_e: unknown, etat: EtatTerminal): void => rappel(etat)
    ipcRenderer.on(CANAUX_TERMINAL.evenementEtat, ecouteur)
    return () => {
      ipcRenderer.removeListener(CANAUX_TERMINAL.evenementEtat, ecouteur)
    }
  }
}

/** API exposée au renderer — chaque méthode a un handler main réel. */
const api = {
  captureTestPage: (): Promise<string> => ipcRenderer.invoke('app:test:capture-page'),
  /** L'image de l'élément désigné par Alt+clic, en adresse `data:` ; `null` si rien à capturer. */
  capturerElement: (rect: RectNavigateur): Promise<string | null> =>
    ipcRenderer.invoke('app:capturer-element', rect),
  seedArtifactPreviewsTest: (
    htmlOnly = false
  ): Promise<{ conversationId: string; turnId: string }> =>
    ipcRenderer.invoke('app:test:seed-artifact-previews', htmlOnly),
  storageMigration: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke('app:storage-migration'),
  completeStorageMigration: (): Promise<boolean> =>
    ipcRenderer.invoke('app:storage-migration-complete'),
  /** Le compte du poste : qui est « moi » dans la tuile Performance. */
  identiteUtilisateur: (): Promise<string> => ipcRenderer.invoke('app:identite-utilisateur'),
  // Petite TV du bureau cache (lecture seule)
  hdeskTvBureaux: (conversationId?: string): Promise<BureauTv[]> =>
    ipcRenderer.invoke('hdesk:tv:bureaux', conversationId),
  hdeskTvImage: (id: string): Promise<ImageTv> => ipcRenderer.invoke('hdesk:tv:image', id),
  hdeskTvArreter: (): Promise<void> => ipcRenderer.invoke('hdesk:tv:arreter'),
  hdeskTvAct: (geste: GesteTv): Promise<ResultatGeste> => ipcRenderer.invoke('hdesk:tv:act', geste),
  hdeskTvBasculer: (id: string): Promise<{ ok: boolean; message?: string }> =>
    ipcRenderer.invoke('hdesk:tv:basculer', id),
  // Vue « Bureaux cachés » : tous les bureaux, fermer (fil lu dans la fiche), créer.
  hdeskGestionBureaux: (): Promise<ResultatListeBureaux> =>
    ipcRenderer.invoke('hdesk:gestion:bureaux'),
  hdeskGestionFermer: (id: string): Promise<ResultatFermetureGeree> =>
    ipcRenderer.invoke('hdesk:gestion:fermer', id),
  hdeskGestionCreer: (demande: DemandeCreationBureau): Promise<ResultatCreationBureau> =>
    ipcRenderer.invoke('hdesk:gestion:creer', demande),
  hdeskGestionChoisirExe: (): Promise<ResultatChoixExe> =>
    ipcRenderer.invoke('hdesk:gestion:choisirExe'),
  // Navigateur intégré du chat : `window.api.navigateur`, typé par `ApiNavigateur`.
  navigateur,
  questionACote,
  // Terminal intégré du chat : `window.api.terminal`, typé par `ApiTerminal`.
  terminal,
  // Phrase de passe de production. Elle part de l'ecran vers le processus principal et n'en revient
  // JAMAIS : aucune de ces trois fonctions ne rend la phrase, seulement un etat, un refus ou un
  // jeton opaque borne a une cible, une operation et cinq minutes.
  prodPassphraseEtat: (): Promise<EtatPhraseProd> => ipcRenderer.invoke('prod:passphrase:etat'),
  // La phrase ACTUELLE n'est exigee que pour en CHANGER : sans elle, la protection se desactiverait
  // en la reecrivant par-dessus. Elle part vers le processus principal et n'en revient jamais.
  prodPassphraseDefinir: (
    phrase: string,
    phraseActuelle?: string
  ): Promise<ReponseDefinitionPhrase> =>
    ipcRenderer.invoke('prod:passphrase:definir', phrase, phraseActuelle),
  // Etat et niveau de la protection : ce que l'ecran de reglages affiche, et le seul moyen de
  // changer le niveau. Aucun secret ne transite par ces deux canaux.
  prodPorteEtat: (): Promise<EtatPorteProd> => ipcRenderer.invoke('prod:porte:etat'),
  // Liste de production PROPOSÉE depuis le catalogue SQL : un contenu à recopier, rien n'est écrit.
  prodAutoriteProposition: (): Promise<PropositionAutoriteProd> =>
    ipcRenderer.invoke('prod:autorite:proposition'),
  prodPorteNiveau: (niveau: NiveauProtectionProd): Promise<{ ok: boolean; erreur?: string }> =>
    ipcRenderer.invoke('prod:porte:niveau', niveau),
  prodPassphraseAutoriser: (
    phrase: string,
    demande: { cible: string; operation: string }
  ): Promise<ReponseAutorisationProd> =>
    ipcRenderer.invoke('prod:passphrase:autoriser', phrase, demande),
  // Autorisation de production : la demande ARRIVE du processus principal (un outil est bloque),
  // l'ecran la presente, et seul un JETON opaque repart. La phrase, elle, ne passe jamais par ici.
  onProdAutorisationDemandee: (cb: (demande: DemandeAutorisationProd) => void): (() => void) => {
    const handler = (_e: unknown, demande: DemandeAutorisationProd): void => cb(demande)
    ipcRenderer.on('prod:autorisation:demandee', handler)
    return () => ipcRenderer.removeListener('prod:autorisation:demandee', handler)
  },
  onProdAutorisationClose: (cb: (id: string) => void): (() => void) => {
    const handler = (_e: unknown, id: string): void => cb(id)
    ipcRenderer.on('prod:autorisation:close', handler)
    return () => ipcRenderer.removeListener('prod:autorisation:close', handler)
  },
  prodAutorisationDeposer: (id: string, jeton: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('prod:autorisation:deposer', id, jeton),
  // Le clic « continuer » du niveau CONFIRMATION. Aucun secret : c'est le clic qui autorise.
  prodAutorisationConfirmer: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('prod:autorisation:confirmer', id),
  prodAutorisationAnnuler: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('prod:autorisation:annuler', id),
  prodAutorisationEnAttente: (): Promise<DemandeAutorisationProd[]> =>
    ipcRenderer.invoke('prod:autorisation:en-attente'),
  // Orchestration disciplinée
  orchestrate: (
    task: string,
    conversationId?: string
  ): Promise<{ ok: boolean; result?: OrchestrationResult; error?: string }> =>
    ipcRenderer.invoke('os:orchestrate', task, conversationId),
  onOrchestrateStep: (cb: (step: OrchestrationStep) => void): (() => void) => {
    const handler = (_e: unknown, step: OrchestrationStep): void => cb(step)
    ipcRenderer.on('orchestrate:step', handler)
    return () => ipcRenderer.removeListener('orchestrate:step', handler)
  },
  // #4 — résultat du diagnostic de démarrage (émis seulement si dégradé) → bannière.
  onPreflight: (cb: (result: PreflightResult) => void): (() => void) => {
    const handler = (_e: unknown, result: PreflightResult): void => cb(result)
    ipcRenderer.on('preflight:result', handler)
    return () => ipcRenderer.removeListener('preflight:result', handler)
  },
  getPreflight: (): Promise<PreflightResult | null> => ipcRenderer.invoke('preflight:current'),
  // Source control — lecture git READ-ONLY (statut, branche, changements, historique). Aucune action git.
  getGitState: (repoPath?: string): Promise<GitReadResult> =>
    ipcRenderer.invoke('git:read', repoPath),
  // La seule branche courante (badge du chat), lue sans processus git.
  getGitBranch: (repoPath?: string): Promise<GitBranchResult> =>
    ipcRenderer.invoke('git:branch', repoPath),
  getGitBranches: (repoPath?: string): Promise<string[]> =>
    ipcRenderer.invoke('git:branches', repoPath),
  checkoutGitBranch: (
    branch: string,
    repoPath?: string
  ): Promise<{ ok: true; branch: string } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('git:checkout', branch, repoPath),
  /*
    Le glisser-deposer du graphe. Le renderer envoie un GESTE, jamais une commande : c'est le
    processus principal qui construit la ligne git, apres liste blanche.
  */
  runGitAction: (
    demande:
      | { type: 'merge'; source: string; cible: string }
      | { type: 'cherry-pick'; commit: string; cible: string },
    repoPath?: string
  ): Promise<{ ok: true; commande: string; sortie: string } | { ok: false; raison: string }> =>
    ipcRenderer.invoke('git:action', demande, repoPath),
  conversationGitState: (conversationId: string): Promise<GitReadResult> =>
    ipcRenderer.invoke('git:conversationRead', conversationId),
  conversationGitDiff: (
    conversationId: string,
    path: string,
    workspaceRoot: string
  ): Promise<GitDiffResult> =>
    ipcRenderer.invoke('git:conversationDiff', conversationId, path, workspaceRoot),
  getGitDiff: (path: string, repoPath?: string): Promise<GitDiffResult> =>
    ipcRenderer.invoke('git:diff', path, repoPath),
  pickGitRepo: (): Promise<string | null> => ipcRenderer.invoke('git:pickRepo'),
  // « Créer l'historique local » : l'écran ne donne que le fil, le principal en déduit le dossier.
  historiqueLocalEtat: (
    conversationId: string
  ): Promise<import('../shared/historique-local').EtatHistoriqueLocal> =>
    ipcRenderer.invoke('historique-local:etat', conversationId),
  historiqueLocalCreer: (
    conversationId: string
  ): Promise<import('../shared/historique-local').HistoriqueLocalCree> =>
    ipcRenderer.invoke('historique-local:creer', conversationId),
  // Bouton « Lancer » du panneau Fichiers : le principal choisit le dossier ET la commande.
  lancementEtat: (
    conversationId: string
  ): Promise<import('../shared/scripts-copie').EtatLancement> =>
    ipcRenderer.invoke('lancement:etat', conversationId),
  lancementDemarrer: (
    conversationId: string
  ): Promise<import('../shared/scripts-copie').EtatLancement> =>
    ipcRenderer.invoke('lancement:demarrer', conversationId),
  lancementArreter: (
    conversationId: string
  ): Promise<import('../shared/scripts-copie').EtatLancement> =>
    ipcRenderer.invoke('lancement:arreter', conversationId),
  onLancement: (
    cb: (maj: {
      conversationId: string
      etat: import('../shared/scripts-copie').EtatLancement
    }) => void
  ): (() => void) => {
    const handler = (
      _e: unknown,
      maj: { conversationId: string; etat: import('../shared/scripts-copie').EtatLancement }
    ): void => cb(maj)
    ipcRenderer.on('lancement:maj', handler)
    return () => ipcRenderer.removeListener('lancement:maj', handler)
  },
  // Le guide au-dessus de la saisie : où en est le projet du fil, et son essai.
  guideLire: (
    conversationId: string
  ): Promise<import('../shared/guide-du-projet').LectureDuGuide> =>
    ipcRenderer.invoke('guide:lire', conversationId),
  guideEssayer: (
    conversationId: string,
    accord?: string
  ): Promise<import('../shared/guide-du-projet').EtatDeLEssai> =>
    ipcRenderer.invoke('guide:essayer', conversationId, accord),
  guideArreter: (
    conversationId: string
  ): Promise<import('../shared/guide-du-projet').EtatDeLEssai> =>
    ipcRenderer.invoke('guide:arreter', conversationId),
  onGuideEssai: (
    cb: (maj: {
      conversationId: string
      essai: import('../shared/guide-du-projet').EtatDeLEssai
    }) => void
  ): (() => void) => {
    const handler = (
      _e: unknown,
      maj: { conversationId: string; essai: import('../shared/guide-du-projet').EtatDeLEssai }
    ): void => cb(maj)
    ipcRenderer.on('guide:essai', handler)
    return () => ipcRenderer.removeListener('guide:essai', handler)
  },
  // Onglet « Projet » : arborescence + editeur. Chemins RELATIFS ; la racine vit cote principal.
  // `conversationId` : la racine devient le CWD de cette conversation (resolu cote principal).
  projectRoot: (conversationId?: string): Promise<string> =>
    ipcRenderer.invoke('project:root', conversationId),
  openProjectInVscode: (
    conversationId?: string
  ): Promise<{ ok: true; installe: boolean } | { ok: false; raison: string }> =>
    ipcRenderer.invoke('project:openInVscode', conversationId),
  fichierExiste: (path: string, base?: string): Promise<boolean | null> =>
    ipcRenderer.invoke('fs:exists', path, base),
  listProjectDir: (path?: string, conversationId?: string): Promise<ProjectListResult> =>
    ipcRenderer.invoke('project:list', path ?? '', conversationId),
  readProjectFile: (path: string, conversationId?: string): Promise<ProjectReadResult> =>
    ipcRenderer.invoke('project:read', path, conversationId),
  writeProjectFile: (
    path: string,
    content: string,
    conversationId?: string
  ): Promise<ProjectWriteResult> =>
    ipcRenderer.invoke('project:write', path, content, conversationId),
  // Vue Tests (multi-projets) : registre de racines + execution du harnais du projet demande.
  testProjects: () => ipcRenderer.invoke('tests:projects'),
  saveTestProjects: (projects: Array<{ root: string; label?: string }>) =>
    ipcRenderer.invoke('tests:saveProjects', projects),
  pickTestProject: (): Promise<string | null> => ipcRenderer.invoke('tests:pickProject'),
  testBlocs: (root: string) => ipcRenderer.invoke('tests:blocs', root),
  /** `filter` : un motif de fichier, ou les chemins d'un bloc. */
  runProjectTests: (root: string, filter?: string | string[]) =>
    ipcRenderer.invoke('tests:run', root, filter),
  // Onglet Latence : rapport LU du journal de jalons de tour (lecture seule, cote main).
  perfTurnLatency: (derniers?: number) => ipcRenderer.invoke('perf:turnLatency', derniers),
  perfGels: (derniers?: number) => ipcRenderer.invoke('perf:gels', derniers),
  /** Ce qu'Autowin occupe sur le disque, par famille, plus le menage deja fait au demarrage. */
  osDiskUsage: (): Promise<InventaireDisque> => ipcRenderer.invoke('os:disk-usage'),
  // Mesures d'arene deja journalisees, agregees par workflow (lecture seule, aucun rejeu).
  arenaDuelsParWorkflow: (derniers?: number) =>
    ipcRenderer.invoke('arena:duelsParWorkflow', derniers),
  // Résultats RÉELS de chaque workflow, relus dans la trace causale (lecture seule).
  workflowResultatsReels: () => ipcRenderer.invoke('workflows:resultatsReels'),
  // Depose une tache longue du thread d'interface dans le journal de gels commun.
  // fix-ok: cause mesurée 2026-10-22 — sans `detail`, le gel du fil arrivait au main sans ses messages (rendu-long.messages.test.tsx rouge) ; le pont du canal mémoire à part est retiré avec lui.
  // `detail` : messages du fil mesures pendant un gel du fil, ou lignes redessinees et
  // declencheurs de la liste des conversations ; relus champ par champ par le main.
  signalerGelRenderer: (
    dureeMs: number,
    etiquette?: string,
    detail?: { messages?: unknown[]; liste?: unknown }
  ) => ipcRenderer.invoke('perf:gelRenderer', dureeMs, etiquette, detail),
  getAutoClose: (): Promise<{ enabled: boolean; gitApresFil?: boolean; last?: AutoCloseReport }> =>
    ipcRenderer.invoke('run:autoClose:get'),
  setAutoClose: (enabled: boolean): Promise<{ enabled: boolean; last?: AutoCloseReport }> =>
    ipcRenderer.invoke('run:autoClose:set', enabled),
  setGitApresFil: (
    enabled: boolean
  ): Promise<{ enabled: boolean; gitApresFil: boolean; last?: AutoCloseReport }> =>
    ipcRenderer.invoke('run:gitApresFil:set', enabled),
  // Survie niveau 2 : tours restés inachevés (app fermée pendant l'exécution) + leur journal.
  unfinishedTurns: (): Promise<
    Array<{ conversationId: string; turnId: string; events: number; updatedAt: number }>
  > => ipcRenderer.invoke('runs:unfinishedTurns'),
  turnJournal: (conversationId: string, turnId: string): Promise<Array<Record<string, unknown>>> =>
    ipcRenderer.invoke('runs:turnJournal', conversationId, turnId),
  /**
   * La consigne laissée avant un redémarrage demandé par l'agent (`restart_app`).
   * Rendue UNE SEULE FOIS : le main l'efface en la lisant.
   */
  repriseEnAttente: (): Promise<{
    conversationId: string
    consigne: string
    raison?: string
    poseeA: number
  } | null> => ipcRenderer.invoke('app:reprise-en-attente'),
  /**
   * Couleur des boutons réduire / agrandir / fermer, dessinés par Windows et hors d'atteinte des
   * feuilles de style. Le renderer l'envoie parce que lui seul sait ce que vaut `--text` dans le
   * thème courant. Rend `false` sur une plateforme sans overlay de barre de titre : ce n'est pas
   * une panne, et l'appelant n'a rien à en faire.
   */
  /**
   * Ce que l'OS montre des runs en cours (jauge de barre des tâches, texte de l'icône de
   * notification). Le renderer est le seul à tenir la liste des runs vivants.
   */
  signalerRunsVivants: (etat: {
    runsActifs: number
    etapesFaites: number
    etapesTotales: number
  }): Promise<boolean> => ipcRenderer.invoke('os:presence', etat),
  /** Connecté à distance ? Sur un écran de téléphone ? (`affichage-session.ts`) */
  affichageSession: (): Promise<AffichageSession> => ipcRenderer.invoke(CANAL_AFFICHAGE_SESSION),
  onAffichageSession: (cb: (etat: AffichageSession) => void): (() => void) => {
    const h = (_e: unknown, etat: AffichageSession): void => cb(etat)
    ipcRenderer.on(CANAL_AFFICHAGE_SESSION_MAJ, h)
    return () => ipcRenderer.removeListener(CANAL_AFFICHAGE_SESSION_MAJ, h)
  },
  /** La mascotte du bureau est-elle affichée ? Le moteur garde le choix. */
  mascotteAffichee: (): Promise<boolean> => ipcRenderer.invoke('os:mascotte'),
  /** L'interrupteur de Settings · Interface : rend le choix tel que le moteur l'a enregistré. */
  afficherMascotte: (affichee: boolean): Promise<boolean> =>
    ipcRenderer.invoke('os:mascotte:afficher', affichee),
  /** Le style de la mascotte : le magicien ou la bille basique. */
  styleMascotte: (): Promise<'magicien' | 'basique' | 'machine' | 'panda' | 'claude'> =>
    ipcRenderer.invoke('os:mascotte:style'),
  /** Le choix de Settings · Interface : rend le style tel que le moteur l'a enregistré. */
  choisirStyleMascotte: (
    style: 'magicien' | 'basique' | 'machine' | 'panda' | 'claude'
  ): Promise<'magicien' | 'basique' | 'machine' | 'panda' | 'claude'> =>
    ipcRenderer.invoke('os:mascotte:choisir-style', style),
  /** Le thème appliqué, pour que la mascotte passe en machine sous le thème NieR. */
  themeMascotte: (theme: string): Promise<boolean> =>
    ipcRenderer.invoke('os:mascotte:theme', theme),
  /** La vraie page de la mascotte, pour l'accueil d'un fil vide. */
  mascottePage: (): Promise<{ html: string; largeur: number; hauteur: number }> =>
    ipcRenderer.invoke('os:mascotte:page'),
  /** La feuille d'humeur à poser sur cette page. */
  mascotteFeuilleAccueil: (humeur: string, agents: number): Promise<string> =>
    ipcRenderer.invoke('os:mascotte:feuille-accueil', humeur, agents),
  setTitlebarSymbolColor: (couleur: string): Promise<boolean> =>
    ipcRenderer.invoke('app:titlebar-symbol-color', couleur),
  // Ce que repond `prefers-color-scheme` dans l'app : la base du theme Autowin, pas celle de Windows.
  setColorScheme: (schema: 'dark' | 'light'): Promise<boolean> =>
    ipcRenderer.invoke('app:color-scheme', schema),
  // Les couleurs du thème choisi, pour la carte de fin de tour en bas à droite.
  setPaletteCarteFinDeTour: (palette: Record<string, string>): Promise<boolean> =>
    ipcRenderer.invoke('app:carte-fin-de-tour-palette', palette),
  // La langue choisie dans Settings · Interface, pour la langue des réponses de l'agent.
  setLangue: (langue: 'fr' | 'en'): Promise<'fr' | 'en'> =>
    ipcRenderer.invoke('app:langue:ecrire', langue),
  // Le thème et l'apparence gardés dans un fichier : le stockage local dépend du port de l'interface.
  lireApparence: (): Promise<ApparenceDuPoste | null> => ipcRenderer.invoke('app:apparence:lire'),
  ecrireApparence: (apparence: ApparenceDuPoste): Promise<void> =>
    ipcRenderer.invoke('app:apparence:ecrire', apparence),
  // Auto-update git au démarrage.
  checkUpdate: (): Promise<{
    available: boolean
    behind: number
    branch?: string
    reference?: string
    dirty?: boolean
    strategies?: UpdateStrategy[]
    /** Fichiers sur lesquels l'intégration buterait contre les commits locaux (sonde sans effet). */
    conflitsPrevus?: string[]
    /** Commits qui arriveront (auteur, date, sujet, fichiers) — absent si git n'a pas pu les lire. */
    incoming?: IncomingCommit[]
    /** Une mise à jour tourne en ce moment dans le processus principal (page rechargée entre-temps). */
    applying?: UpdateAction
    /** Le dernier échec retenu par le processus principal : il survit au rechargement de la page. */
    lastFailure?: EchecDeMiseAJour
    /** Mise à jour posée, l'app attend pour redémarrer. */
    attenteRedemarrage?: AttenteDeRedemarrage
    error?: string
  }> => ipcRenderer.invoke('update:check'),
  applyUpdate: (
    strategy?: UpdateStrategy
  ): Promise<{
    ok: boolean
    relaunch?: boolean
    reload?: boolean
    effect?: 'none' | 'reload' | 'relaunch'
    npmInstalled?: boolean
    error?: string
    strategy?: UpdateStrategy
    /** Rien n'a ete touche : il manque une intention explicite. Ce n'est pas un echec. */
    needsChoice?: boolean
    strategies?: UpdateStrategy[]
    /** Fichiers en conflit lus par la fusion simulee : rien n'a ete ecrit. */
    conflits?: string[]
    /** Mise à jour posée, l'app attend pour redémarrer. */
    attenteRedemarrage?: AttenteDeRedemarrage
  }> => ipcRenderer.invoke('update:apply', strategy),
  ticketSources: (): Promise<TicketSourceSummary[]> => ipcRenderer.invoke('tickets:sources'),
  saveTicketSource: (profile: TicketSourceProfile): Promise<TicketSourceSummary[]> =>
    ipcRenderer.invoke('tickets:source:save', profile),
  listTickets: (request: TicketListRequest): Promise<TicketPage> =>
    ipcRenderer.invoke('tickets:list', request),
  getTicket: (request: TicketGetIpcRequest): Promise<TicketItem> =>
    ipcRenderer.invoke('tickets:get', request),
  updateTicket: (request: TicketUpdateIpcRequest): Promise<TicketItem> =>
    ipcRenderer.invoke('tickets:update', request),
  cancelTickets: (requestId: string): Promise<boolean> =>
    ipcRenderer.invoke('tickets:cancel', requestId),
  listTicketPeople: (source: unknown): Promise<string[]> =>
    ipcRenderer.invoke('tickets:people', source),
  // Cockpit worktree (volet A) — activité des copies isolées par agent (frise + journal).
  getWorktreeActivity: (conversationId?: string): Promise<WorktreeAgentActivity[]> =>
    ipcRenderer.invoke('worktree:activity', conversationId),
  /** Travaux termines mais jamais publies — lecture seule, sur geste explicite. */
  getTravauxNonPublies: (): Promise<
    Array<{
      agentId: string
      date: string
      fichiers: string[]
      /** Verdict DERIVE (pas stocke) : a-reprendre / trie / sans-valeur. */
      verdict?: 'a-reprendre' | 'trie' | 'sans-valeur' | 'inconnu'
    }>
  > => ipcRenderer.invoke('worktree:travaux-non-publies'),
  /** Les travaux finis qui entrent dans leur projet (contrôles en cours ou en file). */
  getIntegrationsEnCours: (): Promise<
    import('../shared/integration-en-cours').IntegrationEnCours[]
  > => ipcRenderer.invoke('chat:integrations'),
  /** Dernier rapport du balayage de retention — lecture seule, ne declenche aucune passe. */
  getRapportRetention: (): Promise<RapportRetention | undefined> =>
    ipcRenderer.invoke('worktree:rapport-retention'),
  getPatchTravailNonPublie: (agentId: string): Promise<{ patch: string; tronque: boolean }> =>
    ipcRenderer.invoke('worktree:patch-non-publie', agentId),
  getWorktreeStatus: (): Promise<WorktreeRuntimeStatus> => ipcRenderer.invoke('worktree:status'),
  getWorktreeConflictDiff: (agentId: string): Promise<WorktreeConflictDiffResult> =>
    ipcRenderer.invoke('worktree:conflict-diff', agentId),
  resolveWorktreeConflict: (
    agentId: string,
    choice: WorktreeConflictResolutionChoice
  ): Promise<WorktreeConflictResolutionResult> =>
    ipcRenderer.invoke('worktree:resolve-conflict', agentId, choice),
  retryWorktreeRecovery: (agentId: string): Promise<WorktreeAgentActivity | undefined> =>
    ipcRenderer.invoke('worktree:retry-recovery', agentId),
  discardHeldWorktree: (agentId: string): Promise<boolean> =>
    ipcRenderer.invoke('worktree:discard-held', agentId),
  preserveReleaseWorktree: (
    agentId: string
  ): Promise<{ outcome: string; branche?: string; detail?: string }> =>
    ipcRenderer.invoke('worktree:preserve-release', agentId),
  setWorktreeFixture: (fixture: {
    activity: WorktreeAgentActivity[]
    status: WorktreeRuntimeStatus
  }): Promise<boolean> => ipcRenderer.invoke('app:test:worktree-fixture', fixture),
  onWorktreeActivity: (cb: (activity: WorktreeAgentActivity[]) => void): (() => void) => {
    const handler = (_e: unknown, activity: WorktreeAgentActivity[]): void => cb(activity)
    ipcRenderer.on('worktree:activity-changed', handler)
    return () => ipcRenderer.removeListener('worktree:activity-changed', handler)
  },
  // #5 — le wizard first-run re-vérifie la config à la demande (force=true pour le bouton).
  repairPreflight: (checkId: string): Promise<PreflightRepairOutcome> =>
    ipcRenderer.invoke('preflight:repair', checkId),
  recheckPreflight: (force?: boolean): Promise<PreflightResult> =>
    ipcRenderer.invoke('preflight:recheck', force),
  /** Réglages › Diagnostic : les outils qui bloquent le plus de fils, et les gênes signalées. */
  genesDesAgents: (): Promise<import('../shared/genes').GenesDesAgents> =>
    ipcRenderer.invoke('preflight:genes'),
  /** L'app arrête-t-elle une commande figée ? Avec `permis`, l'enregistre d'abord. */
  attentesAgir: (permis?: boolean): Promise<boolean> => ipcRenderer.invoke('attentes:agir', permis),
  /** Le moteur qui tourne contient-il encore les sources ? Voir `shared/moteur-perime`. */
  etatDuMoteur: (): Promise<import('../shared/moteur-perime').EtatDuMoteurAffiche> =>
    ipcRenderer.invoke('os:moteur:etat'),
  /** Redémarrer dès la fin des agents en cours, ou laisser repartir ceux que l'attente retient. */
  redemarrerLeMoteur: (
    geste: import('../shared/moteur-perime').GesteDeRedemarrage
  ): Promise<{ ok: boolean }> => ipcRenderer.invoke('os:moteur:redemarrer', geste),
  /** Opt-in persistant du pilote de routage shadow (mesure verte/coût par route). */
  shadowRoutingPilot: (): Promise<ShadowRoutingPilotState> =>
    ipcRenderer.invoke('os:shadowRoutingPilot:get'),
  setShadowRoutingPilot: (enabled: boolean): Promise<ShadowRoutingPilotState> =>
    ipcRenderer.invoke('os:shadowRoutingPilot:set', enabled),
  // Config par rôle
  workflowProfiles: (): Promise<WorkflowProfilesFile> =>
    ipcRenderer.invoke('os:workflowProfiles:get'),
  workflowProfileNotice: (): Promise<{ id: number; text: string } | null> =>
    ipcRenderer.invoke('os:workflowProfiles:notice'),
  workflowProfileAcknowledgeNotice: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('os:workflowProfiles:acknowledgeNotice', id),
  workflowProfileSave: (profile: unknown): Promise<WorkflowProfilesFile> =>
    ipcRenderer.invoke('os:workflowProfiles:upsert', profile),
  workflowProfileRemove: (id: string): Promise<WorkflowProfilesFile> =>
    ipcRenderer.invoke('os:workflowProfiles:remove', id),
  workflowProfileSelect: (id: string | null): Promise<WorkflowProfilesFile> =>
    ipcRenderer.invoke('os:workflowProfiles:select', id),
  // `id` nul = tout le fichier ; un id = ce seul workflow, pour en partager un sans donner le reste.
  workflowProfilesExport: (id: string | null): Promise<unknown> =>
    ipcRenderer.invoke('os:workflowProfiles:export', id),
  workflowProfilesImport: (): Promise<unknown> => ipcRenderer.invoke('os:workflowProfiles:import'),
  getGitGraph: (repoPath?: string): Promise<GitGraphSnapshot> =>
    ipcRenderer.invoke('git:graph', repoPath),
  checkWorkflowGraph: (graph: unknown): Promise<unknown> =>
    ipcRenderer.invoke('os:workflowGraph:check', graph),
  roles: (): Promise<Record<Role, RoleBinding>> => ipcRenderer.invoke('os:roles'),
  semanticTimeline: (conversationId: string): Promise<SemanticTemporalProjectionV1> =>
    ipcRenderer.invoke('os:semanticTimeline', conversationId),
  setRole: (
    role: string,
    provider: string,
    model?: string,
    reasoningEffort?: string
  ): Promise<Record<Role, RoleBinding>> =>
    ipcRenderer.invoke('os:setRole', role, provider, model, reasoningEffort),
  models: (force = false): Promise<ImportedModel[]> => ipcRenderer.invoke('os:models:list', force),
  fabricNodes: (): Promise<FabricNodeSummary[]> => ipcRenderer.invoke('os:fabric:list'),
  installIsolatedFabricFixture: (): Promise<{
    summary: FabricNodeSummary
    model: ImportedModel
  }> => ipcRenderer.invoke('app:test:fabric-fixture:install'),
  // Résultat d'exécution provider — hétérogène par construction (`ProviderAdapter['send']` délègue
  // au provider réel, dont la forme du résultat varie ; aucun oracle local ne le contraint).
  sendIsolatedFabricFixture: (execution = false): Promise<unknown> =>
    ipcRenderer.invoke('app:test:fabric-fixture:send', execution),
  refreshFabricNode: (nodeId: string): Promise<FabricNodeSummary> =>
    ipcRenderer.invoke('os:fabric:refresh', nodeId),
  checkpointForks: (): Promise<Array<PersistedCheckpoint<OrchestrationRunState>>> =>
    ipcRenderer.invoke('os:checkpointForks:list'),
  createCheckpointFork: (
    checkpointId: string,
    forkId: string
  ): Promise<CheckpointForkManifest<OrchestrationRunState>> =>
    ipcRenderer.invoke('os:checkpointFork:create', checkpointId, forkId),
  shadowRouteRecommendation: (
    phase: string,
    champion: { provider: string; model: string }
  ): Promise<ShadowRouteResult> => ipcRenderer.invoke('os:shadowRoute:recommend', phase, champion),
  /** `compteDuFil` : le compte Claude choisi pour le fil ouvert, dont la barre doit parler. */
  modelQuotas: (force = false, compteDuFil?: string): Promise<ModelQuotaSnapshot> =>
    ipcRenderer.invoke('os:models:quotas', force, compteDuFil),
  /** La marge de chaque compte ; `fil` : le fil ouvert, pour marquer le compte qui a pris le relais. */
  margesDesComptes: (fil?: string): Promise<MargeDuCompte[]> =>
    ipcRenderer.invoke('os:models:marges', fil),
  /** Le compte dont partent les tokens du fil ; rien quand ce fournisseur n'en nomme aucun. */
  compteEnService: (fournisseur: string, fil?: string): Promise<CompteEnService | undefined> =>
    ipcRenderer.invoke('os:models:compteEnService', fournisseur, fil),
  /** `compteDuFil` : même compte que `modelQuotas`. */
  claudeResets: (compteDuFil?: string): Promise<ClaudeResetsStatus> =>
    ipcRenderer.invoke('os:claude:resets', compteDuFil),
  /** CONSOMME le reset : appelé seulement après confirmation explicite de l'utilisateur. */
  claudeResetClaim: (grantId: string, compteDuFil?: string): Promise<ClaudeResetClaimResult> =>
    ipcRenderer.invoke('os:claude:resets:claim', grantId, compteDuFil),
  profiles: (): Promise<AutowinProfile[]> => ipcRenderer.invoke('os:profiles:list'),
  saveProfile: (profile: unknown): Promise<AutowinProfile[]> =>
    ipcRenderer.invoke('os:profiles:save', profile),
  applyProfile: (id: string): Promise<{ topology: AgentTopology }> =>
    ipcRenderer.invoke('os:profiles:apply', id),
  deleteProfile: (id: string): Promise<AutowinProfile[]> =>
    ipcRenderer.invoke('os:profiles:delete', id),
  providerLogin: (provider: string): Promise<{ ok: true }> =>
    ipcRenderer.invoke('os:providerLogin', provider),
  /** Compte Claude propre a une conversation (`null` = compte de l'application). */
  conversationSetClaudeAccount: (id: string, accountId: string | null): Promise<string | null> =>
    ipcRenderer.invoke('os:conversations:setClaudeAccount', id, accountId),
  /** Modele propre a une conversation (`provider === null` = modele par defaut de l'application). */
  conversationSetModel: (
    id: string,
    provider: string | null,
    model?: string,
    reasoningEffort?: string
  ): Promise<ModeleDeConversation | null> =>
    ipcRenderer.invoke('os:conversations:setModel', id, provider, model, reasoningEffort),
  /** null rétablit « Identique au chat » pour les sous-agents de ce fil. */
  conversationSetSubagentModel: (
    id: string,
    provider: string | null,
    model?: string,
    reasoningEffort?: string
  ): Promise<ModeleDeConversation | null> =>
    ipcRenderer.invoke('os:conversations:setSubagentModel', id, provider, model, reasoningEffort),
  /** Comptes Claude multiples — un CLAUDE_CONFIG_DIR par compte, bascule sans re-login. */
  claudeAccounts: (): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:claudeAccounts:list'),
  claudeAccountAdd: (label?: string): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:claudeAccounts:add', label),
  claudeAccountSwitch: (id: string): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:claudeAccounts:switch', id),
  claudeAccountRemove: (id: string): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:claudeAccounts:remove', id),
  claudeAccountAutrePersonne: (id: string, oui: boolean): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:claudeAccounts:autrePersonne', id, oui),
  /** Comptes Gemini (agy) — une session active, les autres rangées dans le coffre Windows. */
  agyAccounts: (): Promise<AgyAccountsPayload> => ipcRenderer.invoke('os:agyAccounts:list'),
  agyAccountAdd: (): Promise<AgyAccountsPayload> => ipcRenderer.invoke('os:agyAccounts:add'),
  agyAccountSwitch: (id: string): Promise<AgyAccountsPayload> =>
    ipcRenderer.invoke('os:agyAccounts:switch', id),
  agyAccountRemove: (id: string): Promise<AgyAccountsPayload> =>
    ipcRenderer.invoke('os:agyAccounts:remove', id),
  /** Comptes ChatGPT (Codex) multiples — un CODEX_HOME par compte, bascule sans reconnexion. */
  codexAccounts: (): Promise<ClaudeAccountsPayload> => ipcRenderer.invoke('os:codexAccounts:list'),
  codexAccountAdd: (): Promise<ClaudeAccountsPayload> => ipcRenderer.invoke('os:codexAccounts:add'),
  codexAccountSwitch: (id: string): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:codexAccounts:switch', id),
  codexAccountRemove: (id: string): Promise<ClaudeAccountsPayload> =>
    ipcRenderer.invoke('os:codexAccounts:remove', id),
  topology: (): Promise<AgentTopology> => ipcRenderer.invoke('os:topology:get'),
  setTopology: (topology: AgentTopology): Promise<AgentTopology> =>
    ipcRenderer.invoke('os:topology:set', topology),
  capabilityControls: (
    kind: 'skills' | 'hooks' | 'tools' | 'plugins' | 'gates'
  ): Promise<CapabilityItem[]> => ipcRenderer.invoke('os:capabilities:list', kind),
  skills: (): Promise<SkillRegistryItem[]> => ipcRenderer.invoke('skills:registry:list'),
  promptCalls: (conversationId: string): Promise<PromptCallRecord[]> =>
    ipcRenderer.invoke('os:promptCalls', conversationId),
  /** Repartition du cout par role/modele/provider, triee par cout decroissant. */
  costBreakdown: (
    dimension?: 'actor' | 'model' | 'provider',
    conversationId?: string
  ): Promise<CostBreakdownRow[]> =>
    ipcRenderer.invoke('os:costBreakdown', dimension, conversationId),
  // Serveurs MCP de l'utilisateur.
  mcpServersList: (): Promise<ReponseServeursMcp> => ipcRenderer.invoke('os:mcpServers:list'),
  mcpServersSave: (serveur: ServeurMcpUtilisateur): Promise<ReponseServeursMcp> =>
    ipcRenderer.invoke('os:mcpServers:save', serveur),
  mcpServersDelete: (id: string): Promise<ReponseServeursMcp> =>
    ipcRenderer.invoke('os:mcpServers:delete', id),
  mcpServersToggle: (id: string, actif: boolean): Promise<ReponseServeursMcp> =>
    ipcRenderer.invoke('os:mcpServers:toggle', id, actif),
  // Coffre à clés (réglages « Clés ») : la valeur part vers le moteur, aucune réponse ne la rend.
  coffreLister: (): Promise<EtatCoffre> => ipcRenderer.invoke('coffre:lister'),
  coffreAjouter: (nom: string, valeur: string): Promise<ReponseGesteCoffre> =>
    ipcRenderer.invoke('coffre:ajouter', nom, valeur),
  coffreRetirer: (nom: string): Promise<ReponseGesteCoffre> =>
    ipcRenderer.invoke('coffre:retirer', nom),
  coffreReimporter: (): Promise<ReponseGesteCoffre> => ipcRenderer.invoke('coffre:reimporter'),
  brainTraces: (conversationId: string): Promise<BrainTrace[]> =>
    ipcRenderer.invoke('os:brainTraces', conversationId),
  conversationFileTraces: (conversationId: string): Promise<ConversationFileTrace[]> =>
    ipcRenderer.invoke('os:conversationFileTraces', conversationId),
  brainInjectionInventory: (conversationId: string): Promise<BrainInjectionInventory> =>
    ipcRenderer.invoke('os:brainInjectionInventory', conversationId),
  behaviourComposition: (
    workspace?: string
  ): Promise<
    BehaviourComposition & {
      inspection: { workspace: string; files: Array<BehaviourFile & { excerpt?: string }> }
    }
  > => ipcRenderer.invoke('os:behaviourComposition', workspace),
  installIsolatedBehaviourFixture: (): Promise<string> =>
    ipcRenderer.invoke('app:test:behaviour-fixture:install'),
  providerStatus: (): Promise<ProviderStatus[]> => ipcRenderer.invoke('os:providerStatus'),
  providerTest: (provider: string): Promise<{ provider: string; status: ProviderDisplayStatus }> =>
    ipcRenderer.invoke('os:providerTest', provider),
  setProviderMode: (
    provider: string,
    mode: 'active' | 'standby'
  ): Promise<{ mode: 'active' | 'standby' }> =>
    ipcRenderer.invoke('os:providerMode:set', provider, mode),
  setProviderFastMode: (provider: string, fastMode: boolean): Promise<ProviderState> =>
    ipcRenderer.invoke('os:providerFastMode:set', provider, fastMode),
  setProviderReveil: (provider: string, actif: boolean): Promise<unknown> =>
    ipcRenderer.invoke('os:providerReveil:set', provider, actif),
  promptTraceSummary: (): Promise<NativePreflightTrace[]> =>
    ipcRenderer.invoke('os:promptTraceSummary'),
  authorizeDiagnostics: (): Promise<string | null> => ipcRenderer.invoke('os:authorizeDiagnostics'),
  promptTracesGlobal: (capability: string): Promise<NativePreflightTrace[]> =>
    ipcRenderer.invoke('os:promptTracesGlobal', capability),
  causalTrace: (conversationId: string): Promise<TraceEventV1[]> =>
    ipcRenderer.invoke('os:causalTrace', conversationId),
  timelineDesFils: (demande: DemandeDeTimeline): Promise<PageDeTimeline> =>
    ipcRenderer.invoke('os:timelineDesFils', demande),
  causalTraceGraphe: (conversationId: string): Promise<TraceEventV1[]> =>
    ipcRenderer.invoke('os:causalTrace:graphe', conversationId),
  causalTraceCharges: (
    conversationId: string,
    eventIds: string[],
    kinds: string[]
  ): Promise<Record<string, TracePayload[]>> =>
    ipcRenderer.invoke('os:causalTrace:charges', conversationId, eventIds, kinds),
  activitySessions: (): Promise<SessionMeta[]> => ipcRenderer.invoke('os:activity:sessions'),
  activitySession: (meta: { id: string; project: string }): Promise<SessionActivity> =>
    ipcRenderer.invoke('os:activity:session', meta),
  activityImage: (
    session: { id: string; project: string },
    path: string
  ): Promise<{ dataUrl: string }> => ipcRenderer.invoke('os:activity:image', session, path),
  claudeHooks: (): Promise<ClaudeHookItem[]> => ipcRenderer.invoke('claude:hooks:list'),
  codexHooks: (): Promise<ClaudeHookItem[]> => ipcRenderer.invoke('codex:hooks:list'),
  agyHooks: (): Promise<ClaudeHookItem[]> => ipcRenderer.invoke('agy:hooks:list'),
  setCapabilityTool: (
    name: string,
    enabled: boolean
  ): Promise<{ items: CapabilityItem[]; restartRequired: true }> =>
    ipcRenderer.invoke('os:capabilities:tools:set', name, enabled),
  chooseBehaviourWorkspace: (): Promise<string | null> =>
    ipcRenderer.invoke('os:behaviour:choose-workspace'),
  /** Les consignes tapees PENDANT un tour, avec le tour qu'elles ont inflechi. Lecture seule. */
  orientationsDeConversation: (
    conversationId: string
  ): Promise<Array<{ ts: number; texte: string; turnId?: string }>> =>
    ipcRenderer.invoke('chat:orientations', conversationId),
  executionWorkspace: (): Promise<ExecutionWorkspaceState> =>
    ipcRenderer.invoke('os:execution-workspace'),
  chooseExecutionWorkspace: (): Promise<ExecutionWorkspaceState> =>
    ipcRenderer.invoke('os:execution-workspace:choose'),
  resetExecutionWorkspace: (): Promise<ExecutionWorkspaceState> =>
    ipcRenderer.invoke('os:execution-workspace:reset'),
  choisirCopieParFil: (actif: boolean): Promise<ExecutionWorkspaceState> =>
    ipcRenderer.invoke('os:execution-workspace:copie-par-fil', actif),
  brainReglage: (): Promise<BrainReglageState> => ipcRenderer.invoke('os:brain-reglage'),
  choisirDossierBrain: (): Promise<string | null> =>
    ipcRenderer.invoke('os:brain-reglage:choisir-dossier'),
  enregistrerBrainReglage: (entree: {
    chemin?: string
    depot?: string
  }): Promise<BrainReglageState> => ipcRenderer.invoke('os:brain-reglage:enregistrer', entree),
  resetBrainReglage: (): Promise<BrainReglageState> => ipcRenderer.invoke('os:brain-reglage:reset'),
  // Brain PERSO : même formulaire, son propre réglage.
  brainPerso: (): Promise<BrainPersoState> => ipcRenderer.invoke('os:brain-perso'),
  enregistrerBrainPerso: (entree: { chemin?: string; depot?: string }): Promise<BrainPersoState> =>
    ipcRenderer.invoke('os:brain-perso:enregistrer', entree),
  resetBrainPerso: (): Promise<BrainPersoState> => ipcRenderer.invoke('os:brain-perso:reset'),
  // Affectations dossier de travail → Brain (`src/main/brain/brain-affectation-canaux.ts`) : quel
  // Brain reçoit les notes écrites depuis un dossier.
  brainAffectations: (): Promise<BrainAffectationsState> =>
    ipcRenderer.invoke('os:brain-affectations'),
  enregistrerBrainAffectation: (entree: Affectation): Promise<BrainAffectationsState> =>
    ipcRenderer.invoke('os:brain-affectations:enregistrer', entree),
  retirerBrainAffectation: (entree: { cwd: string }): Promise<BrainAffectationsState> =>
    ipcRenderer.invoke('os:brain-affectations:retirer', entree),
  toolUsage: (): Promise<
    Array<{ id: string; label: string; description: string; enabled: boolean; mutable: boolean }>
  > => ipcRenderer.invoke('os:toolUsage'),
  // La page « Microphone » des reglages Windows. AUCUNE url ne traverse ce canal : le main tient
  // l'adresse en constante, le rendu ne peut que demander son ouverture.
  ouvrirReglagesMicro: (): Promise<{ ouvert: boolean; raison?: string }> =>
    ipcRenderer.invoke('os:micro:reglages'),
  // Reconnaissance vocale LOCALE (whisper.cpp) : le moteur Chromium rend `network` dans Electron.
  whisperEtat: (): Promise<EtatWhisper> => ipcRenderer.invoke('os:whisper:etat'),
  whisperInstaller: (): Promise<EtatWhisper> => ipcRenderer.invoke('os:whisper:installer'),
  whisperTranscrire: (wav: Uint8Array): Promise<string> =>
    ipcRenderer.invoke('os:whisper:transcrire', wav),
  // Séparation des voix d'un fichier DÉJÀ enregistré (pyannote) : posée sur clic, ~2,5 Go.
  diarisationEtat: (): Promise<EtatDiarisation> => ipcRenderer.invoke('os:diarisation:etat'),
  diarisationInstaller: (): Promise<EtatDiarisation> =>
    ipcRenderer.invoke('os:diarisation:installer'),
  // Voix NEURONALE locale (Piper) : téléchargée sur clic, prononcée hors ligne ensuite.
  piperEtat: (): Promise<EtatPiper> => ipcRenderer.invoke('os:piper:etat'),
  piperInstaller: (): Promise<EtatPiper> => ipcRenderer.invoke('os:piper:installer'),
  piperParler: (texte: string): Promise<Uint8Array> => ipcRenderer.invoke('os:piper:parler', texte),
  // Enregistrements parlés : la fenêtre ne connaît qu'un identifiant de session, jamais un chemin.
  transcriptDemarrer: (): Promise<{ id: string; nom: string; chemin: string }> =>
    ipcRenderer.invoke('os:transcript:demarrer'),
  transcriptAjouter: (id: string, texte: string): Promise<{ octets: number }> =>
    ipcRenderer.invoke('os:transcript:ajouter', id, texte),
  transcriptTerminer: (id: string): Promise<{ chemin: string } | null> =>
    ipcRenderer.invoke('os:transcript:terminer', id),
  transcriptLister: (
    max?: number
  ): Promise<Array<{ nom: string; chemin: string; octets: number; le: number }>> =>
    ipcRenderer.invoke('os:transcript:lister', max),
  transcriptRevealer: (chemin: string): Promise<{ ok: true }> =>
    ipcRenderer.invoke('os:transcript:revealer', chemin),
  // Conversations
  conversations: (): Promise<ConversationSummary[]> => ipcRenderer.invoke('os:conversations'),
  /** La carte des besoins : les demandes de TOUS les fils, par projet, sans modèle. */
  carteDesBesoins: (options?: {
    /** Les états posés à la main sur le Board, joints pour la copie vers son dossier. */
    etatsManuels?: Record<string, EtatManuelDuBoard>
  }): Promise<CarteDesBesoins> => ipcRenderer.invoke('os:carteDesBesoins', options),
  /** L'onglet « Quêtes » : le travail de tous les fils en checklists, sans modèle. */
  quetes: (): Promise<import('../shared/quetes').Quete[]> => ipcRenderer.invoke('os:quetes'),
  /** Les quêtes qu'un modèle propose après avoir étudié un projet ; l'ouvrir peut lancer une étude. */
  quetesProposees: (): Promise<import('../shared/quetes-proposees').ProjetAQuetes[]> =>
    ipcRenderer.invoke('os:quetes-proposees'),
  quetesProposeesEtudier: (
    cle: string
  ): Promise<import('../shared/quetes-proposees').ProjetAQuetes[]> =>
    ipcRenderer.invoke('os:quetes-proposees:etudier', cle),
  quetesProposeesEcarter: (
    cle: string,
    id: string
  ): Promise<import('../shared/quetes-proposees').ProjetAQuetes[]> =>
    ipcRenderer.invoke('os:quetes-proposees:ecarter', cle, id),
  quetesProposeesLancer: (
    cle: string,
    id: string
  ): Promise<import('../shared/quetes-proposees').ProjetAQuetes[]> =>
    ipcRenderer.invoke('os:quetes-proposees:lancer', cle, id),
  quetesProposeesEnchainer: (
    cle: string,
    oui: boolean
  ): Promise<import('../shared/quetes-proposees').ProjetAQuetes[]> =>
    ipcRenderer.invoke('os:quetes-proposees:enchainer', cle, oui),
  /** La ville de l'Accueil : par projet, les demandes et les fichiers qu'elles ont écrits. */
  ville: (): Promise<import('../shared/ville').VilleDuPoste> => ipcRenderer.invoke('os:ville'),
  /** La dernière ville mesurée sur ce poste, rendue sans calcul ; `null` si aucune n'est gardée. */
  villeGardee: (): Promise<import('../shared/ville').VilleDuPoste | null> =>
    ipcRenderer.invoke('os:ville', true),
  /** Le dossier où le Board est recopié, choisi sur ce poste. */
  boardDossier: (): Promise<EtatDuDossierDuBoard> => ipcRenderer.invoke('os:board-dossier'),
  /** La liste des dossiers de travail du Chat, la seule que le Board montre, et ses retraits.
   *  */
  boardDossiersDuChat: (dossiers: string[], retires: string[] = []): Promise<boolean> =>
    ipcRenderer.invoke('os:board-dossiers-du-chat', dossiers, retires),
  boardDossierChoisir: (): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:board-dossier:choisir'),
  boardDossierEffacer: (): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:board-dossier:effacer'),
  /** Les projets recopiés dans le dossier du Board, `null` = tous. */
  boardDossierProjets: (projets: string[] | null): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:board-dossier:projets', projets),
  /** Le nom de ce poste sur le Board, `null` = le compte Windows. */
  boardDossierNom: (nom: string | null): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:board-dossier:nom', nom),
  /** Les Boards des collègues relus dans le dossier du Board, en lecture seule. */
  boardCollegues: (): Promise<BoardsDesCollegues> => ipcRenderer.invoke('os:board-collegues'),
  /** Le RUN.md d'un post-it de collègue, recopié par son Board ; `null` = pas recopié. */
  boardFicheCollegue: (poste: string, fiche: string): Promise<string | null> =>
    ipcRenderer.invoke('os:board-fiche-collegue', poste, fiche),
  /** L'instantané des tanukis de ce poste, publié filtré dans le village commun. */
  quartierPresence: (agents: AgentAPublier[]): Promise<void> =>
    ipcRenderer.invoke('os:quartier-presence:agents', agents),
  /** Coupe (`false`) ou rétablit le partage de la présence du poste (D6). */
  quartierPresencePartager: (actif: boolean): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:quartier-presence:partager', actif),
  /** L'animal des agents du poste, vu aussi par les collègues (`null` = le défaut). */
  quartierPresenceAnimal: (animal: AnimalAgent | null): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:quartier-presence:animal', animal),
  /** La couleur de tenue des agents du poste, vue aussi par les collègues (`null` = d'origine). */
  quartierPresenceTenue: (tenue: TenueAgent | null): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:quartier-presence:tenue', tenue),
  /** « Afficher mes agents à » : les postes à qui ce poste masque ses agents. */
  quartierPresenceMasques: (postes: string[]): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:quartier-presence:masques', postes),
  /** Où et quand `presence.json` a été écrit, et le dernier échec. */
  quartierPresenceEtat: (): Promise<EtatDeLaPresence> =>
    ipcRenderer.invoke('os:quartier-presence:etat'),
  /** Les tanukis des AUTRES postes, relus sur le partage et validés (lot 2). */
  presenceDesCollegues: (): Promise<PresencesDesCollegues> =>
    ipcRenderer.invoke('os:quartier-presence:collegues'),
  /** Les fils des AUTRES postes (index seul), relus sur le partage du Board, et l'état des miens. */
  filsDesCollegues: (): Promise<FilsDesCollegues> => ipcRenderer.invoke('os:fils-collegues'),
  /** Un fil entier d'un collègue ; `null` = absent ou illisible. */
  filDUnCollegue: (compte: string, conversationId: string): Promise<FilPartage | null> =>
    ipcRenderer.invoke('os:fil-collegue', compte, conversationId),
  /** « Importer chez moi » : son fil copié dans MA liste, sous le modèle IA d'un fil neuf. */
  filDUnCollegueImporter: (compte: string, conversationId: string): Promise<ResultatCopieDUnFil> =>
    ipcRenderer.invoke('os:fil-collegue:importer', compte, conversationId),
  /** Le modèle ou le compte que je choisis pour SON fil : son Autowin l'applique, sans lui demander. */
  filDUnCollegueRegler: (
    compte: string,
    conversationId: string,
    changement: ChangementDeReglage
  ): Promise<ResultatDeReglage> =>
    ipcRenderer.invoke('os:fil-collegue:regler', compte, conversationId, changement),
  /** Coupe (`false`) ou rétablit « Partager mes fils ». */
  partagerMesFils: (actif: boolean): Promise<EtatDuDossierDuBoard> =>
    ipcRenderer.invoke('os:fils-partage:partager', actif),
  /** Écrit une demande dans l'Autowin d'un collègue : déposée dans MON sous-dossier du partage. */
  envoyerDemandeAUnPoste: (
    a: string,
    texte: string,
    cible: CibleDeLaDemande
  ): Promise<ResultatDeDemande<{ id: string }>> =>
    ipcRenderer.invoke('os:demandes-postes:envoyer', a, texte, cible),
  /** Les demandes des collègues qui attendent, et mes réglages de l'accord. */
  demandesRecues: (): Promise<EtatDesDemandesRecues> =>
    ipcRenderer.invoke('os:demandes-postes:recues'),
  /** Lance le tour de la demande, puis répond « acceptee » à son expéditeur. */
  accepterDemande: (
    compte: string,
    id: string
  ): Promise<ResultatDeDemande<{ conversationId: string }>> =>
    ipcRenderer.invoke('os:demandes-postes:accepter', compte, id),
  /** Répond « refusee » : rien ne part. */
  refuserDemande: (compte: string, id: string): Promise<ResultatDeDemande> =>
    ipcRenderer.invoke('os:demandes-postes:refuser', compte, id),
  /** Mes demandes et ce que leurs destinataires en ont fait (envoyée, acceptée, refusée). */
  mesEnvois: (): Promise<{ envois: EnvoiSuivi[]; erreur?: string }> =>
    ipcRenderer.invoke('os:demandes-postes:mes-envois'),
  /** Ajoute (`true`) ou retire un compte de ma liste locale « autoriser sans demander ». */
  autoriserSansDemander: (
    compte: string,
    actif: boolean
  ): Promise<ResultatDeDemande<{ autorises: string[] }>> =>
    ipcRenderer.invoke('os:demandes-postes:autoriser', compte, actif),
  /** Lance sans demander (`true`, par défaut) ou fait attendre mon accord les demandes de tous. */
  accepterToutSansDemander: (
    actif: boolean
  ): Promise<ResultatDeDemande<{ toutAccepter: boolean }>> =>
    ipcRenderer.invoke('os:demandes-postes:tout-accepter', actif),
  /** Les demandes en attente ont changé (une est arrivée, partie ou refusée). */
  onDemandesRecues: (cb: (etat: EtatDesDemandesRecues) => void): (() => void) => {
    const handler = (_e: unknown, etat: EtatDesDemandesRecues): void => cb(etat)
    ipcRenderer.on('demandes-postes:recues', handler)
    return () => ipcRenderer.removeListener('demandes-postes:recues', handler)
  },
  /** Lier une demande de la carte à un work item, lu à la source avant d'être posé. */
  carteLierWorkItem: (cible: {
    conversationId: string
    demande: string
    saisie: string
    sourceId?: string
  }): Promise<ResultatDuRattachement> => ipcRenderer.invoke('os:carte:lierWorkItem', cible),
  /** Détacher un work item d'une demande ; un lien automatique détaché ne revient pas. */
  carteDelierWorkItem: (cible: {
    conversationId: string
    demande: string
    sourceId: string
    id: string
  }): Promise<{ ok: true } | { ok: false; raison: string }> =>
    ipcRenderer.invoke('os:carte:delierWorkItem', cible),
  /** Lire à la source les `#1234` des prompts, et poser ceux qui existent. */
  carteVerifierMentions: (): Promise<BilanDesMentions> =>
    ipcRenderer.invoke('os:carte:verifierMentions'),
  /** Ids des conversations dont le CONTENU porte le terme (+ extrait a montrer). */
  conversationsSearchContent: (
    terme: string
  ): Promise<Array<{ id: string; extrait: string; occurrences: number }>> =>
    ipcRenderer.invoke('os:conversations:searchContent', terme),

  conversation: (id: string): Promise<Conversation | null> =>
    ipcRenderer.invoke('os:conversation', id),
  conversationsCreate: (p: {
    title: string
    category: string
    provider: string
    modeleChoisi?: ModeleDeConversation
    modeleSousAgents?: ModeleDeConversation
    projectPath?: string
  }): Promise<{
    id: string
    title: string
    category: string
    provider: string
    modeleChoisi?: ModeleDeConversation
    modeleSousAgents?: ModeleDeConversation
    projectPath?: string
  }> => ipcRenderer.invoke('os:conversations:create', p),
  conversationsRename: (
    id: string,
    title: string
  ): Promise<{ id: string; title: string } | undefined> =>
    ipcRenderer.invoke('os:conversations:rename', id, title),
  /**
   * Range une conversation dans un dossier de travail — ce qui la groupe dans la liste.
   * `path` OMIS → le main ouvre le sélecteur natif (le renderer n'a pas le disque) ;
   * `null` → la conversation retourne dans « Divers ». Rend le chemin retenu, ou `null`.
   */
  conversationsSetProject: (id: string, path?: string | null): Promise<string | null> =>
    ipcRenderer.invoke('os:conversations:setProject', id, path),
  /** Pose (`true`) ou retire (`false`) le repère visuel d'une conversation. Rend l'état retenu. */
  conversationsSetHighlight: (id: string, on: boolean): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:setHighlight', id, on),
  /**
   * Les projets déjà ouverts dans claude.exe, filtrés côté main : uniquement des chemins de
   * dossiers de travail, jamais le contenu du profil. Sert à pré-remplir la liste du Chat.
   */
  dossiersClaudeCli: (): Promise<string[]> => ipcRenderer.invoke('os:dossiersClaudeCli'),
  /** Le dossier personnel de l'utilisateur : la cible de « This computer » dans le choix du dossier de travail. */
  dossierPersonnel: (): Promise<string> => ipcRenderer.invoke('os:dossierPersonnel'),
  /** Marque (`true`) ou retire (`false`) le statut inactive d'une conversation. */
  conversationsSetInactive: (id: string, on: boolean): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:setInactive', id, on),
  /** Fil privé pour le village commun (D6) : son tanuki part sans titre. */
  conversationsSetPrive: (id: string, on: boolean): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:setPrive', id, on),
  /** Réponses en page React pour ce fil (interrupteur de la saisie du chat). */
  conversationsSetUiGenerative: (id: string, on: boolean): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:setUiGenerative', id, on),
  /** `dossier` : la copie séparée où la branche travaille dès sa création. */
  conversationsFork: (
    id: string,
    messageId: string,
    options?: { dossier?: string }
  ): Promise<Conversation> => ipcRenderer.invoke('os:conversations:fork', id, messageId, options),
  /** Ce que l'agent a retenu dans ce fil (carnet du fil). */
  conversationMemoire: (
    id: string
  ): Promise<Array<{ title: string; body: string; state?: 'depose' | 'inconnu' | 'local' }>> =>
    ipcRenderer.invoke('os:conversations:memoire', id),
  /** Retire un fait barré dans le carnet : l'agent ne le relit plus. */
  conversationOublierFait: (id: string, title: string): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:oublierFait', id, title),
  /** Rouvre le code du début du tour d'un message dans une copie séparée. */
  conversationRevenirAuTour: (
    id: string,
    messageId: string
  ): Promise<
    { ok: true; chemin: string; deja: boolean; quand: number } | { ok: false; raison: string }
  > => ipcRenderer.invoke('os:conversations:revenirAuTour', id, messageId),
  /**
   * Importe une session Claude Code (référence issue de l'inventaire `activitySessions`)
   * en conversation Autowin. Rend un RÉSUMÉ — le fil complet se recharge par `conversation(id)`.
   *
   * fix-ok: cause mesurée (jeton ré-écrit à la réparation 2 — le contrôle ne crédite que les
   * lignes déposées par la passe qu'il évalue) — le canal `os:conversations:importSession` n'existait pas côté pont :
   * `window.api` ne pouvait pas atteindre l'import (renvoi undefined). Les reprises d'édition =
   * alignement de cette signature sur index.d.ts, vérifié par typecheck exit 0.
   */
  conversationsImportSession: (ref: {
    id: string
    project: string
  }): Promise<{ id: string; title: string; messageCount: number; projectPath?: string }> =>
    ipcRenderer.invoke('os:conversations:importSession', ref),
  conversationsRemove: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:remove', id),
  /** Suppression en lot : les ids RÉELLEMENT supprimés (inconnus ignorés) et ceux qui ont échoué. */
  conversationsRemoveMany: (ids: readonly string[]): Promise<IssueMiseEnCorbeille> =>
    ipcRenderer.invoke('os:conversations:removeMany', ids),
  /** Les fils supprimés depuis moins de 30 jours. */
  conversationsCorbeille: (): Promise<ContenuDeLaCorbeille> =>
    ipcRenderer.invoke('os:conversations:corbeille'),
  conversationsRestaurer: (id: string): Promise<IssueRestauration> =>
    ipcRenderer.invoke('os:conversations:restaurer', id),
  /** Efface un fil de la corbeille pour de bon, avec ses images et ses journaux. */
  conversationsEffacerDefinitivement: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('os:conversations:effacerDefinitivement', id),
  readChatArtifact: (
    conversationId: string,
    turnId: string,
    artifactId: string
  ): Promise<{
    ok: boolean
    artifact?: ChatArtifact
    encoding?: ArtifactEncoding
    content?: string
    error?: string
  }> => ipcRenderer.invoke('os:chatArtifact:read', conversationId, turnId, artifactId),
  revealChatArtifact: (
    conversationId: string,
    turnId: string,
    artifactId: string
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('os:chatArtifact:reveal', conversationId, turnId, artifactId),
  veilleSnapshot: (): Promise<unknown> => ipcRenderer.invoke('veille:snapshot'),
  veilleMarquer: (id: string, statut: string): Promise<unknown> =>
    ipcRenderer.invoke('veille:marquer', id, statut),
  veilleGenerer: (conversationId?: string): Promise<unknown> =>
    ipcRenderer.invoke('veille:generer', conversationId),
  taskManagerSnapshot: (): Promise<TaskManagerSnapshot> =>
    ipcRenderer.invoke('task-manager:snapshot'),
  /**
   * Instantane du profil Outlook LOCAL : messages de la boite de reception et rendez-vous.
   * `force` court-circuite le cache, pour un rafraichissement demande a la main.
   */
  outlookSnapshot: (force?: boolean): Promise<unknown> =>
    ipcRenderer.invoke('outlook:snapshot', force === true),
  /** Ouvre un element (message ou rendez-vous) dans Outlook, par son identifiant. */
  outlookOuvrir: (id: string): Promise<{ ok: boolean; erreur?: string }> =>
    ipcRenderer.invoke('outlook:ouvrir', id),
  /**
   * OUVRE une piece jointe RECUE : Outlook la copie dans un dossier temporaire, Windows l'ouvre.
   * `rang` = position de la piece dans le message (instantane), `null` s'il est inconnu.
   */
  outlookOuvrirPiece: (
    id: string,
    rang: number | null,
    nom: string
  ): Promise<{ ok: boolean; erreur?: string }> =>
    ipcRenderer.invoke('outlook:ouvrir-piece', id, rang, nom),
  /**
   * REPOND a un message et ENVOIE la reponse. Irreversible : l'appelant doit avoir fait confirmer.
   * Canal distinct de la lecture et de l'ouverture, parce que c'est le seul qui ecrit.
   */
  outlookRepondre: (
    id: string,
    corps: string,
    pieces?: ReadonlyArray<{ nom: string; taille: number; contenuBase64: string }>
  ): Promise<{ ok: boolean; erreur?: string }> =>
    ipcRenderer.invoke('outlook:repondre', id, corps, pieces ?? []),
  /**
   * MARQUE des messages comme lus dans Outlook. Ecrit dans la boite, et c'est voulu : sans cela la
   * pastille de non-lus reste apres lecture dans le widget.
   */
  outlookMarquerLu: (ids: readonly string[]): Promise<{ ok: boolean; erreur?: string }> =>
    ipcRenderer.invoke('outlook:marquer-lu', [...ids]),
  /**
   * ENVOIE un message NEUF : une adresse, un objet, un premier message. Ce n'est PAS une reponse --
   * il n'y a aucun element de depart, donc rien n'est herite et tout est valide cote main.
   * Irreversible : l'appelant doit avoir fait confirmer.
   */
  outlookNouveauMessage: (
    adresse: string,
    objet: string,
    corps: string,
    pieces?: ReadonlyArray<{ nom: string; taille: number; contenuBase64: string }>
  ): Promise<{ ok: boolean; erreur?: string }> =>
    ipcRenderer.invoke('outlook:nouveau-message', adresse, objet, corps, pieces ?? []),
  taskManagerCreate: (task: unknown): Promise<ScheduledTask> =>
    ipcRenderer.invoke('task-manager:create', task),
  taskManagerUpdate: (id: string, task: unknown): Promise<ScheduledTask> =>
    ipcRenderer.invoke('task-manager:update', id, task),
  taskManagerRemove: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('task-manager:remove', id),
  taskManagerAcknowledge: (alertId: string): Promise<boolean> =>
    ipcRenderer.invoke('task-manager:acknowledge', alertId),
  taskManagerRunNow: (id: string): Promise<{ started: boolean }> =>
    ipcRenderer.invoke('task-manager:run-now', id),
  // fix-ok: mesure 2026-09-26 — sans ces deux fonctions, `npm run typecheck` restait a 0 et les tests
  // d'ecran (qui simulent window.api) verts : l'interrupteur par personne et « Connecter Teams »
  // appelaient une fonction absente. Garde : src/preload/prod-pont.test.ts (rouge sans elles).
  /** Coupe (`false`) ou retablit UNE personne d'une regle mails / Teams, relue au moment du clic. */
  taskManagerSetSender: (id: string, key: string, enabled: boolean): Promise<ScheduledTask> =>
    ipcRenderer.invoke('task-manager:set-sender', id, key, enabled),
  /** « Connecter Teams » : rend le code a saisir sur la page Microsoft, ou la raison de l'echec. */
  taskManagerTeamsConnect: (): Promise<
    | { ok: true; userCode: string; verificationUri: string; expiresAt: number }
    | { ok: false; erreur: string }
  > => ipcRenderer.invoke('task-manager:teams-connect'),
  openFolder: (path: string): Promise<void> => ipcRenderer.invoke('os:openFolder', path),
  // Liens de fichiers cites dans le markdown des agents : ouverture reelle (resolution + garde
  // de racine cote main, le renderer n'est jamais cru sur un chemin).
  revealFile: (path: string, line?: number): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('os:revealFile', path, line),
  // Plan de contrôle (app pilotable par les agents) + pilotage in-model
  appState: (): Promise<AppSnapshot> => ipcRenderer.invoke('os:appState'),
  appCommand: (name: string, args?: Record<string, unknown>): Promise<CommandResult> =>
    ipcRenderer.invoke('os:appCommand', name, args),
  /** Messages entre fils du même dépôt, envoyés et reçus par ce fil. Lecture seule. */
  messagesEntreFils: (conversationId: string): Promise<MessageEntreFilsAffiche[]> =>
    ipcRenderer.invoke('os:messagesEntreFils', conversationId),
  /**
   * Plan de lots d'un fil chef : le voir, et les gestes de l'utilisateur. `lot` : le
   * numéro du lot, pour le seul geste « relancer » (lot 3). « tous » : tous
   * les plans en un appel, sans fil, pour ranger la liste des conversations.
   */
  /**
   * Exporter un fil avec son plan de lots entier dans un fichier à passer à un collègue, et
   * importer celui qu'il a envoyé : le fil s'ouvre ici, plan interrompu, prêt à « Reprendre ».
   */
  filsExporter: (conversationId: string): Promise<ResultatExportDeFil> =>
    ipcRenderer.invoke('os:fils:exporter', conversationId),
  filsImporter: (): Promise<ResultatImportDeFil> => ipcRenderer.invoke('os:fils:importer'),
  filsEnvoyerAUnCollegue: (compte: string): Promise<ResultatDEnvoiDeFil> =>
    ipcRenderer.invoke('os:fils:envoyer-a-un-collegue', compte),
  plansDeLots: (
    geste: GestePlanDeLots | 'tous' | 'lancer-selection',
    conversationId?: string,
    planId?: string,
    lot?: number,
    selection?: SelectionAPlanifier
  ): Promise<ReponsePlansDeLots> =>
    ipcRenderer.invoke('os:plansDeLots', geste, conversationId, planId, lot, selection),
  modelesCouncil: (conversationId?: string): Promise<import('../shared/council').ModeleCouncil[]> =>
    ipcRenderer.invoke('os:modelesCouncil', conversationId),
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
  ): Promise<{
    ok: boolean
    cancelled: boolean
    turnId: string
    councilNonEnregistre?: true
    text?: string
    error?: string
    verification?: { complete: boolean; evidence: string }
  }> => ipcRenderer.invoke('os:pilotChat', messages, conversationId),
  resumePilotChat: (
    conversationId: string
  ): Promise<{
    ok: boolean
    cancelled: boolean
    turnId: string
    text?: string
    error?: string
  }> => ipcRenderer.invoke('os:pilotChat:resume', conversationId),
  /**
   * « Reprendre tout » : relance TOUS les runs interrompus la ou ils se sont arretes. Le triage
   * (publication deja acquise, agent encore vivant) et la file sequentielle vivent cote principal.
   */
  resumeAllRuns: (): Promise<{
    dejaEnCours: boolean
    relances: string[]
    ignores: Array<{ runId: string; raison: string }>
  }> => ipcRenderer.invoke('runs:resumeAll'),
  cancelPilotChat: (conversationId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('os:pilotChat:cancel', conversationId),
  /** Un tour pilote est-il REELLEMENT en vol cote main ? Le renderer ne peut pas le savoir seul. */
  pilotChatActive: (
    conversationId: string,
    tentativeCouncil?: string
  ): Promise<import('../shared/council').EtatTour> =>
    ipcRenderer.invoke('os:pilotChat:active', conversationId, tentativeCouncil),
  cancelOrchestration: (conversationId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('os:orchestrate:cancel', conversationId),
  /**
   * Injecte un texte dans le tour en cours. `messageId` = identifiant du VRAI message ecrit
   * dans le fil ; l'ecran s'en sert pour retirer son recu provisoire (sinon : doublon).
   */
  injectDirective: (
    conversationId: string,
    directive: string,
    attachments?: ChatAttachment[],
    origine?: 'mode-auto'
  ): Promise<{
    ok: boolean
    messageId?: string
    /** Refus : pourquoi le texte n'a pas rejoint le tour (il repart en file, rien n'est perdu). */
    motif?: 'vide' | 'commande' | 'hors-tour'
    /** Commande de skill reconnue (`scout`, `judge`…) quand `motif` vaut `commande`. */
    commande?: string
  }> => ipcRenderer.invoke('os:pilotChat:inject', conversationId, directive, attachments, origine),
  /**
   * Le champ de saisie déclare, juste avant l'envoi, qu'une personne a TAPÉ « ultrathink » dans ce
   * texte. Sans cette déclaration, le mot ne monte la réflexion d'aucun tour.
   */
  declarerUltrathinkTape: (texte: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('os:ultrathink:tape', texte),
  /**
   * Écrit le texte de l'utilisateur sur disque AVANT qu'il ne parte. Filet de dernier recours : un
   * texte qui ne produit aucun tour (orientation, file d'attente) reste retrouvable malgré tout.
   */
  journaliserSaisie: (
    conversationId: string,
    texte: string,
    voie: 'message' | 'orientation',
    origine?: import('../shared/envoi-du-mode-auto').OrigineDeSaisie
  ): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('os:saisie:journaliser', conversationId, texte, voie, origine),
  markResponseDisplayed: (
    conversationId: string,
    content: string
  ): Promise<{ ok: boolean; eventId: string }> =>
    ipcRenderer.invoke('os:causalTrace:displayed', conversationId, content),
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
  ): (() => void) => {
    const h = (_e: unknown, ev: Parameters<typeof cb>[0]): void => cb(ev)
    ipcRenderer.on('pilot:event', h)
    return () => ipcRenderer.removeListener('pilot:event', h)
  },
  onAppEvent: (
    cb: (e: {
      type: string
      tab?: string
      origin?: string
      scope?: string
      text?: string
      convId?: string
      runPath?: string
      task?: string
      status?: string
      step?: OrchestrationStep
      phase?: { step: string; provider?: string; role?: string }
      deltaStep?: 'exec' | 'judge'
      delta?: string
      /** Fragment du raisonnement du sous-agent, a accumuler sous sa phase. */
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
  ): (() => void) => {
    const h = (_e: unknown, ev: Parameters<typeof cb>[0]): void => cb(ev)
    ipcRenderer.on('app:event', h)
    return () => ipcRenderer.removeListener('app:event', h)
  },
  emitIsolatedTestAppEvent: (event: Record<string, unknown> & { type: string }): Promise<boolean> =>
    ipcRenderer.invoke('app:test:emit-event', event),
  isolatedTestConversationReadCount: (reset = false): Promise<number> =>
    ipcRenderer.invoke('app:test:conversation-read-count', reset),
  // Workflows de la conversation active (créés in-app + attachés)
  conversationRuns: (convId: string): Promise<RunEntry[]> =>
    ipcRenderer.invoke('os:conversationRuns', convId),
  // Les RUN.md légers, une fiche par demande : panneau du fil et post-it du Board.
  fichesDuFil: (convId: string): Promise<FicheDeDemande[]> =>
    ipcRenderer.invoke('os:fichesDuFil', convId),
  fichesDesDemandes: (): Promise<FichesDesDemandes> => ipcRenderer.invoke('os:fichesDesDemandes'),
  deleteConversationRun: (
    convId: string,
    path: string
  ): Promise<{ ok: boolean; kind: 'deleted' | 'detached' }> =>
    ipcRenderer.invoke('os:conversationRuns:delete', convId, path),
  conversationActivity: (convId: string): Promise<ConvActivityEntry[]> =>
    ipcRenderer.invoke('os:conversationActivity', convId),
  runTrace: (path: string): Promise<OrchestrationStep[] | null> =>
    ipcRenderer.invoke('os:runTrace', path),
  setActiveConversation: (convId: string | null): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('os:setActiveConversation', convId),
  // Graphe brain 3D + workflow
  listBrains: (): Promise<BrainGraphRef[]> => ipcRenderer.invoke('os:listBrains'),
  loadBrainGraph: (path: string, lod?: number, community?: number): Promise<VizGraph> =>
    ipcRenderer.invoke('os:loadBrainGraph', path, lod, community),
  loadBrainGraphPreview: (path: string, lod?: number): Promise<VizGraph> =>
    ipcRenderer.invoke('os:loadBrainGraphPreview', path, lod),
  loadBrainGraphReunis: (lod?: number): Promise<VizGraph> =>
    ipcRenderer.invoke('os:loadBrainGraphReunis', lod),
  loadBrainThemes: (path: string): Promise<BrainTheme[]> =>
    ipcRenderer.invoke('os:loadBrainThemes', path),
  loadBrainThemeNodes: (path: string, themeIds: string[]): Promise<VizGraph['nodes']> =>
    ipcRenderer.invoke('os:loadBrainThemeNodes', path, themeIds),
  loadBrainNeighborhood: (path: string, nodeId: string): Promise<VizGraph> =>
    ipcRenderer.invoke('os:loadBrainNeighborhood', path, nodeId),
  readNodeFile: (path: string, vaultRoot?: string): Promise<{ path: string; content: string }> =>
    ipcRenderer.invoke('os:readNodeFile', path, vaultRoot),
  searchBrain: (path: string, query: string): Promise<BrainSearchEnvelope> =>
    ipcRenderer.invoke('os:searchBrain', path, query),
  refreshBrain: (path: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('os:refreshBrain', path),
  // Curation Brain : revue inbox et retrait/restauration explicites du savoir canonique.
  listInbox: (path: string): Promise<InboxCandidate[]> => ipcRenderer.invoke('os:listInbox', path),
  readInboxCandidateBody: (path: string, id: string): Promise<{ id: string; body: string }> =>
    ipcRenderer.invoke('os:readInboxCandidateBody', path, id),
  promoteInbox: (path: string, id: string): Promise<InboxMove> =>
    ipcRenderer.invoke('os:promoteInbox', path, id),
  rejectInbox: (path: string, id: string): Promise<InboxMove> =>
    ipcRenderer.invoke('os:rejectInbox', path, id),
  retractKnowledge: (path: string, id: string): Promise<InboxMove> =>
    ipcRenderer.invoke('os:retractKnowledge', path, id),
  supersedeKnowledge: (
    path: string,
    obsoleteId: string,
    replacementId: string
  ): Promise<InboxMove> =>
    ipcRenderer.invoke('os:supersedeKnowledge', path, obsoleteId, replacementId),
  outcomeLearning: (): Promise<{ mode: 'off' | 'shadow' | 'inbox' | 'auto'; events: unknown[] }> =>
    ipcRenderer.invoke('os:outcomeLearning:get'),
  outcomeLearningCurations: (
    offset = 0,
    limit = 20
  ): Promise<{ events: unknown[]; total: number }> =>
    ipcRenderer.invoke('os:outcomeLearning:curations', offset, limit),
  setOutcomeLearningMode: (
    mode: 'off' | 'shadow' | 'inbox' | 'auto'
  ): Promise<{ mode: 'off' | 'shadow' | 'inbox' | 'auto' }> =>
    ipcRenderer.invoke('os:outcomeLearning:setMode', mode),
  undoOutcomeLearningCuration: (eventId: string): Promise<InboxMove> =>
    ipcRenderer.invoke('os:outcomeLearning:undoCuration', eventId),
  listRuns: (): Promise<
    Array<{
      subject: string
      session: string
      path: string
      mtime: number
      conversationId?: string
      /** État de publication du travail (retenu/bloqué) quand il est sans ambiguïté. */
      publication?: string
      publicationLabel?: string
      summary: {
        status: string
        regime?: string
        dodTotal: number
        dodChecked: number
        journalEvents: number
        defauts: number
      }
    }>
  > => ipcRenderer.invoke('os:listRuns'),
  deleteRun: (path: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('os:runs:delete', path),

  // Zoom app-wide (accessibilité) — agit sur tout le rendu comme un navigateur.
  getZoomFactor: (): number => webFrame.getZoomFactor(),
  setZoomFactor: (factor: number): void => webFrame.setZoomFactor(factor)
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // FAIL-CLOSED sur la frontiere de securite. Ce reste du gabarit @electron-toolkit exposait `api` et
  // `electron` en assignant DIRECTEMENT sur `window`, donc SANS `contextBridge` : n'importe quel script
  // de la page aurait eu la surface IPC complete, y compris les commandes qui ecrivent sur le disque.
  //
  // La branche est aujourd'hui INATTEIGNABLE — les trois sites de creation de fenetre posent
  // `contextIsolation: true` (`main/index.ts` x2, `renderer-storage-migration.ts`). Mais du code mort
  // sur une frontiere de securite est un piege qui attend : le jour ou une fenetre oublie le reglage,
  // l'ancienne version aurait degrade EN SILENCE vers le mode non isole. On echoue bruyamment a la
  // place, pour que l'oubli se voie au lancement au lieu de s'exposer.
  throw new Error(
    "preload: contextIsolation est desactive. Refus d'exposer l'API sans contextBridge — " +
      'poser `contextIsolation: true` dans les webPreferences de la fenetre.'
  )
}
