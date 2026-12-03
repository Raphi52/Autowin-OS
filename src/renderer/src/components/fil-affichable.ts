/**
 * QUEL FIL PEINDRE : le cache d'affichage ou celui du store ?
 *
 * DEFAUT VECU (saisie ts=1788413114634 : « la moitié de cette convers s'est effacé
 * j'arrive pas a remonter le fil » ; tour /kaizen 57656364-053f-40e6-bc8e-91efd5b74e39). Le disque
 * portait bien les 41 messages, l'ecran n'en montrait que la fin, et rien ne permettait de remonter.
 *
 * CAUSE : `loadConv` prenait le cache d'affichage des qu'il etait NON VIDE
 * (`cache.length > 0 ? cache : duStore`). Or ce cache peut naitre TRONQUE : quand un tour est lance
 * cote processus principal (reprise apres redemarrage, tache planifiee), la vue l'amorce avec le
 * seul message en cours, et le rattrapage de l'historique est abandonne des qu'un message
 * utilisateur est present. Un cache d'UN message gagnait alors sur un store de QUARANTE.
 *
 * IDENTITE PRESERVEE : quand un fil gagne TEL QUEL, on rend le TABLEAU LUI-MEME, jamais une copie.
 * `setMessages` compare par reference : une copie re-rend le fil, ce re-rendu relance la descente
 * automatique, et la descente OUBLIE le geste du lecteur — la position de lecture n'etait plus
 * memorisee (`ChatView.position-lecture-auto.test.tsx` passe au rouge sur une simple copie).
 *
 * REGLE : un fil est APPEND-ONLY. Si le cache est plus court que le store, ce qui lui manque est en
 * TETE : on repose la tete du store et on garde la queue VIVANTE du cache (le tour en vol, que le
 * store ne connait pas encore). Le fil ne peut donc plus RETRECIR.
 */
export type MessageAffichable = { role: string; done?: boolean; turnId?: string }

/**
 * Les tours deja peints par le fil live : un message persiste du MEME tour en est une copie.
 *
 * 2026-10-23, « j'ai eu 2x le meme bloc » : un tour lance cote main a fini 25 ms apres
 * son premier evenement. Sa copie persistee etait donc deja CLOSE quand le store a repondu, et
 * le filtre « assistant non clos » la laissait passer : la meme question peinte deux fois, une
 * fois depuis le store, une fois depuis l'amorce. On decide sur l'IDENTITE du tour, pas sur son
 * etat a l'instant de la lecture.
 */
function toursPeints(fil: ReadonlyArray<{ role?: string; turnId?: string }>): Set<string> {
  const tours = new Set<string>()
  for (const message of fil)
    if (message.role === 'assistant' && message.turnId) tours.add(message.turnId)
  return tours
}

function copieDUnTourPeint(
  message: { role?: string; turnId?: string },
  tours: ReadonlySet<string>
): boolean {
  return message.role === 'assistant' && !!message.turnId && tours.has(message.turnId)
}

export function filAffichable<M extends MessageAffichable>(
  cache: M[] | undefined,
  duStore: M[]
): M[] {
  if (!cache || cache.length === 0) return duStore
  if (cache.length >= duStore.length) return cache
  // Queue vivante = a partir du premier message assistant non clos (le tour en vol), APRES le
  // dernier clos : une bulle non close au-dessus d'un tour clos est morte. Une consigne ecrite
  // pendant un tour en laisse une (`patchLast` ouvre la suite sous elle, et seule la suite recoit
  // `done`) ; prise pour le tour en vol, elle recollait le vieil echange en fin de fil.
  let dernierClos = cache.length - 1
  while (
    dernierClos >= 0 &&
    !(cache[dernierClos].role === 'assistant' && cache[dernierClos].done === true)
  )
    dernierClos--
  const debutVivant = cache.findIndex(
    (message, rang) => rang > dernierClos && message.role === 'assistant' && message.done !== true
  )
  if (debutVivant < 0) return duStore
  const queue = cache.slice(debutVivant)
  const tours = toursPeints(queue)
  // Le tour en vol peut AUSSI avoir ete persiste — non clos, ou deja clos : ne pas le
  // peindre deux fois. On le cherche dans TOUT le tour courant du store (apres sa derniere
  // demande), pas seulement en fin de fil : un avis de l'app pose pendant le tour (« ⛔ Envoi
  // refusé ») est enregistre SOUS sa copie, et la recherche s'arretait sur lui — la carte du tour
  // etait alors peinte deux fois, la copie figee au-dessus de l'avis, la vivante en dessous.
  // L'avis, lui, reste : il passe au-dessus de la bulle vivante, qui garde la fin du fil, la ou
  // ses evenements la cherchent (`indexDeLaBulleQuiPorte`).
  let debutDuTour = duStore.length
  while (debutDuTour > 0 && duStore[debutDuTour - 1].role !== 'user') debutDuTour--
  const resteDuTour = duStore
    .slice(debutDuTour)
    .filter(
      (message) =>
        !(message.role === 'assistant' && message.done !== true) &&
        !copieDUnTourPeint(message, tours)
    )
  return [...duStore.slice(0, debutDuTour), ...resteDuTour, ...queue]
}

