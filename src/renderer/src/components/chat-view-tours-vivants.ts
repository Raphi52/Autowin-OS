import { useEffect, useEffectEvent } from 'react'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import { STOP_REARMEMENT_MS, TOUR_VIVANT_SONDE_MS } from './chat-view-outils'
import type { AsstMsg } from './chat-view-types'

/** LES TOURS DÉCLARÉS VIVANTS : savoir s'ils tournent encore, les arrêter, libérer ceux qui sont morts. */

/**
 * Le tour tourne-t-il ENCORE cote processus principal alors que sa promesse d'envoi est revenue ?
 *
 * Symptome vecu (2026-09-23) : « Reponse interrompue avant la fin » s'affichait, puis la
 * reponse repartait toute seule. Cause : les `finally` d'envoi et de reprise marquaient le tour
 * `interrupted` sur la seule fin de la promesse, sans demander a l'autorite (`pilotChatActive`)
 * si le tour vivait encore — puis `resumed`/les deltas le rallumaient. Choix utilisateur : garder
 * le tour « en cours » jusqu'a sa vraie fin. Un tour reellement mort est clos par la VEILLE
 * (deux sondes negatives -> `libererTourFantome`). Sonde absente/en echec = pas de preuve de vie.
 */
export async function tourEncoreVivant(
  { liveMessagesRef }: Pick<ToursEtEnvoiCtx, 'liveMessagesRef'>,
  id: string
): Promise<boolean> {
  const dernier = liveMessagesRef.current
    .get(id)
    ?.findLast((message): message is AsstMsg => message.role === 'assistant')
  if (!dernier || dernier.done || dernier.status !== 'streaming') return false
  try {
    return (await window.api.pilotChatActive?.(id))?.active === true
  } catch {
    return false
  }
}

type LiberationCtx = Pick<
  ToursEtEnvoiCtx,
  | 'busyConversationsRef'
  | 'patchLast'
  | 'sendLocksRef'
  | 'setConversationBusy'
  | 'setConversationInterrupting'
>

/**
 * TOUR FANTOME : le renderer se croit occupe, le main dit que rien ne tourne.
 *
 * `os:pilotChat:cancel` rend `{ ok: pilotAborted || orchestrationAborted }` : un `ok: false` n'est
 * pas un echec d'annulation, c'est la PREUVE — venant du processus qui detient la verite — qu'il
 * n'y avait aucun tour ni orchestration a couper. Cette reponse etait jetee : on ne relachait que
 * le libelle « Arret… » en laissant `busy` arme. Consequences vecues par l'utilisateur le 20/08 :
 * l'indicateur « 1 action en cours » restait colle alors que le panneau Sous-agents etait vide,
 * les messages tapes partaient EN FILE au lieu d'etre envoyes, et le bouton Stop ne pouvait plus
 * rien debloquer — la conversation etait definitivement muette.
 *
 * On passe par `patchLast`, l'entonnoir unique : `done = true` y declenche `settleIfDone`, donc les
 * actions sans issue deviennent `interrupted` et cessent de se lire « en cours ». L'issue ne
 * viendra jamais — le dire est la verite, la maquiller en echec constate (`ok: false`) serait faux.
 */
function libererTourFantome(ctx: LiberationCtx, id: string): void {
  ctx.setConversationInterrupting(id, false)
  if (!ctx.busyConversationsRef.current.has(id)) return
  ctx.setConversationBusy(id, false)
  /**
   * Le VERROU D'ENVOI aussi, sans quoi la conversation reste muette par un autre chemin.
   *
   * `sendLocksRef` n'est relache que dans le `finally` de l'envoi, donc a la resolution de l'appel
   * IPC. Or c'est precisement ce cas-la qu'on traite : le main affirme que rien ne tourne pendant
   * que la promesse du renderer, elle, ne revient pas. Liberer `busy` sans liberer le verrou rend
   * l'interface debloquee EN APPARENCE — le bouton Envoyer repond, et il ne part rien. Le defaut
   * du 20/08 se serait rejoue d'un cran plus bas, en plus silencieux.
   *
   * Sur : le verrou existe pour empecher un DOUBLE envoi ; quand l'autorite dit qu'aucun tour ne
   * tourne, un second envoi est legitime. Si la promesse d'origine revient plus tard, son `finally`
   * supprime une cle deja absente — sans effet.
   */
  ctx.sendLocksRef.current.delete(id)
  ctx.patchLast(id, (message) => {
    message.done = true
    if (message.status === 'streaming') message.status = 'interrupted'
  })
}

