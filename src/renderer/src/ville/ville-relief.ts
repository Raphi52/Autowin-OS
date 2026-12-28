/**
 * LE RELIEF DU VILLAGE — la roche, l'eau, les escaliers, les ponts et l'horizon, d'après le plan.
 *
 * Tout ce qui se répète se dessine en un seul appel. Les matières sont faites une fois pour toute la
 * scène : refaire le décor ne recompile rien.
 */
import * as T from 'three'
import type { HomeWidgetId } from '../components/home-layout'
import {
  bord,
  dedans,
  distanceALaCote,
  verdure,
  type Cascade,
  type Maison,
  type Passage,
  type PlanDuVillage,
  type Point,
  type Socle
} from './plan-du-village'
import type { Rivage } from './ville-image'
import {
  COUCHE_SANS_REFLET,
  hasard,
  MER,
  partager,
  semer,
  vecteur,
  type Temps
} from './ville-monde'
import { viserParCases } from './ville-rayon'
import {
  aretes,
  engrenage,
  ESPECES,
  feuillage,
  gong,
  lampadaire,
  matEau,
  matFeuille,
  matMaison,
  matRoche,
  matSol,
  modeleDeMaison,
  piece,
  torii,
  tourDuWidget,
  troncDe,
  VIVES,
  WIDGETS_DES_TOURS
} from './ville-pieces'

export interface VilleVoisine {
  cle: string
  /** Combien de fichiers connus : la grappe grossit avec. */
  fichiers: number
}
export interface GrappeVoisine {
  cle: string
  centre: T.Vector3
  rayon: number
}

export interface Matieres {
  roche: T.Material
  sol: T.Material
  feuille: T.Material
  eau: T.Material
  maison: T.Material
  peint: T.Material
  uni: T.Material
  pierre: T.Material
  mousse: T.Material
  lointain: T.Material
  lointainAllume: T.Material
  encre: T.Material
}
export function creerMatieres(temps: Temps, volume: T.Data3DTexture): Matieres {
  return {
    roche: partager(matRoche(volume)),
    sol: partager(matSol(volume)),
    feuille: partager(matFeuille(temps)),
    eau: partager(matEau(temps)),
    maison: partager(matMaison(temps)),
    peint: partager(new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide })),
    uni: partager(new T.MeshLambertMaterial()),
    pierre: partager(new T.MeshLambertMaterial({ flatShading: true })),
    mousse: partager(
      new T.MeshLambertMaterial({
        emissive: 0xffffff,
        emissiveIntensity: 0.35,
        transparent: true,
        opacity: 0.85
      })
    ),
    // Au loin, l'air bleuit tout.
    lointain: partager(
      new T.MeshLambertMaterial({
        vertexColors: true,
        color: 0x9a9a9a,
        emissive: 0xbcdcf2,
        emissiveIntensity: 0.36
      })
    ),
    // La tour dont le widget est dehors : elle perce la brume.
    lointainAllume: partager(
      new T.MeshLambertMaterial({
        vertexColors: true,
        emissive: 0xffc861,
        emissiveIntensity: 0.42
      })
    ),
    encre: partager(new T.LineBasicMaterial({ color: 0x24160f, transparent: true, opacity: 0.55 }))
  }
}

type Boite = [
  x: number,
  y: number,
  z: number,
  l: number,
  h: number,
  p: number,
  couleur: number | T.Color,
  tangage?: number,
  lacet?: number
]
type Caillou = [x: number, y: number, z: number, r: number, hasard: number, couleur?: number]

const BOIS = 0xa8572f
const PONT = 0xe0a765
const PONT_SOMBRE = 0xc98b4b
const ROUGE = 0xdc3a26
const TOUR = Math.PI * 2

const cube = (): T.BufferGeometry =>
  piece('cube', () => new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0))
