import { useEffect, useState } from 'react'

/** Un tour qui réfléchit n'écrit rien dans sa trace : sans ce battement, sa barre resterait figée. */
export const BATTEMENT_TOUR_VIVANT_MS = 5_000

/**
 * L'heure présente tant que l'app confirme un tour en vol dans cette conversation, sinon `undefined`.
 * La trace seule ne distingue pas un tour en cours d'un tour coupé net : c'est le processus principal
 * qui le sait. Sonde absente ou en échec = pas de preuve de vie.
 */
export function useTourVivant(
  active: boolean,
  conversationId: string,
  cleDeLecture: number
): number | undefined {
  const [releve, setReleve] = useState<{ conversationId: string; maintenant?: number }>({
    conversationId: ''
  })
  useEffect(() => {
    if (!active || !conversationId || !window.api.pilotChatActive) return
    let abandonne = false
    const sonder = async (): Promise<void> => {
      const vivant = await window.api
        .pilotChatActive(conversationId)
        .then((etat) => etat.active === true)
        .catch(() => false)
      if (abandonne) return
      const maintenant = vivant ? Date.now() : undefined
      setReleve((avant) =>
        avant.conversationId === conversationId && avant.maintenant === maintenant
          ? avant
          : { conversationId, maintenant }
      )
    }
    void sonder()
    const battement = window.setInterval(() => void sonder(), BATTEMENT_TOUR_VIVANT_MS)
    return () => {
      abandonne = true
      window.clearInterval(battement)
    }
  }, [active, conversationId, cleDeLecture])
  return active && releve.conversationId === conversationId ? releve.maintenant : undefined
}
