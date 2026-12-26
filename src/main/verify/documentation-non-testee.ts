import { porteeAvantPublication } from '../commands/verify-command'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { readTestsCitant } from '../git/git-read-main'

/** Les tests qui citent un texte ; `undefined` : la recherche n'a pas pu conclure. */
export type ChercherLesCitants = (motif: string) => Promise<readonly string[] | undefined>

/**
 * CE QUI JUGE UN FICHIER : sa portée avant publication, sinon les tests qui le nomment. Une seule règle pour
 * choisir les tests d'une publication et pour dire qu'une documentation n'est testée par personne.
 */
export async function testsQuiJugent(
  fichier: string,
  citant: ChercherLesCitants
): Promise<readonly string[] | undefined> {
  return (
    (await porteeAvantPublication([fichier], citant)) ??
    // Hors du graphe d'imports et des familles connues : seuls le jugent les tests qui le nomment.
    (await citant(fichier.slice(fichier.lastIndexOf('/') + 1)))
  )
}

/**
 * La branche a avancé de `depuis` à `vers` pendant un contrôle : le vert obtenu vaut-il encore ? Oui seulement
 * si tout ce qui les sépare est du `.md` que personne ne teste. Les tests se cherchent dans `arbre`, la fusion
 * qui va entrer : le travail contrôlé peut apporter lui-même le test qui lit cette documentation.
 *
 * Le moindre doute (commit illisible, recherche impossible) rend `false` : le contrôle se rejoue.
 */
export async function seuleDocumentationNonTestee(entree: {
  repo: string
  depuis: string
  vers: string
  arbre: string
}): Promise<boolean> {
  const { repo, depuis, vers, arbre } = entree
  try {
    const { stdout } = await execFileHorsFil(
      'git',
      ['diff-tree', '-r', '-z', '--name-only', '--no-renames', depuis, vers],
      { cwd: repo, windowsHide: true, timeout: 120_000 }
    )
    const fichiers = stdout.split('\0').filter(Boolean)
    if (fichiers.some((fichier) => !/\.md$/iu.test(fichier))) return false
    const trouves = new Map<string, Promise<readonly string[] | undefined>>()
    for (const fichier of fichiers) {
      const tests = await testsQuiJugent(fichier, (motif) => {
        const recherche = trouves.get(motif) ?? readTestsCitant(repo, motif, arbre)
        trouves.set(motif, recherche)
        return recherche
      })
      if (!tests || tests.length > 0) return false
    }
    return true
  } catch {
    return false
  }
}
