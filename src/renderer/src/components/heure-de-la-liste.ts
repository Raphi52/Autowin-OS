import { useSyncExternalStore } from 'react'
import { debutDuJour } from './vue-des-fils'

/**
 * L'HEURE QUI TOURNE DANS LA LISTE DES FILS. Un seul minuteur pour toutes les lignes, arrêté quand plus
 * aucune n'est à l'écran. Chacun s'abonne à ce qu'il affiche (un texte, un jour), pas à l'heure : React
 * ne redessine que ce qui change.
 */
const abonnes = new Set<() => void>()
let minuterie: ReturnType<typeof setInterval> | undefined

export function abonnerALaMinute(prevenir: () => void): () => void {
  abonnes.add(prevenir)
  minuterie ??= setInterval(() => {
    for (const abonne of [...abonnes]) abonne()
  }, 60_000)
  return () => {
    abonnes.delete(prevenir)
    if (abonnes.size > 0) return
    clearInterval(minuterie)
    minuterie = undefined
  }
}

const lireLeJour = (): number => debutDuJour(Date.now())

/** Minuit du jour en cours : « Aujourd'hui » devient « Hier » sans toucher à l'app. */
export function useJourCourant(): number {
  return useSyncExternalStore(abonnerALaMinute, lireLeJour)
}
