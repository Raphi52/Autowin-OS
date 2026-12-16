/**
 * L'ÉCHANGE EN COURS D'UN FIL : la réponse du dernier tour, et la demande à laquelle elle répond.
 *
 * Le bouton, Tab, « go » et le mode auto lisaient des POSITIONS (« le dernier message », « celui
 * d'avant »). Or l'app écrit elle aussi dans le fil, au rôle assistant : « ⛔ Envoi refusé », les
 * commits publiés, « 🔄 Copie du fil mise à jour ». Posé après la réponse, un avis cachait sa suite
 * et changeait la signature du tour, ce qui abandonnait en silence une attente déjà programmée. Posé
 * avant, il cachait la demande, et une publication jamais demandée redevenait un ordre de tri.
 */
type MessageDuFil = {
  role: string
  turnId?: string
  /** Récapitulatif d'un chantier repris : il porte le compte rendu de l'agent, donc une réponse. */
  repriseDuChantier?: string
}

/** La réponse d'un tour porte son `turnId` dès son ouverture ; un avis de l'app n'en a jamais. */
export function estAvisDeLApp(message: MessageDuFil): boolean {
  return message.role === 'assistant' && !message.turnId && !message.repriseDuChantier
}

/**
 * Le fil sans les avis de l'app, échange par échange. Un échange où RIEN n'est reconnu comme une
 * réponse garde ses messages : les anciens fils ne portent aucun identifiant de tour.
 */
export function sansAvisDeLApp<M extends { role: string }>(
  fil: readonly M[],
  estAvis: (message: M) => boolean = estAvisDeLApp
): readonly M[] {
  if (!fil.some(estAvis)) return fil
  const garde: M[] = []
  let echange: M[] = []
  const clore = (): void => {
    const reponses = echange.filter((message) => !estAvis(message))
    garde.push(...(reponses.length ? reponses : echange))
    echange = []
  }
  for (const message of fil) {
    if (message.role === 'assistant') echange.push(message)
    else {
      clore()
      garde.push(message)
    }
  }
  clore()
  return garde
}

/**
 * Ce à quoi répond le DERNIER message d'un fil déjà débarrassé des avis : la demande, et les
 * précisions tapées pendant le tour. Sert à ÉCARTER une suite que personne n'a demandée, jamais à
 * accorder un droit : le texte envoyé par le mode auto y compte donc comme les autres.
 */
export function demandeDuDernierTour(
  fil: readonly { role: string; content?: string }[]
): string | undefined {
  const textes: string[] = []
  for (let i = fil.length - 2; i >= 0 && fil[i].role === 'user'; i--)
    textes.unshift(fil[i].content ?? '')
  return textes.join('\n').trim() || undefined
}
