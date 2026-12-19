import { askEnAttente } from './chat-message-keys'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import { origineDeLEnvoi, type Envoyer } from './chat-view-envoi-etapes'
import { parseBtw } from './chat-view-model'
import { texteFil, traceSilentFailure } from './chat-view-outils'
import type {
  ChatAttachment,
  DirectiveReceipt,
  QueuedDirective,
  SendOptions
} from './chat-view-types'

/** ÉCRIRE PENDANT UN TOUR : le message oriente le tour en cours, ou attend sa fin sans se perdre. */

type OrientationCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeId'
  | 'activeRef'
  | 'busy'
  | 'busyConversationsRef'
  | 'composerDraftKeyRef'
  | 'conseilsActifs'
  | 'enqueueMessage'
  | 'getComposerDraft'
  | 'journaliserSaisie'
  | 'liveMessagesRef'
  | 'liveRuns'
  | 'nextQueueEntryIdRef'
  | 'retirerDirectiveReceipt'
  | 'setDirectiveReceipt'
  | 'setDraftAttachments'
  | 'setDraftError'
  | 'setDraftInput'
  | 'texteDuComposer'
> & { send: Envoyer }

type Attente = Pick<DirectiveReceipt, 'attenteMotif' | 'commande'>

/** Ce que l'app principale a fait d'une directive. `refus` voulu ≠ `panne` de l'envoi. */
type IssueDeLaDirective =
  { genre: 'ecrite' | 'acceptee' | 'panne' } | { genre: 'refus'; attente: Attente }

// fix-ok: la consigne rendue en fin de tour perdait l’origine dès l’appel à injectDirective.
async function injecter(
  id: string,
  text: string,
  options?: SendOptions
): Promise<IssueDeLaDirective> {
  try {
    const issue = options?.suiteDuModeAuto
      ? await window.api.injectDirective(id, text, undefined, 'mode-auto')
      : await window.api.injectDirective(id, text)
    // Le main ECRIT desormais un vrai message pour la directive acceptee et rend son identifiant.
    // C'est ce qui manquait : le recu ne vivait qu'en memoire de l'ecran, un rechargement l'effacait
    // et le texte disparaissait (2026-09-01).
    if (issue?.ok === true) return { genre: issue.messageId ? 'ecrite' : 'acceptee' }
    // REFUS VOULU ≠ PANNE : l'app principale refuse EXPRÈS d'ajouter une commande de skill
    // à un tour en cours, et le dit. Seule une exception de l'IPC est une vraie erreur d'envoi.
    if (issue?.motif === 'commande' && issue.commande)
      return { genre: 'refus', attente: { attenteMotif: 'commande', commande: issue.commande } }
    return {
      genre: 'refus',
      attente: issue?.motif === 'hors-tour' ? { attenteMotif: 'hors-tour' } : {}
    }
  } catch (error) {
    traceSilentFailure('inject-directive:btw', error)
    return { genre: 'panne' }
  }
}

/**
 * L'issue HONNETE d'une injection acceptee.
 *
 * `injectDirective` repond `ok` des que la directive est empilee et qu'un tour est actif. Mais un
 * RUN ne peut pas la lire : le pilote ne draine les directives qu'entre deux de ses iterations, et
 * pendant une orchestration il est bloque dans l'appel `orchestrate` — l'orchestrateur n'ayant
 * aucune prise dessus. Annoncer « Oriente » ici est ce qui faisait dire « j'ai oriente et rien ne
 * se passe » (20/08). On distingue donc les deux cas au lieu de les confondre.
 */
function statutDuRecu(
  ctx: OrientationCtx,
  id: string,
  genre: Exclude<IssueDeLaDirective['genre'], 'ecrite'>
): 'sent' | 'differee' | 'failed' | 'attente' {
  if (genre === 'panne') return 'failed'
  if (genre === 'refus') return 'attente'
  return ctx.liveRuns[id]?.status === 'running' ? 'differee' : 'sent'
}

