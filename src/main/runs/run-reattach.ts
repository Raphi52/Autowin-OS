import {
  loadOrchestrationState,
  saveOrchestrationState,
  type OrchestrationRunState
} from './orchestration-state'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { stat as statAsync } from 'node:fs/promises'
import { survivableExitCode, survivableExitCodeAsync, survivableExitPath } from './stdout-journal'
import {
  claudeToolEvidenceKind,
  claudeToolResultText,
  claudeWrittenLineFingerprints
} from '../providers/claude'
import { codeDeSortieDuResultatClaude, testsDeLAppelShell } from '../providers/tests-du-terminal'
import { ProviderCallError, type ExecutionEvidence, type Usage } from '../providers/types'
import { normalizeClaudeUsage } from '../providers/claude'
import { cheminEcrit, erreurDuResultat } from '../providers/claude-evenements'
import { coutDuTourDepuisCumul } from '../providers/claude-session-cost'
import {
  codexExecutionEvidenceFromItem,
  codexStructuralFailure,
  type CodexExecItem
} from '../providers/codex'
import { attacherEvidenceALErreur } from '../providers/evidence-portee-par-erreur'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import { ModeleMuet, type SilenceDuModele } from '../attentes/relancer-modele'
import { lireRefus } from '../providers/registry'
import {
  extrairePreuveOutilAgy,
  GuetDeQuotaAgy,
  lireConversationIdAgy,
  lireLigneAgy,
  normaliserUsageAgy,
  type AgyResultat,
  type AgyUsageBrut
} from '../providers/agy'
import { isSameProcessIdentity } from '../app/process-identity'
import { separationEntreBlocsTexte } from '../../shared/collage-blocs-texte'
import { tourneEnFond } from '../../shared/garde-commande-longue'
import { estMurDeQuota } from '../../shared/reprise-quota'

/**
 * Un run est-il encore EN TRAIN de travailler ailleurs ?
 *
 * Les CLI sont lancés détachés : ils survivent à la mort de l'app et continuent d'écrire dans leur
 * journal. Au redémarrage, la reprise relançait le run sans jamais poser cette question — donc deux
 * agents pouvaient travailler en parallèle sur la même copie, en s'écrasant l'un l'autre. C'est le
 * risque le plus grave de la survie, et il se ferme ici.
 *
 * Le PID seul ne suffit pas : le système les recycle. On compare l'EMPREINTE du processus (heure de
 * démarrage + chemin), capturée au lancement — sinon un processus étranger ayant hérité du numéro
 * ferait croire que notre agent vit encore, et le travail ne reprendrait jamais.
 */

/** Empreinte d'un processus vivant, `undefined` s'il est absent, `null` si la sonde ne sait pas. */
export type ProcessIdentity = (pid: number) => string | null | undefined

export type AgentState =
  | 'vivant'
  | 'termine'
  | 'pid-recycle'
  /** Agent enregistré avant que son pid ne soit connu : on ne peut rien affirmer. */
  | 'inconnu'

export interface AgentVerdict {
  token: string
  state: AgentState
}

/** Verdict pour UN agent. Ne lance jamais : une sonde qui échoue vaut « on ne sait pas ». */
export function agentVerdict(
  agent: { token: string; pid?: number; identity?: string },
  identityOf: ProcessIdentity
): AgentVerdict {
  if (!agent.pid) return { token: agent.token, state: 'inconnu' }
  let current: string | null | undefined
  try {
    current = identityOf(agent.pid)
  } catch {
    return { token: agent.token, state: 'inconnu' } // sonde en échec : on n'invente pas un verdict
  }
  if (current === undefined) return { token: agent.token, state: 'termine' }
  if (current === null) return { token: agent.token, state: 'inconnu' }
  // Sans empreinte capturée au lancement, on ne peut pas distinguer notre agent d'un pid recyclé.
  // On penche vers « vivant » : relancer par-dessus un agent réel coûte plus cher qu'attendre.
  if (!agent.identity) return { token: agent.token, state: 'vivant' }
  return {
    token: agent.token,
    state: isSameProcessIdentity(agent.identity, current) ? 'vivant' : 'pid-recycle'
  }
}

export interface RunLiveness {
  /** Au moins un agent travaille encore : NE PAS relancer ce run. */
  working: boolean
  agents: AgentVerdict[]
}

/** Verdict pour un run entier. Un seul agent vivant suffit à interdire la relance. */
export function runLiveness(
  state: Pick<OrchestrationRunState, 'agents'>,
  identityOf: ProcessIdentity
): RunLiveness {
  const agents = (state.agents ?? []).map((agent) => agentVerdict(agent, identityOf))
  return { working: agents.some((agent) => agent.state === 'vivant'), agents }
}

/**
 * Ce qu'il faut faire d'un run retrouvé au démarrage.
 *
 * `rattacher` — un agent travaille encore : on se rebranche sur son journal, on ne relance RIEN.
 * `relancer`  — plus personne ne travaille : comportement historique, reprise sur l'acquis.
 * `ignorer`   — rien à reprendre.
 */
export type ResumeAction = 'rattacher' | 'relancer' | 'bloquer' | 'ignorer'

type ResumableRunView = Pick<OrchestrationRunState, 'agents' | 'phaseOutputs' | 'terminal'> & {
  usage?: { activeCalls: number }
}

/** Réservation persistée sans occurrence d'agent : son paiement est possible, sa relance ne l'est pas. */
function hasOrphanedActiveReservation(state: ResumableRunView): boolean {
  return (
    (state.usage?.activeCalls ?? 0) > 0 &&
    !(state.agents ?? []).some((agent) => agent.active !== false)
  )
}

/** Lit le reçu de sortie `.exit.json` d'un journal. Par défaut sur le disque ; une décision prise
 *  dans une boucle reçoit plutôt un relevé fait sans bloquer (`sonderJournauxDuRun`). */
type LectureSortie = (journalPath: string) => number | undefined

function hasCertifiedRelayExit(
  agent: { journalPath?: string } | undefined,
  exitCodeOf: LectureSortie = survivableExitCode
): boolean {
  return Boolean(agent?.journalPath && exitCodeOf(agent.journalPath) !== undefined)
}

function hasCertifiedFailedRelayExit(
  agent: { journalPath?: string; provider?: string } | undefined
): boolean {
  if (!agent?.journalPath) return false
  const exitCode = survivableExitCode(agent.journalPath)
  if (exitCode !== 0) return exitCode !== undefined
  // Un compte vide peut finir avec le code 0 : ce refus est écrit, l'appel n'a rien livré à protéger.
  return relireLeRefus(agent.provider, agent.journalPath) !== undefined
}

function hasCertifiedSuccessfulRelayExit(agent: { journalPath?: string } | undefined): boolean {
  return Boolean(agent?.journalPath && survivableExitCode(agent.journalPath) === 0)
}

/**
 * Le dernier agent du run a fini, preuve à l'appui : il ne lui reste que les contrôles et l'envoi,
 * qui ont leur propre file par projet. Un tel run n'a pas à attendre une place de reprise, que
 * d'autres gardent jusqu'à leur fin (des lots finis sont restés retenus plus de deux heures).
 * Au moindre doute (sortie non prouvée, refus de quota, étape restante, panel), il garde sa place.
 */
export function resteSeulementALivrer(
  state: Pick<OrchestrationRunState, 'agents' | 'executionQuote'>
): boolean {
  const derniereEtape = state.executionQuote?.phases.at(-1)
  const actifs = (state.agents ?? []).filter((agent) => agent.active === true)
  return (
    derniereEtape !== undefined &&
    actifs.length > 0 &&
    actifs.every(
      (agent) =>
        agent.phase === derniereEtape &&
        agent.fanOut !== true &&
        hasCertifiedSuccessfulRelayExit(agent) &&
        !hasCertifiedFailedRelayExit(agent)
    )
  )
}

function hasUncertainActiveAgent(
  state: Pick<OrchestrationRunState, 'agents'>,
  liveness: RunLiveness,
  exitCodeOf: LectureSortie = survivableExitCode
): boolean {
  return (state.agents ?? []).some(
    (agent, index) =>
      agent.active !== false &&
      liveness.agents[index]?.state === 'inconnu' &&
      !hasCertifiedRelayExit(agent, exitCodeOf)
  )
}