const caillou = (): T.BufferGeometry =>
  piece('caillou', () => {
    const g = new T.IcosahedronGeometry(1, 1)
    const p = g.attributes.position
    for (let i = 0; i < p.count; i += 1) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)]
      const k = 0.82 + 0.3 * Math.abs(Math.sin(x * 9 + y * 7 + z * 5))
      p.setXYZ(i, x * k, y * k * 0.72, z * k)
    }
    g.computeVertexNormals()
    return g
  })

/** Ce qui se note en construisant, pour ne devenir matière qu'à la fin, en quelques dessins. */
class Chantier {
  readonly groupe = new T.Group()
  readonly pierre: number[] = []
  readonly dalle: number[] = []
  readonly versLeBord: number[] = []
  readonly boites: Boite[] = []
  readonly cailloux: Caillou[] = []

  constructor(private readonly m: Matieres) {}

  /** Un socle : sa falaise en facettes, et son plateau dallé puis herbu vers le bord. */
  socle(p: Socle): void {
    const haut = p.h - (MER - 1.6)
    const n = Math.max(9, Math.round((TOUR * Math.max(p.rx, p.rz)) / 0.95))
    const m = Math.max(2, Math.ceil(haut / 1.05))
    const tirer = hasard(Math.floor(p.s * 997) + 3)
    const pente = (v: number, a: number, j: number): number => {
      if (p.pic) {
        const cretes =
          0.93 +
          0.2 * Math.abs(Math.sin(a * 2.5 + p.s)) -
          0.16 * Math.abs(Math.sin(a * 4 + p.s * 3))
        const paliers = Math.floor(v * 4 + 0.35 * Math.sin(a * 3 + p.s)) / 4
        return 0.07 + cretes * (0.62 * v + 0.38 * paliers) + (tirer() - 0.5) * 0.2 * (0.3 + v)
      }
      const creux = (tirer() - 0.38) * (1.15 / Math.max(p.rx, 3))
      return 1 + 0.17 * v ** 1.2 + (j ? creux + 0.05 * Math.sin(a * 11 + p.s * 7) * v : 0)
    }
    const grille = Array.from({ length: m + 1 }, (_, j) =>
      Array.from({ length: n }, (_, i) => {
        const v = j / m
        const a = ((i + (j % 2) * 0.5 + (j ? (tirer() - 0.5) * 0.7 : 0)) / n) * TOUR
        const q = bord(p, a, pente(v, a, j))
        q.y = p.h - haut * v + (j && j < m ? (tirer() - 0.5) * 0.6 : 0)
        return q
      })
    )
    for (let j = 0; j < m; j += 1)
      for (let i = 0; i < n; i += 1) {
        const a = grille[j][i]
        const b = grille[j][(i + 1) % n]
        const c = grille[j + 1][i]
        const d = grille[j + 1][(i + 1) % n]
        for (const q of j % 2 ? [a, b, d, a, d, c] : [a, b, c, b, d, c])
          this.pierre.push(q.x, q.y, q.z)
      }
    if (p.pic) return
    const ANNEAUX = 6
    const poser = (r: number, i: number): void => {
      const [q, k] = [grille[0][i % n], r / ANNEAUX]
      this.dalle.push(
        p.x + (q.x - p.x) * k,
        p.h + (r === ANNEAUX ? 0.02 : 0.05),
        p.z + (q.z - p.z) * k
      )
      this.versLeBord.push(k)
    }
    for (let r = 0; r < ANNEAUX; r += 1)
      for (let i = 0; i < n; i += 1) {
        poser(r, i)
        poser(r + 1, i + 1)
        poser(r + 1, i)
        poser(r, i)
        poser(r, i + 1)
        poser(r + 1, i + 1)
      }
  }

  /** Des rochers au pied d'une côte basse. */
  rochers(p: Socle, n: number): void {
    const tirer = hasard(Math.round(p.s * 53) + 11)
    for (let i = 0; i < n; i += 1) {
      const q = bord(p, tirer() * TOUR, 1.2 + tirer() * 0.12)
      const r = 0.4 + tirer() * 0.75
      this.cailloux.push([q.x, MER - 0.1 + r * 0.2, q.z, r, tirer()])
    }
  }

