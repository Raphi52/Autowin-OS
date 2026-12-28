import { emitToLiveWindows } from '../app/renderer-emit'
import { BrowserWindow } from 'electron'
import {
  issueDeCloture,
  issueDuResultat,
  annoncerLaFinDuTour,
  type RunPilotChat,
  type ObservateurFinDeTour
} from '../chat/run-pilot-chat'
import type { IssueDuTour } from '../../shared/plan-de-lots'
import type { ChatTurnEvent } from '../../shared/chat-turn'
import { appendTurnEvent, readTurnJournal, isTurnFinished } from '../runs/turn-journal'
import {
  type RecoverableChatProviderCall,
  waitForRecoverableChatProviderExit,
  recoverCompletedChatProviderCall,
  reglagesDeReprise,
  streamedPrefixForProviderCall,
  tourCoupeParLeQuota,
  tourCoupeParLeSilence,
  recollerLaRelance,
  listRecoverableChatProviderCallsAsync
} from '../runs/chat-provider-recovery'
import { relayerAppelChatRepris } from '../runs/relais-appel-repris'
import { arreterLeRelaisDuJournal } from '../runs/arret-du-relais'
import { finirLAppelRepris } from '../runs/silence-d-un-repris'
import { survivableExitCodeAsync } from '../runs/stdout-journal'
import type { SilenceDuModele } from '../attentes/relancer-modele'
import { reprendreCopieALaDemande } from '../copies/copie-a-la-demande-app'
import { rouvrirOutilsDirects } from '../chat/outils-directs-repris'
import { nommerPiecesJointes } from '../chat/chat-turn-messages'
import { piecesJointesPourLeModele } from '../chat/pieces-jointes-durables'
import { rendreUltrathinkTape } from '../chat/ultrathink-du-tour'
import { originesDesOrientations } from '../../shared/orientations-en-cours'
import type { SuiviDesPlans } from './chat-boites'
import type { DossierDuTourDuChat } from './chat-dossier-du-tour'
import type { ContexteIpcChat } from '../index'

/**
 * LES APPELS DE CHAT QUI ONT SURVÉCU AU PROCESSUS PRINCIPAL : réservés, attendus jusqu’à leur
 * preuve de sortie, puis repris dans leur fil.
 *
 * Appelé par `registerChatIpc` (src/main/ipc/chat.ts), à sa place dans l’ordre du démarrage.
 * L’état du démarrage arrive par `ctx` : les `let` d’index.ts s’y lisent par accesseur (`ctx.x`)
 * pour rester vivants.
 * Ce que construit un autre module du chat arrive par `deps`.
 */

/** Ce que `reprendreLesAppelsDuChat` reçoit de `registerChatIpc`, construit avant ou à côté de lui. */
export interface DependancesRepriseDesAppels {
  suiviDesPlans: SuiviDesPlans
  tourCompteDesReception: RunPilotChat
  observateurDesPlans: ObservateurFinDeTour
  ouvrirLaCopieEnPleinTour: DossierDuTourDuChat['ouvrirLaCopieEnPleinTour']
}

/**
 * La reprise des appels de chat au démarrage. Rend la fin de l'inventaire non bloquant : le démarrage
 * ne l'attend pas, un essai l'attend avant d'effacer les journaux qu'il lit encore (sous Windows, un
 * fichier lu pendant l'effacement reste en suspens et son dossier refuse de partir).
 */