/**
 * LE TOUR EN VOL PERSISTE REMPLACE LA BULLE VIDE DU MEME TOUR.
 *
 * Vecu (2026-10-25 : « la conv m'affiche uniquement le bloc raisonnement vide, aucun suivi
 * dans le chat », pendant un run de 8 h). L'ecran perd son etat (fenetre rechargee) pendant qu'un tour
 * attend son orchestration. Le premier battement recu ensuite fait ADOPTER le tour : la vue pose une
 * bulle VIDE pour que les patchs aient une cible, puis rattrape l'historique du store en ecartant le
 * tour persiste non clos (« il ferait doublon avec l'amorce »). Or c'est lui qui porte la reponse
 * ecrite et l'action `orchestrate` : les battements suivants visaient cette action, absente de la
 * bulle vide, et rien d'autre que le bloc Raisonnement vide ne s'affichait pendant tout le run.
 *
 * Regle : une bulle live non close dont le store porte une copie NON CLOSE du MEME tour (`turnId`)
 * prend cette copie pour base ; ce que seul le direct connait (raisonnement, signes de vie) reste
 * quand la copie ne le porte pas. La copie est complete : le main enregistre chaque evenement AVANT
 * de l'envoyer a l'ecran (`run-pilot-chat.ts`, `applyDurableEvent` puis `emitToLiveWindows`).
 * Sans `turnId` des deux cotes, rien n'est adopte : un tour mort reste a sa place.
 */
export function adopterLeTourPersiste<M extends MessageAffichable>(
  duStore: readonly M[],
  courant: M[]
): M[] {
  const enVol = new Map<string, M>()
  for (const message of duStore)
    if (message.role === 'assistant' && message.done !== true && message.turnId)
      enVol.set(message.turnId, message)
  if (enVol.size === 0) return courant
  let adopte = false
  const suivant = courant.map((message) => {
    if (message.role !== 'assistant' || message.done === true || !message.turnId) return message
    const copie = enVol.get(message.turnId)
    if (!copie) return message
    adopte = true
    return { ...message, ...copie }
  })
  return adopte ? suivant : courant
}

/**
 * RECOLLE l'historique persiste DEVANT un fil live, sans le coller DEUX FOIS.
 *
 * Meme defaut, autre bout de la chaine (saisie ts=1788413114634) : le rattrapage de
 * l'historique, apres un tour lance cote main, se refusait des que le fil live portait UN message
 * utilisateur (`courant.some((m) => m.role === 'user')`). C'est une heuristique, pas une identite :
 * un message utilisateur tape pendant que la lecture du store est en vol suffisait a ABANDONNER
 * l'historique — le fil restait tronque a son dernier tour, sans moyen de remonter.
 *
 * On decide donc sur l'IDENTITE : si le fil live porte deja un des messages persistes, il a deja ete
 * recolle ; sinon on repose l'historique devant lui.
 */
export function completerAvecHistorique<
  M extends { messageId?: string; role?: string; turnId?: string }
>(historique: M[], courant: M[]): M[] {
  if (historique.length === 0) return courant
  const identifiants = new Set(
    courant.map((message) => message.messageId).filter((id): id is string => !!id)
  )
  const dejaRecolle = historique.some(
    (message) => !!message.messageId && identifiants.has(message.messageId)
  )
  if (dejaRecolle) return courant
  // Le tour que le fil live peint deja n'est pas recolle depuis le store : c'est le
  // fil live qui continue de recevoir ses evenements.
  const tours = toursPeints(courant)
  const tete = tours.size
    ? historique.filter((message) => !copieDUnTourPeint(message, tours))
    : historique
  if (tete.length === 0) return courant
  return [...tete, ...courant]
}
