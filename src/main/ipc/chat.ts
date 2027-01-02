import { registerPiperIpc } from './piper'
import { registerActivityIpc } from './activity'
import { registerTranscriptsIpc } from './transcripts'
import { registerPreflightIpc } from './preflight'
import { registerGitIpc } from './git'
import { registerProjectFilesIpc } from './project-files'
import { registerLancementIpc } from './lancement'
import { registerGuideDuProjetIpc } from './guide-du-projet'
import { registerHistoriqueLocalIpc } from './historique-local'
import { registerTestsViewIpc } from './tests-view'
import { registerPerfIpc } from './perf'
import { registerClaudeAccountsIpc } from './claude-accounts'
import { registerProvidersIpc } from './providers'
import { registerSkillsIpc } from './skills'
import { registerWhisperIpc } from './whisper'
import { registerDiarisationIpc } from './diarisation'
import { app, BrowserWindow, shell, ipcMain } from 'electron'
import { join } from 'path'
import { valeurPersistee } from '../app/env-reload'
import { emitToLiveWindows } from '../app/renderer-emit'
import {
  createRunPilotChat,
  refusCouncilNonEnregistre,
  type RunPilotChat
} from '../chat/run-pilot-chat'
import { catalogueCouncil, viseCouncil } from '../chat/council-tour'
import { ligneDAttente, type LigneDAttente } from '../../shared/attente-du-tour'
import { estTentativeCouncil } from '../../shared/council'
import { creerAvisAvantTour } from '../chat/avis-avant-tour'
import type { RetenueDesDeparts } from '../chat/retenue-des-departs'
import { buildContinuationProviderHistory } from '../chat/chat-continuation'
import { type SuiviDuPlan } from '../runs/relaunch-resumable-run'
import { assertTrustedRendererSender } from './ipc-senders'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { FILS_EN_PARALLELE_MAX } from '../../shared/lancer-en-fils'
import { StartupResumeQueue } from '../runs/startup-resume-queue'
import { canonicalProjectPath } from '../../shared/project-path'
import { guardString } from './ipc-guards'
import { seedWatchdogTasks } from '../task-manager/watchdog-seeds'
import { seedMaintenanceTask } from '../task-manager/maintenance-seed'
import { seedGcTask } from '../task-manager/gc-seed'
import { seedCurateTask } from '../task-manager/curate-seed'
import { seedVeilleTask } from '../task-manager/veille-seed'
import { seedSuiteDeNuit } from '../task-manager/suite-de-nuit'
import { envoiAllegeDeclare } from '../verify/envoi-allege'
import {
  liftLegacyMailWatchdogCaps,
  mailDiagnostics,
  reglesMailsPersoAutorisees,
  retargetTeamsWatchdogPrompt,
  splitMailWatchdogByChannel,
  seedMailWatchdogTask
} from '../task-manager/watchdog-mail'
import { registerTaskManagerIpc } from '../task-manager/task-manager-ipc'
import type { ContexteIpcChat } from '../index'
import { registerApplicationIpc } from './chat-application'
import { registerFixturesDeTestIpc } from './chat-fixtures-de-test'
import { registerOrchestrateIpc } from './chat-orchestrate'
import { registerComportementIpc } from './chat-comportement'
import { registerClotureDesRunsIpc } from './chat-cloture-des-runs'
import { registerModelesEtTopologieIpc } from './chat-modeles-et-topologie'
import { registerReglagesIpc } from './chat-reglages'
import { registerConversationsEtBoardIpc } from './chat-conversations-et-board'
import { registerBrainEtApprentissageIpc } from './chat-brain'
import { registerRunsEtPlansIpc } from './chat-runs-et-plans'
import { registerExportDeFilIpc } from './export-de-fil'
import { creerLeDossierDuTour } from './chat-dossier-du-tour'
import { creerLaNotificationDeFinDeTour } from './chat-fin-de-tour'
import { creerLeTourDuChat } from './chat-tour'
import { reprendreLesAppelsDuChat } from './chat-reprise-des-appels'
import { demarrerLeMenageDuChat } from './chat-menage'
import { demarrerLesPlansEtLesTaches } from './chat-plans-et-taches'
import { demarrerLaPublicationDesTravaux } from './chat-travaux-d-agents'
import { demarrerLeDispatchEtLaVeille } from './chat-veille'
import { registerCourrierIpc } from './chat-courrier'
import { registerTourEnCoursIpc } from './chat-tour-en-cours'
import { registerTracesIpc } from './chat-traces'
import { promesseOuverte, type PromesseOuverte } from '../../shared/promesse-ouverte'
import type {
  RelanceTachesDeFond,
  ReparationDuRefus,
  SuiviDesFilsCoupes,
  SuiviDesPlans,
  SuiviGitApresFil
} from './chat-boites'

