import { useEffect, useEffectEvent, useRef } from 'react'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import type { Envoyer } from './chat-view-envoi-etapes'
import type { QueuedDirective, SendOptions } from './chat-view-types'

/**
 * CE QUI SORT DE LA FILE D'ATTENTE — un message par tour, chacun sa paire question/réponse. La file
 * elle-même (entrées, retenues, reçus) vit dans `chat-view-file-attente.ts`.
 */

/**
 * Une sortie de file n'est PAS un geste de l'utilisateur : elle ne prend rien au composer, et l'entrée
 * garde ce qu'elle portait (pièces jointes, origine d'une consigne de reprise). `cible` : le fil visé
 * quand ce n'est pas forcément celui de l'écran.
 */
export function optionsDeSortieDeFile(entree: QueuedDirective, cible?: string): SendOptions {
  return {
    keepComposerDraft: true,
    ...(entree.apresConseil ? { apresConseil: true as const } : { automatique: true }),
    redemarrage: entree.redemarrage,
    ...(entree.suiteDuModeAuto && { suiteDuModeAuto: true }),
    ...(cible && { targetConversationId: cible }),
    ...(entree.attachments?.length ? { piecesJointesImposees: entree.attachments } : {})
  }
}

type SortieDeFileCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeId'
  | 'activeRef'
  | 'busy'
  | 'busyConversations'
  | 'drainerApresVerrou'
  | 'interruptingConversationsRef'
  | 'lotsRetenusDansLeFil'
  | 'queueRef'
  | 'setConversationInterrupting'
  | 'setConversationQueue'
  | 'stopDemandeRef'
  | 'stoppedQueueDrainRef'
  | 'teteRetenueParLeVerrou'
> & { send: Envoyer }

function drainerLaFileDuFilAffiche(ctx: SortieDeFileCtx): void {
  const id = ctx.activeRef.current
  if (!id) return
  if (ctx.busy) return
  if (ctx.interruptingConversationsRef.current.has(id)) ctx.setConversationInterrupting(id, false)
  if (ctx.stoppedQueueDrainRef.current.delete(id)) return
  const [tete, ...reste] = ctx.queueRef.current.get(id) ?? []
  if (!tete) return
  // Le lot d'avant a buté sur la limite de quota : le suivant attend la reprise.
  if (ctx.lotsRetenusDansLeFil(id)) return
  // `done` est arrivé, la réponse de `pilotChat` pas encore : la tête attend le verrou.
  if (ctx.teteRetenueParLeVerrou(id)) return
  if (ctx.setConversationQueue(id, reste) === false) return
  void ctx.send(tete.text, optionsDeSortieDeFile(tete, tete.apresConseil ? id : undefined))
}

/**
 * À la libération de `busy` (render frais, busy=false), on draine la FILE D'ATTENTE — un message
 * par tour. Vaut aussi bien pour l'auto-drain fin de tour que pour une interruption manuelle (les
 * deux passent par une transition busy→false).
 */
export function useDrainDuFilAffiche(ctx: SortieDeFileCtx): void {
  const { activeId, busy } = ctx
  const drainer = useEffectEvent(() => drainerLaFileDuFilAffiche(ctx))
  useEffect(() => {
    drainer()
    // `activeId` AUTANT que `busy` : une file remplie pendant le tour de A survit à un aller-retour
    // vers une autre conversation. Le tour de A se terminant PENDANT l'absence, la transition
    // busy→false ne concerne plus A — sans `activeId` la file restait échouée là, et il fallait
    // renvoyer les messages à la main. Les suites restaurées restent retenues tant que
    // le processus principal n'a pas identifié le conseil correspondant.
  }, [busy, activeId])
}

/** Le fil quitté peut-il relâcher le lot suivant MAINTENANT ? Tient à jour ce qu'on a vu tourner. */
function lotARelacher(
  ctx: SortieDeFileCtx,
  id: string,
  filsAvecLots: Set<string>,
  lotsEnCours: Set<string>
): boolean {
  if ((ctx.queueRef.current.get(id)?.length ?? 0) === 0) {
    filsAvecLots.delete(id)
    lotsEnCours.delete(id)
    return false
  }
  if (ctx.busyConversations.has(id)) {
    lotsEnCours.add(id)
    return false
  }
  if (!lotsEnCours.has(id) || id === ctx.activeId) return false
  if (ctx.stoppedQueueDrainRef.current.has(id) || ctx.stopDemandeRef.current.has(id)) return false
  lotsEnCours.delete(id)
  // Retenus par la limite de quota : rien ne part, et seul un NOUVEAU tour vu dans ce fil (la
  // reprise) les relâchera à sa fin.
  return !ctx.lotsRetenusDansLeFil(id) && !ctx.teteRetenueParLeVerrou(id)
}

/**
 * LES LOTS CONTINUENT QUAND ON REGARDE AILLEURS. Le drain de la file ne sert que le fil
 * AFFICHÉ (transition `busy→false`) : un fil quitté pendant le lot 1 gardait les lots 2 et 3 en
 * file jusqu'à ce qu'on y revienne — « lancés à la suite » ne tenait que les yeux sur l'écran.
 *
 * Borné aux fils où le panneau des candidats a MIS des lots en file (`filsAvecLotsRef`), et
 * seulement après les avoir VUS tourner (`lotsEnCoursRef`) : une fin de tour qu'on n'a pas vue ne
 * relâche rien. Le fil affiché garde son propre drain ; un Stop gèle la file, comme ailleurs.
 */
export function useLotsDesFilsNonAffiches(ctx: SortieDeFileCtx): React.RefObject<Set<string>> {
  const { activeId, busyConversations } = ctx
  const filsAvecLotsRef = useRef(new Set<string>())
  const lotsEnCoursRef = useRef(new Set<string>())
  const relacher = useEffectEvent(() => {
    // L'inscription du conseil prouve déjà l'activité de ce fil. Sa file peut être
    // libérée dès le premier rendu après sa fin, même si on regarde un autre fil.
    for (const [id, file] of ctx.queueRef.current) {
      if (id !== ctx.activeId && file[0]?.apresConseil && !ctx.busyConversations.has(id))
        ctx.drainerApresVerrou(id)
    }
    for (const id of [...filsAvecLotsRef.current]) {
      if (!lotARelacher(ctx, id, filsAvecLotsRef.current, lotsEnCoursRef.current)) continue
      const [tete, ...reste] = ctx.queueRef.current.get(id) ?? []
      if (!tete) continue
      if (ctx.setConversationQueue(id, reste) === false) continue
      void ctx.send(tete.text, optionsDeSortieDeFile(tete, id))
    }
  })
  useEffect(() => {
    relacher()
  }, [busyConversations, activeId])
  return filsAvecLotsRef
}

/**
 * Ce que le VERROU de l'envoi retenait, relâché quand il se clôt. La compaction décidée au `done` du
 * tour passe AVANT la file, comme quand elle partait directement au `done` ; la file attendra la fin
 * du résumé. Un drain qui avait vu le fil libre pendant que l'envoi tenait encore son verrou repart
 * alors (`teteRetenueParLeVerrou`).
 */
export function relacherApresLeVerrou(
  ctx: Pick<
    ToursEtEnvoiCtx,
    'compactionEnAttenteRef' | 'drainApresVerrouRef' | 'drainerApresVerrou' | 'lancerCompactionAuto'
  >,
  id: string
): void {
  if (ctx.compactionEnAttenteRef.current.has(id)) ctx.lancerCompactionAuto(id)
  if (ctx.drainApresVerrouRef.current.delete(id)) ctx.drainerApresVerrou(id)
}
