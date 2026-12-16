import { useCallback, useEffect, useSyncExternalStore } from 'react'

/**
 * LE FOURNISSEUR OUVERT DANS LES POP-UPS DU CHAT, TENU UNE SEULE FOIS (2026-12-16 : « il faut que la
 * popup de quota et la popup de choix du modele soit raccord tout le temps »).
 *
 * La barre de quota gardait le sien (mémorisé, Claude par défaut) et le sélecteur de modèle son
 * onglet : passer le fil sur ChatGPT laissait la barre sur Claude. Les deux lisent désormais ici.
 *
 * La règle : c'est le fournisseur du MODÈLE DU FIL, sauf onglet ouvert à la main dans l'une des deux
 * pop-ups. Cet onglet vaut pour ce fil et ce modèle seulement : changer de fil, ou choisir un modèle
 * d'un autre fournisseur, l'oublie et ramène les deux sur le fournisseur du modèle. Ouvrir un onglet
 * ne change jamais le modèle : on peut regarder le quota de Gemini sans que le fil y passe.
 */
interface OngletOuvert {
  fil: string | null
  duModele: string | undefined
  fournisseur: string
}

let ouvert: OngletOuvert | null = null
const abonnes = new Set<() => void>()

function poser(suivant: OngletOuvert | null): void {
  ouvert = suivant
  abonnes.forEach((prevenir) => prevenir())
}

function abonner(prevenir: () => void): () => void {
  abonnes.add(prevenir)
  return () => abonnes.delete(prevenir)
}

/**
 * `fil` : le fil dont on règle le modèle, le même des deux côtés ; `null` = le fil neuf, pas encore
 * créé ; `undefined` = aucun fil (Routage), rien n'est partagé. `duModele` : le fournisseur de son
 * modèle. `ouvrir(undefined)` revient à ce fournisseur.
 */
export function useFournisseurAffiche(
  fil: string | null | undefined,
  duModele: string | undefined
): { fournisseur: string | undefined; ouvrir: (fournisseur: string | undefined) => void } {
  const onglet = useSyncExternalStore(abonner, () => ouvert)
  const ouvrir = useCallback(
    (fournisseur: string | undefined): void => {
      if (fil === undefined) return
      poser(fournisseur === undefined ? null : { fil, duModele, fournisseur })
    },
    [fil, duModele]
  )
  // Fil quitté ou modèle changé : l'onglet ouvert à la main s'oublie, il ne resurgit pas au retour.
  useEffect(
    () => () => {
      if (ouvert && ouvert.fil === fil && ouvert.duModele === duModele) poser(null)
    },
    [fil, duModele]
  )
  const valable = onglet !== null && onglet.fil === fil && onglet.duModele === duModele
  return { fournisseur: valable ? onglet.fournisseur : duModele, ouvrir }
}
