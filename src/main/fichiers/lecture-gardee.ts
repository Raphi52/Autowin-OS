import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

/**
 * UN PETIT FICHIER DE RÉGLAGE, GARDÉ EN MÉMOIRE ET RELU SANS TENIR LA FENÊTRE.
 *
 * Une lecture synchrone dure ce que dure le disque. Mesuré le 2026-12-25, disque système saturé :
 * 56 s puis 82 s de fenêtre figée sur un fichier de quelques octets, relu à chaque appel.
 *
 * La première lecture reste synchrone : l'appelant a besoin de la valeur. Ensuite la valeur gardée
 * est rendue tout de suite, et une relecture part en arrière-plan. Un changement sur disque arrive
 * donc avec un appel de retard. Un fichier absent n'est jamais gardé : une installation posée après
 * coup se voit à l'appel suivant.
 */

/** Âge à partir duquel un appel lance une relecture. */
export const RELECTURE_MS = 2_000

const gardes = new Map<string, { texte: string; luLe: number; relecture: boolean }>()

/** Le texte du fichier ; lève comme `readFileSync` quand il est absent ou illisible. */
export function lireTexteGarde(chemin: string): string {
  const garde = gardes.get(chemin)
  if (!garde) {
    const texte = readFileSync(chemin, 'utf8')
    gardes.set(chemin, { texte, luLe: Date.now(), relecture: false })
    return texte
  }
  if (!garde.relecture && Date.now() - garde.luLe >= RELECTURE_MS) {
    garde.relecture = true
    readFile(chemin, 'utf8').then(
      (texte) => gardes.set(chemin, { texte, luLe: Date.now(), relecture: false }),
      // Occupé ou disque muet : la valeur gardée reste bonne. Seul un fichier retiré la fait oublier.
      (erreur: NodeJS.ErrnoException) => {
        if (erreur.code === 'ENOENT') gardes.delete(chemin)
        else gardes.set(chemin, { texte: garde.texte, luLe: Date.now(), relecture: false })
      }
    )
  }
  return garde.texte
}
