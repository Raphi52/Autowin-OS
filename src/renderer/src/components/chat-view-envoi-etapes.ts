import { FIL_DE_SAISIE_A_NAITRE, type OrigineDeSaisie } from '../../../shared/envoi-du-mode-auto'
import {
  attendreAvantReprise,
  deciderRepriseSurcharge,
  libelleRenoncement,
  libelleReprise,
  type DecisionRepriseSurcharge
} from '../../../shared/reprise-surcharge'
import { signatureTour } from './chat-auto-mode'
import { memoriserRefus } from './brouillons-persistes'
import { pieceJointePasseePourLeFil } from './chat-attachments'
import { resolveMentionsForSend, type MentionSources } from './chat-mentions'
import { avancementDuFil } from './chat-view-boucle-auto'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import { apercusCouncil } from './chat-view-fil'
import { hydrateStoredAssistant, suiviDuBasApresEnvoi } from './chat-view-model'
import { NEW_DRAFT_KEY, texteFil, traceSilentFailure } from './chat-view-outils'
import { tourEncoreVivant } from './chat-view-tours-vivants'
import type { ChoixDeCreation } from './chat-view-modele'
import type {
  AsstMsg,
  ChatAttachment,
  ComposerDraft,
  Conv,
  Msg,
  SendOptions
} from './chat-view-types'
import { oublierPositionLecture } from './position-lecture'
import { ecrireToursAuto } from './tours-auto-persistes'
import { filDeLaVueMontee } from './vue-chat-montee'

/**
 * LES ÉTAPES D'UN ENVOI, dans l'ordre où `send` (`chat-view-envoi.ts`) les enchaîne : préparer,
 * enregistrer, afficher, lancer le tour, recevoir son issue, clore, reprendre après une surcharge.
 * Chacune ne reçoit que ce qu'elle touche ; aucune n'en appelle une autre de sa propre initiative.
 */

export type Envoyer = (text?: string, options?: SendOptions) => Promise<void>

export type EnvoiPrepare = {
  sourceConversationId: string | null
  sendDraftKey: string
  keepComposerDraft: boolean
  outgoingAttachments: ChatAttachment[]
  sendLockKey: string
  sendSelectionGeneration: number
}

/** Un envoi peut suivre l'ouverture d'un autre fil avant le prochain rendu.
 * Lire le fil courant au départ et réserver ses pièces au seul envoi qui les demande. */
export function preparerEnvoi(
  ctx: Pick<
    ToursEtEnvoiCtx,
    | 'activeRef'
    | 'busy'
    | 'busyConversationsRef'
    | 'composerDraftKeyRef'
    | 'composerSelectionGenerationRef'
    | 'getComposerDraft'
    | 'sendLocksRef'
  >,
  options?: SendOptions
): EnvoiPrepare | null {
  const sourceConversationId = options?.targetConversationId ?? ctx.activeRef.current
  const sendDraftKey = options?.targetConversationId ?? ctx.composerDraftKeyRef.current
  const sendLockKey = sourceConversationId ?? NEW_DRAFT_KEY
  if (ctx.sendLocksRef.current.has(sendLockKey)) return null
  if (sourceConversationId ? ctx.busyConversationsRef.current.has(sourceConversationId) : ctx.busy)
    return null
  const keepComposerDraft = options?.keepComposerDraft === true
  const outgoingAttachments =
    options?.piecesJointesImposees ??
    (keepComposerDraft ? [] : ctx.getComposerDraft(sendDraftKey).attachments)
  return {
    sourceConversationId,
    sendDraftKey,
    keepComposerDraft,
    outgoingAttachments,
    sendLockKey,
    sendSelectionGeneration: ctx.composerSelectionGenerationRef.current
  }
}

/** Qui a écrit ce texte : un envoi de ∞ ou une consigne de reprise se distingue d'un texte tapé
 * (saisies ts 1791317725882 vs 1791317691042). Absent = une frappe ou un clic. */
