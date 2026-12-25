import React, { useEffect, useState } from 'react'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'

/**
 * LE BOUTON SOUS L'AVIS « la publication automatique n'est pas activée ». Il donne les deux accords,
 * comme l'interrupteur « Publication auto » du panneau Git, et seulement au clic : activer publie.
 */
export function AvisReglagePublication(): React.JSX.Element | null {
  const { t } = useTextesChatFil()
  /** Le réglage RÉEL : l'avis reste dans le fil après l'activation. `undefined` : pas encore lu. */
  const [active, setActive] = useState<boolean>()
  const [erreur, setErreur] = useState(false)
  useEffect(() => {
    let present = true
    void window.api
      ?.getAutoClose?.()
      .then((etat) => {
        if (present) setActive(Boolean(etat.enabled && etat.gitApresFil))
      })
      .catch(() => undefined)
    return () => {
      present = false
    }
  }, [])
  const activer = async (): Promise<void> => {
    setErreur(false)
    try {
      await window.api.setAutoClose(true)
      await window.api.setGitApresFil(true)
      setActive(true)
    } catch {
      setErreur(true)
    }
  }
  if (active === undefined) return null
  return (
    <div className="msg-terminal" data-testid="avis-reglage-publication">
      <span className="msg-terminal-text" role={erreur ? 'alert' : undefined}>
        {active
          ? t('publicationAuto.activee')
          : erreur
            ? t('publicationAuto.erreur')
            : t('publicationAuto.effet')}
      </span>
      {!active && (
        <button
          type="button"
          className="msg-terminal-action"
          data-testid="activer-publication-auto"
          onClick={() => void activer()}
        >
          {t('publicationAuto.activer')}
        </button>
      )}
    </div>
  )
}
