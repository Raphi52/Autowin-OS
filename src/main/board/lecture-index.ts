/**
 * LA RELECTURE DU PARTAGE DU BOARD, GARDÉE EN MÉMOIRE.
 *
 * Les post-it des collègues (`board-collegues.ts`), leurs fils (`fils-partages.ts`) et leur présence dans
 * l'Accueil (`../mascotte/quartier-presence-collegues.ts`) se relisent au même endroit : un partage réseau,
 * parfois lent ou injoignable. Deux économies communes :
 * un passage est partagé par ceux qui le demandent en même temps puis resservi pendant un délai, et un
 * fichier inchangé n'est pas rouvert.
 *
 * Le dossier du Board se change dans les réglages pendant que l'app tourne, donc pendant une lecture :
 * tout ce qui est gardé ici l'est par dossier ET par poste, jamais pour « la dernière lecture ».
 */
import { readFile } from 'node:fs/promises'

/** Le dossier du Board et le sous-dossier de CE poste, que la relecture saute. */
export interface EmplacementDuBoard {
  dossier: string
  poste: string
}

/**
 * Un passage à la fois par emplacement, resservi pendant `delaiMs` à partir de sa fin. Un passage qui
 * échoue ne laisse rien : ceux qui l'attendaient reçoivent l'erreur, la demande suivante relit.
 */
export function creerRelectureEspacee<R>(options: {
  relire: (dossier: string, poste: string) => Promise<R>
  maintenant: () => number
  delaiMs: number
}): (ou: EmplacementDuBoard) => Promise<R> {
  const { relire, maintenant, delaiMs } = options
  const passages = new Map<string, { enCours?: Promise<R>; fini?: { a: number; resultat: R } }>()
  return ({ dossier, poste }) => {
    const cle = `${dossier}\u0000${poste}`
    const passage = passages.get(cle) ?? {}
    passages.set(cle, passage)
    if (passage.fini && maintenant() - passage.fini.a < delaiMs)
      return Promise.resolve(passage.fini.resultat)
    passage.enCours ??= relire(dossier, poste)
      .then((resultat) => {
        passage.fini = { a: maintenant(), resultat }
        return resultat
      })
      .finally(() => {
        passage.enCours = undefined
      })
    return passage.enCours
  }
}

/** Ce qu'un fichier a donné à sa dernière lecture, resservi tant que sa date et sa taille tiennent. */
export function creerLectureSiChange<T>(): (
  fichier: string,
  etat: { mtimeMs: number; size: number },
  analyser: (contenu: string) => T
) => Promise<T> {
  const lectures = new Map<string, { mtimeMs: number; size: number; lu: T }>()
  return async (fichier, { mtimeMs, size }, analyser) => {
    const connue = lectures.get(fichier)
    if (connue && connue.mtimeMs === mtimeMs && connue.size === size) return connue.lu
    const lu = analyser(await readFile(fichier, 'utf8'))
    lectures.set(fichier, { mtimeMs, size, lu })
    return lu
  }
}