  /** Un escalier de bois, avec ses limons et sa rampe. */
  escalier({ de, a, large }: Passage): void {
    const [dx, dy, dz] = [a.x - de.x, a.y - de.y, a.z - de.z]
    const n = Math.max(3, Math.round(dy / 0.24))
    const sens = Math.atan2(dx, dz)
    const plat = Math.hypot(dx, dz)
    const [c, s] = [Math.cos(sens), Math.sin(sens)]
    const pente = Math.atan2(dy, plat)
    const long = Math.hypot(dy, plat)
    for (let i = 0; i < n; i += 1) {
      const k = (i + 0.5) / n
      const y = de.y + (dy * (i + 1)) / n - 0.1
      const couleur = i % 2 ? PONT : 0xe9b678
      this.boites.push([
        de.x + dx * k,
        y,
        de.z + dz * k,
        large,
        0.1,
        plat / n + 0.1,
        couleur,
        0,
        sens
      ])
    }
    for (const cote of [-0.52 * large, 0.52 * large]) {
      const [x, z] = [(de.x + a.x) / 2 + c * cote, (de.z + a.z) / 2 - s * cote]
      const y = (de.y + a.y) / 2
      this.boites.push([x, y - 0.2, z, 0.12, 0.3, long, PONT_SOMBRE, -pente, sens])
      this.boites.push([x, y + 0.55, z, 0.07, 0.07, long, PONT_SOMBRE, -pente, sens])
      for (let i = 0; i <= 4; i += 1) {
        const k = i / 4
        const [px, pz] = [de.x + dx * k + c * cote, de.z + dz * k - s * cote]
        this.boites.push([px, de.y + dy * k, pz, 0.08, 0.7, 0.08, BOIS, 0, sens])
      }
    }
  }

  /** Un pont en arc au garde-corps rouge. */
  pont({ de, a, large, arc = 1 }: Passage): void {
    const long = Math.hypot(a.x - de.x, a.z - de.z)
    const n = Math.max(3, Math.round(long / 0.34))
    const sens = Math.atan2(a.x - de.x, a.z - de.z)
    const hauteur = (k: number): number => de.y + (a.y - de.y) * k + Math.sin(Math.PI * k) * arc
    for (let i = 0; i < n; i += 1) {
      const k = (i + 0.5) / n
      const [x, y, z] = [de.x + (a.x - de.x) * k, hauteur(k), de.z + (a.z - de.z) * k]
      const pente = Math.atan2(hauteur((i + 1) / n) - hauteur(i / n), long / n)
      const pas = long / n / Math.cos(pente) + 0.05
      this.boites.push([x, y, z, large, 0.09, 0.3, i % 2 ? PONT : PONT_SOMBRE, -pente, sens])
      for (const cote of [-0.5 * large, 0.5 * large]) {
        const [px, pz] = [x + Math.cos(sens) * cote, z - Math.sin(sens) * cote]
        this.boites.push([px, y + 0.62, pz, 0.09, 0.1, pas, ROUGE, -pente, sens])
        this.boites.push([px, y - 0.12, pz, 0.1, 0.2, pas, 0xa82718, -pente, sens])
        if (i % 3 === 0) this.boites.push([px, y, pz, 0.1, 0.7, 0.1, 0xb92c1c, 0, sens])
      }
    }
  }