/** Le main dit-il que ce fil ne tourne PAS ? Sonde absente ou en echec : on ne declare pas mort
 * ce qu'on n'a pas pu verifier. */
async function declareMort(id: string): Promise<boolean> {
  try {
    return (await window.api.pilotChatActive?.(id))?.active === false
  } catch {
    return false
  }
}

/**
 * VEILLE sur les tours declares vivants : la sonde d'autorite tire aussi SANS changer de vue.
 *
 * DEFAUT VECU le 20/08 : « la conversation affiche une action en cours quand le workflow est
 * arrete ». La reconciliation existait deja (`reconcilierTourNonClos`, `libererTourFantome`) mais
 * ses deux seuls declencheurs sont l'OUVERTURE d'une conversation et un geste Stop. Sur la
 * conversation deja ouverte — celle qu'on regarde — un tour qui meurt sans rendre son evenement de
 * fin (workflow arrete, evenement perdu, main redemarre) n'etait interroge par personne : le badge
 * tournait jusqu'a un changement de conversation ou un redemarrage de l'app.
 *
 * DEUX sondes negatives consecutives sont exigees avant de clore : le renderer passe `busy` AVANT
 * que le main ait enregistre le controleur du tour (meme course que le `waitForActive(500)` de
 * l'injection), donc une seule sonde pourrait tuer un tour qui demarre.
 *
 * La liberation passe par un `useEffectEvent` : elle lit la DERNIERE version de
 * `libererTourFantome` sans relancer la veille a chaque rendu — la relancer remettrait a zero le
 * compte des sondes negatives, et un fil qui se redessine souvent ne serait jamais libere.
 */
export function useVeilleDesTours(
  ctx: LiberationCtx & Pick<ToursEtEnvoiCtx, 'busyConversations'>
): void {
  const { busyConversations, busyConversationsRef } = ctx
  const liberer = useEffectEvent((id: string) => libererTourFantome(ctx, id))
  useEffect(() => {
    if (!busyConversations.size) return
    const manques = new Map<string, number>()
    const sonder = async (id: string): Promise<void> => {
      if (!(await declareMort(id))) {
        manques.delete(id)
        return
      }
      const negatives = (manques.get(id) ?? 0) + 1
      manques.set(id, negatives)
      if (negatives < 2) return
      manques.delete(id)
      liberer(id)
    }
    const timer = window.setInterval(() => {
      for (const id of busyConversationsRef.current) void sonder(id)
    }, TOUR_VIVANT_SONDE_MS)
    return () => window.clearInterval(timer)
  }, [busyConversations, busyConversationsRef])
}

/**
 * BORNE le libelle « Arret... ».
 *
 * DEFAUT VECU : `cancelPilotChat` repond `ok: true` (l'annulation A ete prise en charge) mais le
 * tour ne meurt pas — le pilote est bloque dans un appel provider ou dans `orchestrate`, sur
 * lequel l'abort n'a aucune prise. `interrupting` n'est alors relache par PERSONNE : le bouton
 * reste ecrit « Arret... », DESACTIVE, pour toujours — l'utilisateur ne peut meme plus recliquer.
 *
 * On ne masque pas la cause (le tour tourne vraiment) : on rend seulement la MAIN. Passe le delai,
 * si le tour est encore vivant, le bouton redevient cliquable pour un second Stop ; la veille des
 * tours fantomes reste seule juge de la liberation de `busy`.
 */
function armerReprisesStop(ctx: ArretCtx, id: string): void {
  window.setTimeout(() => {
    if (!ctx.interruptingConversationsRef.current.has(id)) return
    if (!ctx.busyConversationsRef.current.has(id)) return
    ctx.setConversationInterrupting(id, false)
  }, STOP_REARMEMENT_MS)
}

type RenduDeFileCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeRef'
  | 'composerDraftKeyRef'
  | 'getComposerDraft'
  | 'queueRef'
  | 'setConversationQueue'
  | 'setDraftAttachments'
  | 'setDraftInput'
