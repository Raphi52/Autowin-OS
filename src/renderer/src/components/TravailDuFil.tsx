import { texteFil } from './chat-view-outils'
import { useTravailDuFil } from './travail-du-fil'

/**
 * CE QUE FAIT LE TRAVAIL DE CE FIL QUAND SA BULLE N'EST PLUS EN BAS (2026-12-26 : « je sais même pas
 * si elle bosse sur quelque chose »). Un `/build` écrit son avancement dans sa bulle ; un récapitulatif
 * de reprise ou un message posé dessous la pousse hors de l'écran, et une réponse finie coupe même la
 * recherche de cette bulle (`indexDeLaBulleQuiPorte`). Cette ligne, au-dessus de la saisie, ne dépend
 * que des battements du travail.
 */
export function TravailDuFil({
  fil,
  dejaVisible
}: {
  fil: string
  /** La dernière bulle porte le travail : elle dit déjà tout, on ne le répète pas dessous. */
  dejaVisible: boolean
}): React.JSX.Element | null {
  const note = useTravailDuFil(fil)
  if (!note || dejaVisible) return null
  return (
    <div className="chat-travail-du-fil fade-in" data-testid="chat-travail-du-fil" title={note}>
      <b>{texteFil('travail.enCours')}</b> · {note}
    </div>
  )
}