  /** Un plancher de bois sur pilotis, qui dépasse de la falaise. */
  plancher(p: Socle): void {
    const a = Math.PI / 2 + (p.x < 0 ? 0.35 : -0.35)
    const [large, long] = [Math.min(6, p.rx * 1.05), 2.1]
    const pied = bord(p, a, 0.96)
    const sens = Math.atan2(Math.cos(a) * p.rx, Math.sin(a) * p.rz)
    const [c, s] = [Math.cos(sens), Math.sin(sens)]
    const poser = (
      u: number,
      k: number,
      y: number,
      l: number,
      h: number,
      d: number,
      teinte: number
    ): void =>
      void this.boites.push([
        pied.x + c * u + s * k,
        p.h + y,
        pied.z - s * u + c * k,
        l,
        h,
        d,
        teinte,
        0,
        sens
      ])
    const n = Math.round(large / 0.3)
    for (let i = 0; i < n; i += 1)
      poser(
        ((i + 0.5) * large) / n - large / 2,
        long / 2 - 1,
        0.02,
        large / n - 0.02,
        0.12,
        long,
        [PONT, 0xe8b275, 0xd89c5a][i % 3]
      )
    poser(0, long - 1.05, -0.22, large, 0.26, 0.14, PONT_SOMBRE)
    const pilotis = Math.round(large / 1.9)
    for (let i = 0; i <= pilotis; i += 1)
      poser((i / pilotis - 0.5) * (large - 0.3), long - 1.15, -4.4, 0.2, 4.3, 0.2, BOIS)
    const poteaux = Math.round(large / 0.9)
    for (let i = 0; i <= poteaux; i += 1)
      poser((i / poteaux - 0.5) * (large - 0.1), long - 1.08, 0.1, 0.09, 0.55, 0.09, PONT_SOMBRE)
    for (const y of [0.34, 0.58]) poser(0, long - 1.08, y, large, 0.07, 0.07, 0xebb978)
  }

  /** La barrière du bord d'un socle ; elle s'ouvre devant les passages et l'eau. */
  barriere(p: Socle, plan: PlanDuVillage): void {
    const n = Math.round((p.rx + p.rz) * 3.2)
    let avant: Point | null = null
    for (let i = 0; i <= n; i += 1) {
      const a = (i / n) * TOUR
      const q = bord(p, a, 0.965)
      const loin = (o: { x: number; z: number }): number => Math.hypot(o.x - q.x, o.z - q.z)
      const ouverte =
        plan.acces.some((o) => loin(o) < 1.05) ||
        plan.eaux.some((o) => loin(o) < o.r) ||
        [...plan.terrasses, ...plan.pics, ...plan.marches].some(
          (o) => o !== p && o.h > p.h - 0.2 && dedans(o, q.x, q.z, 1.05)
        )
      if (ouverte) {
        avant = null
        continue
      }
      this.boites.push([q.x, p.h, q.z, 0.1, 0.6, 0.1, BOIS, 0, -a])
      if (avant) {
        const [dx, dz] = [q.x - avant.x, q.z - avant.z]
        for (const y of [0.24, 0.46])
          this.boites.push([
            (q.x + avant.x) / 2,
            p.h + y,
            (q.z + avant.z) / 2,
            0.06,
            0.07,
            Math.hypot(dx, dz),
            0xa85a35,
            0,
            Math.atan2(dx, dz)
          ])
      }
      avant = q
    }
  }

  /** La nappe d'une cascade : elle glisse sur sa marche, puis tombe. */
  cascade({ x, z, large, loin, haut, bas }: Cascade): void {
    const profil: [avance: number, y: number, chute: number][] = [
      [0.35, haut + 0.06, 0],
      [loin + 0.35, haut + 0.06, 0],
      ...[0.12, 0.35, 0.65, 1].map((k): [number, number, number] => [
        loin + 0.35 + 0.95 * k ** 0.5,
        haut + 0.06 - (haut - bas) * k ** 1.5,
        1
      ])
    ]
    const [pos, uv, chute, idx]: number[][] = [[], [], [], []]
    let parcouru = 0
    profil.forEach(([d, y, k], i) => {
      if (i) parcouru += Math.hypot(d - profil[i - 1][0], y - profil[i - 1][1])
      for (let j = 0; j <= 8; j += 1) {
        const u = j / 8 - 0.5
        const cote = u * large * (1 + 0.06 * Math.sin(i * 2.1))
        pos.push(x - cote, y + 0.1 * Math.cos(u * 3), z + d)
        uv.push(j / 8, parcouru)
        chute.push(k)
        const o = (i - 1) * 9 + j
        if (i && j < 8) idx.push(o, o + 9, o + 1, o + 1, o + 9, o + 10)
      }
    })
    this.eau(pos, uv, chute, idx, 2)
  }

