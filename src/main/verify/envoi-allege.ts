import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { ChercherLesCitants } from './documentation-non-testee'

/**
 * L'ENVOI ALLÉGÉ : avant un envoi, seuls les tests PROPRES aux fichiers touchés se jouent.
 *
 * Mesuré le 2026-12-26 sur 15 h : 12 contrôles « tout ce qui importe ou cite le fichier », 4 h 25 de
 * calcul, 7 coupés sans résultat. Ce que la portée courte ne voit pas, la suite complète de la nuit le
 * juge (`task-manager/suite-de-nuit.ts`).
 *
 * Le projet le demande dans son `package.json` : `"autowin": {"envoiAllege": {"sensibles": ["src/x/"]}}`.
 * Sans cette clé, rien ne change : un projet que nulle suite de nuit ne rattrape garde la portée large.
 * Un chemin qui commence par une entrée de `sensibles` la garde aussi : une casse y coûterait un envoi
 * faux, une conversation perdue ou une protection ouverte, bien avant la nuit.
 */
export interface EnvoiAllege {
  sensibles: readonly string[]
}

const FICHIER_DE_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const JUGE_PAR_SON_VOISIN = /\.(?:[cm]?[jt]sx?|css|scss|sass|less)$/

/**
 * Au-delà, les voisins ne sont plus un petit contrôle : les 179 de `ChatView` dépassaient dix minutes le
 * 2026-12-26. Seul `x.test.*` se joue alors avant l'envoi, les autres la nuit.
 */
export const VOISINS_MAX = 20

export const estUnFichierDeTest = (chemin: string): boolean => FICHIER_DE_TEST.test(chemin)

const versSlash = (chemin: string): string => chemin.replaceAll('\\', '/')

/** `undefined` : clé absente ou illisible, donc portée large. */
export function envoiAllegeDeclare(repo: string): EnvoiAllege | undefined {
  try {
    const { autowin } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      autowin?: { envoiAllege?: { sensibles?: unknown } }
    }
    const sensibles = autowin?.envoiAllege?.sensibles
    if (!Array.isArray(sensibles) || !sensibles.every((s) => typeof s === 'string' && s.trim()))
      return undefined
    return { sensibles }
  } catch {
    return undefined
  }
}

export function estSensible(fichier: string, { sensibles }: EnvoiAllege): boolean {
  const chemin = versSlash(fichier)
  return sensibles.some((debut) => chemin.startsWith(debut))
}

/**
 * Les tests propres à un fichier : lui-même s'il en est un, sinon ses voisins de même nom (`x.test.ts`,
 * `x.sujet.test.ts` pour `x.ts`). Ce qui n'est ni code ni style n'a pas de voisin : les tests qui le nomment.
 * Un `.md` se cherche avec son dossier : « SKILL.md » seul ramène les tests de toutes les skills.
 * Liste vide : aucun, la nuit le jugera. `undefined` : la recherche n'a pas pu conclure.
 */
export async function testsPropres(
  repo: string,
  fichier: string,
  citant: ChercherLesCitants
): Promise<readonly string[] | undefined> {
  const chemin = versSlash(fichier)
  if (estUnFichierDeTest(chemin)) return existsSync(join(repo, chemin)) ? [chemin] : []
  const nom = posix.basename(chemin)
  if (/\.md$/i.test(nom)) return citant(chemin.split('/').slice(-2).join('/'))
  if (!JUGE_PAR_SON_VOISIN.test(nom)) return citant(nom)
  const dossier = posix.dirname(chemin)
  const debut = `${nom.slice(0, nom.lastIndexOf('.'))}.`
  try {
    const voisins = readdirSync(join(repo, dossier)).filter(
      (voisin) => voisin.startsWith(debut) && estUnFichierDeTest(voisin)
    )
    const retenus =
      voisins.length > VOISINS_MAX
        ? voisins.filter((voisin) => /^(?:test|spec)\.\w+$/.test(voisin.slice(debut.length)))
        : voisins
    return retenus.map((voisin) => posix.join(dossier, voisin))
  } catch (erreur) {
    // Dossier supprimé par le travail lui-même : plus aucun test voisin. Toute autre panne reste une question.
    return (erreur as NodeJS.ErrnoException).code === 'ENOENT' ? [] : undefined
  }
}
