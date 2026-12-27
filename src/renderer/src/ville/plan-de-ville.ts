/**
 * LE PLAN DE LA VILLE — calcul pur : quel fichier va dans quel quartier, et qui occupe les places.
 *
 * Un quartier est un DOSSIER du projet, un bâtiment un FICHIER. Un gros dossier se découpe en ses
 * sous-dossiers, sinon la moitié des projets tiendrait en un seul quartier `src`.
 */
import type { BatimentDeVille, DemandeDeVille, ProjetDeVille } from '../../../shared/ville'

export interface FichierEnVille {
  chemin: string
  /** Le chemin en minuscules : Windows ne distingue pas la casse. */
  cle: string
  /** `null` : fichier que l'app n'a pas pu lire, sa taille est inconnue. */
  mesure: BatimentDeVille | null
}

export interface QuartierEnVille {
  nom: string
  /** Du plus gros au plus petit. */
  fichiers: FichierEnVille[]
}

export const QUARTIERS_MAX = 8
/** Un quartier plus gros que cela, et que cette part de la ville, se découpe. */
const GROS_QUARTIER = 12
const PART_MAX = 0.2

/** Range les chemins par dossier, en découpant les plus gros groupes tant qu'il reste de la place. */
export function dossiersEnQuartiers(chemins: readonly string[]): Map<string | null, string[]> {
  let groupes = new Map<string, string[]>([['', [...chemins]]])
  const entiers = new Set<string>()
  for (;;) {
    const seuil = Math.max(GROS_QUARTIER, chemins.length * PART_MAX)
    const gros = [...groupes]
      .filter(
        ([dossier, liste]) => !entiers.has(dossier) && (dossier === '' || liste.length > seuil)
      )
      .sort((a, b) => b[1].length - a[1].length)[0]
    if (!gros) break
    const [dossier, liste] = gros
    const enfants = new Map<string, string[]>()
    for (const chemin of liste) {
      const reste = dossier ? chemin.slice(dossier.length + 1) : chemin
      const coupe = reste.indexOf('/')
      const cle =
        coupe < 0
          ? dossier
          : dossier
            ? `${dossier}/${reste.slice(0, coupe)}`
            : reste.slice(0, coupe)
      enfants.set(cle, [...(enfants.get(cle) ?? []), chemin])
    }
    // Ses fichiers propres restent ensemble : ce groupe-là ne se découpe plus.
    entiers.add(dossier)
    groupes.delete(dossier)
    groupes = new Map([...groupes, ...enfants])
  }
  const ranges = [...groupes].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  if (ranges.length <= QUARTIERS_MAX) return new Map(ranges)
  const gardes = ranges.slice(0, QUARTIERS_MAX - 1)
  const reunis = ranges.slice(QUARTIERS_MAX - 1).flatMap(([, liste]) => liste)
  return new Map<string | null, string[]>([...gardes, [null, reunis]])
}

/**
 * Les quartiers du projet : ses fichiers mesurés, plus ceux que les demandes montrées ont touchés. Un
 * fichier supprimé depuis n'est plus dans la ville, sauf le jour où une demande y a travaillé.
 */
export function quartiersDeVille(
  projet: ProjetDeVille,
  montrees: readonly DemandeDeVille[],
  libelles: { racine: string; autres: string }
): QuartierEnVille[] {
  const { batiments } = projet
  const fichiers = new Map<string, FichierEnVille>()
  const ajouter = (chemin: string): void => {
    const cle = chemin.toLowerCase()
    if (!fichiers.has(cle)) fichiers.set(cle, { chemin, cle, mesure: batiments?.[cle] ?? null })
  }
  for (const d of projet.demandes)
    for (const chemin of d.fichiers)
      if (!batiments || batiments[chemin.toLowerCase()]) ajouter(chemin)
  for (const d of montrees) d.fichiers.forEach(ajouter)
  const parChemin = new Map([...fichiers.values()].map((f) => [f.chemin, f]))
  const groupes = [...dossiersEnQuartiers([...parChemin.keys()])].filter(([, l]) => l.length)
  const noms = nomsDesQuartiers(
    groupes.map(([dossier]) => ({ dossier })),
    libelles
  )
  return groupes.map(([, liste], i) => ({
    nom: noms[i],
    fichiers: liste
      .map((chemin) => parChemin.get(chemin) as FichierEnVille)
      .sort((x, y) => (y.mesure?.lignes ?? 0) - (x.mesure?.lignes ?? 0) || (x.cle < y.cle ? -1 : 1))
  }))
}