  /** Le lac d'en haut, et les galets de sa rive. */
  bassin({ x, y, z, rx, rz }: PlanDuVillage['lac']): void {
    const g = new T.CircleGeometry(1, 40)
    const p = g.attributes.position
    const [pos, uv]: number[][] = [[], []]
    for (let i = 0; i < p.count; i += 1) {
      pos.push(x + p.getX(i) * rx, y + 0.13, z - p.getY(i) * rz)
      uv.push(0.5 + p.getX(i) * 0.2, (0.5 + p.getY(i) * 0.5) * rx)
    }
    this.eau(pos, uv, new Array(p.count).fill(0), [...(g.index as T.BufferAttribute).array], 1)
    g.dispose()
    const tirer = hasard(913)
    const n = Math.round((rx + rz) * 4.4)
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * TOUR
      const r = 0.2 + tirer() * 0.16
      const teinte = tirer() < 0.4 ? 0xd9b98a : 0x77757a
      this.cailloux.push([x + Math.cos(a) * rx, y + 0.1, z + Math.sin(a) * rz, r, tirer(), teinte])
    }
  }
  private eau(pos: number[], uv: number[], chute: number[], idx: number[], rang: number): void {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
    g.setAttribute('k', new T.Float32BufferAttribute(chute, 1))
    g.setIndex(idx)
    const nappe = new T.Mesh(g, this.m.eau)
    nappe.renderOrder = rang
    this.groupe.add(nappe)
  }

  /** La roche et les sols deviennent deux maillages, le reste des pièces répétées. */
  finir(): { roc: T.Mesh; sol: T.Mesh } {
    const maille = (pos: number[], k: number[], matiere: T.Material): T.Mesh => {
      const g = new T.BufferGeometry()
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
      g.setAttribute('k', new T.Float32BufferAttribute(k, 1))
      g.computeVertexNormals()
      const o = new T.Mesh(g, matiere)
      o.castShadow = o.receiveShadow = true
      viserParCases(o)
      this.groupe.add(o)
      return o
    }
    const roc = maille(this.pierre, new Array(this.pierre.length / 3).fill(0), this.m.roche)
    const sol = maille(this.dalle, this.versLeBord, this.m.sol)
    semer(
      this.groupe,
      cube(),
      this.m.uni,
      this.boites,
      (o, [x, y, z, l, h, p, c, tangage = 0, lacet = 0]) => {
        o.position.set(x, y, z)
        o.rotation.set(tangage, lacet, 0)
        o.scale.set(l, h, p)
        return c
      }
    )
    semer(this.groupe, caillou(), this.m.pierre, this.cailloux, (o, [x, y, z, r, a, c]) => {
      o.position.set(x, y, z)
      o.rotation.set(a, a * 6, 0)
      o.scale.setScalar(r)
      return c ?? [0x8b867f, 0x726d67, 0x9a948b][Math.floor(a * 3)]
    })
    return { roc, sol }
  }
}

/** Un objet du village, avec son trait d'encre. */
function objet(
  groupe: T.Group,
  m: Matieres,
  nom: string,
  g: T.BufferGeometry,
  p: Point,
  sens: number,
  taille: number
): T.Mesh {
  const o = new T.Mesh(g, m.peint)
  o.position.set(p.x, p.y, p.z)
  o.rotation.y = sens
  o.scale.setScalar(taille)
  o.castShadow = o.receiveShadow = true
  const trait = new T.LineSegments(aretes(nom, g), m.encre)
  trait.layers.set(COUCHE_SANS_REFLET)
  o.add(trait)
  groupe.add(o)
  return o
}

/** Où flottent les autres projets : loin derrière et sur les côtés, jamais en rang. */
const AU_LARGE = [
  [-78, -70],
  [74, -92],
  [-108, 4],
  [110, -14],
  [40, -150],
  [-52, -142],
  [-128, -76],
  [128, -84]
] as const