export function origineDeLEnvoi(options?: SendOptions): OrigineDeSaisie | undefined {
  if (options?.redemarrage) return 'redemarrage'
  return options?.suiteDuModeAuto ? 'mode-auto' : options?.origineRejouee
}

type SuiviCtx = Pick<
  ToursEtEnvoiCtx,
  | 'annulerRelanceProgrammee'
  | 'autoEtatsRef'
  | 'effacerArretAuto'
  | 'liveMessagesRef'
  | 'stopDemandeRef'
  | 'toursAutoRef'
>

/** Seul un envoi humain remet la série à zéro. Il consomme aussi le tour affiché,
 * pour que le mode auto ne rejoue pas le choix que l'utilisateur vient de faire. */
function compterLEnvoi(ctx: SuiviCtx, id: string, options?: SendOptions): void {
  // Tout nouvel envoi remplace l'attente de ce fil, y compris une suite automatique immédiate.
  ctx.annulerRelanceProgrammee(id)
  const compteurs = ctx.toursAutoRef.current
  if (options?.suiteDuModeAuto) {
    compteurs.set(id, (compteurs.get(id) ?? 0) + 1)
  } else if (!options?.automatique) {
    compteurs.delete(id)
    ctx.effacerArretAuto(id)
    ctx.stopDemandeRef.current.delete(id)
    const signature = signatureTour(ctx.liveMessagesRef.current.get(id) ?? [])
    if (signature !== null) avancementDuFil(ctx, id).tour = signature
  }
  ecrireToursAuto(window.localStorage, compteurs)
}

/**
 * Le suivi du fil, puis le texte sur disque. Même filet que l'orientation : le composer va être vidé,
 * ce texte doit exister AVANT — y compris si la création de la conversation ou l'envoi échoue juste
 * après. Rend l'origine, qu'un rejeu après surcharge devra redire.
 */
export function enregistrerLEnvoi(
  ctx: SuiviCtx & Pick<ToursEtEnvoiCtx, 'journaliserSaisie'>,
  id: string | null,
  value: string,
  options?: SendOptions
): OrigineDeSaisie | undefined {
  if (id) compterLEnvoi(ctx, id, options)
  const origine = origineDeLEnvoi(options)
  if (value) ctx.journaliserSaisie(id ?? FIL_DE_SAISIE_A_NAITRE, value, 'message', origine)
  return origine
}

/** La prévisualisation et l'historique effectivement transmis doivent coder la
 * même origine et les mêmes pièces, même si le fil a été créé entre les deux. */
export function historiquePourEnvoi(
  precedents: readonly Msg[],
  value: string,
  outgoingAttachments: ChatAttachment[],
  automatique?: boolean,
  tentative?: symbol
): Msg[] {
  const demande: Msg = {
    role: 'user',
    content: value,
    ...(automatique && { automatique: true }),
    ts: Date.now(),
    attachments: outgoingAttachments.map(({ name, mimeType, size, kind, content, thumbnail }) => ({
      name,
      mimeType,
      size,
      ...(kind === 'image' && { content }),
      ...(thumbnail && { thumbnail })
    }))
  }
  const reponse = hydrateStoredAssistant({ content: '', parts: [], status: 'streaming' })
  if (tentative) {
    apercusCouncil.set(demande, tentative)
    apercusCouncil.set(reponse, tentative)
  }
  return [...precedents, demande, reponse]
}

/** La liste des fils avec celui qui vient de naître : ses modèles gravés, son dossier, en tête. */
export function avecLeFilNeuf(
  courant: Conv[],
  creee: { id: string },
  { modeleChoisi, modeleSousAgents }: ChoixDeCreation,
  dossier: string | null
): Conv[] {
  const modeles = {
    ...(modeleChoisi ? { modeleChoisi } : {}),
    ...(modeleSousAgents ? { modeleSousAgents } : {})
  }
  // Un rafraîchissement de la liste a pu l'y mettre pendant sa création : il ne manque que ses modèles.
  if (courant.some((conv) => conv.id === creee.id))
    return courant.map((conv) => (conv.id === creee.id ? { ...conv, ...modeles } : conv))
  const neuf = {
    ...creee,
    ...modeles,
    ...(dossier ? { projectPath: dossier } : {}),
    updatedAt: Date.now()
  }
  return [neuf as Conv, ...courant]
}

