import { useEffect, useEffectEvent } from 'react'
import {
  createLiveRunDeltaBatcher,
  fondreLotDEvenementsPilote,
  reduceAssistantPilotEvent,
  porteLActionOuverte
} from './chat-view-model'
import type { PilotEvent, AsstMsg, Msg } from './chat-view-types'
import {
  hydraterFilStocke,
  type MessageStocke,
  memoriserContextes,
  memoriserJauges,
  traceSilentFailure
} from './chat-view-outils'
import { adopterLeTourPersiste, completerAvecHistorique } from './fil-affichable'
import { lireOccupationEnCours, type ContexteStatique } from '../../../shared/contexte-detaille'
import { occupationDeFenetre } from '../../../shared/occupation-fenetre'
import {
  contextGauge,
  doitCompacterAutomatiquement,
  type ContextGauge
} from '../../../shared/context-gauge'

// Extrait de ChatView.tsx tel quel, sans changement de comportement.
export type FluxDuPiloteCtx = {
  busyConversationsRef: React.RefObject<Set<string>>
  compactionAutoRef: React.RefObject<Set<string>>
  compactionEnAttenteRef: React.RefObject<Set<string>>
  conseilRepris: (fil: string) => string | undefined
  cloreConseilRepris: (fil: string, tentative: string, succes: boolean) => void
  dernierMessageUtilisateurDe: (conversationId: string) => string | undefined
  lancerCompactionAuto: (conversationId: string) => void
  liveMessagesRef: React.RefObject<Map<string, import('./chat-view-types').Msg[]>>
  patchLast: (
    conversationId: string,
    fn: (m: import('./chat-view-model').HydratedAssistantMessage) => void,
    porte?: ((m: import('./chat-view-model').HydratedAssistantMessage) => boolean) | undefined
  ) => void
  pilotFlushRef: React.RefObject<() => void>
  publierFil: (conversationId: string | null, fil: import('./chat-view-types').Msg[]) => void
  rebaseDirectiveReceiptsAfterStreamReset: (
    conversationId: string,
    reset: { streamId: string; conclusionSeule?: true | undefined }
  ) => void
  setContextesStatiques: React.Dispatch<
    React.SetStateAction<
      Record<string, import('../../../shared/contexte-detaille').ContexteStatique>
    >
  >
  setContextGauges: React.Dispatch<
    React.SetStateAction<Record<string, import('../../../shared/context-gauge').ContextGauge>>
  >
  setConversationBusy: (id: string, value: boolean) => void
}

/** Dans un fil déjà affiché, seule la demande du tour reçu peut manquer. Une relecture
 * tardive ne doit ni écraser les deltas ni attribuer cette demande à un autre tour. */
function avecDemandeDuTour(fil: Msg[], messages: MessageStocke[], tour: string): Msg[] {
  const rang = fil.findIndex((m) => m.role === 'assistant' && m.turnId === tour)
  const bulle = fil[rang]
  if (bulle?.role !== 'assistant') return fil
  const reponse = messages.find((m) => m.role === 'assistant' && m.turnId === tour)
  if (!reponse) return fil
  // Le dernier fragment peut précéder la lecture du parent. Rendre les deux ensemble
  // empêche un mandat encore sans auteur de déclencher le panneau pendant cet intervalle.
  const lu = bulle.origineEnAttente ? fil.with(rang, { ...bulle, origineEnAttente: false }) : fil
  if (!reponse.parentMessageId) return lu
  const parent = messages.find((m) => m.role === 'user' && m.messageId === reponse.parentMessageId)
  if (!parent) return fil
  const [demande] = hydraterFilStocke([parent, reponse])
  const present = fil.findIndex((m) => m.messageId === parent.messageId)
  if (present < 0) return lu.toSpliced(rang, 0, demande)
  const avant = fil[present]
  if (avant.role !== 'user' || demande.role !== 'user' || !demande.origine || avant.origine)
    return lu
  return lu.with(present, { ...avant, origine: demande.origine })
}

function avecHistoriqueDuTour(fil: Msg[], messages: MessageStocke[]): Msg[] {
  const duStore = hydraterFilStocke(messages)
  // La réponse en vol remplace l'amorce du même tour (actions déjà écrites, battements
  // à venir). Seuls les tours clos et les demandes précèdent ensuite cette amorce.
  const historique = duStore.filter((m) => m.role !== 'assistant' || m.done)
  return completerAvecHistorique(historique, adopterLeTourPersiste(duStore, fil))
}

type FilDuPilote = Pick<FluxDuPiloteCtx, 'liveMessagesRef' | 'publierFil'>