/** Sans tour encore : la ligne va à la réponse vide que l'écran affiche déjà dans ce fil. */
function direLAttente(conversationId: string, ligne: LigneDAttente): void {
  emitToLiveWindows(BrowserWindow.getAllWindows(), 'pilot:event', {
    kind: 'provider-status',
    text: ligneDAttente(ligne),
    conversationId
  })
}

/** Arrêté avant d'être parti : aucun tour n'a existé. */
const departAnnule = (): Awaited<ReturnType<RunPilotChat>> => ({
  ok: false,
  cancelled: true,
  turnId: randomUUID()
})

/**
 * Seules les suites du mode auto attendent un redémarrage en file : elles se relaient sans pause.
 * Ce qu'une personne envoie part toujours.
 */
const estUneSuiteAuto = (messages: unknown): boolean =>
  Array.isArray(messages) && messages.at(-1)?.suiteDuModeAuto === true

async function retenirLaSuiteAuto(
  departs: RetenueDesDeparts,
  conversationId: string,
  messages: Parameters<RunPilotChat>[1],
  partir: () => ReturnType<RunPilotChat>
): ReturnType<RunPilotChat> {
  const depart = departs.passer({ conversationId, messages, depuisLEcran: true })
  direLAttente(conversationId, {
    etat: 'attente-legitime',
    phrase:
      'Autowin attend de redémarrer : cette suite automatique partira juste après. Stop l’annule.'
  })
  const parti = await depart
  direLAttente(conversationId, { etat: 'finie', phrase: '' })
  return parti ? partir() : departAnnule()
}

export function enregistrerEnvoiChat(
  activeChatTurns: ContexteIpcChat['activeChatTurns'],
  runPilotChat: RunPilotChat
): {
  attendre: (fil: string, tentative: string) => Promise<string | undefined>
  inscrire: (fil: string, tentative: string) => void
} {
  // Le retour IPC initial disparaît avec la fenêtre. La nouvelle peut attendre cette
  // même validation. Seuls les motifs récents restent en mémoire, jamais les questions.
  const enCours = new Map<string, PromesseOuverte<string | undefined>>()
  const motifs = new Map<string, string>()
  function terminer(cle: string, motif?: string): void {
    if (motif) {
      motifs.set(cle, motif.slice(0, 8000))
      if (motifs.size > 128) motifs.delete(motifs.keys().next().value!)
    }
    enCours.get(cle)?.resolve(motif)
    enCours.delete(cle)
  }
  ipcMain.handle('os:pilotChat', (event, messages, conversationId) => {
    assertTrustedRendererSender(event, 'PilotChat')
    const tentative = Array.isArray(messages) && messages.at(-1)?.tentativeCouncil
    const cle =
      typeof conversationId === 'string' && estTentativeCouncil(tentative) && viseCouncil(messages)
        ? tentative + conversationId
        : undefined
    // L'écran peut encore ignorer le tour repris. Aucun deuxième appel sur sa session.
    if (typeof conversationId === 'string' && activeChatTurns.isRecovering(conversationId)) {
      const motif =
        'Un tour repris après le redémarrage tourne encore dans cette conversation : attends sa fin ou arrête-le avant d’envoyer un nouveau message.'
      if (Array.isArray(messages) && viseCouncil(messages)) {
        if (cle) terminer(cle, motif)
        return refusCouncilNonEnregistre(motif)
      }
      throw new Error(motif)
    }
    // Un conseil part toujours : sa tentative vit dans l'écran, un redémarrage la perdrait.
    if (
      activeChatTurns.departs.active &&
      !cle &&
      typeof conversationId === 'string' &&
      estUneSuiteAuto(messages)
    )
      return retenirLaSuiteAuto(activeChatTurns.departs, conversationId, messages, () =>
        runPilotChat(event.sender, messages, conversationId)
      )
    const tour = runPilotChat(event.sender, messages, conversationId)
    if (cle) {
      enCours.set(cle, promesseOuverte<string | undefined>())
      void tour.then(
        (r) => terminer(cle, r.councilNonEnregistre ? r.error : undefined),
        (erreur: unknown) =>
          terminer(cle, erreur instanceof Error ? erreur.message : String(erreur))
      )
    }
    return tour
  })
  return {
    attendre: async (fil, tentative) =>
      enCours.get(tentative + fil)?.promise ?? motifs.get(tentative + fil),
    inscrire: (fil, tentative) => terminer(tentative + fil)
  }
}