/**
 * Le processus a disparu mais aucun sidecar ne certifie comment il s'est terminé. Le classer en
 * échec puis le relancer pourrait rejouer un appel qui a réellement fini et déjà été facturé.
 */
function hasUnprovenEndedActiveAgent(
  state: Pick<OrchestrationRunState, 'agents'>,
  liveness: RunLiveness,
  exitCodeOf: LectureSortie = survivableExitCode
): boolean {
  return (state.agents ?? []).some(
    (agent, index) =>
      agent.active !== false &&
      (liveness.agents[index]?.state === 'termine' ||
        liveness.agents[index]?.state === 'pid-recycle') &&
      !hasCertifiedRelayExit(agent, exitCodeOf)
  )
}

/**
 * VERROU FANTÔME — le trou mesuré le 2026-09-06 sur `run-f668f46966fd-1`.
 *
 * Trois faits se cumulent : le processus est PROUVÉ mort (pid absent ou recyclé), sa sortie est
 * CERTIFIÉE réussie par le sidecar du relais, et son journal N'EXISTE PLUS. Le ménage des journaux
 * ne supprime que `.stdout.jsonl` / `.stderr.log` : le sidecar `.exit.json`, lui, survit.
 *
 * Aucune branche ne couvrait ce cumul. `settleCompletedDetachedPhase` ne peut plus lire le résultat,
 * donc l'appel n'est pas soldé ; le sidecar rend `hasUnprovenEndedActiveAgent` faux, donc la
 * terminalisation refusait de conclure. Le compteur `activeCalls` restait à 1 pour toujours — et
 * comme un appel actif exempte le checkpoint de toute péremption, le run mort était réélu PREMIER à
 * chaque démarrage, refusé par le contrôle de budget, et clos rouge. Six fois de suite.
 *
 * Ce n'est PAS une libération sur le doute : la mort du processus et la fin de l'appel sont toutes
 * deux prouvées. Ce qui est perdu, c'est le RÉSULTAT — définitivement, le fichier n'existe plus.
 * D'où la conclusion « interrompu » plutôt qu'une relance : rejouer la phase coûterait un appel que
 * l'utilisateur n'a pas demandé, et l'inventer serait un faux vert.
 *
 * Volontairement limité à une sortie certifiée ZÉRO. Un exit non nul est déjà couvert par le chemin
 * d'échec prouvé (`preparePersistedRunForRelaunch`), qui libère le verrou ET laisse le run reprendre :
 * l'étendre ici tuerait cette reprise légitime.
 */
function hasEndedActiveAgentWithLostJournal(
  state: Pick<OrchestrationRunState, 'agents'>,
  liveness: RunLiveness,
  journalExists: (path: string) => boolean = existsSync
): boolean {
  return (state.agents ?? []).some((agent, index) => {
    if (agent.active === false) return false
    const etat = liveness.agents[index]?.state
    if (etat !== 'termine' && etat !== 'pid-recycle') return false
    if (!hasCertifiedSuccessfulRelayExit(agent)) return false
    if (!agent.journalPath) return false
    try {
      return !journalExists(agent.journalPath)
    } catch {
      return false // sonde de disque en échec : on ne conclut pas à la perte du journal
    }
  })
}

/**
 * Depuis combien de temps le journal d'un agent n'a-t-il plus bougé ?
 *
 * `runLiveness` répond « ce processus EXISTE-t-il », ce qui n'est pas la même question que « cet
 * agent PRODUIT-il encore ». Un CLI bloqué sur un appel qui ne revient jamais garde son processus
 * vivant : le run est alors rattaché indéfiniment, aucune échéance ne le dépingle
 * (`deadlineAtMs` vit en mémoire dans l'ExecutionRuntime, et une reprise n'en arme aucune), et le
 * chat attend une réponse qui n'arrivera pas.
 *
 * Le journal est le seul témoin de production qu'on ait sur disque. `undefined` = on ne sait pas
 * (pas de journal, ou sonde en échec) — et on n'invente pas un verdict à partir d'une ignorance.
 */
function agentSilenceMs(
  agent: { journalPath?: string },
  nowMs: number,
  lastWriteMs: (path: string) => number | undefined
): number | undefined {
  if (!agent.journalPath) return undefined
  let ecritA: number | undefined
  try {
    ecritA = lastWriteMs(agent.journalPath)
  } catch {
    return undefined // sonde en échec : on ne sait pas, on ne conclut pas
  }
  if (ecritA === undefined) return undefined
  return Math.max(0, nowMs - ecritA)
}

/**
 * Seuil au-delà duquel un agent vivant mais muet cesse d'être crédité d'un travail en cours.
 *
 * Généreux À DESSEIN : un agent peut légitimement rester silencieux pendant un appel outil long.
 * Se tromper en déclarant « muet » un agent qui travaille coûte un message inexact ; l'inverse — ce
 * qu'on avait — coûte une attente sans fin.
 */
export const SILENCE_TOLERE_MS = REGLAGES_ATTENTES.repriseMuetteMs
/**
 * Même horizon pour une reprise dont aucune preuve de processus ou de sortie n'arrive. Ce sont des
 * sondes CONSÉCUTIVES SANS ÉCRITURE du journal : un silence, jamais une durée totale (voir
 * `waitUntilRunCanResume`).
 */
const MAX_REATTACH_PROBES = Math.ceil(SILENCE_TOLERE_MS / 1_000)

/**
 * Date de la dernière écriture des journaux des agents ACTIFS d'un run : le témoin de production que
 * `waitUntilRunCanResume` suit pour ne décompter que le silence. `undefined` = rien de mesurable
 * (pas de journal, sonde en échec), ce qui ne vaut jamais preuve de production.
 */
export function runJournalProgressMark(
  state: Pick<OrchestrationRunState, 'agents'> | null | undefined,
  lastWriteMs: (path: string) => number | undefined
): number | undefined {
  let derniere: number | undefined
  for (const agent of state?.agents ?? []) {
    if (agent.active === false || !agent.journalPath) continue
    let ecritA: number | undefined
    try {
      ecritA = lastWriteMs(agent.journalPath)
    } catch {
      continue // sonde en échec : on ne sait pas, on ne crédite rien
    }
    if (ecritA !== undefined && (derniere === undefined || ecritA > derniere)) derniere = ecritA
  }
  return derniere
}

/** Date de dernière écriture d'un journal, lue sans bloquer. `undefined` = absent ou illisible. */
export async function dateEcritureJournalAsync(path: string): Promise<number | undefined> {
  try {
    return (await statAsync(path)).mtimeMs
  } catch {
    return undefined
  }
}

function cheminsDesJournaux(
  state: Pick<OrchestrationRunState, 'agents'> | null | undefined
): string[] {
  const chemins = (state?.agents ?? []).map((agent) => agent.journalPath)
  return [...new Set(chemins.filter((chemin): chemin is string => Boolean(chemin)))]
}

/** Relève une valeur par journal EN PARALLÈLE et sans bloquer ; rend une lecture synchrone du relevé. */
async function relever(
  chemins: string[],
  lire: (path: string) => Promise<number | undefined>
): Promise<(path: string) => number | undefined> {
  const valeurs = new Map(
    await Promise.all(
      chemins.map(async (chemin) => [chemin, await lire(chemin).catch(() => undefined)] as const)
    )
  )
  return (path) => valeurs.get(path)
}

/**
 * Dates de dernière écriture des journaux d'un run, RELEVÉES SANS BLOQUER, à passer comme
 * `lastWriteMs` à une décision synchrone (`runJournalProgressMark`, `resumeActionFor`). Un chemin
 * absent du relevé rend `undefined`, c'est-à-dire « on ne sait pas » — jamais une preuve.
 */
export function releverDatesDesJournaux(
  state: Pick<OrchestrationRunState, 'agents'> | null | undefined,
  lireDate: (path: string) => Promise<number | undefined> = dateEcritureJournalAsync
): Promise<(path: string) => number | undefined> {
  return relever(cheminsDesJournaux(state), lireDate)
}

export interface SondeJournaux {
  lastWriteMs: (path: string) => number | undefined
  exitCodeOf: (path: string) => number | undefined
}

