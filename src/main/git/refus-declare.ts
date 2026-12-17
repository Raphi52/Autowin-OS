import {
  interdictionDeclaree,
  laPlusLarge,
  type InterdictionDeclaree
} from '../../shared/ligne-besoin'
import type { MessageDuFil } from './reprises-du-fil'

/**
 * LE REFUS QUE L'AGENT A COMPRIS — « la mise en ligne, c'est mon boulot » n'entre dans aucune règle de mots,
 * mais l'agent du tour l'a lu. Il le dit au bout de sa ligne de besoin (`shared/ligne-besoin.ts`).
 *
 * Cette déclaration vient d'un modèle : elle ne peut que RETENIR. Elle ne lève aucun refus, n'accorde rien,
 * et ne compte que si la réponse suit un message de la personne (`humains`, voir `parolesDuFil`).
 */
export function refusDeclare(
  messages: readonly MessageDuFil[],
  humains: ReadonlySet<MessageDuFil>
): InterdictionDeclaree | undefined {
  return laPlusLarge(
    ...messages.map((message, rang) => {
      const interdit = declareParLaReponse(message)
      return interdit && repondALaPersonne(messages, rang, humains) ? interdit : undefined
    })
  )
}

/**
 * Seulement les textes du modèle : un résultat d'outil ou un avis de l'app peut citer la ligne. Une réponse
 * que l'app a fait refaire compte encore, car la seconde ne répète pas toujours la déclaration.
 * Le travail peut partir pendant la réponse ou reprendre après une coupure. Ni l'un ni l'autre
 * n'autorise à ignorer un refus déjà écrit.
 */
function declareParLaReponse(message: MessageDuFil): InterdictionDeclaree | undefined {
  if (message.role !== 'assistant' || !message.turnId) return undefined
  const parts = [
    ...(message.parts ?? []),
    ...(message.reponsesRemplacees ?? []).flatMap((remplacee) => remplacee.parts)
  ]
  return laPlusLarge(
    ...parts.map((part) => (part.kind === 'text' ? interdictionDeclaree(part.text) : undefined))
  )
}

/** La demande du tour, ou une consigne tapée pendant qu'il tournait, vient-elle de la personne ? */
export function repondALaPersonne(
  messages: readonly MessageDuFil[],
  rang: number,
  humains: ReadonlySet<MessageDuFil>
): boolean {
  // Le fil pose une consigne contre la réponse qui la traite, juste avant ou juste après.
  for (const pas of [-1, 1])
    for (let i = rang + pas; messages[i]?.role === 'user' && messages[i].orientation; i += pas)
      if (humains.has(messages[i])) return true
  // La suite d'un tour coupé est liée à la réponse coupée, pas à la demande : on remonte jusqu'à elle.
  let courant: MessageDuFil | undefined = messages[rang]
  for (let pas = 0; courant?.role === 'assistant' && pas < messages.length; pas++) {
    const parent: string | undefined = courant.parentMessageId
    courant = parent ? messages.find(({ messageId }) => messageId === parent) : undefined
  }
  return courant !== undefined && humains.has(courant)
}
