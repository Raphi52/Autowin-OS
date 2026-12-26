/**
 * LE DÉCOUPAGE D'UNE SUITE EN BLOCS lançables un par un (vue Maintenance, tests unitaires).
 *
 * Un bloc = un dossier entier dès qu'il tient sous `FICHIERS_PAR_BLOC`. Au-delà, on descend dans ses
 * sous-dossiers, et ses propres fichiers se coupent en parties. Rien n'est propre à un projet : le
 * découpage ne lit que les chemins rendus par le harnais. Pur, donc testable sans disque.
 */

export interface BlocDeTests {
  id: string
  /** Dossier relatif à la racine du projet, `.` pour la racine. */
  dossier: string
  /** Renseigné quand les fichiers directs du dossier ont été coupés. */
  partie?: { n: number; total: number }
  /** Chemins relatifs, `/` partout, triés. */
  fichiers: string[]
  /** Ce qui se passe au harnais pour jouer ce bloc et lui seul. */
  cibles: string[]
}

export const FICHIERS_PAR_BLOC = 60
/** `cmd.exe` refuse une ligne de plus de 8 191 caractères : la marge couvre la commande elle-même. */
export const CARACTERES_PAR_BLOC = 6_000

function couper(fichiers: string[]): string[][] {
  // Parties égales : 62 fichiers font deux blocs de 31, pas un de 60 et un de 2.
  const parPartie = Math.ceil(fichiers.length / Math.ceil(fichiers.length / FICHIERS_PAR_BLOC))
  const parties: string[][] = []
  let taille = 0
  for (const fichier of fichiers) {
    const courante = parties.at(-1)
    // 3 : l'espace et les guillemets éventuels autour du chemin.
    const ajout = fichier.length + 3
    if (!courante || courante.length >= parPartie || taille + ajout > CARACTERES_PAR_BLOC) {
      parties.push([fichier])
      taille = ajout
    } else {
      courante.push(fichier)
      taille += ajout
    }
  }
  return parties
}

export function decouperEnBlocs(chemins: readonly string[]): BlocDeTests[] {
  const blocs: BlocDeTests[] = []
  const tous = [...new Set(chemins)].sort()

  const descendre = (dossier: string, fichiers: string[]): void => {
    if (dossier && fichiers.length <= FICHIERS_PAR_BLOC) {
      blocs.push({ id: dossier, dossier, fichiers, cibles: [`${dossier}/`] })
      return
    }
    const prefixe = dossier ? `${dossier}/` : ''
    const directs: string[] = []
    const enfants = new Map<string, string[]>()
    for (const fichier of fichiers) {
      const reste = fichier.slice(prefixe.length)
      const barre = reste.indexOf('/')
      if (barre < 0) directs.push(fichier)
      else {
        const enfant = prefixe + reste.slice(0, barre)
        const liste = enfants.get(enfant)
        if (liste) liste.push(fichier)
        else enfants.set(enfant, [fichier])
      }
    }
    const parties = couper(directs)
    parties.forEach((partie, i) => {
      blocs.push({
        id: `${dossier || '.'}#${i + 1}`,
        dossier: dossier || '.',
        ...(parties.length > 1 ? { partie: { n: i + 1, total: parties.length } } : {}),
        fichiers: partie,
        cibles: partie
      })
    })
    for (const [enfant, liste] of enfants) descendre(enfant, liste)
  }

  descendre('', tous)
  return blocs
}

/**
 * Lit la liste rendue par `vitest list --filesOnly --json` (objets `{ file }`) ou par
 * `jest --listTests --json` (chaînes) et la ramène à la racine. `null` si rien n'est lisible : une
 * liste illisible ne se présente jamais comme un projet sans test.
 */
export function lireListeDeFichiers(sortie: string, racine: string): string[] | null {
  const base = racine.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
  const fin = sortie.lastIndexOf(']') + 1
  // Du bruit de npm peut précéder la liste, crochets compris : on essaie chaque début de tableau.
  for (let i = sortie.indexOf('['); i >= 0 && i < fin; i = sortie.indexOf('[', i + 1)) {
    let lu: unknown
    try {
      lu = JSON.parse(sortie.slice(i, fin))
    } catch {
      continue
    }
    if (!Array.isArray(lu)) continue
    return lu.flatMap((entree: unknown) => {
      const brut = typeof entree === 'string' ? entree : (entree as { file?: unknown } | null)?.file
      if (typeof brut !== 'string') return []
      const chemin = brut.replace(/\\/g, '/')
      return [
        chemin.toLowerCase().startsWith(base.toLowerCase()) ? chemin.slice(base.length) : chemin
      ]
    })
  }
  return null
}