/**
 * LES FAITS DISQUE D'UN RUN RATTACHÉ, RELEVÉS SANS TENIR LA BOUCLE D'ÉVÉNEMENTS.
 *
 * `waitUntilRunCanResume` redemande chaque seconde l'action de reprise d'un run rattaché.
 * `resumeActionFor` lisait alors le disque en SYNCHRONE : la date du journal (`statSync`, via
 * `agentSilenceMs`) et le reçu `.exit.json` (`readFileSync`, via `hasCertifiedRelayExit`). Mesure
 * (`gels.jsonl`, 2026-10-11 15:23-15:24, disque D: à 261 % d'occupation) : 1,0 s, 3,6 s et 6,6 s de
 * fenêtre figée sur le `statSync` du journal, 2,3 s sur la lecture du reçu.
 *
 * Les deux lectures partent donc dans le pool de libuv AVANT la décision, qui reste synchrone et
 * inchangée : elle reçoit le relevé au lieu d'aller sur le disque.
 */
export async function sonderJournauxDuRun(
  state: Pick<OrchestrationRunState, 'agents'> | null | undefined,
  lireDate: (path: string) => Promise<number | undefined> = dateEcritureJournalAsync,
  lireSortie: (path: string) => Promise<number | undefined> = survivableExitCodeAsync
): Promise<SondeJournaux> {
  const chemins = cheminsDesJournaux(state)
  const [lastWriteMs, exitCodeOf] = await Promise.all([
    relever(chemins, lireDate),
    relever(chemins, lireSortie)
  ])
  return { lastWriteMs, exitCodeOf }
}

/**
 * Cet agent produit-il encore, pour de bon ?
 *
 * Distinct de `runLiveness` : un run peut être VIVANT (processus présent, donc à ne surtout pas
 * relancer par-dessus) et pourtant NE PLUS PRODUIRE. Les deux réponses commandent des choses
 * différentes — la première décide s'il faut relancer, la seconde ce qu'on a le droit de DIRE à
 * l'utilisateur.
 *
 * Ne rend jamais `false` sur une ignorance : sans journal lisible, on répond `true` (comportement
 * historique) plutôt que d'annoncer un arrêt qu'on n'a pas constaté.
 */
export function runIsProducing(
  state: Pick<OrchestrationRunState, 'agents'> | null | undefined,
  nowMs: number,
  lastWriteMs: (path: string) => number | undefined,
  seuilMs = SILENCE_TOLERE_MS
): boolean {
  const silences = (state?.agents ?? [])
    .filter((agent) => agent.active !== false)
    .map((agent) => agentSilenceMs(agent, nowMs, lastWriteMs))
  const mesures = silences.filter((silence): silence is number => silence !== undefined)
  if (!mesures.length) return true // rien de mesurable : on n'affirme pas un arrêt
  return mesures.some((silence) => silence < seuilMs)
}

function strandedTokenReservation(
  cap: number,
  used: number,
  startedCalls: number,
  strandedCalls: number,
  maxProviderCalls: number
): number {
  const available = Math.max(0, cap - used)
  let reservation = 0
  const firstStrandedIndex = Math.max(0, startedCalls - strandedCalls)
  for (let callIndex = firstStrandedIndex; callIndex < startedCalls; callIndex += 1) {
    const remainingCalls = Math.max(1, maxProviderCalls - callIndex)
    // Le compteur courant peut déjà contenir des appels réglés après le spawn orphelin. Utiliser le
    // cap complet comme numérateur reste donc une borne haute de sa réservation originelle.
    reservation += Math.ceil(cap / remainingCalls)
  }
  return Math.min(available, reservation)
}

export function resumeActionFor(
  state: ResumableRunView | null | undefined,
  identityOf: ProcessIdentity,
  nowMs = Date.now(),
  lastWriteMs?: (path: string) => number | undefined,
  exitCodeOf: LectureSortie = survivableExitCode
): ResumeAction {
  if (!state || state.terminal) return 'ignorer'
  if (hasOrphanedActiveReservation(state)) return 'bloquer'
  const liveness = runLiveness(state, identityOf)
  if (liveness.working) {
    if (lastWriteMs && !runIsProducing(state, nowMs, lastWriteMs)) return 'bloquer'
    return 'rattacher'
  }
  if (hasUncertainActiveAgent(state, liveness, exitCodeOf)) return 'rattacher'
  if (hasUnprovenEndedActiveAgent(state, liveness, exitCodeOf)) return 'bloquer'
  return 'relancer'
}

/**
 * Réconcilie sur disque un appel resté « actif » parce que le process main est mort avant son
 * règlement. On ne libère le compteur que si CHAQUE agent enregistré est prouvé terminé/recyclé et
 * qu'il y a assez d'identités terminales pour couvrir tous les appels actifs. Au moindre doute, le
 * snapshot reste inchangé et le superviseur refusera la reprise plutôt que de doubler un provider.
 */
export function preparePersistedRunForRelaunch(
  root: string,
  runId: string,
  identityOf: ProcessIdentity,
  nowMs = Date.now(),
  onRecoveredUsage?: (settlement: RecoveredDetachedUsageSettlement) => void
): OrchestrationRunState | null {
  const state = loadOrchestrationState(root, runId)
  if (!state?.usage || state.usage.activeCalls <= 0 || state.terminal) return state ?? null

  const liveness = runLiveness(state, identityOf)
  // Un événement terminal peut être déjà flushé alors que le CLI finit encore sa fermeture.
  // Tant que le PID et son empreinte prouvent que CET agent vit, ne consommons ni le journal ni
  // l'appel actif : le rattachement reste propriétaire du règlement.
  if (liveness.working || hasUncertainActiveAgent(state, liveness)) return state
  // PID disparu sans sidecar : le provider a pu finir et facturer avant le crash du main. Cette
  // ignorance ne devient jamais une autorisation de relance.
  if (hasUnprovenEndedActiveAgent(state, liveness)) {
    return terminalizeInterruptedPersistedRun(root, runId, identityOf, nowMs)
  }

  // Point d'entrée COMMUN à toutes les reprises (`relancer` immédiat ou après rattachement).
  // Un succès terminal du journal doit devenir un acquis avant que l'appel mort soit facturé comme
  // un échec. Le faire ici ferme les deux chemins sans dépendre du câblage de démarrage.
  const completed = settleCompletedDetachedPhase(root, runId, onRecoveredUsage)
  if (completed) return completed

  // Le règlement a échoué ET le journal a disparu : plus aucun règlement ne sera jamais possible.
  // Rendre l'état inchangé ici laissait le verrou en place à vie (cf. `hasEndedActiveAgentWithLostJournal`).
  // Placé APRÈS la tentative de règlement : un journal encore lisible gagne toujours.
  if (hasEndedActiveAgentWithLostJournal(state, liveness)) {
    return terminalizeInterruptedPersistedRun(root, runId, identityOf, nowMs)
  }

  // Seule une sortie NON-ZERO certifiee, ou un refus de quota ecrit, autorise un retry : exit=0 signifie
  // que le provider a pu reussir et facturer, meme si son resultat est devenu illisible. Les checkpoints courants lient
  // chaque compteur actif a l'occurrence agent par reservationId : l'ordre du tableau, le fan-out
  // et un ancien echec ne peuvent donc jamais liberer le mauvais appel.
  const activeReservationIds = state.usage.activeReservationIds
  let failureIsProven = false
  let discardedSuccessfulFanOut = false
  let failedAgentTokens = new Set<string>()
  if (activeReservationIds) {
    const agents = state.agents ?? []
    const activeAgents = agents.filter((agent) => agent.active === true)
    const matchedAgents = activeReservationIds.flatMap((reservationId) =>
      agents.filter((agent) => agent.reservationId === reservationId)
    )
    failureIsProven =
      activeReservationIds.length === state.usage.activeCalls &&
      activeAgents.length === activeReservationIds.length &&
      matchedAgents.length === activeReservationIds.length &&
      activeReservationIds.every((reservationId) => {
        const matches = agents.filter((agent) => agent.reservationId === reservationId)
        if (matches.length !== 1 || matches[0].active !== true) return false
        const failed = hasCertifiedFailedRelayExit(matches[0])
        const completedFanOutWithoutAggregator =
          matches[0].fanOut === true && hasCertifiedSuccessfulRelayExit(matches[0])
        if (completedFanOutWithoutAggregator) discardedSuccessfulFanOut = true
        return failed || completedFanOutWithoutAggregator
      })
    if (failureIsProven) failedAgentTokens = new Set(matchedAgents.map((agent) => agent.token))
  } else {
    // Compatibilite prudente avec les checkpoints anterieurs a l'identite de reservation : aucune
    // inference d'ordre. Il faut exactement autant d'occurrences non reglees que d'appels actifs.
    const paidAgentTokens = new Set(
      state.phaseOutputs.flatMap((output) => (output.agentToken ? [output.agentToken] : []))
    )
    const unsettledAgents = (state.agents ?? []).filter(
      // Sans UUID, seule une occurrence explicitement encore active peut justifier le compteur.
      // Un agent historique inactif avec exit!=0 ne prouve rien sur l'appel actif sans provenance.
      (agent) => agent.active === true && !paidAgentTokens.has(agent.token)
    )
    failureIsProven =
      unsettledAgents.length === state.usage.activeCalls &&
      unsettledAgents.every((agent) => {
        const completedFanOutWithoutAggregator =
          agent.fanOut === true && hasCertifiedSuccessfulRelayExit(agent)
        if (completedFanOutWithoutAggregator) discardedSuccessfulFanOut = true
        return hasCertifiedFailedRelayExit(agent) || completedFanOutWithoutAggregator
      })
    if (failureIsProven) failedAgentTokens = new Set(unsettledAgents.map((agent) => agent.token))
  }
  if (!failureIsProven) return state

  const strandedCalls = state.usage.activeCalls
  const limits = state.executionQuote?.limits
  const totalReservation = limits
    ? strandedTokenReservation(
        limits.maxTotalTokens,
        state.usage.totalTokens,
        state.usage.startedCalls,
        strandedCalls,
        limits.maxProviderCalls
      )
    : 0
  const freshReservation = limits
    ? strandedTokenReservation(
        limits.maxFreshTokens,
        state.usage.freshTokens,
        state.usage.startedCalls,
        strandedCalls,
        limits.maxProviderCalls
      )
    : 0
  const reconciled: OrchestrationRunState = {
    ...state,
    agents: state.agents?.map((agent) => {
      if (!failedAgentTokens.has(agent.token)) return agent
      return { ...agent, reservationId: undefined, active: false }
    }),
    usage: {
      ...state.usage,
      failedCalls: state.usage.failedCalls + strandedCalls,
      activeCalls: 0,
      activeReservationIds: [],
      totalTokens: state.usage.totalTokens + totalReservation,
      freshTokens: state.usage.freshTokens + freshReservation,
      unpricedCalls: state.usage.unpricedCalls + strandedCalls,
      unmeteredCalls: state.usage.unmeteredCalls + strandedCalls,
      tokenCoverage: 'partial',
      stoppedReason: discardedSuccessfulFanOut
        ? `${strandedCalls} membre(s) fan-out termine(s) sans agregateur apres crash — phase a rejouer`
        : `${strandedCalls} appel(s) provider termine(s) sans reglement apres crash`
    },
    updatedAt: nowMs
  }
  saveOrchestrationState(root, reconciled)
  return reconciled
}

