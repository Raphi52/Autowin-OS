import React, { useEffect, useRef, useState } from 'react'
import { promptPublierLeFil } from '../../../shared/echec-publication'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'

/**
 * LES BOUTONS SOUS LA QUESTION « Tu veux le publier ? ». Il ne manque que l'accord de l'utilisateur : le
 * demander sans offrir de le donner laissait le travail bloqué. « Publier ce travail » envoie le `/git` du
 * fil ; « Toujours » donne aussi les deux accords de l'interrupteur « Publication auto » du panneau Git,
 * et publie ce qui attend déjà. Rien ne part sans clic : activer ou envoyer, c'est publier.
 */
export function AvisReglagePublication({
  conversationId,
  reglage,
  repondu,
  onPublier
}: {
  conversationId?: string | null
  /** La question vient du réglage éteint ; sinon il est allumé et seule la demande manque. */
  reglage: boolean
  /** Un `/git` a déjà suivi dans le fil : la question est close, même après un redémarrage. */
  repondu: boolean
  onPublier?: (prompt: string) => void
}): React.JSX.Element | null {
  const { t } = useTextesChatFil()
  /** Le réglage RÉEL : l'avis reste dans le fil après l'activation. `undefined` : pas encore lu. */
  const [active, setActive] = useState<boolean>()
  const [erreur, setErreur] = useState(false)
  const [demande, setDemande] = useState(false)
  // Synchrone : deux clics dans le même rendu ne lancent pas deux publications.
  const envoye = useRef(false)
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
  const publier = (): void => {
    if (envoye.current || !onPublier || !conversationId) return
    envoye.current = true
    setDemande(true)
    onPublier(promptPublierLeFil(conversationId))
  }
  const toujours = async (): Promise<void> => {
    setErreur(false)
    try {
      await window.api.setAutoClose(true)
      await window.api.setGitApresFil(true)
      setActive(true)
    } catch {
      setErreur(true)
      return
    }
    publier()
  }
  const close = repondu || demande
  // Activé ailleurs depuis : ce qui attendait est parti avec les tours suivants.
  const dejaRegle = reglage && active === true
  if (reglage && active === undefined) return null
  const texte = erreur
    ? t('publicationAuto.erreur')
    : dejaRegle
      ? t('publicationAuto.activee')
      : close
        ? t('publicationAuto.demandee')
        : reglage
          ? t('publicationAuto.effet')
          : undefined
  return (
    <div className="msg-terminal" data-testid="avis-reglage-publication">
      {texte && (
        <span className="msg-terminal-text" role={erreur ? 'alert' : undefined}>
          {texte}
        </span>
      )}
      {!close && !dejaRegle && onPublier && conversationId && (
        <button
          type="button"
          className="msg-terminal-action"
          data-testid="publier-ce-travail"
          title={promptPublierLeFil(conversationId)}
          onClick={publier}
        >
          {t('publicationAuto.publier')}
        </button>
      )}
      {reglage && !close && !dejaRegle && (
        <button
          type="button"
          className="msg-terminal-action"
          data-testid="activer-publication-auto"
          onClick={() => void toujours()}
        >
          {t('publicationAuto.toujours')}
        </button>
      )}
    </div>
  )
}