/**
 * PIECES JOINTES : elles partent AVEC l'injection, dans le tour en cours (2026-09-23). Avant,
 * le message attendait la fin du tour en file, et l'utilisateur voyait « rien envoye » pendant
 * des minutes. Si l'injection est refusee, le repli reste la file AVEC les pieces jointes.
 */
async function orienterAvecPieces(
  ctx: OrientationCtx,
  id: string,
  text: string,
  jointes: ChatAttachment[],
  mode: QueuedDirective['mode']
): Promise<void> {
  let accepte = false
  try {
    accepte = (await window.api.injectDirective(id, text, jointes))?.ok === true
  } catch (error) {
    traceSilentFailure('inject-directive:pieces-jointes', error)
  }
  if (!accepte) ctx.enqueueMessage(id, text, mode, jointes)
}

/**
 * REÇU, comme `steerWithoutInterrupt` : les deux chemins appellent la MÊME IPC `injectDirective`,
 * et seul l'autre en rendait compte. Sans ce reçu, le texte quittait le composer et RIEN
 * n'apparaissait dans le fil — d'où « je clique et ça devrait m'envoyer le message et me donner une
 * réponse ». Une divergence entre deux chemins du même mécanisme, pas un oubli isolé.
 */
async function orienterLeTexte(
  ctx: OrientationCtx,
  id: string,
  text: string,
  mode: QueuedDirective['mode'],
  reponse: boolean,
  options?: SendOptions
): Promise<void> {
  // Même compteur que la file : un reçu et une entrée de file ne doivent jamais partager un id,
  // sinon le repli en file (ci-dessous) écraserait le reçu qu'on vient de poser.
  const entry: QueuedDirective = { id: ctx.nextQueueEntryIdRef.current++, text, mode }
  ctx.setDirectiveReceipt(id, entry, 'sending', reponse)
  const issue = await injecter(id, text, options)
  if (issue.genre === 'ecrite') {
    // Le fil porte le texte pour de bon : le recu provisoire ferait doublon.
    ctx.retirerDirectiveReceipt(id, entry.id)
    return
  }
  // Repli explicite : l'injection a échoué → file d'attente (drainée en fin de tour), rien n'est perdu.
  if (issue.genre !== 'acceptee')
    ctx.enqueueMessage(
      id,
      text,
      mode,
      undefined,
      options?.suiteDuModeAuto ? { suiteDuModeAuto: true } : undefined
    )
  const attente = issue.genre === 'refus' ? issue.attente : {}
  ctx.setDirectiveReceipt(id, entry, statutDuRecu(ctx, id, issue.genre), reponse, attente)
}

/**
 * `/btw <texte>` — parité CLAUDE CODE : écrire pendant que l'agent travaille LIVRE le message
 * DANS LE TOUR EN COURS (drainé à l'itération suivante du pilote), sans l'interrompre. Ce n'est
 * donc PAS une mise en file : l'agent en tient compte immédiatement.
 * Repli : si l'injection échoue (tour non injectable), on enfile pour ne rien perdre.
 * Idle (aucun tour) → envoi normal.
 */