const INTERRUPTED_WITHOUT_EXIT_REASON =
  'PID provider disparu sans preuve de sortie — relance automatique interdite'
const INTERRUPTED_STALE_HEARTBEAT_REASON =
  'PID provider vivant mais journal expire — processus arrete et relance automatique interdite'
const INTERRUPTED_ORPHANED_RESERVATION_REASON =
  'Reservation provider active sans agent identifiable — soldee sans relance automatique'
const INTERRUPTED_LOST_JOURNAL_REASON =
  'Sortie provider certifiee mais journal supprime — resultat irrecuperable, phase a redemander'

export interface InterruptedTerminalizationProbes {
  lastWriteMs?: (path: string) => number | undefined
  terminatePid?: (pid: number) => boolean
  /** Le journal d'un agent est-il encore sur le disque ? Injecte pour tester sans toucher au disque. */
  journalExists?: (path: string) => boolean
}

/**
 * Rend terminal un appel orphelin sans inventer son résultat ni le rejouer. La réservation est
 * soldée à sa borne haute : l'absence de métriques n'est jamais comptée comme une consommation nulle.
 */
export function terminalizeInterruptedPersistedRun(
  root: string,
  runId: string,
  identityOf: ProcessIdentity,
  nowMs = Date.now(),
  allowUnknown = false,
  probes: InterruptedTerminalizationProbes = {}
): OrchestrationRunState | null {
  const state = loadOrchestrationState(root, runId)
  if (!state || state.terminal || !state.usage || state.usage.activeCalls <= 0) return state ?? null

  const liveness = runLiveness(state, identityOf)
  const orphanedReservation = hasOrphanedActiveReservation(state)
  const staleLive =
    liveness.working &&
    Boolean(probes.lastWriteMs) &&
    !runIsProducing(state, nowMs, probes.lastWriteMs!)
  if (!orphanedReservation && liveness.working && !staleLive) return state
  if (staleLive) {
    const livePids = (state.agents ?? [])
      .filter(
        (agent, index) => agent.active !== false && liveness.agents[index]?.state === 'vivant'
      )
      .map((agent) => agent.pid)
      .filter((pid): pid is number => typeof pid === 'number')
    if (
      livePids.length === 0 ||
      !probes.terminatePid ||
      !livePids.every((pid) => probes.terminatePid!(pid))
    ) {
      return state
    }
  }
  if (!allowUnknown && hasUncertainActiveAgent(state, liveness)) return state
  const journalPerdu = hasEndedActiveAgentWithLostJournal(state, liveness, probes.journalExists)
  const interruptible =
    orphanedReservation ||
    staleLive ||
    hasUnprovenEndedActiveAgent(state, liveness) ||
    journalPerdu ||
    (allowUnknown && hasUncertainActiveAgent(state, liveness))
  if (!interruptible) return state

  const strandedCalls = state.usage.activeCalls
  const limits = state.executionQuote?.limits
  const totalReservation = limits
    ? strandedTokenReservation(
        limits.maxTotalTokens,
        state.usage.totalTokens,
        state.usage.startedCalls,
        strandedCalls,
        limits.maxProviderCalls
      )
    : 0
  const freshReservation = limits
    ? strandedTokenReservation(
        limits.maxFreshTokens,
        state.usage.freshTokens,
        state.usage.startedCalls,
        strandedCalls,
        limits.maxProviderCalls
      )
    : 0
  // UNE SEULE fois : le verdict et la trace de budget lisaient la meme cascade en double, et une
  // branche ajoutee a l'une seulement faisait dire a l'autre le CONTRAIRE du fait constate
  // (« PID disparu sans preuve de sortie » sur un run dont la sortie etait justement certifiee).
  const raisonInterruption = orphanedReservation
    ? INTERRUPTED_ORPHANED_RESERVATION_REASON
    : staleLive
      ? INTERRUPTED_STALE_HEARTBEAT_REASON
      : journalPerdu
        ? INTERRUPTED_LOST_JOURNAL_REASON
        : INTERRUPTED_WITHOUT_EXIT_REASON
  const terminal: OrchestrationRunState = {
    ...state,
    terminal: {
      status: 'interrupted',
      reason: raisonInterruption,
      decidedAt: nowMs
    },
    agents: state.agents?.map((agent) =>
      agent.active === true ? { ...agent, active: false, reservationId: undefined } : agent
    ),
    usage: {
      ...state.usage,
      failedCalls: state.usage.failedCalls + strandedCalls,
      activeCalls: 0,
      activeReservationIds: [],
      totalTokens: state.usage.totalTokens + totalReservation,
      freshTokens: state.usage.freshTokens + freshReservation,
      unpricedCalls: state.usage.unpricedCalls + strandedCalls,
      unmeteredCalls: state.usage.unmeteredCalls + strandedCalls,
      tokenCoverage: 'partial',
      stoppedReason: raisonInterruption
    },
    updatedAt: nowMs
  }
  saveOrchestrationState(root, terminal)
  return terminal
}

export interface DetachedProviderSuccess {
  text: string
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
  }
  costUsd?: number
  sessionId?: string
  executionEvidence?: ExecutionEvidence[]
}

function nonNegativeTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function safeCounterSum(...values: number[]): number | undefined {
  return nonNegativeTokenCount(values.reduce((sum, value) => sum + value, 0))
}

export interface RecoveredDetachedUsageSettlement {
  conversationId: string
  callId: string
  phase: OrchestrationRunState['phaseOutputs'][number]['phase']
  provider: string
  /** Modèle de l'agent, quand le checkpoint le porte — jamais deviné. */
  model?: string
  costUsd?: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
}

/**
 * Relit le résultat terminal d'un CLI Claude survivable.
 *
 * Cette lecture reste volontairement stricte : sans événement result explicitement réussi,
 * résultat texte et métriques, on ne fabrique aucun acquis et le chemin de reprise prudent demeure.
 */
function journalLines(journalPath: string): string[] | undefined {
  try {
    return readFileSync(journalPath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return undefined
  }
}

function jsonRecord(line: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(line)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

const MODELE_DU_CLI = '<synthetic>'

function champObjet(
  source: Record<string, unknown> | undefined,
  nom: string
): Record<string, unknown> | undefined {
  const valeur = source?.[nom]
  return valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : undefined
}

// Parité stricte avec le parser live de ClaudeProvider : le CLI peut émettre plusieurs blocs
// assistant avant son event `result`. C'est notamment là que vivent les commandes Autowin
// `<cmd>…</cmd>`. Ne relire que `result` les supprimait après un redémarrage, puis le tour était
// clôturé comme une simple réponse sans jamais exécuter l'action demandée.
function detachedClaudeText(lines: string[], sansTexteDuCli = false): string {
  return (
    lines
      .map(jsonRecord)
      .filter((event): event is Record<string, unknown> => event?.type === 'assistant')
      .flatMap((event) => {
        const message = champObjet(event, 'message')
        // Le CLI signe ainsi son propre texte d'erreur : le refus n'est pas une phrase de la réponse.
        if (sansTexteDuCli && message?.model === MODELE_DU_CLI) return []
        return Array.isArray(message?.content) ? message.content : []
      })
      .flatMap((rawPart) => {
        if (!rawPart || typeof rawPart !== 'object' || Array.isArray(rawPart)) return []
        const part = rawPart as Record<string, unknown>
        return part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
      })
      /*
       * MÊME SÉPARATEUR QUE LE DIRECT (`providers/claude.ts`, `separationEntreBlocsTexte`). Un simple
       * `join('')` recollait « …le pilotage.Contrôle à 0. » là où le direct avait affiché
       * « …le pilotage.\n\nContrôle à 0. » : le préfixe déjà diffusé ne préfixait plus le texte
       * récupéré, et `consumeStreamedPrefix` jetait TOUT le bloc. Mesuré le 2026-10-16 (
       * tour 9296f09c-6986-41f9-8b6d-f4c2b2a9c2bc) : la galerie html-render du tour 3, payée, n'a
       * jamais atteint le fil après le redémarrage.
       */
      .reduce(
        (accumule, morceau) => accumule + separationEntreBlocsTexte(accumule, morceau) + morceau,
        ''
      )
  )
}

function detachedClaudeSuccess(
  lines: string[],
  includeAssistantText = false
): DetachedProviderSuccess | undefined {
  const executionEvidence = detachedClaudeEvidence(lines)
  const assistantText = detachedClaudeText(lines)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const event = jsonRecord(lines[index])
    if (!event) continue
    if (event.type !== 'result') continue
    if (
      event.subtype !== 'success' ||
      event.is_error !== false ||
      typeof event.result !== 'string' ||
      !event.result.trim()
    ) {
      return undefined
    }
    const rawUsage =
      event.usage && typeof event.usage === 'object' && !Array.isArray(event.usage)
        ? (event.usage as Record<string, unknown>)
        : undefined
    if (!rawUsage) return undefined
    const hasReportedCost = Object.prototype.hasOwnProperty.call(event, 'total_cost_usd')
    /*
     * MEME CUMUL QU'A LA SOURCE : `total_cost_usd` porte le total de la session CLI, pas le cout de
     * ce tour-la. Une reprise de journal doit donc de-cumuler comme le fait l'adaptateur, sinon
     * elle reinjecte un cumul dans les journaux de cout (cf. `providers/claude-session-cost.ts`).
     */
    const coutDuTour =
      typeof event.total_cost_usd === 'number'
        ? coutDuTourDepuisCumul(
            typeof event.session_id === 'string' ? event.session_id : undefined,
            event.total_cost_usd
          )
        : event.total_cost_usd
    const usage = normalizeClaudeUsage(rawUsage, coutDuTour, hasReportedCost)
    if (!usage) return undefined
    return {
      text: (includeAssistantText ? assistantText : '') || event.result.trim(),
      usage: {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens ?? 0
      },
      ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
      ...(typeof event.session_id === 'string' ? { sessionId: event.session_id } : {}),
      ...(executionEvidence.length > 0 ? { executionEvidence } : {})
    }
  }
  return undefined
}

function detachedClaudeEvidence(lines: string[]): ExecutionEvidence[] {
  const evidence: ExecutionEvidence[] = []
  const pendingTools = new Map<
    string,
    {
      name: string
      command: string
      filePath: string
      enFond: boolean
      writtenLineFingerprints: string[]
    }
  >()
  // fix-ok: après un redémarrage, le flux des outils a disparu : sans `run_in_background` ni les tests
  // lus ici, la garde de preuve voyait un tour sans test. `run-reattach.test.ts` rejoue un vrai journal.
  // Le dossier de l'appel n'est plus en mémoire non plus : le CLI l'écrit dans son `init`.
  let dossierDuTour: string | undefined
  for (const line of lines) {
    const event = jsonRecord(line)
    if (!event) continue
    if (event.type === 'system' && event.subtype === 'init' && typeof event.cwd === 'string')
      dossierDuTour = event.cwd
    const message =
      event.message && typeof event.message === 'object' && !Array.isArray(event.message)
        ? (event.message as Record<string, unknown>)
        : undefined
    const content = Array.isArray(message?.content) ? message.content : []
    if (event.type === 'assistant') {
      for (const rawPart of content) {
        if (!rawPart || typeof rawPart !== 'object' || Array.isArray(rawPart)) continue
        const part = rawPart as Record<string, unknown>
        if (
          part.type !== 'tool_use' ||
          typeof part.id !== 'string' ||
          typeof part.name !== 'string'
        ) {
          continue
        }
        const input =
          part.input && typeof part.input === 'object' && !Array.isArray(part.input)
            ? (part.input as Record<string, unknown>)
            : undefined
        const filePath = String(input?.file_path ?? '')
        pendingTools.set(part.id, {
          name: part.name,
          command: String(input?.command ?? filePath),
          filePath,
          enFond: tourneEnFond(part.name, input),
          writtenLineFingerprints: claudeWrittenLineFingerprints(input)
        })
      }
      continue
    }
    if (event.type !== 'user') continue
    for (const rawPart of content) {
      if (!rawPart || typeof rawPart !== 'object' || Array.isArray(rawPart)) continue
      const part = rawPart as Record<string, unknown>
      if (part.type !== 'tool_result' || typeof part.tool_use_id !== 'string') continue
      const appel = pendingTools.get(part.tool_use_id)
      if (!appel) continue
      pendingTools.delete(part.tool_use_id)
      const ecrit = cheminEcrit(
        appel.filePath,
        content.length === 1 ? event.tool_use_result : undefined
      )
      const call = ecrit === appel.filePath ? appel : { ...appel, filePath: ecrit, command: ecrit }
      const outputEntier = claudeToolResultText(part.content)
      const output = outputEntier.slice(-20_000)
      evidence.push({
        ...(call.name === 'Bash'
          ? testsDeLAppelShell(
              call.command,
              {
                codeDeSortie: codeDeSortieDuResultatClaude(part.is_error === true, outputEntier),
                sortie: outputEntier
              },
              { enFond: call.enFond, ...(dossierDuTour === undefined ? {} : { dossierDuTour }) }
            )
          : {}),
        type: call.name,
        kind: claudeToolEvidenceKind(call.name, call.command),
        status: part.is_error === true ? 'failed' : 'completed',
        ok: part.is_error !== true,
        summary: `${call.name} ${call.command}`.trim(),
        ...(call.filePath
          ? {
              path: call.filePath,
              paths: [call.filePath],
              ...(call.writtenLineFingerprints.length > 0
                ? { writtenLineFingerprints: call.writtenLineFingerprints }
                : {})
            }
          : call.command
            ? { command: call.command }
            : {}),
        ...(output ? { stdout: output } : {})
      })
    }
  }
  return evidence
}

function successfulRelayExit(journalPath: string): boolean {
  return survivableExitCode(journalPath) === 0
}

/** Ce que Codex a dit et fait, dans l'ordre de sa sortie. */
function detachedCodexItems(lines: string[]): {
  messages: string[]
  executionEvidence: ExecutionEvidence[]
} {
  const messages: string[] = []
  const executionEvidence: ExecutionEvidence[] = []
  for (const line of lines) {
    const event = jsonRecord(line)
    if (event?.type !== 'item.completed') continue
    const item = champObjet(event, 'item')
    if (item?.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
      messages.push(item.text.trim())
    } else if (item?.type && item.type !== 'reasoning') {
      executionEvidence.push(...codexExecutionEvidenceFromItem(item as CodexExecItem))
    }
  }
  return { messages, executionEvidence }
}

function detachedCodexSuccess(lines: string[]): DetachedProviderSuccess | undefined {
  const { messages, executionEvidence } = detachedCodexItems(lines)
  const text = messages.at(-1)
  let usage: DetachedProviderSuccess['usage']
  for (const line of lines) {
    const event = jsonRecord(line)
    if (!event) continue
    if (event.type === 'turn.completed') {
      const hasUsage = Object.prototype.hasOwnProperty.call(event, 'usage')
      const raw =
        event.usage && typeof event.usage === 'object' && !Array.isArray(event.usage)
          ? (event.usage as Record<string, unknown>)
          : undefined
      if (!raw) {
        if (hasUsage) return undefined
        continue
      }
      const hasInput = Object.prototype.hasOwnProperty.call(raw, 'input_tokens')
      const hasOutput = Object.prototype.hasOwnProperty.call(raw, 'output_tokens')
      const hasCache = Object.prototype.hasOwnProperty.call(raw, 'cached_input_tokens')
      const inputTokens = hasInput ? nonNegativeTokenCount(raw.input_tokens) : undefined
      const outputTokens = hasOutput ? nonNegativeTokenCount(raw.output_tokens) : undefined
      const cacheReadTokens = hasCache ? nonNegativeTokenCount(raw.cached_input_tokens) : undefined
      if (
        (hasInput && inputTokens === undefined) ||
        (hasOutput && outputTokens === undefined) ||
        (hasCache && cacheReadTokens === undefined)
      ) {
        return undefined
      }
      // Codex peut omettre une partie de l'usage. On ne fabrique aucun zéro : l'appel devient
      // entièrement non mesuré. Une valeur PRÉSENTE mais invalide reste, elle, une preuve corrompue.
      if (!hasInput || !hasOutput || !hasCache) {
        usage = undefined
        continue
      }
      if (
        inputTokens === undefined ||
        outputTokens === undefined ||
        cacheReadTokens === undefined ||
        cacheReadTokens > inputTokens
      ) {
        return undefined
      }
      usage = { inputTokens, outputTokens, cacheReadTokens }
    }
  }
  return text
    ? {
        text,
        ...(usage ? { usage } : {}),
        ...(executionEvidence.length > 0 ? { executionEvidence } : {})
      }
    : undefined
}

function kimiTextFromJournalEvent(event: Record<string, unknown>): string {
  if (typeof event.delta === 'string') return event.delta
  if (typeof event.text === 'string') return event.text
  if (typeof event.message === 'string') return event.message
  if (!event.message || typeof event.message !== 'object' || Array.isArray(event.message)) return ''
  const content = (event.message as Record<string, unknown>).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (!part || typeof part !== 'object' || Array.isArray(part)) return ''
      return typeof (part as Record<string, unknown>).text === 'string'
        ? String((part as Record<string, unknown>).text)
        : ''
    })
    .join('')
}