function autresVilles(
  chantier: Chantier,
  m: Matieres,
  voisines: readonly VilleVoisine[]
): { grappes: GrappeVoisine[]; cotes: Socle[] } {
  const cotes: Socle[] = []
  const maisons: { modele: number; p: Point; sens: number }[] = []
  const arbres: Point[] = []
  const grappes = voisines.slice(0, AU_LARGE.length).map(({ cle, fichiers }, i): GrappeVoisine => {
    const [x, z] = AU_LARGE[i]
    const tirer = hasard(90 + i)
    const iles = Math.max(2, Math.min(5, 1 + Math.round(Math.log2(1 + fichiers) / 2)))
    for (let j = 0; j < iles; j += 1) {
      const p: Socle = {
        x: x + (j ? (tirer() - 0.5) * 26 : 0),
        z: z + (j ? (tirer() - 0.5) * 18 : 0),
        rx: j ? 3 + tirer() * 2 : 6.5,
        rz: j ? 2.8 + tirer() * 1.6 : 5.6,
        h: 1 + tirer() * (j ? 1.4 : 2.6),
        s: i + j * 2,
        quartier: null
      }
      chantier.socle(p)
      cotes.push(p)
      for (let k = 0; k < (j ? 2 : 5); k += 1) {
        const modele = !k && !j ? 8 + ((i + 2) % 8) : Math.floor(tirer() * 8)
        const ou = bord(p, tirer() * TOUR, 0.2 + tirer() * 0.45)
        maisons.push({ modele, p: ou, sens: (tirer() - 0.5) * 1.4 })
      }
      for (let k = 0; k < 6; k += 1) arbres.push(bord(p, tirer() * TOUR, 0.7 + tirer() * 0.25))
    }
    return { cle, centre: vecteur(x, 1, z), rayon: 10 }
  })
  for (const modele of new Set(maisons.map((x) => x.modele)))
    semer(
      chantier.groupe,
      modeleDeMaison(modele),
      m.peint,
      maisons.filter((x) => x.modele === modele),
      (o, { p, sens }) => {
        o.position.set(p.x, p.y, p.z)
        o.rotation.y = sens
        o.scale.setScalar(1.35)
      }
    )
  semer(chantier.groupe, feuillage('rond'), m.feuille, arbres, (o, p) => {
    o.position.set(p.x, p.y - 0.4, p.z)
    o.scale.setScalar(1.1)
    return Math.round(p.x * 7) % 3 ? 0x5fa62f : 0xffbdd6
  })
  return { grappes, cotes }
}

/** Une des tours du fond : son pied, sa hauteur, sa demi-largeur. */
export interface TourLointaine {
  widget: HomeWidgetId
  pied: T.Vector3
  haut: number
  demi: number
}
/** Les sept widgets, six fois : où que tourne la vue, chacun a sa tour devant. */
const COURONNES = 6
const TAILLE_DE_TOUR = 5.5

