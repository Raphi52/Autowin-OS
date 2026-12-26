import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { rangsEffacesParLeReset, type ChatTurnEvent } from '../../shared/chat-turn'
import type { TerminalDuTour } from './chat-turn-arret'
import { closingTurnDelivery } from '../runs/turn-closing'
import { ligneDePropositionGrow } from './proposition-grow'
import { appendTurnEvent, readTurnJournal, type TurnJournalEvent } from '../runs/turn-journal'
import {
  closingJournalEvents,
  journalDuPiloteRegroupe,
  promptCallJournalEvents,
  type PromptJournalMemory
} from '../runs/turn-journal-enrich'
import { collerTexteParle } from './coller-texte-parle'
import { estUnFluxDeBloc } from '../commands/montrer-bloc-command'
import { FLUX_LECTURE_RETENUE } from '../../shared/lecture-retenue'
import { BilanDuPilote, signalerIncident } from './pilot-incidents'
import {
  conserverArtefact,
  preuveDuTerminal,
  resultatAvecPieces,
  sansPiecesDeReprise
} from './pilot-fichiers'
import {
  actionsAvantReprise,
  noterLigne,
  type DepensesDuPilote,
  type TraceDuPilote
} from './pilot-activite'
import type { DirectChatRecovery, RunPilotChatDeps } from './run-pilot-chat'

/** Un appel repris réémet son compte rendu et les commandes restées sans
 * résultat. Seul le dernier lien du journal identifie cet essai. Un nouvel
 * appel, même à la même itération, repart avec ses propres identifiants. */
class Rejeu {
  private readonly gestes = new Map<string, string>()
  private appel?: number

  constructor(avant: readonly TurnJournalEvent[], reprise: DirectChatRecovery) {
    for (let i = avant.length - 1; i >= 0; i--) {
      const ligne = avant[i]
      if (ligne.kind !== 'provider-journal') continue
      if (ligne.token === reprise.call.token && ligne.iteration === reprise.providerCall.iteration)
        this.retenir(avant.slice(i + 1), reprise.providerCall.iteration)
      break
    }
  }

  private retenir(lignes: TurnJournalEvent[], iteration: number): void {
    for (const ligne of lignes) {
      if (
        ligne.kind === 'prompt-call' &&
        ligne.status === 'completed' &&
        ligne.iteration === iteration
      )
        this.appel = iteration
      if (
        (ligne.kind === 'command' || ligne.kind === 'result') &&
        typeof ligne.actionId === 'string' &&
        typeof ligne.name === 'string'
      )
        this.gestes.set(`${ligne.kind}:${ligne.actionId}`, ligne.name)
    }
  }

  dejaEmis(event: PilotEvent): boolean {
    if (
      event.kind === 'prompt-call' &&
      event.status === 'completed' &&
      this.appel !== undefined &&
      event.iteration === this.appel
    ) {
      this.appel = undefined
      return true
    }
    if (!event.actionId || !event.name) return false
    const cle = `${event.kind}:${event.actionId}`
    return this.gestes.get(cle) === event.name && this.gestes.delete(cle)
  }
}

/** Chaque tour a un seul écrivain, y compris pour le lien de reprise et les fins
 * sur exception. Les erreurs de conservation obligatoires remontent à l'appelant. */
export class JournalDuTour {
  readonly avant: TurnJournalEvent[]
  private rejeu?: Rejeu
  private readonly memoire: PromptJournalMemory = {}
  private readonly rafales = journalDuPiloteRegroupe((ligne) => this.noter(ligne))

  constructor(
    private readonly racine: string,
    private readonly fil: string | undefined,
    private readonly tour: string,
    reprise?: DirectChatRecovery
  ) {
    this.avant = reprise && fil ? readTurnJournal(racine, fil, tour) : []
    if (reprise) this.rejeu = new Rejeu(this.avant, reprise)
    for (const ligne of this.avant) {
      if (typeof ligne.text !== 'string') continue
      if (ligne.kind === 'user') this.memoire.userText = ligne.text
      if (ligne.kind === 'prompt-system') this.memoire.system = ligne.text
    }
  }

  ecrire(ligne: TurnJournalEvent): void {
    if (ligne.kind === 'provider-journal') {
      this.vider()
      this.rejeu = undefined
    }
    if (this.fil) appendTurnEvent(this.racine, this.fil, this.tour, ligne)
  }

  dejaEmis(event: PilotEvent): boolean {
    return this.rejeu?.dejaEmis(event) ?? false
  }

  /** Une panne d'observation n'annule pas une action déjà exécutée. */
  noter(ligne: TurnJournalEvent): void {
    try {
      this.ecrire(ligne)
    } catch (erreur) {
      console.warn('[journal du tour] écriture impossible', ligne.kind, erreur)
    }
  }

