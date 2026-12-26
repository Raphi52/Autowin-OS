/**
 * CE QUE MONTRE L'ACCUEIL : le village des agents, ou la ville du projet. Lu par l'Accueil et par le
 * fond de l'app, qui met la scène du village en veille quand la ville la couvre. Retenu sur le poste.
 */
import { useSyncExternalStore } from 'react'
import { autowinStorageKey } from '../storage-keys'

export type ModeAccueil = 'village' | 'ville'

const CLE = autowinStorageKey('home.mode.v1')
const abonnes = new Set<() => void>()
let mode: ModeAccueil | null = null

export function lireModeAccueil(): ModeAccueil {
  if (mode === null) {
    try {
      mode = window.localStorage.getItem(CLE) === 'ville' ? 'ville' : 'village'
    } catch {
      mode = 'village'
    }
  }
  return mode
}

export function choisirModeAccueil(choix: ModeAccueil): void {
  if (choix === lireModeAccueil()) return
  mode = choix
  try {
    window.localStorage.setItem(CLE, choix)
  } catch {
    // Pas d'écriture possible : le choix vaut pour la session.
  }
  abonnes.forEach((fn) => fn())
}

function abonner(fn: () => void): () => void {
  abonnes.add(fn)
  return () => abonnes.delete(fn)
}

export function useModeAccueil(): ModeAccueil {
  return useSyncExternalStore(abonner, lireModeAccueil, lireModeAccueil)
}

/** Pour les tests : relit le choix enregistré. */
export function reinitialiserModeAccueil(): void {
  mode = null
}