export async function submitBtw(
  ctx: OrientationCtx,
  body: string,
  // Mode du REPLI en file si l'injection échoue. `/btw` garde 'btw' (« celui-là passe en dernier ») ;
  // un message ORDINAIRE tapé pendant le tour doit, lui, retomber en file NORMALE — sinon le repli
  // le marquait btw et l'ordre de la file mentait sur ce que l'utilisateur avait tapé.
  repli: 'btw' | 'normal' = 'btw',
  /** Ce texte repond a une question `ask` — le reçu doit dire « Répondu », pas « Orienté ». */
  reponse = false,
  /**
   * CIBLE explicite : en mosaique, la fenetre qui oriente n'est pas forcement la conversation
   * ACTIVE. Sans elle, « Orienter » d'une case n'injectait nulle part (onQueue etait un no-op).
   */
  cible?: string,
  options?: SendOptions
): Promise<void> {
  const mode: QueuedDirective['mode'] = repli === 'btw' ? 'btw' : undefined
  const text = body.trim()
  const cleDraft = cible ?? ctx.composerDraftKeyRef.current
  const id = cible ?? ctx.activeRef.current
  if (!id) return
  const occupe = cible ? ctx.busyConversationsRef.current.has(cible) : ctx.busy
  const jointes = options?.keepComposerDraft ? [] : ctx.getComposerDraft(cleDraft).attachments
  if (!text && jointes.length === 0) {
    ctx.setDraftInput(cleDraft, '') // "/btw" seul → rien à injecter, on nettoie
    return
  }
  if (!occupe) {
    // aucun tour en cours → le texte part comme message normal
    void ctx.send(text, cible ? { ...options, targetConversationId: cible } : options)
    return
  }
  // Le conseil n'a aucun point de lecture des interventions. Une injection écrirait
  // le message dans le fil puis le remettrait en file une seconde fois à la clôture.
  if (ctx.conseilsActifs.has(id)) {
    if (ctx.getComposerDraft(cleDraft).lectures) {
      ctx.setDraftError(cleDraft, texteFil('council.lectureSuite'))
      return
    }
    if (ctx.enqueueMessage(id, body, mode, jointes, { apresConseil: true }) === false) return
    if (ctx.getComposerDraft(cleDraft).error) ctx.setDraftError(cleDraft, null)
    if (!options?.keepComposerDraft) ctx.setDraftInput(cleDraft, '')
    if (jointes.length) ctx.setDraftAttachments(cleDraft, () => [])
    return
  }
  // AVANT le vidage du composer : passé cette ligne, ce texte n'existe plus nulle part ailleurs.
  ctx.journaliserSaisie(id, text, 'orientation', origineDeLEnvoi(options))
  if (!options?.keepComposerDraft) ctx.setDraftInput(cleDraft, '')
  if (jointes.length === 0) return orienterLeTexte(ctx, id, text, mode, reponse, options)
  ctx.setDraftAttachments(cleDraft, () => [])
  return orienterAvecPieces(ctx, id, text, jointes, mode)
}

/**
 * PARITÉ claude.exe (demande du 2026-08-21) : le message tapé pendant un tour ORIENTE le tour en
 * cours, il n'est PLUS mis en file. C'est exactement le chemin `/btw` — même IPC `injectDirective`,
 * même reçu — donc plus deux comportements pour un seul geste. La file survit uniquement comme
 * REPLI de `submitBtw` quand l'injection est refusée (rien n'est perdu), et ses actions manuelles
 * (🧭 Orienter, ⏹ Interrompre et envoyer) restent disponibles sur ces entrées de repli.
 */
export function queueCurrentMessage(ctx: OrientationCtx): void {
  const { activeId } = ctx
  if (!activeId) return
  const input = ctx.texteDuComposer()
  // IMAGE SEULE pendant un tour : `trim()` seul jetait le geste en silence — le composer gardait
  // l'image, rien ne partait, et le message n'arrivait jamais (constate le 2026-09-17). Une piece
  // jointe EST un message, meme sans texte : elle part en file avec le tour en cours.
  const { attachments } = ctx.getComposerDraft(ctx.composerDraftKeyRef.current)
  if (!input.trim() && attachments.length === 0) return
  // Une question `ask` encore ouverte au bout du fil : ce texte y REPOND, meme tape a la main.
  // Sans ce test, seul le clic sur un bouton comptait comme reponse et le reçu disait « Orienté ».
  void submitBtw(
    ctx,
    input,
    'normal',
    askEnAttente(ctx.liveMessagesRef.current.get(activeId) ?? [])
  )
}

/** True (et déclenche submitBtw) si le composer commence par `/btw` ; sinon false (submit normal). */
export function handleBtw(ctx: OrientationCtx): boolean {
  const parsed = parseBtw(ctx.texteDuComposer())
  if (!parsed.isBtw) return false
  void submitBtw(ctx, parsed.body)
  return true
}
