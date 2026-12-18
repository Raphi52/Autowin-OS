import { useCallback, useEffect, useState } from 'react'
import { positionLectureMemorisee } from './position-lecture'

/**
 * LE FIL SE CHARGE À LA DEMANDE — cause des gels `vue-chat` / `vue-chat-fil`.
 *
 * Mesuré le 2026-09-18 : ouvrir (164 messages, 1,3 Mo) rendait tout le fil dans UN SEUL
 * rendu React, 3,3 s pendant lesquelles la fenêtre ne répond plus. Une mise à jour en streaming,
 * elle, ne coûte que 2 ms : le gel vient bien de l'OUVERTURE du fil, pas du flux.
 *
 * Le rendu par tranches qui a suivi remontait SEUL jusqu'au premier message : chaque tranche de
 * messages lourds tenait encore la fenêtre. Mesuré le 2026-12-18 (`gels-classement.mjs`) : 225 gels
 * `vue-chat-fil` en 7 jours (1 670 s), dont 183 au seul montage de messages ; fils actifs jusqu'à
 * 6 Mo, un message lourd coûtant 150 à 250 ms à monter.
 *
 * On rend la fin du fil (ce que l'utilisateur regarde) ; une tranche plus ancienne ne se rend que
 * lorsque le lecteur remonte vers elle (`remonter`, appelé par `AmorceDuFil` en haut du fil). Deux
 * cas remontent encore seuls, une tranche par tâche : la recherche dans le fil (Ctrl+F lit le DOM
 * rendu) et une position de lecture retenue sans ancre, que seul son px situe dans le fil entier.
 */
export const TRANCHE_FIL = 6

/**
 * Au-delà de ce saut d'un coup, le fil a été chargé d'un bloc (relecture du store, fil d'abord
 * vide puis rempli) : on repart de sa fin. Le streaming n'ajoute qu'un ou deux messages à la fois.
 */
export const SAUT_DE_RECHARGE = 12

type EtatDuFil = { cle: string | null; total: number; debut: number; monteSeul: boolean }

/**
 * Premier index rendu à l'ouverture. Une reprise de lecture rend son message d'ancre dès la première
 * image (l'ancre est un rang du fil ENTIER, voir `chat-mesure-messages.ts`), avec une tranche
 * au-dessus pour son décalage et les accusés de consigne intercalés.
 */
function ouverture(cle: string | null, total: number): Omit<EtatDuFil, 'cle' | 'total'> {
  const fin = Math.max(0, total - TRANCHE_FIL)
  const position = cle ? positionLectureMemorisee(cle) : undefined
  if (!position) return { debut: fin, monteSeul: false }
  if (position.ancre)
    return {
      debut: Math.max(0, Math.min(fin, position.ancre.index - TRANCHE_FIL)),
      monteSeul: false
    }
  return { debut: fin, monteSeul: true }
}

/**
 * Premier index rendu du fil identifié par `cle` (une conversation) de `total` messages, et le
 * geste qui rend la tranche précédente. `toutRendre` remonte seul jusqu'au premier message.
 */
export function useDebutProgressif(
  cle: string | null,
  total: number,
  toutRendre = false
): { debut: number; remonter: () => void } {
  const [etat, setEtat] = useState<EtatDuFil>(() => ({ cle, total, ...ouverture(cle, total) }))
  let courant = etat
  if (etat.cle !== cle || total - etat.total > SAUT_DE_RECHARGE) {
    courant = { cle, total, ...ouverture(cle, total) }
  } else if (etat.total !== total) {
    // Le streaming garde le début courant ; un fil raccourci (retour à un tour) garde sa fin rendue.
    courant = { ...etat, total, debut: Math.min(etat.debut, Math.max(0, total - TRANCHE_FIL)) }
  }
  if (courant !== etat) setEtat(courant)
  const debut = Math.min(courant.debut, total)
  const monte = toutRendre || courant.monteSeul

  const remonter = useCallback(() => {
    setEtat((e) =>
      e.cle === cle && e.debut > 0 ? { ...e, debut: Math.max(0, e.debut - TRANCHE_FIL) } : e
    )
  }, [cle])

  useEffect(() => {
    if (!monte || debut <= 0) return
    const minuteur = setTimeout(remonter, 0)
    return () => clearTimeout(minuteur)
  }, [monte, debut, remonter])

  return { debut, remonter }
}