  recevoir(event: PilotEvent, decodage: boolean): void {
    if (!this.fil || decodage) return
    // Seuls les événements sans projection durable alimentent les rafales.
    // Un changement de genre vide la pensée avant l'écriture du geste suivant.
    const at = event.at ?? Date.now()
    this.rafales.recevoir(event, at)
    if (event.kind === 'prompt-call' && event.prompt) {
      for (const ligne of promptCallJournalEvents(event, this.memoire, at)) this.noter(ligne)
    }
  }

  vider(): void {
    this.rafales.vider()
  }
}

/** Ce que le fil montre du tour, réduit à ce qu'il faut pour savoir quel texte un retrait efface. */
type Passage =
  | { kind: 'text'; streamId?: string; text: string; iteration?: number; horsReponse: boolean }
  | { kind: 'geste'; actionId?: string }

export class ParoleDuPilote {
  private passages: Passage[] = []
  private readonly spoken: string[] = []
  private readonly etiquettesAction: string[] = []
  private completedText = ''
  usage?: PilotEvent['usage']

  /** `repris` : le texte déjà affiché d'un appel repris, et le flux qui le porte dans le fil. */
  constructor(repris: string, fluxRepris?: string) {
    if (repris)
      this.passages.push({
        kind: 'text',
        text: repris,
        iteration: -1,
        horsReponse: false,
        ...(fluxRepris === undefined ? {} : { streamId: fluxRepris })
      })
  }

  /**
   * Le texte ENCORE affiché, retraits compris : c'est à lui que la clôture se compare. Une version
   * retirée qui y resterait ferait republier toute la réponse qui l'a remplacée.
   */
  get streamedSpoken(): string {
    let texte = ''
    let iteration: number | undefined = -1
    for (const passage of this.passages) {
      if (passage.kind !== 'text' || passage.horsReponse) continue
      // Deux itérations d'un même tour sont deux MESSAGES : les coller bout à bout soudait la
      // fin de l'un au début de l'autre (« …du balayage.```html-render »), ce qui sortait le
      // bloc mis en forme en texte brut. Cf. coller-texte-parle.ts pour le défaut mesuré.
      texte = collerTexteParle(texte, passage.text, iteration === passage.iteration)
      iteration = passage.iteration
    }
    return texte
  }

  private ajouterTexte(event: PilotEvent, text: string): void {
    const dernier = this.passages.at(-1)
    if (
      dernier?.kind === 'text' &&
      dernier.streamId === event.streamId &&
      dernier.iteration === event.iteration
    ) {
      dernier.text += text
      return
    }
    this.passages.push({
      kind: 'text',
      text,
      // Les pages et la ligne de compréhension n'appartiennent pas au texte de clôture.
      horsReponse: estUnFluxDeBloc(event.streamId) || event.streamId === FLUX_LECTURE_RETENUE,
      ...(event.streamId === undefined ? {} : { streamId: event.streamId }),
      ...(event.iteration === undefined ? {} : { iteration: event.iteration })
    })
  }

  /** Une commande réémise garde sa place dans le fil : elle n'y ouvre pas un second geste. */
  private ajouterGeste(actionId: string | undefined): void {
    if (actionId && this.passages.some((p) => p.kind === 'geste' && p.actionId === actionId)) return
    this.passages.push({ kind: 'geste', ...(actionId === undefined ? {} : { actionId }) })
  }

  recevoir(pilotEvent: PilotEvent): void {
    if (pilotEvent.kind === 'delta' && pilotEvent.text)
      this.ajouterTexte(pilotEvent, pilotEvent.text)
    if (pilotEvent.kind === 'stream-reset' && pilotEvent.streamId) {
      const effaces = new Set(
        rangsEffacesParLeReset(this.passages, {
          streamId: pilotEvent.streamId,
          ...(pilotEvent.conclusionSeule ? { conclusionSeule: true as const } : {})
        })
      )
      this.passages = this.passages.filter((_passage, rang) => !effaces.has(rang))
    }
    if (pilotEvent.kind === 'command' || pilotEvent.kind === 'artifact')
      this.ajouterGeste(pilotEvent.actionId)
    if (pilotEvent.kind === 'think' && pilotEvent.text) {
      this.spoken.push(pilotEvent.text)
    }
    if (pilotEvent.kind === 'command' && pilotEvent.name)
      this.etiquettesAction.push(`[a exécuté ${pilotEvent.name}]`)
    if (pilotEvent.kind === 'done') {
      this.usage = pilotEvent.usage
      this.completedText = pilotEvent.text?.trim() ?? ''
    }
  }