/**
 * La LISTE se reordonne au meme instant que le fil. Sans cela, la recence utilisee par la barre
 * laterale (`lastUserMessageAt`) n'arrive qu'au refresh diffuse par le main, donc la conversation
 * ou l'on vient d'ecrire ne remontait pas en tete — constate le 2026-08-30, capture a l'appui.
 * Valeur OPTIMISTE assumee : le prochain rafraichissement du store l'ecrase par la vraie date.
 */
function remonterDansLaListe(
  { convsRef, setConvs }: Pick<ToursEtEnvoiCtx, 'convsRef' | 'setConvs'>,
  id: string
): void {
  const ecritA = Date.now()
  const rafraichir = (liste: Conv[]): Conv[] =>
    liste.map((conversation) =>
      conversation.id === id
        ? { ...conversation, lastUserMessageAt: ecritA, updatedAt: ecritA }
        : conversation
    )
  convsRef.current = rafraichir(convsRef.current)
  setConvs(rafraichir)
}

type AtterrissageCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeRef'
  | 'dernierScrollTopRef'
  | 'followTailRef'
  | 'gesteLecteurRef'
  | 'positionARestaurerRef'
  | 'scrollRef'
  | 'setAtterrissageDemande'
  | 'setHasNewActivity'
  | 'setScrolledAwayFromTail'
>

/**
 * ENVOYER remet a zero les signaux d'alerte du fil : le lecteur veut voir sa reponse, pas un
 * bouton « il y a du nouveau » herite d'avant l'envoi. La DESCENTE elle-meme reste pilotee par
 * l'effet sur `messages` de ChatView.
 *
 * Defaut vecu le 2026-09-06, RESOLU AILLEURS : « quand je prompt ca met pas la vue sur le
 * dernier message, je suis oblige de scroll down ». Une premiere tentative armait ici
 * `descenteEnVolRef` ; elle a ete retiree car elle faisait tomber `ChatView.behavior` « un
 * message arrive juste avant un scroll vers le haut ne ramene pas l'utilisateur en bas » —
 * armer la descente a l'envoi confisque au lecteur le droit de remonter aussitot apres.
 * La cause a ete localisee dans le gestionnaire `onScroll` : un defilement SANS geste de
 * lecture y coupait le suivi du bas. Le correctif est la-bas, pas ici ; temoin :
 * `ChatView.descente-envoi.test.tsx`.
 */
function atterrirSurLEnvoi(ctx: AtterrissageCtx, id: string | null, automatique: boolean): void {
  ctx.followTailRef.current = suiviDuBasApresEnvoi({
    suivaitLeBas: ctx.followTailRef.current,
    envoiAutomatique: automatique
  })
  if (!ctx.followTailRef.current || !ctx.scrollRef.current) return
  if (id && id !== ctx.activeRef.current) return
  ctx.gesteLecteurRef.current = false
  ctx.dernierScrollTopRef.current = ctx.scrollRef.current.scrollTop
  ctx.setHasNewActivity(false)
  ctx.setScrolledAwayFromTail(false)
  /*
   * ENVOYER VAUT DEMANDE D'ATTERRISSAGE. Deux trous restaient, tous deux vecus comme « ca me
   * scroll pas sur mon message » :
   *   - une REPRISE DE LECTURE encore en attente (on vient d'ouvrir le fil au milieu) : l'effet
   *     de descente prenait sa branche de restauration et REMONTAIT au lieu de descendre ;
   *   - un fil dont le tableau de messages ne change pas d'IDENTITE au moment de l'envoi :
   *     l'effet, qui depend de `messages`, ne se rejouait jamais et personne ne descendait.
   * Envoyer un message dit sans ambiguite ou le lecteur veut etre : en bas, sur ce qu'il envoie.
   *
   * ... ET LA POSITION RETENUE SUR LE DISQUE PART AVEC (2026-10-23 : « quand j'envoie
   * le message ca doit me scroll down la conv »). Annuler la seule reprise EN ATTENTE ne suffisait
   * pas : le `refresh` du fil emis juste apres l'envoi (il est retitre a chaque message) repasse
   * par `loadConv`, qui relisait la position retenue avant l'envoi et y REMONTAIT le fil ~1 s
   * apres la descente. Temoin : `ChatView.descente-envoi-rechargement.test.tsx`.
   */
  ctx.positionARestaurerRef.current = null
  if (ctx.activeRef.current) oublierPositionLecture(ctx.activeRef.current)
  ctx.setAtterrissageDemande((tour) => tour + 1)
}

