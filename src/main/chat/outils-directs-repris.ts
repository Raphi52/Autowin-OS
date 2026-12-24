/**
 * LES OUTILS DIRECTS D'UN TOUR DE CHAT SURVIVENT AU REDÉMARRAGE DE L'APP.
 *
 * Le CLI d'un tour est lancé détaché : il continue seul quand l'app redémarre. Son serveur d'outils,
 * lui, vit dans l'app. Il rouvrait à un port tiré au hasard et avec un jeton neuf, donc l'adresse que
 * le CLI connaît restait morte : « ECONNREFUSED », puis « not connected » jusqu'à la fin du tour.
 *
 * L'adresse est donc rangée à côté de la sortie de l'appel, et le serveur rouvert dessus à la reprise.
 * Le CLI Claude s'y reconnecte seul, même après « not connected » (mesuré sur la 2.1.355).
 */
import { appelsNatifsDuTour } from '../agent-pilot/appels-natifs'
import { commandesDuTour } from '../agent-pilot/commandes-du-tour'
import { etatInitialDuTour } from '../agent-pilot/etat-du-tour'
import type { PilotEvent } from '../agent-pilot/evenements'
import type { AppCommandBus } from '../commands/commands'
import type { RecoverableChatProviderCall } from '../runs/chat-provider-recovery'
import { appendTurnEvent, readTurnJournal } from '../runs/turn-journal'
import { demarrerServeurOutilsNoeudSkill } from '../skills/skill-node-mcp'
import type { ChatTurnEvent } from '../../shared/chat-turn'
import { adresseRangee } from './adresse-outils-directs'
import { ouvrirOutilsNatifsDuChat } from './chat-mcp'
import { evenementDurable } from './pilot-evenements'
import { conserverArtefact, sansPiecesDeReprise } from './pilot-fichiers'

/** Le premier numéro libre : une carte du fil au même numéro remplacerait celle d'avant la coupure. */
function prochainAppelNatif(
  evenements: readonly { kind: string; actionId?: unknown }[],
  iteration: number
): number {
  const debut = `natif:${iteration}:`
  return evenements.reduce((suivant, { kind, actionId }) => {
    if (kind !== 'command' || typeof actionId !== 'string' || !actionId.startsWith(debut))
      return suivant
    return Math.max(suivant, Number(actionId.slice(debut.length)) + 1)
  }, 0)
}

/**
 * Rouvre le serveur d'outils d'un appel repris, à la même adresse, et rend sa fermeture.
 *
 * Un appel s'affiche et se journalise comme en direct (`appelsNatifsDuTour`) : la suite du tour, rejouée
 * à la sortie du CLI, relit ce journal. Une panne ne casse jamais la reprise : le CLI reste alors sans
 * outils, comme avant, et le motif est au journal de l'app.
 */
export async function rouvrirOutilsDirects(
  call: Pick<
    RecoverableChatProviderCall,
    'conversationId' | 'turnId' | 'provider' | 'journalPath' | 'iteration' | 'bindingFige'
  >,
  deps: {
    bus: Pick<AppCommandBus, 'catalog' | 'exec'>
    racineJournaux: string
    signal: AbortSignal
    /** L'app est-elle prête à exécuter ? Le serveur rouvre avant, l'appel attend. */
    pret: () => Promise<void>
    appliquer: (evenement: ChatTurnEvent) => void
    versLeFil: (evenement: PilotEvent) => void
  }
): Promise<(() => Promise<void>) | undefined> {
  const adresse = await adresseRangee(call.journalPath)
  if (!adresse) return undefined
  const { conversationId, turnId, provider, iteration } = call
  const catalogue = deps.bus.catalog()
  const etat = etatInitialDuTour({
    resumeSessionId: undefined,
    compteAuDepart: undefined,
    blocsDuTour: [],
    maxIter: 1,
    conversationId,
    snapshot: {}
  })
  etat.iterationNatif = iteration
  etat.appelNatifIndex = prochainAppelNatif(
    readTurnJournal(deps.racineJournaux, conversationId, turnId),
    iteration
  )
  const emit = (brut: PilotEvent): void => {
    const evenement = conserverArtefact({ ...brut, at: Date.now() }, conversationId, turnId)
    const durable = evenementDurable(evenement, 0)
    if (durable) {
      deps.appliquer(sansPiecesDeReprise(durable))
      appendTurnEvent(deps.racineJournaux, conversationId, turnId, { ...durable })
    }
    const enDirect = { ...evenement }
    delete enDirect.attachments
    deps.versLeFil(enDirect)
  }
  const { execCommandTolerante } = commandesDuTour({
    bus: deps.bus,
    conversationId,
    bindingOverride: call.bindingFige,
    turnId,
    signal: deps.signal
  })
  const { executerAppelNatif } = appelsNatifsDuTour({
    etat,
    catalogue,
    conversationId,
    provider,
    signal: deps.signal,
    emit,
    execCommandTolerante
  })
  const issue = await ouvrirOutilsNatifsDuChat({
    provider,
    catalogue,
    exec: async (nom, args) => {
      await deps.pret()
      return executerAppelNatif(nom, args)
    },
    demarrer: (lanceur, options) =>
      demarrerServeurOutilsNoeudSkill(lanceur, { ...options, ...adresse })
  })
  if ('servis' in issue) return issue.servis.arreter
  console.warn(`[outils directs] non rouverts pour le tour ${turnId} : ${issue.repli}`)
  return undefined
}
