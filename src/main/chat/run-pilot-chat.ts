/** Le cycle de vie du tour garde la réservation, la préparation, le choix du
 * pilote et la libération. Chaque invocation possède son journal et ses compteurs. */
import { prouveQueLeTourVit } from '../../shared/attente-du-tour'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import { estCompteRenduLook } from '../../shared/decodage-image-codex'
import { estTentativeCouncil, type MembreCouncil, type ModeleCouncil } from '../../shared/council'
import { consulterCouncil, extraitCouncil, lireDemandeCouncil, viseCouncil } from './council-tour'
import { emitToLiveWindows } from '../app/renderer-emit'
import { BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Message, ProviderAdapter, SendResult, StreamChunk } from '../providers/types'
import { ProviderRegistry } from '../providers/registry'
import { motifInactivite, terminalDuTour } from './chat-turn-arret'
import { RoleModelConfig, type RoleBinding } from '../profil/roles'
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
import type { ChatTurnEvent, PersistedChatPart } from '../../shared/chat-turn'
import {
  contenuAssistantPourLeModele,
  rangDuDernierRun,
  type SourceDuRun
} from './dernier-run-entier'
import type { Msg } from '../store/conversations'
import { estAvisDeLApp, sansAvisDeLApp } from '../../shared/echange-du-fil'
import { texteDesParties } from '../../shared/recommandation'
import { estRelanceSansObjet } from '../../shared/relance-sans-objet'
import type { TurnJournalEvent } from '../runs/turn-journal'
import { ouvrirTourDeChat } from '../gel/gel-main'
import { cloreLesGestes, noterGesteEnDirect } from '../activity/gestes-en-direct'
import { rattacherSaisieAuTour } from '../store/journal-saisie'
import { dossierDeTravailDuTour } from '../conversations/bascule-dossier-conversation'
import { noterChoixScout } from '../scout/scout-memoire'
import { describeChatTurnFailure } from '../providers/provider-failure-diagnosis'
import { guardAttachments, guardString } from '../ipc/ipc-guards'
import { metasDurablesDesPieces, piecesJointesPourLeModele } from './pieces-jointes-durables'
import type { TaskUsageSettlementSink } from '../task-manager/types'
import type { AutowinOS } from '../app/os'
import type { ActiveChatTurns } from './active-chat-turns'
import type { TaskStore } from '../task-manager/task-store'
import type { WatchdogEngine } from '../task-manager/watchdog-engine'
import type { TraceStore } from '../activity/trace-store'
import type { TraceLedger } from '../activity/ledger'
import type { AppEvent } from '../commands/commands'
import { ecrivainDeRaisonnement } from './raisonnement-au-fil-du-tour'
import { nomDeSkillDemande } from '../commands/skill-charger-command'
import type { TacheDeFondARelancer } from '../providers/types'
import { estUnTourArrete } from '../app/reprise-apres-arret'
import { apparierAuStore } from './apparier-au-store'
import { estUnAvisStocke } from './deux-lectures'
import {
  bindingAvecUltrathink,
  consommerUltrathinkTape,
  rendreUltrathinkTape,
  suivreLeTour
} from './ultrathink-du-tour'
import type { IssueDuTour, RougeALEntree } from '../../shared/plan-de-lots-contrats'
import { solderOrientationsDuFil } from '../conversations/orientations-en-cours-app'
import { originesDesOrientations } from '../../shared/orientations-en-cours'
import { DepensesDuPilote, TraceDuPilote } from './pilot-activite'
import {
  EvenementsDuPilote,
  JournalDuTour,
  ParoleDuPilote,
  type MemoireDuPilote,
  type SuiviDuPilote
} from './pilot-evenements'