/** La côte et ses tours de couleur, tout au fond, dans la brume. */
function horizon(chantier: Chantier, m: Matieres): Pick<Relief, 'tours' | 'allumerTours'> {
  const tirer = hasard(7)
  const brume = new T.Color(0xbcdcf2)
  const voile = (c: number, k: number): T.Color => new T.Color(c).lerp(brume, k)
  for (let i = 0; i < 90; i += 1) {
    const a = (i / 90) * TOUR
    const anneaux = [
      [243, 0xd9c9a4, 0.9, 14],
      [252, 0x7fae5a, 1.6 + tirer() * 1.4, 14],
      [285, 0x9fb7a0, 3, 60]
    ] as const
    for (const [r, c, h, p] of anneaux)
      chantier.boites.push([
        Math.sin(a) * r,
        MER,
        -Math.cos(a) * r,
        (6.4 * r) / 90,
        h,
        p,
        voile(c, 0.42),
        0,
        -a
      ])
  }
  for (let i = 0; i < 300; i += 1) {
    const [a, r, h] = [tirer() * TOUR, 262 + tirer() * 26, 3 + tirer() * tirer() * 15]
    const [l, p] = [4 + tirer() * 6, 4 + tirer() * 5]
    const c = tirer() < 0.24 ? VIVES[Math.floor(tirer() * 8)] : 0x7f9fc4
    chantier.boites.push([
      Math.sin(a) * r,
      MER,
      -Math.cos(a) * r,
      l,
      h,
      p,
      voile(c, 0.5 + tirer() * 0.16),
      0,
      -a
    ])
  }
  const tours: TourLointaine[] = []
  const pieces = new Map<HomeWidgetId, T.InstancedMesh>()
  WIDGETS_DES_TOURS.forEach((widget, i) => {
    const forme = tourDuWidget(widget)
    const etirement = TAILLE_DE_TOUR + (i % 3) * 0.9
    const couronnes = Array.from({ length: COURONNES }, (_, k) => k)
    const rangee = semer(chantier.groupe, forme, m.lointain, couronnes, (o, k) => {
      const rang = i - (WIDGETS_DES_TOURS.length - 1) / 2 + k * WIDGETS_DES_TOURS.length
      const a = (rang * TOUR) / (COURONNES * WIDGETS_DES_TOURS.length)
      o.position.set(Math.sin(a) * 250, MER, -Math.cos(a) * 250)
      o.rotation.y = -a
      o.scale.set(TAILLE_DE_TOUR, etirement, TAILLE_DE_TOUR)
      tours.push({
        widget,
        pied: o.position.clone(),
        haut: (forme.boundingBox as T.Box3).max.y * etirement,
        demi: 0.75 * TAILLE_DE_TOUR
      })
    })
    if (!rangee) return
    rangee.castShadow = rangee.receiveShadow = false
    pieces.set(widget, rangee)
  })
  return {
    tours,
    allumerTours(sorties) {
      for (const [widget, rangee] of pieces)
        rangee.material = sorties.has(widget) ? m.lointainAllume : m.lointain
    }
  }
}

/** La profondeur de l'eau autour des côtes : le turquoise et l'écume en naissent. */
function profondeurs(socles: readonly Socle[]): Rivage {
  const N = 240
  const zone: Rivage['zone'] = [0, -30, 300, 300]
  const pixels = new Uint16Array(N * N)
  for (let j = 0; j < N; j += 1)
    for (let i = 0; i < N; i += 1) {
      const x = zone[0] + (i / N - 0.5) * zone[2]
      const z = zone[1] + (j / N - 0.5) * zone[3]
      let fond = 9
      for (const p of socles) {
        if (fond <= 0) break
        if (Math.abs(x - p.x) > p.rx + 11 || Math.abs(z - p.z) > p.rz + 11) continue
        fond = Math.min(fond, distanceALaCote(p, x, z))
      }
      pixels[j * N + i] = T.DataUtils.toHalfFloat(Math.max(0, fond / 9))
    }
  const profondeur = new T.DataTexture(pixels, N, N, T.RedFormat, T.HalfFloatType)
  profondeur.minFilter = profondeur.magFilter = T.LinearFilter
  profondeur.needsUpdate = true
  return { profondeur, zone }
}

export interface Relief {
  groupe: T.Group
  /** La roche : ce qui cache un nom, et ce qui arrête un clic. */
  roc: T.Mesh
  sol: T.Mesh
  rivage: Rivage
  voisines: GrappeVoisine[]
  tours: readonly TourLointaine[]
  /** Les tours dont le widget est dehors. */
  allumerTours(sorties: ReadonlySet<HomeWidgetId>): void
  /** L'écume et la roue, à l'instant donné. */
  animer(secondes: number): void
}