function detachedKimiSuccess(lines: string[]): DetachedProviderSuccess | undefined {
  const text = lines
    .map(jsonRecord)
    .filter((event): event is Record<string, unknown> => Boolean(event))
    .map(kimiTextFromJournalEvent)
    .join('')
    .trim()
  return text ? { text } : undefined
}

function detachedGeminiSuccess(lines: string[]): DetachedProviderSuccess | undefined {
  const text = lines.join('\n').trim()
  return text ? { text } : undefined
}

interface SortieAgy {
  texte: string
  resultat?: AgyResultat
  /** Le quota épuisé sur lequel l'appel s'est arrêté, rendu en erreur ou écrit comme une réponse. */
  refus?: string
  usage?: Usage
  sessionId?: string
  executionEvidence: ExecutionEvidence[]
}

/** Relit la sortie `stream-json` d'un CLI `agy` détaché, avec les mêmes lectures qu'en direct. */
function relireAgy(lines: string[]): SortieAgy {
  let texte = ''
  let texteFinish = ''
  let conversationId: string | undefined
  let derniereEtapeUsage: AgyUsageBrut | undefined
  let resultat: AgyResultat | undefined
  const executionEvidence: ExecutionEvidence[] = []
  const guetDeQuota = new GuetDeQuotaAgy()
  for (const line of lines) {
    if (!conversationId) conversationId = lireConversationIdAgy(line)
    const extrait = extrairePreuveOutilAgy(line)
    if (extrait) executionEvidence.push(extrait.preuve)
    const parsed = lireLigneAgy(line)
    texte += guetDeQuota.rendre(parsed)
    if (guetDeQuota.retenir(parsed)) continue
    if (parsed.kind === 'texte') {
      texte += parsed.texte
      if (parsed.usage) derniereEtapeUsage = parsed.usage
    } else if (parsed.kind === 'raisonnement') {
      if (parsed.usage) derniereEtapeUsage = parsed.usage
    } else if (parsed.kind === 'etape_usage') {
      derniereEtapeUsage = parsed.usage
    } else if (parsed.kind === 'finish_texte') {
      texteFinish = parsed.texte
    } else if (parsed.kind === 'resultat') {
      resultat = parsed.resultat
    }
  }
  const enErreur = resultat?.status && resultat.status !== 'SUCCESS' ? resultat.error : undefined
  const refus =
    resultat && (guetDeQuota.refus(resultat) ?? (estMurDeQuota(enErreur) ? enErreur : undefined))
  return {
    texte: refus ? texte : resultat?.response || texte || texteFinish,
    resultat,
    refus,
    usage: normaliserUsageAgy(resultat?.usage, derniereEtapeUsage),
    sessionId: resultat?.conversation_id || conversationId || undefined,
    executionEvidence
  }
}

/** Exige un `result` réussi, comme en direct. */
function detachedAgySuccess(lines: string[]): DetachedProviderSuccess | undefined {
  const { texte, resultat, refus, usage, sessionId, executionEvidence } = relireAgy(lines)
  if (!resultat || refus || !texte.trim()) return undefined
  if (resultat.status && resultat.status !== 'SUCCESS') return undefined
  return {
    text: texte,
    ...(usage
      ? {
          usage: {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens ?? 0
          }
        }
      : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(executionEvidence.length > 0 ? { executionEvidence } : {})
  }
}

export function recoverDetachedProviderResult(
  provider: string,
  journalPath: string,
  options?: { includeAssistantText?: boolean }
): DetachedProviderSuccess | undefined {
  if (!successfulRelayExit(journalPath)) return undefined
  const lines = journalLines(journalPath)
  if (!lines) return undefined
  if (provider === 'claude')
    return detachedClaudeSuccess(lines, options?.includeAssistantText === true)
  if (provider === 'codex') return detachedCodexSuccess(lines)
  if (provider === 'agy') return detachedAgySuccess(lines)
  if (provider === 'gemini') return detachedGeminiSuccess(lines)
  if (provider === 'kimi') return detachedKimiSuccess(lines)
  return undefined
}

/** Un appel fini sur un quota épuisé : l'erreur qu'il aurait levée en direct, et le texte déjà écrit. */
export interface DetachedQuotaRefusal {
  erreur: Error
  texte: string
  finiA: number
}

interface RefusRelu {
  lines: string[]
  /** L'événement `result` de Claude, le message d'erreur de Codex, ou la sortie d'agy. */
  claude?: Record<string, unknown>
  codex?: string
  agy?: SortieAgy
  modele?: string
}

/** Le dernier événement d'un de ces types. Lu depuis la fin : la sortie d'un long appel pèse des Mo. */
function dernierEvenement(
  lines: string[],
  ...types: string[]
): Record<string, unknown> | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const event = jsonRecord(lines[index])
    if (event && types.includes(String(event.type))) return event
  }
  return undefined
}