/**
 * Les messages retenus avant le redémarrage (`retenue-des-departs.ts`) repartent. Ceux des
 * agents, quelques-uns à la fois ; ceux qu'une personne a tapés n'attendent pas ces places. Jamais
 * deux ensemble dans le même fil, ni par-dessus un tour qui y a survécu.
 */
export function reprendreLesDepartsRetenus(
  activeChatTurns: ContexteIpcChat['activeChatTurns'],
  os: Pick<ContexteIpcChat['os'], 'waitUntilReady' | 'conversations' | 'executionSupervisor'>,
  runPilotChat: RunPilotChat
): void {
  const file = new StartupResumeQueue(FILS_EN_PARALLELE_MAX)
  for (const { depart, retirer } of activeChatTurns.departs.heritage()) {
    const { conversationId, messages, modele, depuisLEcran } = depart
    const partir = async (): Promise<void> => {
      await os.waitUntilReady()
      await activeChatTurns.get(conversationId)?.completion
      await activeChatTurns.departs.passer()
      retirer()
      if (!os.conversations.get(conversationId)) return
      await os.executionSupervisor.runOutsideCurrent(() =>
        runPilotChat(depuisLEcran ? 'message-retenu' : undefined, messages, conversationId, modele)
      )
    }
    void file
      .enqueue(partir, conversationId, depuisLEcran)
      .catch((erreur) =>
        console.warn(`[départs retenus] message de ${conversationId} non repris :`, erreur)
      )
  }
}