  get extrait(): string {
    return (
      this.streamedSpoken ||
      this.spoken.join('\n') ||
      this.etiquettesAction.join('\n')
    ).slice(0, 600)
  }

  get texte(): string {
    // Les étiquettes ne précèdent jamais une réponse rédigée.
    return (
      this.completedText ||
      this.streamedSpoken.trim() ||
      this.spoken.join('\n').trim() ||
      this.etiquettesAction.join('\n').trim()
    )
  }
}

function texteDurable(pilotEvent: PilotEvent): ChatTurnEvent | undefined {
  const heure = pilotEvent.at === undefined ? {} : { at: pilotEvent.at }
  if (pilotEvent.kind === 'delta' && pilotEvent.text && pilotEvent.streamId)
    return {
      kind: 'delta',
      streamId: pilotEvent.streamId,
      text: pilotEvent.text,
      ...heure
    }
  else if (pilotEvent.kind === 'stream-reset' && pilotEvent.streamId)
    return {
      kind: 'stream-reset',
      streamId: pilotEvent.streamId,
      // Une relance ne retire que la conclusion — le fil enregistré aussi, et il garde ce
      // qu'elle retire, replié (`remplacee`).
      ...(pilotEvent.conclusionSeule ? { conclusionSeule: true as const } : {}),
      ...(pilotEvent.remplacee ? { remplacee: true as const } : {})
    }
  else if (pilotEvent.kind === 'think' && pilotEvent.text)
    return {
      kind: 'delta',
      streamId: `fallback:${pilotEvent.iteration ?? 0}`,
      text: pilotEvent.text,
      ...heure
    }
  return undefined
}

export function evenementDurable(
  pilotEvent: PilotEvent,
  traceActionIndex: number
): ChatTurnEvent | undefined {
  const heure = pilotEvent.at === undefined ? {} : { at: pilotEvent.at }
  if (pilotEvent.kind === 'command' && pilotEvent.name)
    return {
      kind: 'command',
      actionId: pilotEvent.actionId ?? `${pilotEvent.iteration ?? 0}:${traceActionIndex}`,
      name: pilotEvent.name,
      args: pilotEvent.args,
      ...heure,
      // Le lien de reprise vers l'action echouee que celle-ci retente. Sans cette recopie il
      // serait jete ICI, a la frontiere de persistance, comme le cout l'a deja ete.
      ...(pilotEvent.repriseProbableDe ? { repriseProbableDe: pilotEvent.repriseProbableDe } : {})
    }
  else if (pilotEvent.kind === 'result' && pilotEvent.name)
    return resultatAvecPieces(
      pilotEvent,
      `${pilotEvent.iteration ?? 0}:${Math.max(0, traceActionIndex - 1)}`
    )
  if (pilotEvent.kind === 'artifact' && pilotEvent.artifact)
    return { kind: 'artifact', artifact: pilotEvent.artifact }
  return preuveDuTerminal(pilotEvent) ?? texteDurable(pilotEvent)
}

export interface MemoireDuPilote {
  recevoir(event: PilotEvent): { pilotEvent: PilotEvent; versLeDecodage: boolean }
  vider(): void
  readonly raisonnement: string
}

export interface SuiviDuPilote {
  conversationId?: string
  turnId: string
  turnStartedAtMs: number
  derniereDemande?: string
  journal: JournalDuTour
  memoire: MemoireDuPilote
  trace: TraceDuPilote
  depenses: DepensesDuPilote
  parole: ParoleDuPilote
  actif(): boolean
  appliquer(event: ChatTurnEvent): void
}

interface Destination extends SuiviDuPilote {
  incidents: Pick<RunPilotChatDeps, 'activeChatTurns' | 'notifyWatchdogWorkflowIncident'>
  diffuser(event: PilotEvent, decodage?: boolean): void
  signeDeVie(event: PilotEvent): number
  /** Un outil commence ou finit, en direct : jamais un geste rejoué d'un appel repris. */
  noterGeste(event: PilotEvent): void
  relancer(event: PilotEvent): void
}

/** Le réducteur du fil précède toujours le direct. Les détails d'outil restent
 * dans la trace et les pièces de reprise dans le journal. */
export class EvenementsDuPilote {
  private readonly lignes: string[]
  private sessionId?: string
  private termine = false
  private annulation?: PilotEvent
  readonly bilan = new BilanDuPilote()

  constructor(private readonly cible: Destination) {
    this.lignes = actionsAvantReprise(cible.journal.avant)
    for (const event of cible.journal.avant)
      if (event.kind === 'prompt-call' && typeof event.sessionId === 'string')
        this.sessionId = event.sessionId
  }