/** Le modèle qui a servi l'appel, sinon celui que le CLI annonce en s'ouvrant. */
function modeleServiParClaude(lines: string[]): string | undefined {
  let modele: string | undefined
  for (const line of lines) {
    const event = jsonRecord(line)
    const lu =
      event?.type === 'assistant'
        ? champObjet(event, 'message')?.model
        : event?.type === 'system' && event.subtype === 'init'
          ? event.model
          : undefined
    if (typeof lu === 'string' && lu !== MODELE_DU_CLI) modele = lu
  }
  return modele
}

/** Le dernier `result` de Claude, s'il est en erreur sur un quota. */
function refusDeClaude(lines: string[]): Omit<RefusRelu, 'lines'> | undefined {
  const claude = dernierEvenement(lines, 'result')
  if (claude?.is_error !== true) return undefined
  const modele = modeleServiParClaude(lines)
  return lireRefus(claude.result, modele) ? { claude, modele } : undefined
}

/** L'erreur qui ferme le tour de Codex ; une erreur passagère suivie d'un tour fini n'en est pas une. */
function refusDeCodex(lines: string[]): Omit<RefusRelu, 'lines'> | undefined {
  const fin = dernierEvenement(lines, 'turn.completed', 'turn.failed', 'error')
  const codex = fin?.type === 'turn.failed' ? champObjet(fin, 'error')?.message : fin?.message
  return typeof codex === 'string' && lireRefus(codex, undefined) ? { codex } : undefined
}

function refusDAgy(lines: string[]): Omit<RefusRelu, 'lines'> | undefined {
  const agy = relireAgy(lines)
  return agy.refus ? { agy } : undefined
}

/**
 * LE REFUS D'UN COMPTE VIDE dans la sortie d'un CLI qui a fini sans l'app.
 *
 * Seul le message terminal EN ERREUR compte : une réponse réussie qui cite « You've hit your limit » n'a
 * rien refusé. agy fait exception, il écrit son refus comme une réponse (`GuetDeQuotaAgy`). Codes 0 et 1 seulement, ceux d'un CLI qui a fini de lui-même ; tout autre code est un arrêt
 * ou une panne, même si un refus traîne dans la sortie.
 */
function relireLeRefus(provider: string | undefined, journalPath: string): RefusRelu | undefined {
  const exitCode = survivableExitCode(journalPath)
  if (exitCode !== 0 && exitCode !== 1) return undefined
  const lines = journalLines(journalPath)
  if (!lines) return undefined
  const refus =
    provider === 'claude'
      ? refusDeClaude(lines)
      : provider === 'codex'
        ? refusDeCodex(lines)
        : provider === 'agy'
          ? refusDAgy(lines)
          : undefined
  return refus && { lines, ...refus }
}

/** Quand le CLI a fini : la date de son reçu, que rien ne réécrit ensuite. */
function finDuCli(journalPath: string): number {
  try {
    return statSync(survivableExitPath(journalPath)).mtimeMs
  } catch {
    return Date.now()
  }
}

/** Rend ce refus avec le coût et les gestes de l'appel, ou rien si l'appel n'a pas fini sur un quota. */
export function recoverDetachedQuotaRefusal(
  provider: string,
  journalPath: string
): DetachedQuotaRefusal | undefined {
  const refus = relireLeRefus(provider, journalPath)
  if (!refus) return undefined
  const { lines, claude, codex, agy, modele } = refus
  const finiA = finDuCli(journalPath)
  if (claude) {
    const { session_id: session, total_cost_usd: cumul } = claude
    // Même retrait du cumul de session qu'en direct, sinon ce tour paierait aussi les précédents.
    const cout =
      typeof cumul === 'number'
        ? coutDuTourDepuisCumul(typeof session === 'string' ? session : undefined, cumul)
        : cumul
    const usage = normalizeClaudeUsage(claude.usage, cout, cumul !== undefined)
    const erreur = erreurDuResultat(claude, usage, modele, undefined, {})
    attacherEvidenceALErreur(erreur, detachedClaudeEvidence(lines))
    return { erreur, texte: detachedClaudeText(lines, true), finiA }
  }
  if (agy) {
    const erreur = new ProviderCallError(`agy : ${agy.refus}`, {
      retryable: false,
      usage: agy.usage
    })
    attacherEvidenceALErreur(erreur, agy.executionEvidence)
    return { erreur, texte: agy.texte, finiA }
  }
  const { messages, executionEvidence } = detachedCodexItems(lines)
  const erreur = codexStructuralFailure(new Error(`codex exec échec\n${codex}`))
  attacherEvidenceALErreur(erreur, executionEvidence)
  return { erreur, texte: messages.join('\n\n'), finiA }
}

/** Ce qu'un appel devenu muet pendant l'absence de l'app avait écrit, fait et coûté, et sa session. */
export function recoverDetachedSilence(
  provider: string,
  journalPath: string,
  silence: SilenceDuModele
): ModeleMuet {
  const lines = journalLines(journalPath) ?? []
  if (provider === 'agy') {
    const { texte, executionEvidence: preuves, usage } = relireAgy(lines)
    const session = lines.map(lireConversationIdAgy).find(Boolean)
    return new ModeleMuet({ provider, silence, session, texte, usage, preuves })
  }
  if (provider === 'codex') {
    const { messages, executionEvidence: preuves } = detachedCodexItems(lines)
    const session = dernierEvenement(lines, 'thread.started')?.thread_id
    return new ModeleMuet({
      provider,
      silence,
      session: typeof session === 'string' ? session : undefined,
      texte: messages.at(-1),
      preuves
    })
  }
  if (provider !== 'claude') return new ModeleMuet({ provider, silence })
  const session = dernierEvenement(lines, 'system')?.session_id
  return new ModeleMuet({
    provider,
    silence,
    session: typeof session === 'string' ? session : undefined,
    texte: detachedClaudeText(lines, true),
    modele: modeleServiParClaude(lines),
    preuves: detachedClaudeEvidence(lines)
  })
}

function detachedSingleAgent(state: OrchestrationRunState): {
  agent: NonNullable<OrchestrationRunState['agents']>[number]
  phase: OrchestrationRunState['phaseOutputs'][number]['phase']
} | null {
  const agents = state.agents ?? []
  const declaredActive = agents.filter((agent) => agent.active === true)
  if (declaredActive.length > 0) {
    if (declaredActive.length !== 1) return null
    const agent = declaredActive[0]
    if (!agent.journalPath || !agent.phase || agent.fanOut !== false) return null
    return { agent, phase: agent.phase }
  }

  // Fenêtre étroite : le processus a rendu son résultat puis annoncé sa sortie, mais la boucle main
  // n'a pas encore persisté `phaseOutputs`. L'occurrence de CLI single en excès désigne ce résultat.
  const paidTokens = new Set(
    state.phaseOutputs.flatMap((output) => (output.agentToken ? [output.agentToken] : []))
  )
  const candidates: Array<{
    agent: NonNullable<OrchestrationRunState['agents']>[number]
    phase: OrchestrationRunState['phaseOutputs'][number]['phase']
  }> = []
  for (const agent of agents) {
    if (
      agent.phase &&
      agent.fanOut === false &&
      agent.journalPath &&
      !paidTokens.has(agent.token)
    ) {
      candidates.push({ agent, phase: agent.phase })
    }
  }
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) return null

  // Un ancien checkpoint sans attribution ne permet pas de savoir quelle occurrence du graphe a
  // réellement produit le journal. Déduire la phase depuis le devis pourrait solder la mauvaise
  // branche : on refuse donc le règlement et laisse le chemin prudent de reprise prendre la main.
  return null
}