export function creerRelief(
  plan: PlanDuVillage,
  voisines: readonly VilleVoisine[],
  m: Matieres
): Relief {
  const chantier = new Chantier(m)
  const { groupe } = chantier
  const socles = [...plan.pics, ...plan.terrasses, ...plan.marches]
  socles.forEach((p) => chantier.socle(p))
  for (const p of plan.terrasses) {
    if (p.h < 3) chantier.rochers(p, p.rx > 5.5 ? 16 : 9)
    if (p.plancher) chantier.plancher(p)
    chantier.barriere(p, plan)
  }
  for (const p of plan.passages)
    if (p.arc === undefined) chantier.escalier(p)
    else chantier.pont(p)
  plan.cascades.forEach((c) => chantier.cascade(c))
  chantier.bassin(plan.lac)

  const [gauche, droite] = plan.terrasses.filter((p) => p.plancher)
  objet(groupe, m, 'gong', piece('gong', gong), bord(gauche, 2.6, 0.72), 0.3, 0.75)
  objet(groupe, m, 'torii', piece('torii', torii), bord(droite, 0.45, 0.72), -0.5, 0.75)
  const { x, z, h } = plan.pics[1]
  const roue = objet(groupe, m, 'roue', piece('roue', engrenage), { x, y: h + 0.5, z }, 0, 1.15)

  const { grappes, cotes } = autresVilles(chantier, m, voisines)
  const fond = horizon(chantier, m)
  const { roc, sol } = chantier.finir()

  const bulles = plan.cascades.flatMap((c, i) => {
    const tirer = hasard(i + 5)
    return Array.from({ length: Math.round(c.large * 8) }, () => ({
      x: c.x + (tirer() - 0.5) * c.large * 1.15,
      y: c.bas + 0.05,
      z: c.z + c.loin + 1.45 + (tirer() - 0.3) * 0.9,
      r: 0.12 + tirer() * 0.26,
      phase: tirer()
    }))
  })
  const mousse = semer(
    groupe,
    piece('bulle', () => new T.IcosahedronGeometry(1, 2)),
    m.mousse,
    bulles,
    () => {}
  )
  if (mousse) mousse.castShadow = mousse.receiveShadow = false
  const o = new T.Object3D()
  return {
    groupe,
    roc,
    sol,
    rivage: profondeurs([...socles, ...cotes]),
    voisines: grappes,
    ...fond,
    animer(s) {
      roue.rotation.z = s * 0.25
      if (!mousse) return
      bulles.forEach((b, i) => {
        const u = (s * 0.7 + b.phase) % 1
        o.position.set(b.x, b.y + u * 0.5, b.z)
        o.scale.setScalar(b.r * Math.sin(Math.PI * Math.min(1, u + 0.12)) + 0.001)
        o.updateMatrix()
        mousse.setMatrixAt(i, o.matrix)
      })
      mousse.instanceMatrix.needsUpdate = true
    }
  }
}

/** Les arbres, les buissons et les lampadaires : là où les maisons du jour leur laissent la place. */
export function creerVerdure(
  plan: PlanDuVillage,
  maisons: readonly Maison[],
  m: Matieres
): T.Group {
  const groupe = new T.Group()
  const plantes = verdure(plan, maisons)
  for (const espece of ESPECES) {
    const siennes = plantes.filter((p) => p.espece === espece)
    const mettre = (o: T.Object3D, p: (typeof siennes)[number]): void => {
      o.position.set(p.x, p.y, p.z)
      o.rotation.y = p.x * 7 + p.z * 3
      o.scale.setScalar(p.taille)
    }
    const feuilles = semer(groupe, feuillage(espece), m.feuille, siennes, (o, p) => {
      mettre(o, p)
      return p.couleur
    })
    const tronc = troncDe(espece)
    if (tronc) semer(groupe, tronc, m.peint, siennes, mettre)
    else feuilles?.layers.set(COUCHE_SANS_REFLET)
  }
  const lampes = plan.terrasses
    .flatMap((p) => [1.2, 2.1].map((a) => bord(p, a, 0.84)))
    .filter((q) => !maisons.some((o) => Math.hypot(o.x - q.x, o.z - q.z) < o.rayon + 0.4))
  semer(groupe, piece('lampadaire', lampadaire), m.peint, lampes, (o, q) => {
    o.position.set(q.x, q.y, q.z)
    o.scale.setScalar(0.85)
  })
  return groupe
}
