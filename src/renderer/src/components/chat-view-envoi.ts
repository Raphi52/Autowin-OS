import { useCallback } from 'react'
import { MAX_QUESTION_COUNCIL, questionCouncil } from '../../../shared/council'
import { langueCourante } from '../langue'
import { resolveMentionsForSend } from './chat-mentions'
import { texteFil, traceSilentFailure } from './chat-view-outils'
import { protegerEnvoiCouncil, retirerEnvoiCouncil } from './brouillons-persistes'
import { buildRefineDraft, type TerminalStatus } from './chat-resume-refine'
import { basculerModeAutoPour, useBoucleAuto } from './chat-view-boucle-auto'
import {
  lancerPlanTape,
  planTapeSousLePanneau,
  useChoixDesCandidats
} from './chat-view-choix-candidats'
import * as etapes from './chat-view-envoi-etapes'
import { useLancerEnFils } from './chat-view-lancer-en-fils'
import type { MinuteurAuto } from './chat-view-mode-auto'
import * as orientation from './chat-view-orientation'
import { reprisePermise, useReprisesDuRedemarrage } from './chat-view-redemarrage'
import {
  relacherApresLeVerrou,
  useDrainDuFilAffiche,
  useLotsDesFilsNonAffiches
} from './chat-view-sortie-de-file'
import * as tours from './chat-view-tours-vivants'
import type { ComposerDraft, DirectiveReceipt, OrigineEnFile, SendOptions } from './chat-view-types'
import { useDernierRendu, useRappelStable } from './dernier-rendu'
import { titreDepuisPremierMessage } from './titre-conversation'