/**
 * Règle le cas exact « main Electron mort, CLI détaché terminé avec succès ».
 *
 * Un seul appel actif et un seul journal sont exigés : agréger un fan-out après crash demanderait
 * de rejouer son agrégateur et ne peut pas être déduit honnêtement ici. Si ces preuves manquent, le
 * comportement conservateur historique (appel classé échoué puis relancé) reste inchangé.
 */
export function settleCompletedDetachedPhase(
  root: string,
  runId: string,
  onRecoveredUsage?: (settlement: RecoveredDetachedUsageSettlement) => void
): OrchestrationRunState | null {
  const state = loadOrchestrationState(root, runId)
  if (!state?.usage || state.usage.activeCalls !== 1) return null
  const attribution = detachedSingleAgent(state)
  if (!attribution?.agent.journalPath || !attribution.agent.provider) return null
  if (
    state.usage.activeReservationIds &&
    (state.usage.activeReservationIds.length !== 1 ||
      attribution.agent.reservationId !== state.usage.activeReservationIds[0])
  ) {
    return null
  }
  const { phase } = attribution
  const success = recoverDetachedProviderResult(
    attribution.agent.provider,
    attribution.agent.journalPath
  )
  if (!success) return null

  const prior = state.usage
  const measured = success.usage
  const limits = state.executionQuote?.limits
  const totalReservation =
    !measured && limits
      ? strandedTokenReservation(
          limits.maxTotalTokens,
          prior.totalTokens,
          prior.startedCalls,
          1,
          limits.maxProviderCalls
        )
      : 0
  const freshReservation =
    !measured && limits
      ? strandedTokenReservation(
          limits.maxFreshTokens,
          prior.freshTokens,
          prior.startedCalls,
          1,
          limits.maxProviderCalls
        )
      : 0
  const completedCalls = safeCounterSum(prior.completedCalls, 1)
  const inputTokens = safeCounterSum(prior.inputTokens, measured?.inputTokens ?? 0)
  const outputTokens = safeCounterSum(prior.outputTokens, measured?.outputTokens ?? 0)
  const cacheReadTokens = safeCounterSum(prior.cacheReadTokens, measured?.cacheReadTokens ?? 0)
  const totalTokens = safeCounterSum(
    prior.totalTokens,
    measured ? measured.inputTokens + measured.outputTokens : totalReservation
  )
  const freshTokens = safeCounterSum(
    prior.freshTokens,
    measured
      ? measured.inputTokens - measured.cacheReadTokens + measured.outputTokens
      : freshReservation
  )
  const unpricedCalls = safeCounterSum(prior.unpricedCalls, success.costUsd === undefined ? 1 : 0)
  const unmeteredCalls = safeCounterSum(prior.unmeteredCalls, measured ? 0 : 1)
  if (
    completedCalls === undefined ||
    inputTokens === undefined ||
    outputTokens === undefined ||
    cacheReadTokens === undefined ||
    totalTokens === undefined ||
    freshTokens === undefined ||
    unpricedCalls === undefined ||
    unmeteredCalls === undefined
  ) {
    return null
  }
  let knownCostUsd = prior.knownCostUsd
  if (success.costUsd !== undefined) {
    const priorCost = prior.knownCostUsd ?? 0
    const accumulatedCost = priorCost + success.costUsd
    if (!Number.isFinite(accumulatedCost) || accumulatedCost < 0) return null
    if (success.costUsd > 0 && accumulatedCost <= priorCost) return null
    knownCostUsd = accumulatedCost
  }
  const settled: OrchestrationRunState = {
    ...state,
    phaseOutputs: [
      ...state.phaseOutputs,
      {
        phase,
        text: success.text,
        agentToken: attribution.agent.token,
        ...(phase === 'build' && success.sessionId
          ? {
              session: {
                id: success.sessionId,
                provider: attribution.agent.provider,
                ...(attribution.agent.model ? { model: attribution.agent.model } : {})
              }
            }
          : {}),
        ...(success.executionEvidence?.length
          ? { executionEvidence: success.executionEvidence }
          : {})
      }
    ],
    agents: state.agents?.map((agent) => {
      if (agent.token !== attribution.agent.token) return agent
      return { ...agent, reservationId: undefined, active: false }
    }),
    usage: {
      ...prior,
      completedCalls,
      activeCalls: 0,
      activeReservationIds: [],
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalTokens,
      freshTokens,
      knownCostUsd,
      unpricedCalls,
      unmeteredCalls,
      tokenCoverage: unmeteredCalls > 0 ? 'partial' : 'complete'
    },
    updatedAt: Date.now()
  }
  if (state.conversationId && onRecoveredUsage) {
    // Publier AVANT le checkpoint : si le process retombe ici, le même règlement sera rejoué avec
    // le même callId et la comptabilité le dédupliquera. Sauver d'abord créerait une perte durable.
    onRecoveredUsage({
      conversationId: state.conversationId,
      callId: `detached:${runId}:${attribution.agent.token}`,
      phase,
      provider: attribution.agent.provider,
      // Le modèle vient du checkpoint de l'agent : sans lui la dépense réglée après coup est
      // écrite « sans modèle » et sort de tout arbitrage (78 lignes, 131,69 $ au 2026-09-16).
      ...(attribution.agent.model ? { model: attribution.agent.model } : {}),
      ...(success.costUsd === undefined ? {} : { costUsd: success.costUsd }),
      inputTokens: inputTokens - (prior.inputTokens ?? 0),
      outputTokens: outputTokens - (prior.outputTokens ?? 0),
      cacheReadTokens: cacheReadTokens - (prior.cacheReadTokens ?? 0)
    })
  }
  saveOrchestrationState(root, settled)
  return settled
}

function pauseBeforeLivenessProbe(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1_000)
    timer.unref?.()
  })
}

/**
 * Attend qu'un agent détaché se termine puis rend immédiatement la prochaine action. Sans cette
 * surveillance, une app rouverte pendant que le CLI vit encore reste bloquée jusqu'au redémarrage
 * suivant : elle s'est « rattachée » une fois, mais personne ne reprend la suite du workflow.
 *
 * Le plafond `maxRattacherProbes` compte les sondes depuis la DERNIÈRE avancée de
 * `readProgressMark` (la date d'écriture du journal), pas depuis le début de l'attente. Sans cela,
 * une étape de construction de plus de dix minutes était lâchée en plein travail : le 2026-10-09
 * Run-9d787439fb32-1 et son doublon ont été déclarés « interrompus » à l'expiration
 * alors que leurs journaux avançaient encore vingt minutes plus tard, et plus personne ne
 * reprenait leur résultat. Sans témoin (`readProgressMark` absent ou muet), le plafond reste
 * absolu, comme avant.
 */
export async function waitUntilRunCanResume(
  // Les deux sondes peuvent être asynchrones : c'est ce qui permet de relever le disque sans figer
  // la fenêtre à chaque seconde (voir `sonderJournauxDuRun`).
  readAction: () => ResumeAction | Promise<ResumeAction>,
  pause: () => Promise<void> = pauseBeforeLivenessProbe,
  maxRattacherProbes = MAX_REATTACH_PROBES,
  readProgressMark?: () => number | undefined | Promise<number | undefined>
): Promise<Exclude<ResumeAction, 'rattacher'>> {
  if (!Number.isSafeInteger(maxRattacherProbes) || maxRattacherProbes < 1) {
    throw new Error('nombre maximal de sondes invalide')
  }
  let probes = 0
  let derniereEcriture: number | undefined
  for (;;) {
    const action = await readAction()
    if (action !== 'rattacher') return action
    const ecritA = await readProgressMark?.()
    if (ecritA !== undefined) {
      // Le journal a bougé depuis la sonde précédente : l'agent produit, le silence repart de zéro.
      // La première mesure n'est qu'un point de départ, elle ne prouve encore aucune avancée.
      if (derniereEcriture !== undefined && ecritA > derniereEcriture) probes = 0
      if (derniereEcriture === undefined || ecritA > derniereEcriture) derniereEcriture = ecritA
    }
    // Expirer l'ATTENTE ne vaut jamais preuve de mort : on rend `ignorer`, donc aucun provider
    // n'est relancé. L'appel actif reste dans son checkpoint et le démarrage publie un échec durable.
    if (probes >= maxRattacherProbes) return 'ignorer'
    await pause()
    probes += 1
  }
}
