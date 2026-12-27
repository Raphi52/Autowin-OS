/**
 * LE PLAN DU VILLAGE — calcul pur : la montagne au lac d'en haut, son archipel, et où tient chaque maison.
 *
 * Une maison est un fichier, et sa taille suit ses lignes de code : deux fois plus de lignes, deux fois
 * plus de surface au sol, à la même échelle dans toute la ville. Les plus gros fichiers de la montagne
 * montent vers le lac et le sommet. Rien ici ne dessine : tout se vérifie sans carte graphique.
 */
import type { FichierEnVille, QuartierEnVille } from './plan-de-ville'
import { hasard, MER } from './ville-monde'

export interface Point {
  x: number
  y: number
  z: number
}

/** Un palier de roche au bord irrégulier : une terrasse, une île, un pic, ou une marche de cascade. */
export interface Socle {
  x: number
  z: number
  rx: number
  rz: number
  /** L'altitude de son plateau. */
  h: number
  /** Ce qui rend son bord unique. */
  s: number
  /** Le rang du quartier qu'il porte ; `null` : il n'en porte aucun. */
  quartier: number | null
  /** Vers où regardent ses maisons, en radians. */
  face?: number
  /** Un plancher de bois dépasse de sa falaise. */
  plancher?: boolean
  pic?: boolean
  eau?: boolean
}

export interface Passage {
  de: Point
  a: Point
  large: number
  /** La hauteur de l'arc d'un pont ; absente pour un escalier. */
  arc?: number
}

export interface Cascade {
  x: number
  z: number
  large: number
  /** Jusqu'où l'eau avance, son altitude, et où elle tombe. */
  loin: number
  haut: number
  bas: number
}

export interface PlanDuVillage {
  terrasses: Socle[]
  pics: Socle[]
  marches: Socle[]
  passages: Passage[]
  cascades: Cascade[]
  lac: { x: number; y: number; z: number; rx: number; rz: number }
  /** Où l'on marche : ni maison ni arbre devant un escalier ou un pont. */
  acces: Point[]
  eaux: { x: number; z: number; r: number }[]
}

/** Ce que mesure un modèle de maison à l'échelle 1. */
export interface Gabarit {
  volume: number
  rayon: number
  hauteur: number
}

export interface Maison extends Point {
  fichier: FichierEnVille
  quartier: number
  modele: number
  echelle: number
  rayon: number
  hauteur: number
  /** Son angle, en radians. */
  sens: number
  socle: Socle
}

/* ---- Le relief ---- */
const forme = (s: number, a: number): number =>
  1 +
  0.1 * Math.sin(2 * a + s) +
  0.065 * Math.sin(3 * a + s * 2.3) +
  0.035 * Math.sin(7 * a + s * 4.1)

/** Le point du bord d'un socle dans une direction ; `f` s'en approche (< 1) ou s'en éloigne. */
export function bord(p: Socle, a: number, f = 1): Point {
  const k = forme(p.s, a) * f
  return { x: p.x + Math.cos(a) * p.rx * k, y: p.h, z: p.z + Math.sin(a) * p.rz * k }
}
export function dedans(p: Socle, x: number, z: number, f = 1): boolean {
  const u = (x - p.x) / p.rx
  const w = (z - p.z) / p.rz
  return Math.hypot(u, w) < forme(p.s, Math.atan2(w, u)) * f
}
/** À quelle distance de la côte d'un socle se trouve un point ; négatif dessus. */
export function distanceALaCote(p: Socle, x: number, z: number): number {
  const u = (x - p.x) / p.rx
  const w = (z - p.z) / p.rz
  const evase = p.pic ? 0.95 : 1.17
  return (Math.hypot(u, w) - forme(p.s, Math.atan2(w, u)) * evase) * Math.min(p.rx, p.rz)
}
const ecart = (a: { x: number; z: number }, b: { x: number; z: number }): number =>
  Math.hypot(a.x - b.x, a.z - b.z)

