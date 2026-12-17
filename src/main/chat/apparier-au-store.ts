import type { Msg } from '../store/conversations'

interface MessageRecu {
  role: string
  content: string
}

/**
 * CHAQUE MESSAGE REÇU RETROUVE SA PROPRE LIGNE DU STORE, et non « une ligne au même texte ».
 *
 * L'écran n'envoie que `{ role, content }` : arrêt, pièces jointes, orientation et avis de l'app se
 * relisent dans le store. Un index par texte confondait deux réponses identiques : la première coupée et
 * la seconde terminée passaient toutes deux pour arrêtées, et « go » perdait la suite que le bouton montre.
 *
 * L'appariement part de la FIN, une occurrence à la fois : l'historique reçu peut être tronqué à gauche.
 * `tourRepris` : ce tour est déjà dans le store avec sa demande, tout ce qui le suit est ignoré. Sans lui,
 * la demande courante n'est pas encore enregistrée : une ancienne demande au même texte n'est pas elle.
 */
export function apparierAuStore<M extends MessageRecu>(
  recus: readonly M[],
  stockes: readonly Msg[],
  tourRepris?: string
): ReadonlyMap<M, Msg> {
  const rang = tourRepris
    ? stockes.findIndex((m) => m.role === 'assistant' && m.turnId === tourRepris)
    : -1
  const dernier = rang < 0 && recus.at(-1)?.role === 'user' ? recus.length - 2 : recus.length - 1
  const cle = ({ role, content }: MessageRecu): string => `${role}\0${content}`
  const lignes = new Map<string, Msg[]>()
  for (const stocke of rang < 0 ? stockes : stockes.slice(0, rang)) {
    if (typeof stocke.content !== 'string') continue
    const memes = lignes.get(cle(stocke))
    if (memes) memes.push(stocke)
    else lignes.set(cle(stocke), [stocke])
  }
  const paires = new Map<M, Msg>()
  for (let i = dernier; i >= 0; i--) {
    const stocke = lignes.get(cle(recus[i]))?.pop()
    if (stocke) paires.set(recus[i], stocke)
  }
  return paires
}