export function reprendreLesAppelsDuChat(
  ctx: ContexteIpcChat,
  deps: DependancesRepriseDesAppels
): Promise<void> {
  const {
    activeChatTurns,
    appelsChatReconnusAuChargement,
    broadcast,
    bus,
    debutInventaireAppelsChat,
    drainPendingDirectives,
    os,
    turnJournalRoot
  } = ctx
  const { suiviDesPlans, tourCompteDesReception, observateurDesPlans, ouvrirLaCopieEnPleinTour } =
    deps
  /**
   * Reprend les appels de chat dont le CLI a survécu au main. La réservation (`setRecovered`) fait
   * refuser un nouveau message par `os:pilotChat` et répondre « actif » à la sonde de l'écran,
   * qui adopte alors le tour (`reconcilierTourNonClos`) pendant qu'on attend la preuve `.exit.json`.
   * Aucun timeout ne transforme une ignorance en relance : seule une sortie certifiée est traitée.
   */
  const reprendreAppelChat = (call: RecoverableChatProviderCall): void => {
    const recoveryController = new AbortController()
    let resolveRecovery!: () => void
    const recoveryCompletion = new Promise<void>((resolve) => {
      resolveRecovery = resolve
    })
    activeChatTurns.setRecovered(call.conversationId, recoveryController, recoveryCompletion)
    // Le plan de lots suit cet agent. Les appels reconnus au chargement passent ici avant
    // que le coordinateur existe : il lira alors cette réservation lui-même (`tourActif`).
    suiviDesPlans.coordinateur?.agentRepris(call.conversationId, call.turnId)
    setImmediate(() => {
      void (async () => {
        // L'issue, annoncée aux plans de lots APRÈS le relâchement de la réservation.
        let issueDeReprise: IssueDuTour | undefined
        try {
          // Pendant l'attente, le fil voit ce que fait le CLI : actions et étapes (
          // est resté 20 min sans une ligne après le redémarrage de 20:01). Arrêté avant la suite.
          let silence: SilenceDuModele | undefined
          const relais = relayerAppelChatRepris(call, {
            // Même règle qu'en direct : l'attente finit ici, son programme arrêté.
            agir: (constat) =>
              void finirLAppelRepris(call.journalPath, constat)
                .catch((erreur) => console.warn('[resume-chat-provider] arrêt manqué :', erreur))
                .then(() => {
                  if (constat.cause !== 'resultat-ecrit') silence = constat
                }),
            racineJournaux: turnJournalRoot,
            actionsEnregistrees: () =>
              [...(os.conversations.get(call.conversationId)?.messages ?? [])]
                .reverse()
                .find((message) => message.role === 'assistant' && message.turnId === call.turnId)
                ?.actionsLog,
            enregistrer: (lines) => {
              if (os.conversations.get(call.conversationId))
                os.conversations.applyTurnEvent(call.conversationId, call.turnId, {
                  kind: 'actions-log',
                  lines
                })
            },
            versLeFil: (event) =>
              emitToLiveWindows(BrowserWindow.getAllWindows(), 'pilot:event', {
                ...event,
                conversationId: call.conversationId,
                turnId: call.turnId
              })
          })
          // Le CLI connaît encore l'ancienne adresse de ses outils : ils y rouvrent le temps de l'attente.
          const outils = rouvrirOutilsDirects(call, {
            bus,
            racineJournaux: turnJournalRoot,
            signal: recoveryController.signal,
            pret: () => os.waitUntilReady(),
            appliquer: (evenement) => {
              if (os.conversations.get(call.conversationId))
                os.conversations.applyTurnEvent(call.conversationId, call.turnId, evenement)
            },
            versLeFil: (event) =>
              emitToLiveWindows(BrowserWindow.getAllWindows(), 'pilot:event', {
                ...event,
                conversationId: call.conversationId,
                turnId: call.turnId
              })
          }).catch((erreur) => {
            console.warn(
              '[resume-chat-provider] outils directs non rouverts :',
              call.turnId,
              erreur
            )
            return undefined
          })
          // Son contrôle d'écriture attend toujours la réponse de l'app : sans ce guet, il refuse tout.
          const arreterLaCopie = reprendreCopieALaDemande({
            conversationId: call.conversationId,
            ouvrir: (depot, salesAuDebut) =>
              ouvrirLaCopieEnPleinTour(
                call.conversationId,
                depot,
                // Les gestes d'avant la coupure sont perdus : tout ce qui a changé depuis reste sans
                // auteur, nommé à l'agent et jamais repris d'office.
                salesAuDebut && {
                  salesAuDebut,
                  attribuer: async (chemins) => ({ duFil: [], douteux: [...chemins] })
                }
              )
          })
          const terminal = await waitForRecoverableChatProviderExit(call.journalPath, {
            signal: recoveryController.signal,
            fallbackActivityAt: call.updatedAt,
            readExitCode: async (chemin) =>
              (await survivableExitCodeAsync(chemin)) ?? (silence ? 1 : undefined)
          }).finally(async () => {
            ;(await arreterLaCopie)()
            await (
              await outils
            )?.()
            await relais.arreter()
          })

          const closeWithoutRecovery = (event: ChatTurnEvent): void => {
            issueDeReprise = issueDeCloture(event)
            if (os.conversations.get(call.conversationId)) {
              os.conversations.applyTurnEvent(call.conversationId, call.turnId, event)
            }
            appendTurnEvent(turnJournalRoot, call.conversationId, call.turnId, {
              ...event,
              at: Date.now()
            })
            broadcast({ type: 'refresh', scope: 'conversations' })
          }
          if (terminal.kind === 'aborted') {
            // Stop ou fil supprimé : le CLI survivant travaille encore, et l'app n'a plus son
            // processus. Arrêté AVANT de libérer le fil, sinon il continue d'éditer à côté du
            // tour suivant. Quitter l'app n'aborte pas cette attente : un survivant reste un survivant.
            await arreterLeRelaisDuJournal(call.journalPath)
            closeWithoutRecovery({ kind: 'cancelled' })
            return
          }
          if (terminal.kind === 'stale') {
            closeWithoutRecovery({ kind: 'interrupted' })
            return
          }
          const { exitCode } = terminal
          const events = readTurnJournal(turnJournalRoot, call.conversationId, call.turnId)
          const conversation = os.conversations.get(call.conversationId)
          const assistantIndex = conversation?.messages.findIndex(
            (message) => message.role === 'assistant' && message.turnId === call.turnId
          )
          const tourDejaClos = isTurnFinished(events)
          const recu =
            exitCode === 0 && !tourDejaClos
              ? recoverCompletedChatProviderCall(call.provider, call.journalPath)
              : undefined
          const result = recu && recollerLaRelance(call, events, recu)
          // UN COMPTE VIDE N'EST PAS UNE PANNE : le tour repart sur la cible suivante, comme en direct.
          const consignes = (conversation?.messages ?? [])
            .slice((assistantIndex ?? 0) + 1)
            .filter(({ orientation }) => orientation)
          const textesDesConsignes = consignes.map(
            ({ content, attachments }) => content + nommerPiecesJointes(attachments)
          )
          const coupe =
            result || tourDejaClos
              ? undefined
              : (tourCoupeParLeQuota(call, events, textesDesConsignes) ??
                (silence && tourCoupeParLeSilence(call, events, textesDesConsignes, silence)))
          // Pendant le tour, elles étaient citées par un chemin temporaire, que le fil n'a pas gardé.
          coupe?.pieces?.push(
            ...consignes.flatMap(({ attachments }) =>
              piecesJointesPourLeModele<never>(undefined, attachments, { messageCourant: false })
            )
          )
          if (exitCode !== 0 && !coupe) {
            closeWithoutRecovery({
              kind: 'failed',
              error: `Appel provider détaché terminé avec le code ${exitCode ?? 'inconnu'}`
            })
            return
          }

          if (tourDejaClos) {
            const clos = [...events].reverse().find((e) => isTurnFinished([e]))
            issueDeReprise = issueDeCloture(clos ?? { kind: 'done' })
            return
          }
          const fin = result ? { result } : coupe && { coupe }
          if (!fin) {
            closeWithoutRecovery({
              kind: 'failed',
              error: 'Sortie provider certifiée mais résultat terminal illisible ou incomplet'
            })
            return
          }

          if (!conversation || assistantIndex === undefined || assistantIndex < 1) {
            issueDeReprise = { ok: false, erreur: 'conversation ou tour d’origine introuvable' }
            appendTurnEvent(turnJournalRoot, call.conversationId, call.turnId, {
              kind: 'failed',
              error: 'Conversation ou tour d’origine introuvable pour la reprise',
              at: Date.now()
            })
            return
          }
          const assistant = conversation.messages[assistantIndex]
          const messages = conversation.messages
            .slice(0, assistantIndex)
            .filter(
              (message): message is typeof message & { role: 'user' | 'assistant' } =>
                message.role === 'user' || message.role === 'assistant'
            )
            .map((message) => ({ role: message.role, content: message.content }))
          // Le modèle du chat repart avec le chat ; seul un réglage réellement imposé au tour
          // d'origine est rejoué sur ses commandes. L'imposer à tort figeait l'effort des runs
          // lancés par ce tour (`reglagesDeReprise`).
          const reglages = reglagesDeReprise(call, assistant.runtime)
          // Rejoué SANS l'annonce de `runPilotChat` : elle partirait réservation encore tenue.
          const rejoue = await tourCompteDesReception(
            undefined,
            messages,
            call.conversationId,
            reglages.bindingOverride,
            {
              turnId: call.turnId,
              call,
              runtimeBinding: reglages.runtimeBinding,
              providerCall: {
                iteration: call.iteration,
                attempt: call.attempt,
                streamId: call.streamId,
                streamedPrefix: streamedPrefixForProviderCall(events, call.streamId),
                ...(call.settledActions?.length ? { settledActions: call.settledActions } : {}),
                ...fin
              }
            },
            call.policy
          )
          issueDeReprise = issueDuResultat(rejoue)
        } catch (error) {
          issueDeReprise = {
            ok: false,
            erreur: error instanceof Error ? error.message : String(error)
          }
          console.warn('[resume-chat-provider] reprise impossible :', call.turnId, error)
        } finally {
          activeChatTurns.delete(call.conversationId, recoveryController)
          /*
           * ORIENTATIONS TAPÉES PENDANT LA REPRISE : rendues à l'écran, jamais perdues.
           * L'écran voit désormais un tour repris comme occupé, donc ce qu'on tape part en
           * orientation (`os:pilotChat:inject`). Quand la reprise se termine SANS rejouer de tour
           * (arrêt, CLI en échec, journal muet), aucun `finally` de `runPilotChat` ne les rend :
           * on le fait ici, avec le même signal. Après un rejeu, la file est déjà vide.
           */
          const orphelines = drainPendingDirectives(call.conversationId)
          rendreUltrathinkTape(call.conversationId, orphelines)
          if (orphelines.length) {
            broadcast({
              type: 'directives-orphelines',
              convId: call.conversationId,
              textes: orphelines,
              ...originesDesOrientations(orphelines)
            })
          }
          resolveRecovery()
          // Après `delete` : le fil ne compte plus « occupé », un chef repris peut être réveillé.
          if (issueDeReprise)
            annoncerLaFinDuTour(observateurDesPlans, call.conversationId, {
              ...issueDeReprise,
              repris: true
            })
        }
      })()
    })
  }
  // Les appels reconnus au chargement (message resté « en cours ») réservent leur conversation
  // TOUT DE SUITE, avant la fenêtre : c'est eux que l'utilisateur voit tourner.
  for (const call of appelsChatReconnusAuChargement.values()) reprendreAppelChat(call)
  // Le reste — tour inachevé dont le message n'était pas « en cours » sur disque — vient de
  // l'inventaire NON bloquant. La fenêtre est ouverte entre-temps : un tour lancé depuis doit
  // garder la main, et son propre journal (touché après le chargement) n'est pas un survivant.
  return listRecoverableChatProviderCallsAsync(turnJournalRoot).then(
    (calls) => {
      for (const call of calls) {
        if (appelsChatReconnusAuChargement.has(call.turnId)) continue
        if (call.updatedAt >= debutInventaireAppelsChat) continue
        if (activeChatTurns.get(call.conversationId)) continue
        reprendreAppelChat(call)
      }
    },
    (erreur) => console.warn('[resume-chat-provider] inventaire impossible :', erreur)
  )
}