type BrouillonCtx = Pick<ToursEtEnvoiCtx, 'setDraftAttachments' | 'setDraftError' | 'setDraftInput'>

/** Commit VISUEL avant tout await : Entrée vide le composer et affiche le prompt sans exposer
 * la latence du classifieur de routage. Ce commit reste local jusqu'à pilotChat. */
export function afficherLaDemande(
  ctx: AtterrissageCtx &
    BrouillonCtx &
    Pick<
      ToursEtEnvoiCtx,
      'convsRef' | 'liveMessagesRef' | 'publierFil' | 'setConversationBusy' | 'setConvs'
    >,
  envoi: EnvoiPrepare,
  value: string,
  precedents: readonly Msg[],
  automatique = false,
  tentative?: symbol
): void {
  const { sourceConversationId: id, sendDraftKey } = envoi
  const apercu = historiquePourEnvoi(
    precedents,
    value,
    envoi.outgoingAttachments,
    automatique,
    tentative
  )
  if (id) ctx.liveMessagesRef.current.set(id, apercu)
  ctx.publierFil(id, apercu)
  if (id) remonterDansLaListe(ctx, id)
  if (!envoi.keepComposerDraft) {
    ctx.setDraftInput(sendDraftKey, '')
    ctx.setDraftAttachments(sendDraftKey, () => [])
    ctx.setDraftError(sendDraftKey, null)
  }
  atterrirSurLEnvoi(ctx, id, automatique)
  if (id) ctx.setConversationBusy(id, true)
}

type MessageEnvoye = {
  role: 'user' | 'assistant'
  content: string
  attachments?: ChatAttachment[]
  council?: SendOptions['council']
  tentativeCouncil?: string
  automatique?: boolean
  suiteDuModeAuto?: boolean
}

/**
 * LES PIECES JOINTES DES TOURS PASSES TRAVERSENT L'IPC.
 *
 * Avant, l'historique transmis ne portait que `{ role, content }` : le process principal ne voyait que
 * les pieces jointes du message COURANT. Une image jointe au tour 1 etait donc invisible au tour 2 —
 * mesure le 2026-08-27, avec la trace de prompt pour preuve : le tour 2 ne portait AUCUN chemin de
 * piece jointe.
 *
 * Miniature seulement, et jamais le binaire : voir `pieceJointePasseePourLeFil`. Le message
 * courant, lui, garde son original — `chargeDuTour` le rattache apres coup.
 */
function messageTransmis(m: Msg): MessageEnvoye {
  if (m.role === 'user') {
    const passees = (m.attachments ?? [])
      .map((piece) => pieceJointePasseePourLeFil(piece))
      .filter((piece): piece is NonNullable<typeof piece> => piece !== undefined)
    return {
      role: 'user',
      content: m.content,
      ...(passees.length ? { attachments: passees as ChatAttachment[] } : {})
    }
  }
  const content = m.parts
    .map((p) => {
      if (p.kind === 'text') return p.text
      // Reste en français : historique transmis à l'agent, pas un texte de l'écran.
      if (p.kind === 'artifact') return `[artefact ${p.artifact.name}]`
      if (p.kind === 'error') return `⚠️ ${p.message}`
      return `[a exécuté ${p.name}${p.ok === false ? ' (échec)' : ''}]`
    })
    .join('\n')
  return { role: 'assistant', content }
}