type Palier = [
  versant: 0 | 1,
  x: number,
  z: number,
  rx: number,
  rz: number,
  h: number,
  face?: number
]
const PALIERS: readonly Palier[] = [
  [0, -10.6, 6.6, 6, 4.8, 1.8],
  [1, 10.8, 6, 6, 5, 2.2],
  [0, -8.4, -3.2, 7.4, 6.2, 6.6, 1.2],
  [1, 8.2, -3.8, 7.2, 6.2, 6.8, 1.9],
  [0, -11.4, -11, 4.6, 3.8, 9.4],
  [1, 11, -11.6, 4.6, 3.8, 9.8]
]
const ESCALIERS = [
  [0, 2],
  [1, 3],
  [2, 4],
  [3, 5]
] as const
const PICS = [
  [0, -14.4, 5.8, 15.4],
  [-5.6, -15.6, 4.4, 12],
  [6, -16, 4.4, 12.6]
] as const
const LAC = { x: 0, y: 6.75, z: -2.6, rx: 3.4, rz: 4.2 }
const CHUTES: readonly Cascade[] = [
  { x: 0, z: -7.4, large: 5, loin: 9.2, haut: 6.9, bas: MER },
  { x: 0, z: -11, large: 2.4, loin: 1.4, haut: 11.2, bas: 6.9 }
]
/** Les îles des quartiers suivants : un archipel irrégulier, jamais en rang. */
const ARCHIPEL = [
  [-25, 4],
  [25, 2.5],
  [-30, -8.5],
  [32.5, -10],
  [-24.5, -20],
  [24, -20.5]
] as const

/** Une île est aussi grande que le code qu'elle porte ; par paliers, pour ne pas bouger à chaque ligne. */
export function tailleDIle(q: QuartierEnVille): number {
  const lignes = q.fichiers.slice(0, 12).reduce((s, f) => s + (f.mesure?.lignes ?? 0), 0)
  return Math.round(Math.max(0.9, Math.min(1.3, 0.8 + Math.sqrt(lignes) / 170)) * 10) / 10
}

export function planDuVillage(quartiers: readonly QuartierEnVille[]): PlanDuVillage {
  const seul = quartiers.length < 2
  const terrasses = PALIERS.map(([versant, x, z, rx, rz, h, face], i): Socle => ({
    x,
    z,
    rx,
    rz,
    h,
    s: 6.3 + i * 1.9,
    quartier: seul ? 0 : versant,
    face,
    plancher: h > 9
  }))
  const pics = PICS.map(([x, z, r, h], i): Socle => ({
    x,
    z,
    rx: r,
    rz: r * 0.86,
    h,
    s: i * 2.3 + 0.7,
    quartier: null,
    pic: true
  }))
  const marches = CHUTES.map((c, i): Socle => ({
    x: c.x,
    z: c.z + c.loin / 2 - 0.4,
    rx: c.large * 0.78,
    rz: c.loin / 2 + 0.7,
    h: c.haut - 0.1,
    s: 0.2 + i,
    quartier: null,
    eau: true
  }))
  const passages: Passage[] = []
  for (const [b, h] of ESCALIERS) {
    const bas = terrasses[b]
    const haut = terrasses[h]
    const angle =
      Math.atan2((bas.z - haut.z) / haut.rz, (bas.x - haut.x) / haut.rx) + (b % 2 ? -0.16 : 0.16)
    const a = bord(haut, angle, 0.97)
    const loin = ecart(bas, haut)
    const recul = (haut.h - bas.h) * 0.95
    const de = {
      x: a.x + ((bas.x - haut.x) / loin) * recul,
      y: bas.h,
      z: a.z + ((bas.z - haut.z) / loin) * recul
    }
    passages.push({ de, a, large: 1.25 })
  }
  const pont = (a: Socle, b: Socle, arc: number): void => {
    const angle = Math.atan2(b.z - a.z, b.x - a.x)
    passages.push({
      de: bord(a, angle, 0.95),
      a: bord(b, angle + Math.PI, 0.95),
      arc,
      large: 1.3
    })
  }
  pont(terrasses[0], terrasses[1], 1.4)

  // Les petites îles, chacune à deux paliers, reliées de proche en proche.
  const tirer = hasard(46)
  const iles = quartiers.slice(2, 2 + ARCHIPEL.length).map((q, i) => {
    const [x, z] = ARCHIPEL[i]
    const k = tailleDIle(q)
    const quartier = i + 2
    const bas: Socle = {
      x,
      z,
      rx: 4.7 * k,
      rz: 4.2 * k,
      h: 0.9 + tirer() * 0.7,
      s: i * 1.7,
      quartier
    }
    const decale = tirer() - 0.5
    const haut: Socle = {
      x: x + decale * 3,
      z: z - 2.1 * k,
      rx: 2.8 * k,
      rz: 2.3 * k,
      h: bas.h + 1.9 + tirer() * 0.9,
      s: i * 2.9,
      quartier
    }
    const a = { x: haut.x + decale * 2 + 0.4, y: haut.h, z: haut.z + haut.rz * 0.98 }
    passages.push({ de: { x: a.x, y: bas.h, z: a.z + (haut.h - bas.h) * 0.8 }, a, large: 0.9 })
    return { bas, haut }
  })
  iles.forEach(({ bas }, i) => {
    const plusPres = [...terrasses.slice(0, 2), ...iles.slice(0, i).map((x) => x.bas)].sort(
      (a, b) => ecart(a, bas) - ecart(b, bas)
    )[0]
    pont(plusPres, bas, 1.1)
  })
  return {
    terrasses: [...terrasses, ...iles.flatMap(({ bas, haut }) => [bas, haut])],
    pics,
    marches,
    passages,
    cascades: [...CHUTES],
    lac: LAC,
    acces: passages.flatMap((p) => [p.de, p.a]),
    eaux: [
      { x: LAC.x, z: LAC.z, r: LAC.rz },
      ...CHUTES.map((c) => ({ x: c.x, z: c.z + c.loin, r: c.large * 0.85 }))
    ]
  }
}