// Extrait de ChatView.tsx tel quel, sans changement de comportement.
export type ToursEtEnvoiCtx = {
  activeId: string | null
  activeRef: React.RefObject<string | null>
  /** Le panneau d'outil ouvert sur le fil neuf passe au fil que l'envoi vient de créer. */
  adopterPanneauDuFilNeuf: (conversationId: string) => void
  annulerEnvoiEnAttente: (
    conversationId: string,
    receipt: import('./chat-view-types').DirectiveReceipt
  ) => void
  annulerRelanceProgrammee: (id: string) => void
  autoActif: boolean
  autoAllumageManuelRef: React.RefObject<boolean>
  autoArmePour: (id: string | null | undefined) => boolean
  autoConvs: Set<string>
  autoDiffereesRef: React.RefObject<Map<string, number>>
  autoEssaisRef: React.RefObject<Map<string, number>>
  autoEtatsRef: React.RefObject<Map<string, { tour: string | null; prompt: string | null }>>
  autoFilAmorceRef: React.RefObject<string | null>
  autoNouveauFilRef: React.RefObject<boolean>
  autoProgrammeesRef: React.RefObject<Map<string, MinuteurAuto>>
  autoRepriseApresRedemarrageRef: React.RefObject<boolean>
  autoSuiviesRef: React.RefObject<Set<string>>
  autoTic: number
  brouillonPresent: boolean
  busy: boolean
  busyConversations: Set<string>
  busyConversationsRef: React.RefObject<Set<string>>
  conseilsActifs: ReadonlySet<string>
  signalerConseil: (fil: string, actif: boolean, tentative: string) => void
  compactionEnAttenteRef: React.RefObject<Set<string>>
  composerDraftKeyRef: React.RefObject<string>
  composerDraftsRef: React.RefObject<Map<string, import('./chat-view-types').ComposerDraft>>
  conserverConseil: (conseil: import('./chat-view-types').ConseilEnAttente) => void
  composerRef: React.RefObject<import('./ChatComposer').ChatComposerHandle | null>
  composerSelectionGenerationRef: React.RefObject<number>
  choixDeCreationDuFil: () => import('./chat-view-modele').ChoixDeCreation
  convs: import('./chat-view-types').Conv[]
  convsRef: React.RefObject<import('./chat-view-types').Conv[]>
  depotPresent: boolean
  dernierScrollTopRef: React.RefObject<number>
  desarmerAuto: (id: string | null | undefined) => void
  dossierNouveauFilRef: React.RefObject<string | null>
  drainApresVerrouRef: React.RefObject<Set<string>>
  drainerApresVerrou: (id: string) => void
  effacerArretAuto: (conversationId: string) => void
  enqueueMessage: (
    id: string,
    text: string,
    mode?: 'btw' | undefined,
    attachments?: import('./chat-view-types').ChatAttachment[] | undefined,
    origine?: OrigineEnFile
  ) => boolean | void
  envoyerALaSuite: (id: string, textes: readonly string[]) => void
  followTailRef: React.RefObject<boolean>
  forkFromMessage: (messageId: string) => Promise<void>
  gardeChaine: (id: string) => {
    quotaHebdoPct: number | null
    toursAutoDAffilee: number
    seuilsChaine: import('./chat-auto-mode').SeuilsChaineAuto
  }
  gesteLecteurRef: React.RefObject<boolean>
  getComposerDraft: (key: string) => import('./chat-view-types').ComposerDraft
  interruptingConversationsRef: React.RefObject<Set<string>>
  journaliserSaisie: typeof import('./chat-view-recus').journaliserSaisie
  lancerCompactionAuto: (conversationId: string) => void
  liveMessagesRef: React.RefObject<Map<string, import('./chat-view-types').Msg[]>>
  liveRuns: Record<
    string,
    import('./chat-view-model').ScopedLiveRun<import('./chat-view-model').OrchStep>
  >
  loadConv: (
    c: import('./chat-view-types').Conv,
    filDeRepli?: readonly import('./chat-view-types').Msg[] | undefined
  ) => Promise<void>
  lotsRetenusDansLeFil: (id: string) => boolean
  mentionSourcesRef: React.RefObject<import('./chat-mentions').MentionSources>
  messages: import('./chat-view-types').Msg[]
  modifierEtRelancer: (messageId: string) => Promise<void>
  nextQueueEntryIdRef: React.RefObject<number>
  ouvrirDansMosaique: (id: string) => Promise<void>
  patchLast: (
    conversationId: string,
    fn: (m: import('./chat-view-model').HydratedAssistantMessage) => void,
    porte?: ((m: import('./chat-view-model').HydratedAssistantMessage) => boolean) | undefined
  ) => void
  poserCompteArme: (conversationId: string) => Promise<void>
  poserModeleArme: (
    conversation: Pick<
      import('./chat-view-types').Conv,
      'id' | 'modeleChoisi' | 'modeleSousAgents'
    >,
    choix: import('./chat-view-modele').ChoixDeCreation
  ) => Promise<import('./chat-view-modele').ChoixDeCreation>
  /** L'interrupteur « page React » armé sur le fil neuf (`chat-view-page-react.ts`). */
  poserPageArmee: (conversationId: string) => Promise<void>
  positionARestaurerRef: React.RefObject<import('./position-lecture').PositionLecture | null>
  publierFil: (conversationId: string | null, fil: import('./chat-view-types').Msg[]) => void
  queueRef: React.RefObject<Map<string, import('./chat-view-types').QueuedDirective[]>>
  quotaHebdoRef: React.RefObject<number | null>
  refreshRuntimeIdentity: (
    forceModels?: boolean
  ) => Promise<import('./chat-view-model').ChatRuntimeIdentity>
  retirerDirectiveReceipt: (conversationId: string, entryId: number) => void
  revenirAuTour: (messageId: string) => Promise<void>
  scrollRef: React.RefObject<HTMLDivElement | null>
  sendLocksRef: React.RefObject<Set<string>>
  setActiveId: React.Dispatch<React.SetStateAction<string | null>>
  setAppNotice: React.Dispatch<React.SetStateAction<import('./chat-view-outils').AppNotice | null>>
  setArretsAuto: React.Dispatch<React.SetStateAction<Record<string, string>>>
  setAtterrissageDemande: React.Dispatch<React.SetStateAction<number>>
  setAutoConvs: React.Dispatch<React.SetStateAction<Set<string>>>
  setAutoNouveauFil: React.Dispatch<React.SetStateAction<boolean>>
  setAutoTic: React.Dispatch<React.SetStateAction<number>>
  setConversationBusy: (id: string, value: boolean) => void
  setConversationInterrupting: (id: string, value: boolean) => void
  setConversationQueue: (
    id: string,
    next: import('./chat-view-types').QueuedDirective[]
  ) => boolean | void
  setConvs: React.Dispatch<React.SetStateAction<import('./chat-view-types').Conv[]>>
  setConvViewMode: React.Dispatch<React.SetStateAction<'list' | 'mosaic'>>
  setDirectiveReceipt: (
    conversationId: string,
    entry: import('./chat-view-types').QueuedDirective,
    status: 'failed' | 'sending' | 'sent' | 'differee' | 'attente',
    reponse?: boolean | undefined,
    attente?:
      Pick<import('./chat-view-types').DirectiveReceipt, 'attenteMotif' | 'commande'> | undefined
  ) => void
  setDraftAttachments: (
    key: string,
    update: (
      current: import('./chat-view-types').ChatAttachment[]
    ) => import('./chat-view-types').ChatAttachment[]
  ) => void
  setDraftError: (key: string, error: string | null) => void
  setDraftInput: (key: string, value: string, conseil?: ComposerDraft['conseil']) => void
  setHasNewActivity: React.Dispatch<React.SetStateAction<boolean>>
  setQuotaHebdoConnu: React.Dispatch<React.SetStateAction<boolean>>
  setScrolledAwayFromTail: React.Dispatch<React.SetStateAction<boolean>>
  stopDemandeRef: React.RefObject<Set<string>>
  stoppedQueueDrainRef: React.RefObject<Set<string>>
  teteRetenueParLeVerrou: (id: string) => boolean
  texteDuComposer: () => string
  toursAutoRef: React.RefObject<Map<string, number>>
  vueMonteeRef: React.RefObject<boolean>
}