/**
 * Qui habite les places d'un quartier : d'abord les fichiers voulus, dans leur ordre, puis ceux qui y
 * étaient déjà, puis les plus gros. Un habitant qui reste garde SA place : rien ne saute sous les yeux.
 */
export function habitants(
  avant: readonly (string | null)[],
  voulus: readonly string[],
  tous: readonly string[]
): (string | null)[] {
  const places = avant.length
  const presents = new Set(tous)
  const ici = new Set(voulus)
  const elus = new Set([
    ...voulus.filter((c) => presents.has(c)).slice(0, places),
    ...avant.filter((c): c is string => c !== null && presents.has(c) && !ici.has(c)),
    ...tous
  ])
  const gardes = new Set([...elus].slice(0, places))
  const apres = avant.map((c) => (c !== null && gardes.delete(c) ? c : null))
  const entrants = [...gardes]
  return apres.map((c) => c ?? entrants.shift() ?? null)
}

/** Le nom court d'un quartier : le dernier dossier, et son parent quand deux quartiers se confondent. */
export function nomsDesQuartiers(
  quartiers: readonly { dossier: string | null }[],
  libelles: { racine: string; autres: string }
): string[] {
  const court = (dossier: string, n: number): string => dossier.split('/').slice(-n).join('/')
  const dossiers = quartiers.flatMap((q) => (q.dossier ? [q.dossier] : []))
  return quartiers.map(({ dossier }) => {
    if (dossier === null) return libelles.autres
    if (!dossier) return libelles.racine
    const seul = court(dossier, 1)
    return dossiers.filter((d) => court(d, 1) === seul).length > 1 ? court(dossier, 2) : seul
  })
}

/** « < 1 % » plutôt que « 0 % » : une ligne écrite n'est pas rien. */
export function pourcent(part: number): string {
  return part > 0 && part < 0.01 ? '< 1 %' : `${Math.round(part * 100)} %`
}

const NUANCES = [
  [212, 74, 53],
  [5, 82, 58],
  [152, 66, 38],
  [311, 78, 44],
  [38, 92, 50],
  [265, 65, 58],
  [187, 76, 42],
  [88, 78, 41],
  [231, 60, 43],
  [22, 60, 42]
] as const
/** La couleur d'une demande, d'après son rang dans le jour ; elle fonce un peu à chaque tour complet. */
export function couleurDeLaDemande(rang: number): string {
  const [h, s, l] = NUANCES[rang % NUANCES.length]
  const tour = Math.floor(rang / NUANCES.length)
  return `hsl(${(h + tour * 13) % 360}, ${s}%, ${l - (tour % 3) * 5}%)`
}

/** Ce qu'une demande a écrit dans les fichiers dont on connaît les lignes ; `null` si aucun. */
export function partEcrite(
  demande: DemandeDeVille,
  batiments: ProjetDeVille['batiments']
): { lignes: number; total: number } | null {
  let lignes = 0
  let total = 0
  for (const [cle, parBloc] of Object.entries(demande.ecrites ?? {})) {
    const taille = batiments?.[cle]?.lignes
    if (!taille) continue
    total += taille
    lignes += parBloc.reduce((s, n) => s + n, 0)
  }
  return total ? { lignes, total } : null
}