/** Ce qui part au processus principal : le fil SANS la réponse vide qu'on vient d'afficher. */
export function chargeDuTour(
  history: readonly Msg[],
  outgoingAttachments: ChatAttachment[],
  contenuOuSources: string | MentionSources,
  council?: SendOptions['council'],
  automatique?: boolean,
  tentativeCouncil?: string,
  suiteDuModeAuto?: boolean
): MessageEnvoye[] {
  const payload = history.slice(0, -1).map(messageTransmis)
  const demande = payload[payload.length - 1]
  demande.attachments = outgoingAttachments
  if (council) demande.council = council
  if (council && tentativeCouncil) demande.tentativeCouncil = tentativeCouncil
  if (automatique) demande.automatique = true
  if (suiteDuModeAuto) demande.suiteDuModeAuto = true
  // Mentions `@run:` / `@fichier:` : le fil garde le texte TAPÉ (lisible), le prompt ENVOYÉ porte
  // en plus le bloc de cibles résolues — désigner au lieu de décrire, sans polluer l'affichage.
  demande.content =
    typeof contenuOuSources === 'string'
      ? contenuOuSources
      : resolveMentionsForSend(demande.content, contenuOuSources)
  return payload
}

export type RepriseAFaire = { tentative: number; attenteMs: number; ancre?: string }

/**
 * Point de copie d'une reprise : le dernier message DÉJÀ ENREGISTRÉ avant la demande. La copie
 * s'arrête donc juste avant elle, et la reprise la rejoue proprement.
 */
export const ancreDeCopie = (precedents: readonly Msg[]): string | undefined =>
  precedents.findLast((m) => m.messageId)?.messageId

const repriseAFaire = (
  decision: DecisionRepriseSurcharge,
  ancre: string | undefined
): RepriseAFaire | null =>
  decision.action === 'forker-et-reprendre'
    ? { tentative: decision.tentative, attenteMs: decision.attenteMs, ancre }
    : null

export const texteDErreur = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Le tour n'a pas abouti : le fil dit pourquoi. Surcharge du modèle : la reprise se décide ICI, et
 * s'exécute après la clôture du tour. Elle ne se fait JAMAIS en silence : le fil dit qu'elle part,
 * ou qu'on renonce.
 */
export function recevoirLeRefus(
  { patchLast }: Pick<ToursEtEnvoiCtx, 'patchLast'>,
  convId: string,
  res: { ok: boolean; cancelled?: boolean; error?: string },
  tentativesDejaFaites: number | null,
  ancre: string | undefined
): RepriseAFaire | null {
  const decision =
    tentativesDejaFaites === null
      ? null
      : deciderRepriseSurcharge({
          ok: res.ok,
          cancelled: res.cancelled === true,
          erreur: res.error,
          tentativesDejaFaites
        })
  const reprise = decision && repriseAFaire(decision, ancre)
  const plafondAtteint = decision?.action === 'renoncer' && decision.raison === 'plafond-atteint'
  const cause = res.error ?? 'erreur'
  const suite = reprise
    ? ` — ${libelleReprise(reprise.tentative)}`
    : plafondAtteint
      ? ` — ${libelleRenoncement()}`
      : ''
  patchLast(convId, (m) => {
    m.status = res.cancelled ? 'cancelled' : 'failed'
    m.done = true
    // Part d'ERREUR structurée (et non plus un `⚠️ …` texte, que rien ne distinguait d'une
    // réponse du modèle) : cause + message, rendus par un bloc `role="alert"` dédié.
    if (!res.cancelled) m.parts.push({ kind: 'error', cause: 'turn', message: cause + suite })
  })
  return reprise
}

/** Le tour repris peut avoir un récapitulatif déjà clos après sa réponse en cours.
 * La dernière bulle n'est donc pas une preuve d'inactivité. */
export async function tourActifApresRefus(id: string): Promise<boolean> {
  try {
    return (await window.api.pilotChatActive?.(id))?.active === true
  } catch (erreur) {
    traceSilentFailure('conseil-tour-actif', erreur)
    // La veille des tours libérera le fil dès que le processus principal confirmera sa fin.
    return true
  }
}