/** Une tentative identifie la paire enregistrée, même si deux questions sont identiques.
 * La lecture ne sélectionne aucun fil. Le direct peut avoir devancé la lecture de la question. */
export async function relireConseil(
  { liveMessagesRef, publierFil }: FilDuPilote,
  id: string,
  tentative: string,
  fin?: PilotEvent
): Promise<void> {
  const avant = liveMessagesRef.current.get(id)
  let detail
  try {
    detail = (await window.api.conversation(id)) as {
      id: string
      messages?: MessageStocke[]
    } | null
  } catch (erreur) {
    traceSilentFailure('relecture-conseil', erreur)
    return
  }
  if (detail?.id !== id || !detail.messages) return
  const reponse = detail.messages.at(-1)
  if (reponse?.role !== 'assistant' || reponse.runtime?.tentativeCouncil !== tentative) return
  if (fin && (reponse.status === 'streaming' || (fin.turnId && reponse.turnId !== fin.turnId)))
    return
  const courant = liveMessagesRef.current.get(id)
  const bulle = courant?.at(-1)
  const fil = hydraterFilStocke(detail.messages)
  if (courant !== avant || (!fin && bulle?.role === 'assistant' && bulle.origineEnAttente)) {
    if (bulle?.role !== 'assistant' || !bulle.turnId || bulle.turnId !== reponse.turnId) return
    if (bulle.done || fin) return
    fil[fil.length - 1] = {
      ...fil[fil.length - 1],
      ...bulle,
      tentativeCouncil: tentative,
      origineEnAttente: false
    }
  }
  liveMessagesRef.current.set(id, fil)
  publierFil(id, fil)
}

function amorcerBulle(
  { liveMessagesRef, publierFil }: FilDuPilote,
  id: string,
  tour?: string
): Msg[] | undefined {
  const cache = liveMessagesRef.current.get(id)
  const fil = cache ?? []
  if (!fil.some((m) => m.role === 'assistant' && !m.done)) {
    const amorce: Msg[] = [
      ...fil,
      {
        role: 'assistant',
        parts: [],
        status: 'streaming',
        done: false,
        ...(tour && { turnId: tour }),
        ...(cache && tour && { origineEnAttente: true })
      }
    ]
    liveMessagesRef.current.set(id, amorce)
    publierFil(id, amorce)
  }
  return cache
}

async function amorcerTourRecu(ctx: FilDuPilote, id: string, tour?: string): Promise<void> {
  const { liveMessagesRef, publierFil } = ctx
  const cache = amorcerBulle(ctx, id, tour)
  if (cache && !tour) return
  const detail = (await window.api.conversation(id)) as { messages?: MessageStocke[] } | null
  const messages = detail?.messages ?? []
  const avant = liveMessagesRef.current.get(id)
  if (!avant) return
  const complet =
    cache && tour ? avecDemandeDuTour(avant, messages, tour) : avecHistoriqueDuTour(avant, messages)
  if (complet === avant) return
  liveMessagesRef.current.set(id, complet)
  publierFil(id, complet)
}