/** Le même geste, sans le contexte du rendu que son relais lui passe. */
type SansCtx<F> = F extends (ctx: never, ...args: infer A) => infer R ? (...args: A) => R : never

/**
 * L'ASSEMBLAGE : chaque responsabilité vit dans son module et reçoit d'ici les valeurs du rendu.
 * L'ORDRE des hooks ci-dessous est celui de leurs effets, il compte : la file du fil affiché passe
 * avant la boucle du mode auto, le quota est relevé avant d'enchaîner les autres fils, et les
 * reprises d'un redémarrage viennent en dernier (`chat-view-envoi.ordre.test.ts`).
 */
// Type de retour inféré : l'objet des valeurs que ChatView.tsx relit après l'appel.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function useToursEtEnvoi(ctx: ToursEtEnvoiCtx) {
  const {
    activeId,
    activeRef,
    adopterPanneauDuFilNeuf,
    autoArmePour,
    autoNouveauFilRef,
    brouillonPresent,
    busy,
    composerDraftKeyRef,
    composerDraftsRef,
    composerRef,
    composerSelectionGenerationRef,
    choixDeCreationDuFil,
    convsRef,
    dossierNouveauFilRef,
    liveMessagesRef,
    loadConv,
    messages,
    poserCompteArme,
    poserModeleArme,
    poserPageArmee,
    publierFil,
    refreshRuntimeIdentity,
    sendLocksRef,
    setActiveId,
    setAutoConvs,
    setAutoNouveauFil,
    setConversationBusy,
    setConvs
  } = ctx
  useLancerEnFils(ctx)
  tours.useVeilleDesTours(ctx)
  useDrainDuFilAffiche({ ...ctx, send })
  const dernierRendu = useDernierRendu({
    activeId,
    autoArmePour,
    brouillonPresent,
    messages,
    send
  })
  const rendu = { ...ctx, send, dernierRendu }
  useBoucleAuto(rendu)
  const filsAvecLotsRef = useLotsDesFilsNonAffiches(rendu)
  const sendRef = useDernierRendu(send)
  useReprisesDuRedemarrage(rendu)

  // Une fenêtre mémorisée peut avoir été dessinée avant la confirmation du trio.
  const submitBtw: SansCtx<typeof orientation.submitBtw> = useRappelStable((...args) =>
    orientation.submitBtw(rendu, ...args)
  )
  /** Meme envoi, vise une conversation NOMMEE : la mosaique repond depuis sa propre fenetre. */
  const submitBtwRef = useDernierRendu((prompt: string, cible: string): void => {
    void submitBtw(prompt, 'normal', true, cible)
  })
  const { pickSuggestion, planSelection, doitAutoLancerCandidats } = useChoixDesCandidats({
    ...rendu,
    filsAvecLotsRef,
    orienter: (prompt, options) => void submitBtw(prompt, 'normal', false, undefined, options)
  })
  /**
   * REPONDRE A UNE QUESTION `ask` — parite claude.exe : c'est un MESSAGE, jamais une orientation.
   *
   * `ask` clot desormais le tour (cf. `agent-pilot`), donc le cas normal est un envoi ordinaire.
   * Un run peut malgre tout tourner encore (orchestration en vol) : le transport passe alors par
   * l'injection, comme le composer, mais le reçu est marque `reponse` — le fil affiche
   * « ✓ Répondu » et non « ✓ Orienté », qui decrivait un geste que l'utilisateur n'avait pas fait.
   */
  const answerAsk = useRappelStable((prompt: string): void => {
    if (busy) void submitBtw(prompt, 'normal', true)
    else void send(prompt)
  })
  const handleFork = useRappelStable((id: string) => void ctx.forkFromMessage(id))
  const handleModifier = useRappelStable((id: string) => void ctx.modifierEtRelancer(id))
  const handleRevenir = useRappelStable((id: string) => void ctx.revenirAuTour(id))
  const annulerEnvoi = useRappelStable((receipt: DirectiveReceipt): void => {
    const id = activeRef.current
    if (id) ctx.annulerEnvoiEnAttente(id, receipt)
  })
  /**
   * « Reprendre en précisant… » : REMPLIT le composer (prompt d'origine + motif), et s'arrête là.
   * Aucun envoi, aucune orchestration — le geste appartient à l'utilisateur.
   */
  const refineResumeDraft = useRappelStable(
    (prompt: string, status: TerminalStatus, reason?: string | null): void => {
      ctx.setDraftInput(composerDraftKeyRef.current, buildRefineDraft(prompt, status, reason))
      requestAnimationFrame(() => composerRef.current?.focusAt(-1))
    }
  )

  /**
   * SESSION EXPIREE — ouvre le login officiel du provider (meme canal que « Se reconnecter » de la
   * page Routeur). Offert a la place de « Renvoyer » : renvoyer le prompt echouerait a l'identique.
   */
  const ouvrirLogin = useCallback(() => {
    const id = activeRef.current
    const conv = id ? convsRef.current.find((c) => c.id === id) : undefined
    const dernierAssistant = id
      ? [...(liveMessagesRef.current.get(id) ?? [])].reverse().find((m) => m.role === 'assistant')
      : undefined
    const erreur = dernierAssistant?.role === 'assistant' ? (dernierAssistant.error ?? '') : ''
    const provider =
      conv?.modeleChoisi?.provider || (/\bagy\b/i.test(erreur) ? 'agy' : undefined) || 'claude'
    void window.api.providerLogin(provider).catch((raison: unknown) => {
      console.error(`providerLogin ${provider}`, raison)
    })
  }, [activeRef, convsRef, liveMessagesRef])

  async function send(text?: string, options?: SendOptions): Promise<void> {
    const saisie = text ?? ctx.texteDuComposer()
    const value = options?.apresConseil ? saisie : saisie.trim()
    const envoi = etapes.preparerEnvoi(ctx, options)
    if (!envoi) return
    const { sourceConversationId, sendDraftKey, outgoingAttachments } = envoi
    const { sendSelectionGeneration, sendLockKey } = envoi
    const conseil = options?.council !== undefined || questionCouncil(value) !== undefined
    // Les sources peuvent changer pendant la création du fil. Figer le texte réellement
    // transmis avant de toucher au brouillon, en gardant la saisie brute pour l'affichage.
    const contenuCouncil = conseil
      ? resolveMentionsForSend(value, ctx.mentionSourcesRef.current)
      : undefined
    if (contenuCouncil !== undefined) {
      const question = questionCouncil(contenuCouncil)
      const brouillon = ctx.getComposerDraft(sendDraftKey)
      const refus = brouillon.lectures
        ? texteFil('council.lecture')
        : outgoingAttachments.length || brouillon.attachments.length
          ? texteFil('council.piecesJointes')
          : !question
            ? texteFil('council.question')
            : question.length > MAX_QUESTION_COUNCIL
              ? texteFil('council.tropLongue', {
                  limite: MAX_QUESTION_COUNCIL.toLocaleString(langueCourante())
                })
              : undefined
      if (refus) {
        ctx.setDraftError(sendDraftKey, refus)
        return
      }
    }
    // Seulement ce que l'utilisateur tape (`text` absent) : ni un clic, ni un envoi automatique.
    const planTape =
      text === undefined && !options?.council ? planTapeSousLePanneau(ctx, envoi, value) : null
    if (planTape) {
      ctx.journaliserSaisie(planTape.conversationId, value, 'message')
      const choix = { ...ctx, send, pickSuggestion, planSelection }
      await lancerPlanTape(choix, planTape.plan, sendDraftKey)
      return
    }
    if (!value && outgoingAttachments.length === 0) return
    if (
      options?.redemarrage === 'auto' &&
      sourceConversationId &&
      !reprisePermise(rendu, sourceConversationId, value)
    )
      return
    const membres = envoi.keepComposerDraft ? undefined : options?.council
    const sauvegarde = membres
      ? { fil: sendDraftKey, saisie, membres, turnId: crypto.randomUUID() }
      : undefined
    if (sauvegarde && !protegerEnvoiCouncil(sauvegarde)) {
      ctx.setDraftError(sendDraftKey, texteFil('council.sauvegarde'))
      return
    }
    sendLocksRef.current.add(sendLockKey)
    const origine = etapes.enregistrerLEnvoi(ctx, sourceConversationId, value, options)

    let convId = sourceConversationId
    let etat: 'preparation' | 'transmis' | 'non-enregistre' = 'preparation'
    /** Décidée à l'échec du tour, exécutée APRÈS sa clôture (voir le `finally`). */
    let reprise: etapes.RepriseAFaire | null = null
    let ancre: string | undefined
    const tentatives = conseil ? null : (options?.repriseSurcharge ?? 0)
    const precedents = sourceConversationId
      ? (liveMessagesRef.current.get(sourceConversationId) ?? [])
      : messages
    let previousMessagesForTarget = precedents
    const tentative = conseil ? Symbol('conseil en attente') : undefined
    etapes.afficherLaDemande(ctx, envoi, value, precedents, options?.automatique, tentative)
    // Chaque frappe remplace l'objet, même si on efface ensuite le nouveau texte.
    let cleConseil = sendDraftKey
    let brouillon = composerDraftsRef.current.get(sendDraftKey)

    try {
      // Le message part dans le fil OU IL A ETE ECRIT : plus aucun tri ne le deplace vers un fil
      // neuf quand le sujet change (retire le 2026-10-17, « c invasif je sais gerer »).
      // Pas de conversation active → on en crée une (titre = début du message).
      if (!convId) {
        const identity = await refreshRuntimeIdentity()
        const titleSource = value || outgoingAttachments[0].name
        const title = titreDepuisPremierMessage(titleSource)
        const choixCreation = choixDeCreationDuFil()
        const c = await window.api.conversationsCreate({
          title,
          category: identity.provider,
          provider: identity.provider,
          ...choixCreation
        })
        convId = c.id
        // Le dossier arme dans « Nouveau fil » devient le dossier de travail DES le premier tour :
        // `dossierDeTravailDuTour` lit le rangement de la conversation, il doit donc etre pose avant.
        // Il reste arme ensuite : le fil neuf suivant repart du meme dossier.
        if (dossierNouveauFilRef.current) {
          await window.api.conversationsSetProject?.(c.id, dossierNouveauFilRef.current)
        }
        // Les modèles Chat et sous-agents du fil neuf sont gravés dès sa création, puis le compte armé.
        const graves = await poserModeleArme(c, choixCreation)
        await poserCompteArme(c.id)
        // L'interrupteur « page React » aussi : le premier tour doit déjà répondre en page.
        await poserPageArmee(c.id)
        const dossierArme = dossierNouveauFilRef.current
        setConvs((courant) => etapes.avecLeFilNeuf(courant, c, graves, dossierArme))
        const shouldAdoptCreatedConversation =
          activeRef.current === null &&
          composerDraftKeyRef.current === sendDraftKey &&
          (!conseil || composerDraftsRef.current.get(sendDraftKey) === brouillon) &&
          composerSelectionGenerationRef.current === sendSelectionGeneration
        sendLocksRef.current.add(convId)
        sendLocksRef.current.delete(sendLockKey)
        previousMessagesForTarget = liveMessagesRef.current.get(convId) ?? []
        if (sauvegarde) {
          if (!ctx.vueMonteeRef.current) return
          if (!protegerEnvoiCouncil({ ...sauvegarde, fil: convId }, sendDraftKey))
            throw new Error(texteFil('council.sauvegarde'))
        }
        cleConseil = convId
        brouillon = composerDraftsRef.current.get(convId)
        if (shouldAdoptCreatedConversation) {
          activeRef.current = c.id
          setActiveId(c.id)
          composerDraftKeyRef.current = c.id
          brouillon = { input: '', attachments: [], error: null }
          composerDraftsRef.current.set(c.id, brouillon)
          adopterPanneauDuFilNeuf(c.id)
        } else if (conseil && activeRef.current === null) {
          publierFil(null, precedents)
        }
        // L'intention prise AVANT la creation se pose sur le fil qui vient de naitre.
        if (autoNouveauFilRef.current) {
          const filNeuf = convId
          setAutoConvs((precedent) => new Set(precedent).add(filNeuf))
          autoNouveauFilRef.current = false
          setAutoNouveauFil(false)
        }
      }

      /*
       * Conversation CREEE D'AVANCE (fenetre mosaique, ouverture directe) : elle porte le titre
       * provisoire « Nouvelle conversation ». Elle n'est plus renommee ICI : le stockage retitre
       * le fil a CHAQUE message de l'utilisateur (`ConversationStore.beginTurn`), et
       * `conversationsRename` est desormais le renommage MANUEL — l'appeler d'ici figerait le
       * titre comme s'il avait ete choisi.
       */

      const history = etapes.historiquePourEnvoi(
        previousMessagesForTarget,
        value,
        outgoingAttachments,
        options?.automatique,
        tentative
      )
      liveMessagesRef.current.set(convId, history)
      publierFil(convId, history)
      setConversationBusy(convId, true)
      // L'envoi ordinaire garde son traitement des pannes dès l'affichage dans le fil.
      // Le conseil est encore récupérable tant que sa préparation peut échouer.
      if (!conseil) etat = 'transmis'
      ancre = etapes.ancreDeCopie(previousMessagesForTarget)
      const charge = etapes.chargeDuTour(
        history,
        outgoingAttachments,
        contenuCouncil ?? ctx.mentionSourcesRef.current,
        options?.council,
        conseil &&
          (options?.automatique || options?.redemarrage === 'auto' || !!options?.suiteDuModeAuto),
        sauvegarde?.turnId,
        options?.suiteDuModeAuto
      )
      // Dès le départ de cette tentative, aucune saisie ne doit entrer dans le
      // canal des interventions. Le verrou retient la file jusqu'à la décision.
      if (sauvegarde) ctx.signalerConseil(convId, true, sauvegarde.turnId)
      if (conseil) etat = 'transmis'
      const tour = window.api.pilotChat(charge, convId)
      if (sauvegarde) {
        // La même sonde qu'après rechargement attend l'inscription de CETTE tentative.
        // La prévisualisation seule peut encore être refusée au profit d'un tour ordinaire.
        const fil = convId
        void window.api
          .pilotChatActive(fil, sauvegarde.turnId)
          .then(({ active, enregistre }) => {
            // Un tour ordinaire a pu prendre la place. Il accepte ses propres
            // interventions, sans hériter de la saisie destinée au conseil refusé.
            if (active && enregistre === false && ctx.vueMonteeRef.current)
              ctx.signalerConseil(fil, false, sauvegarde.turnId)
          })
          .catch((erreur) => traceSilentFailure('conseil-inscription', erreur))
      }
      const res = await tour
      if (tentative && res.councilNonEnregistre) {
        etat = 'non-enregistre'
        etapes.rendreCouncil(ctx, convId, previousMessagesForTarget, {
          tentative,
          idEnvoi: sauvegarde?.turnId,
          tourActif: await etapes.tourActifApresRefus(convId),
          saisie,
          brouillon,
          membres,
          turnId: res.turnId,
          motif: res.error
        })
        return
      }
      if (sauvegarde) {
        if (res.cancelled || !res.ok) ctx.signalerConseil(convId, false, sauvegarde.turnId)
        retirerEnvoiCouncil(convId, sauvegarde.turnId)
      }
      if (!res.ok || res.cancelled)
        reprise = etapes.recevoirLeRefus(ctx, convId, res, tentatives, ancre)
    } catch (error) {
      if (etat === 'preparation') {
        if (tentative) {
          etapes.rendreCouncil(ctx, cleConseil, previousMessagesForTarget, {
            tentative,
            idEnvoi: sauvegarde?.turnId,
            tourActif: false,
            saisie,
            brouillon,
            membres,
            turnId: crypto.randomUUID(),
            motif: texteFil('envoi.impossible', { raison: etapes.texteDErreur(error) })
          })
          if (!sourceConversationId) publierFil(null, precedents)
        } else etapes.rendreLaDemande(ctx, envoi, { value, precedents, convId }, error)
      } else if (etat === 'transmis' && convId)
        etapes.noterLaPanne(ctx, convId, error, sauvegarde?.turnId)
      else throw error
    } finally {
      sendLocksRef.current.delete(sendLockKey)
      if (convId) {
        sendLocksRef.current.delete(convId)
        if (etat === 'transmis')
          reprise = await etapes.cloreLeTour(ctx, convId, reprise, tentatives, ancre)
        // APRÈS la clôture du tour, jamais avant : le rejeu se heurterait sinon à la garde « un tour
        // est déjà en cours » et serait avalé sans bruit.
        if (reprise)
          void etapes.relancerApresSurcharge(
            { loadConv, setConvs, send },
            convId,
            value,
            outgoingAttachments,
            reprise,
            origine
          )
        if (etat !== 'non-enregistre' || !ctx.busyConversationsRef.current.has(convId))
          relacherApresLeVerrou(ctx, convId)
      }
    }
  }
  const basculerPour = (cible: string | null): void => basculerModeAutoPour(ctx, cible)
  return {
    queueCurrentMessage: () => orientation.queueCurrentMessage(rendu),
    tourEncoreVivant: (id: string) => tours.tourEncoreVivant(ctx, id),
    rendreLaFileAuComposer: (id: string, tentative?: string) =>
      tours.rendreLaFileAuComposer(ctx, id, tentative),
    stopPilotTurn: (cible?: string) => tours.stopPilotTurn(ctx, cible),
    submitBtw,
    handleBtw: () => orientation.handleBtw(rendu),
    filsAvecLotsRef,
    basculerModeAuto: () => basculerPour(activeId),
    basculerModeAutoPour: basculerPour,
    handleFork,
    handleModifier,
    handleRevenir,
    sendRef,
    pickSuggestion,
    annulerEnvoi,
    planSelection,
    doitAutoLancerCandidats,
    answerAsk,
    submitBtwRef,
    refineResumeDraft,
    ouvrirLogin,
    send
  }
}