>
type ArretCtx = LiberationCtx &
  RenduDeFileCtx &
  Pick<
    ToursEtEnvoiCtx,
    | 'autoEssaisRef'
    | 'autoSuiviesRef'
    | 'desarmerAuto'
    | 'interruptingConversationsRef'
    | 'stopDemandeRef'
    | 'stoppedQueueDrainRef'
  >

/**
 * Remet les messages encore en file dans le composer de la conversation `id`, puis vide la file.
 * En mosaïque, le champ qui arrête le conseil peut appartenir à un autre fil que le fil actif.
 */
export function rendreLaFileAuComposer(ctx: RenduDeFileCtx, id: string, tentative?: string): void {
  const file = ctx.queueRef.current.get(id) ?? []
  const enFile = tentative ? file.filter((m) => m.tentativeCouncil === tentative) : file
  if (enFile.length === 0) return
  const conseil = enFile.some((entree) => entree.apresConseil)
  if (!conseil && id !== ctx.activeRef.current) return
  const draftKey = conseil ? id : ctx.composerDraftKeyRef.current
  const draft = ctx.getComposerDraft(draftKey).input
  const textes = enFile.map((entree) => entree.text)
  ctx.setDraftInput(draftKey, [draft, ...textes].filter(Boolean).join('\n\n'))
  if (conseil) {
    const pieces = enFile.flatMap((entree) => entree.attachments ?? [])
    if (pieces.length) ctx.setDraftAttachments(draftKey, (actuelles) => [...actuelles, ...pieces])
  }
  ctx.setConversationQueue(
    id,
    tentative ? file.filter((m) => m.tentativeCouncil !== tentative) : []
  )
}

/** Stop simple : annule le tour sans transformer la file en relance automatique. */
/** `cible` : en mosaique, Stop vise SA fenetre — sinon il couperait le tour de la conversation active. */
export function stopPilotTurn(ctx: ArretCtx, cible?: string): void {
  const id = cible ?? ctx.activeRef.current
  if (
    !id ||
    ctx.interruptingConversationsRef.current.has(id) ||
    !ctx.busyConversationsRef.current.has(id)
  )
    return
  ctx.stoppedQueueDrainRef.current.add(id)
  ctx.stopDemandeRef.current.add(id)
  // LA FILE N'A PLUS D'AFFICHAGE (panneau retire le 2026-09-17) : un Stop gele son drain, donc
  // sans cette restitution les messages en attente deviendraient INATTEIGNABLES — invisibles et
  // jamais envoyes. Ils reviennent donc dans le composer, ou l'utilisateur les voit et decide.
  rendreLaFileAuComposer(ctx, id)
  /*
   * STOP DESARME AUSSI LA CHAINE AUTO — sinon le bouton relance ce qu'il vient de couper.
   *
   * Mesure du 2026-09-03 : quatre fils (214, 215, 221) portent mot pour mot « kaizen je
   * click sur stop et ca fait que de relancer la task ». Ce geste ne posait qu'un gel sur la FILE
   * des messages en attente ; l'interrupteur auto, lui, restait arme. Le tour coupe arrivait donc
   * dans le fil comme un tour TERMINE, `deciderRelanceAuto` y lisait une suite a envoyer, et
   * repartait — exactement la tache que l'utilisateur venait d'arreter.
   *
   * On eteint le fil VISE uniquement (`id`, pas le fil affiche) : les autres conversations armees
   * gardent leur reglage, comme pour la branche d'arret naturel de la boucle.
   */
  ctx.autoSuiviesRef.current.delete(id)
  ctx.autoEssaisRef.current.delete(id)
  ctx.desarmerAuto(id)
  ctx.setConversationInterrupting(id, true)
  // Même si l'IPC perd la course avec la fin réelle du tour, le geste Stop garde la file.
  // En revanche, libère le feedback « Arrêt… » si aucune annulation n'a été prise en charge.
  void window.api
    .cancelPilotChat(id)
    .then((result) => {
      if (result?.ok === false) libererTourFantome(ctx, id)
      else armerReprisesStop(ctx, id)
    })
    .catch(() => ctx.setConversationInterrupting(id, false))
}