/** Un conseil qui n'est pas parti a pu tout de même afficher un aperçu. Une copie
 * par patchLast peut contenir des événements du tour repris pendant le contrôle. */
function sansApercuCouncil(actuel: Msg[], precedents: Msg[], tentative: symbol): Msg[] {
  const provisoire = (m: Msg): boolean => apercusCouncil.get(m) === tentative
  const suite = actuel.find((m) => m.role === 'assistant' && provisoire(m))
  const fil = actuel.filter((m) => !provisoire(m))
  if (suite?.role !== 'assistant') return fil
  if (!suite.parts.length && !suite.turnId && !suite.reasoning && !suite.done) return fil

  // Ne rattacher qu'à un tour identifié. Si la réponse a été remplacée, conserver
  // les événements sans les attribuer à une autre demande.
  const repris = precedents.findLast((m) => m.role === 'assistant' && !m.done)
  const cible = suite.turnId ?? (repris?.role === 'assistant' ? repris.turnId : undefined)
  const index = fil.findLastIndex((m) => m.role === 'assistant' && !!cible && m.turnId === cible)
  const avant = fil[index]
  if (avant?.role !== 'assistant') return actuel.filter((m) => !provisoire(m) || m === suite)
  fil[index] = { ...avant, ...suite, parts: [...avant.parts, ...suite.parts] }
  return fil
}

/** Une création impossible et un refus avant inscription rendent le même brouillon. */
export function rendreCouncil(
  ctx: Pick<
    ToursEtEnvoiCtx,
    | 'vueMonteeRef'
    | 'liveMessagesRef'
    | 'publierFil'
    | 'setConversationBusy'
    | 'setConversationInterrupting'
    | 'composerDraftsRef'
    | 'conserverConseil'
    | 'signalerConseil'
    | 'setDraftInput'
  >,
  id: string,
  precedents: Msg[],
  retour: {
    tentative: symbol
    idEnvoi?: string
    tourActif: boolean
    saisie: string
    brouillon?: ComposerDraft
    membres?: SendOptions['council']
    turnId: string
    motif?: string
  }
): void {
  const { tentative, tourActif, saisie, brouillon, membres, turnId, motif } = retour
  if (!ctx.vueMonteeRef.current) return
  if (retour.idEnvoi) ctx.signalerConseil(id, false, retour.idEnvoi)
  if (id !== NEW_DRAFT_KEY) {
    const actuel = ctx.liveMessagesRef.current.get(id)
    const fil = actuel ? sansApercuCouncil(actuel, precedents, tentative) : precedents
    ctx.liveMessagesRef.current.set(id, fil)
    ctx.publierFil(id, fil)
    if (!tourActif) {
      ctx.setConversationBusy(id, false)
      ctx.setConversationInterrupting(id, false)
    }
  }
  if (!membres) return
  // Remplacer la place réservée en une écriture, même si la file est déjà pleine.
  // La remise dans un champ libre la consommera avec l'identifiant définitif du refus.
  if (retour.idEnvoi)
    memoriserRefus({ fil: id, saisie, turnId, membres, motif }, undefined, retour.idEnvoi)
  if (
    brouillon?.input ||
    brouillon?.lectures ||
    brouillon?.attachments.length ||
    ctx.composerDraftsRef.current.get(id) !== brouillon
  ) {
    ctx.conserverConseil({ fil: id, saisie, turnId, membres, motif })
    return
  }
  ctx.setDraftInput(id, saisie, { refus: { turnId, membres, motif } })
}

