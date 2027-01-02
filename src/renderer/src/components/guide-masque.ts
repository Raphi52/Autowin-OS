import { useSyncExternalStore } from 'react'

/** Les projets dont le guide est masqué sur ce poste, gardés d'un lancement à l'autre. */
const CLE = 'autowin.guide.projetsMasques'
const CHANGE = 'autowin:guide-masque'

function lire(): string[] {
  try {
    const lu: unknown = JSON.parse(window.localStorage.getItem(CLE) ?? '[]')
    return Array.isArray(lu) ? lu.filter((cle): cle is string => typeof cle === 'string') : []
  } catch {
    return []
  }
}

/** Masque le guide d'un projet, ou le remet : l'écran ouvert suit aussitôt. */
export function masquerLeGuide(projet: string, masque: boolean): void {
  const autres = lire().filter((cle) => cle !== projet)
  window.localStorage.setItem(CLE, JSON.stringify(masque ? [...autres, projet] : autres))
  window.dispatchEvent(new Event(CHANGE))
}

function suivre(rappel: () => void): () => void {
  window.addEventListener(CHANGE, rappel)
  return () => window.removeEventListener(CHANGE, rappel)
}

export function useGuideMasque(projet: string | undefined): boolean {
  return useSyncExternalStore(suivre, () => projet !== undefined && lire().includes(projet))
}