/* ---- Les maisons ---- */
/** Les huit premiers modèles sont des maisons ; les suivants, la tour du plus gros fichier d'un quartier. */
export const MODELES_DE_MAISON = 8
const LIGNES_INCONNUES = 40
const ECHELLE_MAX = 2.3
const ECHELLE_DU_PLUS_GROS_MIN = 1.2
/** En dessous, une maison ne se verrait plus : les plus petits fichiers se valent. */
const ECHELLE_MIN = 0.2
/** Combien de maisons au plus par quartier, sur la montagne et sur une île, touchées ce jour-là comprises. */
const MAISONS_MAX = [30, 14] as const
/** Combien montrer même si personne n'y a touché : les plus gros. */
const MAISONS_MIN = [14, 6] as const
const RETRAITS = [1, 0.9, 0.8, 0.7, 0.6, 0.5] as const

const hacher = (texte: string): number =>
  [...texte].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
const lignesDe = (f: FichierEnVille): number => f.mesure?.lignes ?? LIGNES_INCONNUES
const surLaMontagne = (quartier: number): 0 | 1 => (quartier < 2 ? 0 : 1)

/** Les fichiers montrés : ceux du jour, dans l'ordre voulu, puis les plus gros du quartier. */
export function fichiersMontres(
  q: QuartierEnVille,
  rang: number,
  voulus: readonly string[]
): FichierEnVille[] {
  const parCle = new Map(q.fichiers.map((f) => [f.cle, f]))
  const touches = voulus
    .flatMap((cle) => parCle.get(cle) ?? [])
    .slice(0, MAISONS_MAX[surLaMontagne(rang)])
  const gros = q.fichiers.slice(0, Math.max(0, MAISONS_MIN[surLaMontagne(rang)]))
  // Le plus gros est toujours là : c'est lui qui a la tour.
  const elus = new Set([...gros.slice(0, 1), ...touches])
  for (const f of gros) if (elus.size < MAISONS_MIN[surLaMontagne(rang)]) elus.add(f)
  return [...elus]
}

/** Ce qu'il faut multiplier pour que le plus gros fichier de la ville reste à l'image, sans se perdre. */
function echelleDeLaVille(quartiers: readonly QuartierEnVille[]): number {
  const plusGros = Math.max(1, ...quartiers.flatMap((q) => q.fichiers.map(lignesDe)))
  const brute = Math.sqrt(plusGros / 1000)
  return Math.max(ECHELLE_DU_PLUS_GROS_MIN, Math.min(ECHELLE_MAX, brute)) / brute
}

type Taille = Pick<Maison, 'fichier' | 'quartier' | 'modele' | 'echelle' | 'rayon' | 'hauteur'>

/** La taille de chaque maison d'un quartier, de la plus grande à la plus petite. */
function tailler(
  montres: readonly FichierEnVille[],
  quartier: number,
  gabarits: readonly Gabarit[],
  echelle: number
): Taille[] {
  const repere =
    gabarits.slice(0, MODELES_DE_MAISON).reduce((s, g) => s + g.volume, 0) / MODELES_DE_MAISON
  return [...montres]
    .sort((a, b) => lignesDe(b) - lignesDe(a) || (a.cle < b.cle ? -1 : 1))
    .map((fichier, i) => {
      const modele = i ? hacher(fichier.cle) % MODELES_DE_MAISON : MODELES_DE_MAISON + quartier
      const g = gabarits[modele]
      const k =
        Math.max(ECHELLE_MIN, Math.sqrt(lignesDe(fichier) / 1000) * echelle) *
        Math.cbrt(repere / g.volume)
      return {
        fichier,
        quartier,
        modele,
        echelle: k,
        rayon: g.rayon * k,
        hauteur: g.hauteur * k
      }
    })
}