/** Ce que le tour de chat capturait dans `index.ts` — désormais passé explicitement. */
export type RunPilotChatDeps = {
  os: AutowinOS
  modelesCouncil?: (conversationId?: string) => Promise<ModeleCouncil[]>
  conseilInscrit?: (fil: string, tentative: string) => void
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
  /** `message-retenu` : envoyé depuis l'écran avant un redémarrage, parti dans l'app rouverte. */
  sender: WebContents | 'message-retenu' | undefined,
  messages: Array<{
    role: 'user' | 'assistant'
    content: string
    attachments?: Message['attachments']
    council?: MembreCouncil[]
    tentativeCouncil?: string
    automatique?: boolean
    /** Suite renvoyée par le mode auto : la seule qu'un redémarrage en file retient. */
    suiteDuModeAuto?: boolean
  }>,
  conversationId?: string,
  modele?: RoleBinding | { modeleDuFil: RoleBinding },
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
  /** Aucun message à reprendre ou à clore pour cette tentative de conseil. */
  councilNonEnregistre?: true
  text?: string
  error?: string
  verification?: { complete: boolean; evidence: string }
  /** Erreur de l'`orchestrate` du tour quand il a échoué (le tour, lui, reste `ok`). */
  echecOrchestration?: string
  /** Cet échec est un contrôle d'entrée rouge (`controle-lot-direct.ts`). */
  rougeALEntree?: RougeALEntree
  /** Un `orchestrate` du tour a été validé par le contrôle final (`outcome.status === 'succeeded'`). */
  orchestrationReussie?: boolean
  resolvedModel?: string
  knownCostUsd?: number
  totalTokens?: number
  unpricedCalls?: number
}>

export function refusCouncilNonEnregistre(
  error: string,
  turnId: string = randomUUID()
): Awaited<ReturnType<RunPilotChat>> {
  return { ok: false, cancelled: false, councilNonEnregistre: true, turnId, error }
}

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

type MessagesDuFil = Parameters<RunPilotChat>[1]
type Politique = Parameters<RunPilotChat>[5]
type ContexteDuTour = {
  conversationId?: string
  turnId: string
  recovery?: DirectChatRecovery
  turnRuntimeBinding: RoleBinding
  controller: AbortController
  bindingOverride?: RoleBinding
  policy?: Politique
}

function choisirModele(
  os: Pick<AutowinOS, 'roles'>,
  derniereDemande: string | undefined,
  bindingOverride: RoleBinding | undefined,
  recovery: DirectChatRecovery | undefined
): RoleBinding {
  const bindingDuChat =
    bindingOverride ?? recovery?.runtimeBinding ?? os.roles.getBinding('orchestrator')
  const ultrathinkTape = !recovery && consommerUltrathinkTape(derniereDemande)
  return {
    ...bindingAvecUltrathink(bindingDuChat, ultrathinkTape, () => os.roles.getCatalog())
  }
}

/** La réponse que « go » relance : la dernière de l'échange, pas l'avis que l'app a posé dessous. */
function reponseARelancer(
  fenetre: MessagesDuFil,
  duStore: ReadonlyMap<MessagesDuFil[number], Msg>
): MessagesDuFil[number] | undefined {
  if (!estRelanceSansObjet(fenetre.at(-1)?.content ?? '')) return undefined
  const estAvis = (m: MessagesDuFil[number]): boolean => {
    const stocke = duStore.get(m)
    return stocke !== undefined && estAvisDeLApp(stocke)
  }
  const derniere = sansAvisDeLApp(fenetre.slice(0, -1), estAvis).at(-1)
  return derniere?.role === 'assistant' && !estAvis(derniere) ? derniere : undefined
}

/** Les retours d'outils sont destinés au modèle. Ils ne peuvent pas devenir
 * la cible de « go », même s'ils contiennent une proposition bien formée. */
function texteRelancable(message: Msg | undefined): string | undefined {
  if (!message) return undefined
  if (message.error || (message.status && message.status !== 'completed')) return ''
  return message.parts?.length ? texteDesParties(message.parts) : message.content
}

interface Historique {
  safe: MessagesDuFil
  routingUserMessageOverride?: string
}