export function useFluxDuPilote(ctx: FluxDuPiloteCtx): void {
  const conseilRepris = useEffectEvent(ctx.conseilRepris)
  const cloreConseilRepris = useEffectEvent(ctx.cloreConseilRepris)
  const {
    busyConversationsRef,
    compactionAutoRef,
    compactionEnAttenteRef,
    dernierMessageUtilisateurDe,
    lancerCompactionAuto,
    liveMessagesRef,
    patchLast,
    pilotFlushRef,
    publierFil,
    rebaseDirectiveReceiptsAfterStreamReset,
    setContextesStatiques,
    setContextGauges,
    setConversationBusy
  } = ctx
  useEffect(() => {
    /*
     * UN RE-RENDU PAR FRAME, PAS PAR TOKEN.
     *
     * Chaque delta pilote arrive dans sa propre tâche IPC et appelait `patchLast` → `setMessages` :
     * 300 tokens = 300 recopies du fil et 300 rendus, chacun en O(taille du message). Le batcher
     * existait déjà (branché sur `orchestrate-delta`) ; le chemin le PLUS fréquent — le streaming du
     * chat — ne l'utilisait pas.
     *
     * Ce qui est batché : seulement le TEXTE qui s'accumule (`delta`, `apercu`, `reasoning`,
     * `look-decode`, `think`). Tout le reste — `command`, `result`, `stream-reset`, `done`, `error`, `cancellation` —
     * vide le tampon puis s'applique IMMÉDIATEMENT : une clôture ne doit jamais dormir une frame, et
     * l'ordre des événements dans le réducteur est préservé par ce flush.
     */
    const pilotBatcher = createLiveRunDeltaBatcher<{
      conversationId: string
      event: PilotEvent
    }>(
      (batch) => {
        const parConversation = new Map<string, PilotEvent[]>()
        for (const item of batch) {
          const liste = parConversation.get(item.conversationId) ?? []
          liste.push(item.event)
          parConversation.set(item.conversationId, liste)
        }
        for (const [conversationId, events] of parConversation)
          // fix-ok: cause mesurée — le chaînage `etat = reduce(etat, e)` remplaçait l'état par le retour du
          // delta, qui ne recopie ni le décodage ni le raisonnement : perdus dès qu'un delta suit dans le
          // même lot (mesuré rouge sur les deux). Fondre chaque retour DANS le message corrige les deux.
          patchLast(conversationId, (message) =>
            fondreLotDEvenementsPilote(message as AsstMsg, events)
          )
      },
      (flush) => window.requestAnimationFrame(flush),
      (handle) => window.cancelAnimationFrame(handle)
    )
    // Rend le vidage du tampon atteignable HORS de cet effet (voir `pilotFlushRef`).
    pilotFlushRef.current = () => pilotBatcher.flush()
    // Jauge et detail du panneau « Contexte », par fil, gardes pour la reouverture.
    const poserJauge = (conversationId: string, jauge: ContextGauge): void =>
      setContextGauges((current) => {
        const suivant = { ...current, [conversationId]: jauge }
        memoriserJauges(suivant)
        return suivant
      })
    const poserContexte = (conversationId: string, contexte: ContexteStatique): void =>
      setContextesStatiques((current) => {
        const suivant = { ...current, [conversationId]: contexte }
        memoriserContextes(suivant)
        return suivant
      })
    const off = window.api.onPilotEvent((raw) => {
      const e = raw as PilotEvent
      const conversationId = e.conversationId
      if (!conversationId) return
      const tentative = conseilRepris(conversationId)
      if (tentative) {
        const fin = liveMessagesRef.current.get(conversationId)?.at(-1)
        // Occupé dès le montage ne signifie pas que la dernière bulle est celle du conseil.
        if (fin?.role === 'assistant' && fin.tentativeCouncil === tentative) {
          if (fin.turnId && e.turnId && fin.turnId !== e.turnId) return
        } else if (e.turnId) amorcerBulle({ liveMessagesRef, publierFil }, conversationId, e.turnId)
      }
      // TOUR INITIÉ CÔTÉ MAIN (scout de veille, tâche planifiée) : la vue ne l'a pas lancé, donc il
      // n'est pas dans `busyConversationsRef` — et ses événements étaient JETÉS : la conversation
      // s'ouvrait sur un panneau vide pendant que l'agent travaillait (mesuré le 14/08).
      // Le premier événement pilote PROUVE qu'un tour tourne : on marque la
      // conversation occupée et on amorce un fil live pour que les patchs aient une cible.
      if (!busyConversationsRef.current.has(conversationId)) {
        if (e.kind === 'done' || e.kind === 'error') return
        setConversationBusy(conversationId, true)
        void amorcerTourRecu({ liveMessagesRef, publierFil }, conversationId, e.turnId).catch(
          (erreur: unknown) => traceSilentFailure('amorce-tour', erreur)
        )
      }
      const finConseil =
        tentative && (e.kind === 'done' || e.kind === 'error' || e.kind === 'cancellation')
      if (!finConseil && (e.kind === 'done' || e.kind === 'error'))
        setConversationBusy(conversationId, false)
      /*
      OCCUPATION EN COURS DE TOUR. Jauge et detail ne changeaient qu'au `done` : pendant un tour
      lance a 19:46, le panneau disait encore « mesure a 19:40 » a 20 h, chiffres du tour d'avant.
      Ils suivent desormais chaque appel. La compaction automatique, elle, reste au `done`.
      */
      if (e.kind === 'occupation') {
        const { jauge, contexte } = lireOccupationEnCours(e.data, Date.now())
        if (contexte) poserContexte(conversationId, contexte)
        if (jauge) poserJauge(conversationId, jauge)
        return
      }
      if (e.kind === 'done' && e.usage) {
        /*
        OCCUPATION = ENTREE DU DERNIER APPEL, pas le cumul du tour.

        `usage.inputTokens` somme toutes les iterations : juste pour la depense, faux pour la
        fenetre, car le prefixe est renvoye a chaque appel. Un tour de neuf appels rendait
        578 207 tokens pour une fenetre de 200 000 et la jauge restait collee a 100 %
        (mesure du 2026-09-04, journal d'activite). `derniereEntree` porte donc ce que
        le DERNIER appel a recu.

        AUCUN REPLI SUR LE CUMUL ICI. Cette vue repliait sur `inputTokens` quand le fournisseur
        n'avait pas desagrege : elle reintroduisait donc la jauge fausse que le moteur
        (`main/chat/run-pilot-chat.ts`) refuse deja d'ecrire pour cette raison exacte — un cumul
        est un MAJORANT, pas une occupation (2 413 317 tokens observes pour une fenetre de 1 M).
        On passe par `occupationDeFenetre`, le seul endroit qui tranche, et on n'affiche RIEN
        quand il annonce un repli : `context-gauge.ts` tient deja la meme regle, « une jauge
        fausse est pire qu'une jauge absente — elle est crue ».
        */
        const usage = e.usage as typeof e.usage & {
          derniereEntree?: number
          derniereEntreeCache?: number
          model?: string
          provider?: string
          /** Partie fixe du contexte mesuree par le CLI pendant le tour (agent-pilot). */
          contexte?: ContexteStatique
        }
        if (usage.contexte) poserContexte(conversationId, usage.contexte)
        const occupation = occupationDeFenetre({
          inputTokens: usage.inputTokens ?? 0,
          derniereEntree: usage.derniereEntree,
          derniereEntreeCache: usage.derniereEntreeCache
        })
        const mesuree = occupation.replicumul
          ? undefined
          : contextGauge({
              inputTokens: occupation.entree,
              outputTokens: usage.outputTokens,
              cacheReadTokens: occupation.cache,
              model: usage.model,
              provider: usage.provider
            })
        const jauge = mesuree ? { ...mesuree, mesureLe: Date.now() } : undefined
        if (jauge) poserJauge(conversationId, jauge)
        /*
        COMPACTION AUTOMATIQUE AU PALIER CRITIQUE.

        Le bouton existait, le palier aussi, et rien ne les reliait : c'est au moment ou la place
        manque que l'utilisateur est le moins disponible pour cliquer. On envoie donc un TOUR
        NORMAL — visible dans le fil, journalise comme tout autre message, jamais un elagage
        silencieux : l'agent produit le resume, et c'est ce resume qui porte la suite.

        UNE SEULE FOIS PAR FRANCHISSEMENT. `compactionAutoRef` retient les fils deja compactes et
        les oublie des que la jauge redescend : sans lui, un fil qui reste critique redemanderait
        un resume a chaque tour, en boucle et aux frais de l'utilisateur.
        */
        if (doitCompacterAutomatiquement(jauge, dernierMessageUtilisateurDe(conversationId))) {
          if (!compactionAutoRef.current.has(conversationId)) {
            compactionAutoRef.current.add(conversationId)
            // Ce `done` arrive AVANT la réponse de `pilotChat` : le verrou d'envoi tient encore, la
            // compaction l'attend au lieu d'être refusée sans un mot.
            lancerCompactionAuto(conversationId)
          }
        } else if (jauge && jauge.level !== 'critique') {
          compactionAutoRef.current.delete(conversationId)
          compactionEnAttenteRef.current.delete(conversationId)
        }
      }
      if (e.kind === 'stream-reset' && e.streamId)
        rebaseDirectiveReceiptsAfterStreamReset(conversationId, {
          streamId: e.streamId,
          ...(e.conclusionSeule ? { conclusionSeule: true as const } : {})
        })
      if (
        e.kind === 'delta' ||
        // Texte en direct d'une page React : il s'accumule comme le texte, une frame à la fois.
        e.kind === 'apercu' ||
        e.kind === 'reasoning' ||
        e.kind === 'look-decode' ||
        e.kind === 'think'
      ) {
        pilotBatcher.enqueue({ conversationId, event: e })
        return
      }
      pilotBatcher.flush()
      // Battement et verdict VISENT une action deja posee : ils rejoignent la bulle qui la porte,
      // meme au-dessus d'une orientation. Le reste s'ecrit en fin de fil, comme avant.
      patchLast(
        conversationId,
        (message) => Object.assign(message, reduceAssistantPilotEvent(message, e)),
        (e.kind === 'action-progress' || e.kind === 'result') && e.actionId
          ? porteLActionOuverte(e.actionId, e.turnId)
          : undefined
      )
      if (finConseil) {
        // Le pilote enregistre avant de diffuser. Rendre la synthèse exacte avant que
        // le départ de la suite n'ajoute une autre demande en fin de fil.
        void relireConseil({ liveMessagesRef, publierFil }, conversationId, tentative, e).then(() =>
          cloreConseilRepris(conversationId, tentative, e.kind === 'done')
        )
      }
    })
    return () => {
      // `cancel` et non `flush` : poser un état sur une vue démontée n'aide personne, et le fil
      // persisté par le main reste la source de vérité à la réouverture.
      pilotBatcher.cancel()
      off()
    }
  }, [])
}