/**
 * Les plus gros d'abord, sur le socle le plus haut dont la part n'est pas pleine : chaque socle reçoit
 * une part égale à sa surface, et les plus petits finissent en bas.
 */
function repartir(maisons: readonly Taille[], socles: readonly Socle[]): Map<Taille, Socle> {
  const total = maisons.reduce((s, m) => s + m.rayon ** 2, 0)
  const surface = socles.reduce((s, p) => s + p.rx * p.rz, 0)
  const places = [...socles]
    .sort((a, b) => b.h - a.h)
    .map((p) => ({ p, reste: (total * p.rx * p.rz) / surface }))
  return new Map(
    maisons.map((m) => {
      const pris = m.rayon ** 2
      const s =
        places.find((x) => x.reste > pris / 2 && m.rayon < Math.min(x.p.rx, x.p.rz) * 0.7) ??
        places.reduce((a, b) => (b.reste > a.reste ? b : a))
      s.reste -= pris
      return [m, s.p]
    })
  )
}

function convient(
  plan: PlanDuVillage,
  posees: readonly Maison[],
  p: Socle,
  x: number,
  z: number,
  r: number
): boolean {
  return !(
    [...plan.terrasses, ...plan.pics, ...plan.marches].some(
      (o) =>
        o !== p &&
        o.h > p.h + 0.3 &&
        dedans(o, x, z, (o.pic ? 0.92 : 1.02) + r / Math.min(o.rx, o.rz))
    ) ||
    plan.eaux.some((o) => ecart(o, { x, z }) < o.r * 0.9 + r) ||
    plan.acces.some((o) => Math.abs(o.y - p.h) < 1 && ecart(o, { x, z }) < 0.55 + r) ||
    posees.some((o) => ecart(o, { x, z }) < (o.rayon + r) * 0.72)
  )
}

/** Cherche une place sur ce socle : d'abord au large, puis en se serrant. */
function loger(plan: PlanDuVillage, posees: readonly Maison[], p: Socle, m: Taille): Maison | null {
  const tirer = hasard(hacher(m.fichier.cle) + Math.round(p.s * 100))
  for (let essai = 0; essai < 420; essai += 1) {
    const r = m.rayon * (1.3 - (essai / 420) * 0.6)
    const marge = Math.max(0.08, 0.93 - (m.rayon * 0.85) / Math.min(p.rx, p.rz))
    const { x, z } = bord(p, tirer() * 6.283, marge * Math.sqrt(0.03 + 0.97 * tirer()))
    if (!convient(plan, posees, p, x, z, r)) continue
    const face = p.face ?? Math.PI / 2
    const versLaCour = Math.atan2(
      p.x + Math.cos(face) * p.rx * 1.8 - x,
      p.z + Math.sin(face) * p.rz * 1.8 - z
    )
    return { ...m, x, y: p.h + 0.05, z, sens: versLaCour + (tirer() - 0.5) * 0.5, socle: p }
  }
  return null
}

/**
 * Loge les fichiers montrés. Une maison déjà là garde sa place tant qu'elle y tient : rien ne saute
 * sous les yeux. Si un fichier du jour ne trouve pas de place, toute la ville rapetisse d'un cran.
 */
