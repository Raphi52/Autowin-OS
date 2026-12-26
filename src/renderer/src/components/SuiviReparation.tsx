import React from 'react'
import type { SuiviReparation as Suivi } from './chat-message-keys'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'

const RESULTAT = 'resultat:'

/** Sous un avis d'envoi refusé ou en réparation : où en est la réparation, puis le résultat de l'envoi. */
export function SuiviReparation({ suivi }: { suivi: Suivi }): React.JSX.Element {
  const { t } = useTextesChatFil()
  const texte = suivi.startsWith(RESULTAT)
    ? suivi.slice(RESULTAT.length)
    : t(`reparation.${suivi as Exclude<Suivi, `resultat:${string}`>}`)
  return (
    <div
      className="msg-terminal"
      data-testid="suivi-reparation"
      data-status={suivi === 'arretee' || suivi === 'refusee' ? 'failed' : undefined}
    >
      <span className="msg-terminal-text" role="status">
        {texte}
      </span>
    </div>
  )
}
