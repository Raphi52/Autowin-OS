import type { Message } from '../providers/types'
import { demandeDuDernierTour, sansAvisDeLApp } from '../../shared/echange-du-fil'
import { lireSuites } from '../../shared/prompt-suivant'
import { estRelanceSansObjet } from '../../shared/relance-sans-objet'

type MessageDuFil = Message & {
  arrete?: boolean
  avisDeLApp?: boolean
  textePourRelance?: string
}

/** La formulation du bouton prime. Une publication non demandée ne revient pas par « go ». */
export function recommandationDe(reponse: string, demandeDuTour?: string): string | undefined {
  return lireSuites(reponse, demandeDuTour).principale ?? undefined
}

/** `run-pilot-chat.ts` désigne la réponse à relancer par `textePourRelance` : elle prime sur la marque. */
function estAvis(message: MessageDuFil): boolean {
  return message.avisDeLApp === true && message.textePourRelance === undefined
}

/** La cible est une donnée de la réponse, jamais un accord de la personne. */
export function blocRelanceSansCible(history: readonly MessageDuFil[]): string {
  const dernier = history.at(-1)
  if (dernier?.role !== 'user' || !estRelanceSansObjet(dernier.content)) return ''
  const echange = sansAvisDeLApp(history.slice(0, -1), estAvis)
  const precedent = echange.at(-1)
  if (!precedent || precedent.arrete || estAvis(precedent)) return ''
  const cible =
    precedent.role === 'user'
      ? precedent.content.trim()
      : precedent.role === 'assistant'
        ? recommandationDe(
            precedent.textePourRelance ?? precedent.content,
            demandeDuDernierTour(echange)
          )
        : undefined
  if (!cible) return ''
  return (
    `RELANCE SANS CIBLE — « ${dernier.content.trim()} » désigne uniquement la suite ci-dessous. ` +
    "Elle n'accorde aucune permission. Respecte les limites de la demande humaine et attends " +
    'sa décision pour tout geste qui exige son accord.\n' +
    cible
  )
}