/** L'envoi a échoué AVANT de partir : le fil et la saisie redeviennent ce qu'ils étaient. */
export function rendreLaDemande(
  ctx: BrouillonCtx &
    Pick<ToursEtEnvoiCtx, 'liveMessagesRef' | 'publierFil' | 'setConversationBusy'>,
  envoi: EnvoiPrepare,
  demande: { value: string; precedents: Msg[]; convId: string | null },
  error: unknown
): void {
  const { sourceConversationId, sendDraftKey, outgoingAttachments } = envoi
  const { convId, precedents } = demande
  if (sourceConversationId) {
    ctx.liveMessagesRef.current.set(sourceConversationId, precedents)
    ctx.setConversationBusy(sourceConversationId, false)
  }
  if (convId && convId !== sourceConversationId) {
    ctx.liveMessagesRef.current.delete(convId)
    ctx.setConversationBusy(convId, false)
  }
  ctx.publierFil(sourceConversationId, precedents)
  ctx.setDraftInput(sendDraftKey, demande.value)
  ctx.setDraftAttachments(sendDraftKey, () => outgoingAttachments)
  ctx.setDraftError(sendDraftKey, texteFil('envoi.impossible', { raison: texteDErreur(error) }))
}

/** L'envoi était parti : la panne s'écrit dans le fil, la saisie n'est pas rendue. */
export function noterLaPanne(
  { patchLast, signalerConseil }: Pick<ToursEtEnvoiCtx, 'patchLast' | 'signalerConseil'>,
  convId: string,
  error: unknown,
  tentative?: string
): void {
  if (tentative) signalerConseil(convId, false, tentative)
  patchLast(convId, (m) => {
    m.status = 'failed'
    m.done = true
    m.parts.push({ kind: 'error', cause: 'send', message: texteDErreur(error) })
  })
}

const deuxImages = (): Promise<void> =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )

/**
 * Le texte que la personne a sous les yeux. La vue a pu être REMONTÉE pendant le tour : sa copie du
 * fil est alors morte et ne garde que le début de la réponse (12 « Réponse affichée » tronquées sur
 * 50, 2026-10-12). On lit celle de la vue montée, qui a reçu toute la suite.
 */
function texteAffiche(
  { liveMessagesRef, vueMonteeRef }: Pick<ToursEtEnvoiCtx, 'liveMessagesRef' | 'vueMonteeRef'>,
  convId: string
): string {
  const filAffiche =
    (vueMonteeRef.current ? undefined : filDeLaVueMontee(convId)) ??
    liveMessagesRef.current.get(convId) ??
    []
  return (
    filAffiche
      .findLast((message): message is AsstMsg => message.role === 'assistant')
      ?.parts.filter((part) => part.kind === 'text')
      .map((part) => part.text)
      .join('\n') ?? ''
  )
}

/**
 * Le tour s'est-il CLOS sans erreur en ne rendant QUE l'incident du fournisseur ? Mesuré le
 * 2026-09-03 : la surcharge est arrivée dans le TEXTE de la réponse, pas dans `error`. Le tour
 * comptait pour un succès, et l'utilisateur devait retaper sa demande. C'est la même perte qu'un
 * échec : la MÊME porte la juge, avec le texte rendu — jamais une règle parallèle.
 */
function surchargeRendueEnTexte(
  { patchLast }: Pick<ToursEtEnvoiCtx, 'patchLast'>,
  convId: string,
  texteRendu: string,
  tentativesDejaFaites: number,
  ancre: string | undefined
): RepriseAFaire | null {
  const reprise = repriseAFaire(
    deciderRepriseSurcharge({ ok: true, cancelled: false, texteRendu, tentativesDejaFaites }),
    ancre
  )
  if (!reprise) return null
  patchLast(convId, (m) => {
    m.status = 'failed'
    m.parts.push({
      kind: 'error',
      cause: 'turn',
      message: `${texteRendu.trim()} — ${libelleReprise(reprise.tentative)}`
    })
  })
  return reprise
}

/** Clôt le tour affiché, puis rend la reprise à faire : celle déjà décidée, ou celle que le texte
 * rendu révèle. Un tour toujours vivant côté main n'est pas clos. */
