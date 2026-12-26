import { useSyncExternalStore } from 'react'

/** Le battement arrive toutes les 5 s : passé ce silence, dire « Au travail » serait un mensonge. */
const SILENCE_MAX_MS = 60_000

/**
 * Dernier battement du travail de chaque fil, écrit par l'écoute unique du chat
 * (`chat-view-montage.ts`) et lu par `TravailDuFil`. Hors de l'état de `ChatView` : un battement
 * toutes les 5 s n'a pas à redessiner le fil.
 */
const notes = new Map<string, { texte: string; minuteur: number }>()
const abonnes = new Set<() => void>()
const prevenir = (): void => abonnes.forEach((abonne) => abonne())

export function oublierTravailDuFil(fil: string): void {
  window.clearTimeout(notes.get(fil)?.minuteur)
  if (notes.delete(fil)) prevenir()
}

export function noterTravailDuFil(fil: string, texte: string): void {
  window.clearTimeout(notes.get(fil)?.minuteur)
  const minuteur = window.setTimeout(() => oublierTravailDuFil(fil), SILENCE_MAX_MS)
  notes.set(fil, { texte, minuteur })
  prevenir()
}

export function useTravailDuFil(fil: string): string | undefined {
  return useSyncExternalStore(
    (abonne) => {
      abonnes.add(abonne)
      return () => abonnes.delete(abonne)
    },
    () => notes.get(fil)?.texte
  )
}
