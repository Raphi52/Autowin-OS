/**
 * LE PLAN DE LA VILLE — calcul pur : où va chaque immeuble, et quels étages il porte.
 *
 * Un quartier est un DOSSIER du projet, un immeuble un FICHIER, un étage une DEMANDE. Un gros dossier
 * se découpe en ses sous-dossiers, sinon la moitié des projets tiendrait en un seul quartier `src`.
 */
import type { DemandeDeVille } from '../../../shared/ville'

export interface Immeuble {
  chemin: string
  nom: string
  quartier: number
  /** Le centre de son emplacement, au sol. */
  x: number
  z: number
  /** Rangs dans la liste des demandes, du plus ancien au plus récent : du sol au toit. */
  etages: number[]
  hauteurDEtage: number
}

export interface Quartier {
  /** Le dossier, `''` pour la racine du projet, `null` pour les petits dossiers réunis. */
  dossier: string | null
  x: number
  z: number
  largeur: number
  profondeur: number
  immeubles: number
}

export interface PlanDeVille {
  quartiers: Quartier[]
  immeubles: Immeuble[]
  /** La demi-largeur du carré qui contient toute la ville : la caméra s'y règle. */
  rayon: number
}

export const QUARTIERS_MAX = 14
/** Un quartier plus gros que cela, et que cette part de la ville, se découpe. */
const GROS_QUARTIER = 12
const PART_MAX = 0.2
const PAS = 1.25
const MARGE = 0.55
const RUE = 1.7
const HAUTEUR_DETAGE = 0.8
const HAUTEUR_MAX = 10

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

interface Rectangle {
  x: number
  z: number
  l: number
  p: number
}

/** Pose chaque quartier contre ceux déjà posés, au plus près du centre : une île, pas une grille. */
function poserLesQuartiers(tailles: readonly { l: number; p: number }[]): Rectangle[] {
  const poses: Rectangle[] = []
  const libre = (r: Rectangle): boolean =>
    poses.every(
      (o) =>
        Math.abs(o.x - r.x) >= (o.l + r.l) / 2 + RUE - 0.01 ||
        Math.abs(o.z - r.z) >= (o.p + r.p) / 2 + RUE - 0.01
    )
  for (const { l, p } of tailles) {
    let choisi: Rectangle = { x: 0, z: 0, l, p }
    let distance = poses.length ? Infinity : 0
    for (const o of poses) {
      const dx = (o.l + l) / 2 + RUE
      const dz = (o.p + p) / 2 + RUE
      const ax = (o.l - l) / 2
      const az = (o.p - p) / 2
      for (const [x, z] of [
        [dx, 0],
        [dx, az],
        [dx, -az],
        [-dx, 0],
        [-dx, az],
        [-dx, -az],
        [0, dz],
        [ax, dz],
        [-ax, dz],
        [0, -dz],
        [ax, -dz],
        [-ax, -dz]
      ]) {
        const r = { x: o.x + x, z: o.z + z, l, p }
        const d = Math.hypot(r.x, r.z)
        if (d < distance && libre(r)) {
          choisi = r
          distance = d
        }
      }
    }
    poses.push(choisi)
  }
  return poses
}

export function planDeVille(demandes: readonly DemandeDeVille[]): PlanDeVille {
  const etages = new Map<string, { chemin: string; rangs: number[] }>()
  demandes.forEach((d, rang) => {
    for (const chemin of d.fichiers) {
      const cle = chemin.toLowerCase()
      const deja = etages.get(cle)
      if (!deja) etages.set(cle, { chemin, rangs: [rang] })
      else if (deja.rangs.at(-1) !== rang) deja.rangs.push(rang)
    }
  })
  const parChemin = new Map([...etages.values()].map((e) => [e.chemin, e.rangs]))
  const groupes = [...dossiersEnQuartiers([...parChemin.keys()])].filter(([, l]) => l.length)
  const grilles = groupes.map(([, liste]) => {
    const colonnes = Math.ceil(Math.sqrt(liste.length * 1.3))
    return { colonnes, rangees: Math.ceil(liste.length / colonnes) }
  })
  const poses = poserLesQuartiers(
    grilles.map((g) => ({ l: g.colonnes * PAS + 2 * MARGE, p: g.rangees * PAS + 2 * MARGE }))
  )
  // Le centre de la ville est celui de son contour, pas celui du premier quartier posé.
  const bord = (f: (r: Rectangle) => number): number[] => poses.map(f)
  const gauche = Math.min(0, ...bord((r) => r.x - r.l / 2))
  const droite = Math.max(0, ...bord((r) => r.x + r.l / 2))
  const fond = Math.min(0, ...bord((r) => r.z - r.p / 2))
  const devant = Math.max(0, ...bord((r) => r.z + r.p / 2))
  const cx = (gauche + droite) / 2
  const cz = (fond + devant) / 2

  const quartiers: Quartier[] = []
  const immeubles: Immeuble[] = []
  groupes.forEach(([dossier, liste], q) => {
    const { x, z, l, p } = poses[q]
    quartiers.push({
      dossier,
      x: x - cx,
      z: z - cz,
      largeur: l,
      profondeur: p,
      immeubles: liste.length
    })
    const { colonnes, rangees } = grilles[q]
    liste.forEach((chemin, i) => {
      const rangs = parChemin.get(chemin) as number[]
      immeubles.push({
        chemin,
        nom: chemin.slice(chemin.lastIndexOf('/') + 1),
        quartier: q,
        x: x - cx + ((i % colonnes) - (colonnes - 1) / 2) * PAS,
        z: z - cz + (Math.floor(i / colonnes) - (rangees - 1) / 2) * PAS,
        etages: rangs,
        hauteurDEtage: Math.min(HAUTEUR_DETAGE, HAUTEUR_MAX / rangs.length)
      })
    })
  })
  return { quartiers, immeubles, rayon: Math.max(4, (droite - gauche) / 2, (devant - fond) / 2) }
}

/** Le nom court d'un quartier : le dernier dossier, et son parent quand deux quartiers se confondent. */
export function nomsDesQuartiers(
  quartiers: readonly Pick<Quartier, 'dossier'>[],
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

/** La teinte (0-1) d'une demande : l'angle d'or écarte les voisines ; le rouge reste aux refus. */
export function teinteDeLaDemande(rang: number): number {
  return 0.07 + ((rang * 0.618034) % 1) * 0.86
}