  private publier(delta: Extract<ChatTurnEvent, { kind: 'delta' }>): void {
    const { appliquer, diffuser, journal } = this.cible
    appliquer(delta)
    journal.noter({ ...delta })
    diffuser(delta)
  }

  private conclure(event: PilotEvent): void {
    const { turnId, derniereDemande, parole, memoire, appliquer, journal, trace, turnStartedAtMs } =
      this.cible
    const livraison = closingTurnDelivery(turnId, event.text, parole.streamedSpoken)
    if (livraison) this.publier(livraison)
    const proposition = ligneDePropositionGrow(event.outcome, derniereDemande)
    if (proposition) this.publier({ kind: 'delta', streamId: `${turnId}:grow`, text: proposition })
    memoire.vider()
    if (this.lignes.length) appliquer({ kind: 'actions-log', lines: this.lignes })
    appliquer({ kind: 'reasoning-duration', ms: performance.now() - turnStartedAtMs })
    const raisonnement = memoire.raisonnement
    trace.conclure(raisonnement, event.outcome)
    for (const ligne of closingJournalEvents(
      {
        reasoning: raisonnement,
        usage: event.usage ? { ...event.usage } : undefined,
        outcome: event.outcome
      },
      Date.now()
    ))
      journal.noter(ligne)
    this.enregistrer({ kind: 'done', sessionId: this.sessionId })
    this.termine = true
  }

  private enregistrer(event: ChatTurnEvent): void {
    this.cible.appliquer(sansPiecesDeReprise(event))
    this.cible.journal.noter({ ...event })
  }

  get annulationSignalee(): boolean {
    return !!this.annulation
  }

  /** Une coupure du superviseur et le bouton Stop donnent le même signal
   * au pilote. Seule l'issue de l'appel permet de les distinguer. */
  interrompre(terminal: TerminalDuTour, messageOuvert: boolean): void {
    if (this.termine) return
    const { memoire, journal, actif, appliquer } = this.cible
    try {
      memoire.vider()
    } finally {
      journal.vider()
    }
    if (messageOuvert && actif()) appliquer(terminal)
    journal.noter({ ...terminal })
    this.termine = true
    if (this.annulation) {
      this.cible.trace.recevoir(this.annulation)
      this.cible.diffuser(
        terminal.kind === 'failed'
          ? { kind: 'error', text: terminal.error, at: this.annulation.at }
          : this.annulation
      )
    }
  }

  private appliquerDurable(event: PilotEvent): void {
    const { actif, trace } = this.cible
    if (!actif()) return
    if (event.kind === 'done') return this.conclure(event)
    const durable = evenementDurable(event, trace.traceActionIndex)
    if (durable) this.enregistrer(durable)
  }

  private observer(event: PilotEvent): void {
    const { parole, trace, depenses } = this.cible
    parole.recevoir(event)
    if (event.kind === 'provider-status' && event.text) {
      noterLigne(this.lignes, event.text, event.data)
      trace.geste(event)
    }
    if (event.kind === 'prompt-call') {
      if (event.sessionId) this.sessionId = event.sessionId
      depenses.surAppel(event)
    }
  }

  readonly recevoir = (entree: PilotEvent): void => {
    const {
      conversationId,
      turnId,
      signeDeVie,
      noterGeste,
      incidents,
      relancer,
      memoire,
      journal,
      trace,
      diffuser
    } = this.cible
    const maintenant = signeDeVie(entree)
    const event = conserverArtefact(
      entree.at === undefined ? { ...entree, at: maintenant } : entree,
      conversationId,
      turnId
    )
    if (
      (this.termine || this.annulation) &&
      (event.kind === 'done' || event.kind === 'cancellation')
    )
      return
    if (journal.dejaEmis(event)) {
      // Garder le modèle servi et le bilan de l'appel, sans renvoyer les
      // anciennes cartes au fil ni refaire les notifications d'incident.
      this.observer(event)
      this.bilan.recevoir(event)
      return
    }
    signalerIncident(event, conversationId, incidents)
    noterGeste(event)
    if (event.kind === 'taches-de-fond') return relancer(event)
    const { pilotEvent, versLeDecodage } = memoire.recevoir(event)
    this.observer(pilotEvent)
    journal.recevoir(pilotEvent, versLeDecodage)
    if (pilotEvent.kind === 'cancellation') {
      this.annulation = pilotEvent
      return
    }
    this.appliquerDurable(pilotEvent)
    this.bilan.recevoir(pilotEvent)
    trace.recevoir(pilotEvent)
    diffuser(pilotEvent, versLeDecodage)
  }
}