export async function cloreLeTour(
  ctx: Pick<
    ToursEtEnvoiCtx,
    'liveMessagesRef' | 'patchLast' | 'setConversationBusy' | 'vueMonteeRef'
  >,
  convId: string,
  dejaDecidee: RepriseAFaire | null,
  tentativesDejaFaites: number | null,
  ancre: string | undefined
): Promise<RepriseAFaire | null> {
  // Les derniers événements pilote peuvent encore être EN VOL (IPC) quand la promesse
  // se résout : on les laisse se réduire AVANT de finaliser et de couper la garde busy,
  // sinon la fin de la réponse est silencieusement perdue (course busy-flag).
  await deuxImages()
  // Toujours vivant cote main : rien a clore, la fin viendra par ses propres evenements.
  if (await tourEncoreVivant(ctx, convId)) return dejaDecidee
  ctx.patchLast(convId, (m) => {
    if (m.status === 'streaming') m.status = 'interrupted'
    m.done = true
    // Un tour annulé/interrompu porte désormais son propre libellé terminal (msg-terminal) :
    // le remplissage « aucune réponse » ferait doublon et masquerait la vraie raison.
    if (m.parts.length === 0 && m.status !== 'cancelled' && m.status !== 'interrupted')
      m.parts.push({ kind: 'text', text: texteFil('fil.aucuneReponse') })
  })
  ctx.setConversationBusy(convId, false)
  await deuxImages()
  const affiche = texteAffiche(ctx, convId)
  if (affiche.trim()) await window.api.markResponseDisplayed(convId, affiche)
  if (tentativesDejaFaites === null) return null
  return dejaDecidee ?? surchargeRendueEnTexte(ctx, convId, affiche, tentativesDejaFaites, ancre)
}

/** La copie du fil, ouverte juste avant la demande. Impossible : on rejoue dans le fil d'origine. */
async function copierAvantLaDemande(
  { loadConv, setConvs }: Pick<ToursEtEnvoiCtx, 'loadConv' | 'setConvs'>,
  conversationId: string,
  ancre: string
): Promise<string> {
  try {
    const copie = (await window.api.conversationsFork(conversationId, ancre)) as Conv | undefined
    const fraiches = (await window.api.conversations()) as Conv[]
    setConvs(fraiches)
    const ouverte = copie?.id ? fraiches.find((c) => c.id === copie.id) : undefined
    if (!ouverte) return conversationId
    await loadConv(ouverte)
    return ouverte.id
  } catch {
    // Copie impossible : on rejoue dans la conversation d'origine plutôt que d'abandonner.
    return conversationId
  }
}

/**
 * REPRISE APRÈS SURCHARGE DU MODÈLE (529) — demande utilisateur du 2026-09-03 : « quand le modèle
 * renvoie une erreur 529, forke la conversation et reprends (max 3 tentatives) ».
 *
 * Le fournisseur a refusé de répondre : la demande, elle, est intacte. On la rejoue dans une COPIE
 * de la conversation — l'original garde la trace de l'échec, la copie repart propre juste avant la
 * demande. La décision (est-ce une surcharge ? reste-t-il des reprises ?) vit dans
 * `shared/reprise-surcharge.ts`, pure et testée ; ici on ne fait que l'appliquer.
 */
export async function relancerApresSurcharge(
  ctx: Pick<ToursEtEnvoiCtx, 'loadConv' | 'setConvs'> & { send: Envoyer },
  conversationId: string,
  texte: string,
  pieces: ChatAttachment[],
  reprise: RepriseAFaire,
  origineRejouee: SendOptions['origineRejouee']
): Promise<void> {
  // Le CLI a déjà retenté ~10 fois pendant 2-3 min : repartir dans la seconde retomberait sur la
  // même surcharge. L'attente croît d'une reprise à l'autre.
  await attendreAvantReprise(reprise.attenteMs)
  const cible = reprise.ancre
    ? await copierAvantLaDemande(ctx, conversationId, reprise.ancre)
    : conversationId
  await ctx.send(texte, {
    targetConversationId: cible,
    keepComposerDraft: true,
    automatique: true,
    piecesJointesImposees: pieces,
    origineRejouee,
    repriseSurcharge: reprise.tentative
  })
}