export function placerLesMaisons(
  plan: PlanDuVillage,
  quartiers: readonly QuartierEnVille[],
  voulus: readonly string[],
  gabarits: readonly Gabarit[],
  avant: readonly Maison[] = []
): Maison[] {
  const deja = new Map(avant.map((m) => [m.fichier.cle, m]))
  const duJour = new Set(voulus)
  const echelle = echelleDeLaVille(quartiers)
  let mieux: Maison[] = []
  for (const retrait of RETRAITS) {
    let complet = true
    mieux = quartiers.flatMap((q, rang) => {
      const socles = plan.terrasses.filter((p) => p.quartier === rang)
      if (!socles.length) return []
      const tailles = tailler(fichiersMontres(q, rang, voulus), rang, gabarits, echelle * retrait)
      const posees: Maison[] = []
      const voulue = repartir(tailles, socles)
      for (const m of tailles) {
        const connue = deja.get(m.fichier.cle)
        const garde =
          connue &&
          socles.includes(connue.socle) &&
          convient(plan, posees, connue.socle, connue.x, connue.z, m.rayon * 0.7)
            ? { ...connue, ...m }
            : null
        const cible = voulue.get(m) as Socle
        const autres = socles.filter((p) => p !== cible).sort((a, b) => b.h - a.h)
        const maison =
          garde ??
          [cible, ...autres].reduce<Maison | null>(
            (trouvee, p) => trouvee ?? loger(plan, posees, p, m),
            null
          )
        if (maison) posees.push(maison)
        else if (duJour.has(m.fichier.cle)) complet = false
      }
      return posees
    })
    if (complet) return mieux
  }
  return mieux
}

/* ---- La verdure ---- */
export type Espece = 'pin' | 'rond' | 'buisson'
export interface Plante extends Point {
  espece: Espece
  taille: number
  couleur: number
}
const VERTS = [0x5fa62f, 0x78b838, 0x4a9136] as const
const ROSES = [0xffa3c4, 0xffbdd6, 0xf98bb4] as const
const FLEURS = [0xff7fa8, 0xffd24d, 0xf2f2ff] as const
const auSort = <T>(liste: readonly T[], x: number): T =>
  liste[Math.min(liste.length - 1, Math.floor(x * liste.length))]

/** Les arbres et les buissons : au bord des terrasses, là où ni maison ni passage ne les gêne. */
export function verdure(plan: PlanDuVillage, maisons: readonly Maison[]): Plante[] {
  const plantes: Plante[] = []
  for (const p of plan.terrasses) {
    const tirer = hasard(Math.round(p.s * 97) + 5)
    const dense = p.rx < 5 ? 0.8 : 1
    const libre = (q: Point, d: number): boolean =>
      !plan.acces.some((o) => ecart(o, q) < d) &&
      !plan.terrasses.some((o) => o !== p && o.h > p.h + 0.3 && dedans(o, q.x, q.z, 1.08)) &&
      !plan.marches.some((o) => dedans(o, q.x, q.z, 1.08)) &&
      !maisons.some((m) => m.socle === p && ecart(m, q) < m.rayon * 0.9 + d * 0.4)
    for (let i = 0; i < Math.round((p.rx + p.rz) * 1.7 * dense); i += 1) {
      const q = bord(p, tirer() * 6.283, 0.88 + tirer() * 0.1)
      const [taille, fleuri, teinte] = [0.7 + tirer() * 0.7, tirer() < 0.16, tirer()]
      if (libre(q, 0.9))
        plantes.push({
          ...q,
          espece: 'buisson',
          taille,
          couleur: auSort(fleuri ? FLEURS : VERTS, teinte)
        })
    }
    for (let i = 0; i < Math.round((p.rx + p.rz) * 0.62 * dense); i += 1) {
      const a = tirer() * 6.283
      const q = bord(p, a, 0.76 + tirer() * 0.14)
      const [taille, sorte, teinte] = [0.8 + tirer() * 0.55, tirer(), tirer()]
      // Devant, un arbre cacherait les maisons.
      if (Math.sin(a) > 0.62 || !libre(q, 1.5)) continue
      const couleur = sorte < 0.5 ? 0x4f9238 : sorte < 0.8 ? auSort(ROSES, teinte) : 0x7fbf3c
      plantes.push({ ...q, espece: sorte < 0.5 ? 'pin' : 'rond', taille, couleur })
    }
  }
  plan.pics.forEach((p, i) => {
    const tirer = hasard(300 + i)
    // Deux fois plus au dos : la montagne se regarde aussi de derrière.
    for (let j = 0; j < 22; j += 1) {
      const a = j < 7 ? tirer() * 6.283 : 3.3 + tirer() * 2.7
      const f = 0.42 + tirer() * 0.45
      const q = bord(p, a, f)
      const [sorte, taille, teinte] = [tirer(), 0.7 + tirer() * 0.6, tirer()]
      const y = MER + (p.h - MER) * (1 - f) ** 1.25 - 0.2
      plantes.push({
        ...q,
        y,
        espece: sorte < 0.6 ? 'buisson' : 'pin',
        taille,
        couleur: auSort(VERTS, teinte)
      })
    }
  })
  return plantes
}