function preparerHistorique(
  messages: MessagesDuFil,
  stockes: Msg[],
  continuation: boolean,
  conversationId: string | undefined,
  turnJournalRoot: string,
  tourRepris: string | undefined
): Historique {
  const rawMessages = Array.isArray(messages) ? messages : []
  const continuationWindow = continuation ? boundedContinuationHistory(rawMessages, 40) : undefined
  const duStore = apparierAuStore(rawMessages, stockes, tourRepris)
  const fenetre =
    continuationWindow?.history ?? boundedTurnHistory(depuisDerniereCompaction(rawMessages), 40)
  const partsDuMessage = (m: (typeof fenetre)[number]): PersistedChatPart[] | undefined =>
    m.role === 'assistant' ? duStore.get(m)?.parts : undefined
  // Le DERNIER run seulement : relire chaque run en entier ferait grossir tout le fil.
  const rangDernierRun = rangDuDernierRun(fenetre, partsDuMessage)
  const aRelancer = reponseARelancer(fenetre, duStore)
  const safe = fenetre.map((m, rang) => {
    const stocke = duStore.get(m)
    const reponse = m.role === 'assistant' ? stocke : undefined
    const parts = reponse?.parts
    const source: SourceDuRun | undefined =
      rang === rangDernierRun && reponse?.turnId && conversationId
        ? {
            journalRoot: turnJournalRoot,
            conversationId: reponse.turnConversationId ?? conversationId,
            turnId: reponse.turnId
          }
        : undefined
    const pieces =
      m.role === 'user'
        ? piecesJointesPourLeModele(m.attachments, stocke?.attachments, {
            // Seul l'écran joint les pièces de la demande en cours ; une reprise les relit sur le disque.
            messageCourant: rang === fenetre.length - 1 && tourRepris === undefined
          })
        : (m.attachments ?? [])
    const pourLeModele = parts?.length
      ? contenuAssistantPourLeModele(parts, source) || m.content
      : m.content
    return {
      role: m.role,
      content: guardString(pourLeModele, 'content'),
      ...(m === aRelancer ? { textePourRelance: texteRelancable(reponse) } : {}),
      ...(m.role === 'user' && stocke?.orientation ? { orientation: true } : {}),
      // Tour arrete : le message suivant explique les deux lignes que le CLI insere a la reprise
      // (`reprise-apres-arret.ts`). Le renderer n'envoie pas le statut, le store l'a.
      ...(estUnTourArrete(reponse) ? { arrete: true } : {}),
      ...(estUnAvisStocke(reponse) ? { avisDeLApp: true } : {}),
      ...(pieces.length ? { attachments: guardAttachments(pieces) } : {})
    }
  })
  const routingUserMessageOverride = continuationWindow?.routingUserMessage
    ? guardString(continuationWindow.routingUserMessage.content, 'content')
    : undefined
  return { safe, routingUserMessageOverride }
}

