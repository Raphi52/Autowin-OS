import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

/**
 * Une citation `chemin:ligne` d'un cadrage est-elle introuvable dans le workspace ? Lecture seule.
 * Un chemin absolu ou hors du workspace n'est pas juge (non resoluble ici) : jamais reclasse.
 */
export function citationIntrouvableSurDisque(
  racine: string,
  chemin: string,
  ligne?: number
): boolean {
  if (isAbsolute(chemin)) return false
  const absolu = resolve(racine, chemin)
  if (relative(racine, absolu).startsWith('..')) return false
  try {
    if (!statSync(absolu).isFile()) return true
    if (ligne === undefined) return false
    return readFileSync(absolu, 'utf8').split(String.fromCharCode(10)).length < ligne
  } catch {
    return true
  }
}