// Extrait tel quel d’index.ts (lot 5) : l’enregistrement des IPC du chat pesait ~3 500 lignes
// du démarrage. Le corps est INCHANGÉ ; l’état du module principal arrive par `ctx`. Les `let` du
// démarrage y sont lus/écrits par accesseurs (`ctx.x`) pour rester vivants, les autres sont déstructurés.
// Les familles de canaux vivent dans les modules voisins `src/main/ipc/chat-*.ts` ; cette fonction les
// appelle dans l’ORDRE du démarrage d’origine, qui compte : minuteries, écouteurs et boîtes partagées.
/** IPC : chat, orchestration, dashboards et graphe. */
export function registerChatIpc(
  ctx: ContexteIpcChat,
  /** `HKCU\Environment`, lu par index.ts : `reg` lancé d'ici figeait la fenêtre au démarrage. */
  envUtilisateur: ReadonlyMap<string, string>
): { suiviDuPlan: SuiviDuPlan; appelsSurvivantsReconnus: Promise<void> } {
  const {
    activeChatTurns,
    appDataRoot,
    broadcast,
    bus,
    causalTrace,
    claudeAccounts,
    drainPendingDirectives,
    isolatedTestInstance,
    ledger,
    notifyWatchdogWorkflowIncident,
    os,
    pendingDirectives,
    pendingScheduledOccurrences,
    pickDirectory,
    pilot,
    preflightProviderOptions,
    providerStateStore,
    scheduledTasks,
    servicePiper,
    serviceTranscripts,
    serviceWhisper,
    startupTaskOccurrence,
    turnJournalRoot
  } = ctx
  // Les boîtes partagées entre les modules du chat : vides ici, assignées une fois leur
  // producteur construit. Déclarées AVANT le premier module qui les reçoit (types :
  // src/main/ipc/chat-boites.ts).
  /** Assigné plus bas, une fois le coordinateur des plans construit : la reprise le consulte. */
  const suiviDesFilsCoupes: SuiviDesFilsCoupes = {}
  /** Assigné plus bas, une fois `scheduledChatRuntime` construit (il ouvre le tour de reprise). */
  const relanceTachesDeFond: RelanceTachesDeFond = {}
  /** Assigné plus bas, une fois `lancerDansConversation` câblé (plans de lots). */
  const suiviDesPlans: SuiviDesPlans = {}
  /** Assigné plus bas, une fois `scheduledChatRuntime` construit (il ouvre le tour `/git`). */
  const suiviGitApresFil: SuiviGitApresFil = {}
  /** Assigné plus bas, une fois `scheduledChatRuntime` construit (il ouvre le tour de réparation). */
  const reparationDuRefus: ReparationDuRefus = {}

  // L’application elle-même (reprise, présence, mascotte, fenêtre, mise à jour) :
  // src/main/ipc/chat-application.ts.
  registerApplicationIpc(ctx)
  // Les fixtures des instances de test isolées : src/main/ipc/chat-fixtures-de-test.ts.
  registerFixturesDeTestIpc(ctx)
  // Le canal de l'inventaire des skills vit dans src/main/ipc/skills.ts.
  registerSkillsIpc({ skillSourcesPath: join(app.getPath('userData'), 'skill-sources.json') })
  const lireStatuts = registerProvidersIpc({ os, providerStateStore, broadcast })
  const modelesCouncil = async (
    conversationId?: string
  ): Promise<ReturnType<typeof catalogueCouncil>> => {
    const [statuts] = await Promise.all([lireStatuts({ conversationId }), ctx.agentModelsReady])
    return catalogueCouncil(ctx.agentModels, statuts, os.registry)
  }
  ipcMain.handle('os:modelesCouncil', (event, fil?: unknown) => {
    assertTrustedRendererSender(event, 'Modèles du conseil')
    return modelesCouncil(fil === undefined ? undefined : guardString(fil, 'conversationId'))
  })
  // Les canaux des comptes Claude multiples vivent dans src/main/ipc/claude-accounts.ts.
  registerClaudeAccountsIpc({ os, claudeAccounts })
  // L’orchestration disciplinée (`os:orchestrate`) : src/main/ipc/chat-orchestrate.ts.
  registerOrchestrateIpc(ctx)

  // Composition des comportements et traces du fil : src/main/ipc/chat-comportement.ts.
  registerComportementIpc(ctx)
  // Les canaux du diagnostic de prérequis vivent dans src/main/ipc/preflight.ts.
  registerPreflightIpc({ preflightProviderOptions })
  // Les canaux git (lecture seule) vivent dans src/main/ipc/git.ts.
  registerGitIpc({ os, pickDirectory })
  // Les canaux « Projet » (arborescence + éditeur) vivent dans src/main/ipc/project-files.ts.
  registerProjectFilesIpc({ os })
  // Le bouton « Lancer » du panneau Fichiers vit dans src/main/ipc/lancement.ts.
  const lancements = registerLancementIpc({ os })
  // Le guide au-dessus de la saisie et l'essai du projet : src/main/ipc/guide-du-projet.ts.
  const essais = registerGuideDuProjetIpc({ os, appDataRoot })
  ctx.lancementIpc = {
    arreterTout: async () => {
      await Promise.all([lancements.arreterTout(), essais.arreterTout()])
    }
  }
  // « Créer l'historique local » d'un dossier sans git : src/main/ipc/historique-local.ts.
  registerHistoriqueLocalIpc({ os })
  // Les canaux de la vue Tests vivent dans src/main/ipc/tests-view.ts.
  registerTestsViewIpc({ os, pickDirectory })
  // Les canaux de l'onglet Latence vivent dans src/main/ipc/perf.ts.
  registerPerfIpc({ appDataRoot })
  // Clôture des runs et copies de travail : src/main/ipc/chat-cloture-des-runs.ts.
  registerClotureDesRunsIpc(ctx, { suiviDesPlans })
  // Topologie, workflows, modèles et fabric : src/main/ipc/chat-modeles-et-topologie.ts.
  registerModelesEtTopologieIpc(ctx)

  // Réglages du poste (dossier de travail, Brain, disque) : src/main/ipc/chat-reglages.ts.
  const { reglageCopieParFil } = registerReglagesIpc(ctx)

  // Conversations, Board et carte des besoins : src/main/ipc/chat-conversations-et-board.ts.
  const {
    rattacherLaBranche,
    dossierDesRetours,
    dossierDesCopiesDeFil,
    boardDuPoste,
    mesureDesEcarts,
    dossierDuBoard
  } = registerConversationsEtBoardIpc(ctx, { suiviDesFilsCoupes, suiviDesPlans })

  // Brain et apprentissage par l’issue : src/main/ipc/chat-brain.ts.
  registerBrainEtApprentissageIpc(ctx)
  // Runs, fichiers, état de l’app et plans de lots : src/main/ipc/chat-runs-et-plans.ts.
  registerRunsEtPlansIpc(ctx, { suiviDesPlans })
  // Exporter un fil et son plan de lots, l'importer d'un autre poste : src/main/ipc/export-de-fil.ts.
  // Un collègue choisi : le fil exporté part dans SA liste, importé chez lui sans accord.
  registerExportDeFilIpc(ctx, { suiviDesPlans, dossierDuBoard })
  // Chat transparent : l'agent converse ET pilote l'app dans le même tour.
  // conversationId (optionnel) → le tour est PERSISTÉ dans la conversation (fil rechargeable).
  // Le corps du tour vit dans src/main/chat/run-pilot-chat.ts : il ne capturait rien d'autre que
  // les valeurs listees ici, qui lui sont desormais passees explicitement.
  /** Les avis écrits avant le départ d'un tour passent sous le message envoyé, jamais au-dessus. */
  const avisAvantTour = creerAvisAvantTour({
    fil: os.conversations,
    rafraichir: (conversationId) =>
      broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
  })
  const lancerTour = createRunPilotChat({
    os,
    modelesCouncil,
    conseilInscrit: (fil, tentative) => suiviCouncil.inscrire(fil, tentative),
    pilot,
    bus,
    activeChatTurns,
    scheduledTasks,
    causalTrace,
    ledger,
    pendingDirectives,
    turnJournalRoot,
    isolatedTestInstance,
    broadcast,
    drainPendingDirectives,
    notifyWatchdogWorkflowIncident,
    watchdogEngine: () => ctx.watchdogEngine,
    relancerTachesDeFond: (conversationId, taches) => {
      const relanceur = relanceTachesDeFond.relanceur
      if (!relanceur) {
        console.warn('[taches de fond] relanceur pas encore prêt : relance perdue', conversationId)
        return
      }
      void relanceur
        .relancer(conversationId, taches)
        .catch((erreur) => console.warn('[taches de fond] relance en échec :', erreur))
    },
    libererLesAvisDAvantTour: (conversationId) => avisAvantTour.liberer(conversationId)
  })
  // Le dossier où travaille chaque tour (copie par fil, rangement) :
  // src/main/ipc/chat-dossier-du-tour.ts.
  const {
    alignerDossierSurLaDemande,
    avertirDossierSansEffet,
    passerLeFilDansSaCopie,
    rangerSurLePremierMessage,
    ouvrirLaCopieEnPleinTour,
    noterLaCopieDejaOuverte
  } = creerLeDossierDuTour(ctx, { avisAvantTour, reglageCopieParFil })

  // La notification de fin de tour (bulle, carte, mascotte) : src/main/ipc/chat-fin-de-tour.ts.
  const { notifierFinDeTour } = creerLaNotificationDeFinDeTour(ctx)

  // Le tour de chat, de la réception à sa fin : src/main/ipc/chat-tour.ts.
  const { tourCompteDesReception, observateurDesPlans, runPilotChat, suiviDuPlan } =
    creerLeTourDuChat(ctx, {
      lancerTour,
      avisAvantTour,
      alignerDossierSurLaDemande,
      avertirDossierSansEffet,
      passerLeFilDansSaCopie,
      rangerSurLePremierMessage,
      ouvrirLaCopieEnPleinTour,
      noterLaCopieDejaOuverte,
      rattacherLaBranche,
      mesureDesEcarts,
      notifierFinDeTour,
      suiviGitApresFil,
      suiviDesPlans,
      reparationDuRefus,
      planifierLeMenageDesCopies: () => planifierLeMenageDesCopies(),
      suiviDesFilsCoupes,
      boardDuPoste,
      deposerCompteRendu: (fil, texte) => pilot.deposerCompteRendu(fil, texte)
    })
  // La reprise des appels de chat survivants : src/main/ipc/chat-reprise-des-appels.ts.
  const appelsSurvivantsReconnus = reprendreLesAppelsDuChat(ctx, {
    suiviDesPlans,
    tourCompteDesReception,
    observateurDesPlans,
    ouvrirLaCopieEnPleinTour
  })

  // Les balayages périodiques (copies, rétention) : src/main/ipc/chat-menage.ts.
  const { planifierLeMenageDesCopies } = demarrerLeMenageDuChat(ctx, {
    dossierDesRetours,
    dossierDesCopiesDeFil,
    reparationDuRefus,
    suiviDesPlans
  })

  const suiviCouncil = enregistrerEnvoiChat(activeChatTurns, runPilotChat)
  ipcMain.handle('os:pilotChat:resume', async (event, rawConversationId: unknown) => {
    assertTrustedRendererSender(event, 'ResumePilotChat')
    const conversationId = guardString(rawConversationId, 'conversationId')
    const conversation = os.conversations.get(conversationId)
    if (!conversation) throw new Error(`Conversation inconnue: ${conversationId}`)
    if (activeChatTurns.get(conversationId))
      throw new Error('Un tour est déjà en cours dans cette conversation')
    const history = conversation.messages.map((message) => ({
      role: message.role,
      content: message.content
    }))
    const messages = buildContinuationProviderHistory(history)
    return runPilotChat(
      event.sender,
      messages,
      conversationId,
      undefined,
      undefined,
      undefined,
      undefined,
      true
    )
  })

  reprendreLesDepartsRetenus(activeChatTurns, os, runPilotChat)

  // Tâches planifiées, plans de lots et tâches de fond : src/main/ipc/chat-plans-et-taches.ts.
  const { relanceurTachesDeFond, scheduledChatRuntime, relayScriptPath } =
    demarrerLesPlansEtLesTaches(ctx, {
      reglageCopieParFil,
      runPilotChat,
      suiviDesPlans,
      relanceTachesDeFond,
      reparationDuRefus,
      annoncerDansLeFil: (conversationId, texte) => {
        avisAvantTour.annoncer(conversationId, texte)
        pilot.deposerCompteRendu(conversationId, texte)
      }
    })
  // La publication des fils finis (git après fil, commits locaux) :
  // src/main/ipc/chat-travaux-d-agents.ts.
  demarrerLaPublicationDesTravaux(ctx, {
    suiviGitApresFil,
    suiviDesPlans,
    relanceurTachesDeFond,
    reparationDuRefus
  })
  // Dispatch des tâches, fils coupés et veille : src/main/ipc/chat-veille.ts.
  const { taskDispatcher, scheduledTaskScheduler } = demarrerLeDispatchEtLaVeille(ctx, {
    suiviDesFilsCoupes,
    suiviDesPlans,
    runPilotChat,
    scheduledChatRuntime,
    relayScriptPath
  })

  // fix-ok: 3 edits mesures - (1) remplacement Python a casse les antislashs, (2) bloc finally repris, (3) format de mes seules lignes (index.ts deja rouge au format avant moi).
  // Teams (Microsoft Graph) : configuration PERSONNELLE, lue dans l'environnement ou HKCU comme
  // AUTOWIN_WATCHDOG_MAILS. Sans AUTOWIN_TEAMS_CLIENT_ID, aucun appel reseau n'est fait.
  const variablePerso = (name: string): string | undefined =>
    process.env[name]?.trim() || valeurPersistee(envUtilisateur, name)
  // Outlook, Teams et surveillance des mails : src/main/ipc/chat-courrier.ts.
  const { mailMemory, teamsClient } = registerCourrierIpc(ctx, { variablePerso })

  registerTaskManagerIpc({
    ipc: ipcMain,
    store: scheduledTasks,
    scheduler: scheduledTaskScheduler,
    watchdogDiagnostics: (taskId) => {
      const task = scheduledTasks.getTask(taskId)
      return {
        admittedLastHour: ctx.watchdogEngine?.admittedLastHour(taskId) ?? 0,
        ...(ctx.watchdogEngine?.complaint(taskId)
          ? { complaint: ctx.watchdogEngine.complaint(taskId) }
          : {}),
        // Pourquoi un mail n'a rien declenche : journal et lecture en panne, gardes sur le disque.
        // Regle Teams : etat de la connexion Microsoft et code a saisir (bouton « Connecter Teams »).
        ...(task
          ? mailDiagnostics(
              mailMemory,
              task,
              teamsClient ? teamsClient.signInState() : { state: 'unconfigured' }
            )
          : {})
      }
    },
    assertTrusted: assertTrustedRendererSender,
    onChanged: () => {
      broadcast({ type: 'refresh', scope: 'task-manager' })
    },
    ...(teamsClient ? { teams: teamsClient } : {})
  })
  void scheduledTaskScheduler
    .start(startupTaskOccurrence)
    .then(async () => {
      for (const occurrenceId of pendingScheduledOccurrences) {
        await ctx.scheduledTaskScheduler?.runOccurrence(occurrenceId)
      }
      pendingScheduledOccurrences.clear()
      // Plus aucune règle n'est livrée d'origine : l'auto-kaizen a été retiré. Cet appel EFFACE la
      // règle auto-kaizen encore posée quand elle est restée intacte, avant que le moteur ne la voie.
      const seeded = seedWatchdogTasks(scheduledTasks)
      if (seeded.length) console.log(`[watchdog] règles livrées posées : ${seeded.length}`)
      if (seedMaintenanceTask(scheduledTasks))
        console.log('[task-manager] tâche Maintenance quotidienne posée')
      // Le ménage du poste travaille sur « This computer » : son fil n'est le travail d'aucun projet,
      // et ne part donc pas avec le projet Autowin chez les collègues. Même calcul que le réveil.
      const dossierPersonnel = canonicalProjectPath(homedir()) ?? homedir()
      if (seedGcTask(scheduledTasks, dossierPersonnel))
        console.log('[task-manager] tâche Garbage collector quotidienne posée')
      // Regle PERSONNELLE : posee seulement sur le poste qui l'a demandee (`setx AUTOWIN_WATCHDOG_MAILS 1`),
      // jamais chez tout le monde — elle lit la boite de l'utilisateur et repond en son nom.
      // `setx` n'atteint pas un lanceur deja ouvert : la relance heritait d'un environnement sans la
      // variable (2026-09-24). On relit donc aussi la valeur persistee HKCU.
      const mailsPerso = (): boolean =>
        process.env.AUTOWIN_WATCHDOG_MAILS === '1' ||
        valeurPersistee(envUtilisateur, 'AUTOWIN_WATCHDOG_MAILS') === '1'
      // fix-ok: copie de test du 30/09 : règles mails + Teams posées par le seul réglage HKCU.
      if (
        reglesMailsPersoAutorisees({
          instanceIsolee: isolatedTestInstance,
          reglagePose: mailsPerso
        }) &&
        seedMailWatchdogTask(scheduledTasks)
      )
        console.log('[watchdog] règle Assistant mails posée')
      if (splitMailWatchdogByChannel(scheduledTasks))
        console.log('[watchdog] règle mails séparée en Outlook + Teams')
      if (retargetTeamsWatchdogPrompt(scheduledTasks))
        console.log('[watchdog] règle Teams : consigne Teams posée')
      if (liftLegacyMailWatchdogCaps(scheduledTasks))
        console.log('[watchdog] règles mails : plafond relevé à 240/h, sans plafond du jour')
      if (seedCurateTask(scheduledTasks, dossierPersonnel))
        console.log('[task-manager] tâche Curation quotidienne posée')
      // Le fil déjà créé d'une tâche rejoint son dossier choisi dès maintenant, pas au réveil suivant.
      taskDispatcher.alignerSurLeursDossiers(scheduledTasks.listTasks())
      // Sans elle, `dispatcherVeille` ne voyait jamais de tâche `veille` : aucun scout web n'avait
      // tourné sur ce poste (2026-10-21).
      if (seedVeilleTask(scheduledTasks))
        console.log('[task-manager] tâche Veille concurrents hebdomadaire posée')
      if (
        !isolatedTestInstance &&
        seedSuiteDeNuit(scheduledTasks, envoiAllegeDeclare(os.executionWorkspace) !== undefined)
      )
        console.log('[task-manager] tâche Suite complète de nuit posée')
      // Après le scheduler : chaque règle fichier se positionne à la FIN de son fichier, donc
      // l'historique déjà écrit ne réveille personne au démarrage.
      await ctx.watchdogEngine?.start()
      broadcast({ type: 'refresh', scope: 'task-manager' })
    })
    .catch((error) => {
      console.error('[task-manager] démarrage du scheduler impossible', error)
      broadcast({ type: 'refresh', scope: 'task-manager' })
    })

  // Arrêter, sonder ou orienter un tour en cours : src/main/ipc/chat-tour-en-cours.ts.
  registerTourEnCoursIpc(ctx, suiviCouncil.attendre)

  // Runs, fiches, activité et traces d’un fil : src/main/ipc/chat-traces.ts.
  registerTracesIpc(ctx)

  // --- Observatoire d'activité : transcripts Claude Code (lecture seule) + ledger in-app ---
  // Les canaux de la reconnaissance vocale locale vivent dans src/main/ipc/whisper.ts : ils ne
  // prenaient ici que leur service, construit paresseusement.
  registerWhisperIpc({ serviceWhisper })
  // Séparation des voix d'un fichier déjà enregistré (pyannote) : état lu, brique posée sur clic.
  registerDiarisationIpc()

  /**
   * OUVRIR LA PAGE MICRO DE WINDOWS. DEMANDE DE L'UTILISATEUR (2026-09-03) : le message « autorisez
   * le microphone » n'offrait aucun geste — « fais sauter le garde fou ».
   *
   * LE GARDE-FOU QUI SAUTE, ET CELUI QUI RESTE. Le filtre de `setWindowOpenHandler` (window.ts)
   * n'ouvre a l'exterieur que http/https, parce qu'un lien vient la d'un TEXTE de modele et
   * pourrait etre `file://un.exe`. Ce canal-ci ne prend AUCUNE url : l'adresse est une constante
   * ecrite ici, le rendu ne peut que la declencher. Le filtre general n'est donc pas touche.
   */
  ipcMain.handle('os:micro:reglages', async (event) => {
    assertTrustedRendererSender(event, 'Réglages micro')
    if (process.platform !== 'win32') return { ouvert: false, raison: 'hors-windows' }
    await shell.openExternal('ms-settings:privacy-microphone')
    return { ouvert: true }
  })

  // Les canaux de la voix neuronale et des enregistrements parles vivent dans src/main/ipc/ :
  // ils ne prenaient ici que leur service, construit paresseusement.
  registerPiperIpc({ servicePiper })
  registerTranscriptsIpc({ serviceTranscripts })

  // Les canaux de l'activite (sessions consultees et leurs captures) vivent dans
  // src/main/ipc/activity.ts : ils ne prenaient rien ici.
  registerActivityIpc()
  return { suiviDuPlan, appelsSurvivantsReconnus }
}
