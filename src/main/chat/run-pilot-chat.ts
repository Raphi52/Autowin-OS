/**
 * Le TOUR DE CHAT PILOTÉ, sorti de `src/main/index.ts`.
 *
 * Pourquoi ce fichier existe : `runPilotChat` vivait à l'intérieur de `registerChatIpc()`, donc
 * dans une fermeture inaccessible. Ses sous-parties (`applyDurableEvent`, `handlePilotEvent`,
 * `persistSupervisedChatUsage`…) ne pouvaient être atteintes qu'en démarrant Electron. Le
 * déplacement est PUREMENT mécanique : le corps est identique, seules les valeurs qu'il capturait
 * dans `index.ts` deviennent des dépendances passées explicitement (`RunPilotChatDeps`).
 *
 * Une seule adaptation de forme : `watchdogEngine` est un `let` réassigné au démarrage dans
 * `index.ts` ; il est donc reçu ici comme LECTEUR (`watchdogEngine()`) et non comme valeur, sinon
 * le tour figerait la valeur `undefined` du démarrage.
 */
import { occupationDeFenetre } from '../../shared/occupation-fenetre'
import { estCompteRenduLook } from '../../shared/decodage-image-codex'
import { seedTraceActionOrdinal, traceActionEventId } from '../activity/trace-event'
import { emitToLiveWindows } from '../app/renderer-emit'
import { BrowserWindow, type WebContents } from 'electron'
import {} from 'path'
import { randomUUID } from 'node:crypto'
import type { Message, ProviderAdapter, SendResult, StreamChunk } from '../providers/types'
import { ProviderRegistry } from '../providers/registry'
import { ChatTurnCostRecorder } from './chat-cost-recording'
import { motifInactivite, terminalDuTour } from './chat-turn-arret'
import { RoleModelConfig, bindingDuTourChat, type RoleBinding } from '../profil/roles'
import { AppCommandBus } from '../commands/commands'
import {
  CAP_ITERATIONS_TOUR,
  AgentPilot,
  type PilotEvent,
  type RecoveredPilotProviderCall
} from '../agent-pilot/agent-pilot'
import type { RecoverableChatProviderCall } from '../runs/chat-provider-recovery'
import {
  boundedContinuationHistory,
  boundedTurnHistory,
  depuisDerniereCompaction
} from './chat-turn-messages'
import {
  cibleEntiereDe,
  lireFichiersEcrits,
  lireTestsDuTerminal,
  statutComplet,
  type ChatTurnEvent,
  type PersistedChatPart
} from '../../shared/chat-turn'
import { texteDesParties } from '../../shared/recommandation'
import { estRelanceSansObjet } from '../../shared/relance-sans-objet'
import {
  contenuAssistantPourLeModele,
  rangDuDernierRun,
  type SourceDuRun
} from './dernier-run-entier'
import type { AttachmentMeta, Msg } from '../store/conversations'
import { closingTurnDelivery } from '../runs/turn-closing'
import { ligneDePropositionGrow } from './proposition-grow'
import { appendTurnEvent, readTurnJournal, type TurnJournalEvent } from '../runs/turn-journal'
import { evenementResultatDurable } from './durable-result-event'
import { ouvrirTourDeChat } from '../gel/gel-main'
import {
  closingJournalEvents,
  journalDuPiloteRegroupe,
  promptCallJournalEvents,
  type PromptJournalMemory
} from '../runs/turn-journal-enrich'
import { appendConvActivity } from '../activity/conv-activity'
import { rattacherSaisieAuTour } from '../store/journal-saisie'
import { dossierDeTravailDuTour } from '../conversations/bascule-dossier-conversation'
import { noterChoixScout } from '../scout/scout-memoire'
import {
  persistChatUsageSettlement,
  persistRecoveredChatProviderUsage
} from '../activity/chat-usage-settlement'
import { taskUsageMetricsFromExecution } from '../activity/task-usage-metrics'
import { describeChatTurnFailure } from '../providers/provider-failure-diagnosis'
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
import { guardAttachments, guardString } from '../ipc/ipc-guards'
import { materializeChatArtifact } from '../store/chat-artifact-store'
import { metasDurablesDesPieces, piecesJointesPourLeModele } from './pieces-jointes-durables'
import { latestBrainTraceId } from '../activity/brain-trace-spool'
import type { TaskUsageSettlementSink } from '../task-manager/types'
import { incidentFromPilotEvent } from './pilot-incident'

import type { AutowinOS } from '../app/os'
import type { ActiveChatTurns } from './active-chat-turns'
import type { TaskStore } from '../task-manager/task-store'
import type { WatchdogEngine } from '../task-manager/watchdog-engine'
import type { TraceStore } from '../activity/trace-store'
import type { TraceLedger } from '../activity/ledger'
import type { AppEvent } from '../commands/commands'
import { collerTexteParle } from './coller-texte-parle'
import { ecrivainDeRaisonnement } from './raisonnement-au-fil-du-tour'
import { nomDeSkillDemande } from '../commands/skill-charger-command'
import type { TacheDeFondARelancer } from '../providers/types'
import { contenusDesToursArretes } from '../app/reprise-apres-arret'
import { contenusDesAvisDeLApp, demandeSansAction } from './deux-lectures'
import {
  bindingAvecUltrathink,
  consommerUltrathinkTape,
  rendreUltrathinkTape,
  suivreLeTour
} from './ultrathink-du-tour'
import type { IssueDuTour } from '../../shared/plan-de-lots'
import { isDeliveredOrchestrationOutcome } from '../../shared/orchestration-outcome'
import { solderOrientationsDuFil } from '../conversations/orientations-en-cours-app'
import { estUnFluxDeBloc } from '../commands/montrer-bloc-command'
import { FLUX_LECTURE_RETENUE } from '../../shared/lecture-retenue'

/** Ce que le tour de chat capturait dans `index.ts` — désormais passé explicitement. */
export type RunPilotChatDeps = {
  os: AutowinOS
  pilot: AgentPilot
  bus: AppCommandBus
  activeChatTurns: ActiveChatTurns
  scheduledTasks: TaskStore
  causalTrace: TraceStore
  ledger: TraceLedger
  pendingDirectives: Map<string, string[]>
  turnJournalRoot: string
  isolatedTestInstance: boolean
  broadcast: (e: AppEvent) => void
  drainPendingDirectives: (conversationId: string) => string[]
  notifyWatchdogWorkflowIncident: (
    incident: { kind: string; summary: string; detail: string },
    sourceConversationId?: string
  ) => void
  /** Lecteur, pas valeur : `watchdogEngine` est assigné après le démarrage. */
  watchdogEngine: () => WatchdogEngine | undefined
  /**
   * Relance HORS DU TOUR les commandes shell que le CLI a coupées en fin de tour, puis rouvre un tour
   * de reprise dans la même conversation (`chat/relance-taches-de-fond.ts`). Sans elle, le résultat
   * était perdu et l'utilisateur devait relancer lui-même.
   */
  relancerTachesDeFond?: (conversationId: string, taches: TacheDeFondARelancer[]) => void
  /**
   * Écrit les avis de l'app retenus pendant la préparation du tour (`avis-avant-tour.ts`), appelé
   * dès que le tour a commencé : avant, le message envoyé n'est pas encore dans le fil.
   */
  libererLesAvisDAvantTour?: (conversationId: string) => void
}

/**
 * Fin de CHAQUE tour de chat, avec son issue — le coordinateur des plans de lots d'un fil chef
 * (`plans-de-lots-app.ts`) y note le lot d'un fil enfant et réveille le chef.
 */
export type ObservateurFinDeTour = (
  conversationId: string,
  issue: IssueDuTour
) => void | Promise<void>

/**
 * Le tour de chat lui-même, tel que `index.ts` le câble sur ses canaux IPC.
 *
 * La signature est ÉCRITE ici plutôt que déduite de la fabrique (`ReturnType<typeof …>`) : la
 * fabrique doit annoncer son type de retour (règle eslint `explicit-function-return-type`), et un
 * alias déduit d'elle serait alors circulaire. C'est aussi le contrat que lit `index.ts`.
 */
export type RunPilotChat = (
  sender: WebContents | undefined,
  messages: Array<{
    role: 'user' | 'assistant'
    content: string
    attachments?: Message['attachments']
  }>,
  conversationId?: string,
  bindingOverride?: RoleBinding,
  recovery?: DirectChatRecovery,
  policy?: {
    readOnly: boolean
    maxIterations: number
    background?: boolean
    maxBudgetUsd?: number
  },
  onLateTaskUsageSettlement?: TaskUsageSettlementSink,
  continuation?: boolean
) => Promise<{
  ok: boolean
  cancelled: boolean
  turnId: string
  text?: string
  error?: string
  verification?: { complete: boolean; evidence: string }
  /** Erreur de l'`orchestrate` du tour quand il a échoué (le tour, lui, reste `ok`). */
  echecOrchestration?: string
  /** Un `orchestrate` du tour a été validé par le contrôle final (`outcome.status === 'succeeded'`). */
  orchestrationReussie?: boolean
  resolvedModel?: string
  knownCostUsd?: number
  totalTokens?: number
  unpricedCalls?: number
}>

export type DirectChatRecovery = {
  turnId: string
  call: RecoverableChatProviderCall
  providerCall: RecoveredPilotProviderCall
  /**
   * Modèle et effort du CHAT d'origine, rejoués pour le chat seulement — jamais imposés aux
   * commandes du tour (voir `reglagesDeReprise`).
   */
  runtimeBinding?: RoleBinding
}

/**
 * LA DECISION DU VEILLEUR D'INACTIVITE, isolee pour etre testable sans horloge ni minuterie.
 *
 * Trois issues, et la nuance porte sur la deuxieme :
 *  - `patienter` : le plafond n'est pas atteint, rien a faire ;
 *  - `commande-en-vol` : le plafond est franchi MAIS une commande tourne encore — le tour attend,
 *    il n'est pas mort. L'appelant rearme le compte a rebours au lieu de couper ;
 *  - `couper` : plus rien ne tourne et le silence dure — c'est un tour REELLEMENT fige.
 *
 * Garde : `veilleur-inactivite.test.ts`.
 */
export function verdictVeilleurInactivite(etat: {
  inactifDepuisMs: number
  commandesEnVol: number
  plafondMs: number
}): 'patienter' | 'commande-en-vol' | 'couper' {
  if (etat.commandesEnVol > 0) return 'commande-en-vol'
  return etat.inactifDepuisMs < etat.plafondMs ? 'patienter' : 'couper'
}

/**
 * Annonce la FIN d'un tour aux règles `task_create` « quand le tour de conv-N est terminé »
 * (attendre un autre fil a coûté 5 envois et 2 tours payés pour lire
 * « pas terminé »). L'issue (réussi, arrêté, échec) n'est pas connue ici : le contexte renvoie au
 * fil plutôt que d'en inventer une. Best-effort : un réveil raté ne casse jamais la fin d'un tour.
 * Garde : `run-pilot-chat.test.ts`.
 */
export function annoncerFinDeTour(
  moteur: Pick<WatchdogEngine, 'notifyAppEvent'> | undefined,
  conversationId: string,
  turnId: string
): void {
  if (!moteur) return
  // `notifyAppEvent` est asynchrone : une panne arrive en rejet, jamais en exception immédiate.
  void moteur
    .notifyAppEvent(
      'chat-turn-done',
      `Le tour ${turnId} du fil ${conversationId} vient de se terminer. Lis la fin de ce fil pour connaître son issue.`,
      conversationId
    )
    .catch((erreur: unknown) =>
      console.warn('[watchdog] fin de tour non annoncée', conversationId, erreur)
    )
}

/**
 * Vide les tampons dans l'ordre. Un vidage qui lève ne prive pas les suivants de leur rafale : ils
 * partent quand même, puis l'erreur remonte (si plusieurs lèvent, c'est la dernière qui remonte).
 */
function viderLesTampons(tampons: ReadonlyArray<{ vider(): void }>): void {
  const [premier, ...reste] = tampons
  if (!premier) return
  try {
    premier.vider()
  } finally {
    viderLesTampons(reste)
  }
}

/** Même normalisation que le chargeur de skills, y compris pour « /LOOK ». */
function chargeLaSkillLook(evenement: { kind: string; name?: unknown; args?: unknown }): boolean {
  if (evenement.kind !== 'command' || evenement.name !== 'skill_charger') return false
  const args = evenement.args
  const nom =
    typeof args === 'object' && args !== null ? (args as { nom?: unknown }).nom : undefined
  return nomDeSkillDemande(nom).toLowerCase() === 'look'
}

/**
 * Une reprise repart d'un tour déjà commencé. Le journal du tour garde chaque commande durable, avec ses
 * arguments : il dit si `look` a été chargé dans l'essai coupé. Même lecture que le déclencheur en direct.
 */
function lookDejaChargeDans(journal: readonly TurnJournalEvent[]): boolean {
  return journal.some((evenement) => chargeLaSkillLook(evenement))
}

/** L'historique destiné au modèle développe les résultats d'outils. « go » ne doit
 * y chercher ni une proposition de l'outil ni un texte encore en cours d'écriture. */
