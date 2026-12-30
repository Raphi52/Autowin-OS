// Les fichiers que Godot refait à l'import, lus dans les fiches `.import` que git publie avec leur source.
import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

/**
 * Parmi `ignores` (chemins relatifs au dépôt), ceux qu'une fiche `.import` voisine déclare produire.
 * `publiables` rend les fichiers que git ne tient pas pour ignorés parmi ceux demandés : une source ou une
 * fiche ignorée ne partirait pas avec le travail, et son produit serait alors le seul exemplaire.
 */
export function produitsDImportGodot(
  repo: string,
  ignores: readonly string[],
  publiables: (chemins: readonly string[]) => string[]
): Set<string> {
  const produits = new Set<string>()
  const dossiers = [...new Set(ignores.map((chemin) => posix.dirname(chemin)))]
  if (!dossiers.length) return produits
  const fiches = publiables(
    dossiers.map((dossier) => `:(glob)${dossier === '.' ? '' : `${echapper(dossier)}/`}*.import`)
  )
  for (const fiche of fiches) {
    const source = fiche.slice(0, -'.import'.length)
    const lue = lireFiche(join(repo, fiche))
    // `res://` part du projet Godot, pas du dépôt : sa racine est ce qui précède la source déclarée.
    if (!lue || !(source === lue.source || source.endsWith(`/${lue.source}`))) continue
    if (!publiables([`:(literal)${source}`]).includes(source)) continue
    const racine = source.slice(0, source.length - lue.source.length)
    for (const produit of lue.produits) produits.add(racine + produit)
  }
  return produits
}

/** Un crochet dans un nom de dossier est un motif pour `:(glob)`. */
const echapper = (dossier: string): string => dossier.replace(/[\\*?[\]]/g, '\\$&')

function lireFiche(chemin: string): { source: string; produits: string[] } | undefined {
  try {
    const texte = readFileSync(chemin, 'utf8')
    const source = /^source_file="res:\/\/([^"]+)"/m.exec(texte)?.[1]
    const liste = /^dest_files=\[([^\]]*)\]/m.exec(texte)?.[1]
    if (!source || !liste) return undefined
    return { source, produits: [...liste.matchAll(/"res:\/\/([^"]+)"/g)].map((m) => m[1]) }
  } catch {
    // Fiche illisible ou retirée de la copie : elle ne prouve rien, le fichier bloque.
    return undefined
  }
}