function noterSelection(os: AutowinOS, conversationId: string, last: Message): void {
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

function ouvrirMessage(
  {
    os,
    broadcast,
    libererLesAvisDAvantTour
  }: Pick<RunPilotChatDeps, 'os' | 'broadcast' | 'libererLesAvisDAvantTour'>,
  { conversationId, turnId, turnRuntimeBinding, recovery }: ContexteDuTour,
  last: Message | undefined,
  journal: JournalDuTour,
  continuation: boolean,
  sender?: Parameters<RunPilotChat>[0],
  tentativeCouncil?: string
): void {
  const runtimeDuTour = {
    provider: turnRuntimeBinding.provider,
    model: turnRuntimeBinding.model,
    reasoningEffort: turnRuntimeBinding.reasoningEffort,
    ...(estTentativeCouncil(tentativeCouncil) && { tentativeCouncil }),
    // La fenêtre est le seul fait qui dit qu'une personne a ouvert ce tour : règles, tâches et
    // scout passent `undefined` (`index.ts`). Un tour repris (`recovery`) garde sa marque.
    ...(sender ? { ouvertDepuisLeChat: true as const } : {})
  }
  if (conversationId && recovery && os.conversations.get(conversationId)) {
    os.conversations.applyTurnEvent(conversationId, turnId, { kind: 'resumed' })
    journal.ecrire({ kind: 'resumed' })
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
  if (conversationId) libererLesAvisDAvantTour?.(conversationId)
}

/** Le décodage reste local au fil. Il n'entre ni dans le journal que peut
 * relire le modèle, ni dans le texte agrégé de la pensée. */
function memoireDuTour(
  message: Msg | undefined,
  avant: readonly TurnJournalEvent[],
  appliquer: (event: ChatTurnEvent) => void
): MemoireDuPilote {
  const deja = message?.reasoning ?? ''
  const raisonnementDejaEcrit = Boolean(deja)
  const lookDecodeDejaEcrit = Boolean(message?.lookDecode)
  let lookActif = lookDejaChargeDans(avant)
  const raisonnementDuTour = ecrivainDeRaisonnement(
    (text) => appliquer({ kind: 'reasoning', text }),
    { suite: raisonnementDejaEcrit }
  )
  const lookDecodeDuTour = ecrivainDeRaisonnement(
    (text) => appliquer({ kind: 'look-decode', text }),
    { suite: lookDecodeDejaEcrit }
  )
  return {
    recevoir(pilotEvent) {
      if (chargeLaSkillLook(pilotEvent)) lookActif = true
      const versLeDecodage =
        pilotEvent.kind === 'reasoning' &&
        lookActif &&
        (!pilotEvent.paragrapheComplet || estCompteRenduLook(pilotEvent.text ?? ''))
      if (pilotEvent.kind === 'reasoning') {
        const bloc = versLeDecodage ? lookDecodeDuTour : raisonnementDuTour
        if (lookActif && pilotEvent.paragrapheComplet) {
          // Deux paragraphes successifs peuvent changer de bloc sans commande intermédiaire.
          if (versLeDecodage) raisonnementDuTour.vider()
          else lookDecodeDuTour.vider()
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
      return { pilotEvent, versLeDecodage }
    },
    vider() {
      try {
        raisonnementDuTour.vider()
      } finally {
        lookDecodeDuTour.vider()
      }
    },
    get raisonnement() {
      return (deja + raisonnementDuTour.texte).trim()
    }
  }
}

function surveillerTour(controller: AbortController): {
  signeDeVie(event: PilotEvent): number
  arreter(): void
} {
  let dernierSigneDeVie = Date.now()
  let commandesEnVol = 0
  const veilleur = setInterval(() => {
    const verdict = verdictVeilleurInactivite({
      inactifDepuisMs: Date.now() - dernierSigneDeVie,
      commandesEnVol,
      plafondMs: REGLAGES_ATTENTES.filetDuTourMs
    })
    // Une commande en vol REARME le compte a rebours : des qu'elle revient, il repart de zero.
    if (verdict === 'commande-en-vol') {
      dernierSigneDeVie = Date.now()
      return
    }
    if (verdict === 'patienter') return
    clearInterval(veilleur)
    // Un motif NOMME, jamais un arret muet : l'utilisateur doit lire pourquoi son tour s'arrete.
    // Le motif porte le PREFIXE qui le requalifie en ECHEC plus bas — sans lui, cet arret
    // repassait pour une annulation volontaire et le motif etait jete (2026-09-02).
    controller.abort(motifInactivite(REGLAGES_ATTENTES.filetDuTourMs))
  }, 60_000)
  veilleur.unref()
  return {
    signeDeVie(pilotEvent) {
      // L'app dit qui elle attend : cela ne compte que si elle a vu le travail avancer.
      if (pilotEvent.kind === 'provider-status' && !prouveQueLeTourVit(pilotEvent.text))
        return Date.now()
      dernierSigneDeVie = Date.now()
      if (pilotEvent.kind === 'command') commandesEnVol += 1
      if (pilotEvent.kind === 'result') commandesEnVol = Math.max(0, commandesEnVol - 1)
      return dernierSigneDeVie
    },
    arreter: () => clearInterval(veilleur)
  }
}

type Emettre = (event: PilotEvent) => void

async function simulerSiIsole(
  {
    isolatedTestInstance,
    broadcast,
    bus,
    causalTrace
  }: Pick<RunPilotChatDeps, 'isolatedTestInstance' | 'broadcast' | 'bus' | 'causalTrace'>,
  { turnId, conversationId, controller }: ContexteDuTour,
  safe: MessagesDuFil,
  handlePilotEvent: Emettre
): Promise<boolean> {
  const delayedPilotFixture =
    isolatedTestInstance && safe.at(-1)?.content.startsWith('[[autowin-fixture-delayed-pilot]]')
  const autoKaizenFailureFixture =
    isolatedTestInstance && safe.at(-1)?.content.startsWith('[[autowin-fixture-auto-kaizen-error]]')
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
    await simulerFlux(target, bus, safe, handlePilotEvent, controller, turnId, conversationId)
    if (conversationId && target === 'observatory-critical-path')
      simulerChronologie(causalTrace, conversationId, turnId)
  } else if (delayedPilotFixture) await simulerRetard(controller, handlePilotEvent)
  else return false
  return true
}

async function simulerFlux(
  target: string,
  bus: AppCommandBus,
  safe: MessagesDuFil,
  handlePilotEvent: Emettre,
  controller: AbortController,
  turnId: string,
  conversationId?: string
): Promise<void> {
  const fixtureProvider = fournisseurDeTest(target)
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
}

function fournisseurDeTest(target: string): ProviderAdapter {
  let fixtureCall = 0
  return {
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
      // La suppression réelle est limitée à la conversation jetable de l'instance de test.
      const suppression = target.startsWith('supprimer:')
        ? target.slice('supprimer:'.length).trim()
        : undefined
      const commande = suppression
        ? `d>{"name":"remove_conversation","args":{"id":${JSON.stringify(suppression)}}}</cmd>`
        : `d>{"name":"get_state","args":{"target":${JSON.stringify(target)},"token":"fixture-secret"}}</cmd>`
      if (target === 'cloture') return yield* simulerCloture()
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
}

/** Le dernier bloc n'apparaît que dans la réponse finale, après un long défilement. */
async function* simulerCloture(): AsyncGenerator<StreamChunk, SendResult, void> {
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

function simulerChronologie(causalTrace: TraceStore, conversationId: string, turnId: string): void {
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
  appendFixtureEvent(observationId, 'tool-result', 'completed', 'Recu get_state observe', closedId)
  const gateId = `${turnId}:fixture-gate`
  appendFixtureEvent(gateId, 'gate', 'completed', 'Signal visible et structure', observationId)
  appendFixtureEvent(`${turnId}:fixture-verdict`, 'verdict', 'completed', 'Preuve acceptee', gateId)
}

async function simulerRetard(
  controller: AbortController,
  handlePilotEvent: Emettre
): Promise<void> {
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
  const fixtureEvents: PilotEvent[] = [
    { kind: 'think', text: 'événement tardif correctement routé' },
    { kind: 'command', name: 'get_state', args: { target: 'late-conversation' } },
    { kind: 'result', name: 'get_state', ok: true, data: { source: 'isolated' } },
    { kind: 'command', name: 'navigate', args: { tab: 'memory' } },
    { kind: 'result', name: 'navigate', ok: true, data: { activeTab: 'memory' } },
    { kind: 'done', text: 'fixture pilot terminée' }
  ]
  for (const fixtureEvent of fixtureEvents) handlePilotEvent(fixtureEvent)
}

async function appelerPilote(
  {
    os,
    pilot,
    drainPendingDirectives
  }: Pick<RunPilotChatDeps, 'os' | 'pilot' | 'drainPendingDirectives'>,
  {
    conversationId,
    turnId,
    turnRuntimeBinding,
    policy,
    controller,
    bindingOverride,
    recovery
  }: ContexteDuTour,
  { safe, routingUserMessageOverride }: Historique,
  handlePilotEvent: Emettre,
  journal: JournalDuTour,
  onSupervisedUsageSettlement: DepensesDuPilote['regler']
): Promise<void> {
  const last = safe.at(-1)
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
              ...(watchdogReadOnlyProfile ? { systemProfile: 'watchdog-read-only' as const } : {}),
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
              journal.ecrire({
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
}

function rendreOrientations(deps: RunPilotChatDeps, conversationId: string): void {
  const { pendingDirectives, broadcast } = deps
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
    broadcast({
      type: 'directives-orphelines',
      convId: conversationId,
      textes: orphelines,
      ...originesDesOrientations(orphelines)
    })
  }
}

function resultatInterrompu(
  { turnId, controller }: ContexteDuTour,
  terminal: ReturnType<typeof terminalDuTour>,
  depenses: DepensesDuPilote,
  parole: ParoleDuPilote
): Awaited<ReturnType<RunPilotChat>> {
  const mesures = depenses.mesures
  const coupureMotivee = terminal.kind === 'failed' && controller.signal.aborted
  if (coupureMotivee)
    return { ok: false, cancelled: false, turnId, error: terminal.error, ...mesures }
  if (terminal.kind === 'cancelled')
    return { ok: true, cancelled: true, turnId, text: parole.texte, ...mesures }
  // Conserver l'erreur en tête pour la détection de surcharge et de session expirée.
  return {
    ok: false,
    cancelled: false,
    turnId,
    error: describeChatTurnFailure({ ...depenses.identite, message: terminal.error }),
    ...mesures
  }
}

function preparerEvenements(
  deps: RunPilotChatDeps,
  contexte: ContexteDuTour,
  derniereDemande: string | undefined,
  turnStartedAtMs: number,
  onLateTaskUsageSettlement?: TaskUsageSettlementSink
): SuiviDuPilote {
  const { os, turnJournalRoot, causalTrace, bus, scheduledTasks, watchdogEngine, broadcast } = deps
  const { turnId, conversationId, recovery, controller, turnRuntimeBinding } = contexte
  const journal = new JournalDuTour(turnJournalRoot, conversationId, turnId, recovery)
  const parole = new ParoleDuPilote(
    recovery?.providerCall.streamedPrefix ?? '',
    recovery && `${recovery.providerCall.iteration}:${recovery.providerCall.attempt}`
  )
  const depenses = new DepensesDuPilote({
    os,
    scheduledTasks,
    watchdogEngine,
    broadcast,
    causalTrace,
    conversationId,
    turnId,
    recovery,
    turnStartedAtMs,
    turnRuntimeBinding,
    signal: controller.signal,
    onLateTaskUsageSettlement,
    extrait: () => parole.extrait
  })
  const actif = (): boolean => Boolean(conversationId && os.conversations.get(conversationId))
  const appliquer = (event: ChatTurnEvent): void => {
    if (conversationId && os.conversations.get(conversationId))
      os.conversations.applyTurnEvent(conversationId, turnId, event)
  }
  const message = conversationId
    ? os.conversations
        .get(conversationId)
        ?.messages.find((m) => m.role === 'assistant' && m.turnId === turnId)
    : undefined
  const memoire = memoireDuTour(message, journal.avant, appliquer)
  const trace = new TraceDuPilote({ causalTrace, bus, conversationId, turnId })
  return {
    journal,
    parole,
    depenses,
    memoire,
    trace,
    actif,
    appliquer,
    conversationId,
    turnId,
    turnStartedAtMs,
    derniereDemande
  }
}

export function createRunPilotChat(deps: RunPilotChatDeps): RunPilotChat {
  const { os, activeChatTurns, broadcast, turnJournalRoot } = deps
  return async function runPilotChat(
    sender,
    messages,
    conversationId,
    modele,
    recovery,
    policy,
    onLateTaskUsageSettlement,
    continuation = false
  ) {
    await os.waitUntilReady()
    const turnId = recovery?.turnId ?? randomUUID()
    const refuser = (error: string): Awaited<ReturnType<RunPilotChat>> =>
      refusCouncilNonEnregistre(error, turnId)
    const conseil = viseCouncil(messages, continuation)
      ? lireDemandeCouncil(
          messages.at(-1),
          Boolean(sender && !recovery && !continuation && !policy && !modele)
        )
      : undefined
    if (conseil && 'erreur' in conseil) return refuser(conseil.erreur)
    if (conseil && (!conversationId || !os.conversations.get(conversationId)))
      return refuser('Ouvre une conversation pour réunir le conseil.')
    if (conseil && conversationId && activeChatTurns.get(conversationId))
      return refuser('Un tour est déjà en cours dans ce fil. Attends sa fin avant /council.')
    // Seul le choix externe est transmis aux commandes et figé pour une reprise.
    const choixDuFil = modele && 'modeleDuFil' in modele
    const bindingOverride = choixDuFil ? undefined : modele
    const derniereDemande = [...messages].reverse().find((m) => m.role === 'user')?.content
    const turnRuntimeBinding =
      conseil?.membres[0] ??
      choisirModele(
        os,
        derniereDemande,
        choixDuFil && !recovery?.runtimeBinding ? modele.modeleDuFil : bindingOverride,
        recovery
      )
    const finDuSuiviUltrathink =
      conversationId && !conseil
        ? suivreLeTour(conversationId, turnRuntimeBinding, () => os.roles.getCatalog())
        : undefined
    // Duree du tour : MESUREE de bout en bout, pour repondre a « qu'est-ce qui est lent ? » et pas
    // seulement a « qu'est-ce qui coute ? » (les deux ne coincident pas forcement).
    const turnStartedAtMs = performance.now()
    const controller = new AbortController()
    let resolveCompletion!: () => void
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve
    })
    const contexte = {
      turnId,
      conversationId,
      controller,
      turnRuntimeBinding,
      recovery,
      policy,
      bindingOverride
    }
    if (conversationId && !recovery && derniereDemande)
      void rattacherSaisieAuTour(conversationId, turnId, derniereDemande)
    onLateTaskUsageSettlement?.({ conversationId, turnId })
    const suivi = preparerEvenements(
      deps,
      contexte,
      derniereDemande,
      turnStartedAtMs,
      onLateTaskUsageSettlement
    )
    const { depenses, journal, memoire, parole, trace } = suivi

    if (!policy?.background) await activeChatTurns.waitForInteractiveAccess()
    if (conversationId) activeChatTurns.set(conversationId, controller, completion)
    // Le lease ne protege que la frontiere controle -> enregistrement. Une fois le tour de fond
    // visible dans ActiveChatTurns, retenir l'utilisateur pendant tout l'appel provider serait a son
    // tour invasif ; il peut reprendre son travail sans que le Watchdog n'interrompe quoi que ce soit.
    if (policy?.background) activeChatTurns.releaseIdleLease()
    // A QUI IMPUTER UN GEL. Le detecteur prouve la fenetre figee sans savoir ce qui tournait : le
    // seul endroit qui le sait est ICI. Referme dans le `finally` — jamais imputer a un tour clos.
    const fermerTourPourGels = ouvrirTourDeChat({ conversationId, turnId })
    let tourClos = false
    let messageOuvert = false
    const veilleur = surveillerTour(controller)
    const evenements = new EvenementsDuPilote({
      ...suivi,
      incidents: deps,
      signeDeVie: veilleur.signeDeVie,
      // Le dossier est relu à chaque geste : la copie du fil peut s'ouvrir en plein tour.
      noterGeste: (pilotEvent) =>
        noterGesteEnDirect(
          conversationId,
          pilotEvent,
          conversationId
            ? dossierDeTravailDuTour(
                os.conversations.get(conversationId)?.projectPath,
                os.executionWorkspace
              )
            : undefined
        ),
      relancer(pilotEvent) {
        if (
          pilotEvent.kind === 'taches-de-fond' &&
          conversationId &&
          Array.isArray(pilotEvent.data) &&
          deps.relancerTachesDeFond
        )
          deps.relancerTachesDeFond(conversationId, pilotEvent.data as TacheDeFondARelancer[])
      },
      diffuser(pilotEvent, versLeDecodage) {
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
    })
    const interrompre = (
      terminal: ReturnType<typeof terminalDuTour>
    ): Awaited<ReturnType<RunPilotChat>> => {
      // Si beginTurn lui-même échoue, appliquer à un tour inexistant cacherait la cause.
      const existe =
        messageOuvert ||
        Boolean(
          conversationId &&
          os.conversations
            .get(conversationId)
            ?.messages.some((m) => m.role === 'assistant' && m.turnId === turnId)
        )
      evenements.interrompre(terminal, existe)
      depenses.solder()
      broadcast({ type: 'refresh', scope: 'workflows' })
      const resultat = resultatInterrompu(contexte, terminal, depenses, parole)
      if (conseil && !existe) resultat.councilNonEnregistre = true
      return resultat
    }
    try {
      const stockes = conversationId ? (os.conversations.get(conversationId)?.messages ?? []) : []
      if (conseil) {
        const catalogue = await deps.modelesCouncil?.(conversationId).catch(() => undefined)
        if (controller.signal.aborted)
          return { ok: true, cancelled: true, turnId, councilNonEnregistre: true }
        if (!catalogue)
          return refuser('Impossible de vérifier les modèles disponibles pour le conseil.')
        if (
          !conseil.membres.every((m) =>
            catalogue.some(
              (c) =>
                c.provider === m.provider &&
                c.model === m.model &&
                (!m.reasoningEffort || c.reasoningEfforts?.includes(m.reasoningEffort))
            )
          )
        )
          return refuser(
            'Conseil refusé. Vérifie que les modèles du catalogue sont connectés, utilisables sans outil et compatibles avec les efforts choisis.'
          )
      }
      const extrait = conseil ? extraitCouncil(stockes) : ''
      const historique = conseil
        ? { safe: messages.slice(-1) }
        : preparerHistorique(
            messages,
            stockes,
            continuation,
            conversationId,
            turnJournalRoot,
            recovery?.turnId
          )
      const last = historique.safe.at(-1)
      trace.commencer(Boolean(recovery))
      trace.demande(last, Boolean(recovery), continuation)
      if (!conseil && conversationId && !recovery && !continuation && last?.role === 'user')
        noterSelection(os, conversationId, last)
      depenses.commencer(
        continuation
          ? 'reprise du tour interrompu'
          : last?.role === 'user'
            ? last.content
            : 'tour agent'
      )
      const tentativeCouncil = conseil ? messages.at(-1)?.tentativeCouncil : undefined
      ouvrirMessage(deps, contexte, last, journal, continuation, sender, tentativeCouncil)
      messageOuvert = true
      if (conseil && conversationId) {
        // La fenêtre rechargée peut trancher dès l'inscription, sans attendre les sept réponses.
        if (estTentativeCouncil(tentativeCouncil))
          deps.conseilInscrit?.(conversationId, tentativeCouncil)
        const resultat = await consulterCouncil(
          os,
          conseil,
          extrait,
          conversationId,
          turnId,
          controller.signal,
          (text) => evenements.recevoir({ kind: 'provider-status', text })
        )
        if (controller.signal.aborted || resultat.etat === 'arrete') {
          evenements.recevoir({ kind: 'delta', streamId: turnId, text: resultat.texte })
          evenements.recevoir({ kind: 'cancellation' })
        } else {
          evenements.recevoir({ kind: 'done', text: resultat.texte })
        }
      } else if (!(await simulerSiIsole(deps, contexte, historique.safe, evenements.recevoir)))
        await appelerPilote(
          deps,
          contexte,
          historique,
          evenements.recevoir,
          journal,
          depenses.regler
        )

      if (evenements.annulationSignalee)
        return interrompre(terminalDuTour({ aborted: true, reason: controller.signal.reason }))
      depenses.terminer(parole.usage)
      broadcast({ type: 'refresh', scope: 'workflows' })
      return {
        ok: true,
        cancelled: false,
        turnId,
        text: parole.texte,
        ...evenements.bilan.resultat(),
        ...depenses.mesures
      }
    } catch (e) {
      const terminal = terminalDuTour({
        aborted: controller.signal.aborted,
        reason: controller.signal.reason,
        erreur: e
      })
      return interrompre(terminal)
    } finally {
      tourClos = true
      veilleur.arreter()
      try {
        viderLesTampons([
          { vider: () => finDuSuiviUltrathink?.() },
          memoire,
          journal,
          { vider: fermerTourPourGels },
          { vider: () => conversationId && cloreLesGestes(conversationId) },
          { vider: () => depenses.solder() }
        ])
      } finally {
        try {
          if (conversationId) {
            activeChatTurns.delete(conversationId, controller)
            broadcast({ type: 'refresh', scope: 'conversations' })
            // APRÈS la sortie des tours actifs : l'agent réveillé lit alors `pilotChatActive` à faux.
            // fix-ok: aucun événement « fin de tour » n'était émis : une règle task_create ne pouvait pas attendre un autre fil (rouge : run-pilot-chat.test.ts).
            if (!conseil) annoncerFinDeTour(deps.watchdogEngine(), conversationId, turnId)
            rendreOrientations(deps, conversationId)
          }
        } finally {
          resolveCompletion()
        }
      }
    }
  }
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
    // Un avis ne valide pas un lot et ne réveille pas un autre agent.
    if (viseCouncil(args[1], args[7])) return tour(...args)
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

/** L'issue d'un tour lue dans son résultat — tour ordinaire comme tour repris après redémarrage. */
export function issueDuResultat(resultat: Awaited<ReturnType<RunPilotChat>>): IssueDuTour {
  return {
    ok: resultat.ok,
    tour: resultat.turnId,
    ...(resultat.cancelled ? { annule: true } : {}),
    ...(resultat.error ? { erreur: resultat.error } : {}),
    ...(resultat.text ? { texte: resultat.text } : {}),
    ...(resultat.echecOrchestration ? { echecOrchestration: resultat.echecOrchestration } : {}),
    ...(resultat.rougeALEntree ? { rougeALEntree: resultat.rougeALEntree } : {}),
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