function texteRelancable(message: Msg | undefined): string | undefined {
  if (!message) return undefined
  if (message.status && message.status !== 'completed') return ''
  return message.parts?.length ? texteDesParties(message.parts) : message.content
}

export function createRunPilotChat(deps: RunPilotChatDeps): RunPilotChat {
  const {
    os,
    pilot,
    bus,
    activeChatTurns,
    scheduledTasks,
    causalTrace,
    pendingDirectives,
    turnJournalRoot,
    isolatedTestInstance,
    broadcast,
    drainPendingDirectives,
    notifyWatchdogWorkflowIncident
  } = deps

  const runPilotChat: RunPilotChat = async (
    sender,
    messages,
    conversationId,
    bindingOverride,
    recovery,
    policy,
    onLateTaskUsageSettlement,
    continuation = false
  ) => {
    await os.waitUntilReady()
    const bindingDuChat =
      bindingOverride ?? recovery?.runtimeBinding ?? os.roles.getBinding('orchestrator')
    // TRI AVANT LE TOUR : une question pure part sur les petites tâches, le reste sur le modèle
    // du chat. Un modèle choisi pour ce fil, une reprise ou une suite de tour gardent le leur.
    // fix-ok: cause mesurée — chaque tour partait sur `orchestrator` (Opus) sans tri : 374 tours en
    // lecture seule sur 7 jours, 362 $ au tarif Opus (turn-journals + cost.jsonl).
    const derniereDemande = [...messages].reverse().find((m) => m.role === 'user')?.content
    // « ultrathink » TAPÉ par la personne (l'écran le déclare avant l'envoi) demande PLUS de réflexion :
    // une question qui le porte garde le modèle du chat au lieu de partir sur les petites tâches, et
    // le tour monte. Un message arrivé autrement (suite proposée, autre fil, tâche) ne monte rien.
    const ultrathinkTape = !recovery && consommerUltrathinkTape(derniereDemande)
    // COPIE du tour : un « ultrathink » envoyé pendant qu'il travaille monte CE réglage
    // (`ultrathinkEnPleinTour`), que la boucle relit à chaque appel — jamais celui du rôle.
    const turnRuntimeBinding = {
      ...bindingAvecUltrathink(
        bindingDuTourChat({
          chat: bindingDuChat,
          petitesTaches: os.roles.bindingDesPetitesTaches(),
          routageActif: os.roles.routageChatLectureSeuleActif(),
          sansAction:
            !bindingOverride &&
            !recovery &&
            !continuation &&
            !ultrathinkTape &&
            demandeSansAction(derniereDemande)
        }),
        ultrathinkTape,
        () => os.roles.getCatalog()
      )
    }
    const finDuSuiviUltrathink = conversationId
      ? suivreLeTour(conversationId, turnRuntimeBinding, () => os.roles.getCatalog())
      : undefined
    // Duree du tour : MESUREE de bout en bout, pour repondre a « qu'est-ce qui est lent ? » et pas
    // seulement a « qu'est-ce qui coute ? » (les deux ne coincident pas forcement).
    const turnStartedAtMs = performance.now()
    const controller = new AbortController()
    /** Veilleur d'inactivite du tour, arme plus bas et TOUJOURS eteint dans le `finally`. */
    let veilleur: ReturnType<typeof setInterval> | undefined
    let resolveCompletion!: () => void
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve
    })
    const turnId = recovery?.turnId ?? randomUUID()
    /*
     * LIEN SAISIE → TOUR. Le texte est journalise par le renderer AVANT l'envoi, donc avant que ce
     * tour existe : il ne pouvait porter aucun `turnId`. On pose le lien ICI, ou les deux sont
     * connus. Best-effort strict : un lien manquant ne change rien au tour.
     */
    if (conversationId && !recovery) {
      const derniere = [...messages].reverse().find((m) => m.role === 'user')
      if (derniere?.content) void rattacherSaisieAuTour(conversationId, turnId, derniere.content)
    }
    // Correlation durable AVANT le spawn : apres un crash, le reglement peut retrouver l'occurrence.
    onLateTaskUsageSettlement?.({ conversationId, turnId })
    /*
     * AUCUN BUDGET DE TOUR. Le plafond de tour de chat (`chat-turn-budget.ts`, ses deux
     * coupe-circuits et les variables AUTOWIN_CHAT_*_CAP) a ete SUPPRIME le 2026-09-16 sur demande
     * de l'utilisateur. Le cout reste mesure et ecrit (ledger, chat-usage, Observatory) ; plus rien
     * n'arrete un tour sur un seuil de cout.
     */
    const spoken: string[] = []
    /**
     * Les etiquettes d'action, TENUES A PART du vrai texte — et c'est un COUPLE de garanties.
     *
     * Elles existent comme dernier recours : un tour qui n'a fait qu'agir ne doit JAMAIS afficher une
     * bulle vide (defaut documente). Mais melangees au texte, elles se retrouvaient EN TETE
     * de reponses parfaitement redigees. Mesure le 2026-08-15 sur les conversations de sonde : 36 sur
     * 39 commencaient par « [a execute ...] », et l'utilisateur a tranche — « c'est pas du tout
     * l'experience que je veux offrir ».
     *
     * Separees, elles ne servent que quand rien d'autre n'existe. Les deux garanties tiennent alors
     * ENSEMBLE : pas d'etiquette quand une reponse existe, jamais de bulle vide quand elle n'existe pas.
     */
    const etiquettesAction: string[] = []
    let streamedSpoken = recovery?.providerCall.streamedPrefix ?? ''
    // Frontiere d'iteration : sert a savoir si le delta poursuit le MEME message ou en ouvre un
    // nouveau (cf. coller-texte-parle.ts). -1 = aucun delta recu encore.
    let iterationDuDernierDelta: number | undefined = -1
    /**
     * Raisonnement du modele ACCUMULE sur le tour.
     *
     * Il est emis par fragment (`agent-pilot.ts:543`) : ecrire un evenement causal par fragment
     * produirait des centaines de lignes pour un seul tour et rendrait la chronologie illisible.
     * La TRACE causale le recoit donc en une fois, a la cloture. Le TOUR, lui, le recoit par rafale
     * (a chaque pause du modele) : ecrit seulement a la cloture, il ne vivait que dans la memoire de
     * l'ecran, et un rechargement de la vue en plein tour peignait un bloc vide (
     * `raisonnement-au-fil-du-tour.ts`).
     */
    const messageDuTour = (id: string): Msg | undefined =>
      os.conversations
        .get(id)
        ?.messages.find((message) => message.role === 'assistant' && message.turnId === turnId)
    // Une reprise continue une pensée déjà écrite au tour : sa première portion garde son espace de tête.
    // fix-ok: cause mesurée (test « une reprise dont la suite de la pensée générale commence par un espace ») : la reprise ouvrait le tampon sans `suite`, et sa première portion perdait son espace de tête.
    const raisonnementDejaEcrit = Boolean(
      conversationId && messageDuTour(conversationId)?.reasoning
    )
    const raisonnementDuTour = ecrivainDeRaisonnement(
      (portion) => {
        if (conversationId && os.conversations.get(conversationId))
          os.conversations.applyTurnEvent(conversationId, turnId, {
            kind: 'reasoning',
            text: portion
          })
      },
      { suite: raisonnementDejaEcrit }
    )
    /**
     * Le décodage d'image a son propre tampon : il s'affiche à part et le modèle ne le relit jamais.
     * Une reprise repart d'un tour déjà commencé : `look` peut avoir été chargé dans l'essai coupé, et une
     * action déjà réglée n'est pas réémise à la reprise. Le journal du tour garde la commande, et c'est lui
     * qui la relit (les actions réglées ne couvrent que le dernier appel du fournisseur).
     */
    // fix-ok: une reprise relit le journal du tour : la commande skill_charger de l'essai coupé y est restée, et sans elle la reprise repartait sans décodage.
    let lookActif =
      recovery && conversationId
        ? lookDejaChargeDans(readTurnJournal(turnJournalRoot, conversationId, turnId))
        : false
    // Une reprise continue un décodage déjà écrit au tour : sa première portion garde son espace de tête.
    const lookDecodeDejaEcrit = Boolean(conversationId && messageDuTour(conversationId)?.lookDecode)
    const lookDecodeDuTour = ecrivainDeRaisonnement(
      (portion) => {
        // Même condition que la pensée générale : seul un fil supprimé n'a plus où écrire. Un fil qui existe
        // sans le message du tour est un défaut : applyTurnEvent lève, et l'erreur reste visible.
        if (conversationId && os.conversations.get(conversationId))
          os.conversations.applyTurnEvent(conversationId, turnId, {
            kind: 'look-decode',
            text: portion
          })
      },
      { suite: lookDecodeDejaEcrit }
    )
    /**
     * Le reste du pilote vers le JOURNAL fichier, la pensée regroupée par rafale (
     * 355 683 lignes d'un ou deux mots sur les journaux *, 55 % de leur poids).
     */
    const journalDuPilote = journalDuPiloteRegroupe((journalEvent) => {
      if (conversationId) appendTurnEvent(turnJournalRoot, conversationId, turnId, journalEvent)
    })
    /**
     * JOURNAL DES ACTIONS du tour — mêmes lignes que le bloc « Actions » du fil, accumulées ici pour
     * être écrites UNE FOIS à la clôture (ancien patron du raisonnement). Sans cette copie,
     * ces lignes ne vivaient que le temps du stream : le bloc se vidait au rechargement de la
     * conversation, alors qu'elles sont la seule trace lisible du travail quand la pensée du modèle
     * arrive chiffrée. Une ligne répétée à l'identique n'est pas dupliquée (même règle que le fil
     * vivant, `chat-view-model.ts`).
     */
    const streamedActions: string[] = []
    /**
     * Memoire du prompt SYSTEME deja journalise pour ce tour : il ne se reecrit que s'il CHANGE
     * (cf. `turn-journal-enrich.ts`), sinon chaque iteration recopierait le meme socle.
     */
    const promptJournalMemory: PromptJournalMemory = {}
    let completedText = ''
    let verification: { complete: boolean; evidence: string } | undefined
    // L'erreur de l'`orchestrate` du tour s'il a échoué : le tour finit `ok` malgré elle, et un
    // plan de lots notait « fait » un lot coupé par la limite d'usage (2026-10-28).
    let echecOrchestration: string | undefined
    // Sa réussite, elle, rattrape un lot de plan en échec repris dans son fil (`noterFinDeTour`).
    let orchestrationReussie = false
    let turnUsage: { inputTokens: number; outputTokens: number; costUsd?: number } | undefined
    let turnPromptIdentity:
      { provider: string; model?: string; reasoningEffort?: string } | undefined
    let turnResolvedModel: string | undefined
    /**
     * ENTREE DU DERNIER APPEL PROVIDER — ECRASEE a chaque appel, jamais cumulee : c'est ce que le
     * modele vient de RECEVOIR, donc l'occupation reelle de sa fenetre. La jauge de l'ecran la
     * calculait deja (`shared/context-gauge.ts`) mais rien ne la gardait : la fenetre servie ne
     * pouvait etre que declaree. Journalisee ici, elle devient mesurable a posteriori.
     */
    let derniereEntree: number | undefined
    let derniereEntreeCache: number | undefined
    let activityLabel = 'tour agent'
    let supervisedUsage: ExecutionUsageSnapshot | undefined
    let persistedSupervisedUsage: ExecutionUsageSnapshot | undefined
    let usagePersistenceReady = false
    /**
     * Le cout du tour de chat entre dans le MEME collecteur que l'orchestration : sans lui, le
     * plafond et l'alerte a 80 % ne voyaient que la depense des RUN (mesure du 2026-09-11 :
     * 644 USD comptes pour 3 075 USD reellement depenses).
     */
    const chatCostRecorder = new ChatTurnCostRecorder(os.cost)
    const persistSupervisedChatUsage = (usage: ExecutionUsageSnapshot): void => {
      if (!conversationId) return
      if (sameExecutionUsage(persistedSupervisedUsage, usage)) return
      persistedSupervisedUsage = persistChatUsageSettlement({
        conversationId,
        turnId,
        usage,
        previous: persistedSupervisedUsage,
        provider: turnPromptIdentity?.provider ?? turnRuntimeBinding.provider,
        model:
          turnResolvedModel ??
          recovery?.providerCall.result.model ??
          turnPromptIdentity?.model ??
          turnRuntimeBinding.model,
        reasoningEffort: turnPromptIdentity?.reasoningEffort ?? turnRuntimeBinding.reasoningEffort,
        label: activityLabel,
        ...(derniereEntree !== undefined ? { derniereEntree } : {}),
        ...(derniereEntreeCache !== undefined ? { derniereEntreeCache } : {}),
        // Meme arbitre que l'etat terminal du tour : Stop = annule, veilleur d'inactivite = echec.
        arretVoulu:
          controller.signal.aborted &&
          terminalDuTour({ aborted: true, reason: controller.signal.reason }).kind === 'cancelled',
        durationMs: Math.round(performance.now() - turnStartedAtMs),
        text:
          (streamedSpoken || spoken.join('\n') || etiquettesAction.join('\n')).slice(0, 600) ||
          undefined,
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
        {
          provider: turnPromptIdentity?.provider ?? turnRuntimeBinding.provider,
          model: turnResolvedModel ?? turnPromptIdentity?.model ?? turnRuntimeBinding.model,
          conversationId,
          turnId
        }
      )
      broadcast({ type: 'refresh', scope: 'workflows' })
    }
    const onSupervisedUsageSettlement = (usage: ExecutionUsageSnapshot): void => {
      supervisedUsage = usage
      if (usagePersistenceReady) persistSupervisedChatUsage(usage)
      const metrics = taskUsageMetricsFromExecution(usage)
      onLateTaskUsageSettlement?.(metrics)
      if (conversationId) {
        const occurrence = scheduledTasks.reconcileUsageForTurn(conversationId, turnId, metrics)
        if (occurrence?.trigger === 'watchdog') {
          deps.watchdogEngine()?.rememberRecoveredUsage(occurrence.taskId, {
            ...metrics,
            eventId: occurrence.id,
            conversationId,
            turnId
          })
        }
      }
    }
    if (!policy?.background) await activeChatTurns.waitForInteractiveAccess()
    if (conversationId) activeChatTurns.set(conversationId, controller, completion)
    // Le lease ne protege que la frontiere controle -> enregistrement. Une fois le tour de fond
    // visible dans ActiveChatTurns, retenir l'utilisateur pendant tout l'appel provider serait a son
    // tour invasif ; il peut reprendre son travail sans que le Watchdog n'interrompe quoi que ce soit.
    if (policy?.background) activeChatTurns.releaseIdleLease()
    // A QUI IMPUTER UN GEL. Le detecteur prouve la fenetre figee sans savoir ce qui tournait : le
    // seul endroit qui le sait est ICI. Referme dans le `finally` — jamais imputer a un tour clos.
    const fermerTourPourGels = ouvrirTourDeChat({ conversationId, turnId })
    /*
     * TOUR CLOS ⇒ PLUS RIEN EN DIRECT VERS L'ÉCRAN.
     *
     * DEFAUT VECU (2026-10-15) : « mon bouton stop relance 3x le tour ». Apres Stop, le
     * tour etait clos (`cancelled` ecrit), mais une action encore vivante (`verify`) a emis trois
     * battements puis son resultat. L'ecran recevait ces evenements pour un fil qu'il venait de
     * liberer, et son adoption des tours lances cote moteur (ChatView, fil non occupe ⇒ « un tour
     * tourne ») rallumait « en cours » avec une bulle vide, a chaque battement.
     *
     * Le moteur est la seule autorite sur la fin du tour : c'est donc ICI qu'un evenement posterieur
     * cesse d'etre diffuse. Le journal du tour le garde (il est la trace de ce qui a tourne).
     */
    let tourClos = false
    try {
      const rawMessages = Array.isArray(messages) ? messages : []
      const continuationWindow = continuation
        ? boundedContinuationHistory(rawMessages, 40)
        : undefined
      // HISTORIQUE AMNESIQUE — le modele doit revoir le RESULTAT de ses propres actions.
      //
      // Ce qui arrive ici est le `content` des messages, produit par `flattenChatParts`, qui reduit
      // une action REUSSIE a `[a execute verify]` et jette son resultat. Au tour suivant le modele
      // ne voyait ni code de sortie ni resume de ce qu'il avait lui-meme fait — alors il relancait
      // l'action pour rien.
      //
      // On reconstruit donc le contenu des messages ASSISTANT depuis leurs `parts`, avec la version
      // destinee au modele. L'affichage n'est pas touche : `message.content` reste ce qu'il etait,
      // seule l'entree du modele change. C'est l'entonnoir unique de l'historique (4 appelants).
      const reponsesParContenu = new Map<string, Msg>()
      /*
       * IMAGES D'UN TOUR PASSE : le renderer n'a plus le binaire, le STORE l'a toujours.
       *
       * Le fil affiche est rehydrate depuis le disque, ou seule la metadonnee vit (nom, type, taille,
       * vignette) — le renderer ne peut donc envoyer qu'une vignette pour un message d'avant le
       * dernier redemarrage. Le binaire ORIGINAL, lui, est persiste a l'envoi sous `chat-artifacts/`
       * et attache a la metadonnee : on le recharge ICI, seul endroit qui voit a la fois l'historique
       * remis par le renderer et le store. Sans cela le modele lisait une vignette compressee et se
       * trompait sur ce qu'il voyait (mesure du 2026-08-27 : 3 bandes de couleur sur 4).
       */
      const metasParContenu = new Map<string, AttachmentMeta[]>()
      /** Textes des consignes envoyees PENDANT un tour : le renderer n'envoie pas ce drapeau, le store l'a. */
      const orientations = new Set<string>()
      /** Ou relire le run d'un message de l'agent : le journal de son tour. */
      const tourParContenu = new Map<string, SourceDuRun>()
      /** Messages de l'agent dont le tour s'est arrete avant sa fin (statut du store). */
      const toursArretes = contenusDesToursArretes(
        conversationId ? (os.conversations.get(conversationId)?.messages ?? []) : []
      )
      /** Avis posés par l'app (carte Git, bascule de dossier) : sans `turnId`, ils ne répondent à
       *  rien — la ligne compréhension ne doit pas les lire comme la réponse de l'agent. */
      const avisDeLApp = contenusDesAvisDeLApp(
        conversationId ? (os.conversations.get(conversationId)?.messages ?? []) : []
      )
      if (conversationId) {
        for (const stocke of os.conversations.get(conversationId)?.messages ?? []) {
          if (stocke.role === 'user' && stocke.orientation && typeof stocke.content === 'string') {
            orientations.add(stocke.content)
          }
          if (stocke.role === 'assistant' && typeof stocke.content === 'string') {
            reponsesParContenu.set(stocke.content, stocke)
            // Le journal du tour garde l'issue ENTIERE d'un run, que le fil coupe.
            if (stocke.parts?.length && stocke.turnId)
              tourParContenu.set(stocke.content, {
                journalRoot: turnJournalRoot,
                conversationId: stocke.turnConversationId ?? conversationId,
                turnId: stocke.turnId
              })
          }
          if (
            stocke.role === 'user' &&
            stocke.attachments?.length &&
            !metasParContenu.has(stocke.content)
          ) {
            // À texte identique, la première liste gagne. L'appariement final distingue
            // ensuite les pièces jointes par leur nom.
            metasParContenu.set(stocke.content, stocke.attachments)
          }
        }
      }
      const fenetre =
        continuationWindow?.history ?? boundedTurnHistory(depuisDerniereCompaction(rawMessages), 40)
      const partsDuMessage = (m: (typeof fenetre)[number]): PersistedChatPart[] | undefined =>
        m.role === 'assistant' ? reponsesParContenu.get(m.content)?.parts : undefined
      // Le DERNIER run seulement : relire chaque run en entier ferait grossir tout le fil.
      const rangDernierRun = rangDuDernierRun(fenetre, partsDuMessage)
      const safe = fenetre.map((m, rang) => {
        const parts = partsDuMessage(m)
        // L'original d'une pièce passée vient du disque, et une pièce que le renderer ne transmet
        // pas (texte, PDF) y est rajoutée : le travail d'une branche « Lancer en N fils » part au
        // tour SUIVANT celui du message (`pieces-jointes-durables.ts`).
        const pieces =
          m.role === 'user'
            ? piecesJointesPourLeModele(m.attachments, metasParContenu.get(m.content), {
                messageCourant: rang === fenetre.length - 1
              })
            : (m.attachments ?? [])
        // Repli sur le contenu d'origine : un message sans `parts` retrouvables (fil hydrate,
        // message d'un ancien format) doit passer tel quel, jamais disparaitre.
        const pourLeModele = parts?.length
          ? contenuAssistantPourLeModele(
              parts,
              rang === rangDernierRun ? tourParContenu.get(m.content) : undefined
            ) || m.content
          : m.content
        return {
          role: m.role,
          content: guardString(pourLeModele, 'content'),
          ...(m.role === 'assistant' &&
          rang === fenetre.length - 2 &&
          estRelanceSansObjet(fenetre[rang + 1].content)
            ? { textePourRelance: texteRelancable(reponsesParContenu.get(m.content)) }
            : {}),
          // fix-ok: sans ce drapeau, `orientationsDuTourPrecedent` (7459e8cd) ne voyait jamais une
          // consigne envoyee pendant un tour : le renderer ne transmet pas le drapeau, on le relit dans le
          // store.
          ...(m.role === 'user' && orientations.has(m.content) ? { orientation: true } : {}),
          // Tour arrete : le message suivant explique les deux lignes que le CLI insere a la reprise
          // (`reprise-apres-arret.ts`). Le renderer n'envoie pas le statut, le store l'a.
          ...(m.role === 'assistant' && toursArretes.has(m.content) ? { arrete: true } : {}),
          ...(m.role === 'assistant' && avisDeLApp.has(m.content) ? { avisDeLApp: true } : {}),
          ...(pieces.length ? { attachments: guardAttachments(pieces) } : {})
        }
      })
      let traceParentId: string | undefined
      /**
       * `actionId` -> identifiant de SA `command` dans la trace (lot 8, 2026-10-31). Les
       * lectures d'un même message se chevauchent : command, command, result, result. Rattaché à
       * l'événement précédent, le second `result` tombait sous un autre appel, et l'Observatoire
       * montrait une lecture sans résultat et la suivante avec deux notes.
       */
      const commandeDeLAction = new Map<string, string>()
      // Le journal s'ouvre EN AVANCE et sans bloquer : le premier `append` du tour n'arrive qu'apres
      // une reponse du modele. Ouvert la, en synchrone, il a fige la fenetre 9,9 s + 4,4 s
      // (gels.jsonl 2026-10-11 20:30). Voir `TraceStore.preparerEcriture`.
      if (conversationId) void causalTrace.preparerEcriture(conversationId)
      let traceSequence = conversationId ? causalTrace.nextSequence(conversationId) : 0
      let traceActionIndex = 0
      /**
       * Ordinal MONOTONE du tour pour les identifiants de trace. Distinct de `traceActionIndex`, qui est
       * remis a zero a chaque `prompt-call` et sert d'index LOCAL au bloc : s'appuyer sur lui pour un
       * identifiant produisait des doublons. Celui-ci ne redescend jamais.
       */
      // Un tour RÉCUPÉRÉ réutilise son turnId : l'ordinal doit repartir d'où la trace s'était
      // arrêtée, sinon le premier événement de la reprise duplique `…:action:0-0:…` et
      // `TraceStore.append` fait échouer le tour entier (3,19 $ perdus).
      let traceActionOrdinal =
        recovery && conversationId
          ? seedTraceActionOrdinal(causalTrace.readConversationBestEffort(conversationId), turnId)
          : 0
      // Ordinal DEDIE aux artefacts : partager celui des actions ferait collisionner les identifiants.
      let traceArtifactOrdinal = 0
      let turnSessionId: string | undefined
      const last = safe[safe.length - 1]
      // LA DEMANDE ENTRE DANS LA TRACE DÈS SON ENVOI (2026-10-12). Sans elle, rien n'était écrit
      // avant la fin du premier appel au modèle : l'arbre montrait le tour précédent en « direct »
      // et datait mal la demande (`chat-turn-trace.ts`). Pas pour une reprise : son tour l'a déjà.
      if (conversationId && !recovery && !continuation && last?.role === 'user') {
        try {
          traceSequence = rebaseTraceSequence(causalTrace, conversationId, traceSequence)
          causalTrace.append(
            evenementDemandeRecue({
              conversationId,
              turnId,
              sequence: traceSequence,
              at: Date.now(),
              contenu: last.content
            })
          )
          traceSequence += 1
        } catch {
          /* trace best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
        }
      }
      /*
       * UNE SÉLECTION DE PISTES SE NOTE ICI, PAS SEULEMENT DANS UN RUN (2026-10-30). Seul
       * l'orchestrateur l'écrivait : une sélection traitée dans le fil restait invisible, son scout
       * passait pour « sans aucune piste prise » ou ses pistes pour « laissées », et le taux de prise
       * qui ajuste les notes du scout suivant s'en trouvait faussé.
       * Une demande libre sort aussitôt, avant toute lecture du disque.
       */
      if (conversationId && !recovery && !continuation && last?.role === 'user') {
        try {
          noterChoixScout({
            depot: dossierDeTravailDuTour(
              os.conversations.get(conversationId)?.projectPath,
              os.executionWorkspace
            ),
            demande: last.content,
            maintenant: new Date().toISOString()
          })
        } catch (erreur) {
          console.warn(
            `[scout-memoire] sélection non notée, le bilan du scout l'ignorera : ${erreur instanceof Error ? erreur.message : String(erreur)}`
          )
        }
      }
      const routingUserMessageOverride = continuationWindow?.routingUserMessage
        ? guardString(continuationWindow.routingUserMessage.content, 'content')
        : undefined
      activityLabel = continuation
        ? 'reprise du tour interrompu'
        : last?.role === 'user'
          ? last.content
          : 'tour agent'
      const recoveredProviderUsage = recovery?.providerCall.result.usage
      // L'appel coupé, récupéré depuis son flux, garde sa propre base de cumul dans le collecteur de
      // coût : sans cette ligne, sa dépense n'atteignait jamais cost.jsonl. Dédoublonné par appel :
      // une republication du même appel ne compte pas deux fois.
      if (recovery && recoveredProviderUsage)
        chatCostRecorder.record(recoveredProviderUsage, {
          provider: recovery.call.provider,
          model:
            recovery.providerCall.result.model ??
            turnPromptIdentity?.model ??
            turnRuntimeBinding.model,
          conversationId,
          turnId,
          appelId: recovery.call.token
        })
      if (
        conversationId &&
        recovery &&
        recoveredProviderUsage &&
        persistRecoveredChatProviderUsage({
          conversationId,
          turnId,
          usageCallId: recovery.call.token,
          provider: recovery.call.provider,
          model:
            recovery.providerCall.result.model ??
            turnPromptIdentity?.model ??
            turnRuntimeBinding.model,
          reasoningEffort:
            turnPromptIdentity?.reasoningEffort ?? turnRuntimeBinding.reasoningEffort,
          label: activityLabel,
          usage: recoveredProviderUsage
        })
      ) {
        const recoveredOccurrence = scheduledTasks.reconcileUsageForTurn(conversationId, turnId, {
          knownCostUsd: recoveredProviderUsage.costUsd,
          totalTokens: recoveredProviderUsage.inputTokens + recoveredProviderUsage.outputTokens,
          unpricedCalls: recoveredProviderUsage.costUsd === undefined ? 1 : 0,
          resolvedModel: recovery.providerCall.result.model
        })
        if (recoveredOccurrence?.trigger === 'watchdog') {
          deps.watchdogEngine()?.rememberRecoveredUsage(recoveredOccurrence.taskId, {
            eventId: recoveredOccurrence.id,
            conversationId,
            turnId,
            knownCostUsd: recoveredProviderUsage.costUsd,
            totalTokens: recoveredProviderUsage.inputTokens + recoveredProviderUsage.outputTokens,
            unpricedCalls: recoveredProviderUsage.costUsd === undefined ? 1 : 0,
            resolvedModel: recovery.providerCall.result.model
          })
        }
        broadcast({ type: 'refresh', scope: 'workflows' })
      }
      const runtimeDuTour = {
        provider: turnRuntimeBinding.provider,
        model: turnRuntimeBinding.model,
        reasoningEffort: turnRuntimeBinding.reasoningEffort,
        // La fenêtre est le seul fait qui dit qu'une personne a ouvert ce tour : règles, tâches et
        // scout passent `undefined` (`index.ts`). Un tour repris (`recovery`) garde sa marque.
        ...(sender ? { ouvertDepuisLeChat: true as const } : {})
      }
      if (conversationId && recovery && os.conversations.get(conversationId)) {
        os.conversations.applyTurnEvent(conversationId, turnId, { kind: 'resumed' })
        appendTurnEvent(turnJournalRoot, conversationId, turnId, {
          kind: 'resumed',
          at: Date.now()
        })
      } else if (conversationId && continuation && os.conversations.get(conversationId)) {
        os.conversations.beginContinuationTurn(conversationId, { turnId, runtime: runtimeDuTour })
      } else if (conversationId && last?.role === 'user' && os.conversations.get(conversationId)) {
        os.conversations.beginTurn(
          conversationId,
          {
            content: last.content,
            // L'original de CHAQUE pièce, pas seulement des images (`pieces-jointes-durables.ts`).
            attachments: last.attachments
              ? metasDurablesDesPieces(last.attachments, conversationId, turnId)
              : undefined
          },
          { turnId, runtime: runtimeDuTour }
        )
        // Le MESSAGE ENVOYÉ doit être visible DÈS l'envoi, pas au premier événement de réponse
        // (« je devrais directement voir notre message partir », 14/08) : le tour vient d'être
        // persisté (user + assistant streaming), on prévient la vue tout de suite.
        broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
        // ... et la LISTE aussi. Le fil seul se rafraichissait : la barre laterale garde alors un
        // `lastUserMessageAt` perime jusqu'a la FIN du tour (le seul autre refresh 'conversations',
        // dans le `finally`), donc ecrire ici ne remontait PAS la conversation en tete — constate
        // par l'utilisateur le 2026-08-30. Le tri est correct, c'est la donnee qui arrivait tard.
        broadcast({ type: 'refresh', scope: 'conversations' })
      }
      // Le tour a commencé : les avis retenus pendant sa préparation entrent sous le message envoyé,
      // au-dessus de la réponse encore vierge (`avis-avant-tour.ts`).
      if (conversationId) deps.libererLesAvisDAvantTour?.(conversationId)
      const applyDurableEvent = (pilotEvent: PilotEvent): void => {
        if (!conversationId || !os.conversations.get(conversationId)) return
        let durableEvent: ChatTurnEvent | undefined
        const heure = pilotEvent.at === undefined ? {} : { at: pilotEvent.at }
        if (pilotEvent.kind === 'delta' && pilotEvent.text && pilotEvent.streamId)
          durableEvent = {
            kind: 'delta',
            streamId: pilotEvent.streamId,
            text: pilotEvent.text,
            ...heure
          }
        else if (pilotEvent.kind === 'stream-reset' && pilotEvent.streamId)
          durableEvent = {
            kind: 'stream-reset',
            streamId: pilotEvent.streamId,
            // Une relance ne retire que la conclusion — le fil enregistré aussi, et il garde ce
            // qu'elle retire, replié (`remplacee`).
            ...(pilotEvent.conclusionSeule ? { conclusionSeule: true as const } : {}),
            ...(pilotEvent.remplacee ? { remplacee: true as const } : {})
          }
        else if (pilotEvent.kind === 'think' && pilotEvent.text)
          durableEvent = {
            kind: 'delta',
            streamId: `fallback:${pilotEvent.iteration ?? 0}`,
            text: pilotEvent.text,
            ...heure
          }
        else if (pilotEvent.kind === 'command' && pilotEvent.name)
          durableEvent = {
            kind: 'command',
            actionId: pilotEvent.actionId ?? `${pilotEvent.iteration ?? 0}:${traceActionIndex}`,
            name: pilotEvent.name,
            args: pilotEvent.args,
            ...heure,
            // Le lien de reprise vers l'action echouee que celle-ci retente. Sans cette recopie il
            // serait jete ICI, a la frontiere de persistance, comme le cout l'a deja ete.
            ...(pilotEvent.repriseProbableDe
              ? { repriseProbableDe: pilotEvent.repriseProbableDe }
              : {})
          }
        else if (pilotEvent.kind === 'result' && pilotEvent.name)
          // Recopie CHAMP PAR CHAMP (dont `retryOf`, le lien vers l'echec rattrape) : extraite dans
          // `evenementResultatDurable` pour etre EXECUTEE par un test, pas seulement relue.
          durableEvent = evenementResultatDurable(
            pilotEvent,
            `${pilotEvent.iteration ?? 0}:${Math.max(0, traceActionIndex - 1)}`,
            pilotEvent.attachments?.length ? guardAttachments(pilotEvent.attachments) : undefined
          )
        else if (pilotEvent.kind === 'artifact' && pilotEvent.artifact)
          durableEvent = { kind: 'artifact', artifact: pilotEvent.artifact }
        else if (pilotEvent.kind === 'tests-du-terminal') {
          // Écrits DÈS le résultat, pas à la clôture : un tour qui plante après ses tests garde
          // leur preuve sur la carte du fil.
          const tests = lireTestsDuTerminal(pilotEvent.data)
          if (tests.length > 0) durableEvent = { kind: 'tests-du-terminal', tests, ...heure }
        } else if (pilotEvent.kind === 'fichiers-ecrits') {
          // Une liste VIDE s'écrit aussi : c'est elle qui dit « ce tour n'a rien écrit ».
          const chemins = lireFichiersEcrits(pilotEvent.data)
          if (chemins) durableEvent = { kind: 'fichiers-ecrits', chemins }
        } else if (pilotEvent.kind === 'done') {
          /**
           * Le TEXTE du `done` doit atterrir dans le message quand rien n'a ete streame.
           *
           * Constate en essai reel (2026-07-29) : le chemin direct `orchestrate` emet sa carte de
           * livraison (statut, cout, run, resultat) UNIQUEMENT dans le `done` — aucun delta. Comme
           * seul `sessionId` etait persiste, la carte etait calculee puis JETEE, et le fil ne gardait
           * que « [a execute orchestrate] ». Meme patron que le cout jete : produire l'information
           * puis la perdre a la frontiere de persistance.
           *
           * Condition stricte pour ne JAMAIS dupliquer : on ne persiste ce texte que si aucun delta
           * n'a ete emis pendant le tour (sinon le texte du `done` reprend ce qui a deja ete dit).
           *
           * ET IL FAUT LE LIVRER AU FIL LIVE, pas seulement l'ecrire. Mesure du 2026-08-17
           * Tout le texte du tour tenait dans cette seule part `<turnId>:closing`, et
           * l'utilisateur ne l'a vu qu'apres avoir envoye le message SUIVANT — qui relit le store. Le
           * renderer ne recoit que `done`, dont son reducteur jette le texte (par construction, pour ne
           * pas dupliquer le streame) : un texte porte par le seul `done` n'atteignait donc JAMAIS le
           * fil vivant. Meme patron que la carte de livraison jetee ci-dessus, un cran plus loin — non
           * plus a la frontiere de persistance, mais a celle de l'AFFICHAGE.
           */
          const livraison = closingTurnDelivery(turnId, pilotEvent.text, streamedSpoken)
          if (livraison) {
            os.conversations.applyTurnEvent(conversationId, turnId, livraison.durable)
            emitToLiveWindows(BrowserWindow.getAllWindows(), 'pilot:event', {
              ...livraison.live,
              conversationId,
              turnId
            })
            try {
              appendTurnEvent(turnJournalRoot, conversationId, turnId, {
                kind: 'delta',
                text: livraison.durable.text,
                at: Date.now()
              })
            } catch {
              /* journal best-effort */
            }
          }
          // GROW PROPOSEE PAR LE CODE : une demande d'action LIVREE finit sur un bouton
          // `/grow`, decide ici sur l'issue structuree du run, jamais sur les mots du modele.
          // Proposee seulement : la ligne est un bouton du champ de saisie, rien n'est lance.
          const ligneGrow = ligneDePropositionGrow(
            pilotEvent.outcome,
            [...messages].reverse().find((m) => m.role === 'user')?.content
          )
          if (ligneGrow) {
            const propositionGrow = {
              kind: 'delta' as const,
              streamId: `${turnId}:grow`,
              text: ligneGrow
            }
            os.conversations.applyTurnEvent(conversationId, turnId, propositionGrow)
            emitToLiveWindows(BrowserWindow.getAllWindows(), 'pilot:event', {
              ...propositionGrow,
              conversationId,
              turnId
            })
            try {
              appendTurnEvent(turnJournalRoot, conversationId, turnId, {
                ...propositionGrow,
                at: Date.now()
              })
            } catch {
              /* journal best-effort */
            }
          }
          // Le raisonnement accumule entre dans la trace ICI, une seule fois, a la cloture du tour.
          const raisonnement = raisonnementDuTour.texte.trim()
          // ... et dans le TOUR lui-meme, il y est DEJA, rafale par rafale : on n'ecrit que ce qui
          // attend encore. Reecrire le texte entier le DEDOUBLERAIT (le reducteur concatene).
          raisonnementDuTour.vider()
          // ... et le décodage d'image : même vidage, par symétrie. Le routage du `done` a déjà
          // vidé les deux tampons : celui-ci ne prend rien aujourd'hui.
          lookDecodeDuTour.vider()
          // ... et le JOURNAL DES ACTIONS avec lui, pour la même raison exactement : une seule
          // écriture à la clôture, la vue ayant déjà son direct.
          if (conversationId && streamedActions.length > 0)
            os.conversations.applyTurnEvent(conversationId, turnId, {
              kind: 'actions-log',
              lines: streamedActions
            })
          // ... et la DUREE DU RAISONNEMENT, que la capsule « Raisonnement » affiche en secondes
          // (R5) : la meme mesure que son compteur en direct, du debut du tour a sa
          // cloture. Sans elle, un tour relu montrait « Raisonnement terminé » sans aucun chiffre.
          // Ecrite meme sans texte de pensee : sur un modele dont la pensee arrive chiffree, la
          // capsule compte quand meme. Un tour REPRIS apres un crash compte depuis sa reprise.
          if (conversationId)
            os.conversations.applyTurnEvent(conversationId, turnId, {
              kind: 'reasoning-duration',
              ms: performance.now() - turnStartedAtMs
            })
          if (conversationId && raisonnement) {
            try {
              traceSequence = rebaseTraceSequence(causalTrace, conversationId, traceSequence)
              const reasoningEvent = reasoningToTraceEvent({
                id: `${turnId}:reasoning`,
                conversationId,
                turnId,
                parentId: traceParentId,
                timestamp: new Date().toISOString(),
                sequence: traceSequence++,
                text: raisonnement
              })
              causalTrace.append(reasoningEvent)
              traceParentId = reasoningEvent.id
            } catch {
              /* trace best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
            }
          }
          // L'issue d'orchestration entre dans la trace comme verdict de CONTROLE type, au lieu de
          // rester du texte libre que rien ne peut filtrer ni compter.
          const issue = pilotEvent.outcome
          if (issue?.status === 'failed') echecOrchestration = raisonDeLEchec(issue)
          if (issue && isDeliveredOrchestrationOutcome(issue)) {
            const verdict = issue.verdictDuJuge as { valide?: unknown } | undefined
            orchestrationReussie = verdict?.valide !== false
          }
          if (conversationId && issue && Object.keys(issue).length > 0) {
            try {
              const outcomeEvent = appendObservedOrchestrationOutcome(causalTrace, {
                conversationId,
                turnId,
                timestamp: new Date().toISOString(),
                outcome: issue
              })
              traceSequence = Math.max(traceSequence, outcomeEvent.sequence + 1)
              traceParentId = outcomeEvent.id
            } catch {
              /* trace best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
            }
          }
          /**
           * ... et dans le JOURNAL de la conversation. Le raisonnement, le cout reel du tour et
           * l'issue d'orchestration n'y figuraient PAS : ils partaient dans le tour et dans le
           * trace-store (Observatory) seulement. Comme le journal est desormais ce qui est ANALYSE
           * a la place de l'Observatory, l'information doit y etre ECRITE, pas seulement produite.
           */
          try {
            for (const journalEvent of closingJournalEvents(
              {
                reasoning: raisonnement,
                usage: turnUsage ? { ...turnUsage } : undefined,
                outcome: issue
              },
              Date.now()
            ))
              appendTurnEvent(turnJournalRoot, conversationId, turnId, journalEvent)
          } catch {
            /* journal best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
          }
          durableEvent = { kind: 'done', sessionId: turnSessionId }
        } else if (pilotEvent.kind === 'cancellation') durableEvent = { kind: 'cancelled' }
        if (durableEvent) {
          if (durableEvent.kind === 'result' && durableEvent.attachments?.length) {
            // La conversation n'a besoin que de la carte resultat. Le binaire brut reste dans le
            // journal de reprise borne ci-dessous, pas dans le WAL general ni dans la vue.
            const conversationEvent = { ...durableEvent }
            delete conversationEvent.attachments
            os.conversations.applyTurnEvent(conversationId, turnId, conversationEvent)
          } else {
            os.conversations.applyTurnEvent(conversationId, turnId, durableEvent)
          }
          // Survie niveau 2 : le même événement va AUSSI dans le journal fichier du tour, pour
          // pouvoir repérer/rejouer un tour resté inachevé après une fermeture complète de l'app.
          try {
            appendTurnEvent(turnJournalRoot, conversationId, turnId, {
              ...durableEvent,
              at: Date.now()
            })
          } catch {
            /* journal best-effort : ne jamais casser un tour pour une écriture de trace */
          }
        }
      }
      /**
       * VEILLEUR D'INACTIVITE — un tour qui ne finit jamais ne doit pas rester SILENCIEUX.
       *
       * Vecu par l'utilisateur : un fil le matin, un fil le soir — toutes deux figees en
       * statut `streaming`, contenu « [a execute orchestrate] », action `ok: null`. Ni reponse, ni
       * erreur, ni moyen de savoir que c'est mort. Sa demande : « ma derniere convers in app a encore
       * foire, repare pour les prochains prompts ».
       *
       * Les quatre gardes de forme posees plus tot ne peuvent RIEN ici : elles s'arment a la FIN d'un
       * tour, et ce tour n'en a pas. On surveille donc l'absence de signe de vie — tout evenement du
       * pilote (delta, action, resultat, raisonnement) en est un.
       *
       * Le plafond est volontairement LARGE : il ne s'agit pas de brider un travail long mais de
       * distinguer « long » de « MORT ». Une orchestration active emet regulierement ; un tour qui
       * n'emet plus rien pendant vingt minutes n'est plus en train de travailler.
       */
      const PLAFOND_INACTIVITE_MS = 20 * 60 * 1000
      let dernierSigneDeVie = Date.now()
      let commandesEnVol = 0
      /*
       * UNE COMMANDE QUI TOURNE EST UN SIGNE DE VIE — MEME QUAND ELLE N'EMET RIEN.
       *
       * Defaut vecu le 2026-09-04 : entre `command` (le depart) et `result` (l'arrivee),
       * une commande longue n'emet AUCUN evenement. Une suite de tests de 233 s, deux editions
       * coupees a 182 s et l'attente du modele ont suffi a franchir le plafond : le tour a ete tue
       * avec « aucun signe de vie depuis 20 minutes » ALORS QU'IL TRAVAILLAIT.
       *
       * On ne relache pas la garde — elle existe pour les tours REELLEMENT morts (
       * Figes sur « [a execute orchestrate] »). On la rend EXACTE. La decision elle-meme
       * vit dans `verdictVeilleurInactivite`, pour etre testable sans horloge : voir
       * `veilleur-inactivite.test.ts`.
       */
      veilleur = setInterval(() => {
        const verdict = verdictVeilleurInactivite({
          inactifDepuisMs: Date.now() - dernierSigneDeVie,
          commandesEnVol,
          plafondMs: PLAFOND_INACTIVITE_MS
        })
        // Une commande en vol REARME le compte a rebours : des qu'elle revient, il repart de zero.
        if (verdict === 'commande-en-vol') {
          dernierSigneDeVie = Date.now()
          return
        }
        if (verdict === 'patienter') return
        if (veilleur) clearInterval(veilleur)
        // Un motif NOMME, jamais un arret muet : l'utilisateur doit lire pourquoi son tour s'arrete.
        // Le motif porte le PREFIXE qui le requalifie en ECHEC plus bas — sans lui, cet arret
        // repassait pour une annulation volontaire et le motif etait jete (2026-09-02).
        controller.abort(motifInactivite(PLAFOND_INACTIVITE_MS))
      }, 60_000)
      veilleur.unref()

      const handlePilotEvent = (incomingPilotEvent: PilotEvent): void => {
        dernierSigneDeVie = Date.now()
        // UNE SEULE HEURE par evenement, posee ICI (rail du tour) : la meme valeur part
        // au fil en direct (`pilot:event`) et a l'enregistrement (`applyDurableEvent`, qui ne la
        // garde que sur le texte et les commandes), donc le tour relu apres un redemarrage affiche
        // les memes heures que le direct. Le fil date aussi le DEBUT du tour au premier evenement.
        let pilotEvent =
          incomingPilotEvent.at === undefined
            ? { ...incomingPilotEvent, at: dernierSigneDeVie }
            : incomingPilotEvent
        if (conversationId && pilotEvent.kind === 'artifact' && pilotEvent.artifact) {
          try {
            pilotEvent = {
              ...pilotEvent,
              artifact: materializeChatArtifact(pilotEvent.artifact, conversationId, turnId)
            }
          } catch (error) {
            pilotEvent = {
              kind: 'error',
              text:
                error instanceof Error ? error.message : 'Conservation de l’artefact impossible',
              iteration: pilotEvent.iteration
            }
          }
        }
        if (conversationId) {
          const structuredIncident = incidentFromPilotEvent({
            kind: pilotEvent.kind,
            name: pilotEvent.name,
            text: pilotEvent.kind === 'prompt-call' ? pilotEvent.error : pilotEvent.text,
            ok: pilotEvent.ok,
            data: pilotEvent.data,
            status: pilotEvent.kind === 'prompt-call' ? pilotEvent.status : undefined
          })
          // ARRÊT VOULU ⇒ AUCUN incident. Le chemin du tour pilote était déjà protégé (`signal.aborted`),
          // mais pas celui de l'ORCHESTRATION : un run coupé finit rouge, et rouge valait incident. D'où
          // la boucle rapportée — couper un run kaizen en engendrait un autre.
          if (structuredIncident && !activeChatTurns.wasDeliberatelyStopped(conversationId)) {
            // Les mêmes incidents structurés alimentent les règles Watchdog. La détection existait
            // déjà (`incidentFromPilotEvent`) mais n'était exposée nulle part : elle mourait dans un
            // module invisible. On ne la réécrit pas, on la BRANCHE.
            void notifyWatchdogWorkflowIncident(structuredIncident, conversationId)
          }
        }
        if (pilotEvent.kind === 'taches-de-fond') {
          // Consommé ici, jamais diffusé : la réponse porte déjà la phrase « reviendra dans ce fil ».
          // La relance part tout de suite ; le tour de reprise, lui, attend que le fil soit libre.
          if (conversationId && Array.isArray(pilotEvent.data) && deps.relancerTachesDeFond)
            deps.relancerTachesDeFond(conversationId, pilotEvent.data as TacheDeFondARelancer[])
          return
        }
        if (
          pilotEvent.kind === 'result' &&
          pilotEvent.name === 'orchestrate' &&
          pilotEvent.ok !== false &&
          pilotEvent.data &&
          typeof pilotEvent.data === 'object'
        ) {
          const outcome = pilotEvent.data as Record<string, unknown>
          if (isDeliveredOrchestrationOutcome(outcome)) {
            const preuve =
              outcome.controleDuLot === true ? 'contrôles du lot réussis' : 'judge vert'
            verification = {
              complete: true,
              evidence:
                typeof outcome.runPath === 'string'
                  ? `${preuve}, RUN ${outcome.runPath}`
                  : `${preuve} et gate validée`
            }
          }
        }
        // Un bloc posé par `montrer_bloc` n'est pas du texte DIT par le modèle : compté
        // ici, il s'intercalerait dans le déjà-dit (avant + bloc + après) ; `resteADire` n'y
        // retrouverait plus le texte de clôture « avant + après » et le republierait en entier.
        // Même chose pour la ligne « Compréhension » : écrite par le petit modèle en parallèle,
        // elle tombe souvent au milieu de la réponse, qui était alors affichée deux fois.
        if (
          pilotEvent.kind === 'delta' &&
          pilotEvent.text &&
          !estUnFluxDeBloc(pilotEvent.streamId) &&
          pilotEvent.streamId !== FLUX_LECTURE_RETENUE
        ) {
          // Deux itérations d'un même tour sont deux MESSAGES : les coller bout à bout soudait la
          // fin de l'un au début de l'autre (« …du balayage.```html-render »), ce qui sortait le
          // bloc mis en forme en texte brut. Cf. coller-texte-parle.ts pour le défaut mesuré.
          streamedSpoken = collerTexteParle(
            streamedSpoken,
            pilotEvent.text,
            iterationDuDernierDelta === pilotEvent.iteration
          )
          iterationDuDernierDelta = pilotEvent.iteration
        }
        // Accumule la pensee ; un evenement d'une autre sorte (action, commande, texte, fin) ecrit
        // dans le tour la rafale qui vient de finir.
        // Le CLI livre des paragraphes complets : même après look, il alterne comptes rendus,
        // résumés et avancement. Les flux mot par mot ne permettent pas de lire un en-tête.
        if (chargeLaSkillLook(pilotEvent)) lookActif = true
        const versLeDecodage =
          pilotEvent.kind === 'reasoning' &&
          lookActif &&
          (!pilotEvent.paragrapheComplet || estCompteRenduLook(pilotEvent.text ?? ''))
        if (pilotEvent.kind === 'reasoning') {
          const bloc = versLeDecodage ? lookDecodeDuTour : raisonnementDuTour
          if (lookActif && pilotEvent.paragrapheComplet) {
            // Deux paragraphes successifs peuvent changer de bloc sans commande intermédiaire.
            const precedent = versLeDecodage ? raisonnementDuTour : lookDecodeDuTour
            precedent.vider()
            const suite = versLeDecodage ? lookDecodeDejaEcrit : raisonnementDejaEcrit
            if (!suite && !bloc.texte && pilotEvent.text)
              pilotEvent = { ...pilotEvent, text: pilotEvent.text.trimStart() }
          }
          bloc.recevoir(pilotEvent)
        } else {
          // Un événement qui n'est pas de la pensée vide les deux tampons, chacun ce qu'il contient.
          raisonnementDuTour.recevoir(pilotEvent)
          lookDecodeDuTour.recevoir(pilotEvent)
        }
        if (pilotEvent.kind === 'provider-status' && pilotEvent.text) {
          // Le tour ENREGISTRÉ garde la commande entière, comme le direct : relu, le
          // bloc Actions ne montrait sinon qu'une commande coupée à 120 caractères.
          const ligneEntiere = statutComplet(pilotEvent.text, cibleEntiereDe(pilotEvent.data))
          if (streamedActions.at(-1) !== ligneEntiere) streamedActions.push(ligneEntiere)
          // UN GESTE FINI DE L'AGENT ENTRE DANS LA TRACE (nom, issue, durée, et ce qu'il a reçu et
          // rendu quand le modèle IA le fournit), comme les preuves d'exécution d'un run.
          const geste = conversationId ? gesteDeLaLigne(pilotEvent.text) : undefined
          if (conversationId && geste) {
            try {
              traceSequence = rebaseTraceSequence(causalTrace, conversationId, traceSequence)
              causalTrace.append(
                evenementGesteAgent({
                  conversationId,
                  turnId,
                  id: `${turnId}:geste:${randomUUID()}`,
                  sequence: traceSequence,
                  finAt: Date.now(),
                  geste,
                  detail: pilotEvent.detail
                })
              )
              traceSequence += 1
            } catch {
              /* trace best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
            }
          }
        }
        if (pilotEvent.kind === 'think' && pilotEvent.text) {
          spoken.push(pilotEvent.text)
        }
        if (pilotEvent.kind === 'command' && pilotEvent.name)
          etiquettesAction.push(`[a exécuté ${pilotEvent.name}]`)
        // LE COMPTEUR DU VEILLEUR. Une commande part (`command`) et revient (`result`) : entre les
        // deux, le tour peut rester muet des minutes sans etre mort. `Math.max(0, …)` garde le
        // compte sain si un `result` arrive sans `command` (evenement rejoue, reprise apres crash).
        if (pilotEvent.kind === 'command') commandesEnVol += 1
        if (pilotEvent.kind === 'result') commandesEnVol = Math.max(0, commandesEnVol - 1)
        if (pilotEvent.kind === 'done' && pilotEvent.usage) turnUsage = pilotEvent.usage
        if (pilotEvent.kind === 'done' && pilotEvent.text?.trim())
          completedText = pilotEvent.text.trim()
        if (pilotEvent.kind === 'prompt-call' && pilotEvent.callUsage) {
          // L'OCCUPATION N'EST PAS LE CUMUL. `callUsage.inputTokens` est l'usage AGREGE que le
          // `result` du CLI porte pour tout l'appel de pilote : le lire ici rejouait exactement le
          // defaut que `claude.occupation-fenetre.test.ts` avait ferme cote provider. Mesure du
          // 2026-09-05 sur les 435 enregistrements `chat-usage` de `.autowin-data` : 423 (97 %)
          // portaient `derniereEntree === inputTokens`, jusqu'a 18,9 M pour une fenetre de 200 k.
          // Le champ desagrege existe sur le MEME objet — on le prend, et on ECARTE le repli.
          //
          // POURQUOI ON N'ECRIT RIEN QUAND LE PROVIDER NE DESAGREGE PAS : le repli sur le cumul
          // rendait un MAJORANT, ecrit ensuite comme une occupation qu'on ne pouvait plus
          // distinguer d'une mesure. Constat du 2026-09-05, APRES la desagregation : une occupation
          // de 2 413 317 tokens ecrite pour une fenetre de 1 M — plus du double, donc impossible.
          // `context-gauge.ts` tranche deja ce dilemme dans l'autre sens et ses tests le figent :
          // « une jauge fausse est pire qu'une jauge absente — elle est crue ». On applique la meme
          // regle a la source : pas de mesure plutot qu'un nombre qui n'en est pas une.
          const occupation = occupationDeFenetre(pilotEvent.callUsage)
          if (!occupation.replicumul) {
            derniereEntree = occupation.entree
            derniereEntreeCache = occupation.cache
          }
        }
        if (pilotEvent.kind === 'prompt-call' && pilotEvent.sessionId)
          turnSessionId = pilotEvent.sessionId
        if (pilotEvent.kind === 'prompt-call' && pilotEvent.resolvedModel)
          turnResolvedModel = pilotEvent.resolvedModel
        if (pilotEvent.kind === 'prompt-call' && pilotEvent.prompt) {
          const reasoningEffort = pilotEvent.prompt.options.reasoningEffort
          turnPromptIdentity ??= {
            provider: pilotEvent.prompt.provider,
            model: pilotEvent.prompt.model,
            reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : undefined
          }
        }
        if (pilotEvent.kind === 'prompt-call') {
          // `ExecutionSupervisor` a deja solde la reservation avant que le pilote emette cet
          // evenement. Persister ce snapshot MAINTENANT evite qu'un crash a l'appel suivant perde
          // le cout du precedent ; la publication terminale reste dedupliquee par snapshot.
          const settledUsage = os.executionSupervisor.currentSnapshot()
          if (settledUsage) {
            supervisedUsage = settledUsage
            persistSupervisedChatUsage(settledUsage)
          }
        }
        /**
         * TOUT LE RESTE DU PILOTE DANS LE JOURNAL. `applyDurableEvent` ne retient que 8 `kind` sur
         * les 14 emis ; `error`, `retry`, `provider-status`, `action-progress` et le `reasoning`
         * par iteration n'atteignaient donc AUCUN fichier — produits, puis jetes a la frontiere
         * d'ecriture. Aucun affichage ne peut montrer ce qui n'est pas ecrit : c'est ici la cause
         * du journal ou « on ne voit rien ». Un `kind` inconnu est ecrit tel quel, jamais perdu.
         * AVANT `applyDurableEvent` : la rafale de pensée en attente part au disque
         * avant la commande, le texte ou la fin que celui-ci écrit — la pensée reste à sa place.
         * Les deux écritures ne portent jamais le même `kind` : l'ordre d'un même événement tient.
         * SAUF le décodage d'image : il n'entre pas dans le journal. `readTurnEvents`
         * (src/main/kaizen/autowin-kaizen-context.ts) relit les événements d'un tour, tous genres
         * confondus, et les rend au modèle ; le fil et la conversation gardent le texte (lookDecode).
         */
        // fix-ok: kaizen relit tous les événements d'un tour, sans filtre de genre : le décodage ne doit pas entrer dans ce journal.
        if (conversationId && !versLeDecodage) {
          try {
            journalDuPilote.recevoir(pilotEvent, Date.now())
          } catch {
            /* journal best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
          }
        }
        applyDurableEvent(pilotEvent)
        if (conversationId && pilotEvent.kind === 'prompt-call' && pilotEvent.prompt) {
          // L'APPEL PROVIDER dans le journal : prompt systeme, options, usage/cout, modele resolu,
          // duree, statut/erreur. Jusqu'ici seul le trace-store le savait — le journal ne portait
          // que les deltas de reponse, d'ou un log juge « super pauvre ».
          try {
            for (const journalEvent of promptCallJournalEvents(
              pilotEvent,
              promptJournalMemory,
              Date.now()
            ))
              appendTurnEvent(turnJournalRoot, conversationId, turnId, journalEvent)
          } catch {
            /* journal best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
          }
          traceSequence = rebaseTraceSequence(causalTrace, conversationId, traceSequence)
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
            traceSequence,
            traceParentId
          )
          for (const traceEvent of promptTraceEvents) causalTrace.append(traceEvent)
          traceParentId = `${promptCall.id}:3`
          traceSequence += promptTraceEvents.length
          traceActionIndex = 0
        }
        if (
          conversationId &&
          (pilotEvent.kind === 'command' ||
            pilotEvent.kind === 'result' ||
            pilotEvent.kind === 'error' ||
            pilotEvent.kind === 'retry' ||
            pilotEvent.kind === 'cancellation')
        ) {
          traceSequence = rebaseTraceSequence(causalTrace, conversationId, traceSequence)
          traceActionIndex++
          const action = pilotActionToTraceEvent({
            // `traceActionOrdinal` et NON `traceActionIndex` : ce dernier est remis a zero a chaque
            // `prompt-call`, ce qui faisait collisionner deux `retry` d'un meme tour sur
            // `…:action:0:retry` — `TraceStore.append` jetait alors « evenement duplique » et le tour
            // entier echouait. L'ordinal, lui, ne se reinitialise jamais.
            id: traceActionEventId({
              turnId,
              kind: pilotEvent.kind,
              actionId: pilotEvent.actionId,
              iteration: pilotEvent.iteration,
              ordinal: traceActionOrdinal++
            }),
            conversationId,
            turnId,
            // Seul le `result` change de parent : sa command, celle de SON action. Le reste suit
            // toujours l'événement précédent, et une command inconnue (tour repris) n'y change rien.
            parentId:
              (pilotEvent.kind === 'result' && pilotEvent.actionId
                ? commandeDeLAction.get(pilotEvent.actionId)
                : undefined) ?? traceParentId,
            timestamp: new Date().toISOString(),
            sequence: traceSequence++,
            kind: pilotEvent.kind,
            name: pilotEvent.name,
            data:
              pilotEvent.kind === 'command'
                ? pilotEvent.args
                : (pilotEvent.data ?? pilotEvent.text),
            ok: pilotEvent.ok
          })
          causalTrace.append(action)
          traceParentId = action.id
          if (pilotEvent.kind === 'command' && pilotEvent.actionId)
            commandeDeLAction.set(pilotEvent.actionId, action.id)
          /*
           * LE RECU D'AUTORITE, EMIS AU MEME ENDROIT QUE L'APPEL.
           *
           * Jusqu'au 2026-09-06 l'enveloppe `authority` etait definie, validee et RENDUE par
           * Observatory, mais aucun code de production ne l'ecrivait : la piste « Ancienne autorite
           * & mutations » n'apparaissait donc dans aucune conversation reelle. Le recu se pose ici,
           * a l'appel de commande, parce que c'est le seul point qui connait a la fois la commande
           * NOMMEE et le tour ou elle est jouee. Ecriture best-effort : une trace n'a jamais le
           * droit de faire echouer un tour deja paye.
           */
          if (pilotEvent.kind === 'command' && pilotEvent.name) {
            try {
              const specification = bus
                .catalog()
                .find((command) => command.name === pilotEvent.name)
              causalTrace.append(
                authorityReceiptToTraceEvent({
                  id: `${action.id}:authority`,
                  conversationId,
                  turnId,
                  parentId: action.id,
                  timestamp: new Date().toISOString(),
                  sequence: traceSequence++,
                  command: pilotEvent.name,
                  annotations: specification?.annotations,
                  // Le chat execute sans plan prealable ni confirmation systematique.
                  mode: 'auto'
                })
              )
            } catch (erreur) {
              console.warn(
                `[trace] recu d'autorite non ecrit pour ${pilotEvent.name} : ${erreur instanceof Error ? erreur.message : String(erreur)}`
              )
            }
          }
        }
        /**
         * Un artefact produit par le modele entre AUSSI dans la trace causale.
         *
         * Constate le 2026-08-07 : l'artefact etait persiste dans le tour de chat et dans le journal
         * du tour, mais `src/main/activity/` ne le connaissait pas du tout — Observatory omettait
         * donc un livrable tout en pretendant montrer ce que le tour avait produit. Meme patron que
         * le cout jete : produire l'information puis la perdre a la frontiere de persistance.
         *
         * L'ecriture est best-effort : une trace n'a jamais le droit de faire echouer un tour deja
         * paye.
         */
        if (conversationId && pilotEvent.kind === 'artifact' && pilotEvent.artifact) {
          try {
            traceSequence = rebaseTraceSequence(causalTrace, conversationId, traceSequence)
            const artifactEvent = chatArtifactToTraceEvent({
              id: `${turnId}:artifact:${traceArtifactOrdinal++}`,
              conversationId,
              turnId,
              parentId: traceParentId,
              timestamp: new Date().toISOString(),
              sequence: traceSequence++,
              artifact: pilotEvent.artifact as Parameters<
                typeof chatArtifactToTraceEvent
              >[0]['artifact']
            })
            causalTrace.append(artifactEvent)
            traceParentId = artifactEvent.id
          } catch {
            /* trace best-effort : ne jamais casser un tour pour une ecriture d'observabilite */
          }
        }
        // Idem pour le flux de chat : une fenetre fermee est un non-evenement, pas une erreur du
        // tour en cours (qui est deja paye et persiste).
        const livePilotEvent = { ...pilotEvent }
        delete livePilotEvent.attachments
        // La sortie entière d'un outil n'a rien à faire dans le flux en direct : la trace la garde,
        // le panneau Détails la relit au clic.
        delete livePilotEvent.detail
        if (tourClos) return
        emitToLiveWindows(BrowserWindow.getAllWindows(), 'pilot:event', {
          ...livePilotEvent,
          // Le décodage d'image part en direct sous SON genre : le fil le range dans son bloc, et la
          // pensée générale ne le voit jamais.
          ...(versLeDecodage ? { kind: 'look-decode' } : {}),
          conversationId,
          turnId
        })
      }
      const delayedPilotFixture =
        isolatedTestInstance && safe.at(-1)?.content.startsWith('[[autowin-fixture-delayed-pilot]]')
      const autoKaizenFailureFixture =
        isolatedTestInstance &&
        safe.at(-1)?.content.startsWith('[[autowin-fixture-auto-kaizen-error]]')
      const durableStreamPrefix = '[[autowin-fixture-durable-stream]]'
      const durableStreamFixture =
        isolatedTestInstance && safe.at(-1)?.content.startsWith(durableStreamPrefix)
      if (autoKaizenFailureFixture) {
        const fixtureEvents: PilotEvent[] = [
          {
            kind: 'command',
            actionId: `${turnId}:fixture-auto-kaizen`,
            name: 'verify',
            args: { command: 'fixture rouge' }
          },
          {
            kind: 'result',
            actionId: `${turnId}:fixture-auto-kaizen`,
            name: 'verify',
            ok: false,
            data: { error: 'Exit code: 1', source: 'isolated-auto-kaizen-fixture' }
          },
          { kind: 'done', text: 'Erreur structurée de fixture transmise à Auto-Kaizen.' }
        ]
        for (const fixtureEvent of fixtureEvents) handlePilotEvent(fixtureEvent)
        broadcast({
          type: 'orchestrate-end',
          convId: conversationId,
          status: 'red',
          detail: 'Fixture isolée : orchestration rouge vérifiable de bout en bout.'
        })
      } else if (durableStreamFixture) {
        const target = safe.at(-1)?.content.slice(durableStreamPrefix.length).trim() || 'fixture'
        let fixtureCall = 0
        const fixtureProvider: ProviderAdapter = {
          id: 'autowin-durable-fixture',
          auth: async () => true,
          async *send(): AsyncGenerator<StreamChunk, SendResult, void> {
            fixtureCall += 1
            if (fixtureCall > 1) {
              return {
                text: '',
                provider: 'autowin-durable-fixture',
                systemInjected: true
              }
            }
            /*
             * CIBLE `supprimer:<id>` — la SEULE façon d'exercer une commande DESTRUCTIVE de bout en
             * bout, dans une instance isolée uniquement (`isolatedTestInstance` garde tout ce bloc).
             *
             * Mesuré le 2026-09-06 : le reçu d'autorité disparaissait précisément sur les commandes
             * destructives (la politique les classe « à confirmer », et le reçu était alors refusé
             * puis avalé par un catch). Le corriger sans pouvoir le PROUVER en exécution laissait le
             * cas le plus à risque couvert par des tests unitaires seuls. Ici la suppression est
             * RÉELLE, sur une conversation jetable créée pour ça par l'appelant de la fixture.
             */
            const suppression = target.startsWith('supprimer:')
              ? target.slice('supprimer:'.length).trim()
              : undefined
            const commande = suppression
              ? `d>{"name":"remove_conversation","args":{"id":${JSON.stringify(suppression)}}}</cmd>`
              : `d>{"name":"get_state","args":{"target":${JSON.stringify(target)},"token":"fixture-secret"}}</cmd>`
            /*
             * CIBLE `cloture` — un fil LONG dont le bloc de clôture n'arrive QU'À LA FIN.
             *
             * Elle reproduit la forme exacte du défaut vécu le 2026-08-17 : « je n'ai vu que la
             * première ligne, le reste n'est apparu qu'après mon message suivant ». Deux propriétés
             * sont nécessaires pour l'exercer, et aucune fixture ne les avait ensemble :
             *   · le fil doit DÉPASSER la hauteur de la fenêtre, sinon « le bloc est hors champ »
             *     n'est même pas une hypothèse testable — une sonde précédente a rendu « rien à
             *     défiler », donc rien à conclure ;
             *   · le bloc de clôture ne doit PAS être dans les deltas : il n'existe que dans le
             *     texte final, celui que porte l'événement `done`. C'est précisément ce chemin-là
             *     qui lâchait.
             * Déterministe, sans appel de modèle, et réservée à l'instance isolée comme tout ce bloc.
             */
            if (target === 'cloture') {
              const lignes = Array.from(
                { length: 40 },
                (_, index) =>
                  `Ligne ${String(index + 1).padStart(2, '0')} — corps de réponse assez long pour dépasser la fenêtre du fil.\n`
              )
              for (const ligne of lignes) {
                yield { delta: ligne }
                await new Promise((resolve) => setTimeout(resolve, 20))
              }
              const cloture = [
                '',
                '✅ Fait',
                'Le corps de la réponse a été diffusé en 40 lignes.',
                '',
                '📍 Maintenant',
                "Le bloc de clôture n'existe que dans le texte final.",
                '',
                '⏳ Reste à faire',
                'aucune limite connue',
                '',
                '👉 Recommandé',
                'vérifier que ce bloc est visible sans faire défiler.'
              ].join('\n')
              return {
                text: lignes.join('') + cloture,
                provider: 'autowin-durable-fixture',
                systemInjected: true
              }
            }
            const chunks = ['Je ', 'réponds ', 'progressivement.', '<cm', commande, ' Terminé.']
            for (const delta of chunks) {
              yield { delta }
              if (!delta.startsWith('<') && !delta.startsWith('d>'))
                await new Promise((resolve) => setTimeout(resolve, 120))
            }
            return {
              text: chunks.join(''),
              provider: 'autowin-durable-fixture',
              systemInjected: true
            }
          }
        }
        const fixtureRegistry = new ProviderRegistry().register(fixtureProvider)
        const fixtureRoles = new RoleModelConfig({
          orchestrator: { provider: fixtureProvider.id, model: 'deterministic-fixture' }
        })
        const fixtureBus = {
          catalog: () => bus.catalog(),
          snapshot: () => bus.snapshot(),
          snapshotForPrompt: () => bus.snapshotForPrompt(),
          exec: async (name: string, args: Record<string, unknown>) =>
            bus.exec(name, args, conversationId, undefined, turnId)
        } as AppCommandBus
        await new AgentPilot(fixtureRegistry, fixtureRoles, fixtureBus).chat(
          safe,
          handlePilotEvent,
          undefined,
          6,
          conversationId,
          controller.signal
        )
        if (conversationId && target === 'observatory-critical-path') {
          const appendFixtureEvent = (
            id: string,
            type: 'decision' | 'tool-result' | 'gate' | 'verdict',
            status: 'pending' | 'completed',
            content: string,
            parentId?: string
          ): void => {
            causalTrace.append({
              schema: 'autowin.trace/v1',
              id,
              conversationId,
              turnId,
              ...(parentId ? { parentId } : {}),
              timestamp: new Date().toISOString(),
              sequence: causalTrace.nextSequence(conversationId),
              type,
              status,
              actor: { id: 'autowin-fixture', kind: 'system', label: 'Fixture Observatory' },
              channel: 'internal',
              payloads: [
                {
                  kind: type === 'tool-result' ? 'tool-result' : 'reasoning',
                  content
                }
              ],
              observation: { boundary: 'isolated-observatory-fixture', fidelity: 'exact' }
            })
          }
          const openId = `${turnId}:fixture-decision-open`
          appendFixtureEvent(
            openId,
            'decision',
            'pending',
            JSON.stringify({
              hypothesis: 'Le flux live doit actualiser Observatory',
              expectedSignal: 'un nouvel evenement apparait sans clic sur Actualiser'
            })
          )
          const closedId = `${turnId}:fixture-decision-closed`
          appendFixtureEvent(
            closedId,
            'decision',
            'completed',
            JSON.stringify({
              hypothesis: 'Le recu autorite est rendu',
              expectedSignal: 'la piste Autorite expose mode, risque et decision'
            })
          )
          const observationId = `${turnId}:fixture-observation`
          appendFixtureEvent(
            observationId,
            'tool-result',
            'completed',
            'Recu get_state observe',
            closedId
          )
          const gateId = `${turnId}:fixture-gate`
          appendFixtureEvent(
            gateId,
            'gate',
            'completed',
            'Signal visible et structure',
            observationId
          )
          appendFixtureEvent(
            `${turnId}:fixture-verdict`,
            'verdict',
            'completed',
            'Preuve acceptee',
            gateId
          )
        }
      } else if (delayedPilotFixture) {
        await new Promise<void>((resolve, reject) => {
          const finish = (): void => {
            controller.signal.removeEventListener('abort', cancel)
            resolve()
          }
          const cancel = (): void => {
            clearTimeout(timeout)
            reject(new Error('aborted'))
          }
          const timeout = setTimeout(finish, 600)
          if (controller.signal.aborted) cancel()
          else controller.signal.addEventListener('abort', cancel, { once: true })
        })
        const fixtureEvents = [
          { kind: 'think', text: 'événement tardif correctement routé' },
          { kind: 'command', name: 'get_state', args: { target: 'late-conversation' } },
          { kind: 'result', name: 'get_state', ok: true, data: { source: 'isolated' } },
          { kind: 'command', name: 'navigate', args: { tab: 'memory' } },
          { kind: 'result', name: 'navigate', ok: true, data: { activeTab: 'memory' } },
          { kind: 'done', text: 'fixture pilot terminée' }
        ]
        for (const fixtureEvent of fixtureEvents) handlePilotEvent(fixtureEvent as PilotEvent)
      } else
        await os.runChatTurn(
          last?.content ?? 'chat',
          controller.signal,
          () => {
            // Le supervisor peut annuler pour budget/watchdog sans que le controller UI soit lui-meme
            // aborté. Le pilote doit voir CE signal combine pour ne jamais retenter apres le cut-off.
            const supervisedSignal = os.executionSupervisor.currentSignal() ?? controller.signal
            const turnPilot = policy?.readOnly
              ? new AgentPilot(os.registry, os.roles, {
                  catalog: () => [],
                  snapshotForPrompt: async () => ({ mode: 'watchdog-read-only' }),
                  exec: async () => ({
                    ok: false,
                    error: 'Triage Watchdog en lecture seule : aucune commande autorisee.'
                  })
                } as unknown as AppCommandBus)
              : pilot
            const watchdogReadOnlyProfile = policy?.readOnly && policy.background
            const pilotSendLimits =
              policy?.maxBudgetUsd || watchdogReadOnlyProfile || policy?.background
                ? {
                    ...(policy?.maxBudgetUsd ? { maxBudgetUsd: policy.maxBudgetUsd } : {}),
                    ...(watchdogReadOnlyProfile
                      ? { systemProfile: 'watchdog-read-only' as const }
                      : {}),
                    // Tâche planifiée ou veille : personne ne répondrait à la question des deux
                    // lectures (deux-lectures.ts).
                    ...(policy?.background ? { tourDeFond: true } : {})
                  }
                : undefined
            return turnPilot.chat(
              safe,
              handlePilotEvent,
              // Aucune fenêtre de question : le canal `<question>` du modèle est fermé
              // (`modeles/model-questions.ts`), un tour bloqué tranche lui-même.
              undefined,
              policy?.maxIterations ?? CAP_ITERATIONS_TOUR,
              conversationId,
              supervisedSignal,
              conversationId ? () => drainPendingDirectives(conversationId) : undefined,
              bindingOverride,
              turnId,
              turnRuntimeBinding,
              recovery?.providerCall,
              conversationId
                ? (link) =>
                    appendTurnEvent(turnJournalRoot, conversationId, turnId, {
                      kind: 'provider-journal',
                      ...link,
                      ...(policy ? { policy } : {}),
                      // Le réglage IMPOSÉ au tour, pour qu'une reprise le rejoue — et lui seul.
                      ...(bindingOverride ? { bindingFige: bindingOverride } : {}),
                      at: Date.now()
                    })
                : undefined,
              pilotSendLimits,
              routingUserMessageOverride,
              // Le cablage du tour COUPE a ete perdu sur cet arbre partage ; il sera repose a part.
              undefined,
              // Le CHAT de l'utilisateur exige l'experience soignee : bloc de cloture, aveu d'echec,
              // et jamais un plan recite au futur en guise de resultat. Sans ce drapeau, les gardes
              // restent inertes — c'est exactement ce qui a ete mesure : 0 conforme sur 8 sondes,
              // alors que les gardes existaient et etaient testees.
              true
            )
          },
          onSupervisedUsageSettlement
        )
      // Journal d'activité de la conversation : le tour de chat, avec son coût ET sa durée.
      const turnDurationMs = Math.round(performance.now() - turnStartedAtMs)
      if (conversationId) {
        const recoveredUsage = recovery?.providerCall.result.usage
        if (recovery && recoveredUsage)
          persistRecoveredChatProviderUsage({
            conversationId,
            turnId,
            usageCallId: recovery.call.token,
            provider: recovery.call.provider,
            model:
              turnResolvedModel ??
              recovery.providerCall.result.model ??
              turnPromptIdentity?.model ??
              turnRuntimeBinding.model,
            reasoningEffort:
              turnPromptIdentity?.reasoningEffort ?? turnRuntimeBinding.reasoningEffort,
            label: activityLabel,
            usage: recoveredUsage,
            durationMs: turnDurationMs
          })
        if (supervisedUsage) persistSupervisedChatUsage(supervisedUsage)
        else {
          appendConvActivity(conversationId, {
            kind: 'chat',
            label: activityLabel,
            provider: turnPromptIdentity?.provider ?? turnRuntimeBinding.provider,
            model: turnResolvedModel ?? turnPromptIdentity?.model ?? turnRuntimeBinding.model,
            reasoningEffort:
              turnPromptIdentity?.reasoningEffort ?? turnRuntimeBinding.reasoningEffort,
            inputTokens: turnUsage?.inputTokens,
            outputTokens: turnUsage?.outputTokens,
            costUsd: turnUsage?.costUsd,
            turnId,
            durationMs: turnDurationMs,
            text: (streamedSpoken || spoken.join('\n') || etiquettesAction.join('\n')).slice(0, 600)
          })
          if (turnUsage)
            chatCostRecorder.record(
              {
                inputTokens: turnUsage.inputTokens,
                outputTokens: turnUsage.outputTokens,
                costUsd: turnUsage.costUsd
              },
              {
                provider: turnPromptIdentity?.provider ?? turnRuntimeBinding.provider,
                model: turnResolvedModel ?? turnPromptIdentity?.model ?? turnRuntimeBinding.model,
                conversationId,
                turnId
              }
            )
        }
      }
      usagePersistenceReady = true
      broadcast({ type: 'refresh', scope: 'workflows' })
      return {
        ok: true,
        cancelled: false,
        turnId,
        text:
          completedText ||
          streamedSpoken.trim() ||
          spoken.join('\n').trim() ||
          etiquettesAction.join('\n').trim(),
        verification,
        ...(echecOrchestration ? { echecOrchestration } : {}),
        ...(orchestrationReussie && !echecOrchestration ? { orchestrationReussie } : {}),
        ...(turnResolvedModel ? { resolvedModel: turnResolvedModel } : {}),
        ...taskUsageMetricsFromExecution(supervisedUsage)
      }
    } catch (e) {
      /**
       * ETAT TERMINAL, journal COMPRIS. Ce catch n'ecrivait que dans le store : le journal FICHIER
       * du tour ne recevait ni `done` ni `failed`, donc le tour restait « inacheve » pour toujours
       * et la reprise automatique le rejouait a chaque demarrage — un tour ZOMBIE.
       *
       * Constate en reel le 2026-07-29 : une erreur d'API repetee (filtre de contenu) fait jeter le
       * pilote apres 2 tentatives ; le journal du tour s'arretait sur ['delta','stream-reset',
       * 'delta'] sans aucun evenement terminal. Un tour qui echoue doit se CONCLURE, pas disparaitre.
       */
      /*
       * TOUT ARRET QUI PORTE UNE CAUSE MACHINE EST UN ECHEC, pas une annulation.
       *
       * Seule la coupure du VEILLEUR d'inactivite porte encore une cause machine ; elle tombait dans
       * `cancelled`, et son motif — pourtant redige — etait jete. Mesure (2026-09-02) : un
       * run de 25 min, tour coupe a 20, fil reduit a « [a execute orchestrate] », ni reponse ni
       * erreur. La decision vit maintenant dans `terminalDuTour`, pure et testee.
       */
      const terminal = terminalDuTour({
        aborted: controller.signal.aborted,
        reason: controller.signal.reason,
        erreur: e
      })
      const coupureMotivee = terminal.kind === 'failed' && controller.signal.aborted
      // Un tour qui echoue ou est coupe en pleine pensee garde la rafale en cours.
      raisonnementDuTour.vider()
      // ... et le décodage d'image : sa rafale en cours part aussi, avant l'état terminal.
      lookDecodeDuTour.vider()
      // ... dans le journal fichier aussi, AVANT son état terminal.
      journalDuPilote.vider()
      if (conversationId && os.conversations.get(conversationId)) {
        os.conversations.applyTurnEvent(conversationId, turnId, terminal)
      }
      if (conversationId) {
        try {
          appendTurnEvent(turnJournalRoot, conversationId, turnId, {
            ...terminal,
            at: Date.now()
          })
        } catch {
          /* journal best-effort : ne jamais masquer l'erreur d'origine pour une ecriture de trace */
        }
      }
      if (supervisedUsage) persistSupervisedChatUsage(supervisedUsage)
      usagePersistenceReady = true
      broadcast({ type: 'refresh', scope: 'workflows' })
      // `coupureMotivee` couvre le veilleur d'inactivite : le motif remonte a l'appelant, qui
      // l'affiche, au lieu de repartir en « annule » avec pour seul texte les etiquettes d'action.
      if (coupureMotivee)
        return {
          ok: false,
          cancelled: false,
          turnId,
          error: String(controller.signal.reason),
          ...(turnResolvedModel ? { resolvedModel: turnResolvedModel } : {}),
          ...taskUsageMetricsFromExecution(supervisedUsage)
        }
      if (controller.signal.aborted)
        return {
          ok: true,
          cancelled: true,
          turnId,
          text:
            completedText ||
            streamedSpoken.trim() ||
            spoken.join('\n').trim() ||
            etiquettesAction.join('\n').trim(),
          ...(turnResolvedModel ? { resolvedModel: turnResolvedModel } : {}),
          ...taskUsageMetricsFromExecution(supervisedUsage)
        }
      /**
       * fix-ok: le retour d'échec du chat direct rendait `e.message` BRUT sans passer par
       * provider-failure-diagnosis — mesuré, tour d98b3e44-bc1c-4d37-8495-d64f4bea225a
       * (2026-09-23T09:41:45Z, « tool call could not be parsed », message assistant vide).
       *
       * DIAGNOSTIC AVANT AFFICHAGE. L'erreur brute seule laissait l'utilisateur sans geste :
       * `provider-failure-diagnosis` n'était branché que sur l'orchestrateur et le watchdog, jamais
       * sur le chat direct (mesuré, tour d98b3e44-bc1c-4d37-8495-d64f4bea225a :
       * « tool call could not be parsed », 0,0956 USD, message assistant vide, aucun conseil).
       * Le message d'origine reste en tête, intact : la reprise surcharge et la détection de
       * session expirée le lisent par inclusion.
       */
      return {
        ok: false,
        cancelled: false,
        turnId,
        error: describeChatTurnFailure({
          provider: turnPromptIdentity?.provider ?? turnRuntimeBinding.provider,
          model: turnResolvedModel ?? turnPromptIdentity?.model ?? turnRuntimeBinding.model,
          message: e instanceof Error ? e.message : String(e)
        }),
        ...(turnResolvedModel ? { resolvedModel: turnResolvedModel } : {}),
        ...taskUsageMetricsFromExecution(supervisedUsage)
      }
    } finally {
      tourClos = true
      if (veilleur) clearInterval(veilleur)
      // Le veilleur ne survit JAMAIS a son tour : un minuteur orphelin couperait un tour suivant. Il s'arrête
      // en TÊTE du finally, avant tout nettoyage qui pourrait lever (finDuSuiviUltrathink, vidages).
      // La pensée générale et le décodage d'image en attente partent aussi ici : un tour rendu sans `done`
      // ni erreur ne passe ni par le routage du `done`, ni par le `catch`. Chaque vidage part même si le
      // précédent lève, et le journal part en dernier (son vidage coupe son minuteur de rafale).
      // fix-ok: cause mesurée (test « un tour rendu sans done ni erreur garde sa dernière rafale de pensée générale ») : le finally ne vidait que le décodage, jamais la pensée générale.
      try {
        finDuSuiviUltrathink?.()
        viderLesTampons([raisonnementDuTour, lookDecodeDuTour, journalDuPilote])
      } finally {
        // Libère le tour même si un vidage a levé : l'erreur, elle, remonte.
        fermerTourPourGels()
        usagePersistenceReady = true
        if (supervisedUsage) persistSupervisedChatUsage(supervisedUsage)
        if (conversationId) {
          activeChatTurns.delete(conversationId, controller)
          broadcast({ type: 'refresh', scope: 'conversations' })
          // APRÈS la sortie des tours actifs : l'agent réveillé lit alors `pilotChatActive` à faux.
          // fix-ok: aucun événement « fin de tour » n'était émis : une règle task_create ne pouvait pas attendre un autre fil (rouge : run-pilot-chat.test.ts).
          annoncerFinDeTour(deps.watchdogEngine(), conversationId, turnId)
          /*
           * ORIENTATIONS NON CONSOMMEES : rendues, jamais jetees.
           *
           * Avant, ce bloc les SUPPRIMAIT en qualifiant d'« obsoletes » des phrases que l'utilisateur
           * venait d'ecrire. Une directive n'est lue qu'aux points d'iteration de la boucle pilote
           * (`agent-pilot.ts`) : celle qui arrive pendant la redaction de la reponse finale n'en
           * rencontre aucun. Elle disparaissait alors sans un mot, alors que son texte etait bien
           * visible dans le fil — d'ou « quand j'oriente ca oublie parfois ».
           *
           * On les remonte a l'ecran, qui les remet en file : elles repartent comme un tour normal,
           * exactement comme le chemin `/skill` annonce deja sa directive tardive au lieu de la taire.
           */
          // fix-ok: (tour 6e6212f1) — le finally rendait à l'écran une orientation déjà lue par le modèle (rouge sur 33c44fc0 : run-pilot-chat.orientations-remises.test.ts).
          // Une orientation déjà remise au modèle par le contrôle avant outil n'est pas
          // orpheline : la rendre la renverrait comme un tour de plus après un arrêt sur erreur.
          const orphelines = solderOrientationsDuFil(
            conversationId,
            pendingDirectives.get(conversationId) ?? [],
            'rendue'
          )
          if (pendingDirectives.delete(conversationId)) {
            broadcast({ type: 'refresh', scope: 'directives' })
          }
          // Un « ultrathink » tapé que ce tour n'a pas lu repart avec son message : le tour neuf monte.
          rendreUltrathinkTape(conversationId, orphelines)
          if (orphelines.length) {
            broadcast({ type: 'directives-orphelines', convId: conversationId, textes: orphelines })
          }
        }
        resolveCompletion()
      }
    }
  }

  return runPilotChat
}

/**
 * LA FIN DU TOUR, AVEC SON ISSUE (2026-10-26). `annoncerFinDeTour` ne dit que « fini » ;
 * le plan de lots d'un fil chef doit savoir si le lot a réussi, échoué, buté sur le quota, et ce
 * que l'agent a répondu (la matière du compte rendu).
 *
 * À poser AUTOUR du tour tel que l'app le compte (`trackPreparation`, index.ts), jamais sur la
 * fabrique ci-dessus : sortir des tours actifs (`finally` du tour) ne suffit pas, la demande reste
 * comptée « en cours » jusqu'à la fin de `trackPreparation`. Annoncée avant, un chef réveillé tout
 * de suite était pris pour occupé et son réveil perdu (objection du juge). Même règle
 * pour un tour REPRIS après redémarrage : sa réservation (`setRecovered`) n'est relâchée qu'à la fin
 * de `reprendreAppelChat`, qui annonce donc lui-même, après, avec `repris`.
 *
 * Un défaut de l'observateur ne remonte jamais dans le tour. Gardes : `run-pilot-chat.test.ts`,
 * `plans-de-lots.fin-de-tour.test.ts`.
 */
export function suivreLaFinDuTour(tour: RunPilotChat, surFin?: ObservateurFinDeTour): RunPilotChat {
  if (!surFin) return tour
  return async (...args) => {
    const conversationId = args[2]
    let resultat: Awaited<ReturnType<RunPilotChat>>
    try {
      resultat = await tour(...args)
    } catch (e) {
      if (conversationId)
        annoncerLaFinDuTour(surFin, conversationId, {
          ok: false,
          erreur: e instanceof Error ? e.message : String(e)
        })
      throw e
    }
    if (conversationId) annoncerLaFinDuTour(surFin, conversationId, issueDuResultat(resultat))
    return resultat
  }
}

/**
 * Pourquoi une orchestration `failed` a échoué. Un refus du contrôle final n'a pas de champ `error` :
 * ses motifs sont dans `gateReasons`. Sans eux, l'échec passait inaperçu et un lot de plan resté
 * dans sa copie était noté « fait », donc impossible à relancer.
 */
function raisonDeLEchec(issue: Record<string, unknown>): string {
  if (typeof issue.error === 'string' && issue.error.trim()) return issue.error
  const motifs = Array.isArray(issue.gateReasons)
    ? issue.gateReasons.filter((m): m is string => typeof m === 'string' && m.trim() !== '')
    : []
  if (motifs.length) return `refusé par le contrôle final : ${motifs.join(' ; ')}`
  return 'le travail lancé a échoué sans message'
}

/** L'issue d'un tour lue dans son résultat — tour ordinaire comme tour repris après redémarrage. */
export function issueDuResultat(resultat: Awaited<ReturnType<RunPilotChat>>): IssueDuTour {
  return {
    ok: resultat.ok,
    tour: resultat.turnId,
    ...(resultat.cancelled ? { annule: true } : {}),
    ...(resultat.error ? { erreur: resultat.error } : {}),
    ...(resultat.text ? { texte: resultat.text } : {}),
    ...(resultat.echecOrchestration ? { echecOrchestration: resultat.echecOrchestration } : {}),
    ...(resultat.orchestrationReussie ? { orchestrationReussie: true } : {})
  }
}

/**
 * L'issue d'un tour REPRIS que l'app clôt sans le rejouer (`closeWithoutRecovery` dans
 * `reprendreAppelChat`, index.ts), ou dont le journal est déjà clos. Sans elle, un lot adopté par
 * « Reprendre » restait en cours à jamais quand l'agent survivant mourait.
 */
export function issueDeCloture(evenement: { kind: string; error?: unknown }): IssueDuTour {
  if (evenement.kind === 'done') return { ok: true }
  if (evenement.kind === 'cancelled') return { ok: false, annule: true }
  if (evenement.kind === 'interrupted')
    return {
      ok: false,
      perdu: true,
      erreur: 'agent repris après le redémarrage resté sans signe de vie : aucun résultat'
    }
  return { ok: false, erreur: String(evenement.error ?? `tour clos (${evenement.kind})`) }
}

/** Prévient l'observateur de fin ; un défaut de l'observateur ne remonte jamais dans le tour. */
export function annoncerLaFinDuTour(
  surFin: ObservateurFinDeTour | undefined,
  conversationId: string,
  issue: IssueDuTour
): void {
  if (!surFin) return
  try {
    void Promise.resolve(surFin(conversationId, issue)).catch((erreur: unknown) =>
      console.warn('[plans de lots] fin de tour non traitée', conversationId, erreur)
    )
  } catch (erreur) {
    console.warn('[plans de lots] fin de tour non traitée', conversationId, erreur)
  }
}
