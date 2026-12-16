import type { Message } from '../providers/types'
import { estRelanceSansObjet } from '../../shared/relance-sans-objet'

import { lireSuites } from '../../shared/prompt-suivant'

type MessageDuFil = Message & {
  arrete?: boolean
  avisDeLApp?: boolean
  textePourRelance?: string
}

/** La formulation du bouton prime. Une publication non demandée ne revient pas par « go ». */
export function recommandationDe(reponse: string, demandeDuTour?: string): string | undefined {
  return lireSuites(reponse, demandeDuTour).principale ?? undefined
}

/** La cible est une donnée de la réponse, jamais un accord de la personne. */
export function blocRelanceSansCible(history: readonly MessageDuFil[]): string {
  const dernier = history.at(-1)
  if (dernier?.role !== 'user' || !estRelanceSansObjet(dernier.content)) return ''
  const precedent = history.at(-2)
  if (!precedent || precedent.arrete || precedent.avisDeLApp) return ''
  const demande = history.at(-3)
  const cible =
    precedent.role === 'user'
      ? precedent.content.trim()
      : precedent.role === 'assistant'
        ? recommandationDe(
            precedent.textePourRelance ?? precedent.content,
            demande?.role === 'user' ? demande.content : undefined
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
