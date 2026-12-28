/**
 * LES PIÈCES DU VILLAGE — maisons, tours, arbres et objets, d'après le mode Village : tout est volume,
 * rien n'est une image. Chaque pièce se fabrique une fois et se pose autant de fois qu'il faut.
 */
import * as T from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { HomeWidgetId } from '../components/home-layout'
import { MODELES_DE_MAISON, type Espece, type Gabarit } from './plan-du-village'
import { hasard, modifier, type Temps } from './ville-monde'

type Trio = readonly [number, number, number]

const C = {
  ardoise: 0x566273,
  ardoise2: 0x6d7a8b,
  bois: 0xa8572f,
  boisF: 0x74391f,
  pont: 0xe0a765,
  pont2: 0xc98b4b,
  creme: 0xfff4dc,
  pierre: 0x8f8a83,
  pierre2: 0x6f6a64,
  or: 0xd9a531,
  rouge: 0xdc3a26,
  lampe: 0xffd98a
}
export const VIVES = [
  0xdc3a26, 0x2f6db5, 0xf0c02c, 0x23966a, 0x7038b8, 0xe8742a, 0xe0588f, 0x14a6a6
]
const M4 = new T.Matrix4(),
  EU = new T.Euler(),
  QU = new T.Quaternion()
function teinter(g: T.BufferGeometry, c: number, k = 1): T.BufferGeometry {
  if (g.index) g = g.toNonIndexed()
  g.deleteAttribute('uv')
  const q = new T.Color(c),
    n = g.attributes.position.count,
    a = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) a.set([q.r * k, q.g * k, q.b * k], i * 3)
  g.setAttribute('color', new T.BufferAttribute(a, 3))
  return g
}
/** Un assemblage de boîtes, cylindres et boules colorés, réuni en une seule pièce. */
export class Tas {
  readonly l: T.BufferGeometry[] = []
  add(g: T.BufferGeometry, c: number, x = 0, y = 0, z = 0, r: Trio = [0, 0, 0], k = 1): this {
    g = teinter(g, c, k)
    g.applyMatrix4(
      M4.compose(new T.Vector3(x, y, z), QU.setFromEuler(EU.set(...r)), new T.Vector3(1, 1, 1))
    )
    this.l.push(g)
    return this
  }
  b(
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    c: number,
    r?: Trio,
    k?: number
  ): this {
    return this.add(new T.BoxGeometry(w, h, d).translate(0, h / 2, 0), c, x, y, z, r, k)
  }
  c(
    a: number,
    b: number,
    h: number,
    x: number,
    y: number,
    z: number,
    c: number,
    n = 12,
    r?: Trio,
    k?: number
  ): this {
    return this.add(new T.CylinderGeometry(a, b, h, n).translate(0, h / 2, 0), c, x, y, z, r, k)
  }
  s(r: number, x: number, y: number, z: number, c: number, e: Trio = [1, 1, 1], k?: number): this {
    return this.add(new T.SphereGeometry(r, 14, 10).scale(...e), c, x, y, z, undefined, k)
  }
  t(R: number, r: number, x: number, y: number, z: number, c: number, ro?: Trio, k?: number): this {
    return this.add(new T.TorusGeometry(R, r, 7, 26), c, x, y, z, ro, k)
  }
  fin(): T.BufferGeometry {
    const g = mergeGeometries(this.l)
    this.l.forEach((x) => x.dispose())
    g.computeBoundingBox()
    return g
  }
}
/** Toit d'ardoise : pente creuse, coins relevés, rangs de tuiles en relief, sous-face de bois. */
function toit(
  t: Tas,
  a: number,
  b: number,
  H: number,
  y: number,
  c: number = C.ardoise,
  x = 0,
  z = 0
): Tas {
  const N = 7,
    r = Math.max(0.06, a - b)
  for (const dessous of [0, 1]) {
    const p: number[] = [],
      col: number[] = [],
      q = new T.Color(dessous ? C.boisF : c),
      q2 = new T.Color(dessous ? C.boisF : C.ardoise2)
    const pt = (f: number, u: number, v: number): number[] => {
      const A = r + (a - r) * (1 - v) ** 1.18,
        B = 0.03 + b * (1 - v) ** 1.18
      const Y = H * v ** 1.28 + 0.17 * Math.abs(u) ** 4 * (1 - v) ** 2 - dessous * 0.075
      return [
        [u * A, Y, B],
        [A, Y, -u * B],
        [-u * A, Y, -B],
        [-A, Y, u * B]
      ][f]
    }
    for (let f = 0; f < 4; f++) {
      const K = Math.max(6, Math.round((f % 2 ? b : a) * 9))
      for (let j = 0; j < N; j++)
        for (let i = 0; i < K; i++) {
          const u0 = (i / K) * 2 - 1,
            u1 = ((i + 1) / K) * 2 - 1,
            v0 = j / N,
            v1 = (j + 1) / N
          const P = [pt(f, u0, v0), pt(f, u1, v0), pt(f, u1, v1), pt(f, u0, v1)]
          if (!dessous) {
            P[0][1] += 0.035
            P[1][1] += 0.035
          }
          for (const k of [0, 1, 2, 0, 2, 3]) {
            p.push(P[k][0] + x, P[k][1] + y, P[k][2] + z)
            const w = i % 2 ? q : q2,
              g = 0.86 + 0.2 * v0
            col.push(w.r * g, w.g * g, w.b * g)
          }
        }
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(p, 3))
    g.setAttribute('color', new T.Float32BufferAttribute(col, 3))
    g.computeVertexNormals()
    t.l.push(g)
  }
  t.b(r * 2 + 0.24, 0.13, 0.16, x, y + H - 0.02, z, 0x39424d)
  for (const s of [-1, 1]) t.b(0.1, 0.24, 0.2, x + s * (r + 0.12), y + H, z, 0x39424d)
  return t
}
/** Un étage : murs crème, soubassement et poteaux de bois rouge, panneaux de papier éclairés. */
function etage(t: Tas, w: number, h: number, d: number, y: number, z = 0): Tas {
  t.b(w, h, d, 0, y, z, C.creme)
    .b(w + 0.05, h * 0.3, d + 0.05, 0, y, z, C.bois)
    .b(w + 0.12, 0.11, d + 0.12, 0, y + h - 0.11, z, C.bois)
  const n = Math.max(2, Math.round(w / 0.62)),
    m = Math.max(1, Math.round(d / 0.8))
  for (let i = 0; i <= n; i++)
    for (const s of [-1, 1]) t.b(0.1, h, 0.1, (i / n - 0.5) * w, y, z + s * (d / 2 + 0.01), C.bois)
  for (let i = 0; i <= m; i++)
    for (const s of [-1, 1]) t.b(0.1, h, 0.1, s * (w / 2 + 0.01), y, z + (i / m - 0.5) * d, C.bois)
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * w,
      l = w / n - 0.16
    if (n % 2 && i === (n - 1) / 2) t.b(l, h * 0.78, 0.05, x, y, z + d / 2 + 0.01, 0x3a2016)
    for (const s of [-1, 1]) {
      if (n % 2 && i === (n - 1) / 2 && s > 0) continue
      t.b(l, h * 0.46, 0.05, x, y + h * 0.36, z + s * (d / 2 + 0.005), C.lampe, undefined, 1.25)
      t.b(0.03, h * 0.46, 0.06, x, y + h * 0.36, z + s * (d / 2 + 0.012), C.bois).b(
        l,
        0.03,
        0.06,
        x,
        y + h * 0.58,
        z + s * (d / 2 + 0.012),
        C.bois
      )
    }
  }
  return t
}
function rampe(t: Tas, w: number, d: number, y: number, z = 0): void {
  for (const s of [-1, 1]) t.b(0.05, 0.05, d, (s * w) / 2, y + 0.3, z, C.pont2)
  t.b(w, 0.05, 0.05, 0, y + 0.3, z + d / 2, C.pont2).b(
    w,
    0.04,
    0.04,
    0,
    y + 0.16,
    z + d / 2,
    C.pont2
  )
  const n = Math.round(w / 0.5)
  for (let i = 0; i <= n; i++) t.b(0.06, 0.36, 0.06, (i / n - 0.5) * w, y, z + d / 2, C.pont2)
}
const livres = (t: Tas, w: number, h: number, y: number, z: number, g: number): void => {
  const ha = hasard(g),
    n = Math.round(h / 0.27)
  t.b(w, h, 0.05, 0, y, z, 0x42210f)
  for (let e = 0; e < n; e++) {
    t.b(w, 0.035, 0.16, 0, y + (e * h) / n, z + 0.07, C.bois)
    for (let x = -w / 2 + 0.08; x < w / 2 - 0.08;) {
      const l = 0.05 + ha() * 0.05
      if (ha() > 0.12)
        t.b(
          l * 0.9,
          (h / n) * (0.55 + ha() * 0.25),
          0.11,
          x,
          y + (e * h) / n + 0.03,
          z + 0.08,
          [0xb83227, 0x2f6db5, 0xe0b04a, 0x23766a, 0xf1e4c8, 0x6a3a8a, 0xc9682a][
            Math.floor(ha() * 7)
          ]
        )
      x += l
    }
  }
  for (const s of [-1, 0, 1]) t.b(0.07, h, 0.18, s * (w / 2), y, z + 0.07, C.bois)
}
const lanterne = (t: Tas, x: number, y: number, z: number): Tas =>
  t.s(0.12, x, y, z, 0xffc34d, [1, 1.25, 1], 1.35).b(0.1, 0.05, 0.1, x, y + 0.13, z, 0x33251c)
const MAISONS: readonly (() => T.BufferGeometry)[] = [
  (): T.BufferGeometry => {
    // le dojo
    const t = new Tas().b(3.5, 0.22, 2.5, 0, 0, 0.1, C.pont)
    etage(t, 2.7, 1.05, 1.6, 0.22)
    rampe(t, 3.4, 2.4, 0.22, 0.1)
    toit(t, 2.05, 1.5, 1.05, 1.2)
    t.add(
      new T.ConeGeometry(0.62, 0.5, 3).rotateY(Math.PI).scale(1.2, 1, 0.5),
      C.ardoise,
      0,
      1.78,
      0.78
    ).add(
      new T.ConeGeometry(0.4, 0.3, 3).rotateY(Math.PI).scale(1.2, 1, 0.3),
      C.bois,
      0,
      1.72,
      0.98
    )
    lanterne(t, 1.15, 0.95, 1.1)
    lanterne(t, -1.15, 0.95, 1.1)
    return t.fin()
  },
  (): T.BufferGeometry => {
    // la bibliothèque
    const t = new Tas().b(2.9, 0.16, 1.5, 0, 0, 0, C.pont).b(2.6, 1.5, 0.9, 0, 0.16, -0.1, C.bois)
    livres(t, 2.4, 1.3, 0.26, 0.36, 5)
    toit(t, 1.62, 0.86, 0.5, 1.62)
    t.b(0.4, 0.04, 0.1, 0.8, 0.9, 0.62, C.pont2)
    for (const s of [-0.1, 0.1]) t.b(0.04, 1.3, 0.04, 0.8 + s, 0.16, 0.8, C.pont2, [-0.25, 0, 0])
    for (let i = 0; i < 5; i++) t.b(0.2, 0.03, 0.04, 0.8, 0.3 + i * 0.22, 0.76 - i * 0.055, C.pont2)
    return t.fin()
  },
  (): T.BufferGeometry => {
    // la maison à la théière
    const t = new Tas().b(2.3, 0.14, 1.8, 0, 0, 0, C.pont).b(1.9, 1.1, 1.1, 0, 0.14, -0.1, C.bois)
    livres(t, 1.7, 0.95, 0.2, 0.46, 9)
    t.b(2.5, 0.12, 2, 0, 1.24, 0, C.pont)
    etage(t, 1.8, 0.9, 1.15, 1.36, -0.15)
    rampe(t, 2.4, 1.9, 1.36)
    toit(t, 1.4, 1.05, 0.6, 2.22, C.ardoise, 0, -0.15)
    t.s(0.42, 0, 3.12, -0.15, 0x6a3326, [1.1, 0.8, 1.1])
      .c(0.2, 0.24, 0.07, 0, 3.42, -0.15, 0x4d2318)
      .s(0.07, 0, 3.54, -0.15, 0x4d2318)
      .c(0.05, 0.1, 0.42, -0.36, 3.1, -0.15, 0x6a3326, 8, [0, 0, 0.9])
      .t(0.2, 0.045, 0.48, 3.15, -0.15, 0x4d2318)
    for (const s of [-1, 1])
      t.b(0.7, 0.04, 0.55, s * 0.34, 1.62, 0.72, 0xfbf6e6, [0.6, 0, s * 0.12])
    return t.fin()
  },
  (): T.BufferGeometry => {
    // la pagode
    const t = new Tas().b(2, 0.24, 2, 0, 0, 0, C.pierre)
    const niveaux: readonly Trio[] = [
      [1.5, 0.85, 1.16],
      [1.15, 0.7, 0.95],
      [0.85, 0.62, 0.78]
    ]
    niveaux.reduce((y, [w, h, r]) => {
      etage(t, w, h, w, y)
      toit(t, r, r - 0.02, 0.42, y + h - 0.04)
      return y + h + 0.22
    }, 0.24)
    t.c(0.03, 0.05, 0.8, 0, 3.2, 0, C.or, 8)
      .t(0.1, 0.025, 0, 3.6, 0, C.or, [1.57, 0, 0])
      .t(0.07, 0.02, 0, 3.75, 0, C.or, [1.57, 0, 0])
    return t.fin()
  },
  (): T.BufferGeometry => {
    // le tableau aux billets
    const t = new Tas().b(2.4, 0.14, 1.3, 0, 0, 0, C.pont)
    for (const s of [-1, 1]) t.b(0.14, 1.9, 0.14, s * 0.92, 0.14, 0, C.bois)
    t.b(1.8, 1.15, 0.5, 0, 0.62, -0.05, C.bois).b(1.62, 0.95, 0.04, 0, 0.72, 0.21, 0xa7683a)
    const ha = hasard(3)
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < 3; j++)
        t.b(
          0.24,
          0.22,
          0.02,
          (i - 2) * 0.31,
          0.79 + j * 0.29,
          0.24,
          [0xf7d33c, 0xf57fa5, 0x59c3e8, 0x9bd64a, 0xf79a3e][Math.floor(ha() * 5)],
          [0, 0, (ha() - 0.5) * 0.2]
        )
    toit(t, 1.22, 0.62, 0.42, 1.92)
    t.b(0.36, 0.42, 0.34, 1.4, 0, 0.25, C.rouge)
      .b(0.22, 0.03, 0.02, 1.4, 0.28, 0.43, 0x3a100a)
      .b(0.5, 0.3, 0.4, -1.4, 0, 0.2, C.pont2)
    return t.fin()
  },
  (): T.BufferGeometry => {
    // l'observatoire
    const t = new Tas()
      .c(1.05, 1.12, 0.2, 0, 0, 0, C.pierre, 18)
      .c(0.82, 0.9, 0.85, 0, 0.2, 0, 0xf3f0ea, 18)
      .add(new T.SphereGeometry(0.8, 18, 9, 0, 6.3, 0, 1.57), 0xe4e6e8, 0, 1.05, 0)
    for (let i = 0; i < 6; i++)
      t.b(
        0.2,
        0.32,
        0.06,
        Math.sin(i * 1.047 + 0.52) * 0.86,
        0.42,
        Math.cos(i * 1.047 + 0.52) * 0.86,
        0x4b7397,
        [0, i * 1.047 + 0.52, 0]
      )
    t.b(0.3, 0.55, 0.05, 0, 0.2, 0.86, C.bois).b(0.16, 0.6, 0.16, 0, 1.7, 0, 0x4a525c)
    t.c(0.26, 0.19, 1.5, -0.55, 2.02, 0.1, C.or, 16, [0, 0, -1.2])
      .c(0.31, 0.31, 0.14, 0.8, 2.53, 0.1, 0xb9821f, 16, [0, 0, -1.2])
      .c(0.1, 0.1, 0.4, -0.9, 1.9, 0.1, 0x8a5f17, 12, [0, 0, -1.2])
    return t.fin()
  },
  (): T.BufferGeometry => {
    // l'atelier
    const t = new Tas().b(2.6, 0.16, 1.9, 0, 0, 0, C.pont)
    t.add(
      new T.CylinderGeometry(0.95, 0.95, 1.5, 18, 1, true, -1.5708, 3.1416).rotateX(-1.5708),
      0x646d78,
      0,
      0.42,
      -0.1
    )
    t.b(1.86, 0.9, 0.06, 0, 0.16, -0.82, C.bois)
    for (const z of [-0.8, -0.1, 0.62]) {
      t.add(new T.TorusGeometry(0.97, 0.05, 6, 20, 3.1416), C.bois, 0, 0.42, z)
      for (const s of [-1, 1]) t.b(0.1, 0.3, 0.1, s * 0.97, 0.14, z, C.bois)
    }
    t.b(0.7, 0.34, 0.34, 0.1, 0.16, -0.25, 0x3d434c)
      .b(0.44, 0.3, 0.4, -0.55, 0.16, 0.1, C.pont2)
      .b(0.12, 0.5, 0.12, 0.62, 0.16, 0.3, C.rouge)
      .s(0.13, 0.1, 0.62, -0.2, 0xff9a3a, undefined, 1.6)
    t.c(0.12, 0.14, 0.7, 0.55, 1.2, -0.45, 0x4a525c, 10)
    return t.fin()
  },
  (): T.BufferGeometry => {
    // l'horloge
    const t = new Tas().b(1.5, 0.2, 1.5, 0, 0, 0, C.pierre)
    etage(t, 1.2, 0.8, 1.2, 0.2)
    toit(t, 1.02, 1, 0.34, 0.96)
    t.b(0.82, 1.1, 0.82, 0, 1.2, 0, C.bois)
    for (const [x, z, r] of [
      [0, 0.42, 0],
      [0.42, 0, 1.5708],
      [0, -0.42, 0],
      [-0.42, 0, 1.5708]
    ])
      t.add(new T.CylinderGeometry(0.31, 0.31, 0.05, 20).rotateX(1.5708), C.creme, x, 1.82, z, [
        0,
        r,
        0
      ])
    t.b(0.035, 0.22, 0.03, 0, 1.82, 0.46, 0x222222).b(0.15, 0.035, 0.03, 0.07, 1.8, 0.46, 0x222222)
    toit(t, 0.78, 0.76, 0.6, 2.28)
    return t.fin()
  }
]
/** Le corps d'une tour, à sa couleur : ce qui la coiffe dit à quoi elle sert. */
function corpsDeTour(c: number): Tas {
  const t = new Tas()
    .b(1.3, 0.2, 1.3, 0, 0, 0, C.pierre)
    .b(1, 3, 1, 0, 0.2, 0, c)
    .b(1.12, 0.12, 1.12, 0, 3.2, 0, c, undefined, 0.8)
  for (let i = 0; i < 8; i++)
    for (const [x, z, w, d] of [
      [0, 0.51, 0.72, 0.02],
      [0, -0.51, 0.72, 0.02],
      [0.51, 0, 0.02, 0.72],
      [-0.51, 0, 0.02, 0.72]
    ])
      t.b(
        w,
        0.17,
        d,
        x,
        0.5 + i * 0.32,
        z,
        i % 3 === 1 ? 0xffe6a8 : 0xffffff,
        undefined,
        i % 3 === 1 ? 1.1 : 0.62
      )
  for (const x of [-0.18, 0.18])
    for (const s of [-1, 1]) t.b(0.07, 2.6, 0.03, x, 0.45, s * 0.515, c)
  return t.b(0.18, 0.4, 0.18, 0, 3.3, 0, c, undefined, 0.8)
}
/** La tour d'un dossier. */
function tour(q: number): T.BufferGeometry {
  const c = VIVES[q],
    t = corpsDeTour(c)
  if (q % 3 === 0)
    t.t(0.34, 0.09, 0, 4, 0, c).c(0.24, 0.24, 0.08, 0, 4, -0.04, C.creme, 18, [1.57, 0, 0])
  else if (q % 3 === 1) t.b(0.8, 0.52, 0.16, 0, 3.7, 0, c).b(0.62, 0.36, 0.18, 0, 3.78, 0, C.creme)
  else t.c(0.03, 0.42, 0.7, 0, 3.6, 0, c, 6).s(0.12, 0, 4.36, 0, C.or)
  return t.fin()
}
/** Les tours du fond, une par widget : la couleur et l'emblème de sa tour au village. */
const TOURS_DES_WIDGETS: Readonly<
  Record<HomeWidgetId, readonly [number, (t: Tas, c: number) => Tas]>
> = {
  conversations: [
    0x2f6db5,
    (t, c) => {
      t.s(0.62, 0, 4.2, 0, c, [1.15, 0.85, 0.2]).s(0.52, 0, 4.2, 0.05, C.creme, [1.15, 0.82, 0.2])
      for (const x of [-0.27, 0, 0.27]) t.s(0.08, x, 4.2, 0.16, c)
      return t
    }
  ],
  mails: [
    0xdc3a26,
    (t, c) =>
      t
        .b(1.3, 0.92, 0.16, 0, 3.66, 0, c)
        .b(1.12, 0.74, 0.18, 0, 3.75, 0, C.creme)
        .b(0.07, 0.68, 0.2, -0.53, 4.45, 0.01, c, [0, 0, -2.18])
        .b(0.07, 0.68, 0.2, 0.53, 4.45, 0.01, c, [0, 0, 2.18])
  ],
  agenda: [
    0xf0c02c,
    (t, c) =>
      t
        .t(0.56, 0.12, 0, 4.25, 0, c)
        .c(0.5, 0.5, 0.1, 0, 4.25, -0.05, C.creme, 24, [1.57, 0, 0])
        .b(0.08, 0.4, 0.05, 0, 4.22, 0.08, C.boisF)
        .b(0.08, 0.28, 0.05, 0, 4.25, 0.08, C.boisF, [0, 0, -1.9])
  ],
  jarvis: [
    0x23966a,
    (t, c) =>
      t.t(0.52, 0.15, 0, 4.2, 0, c).t(0.52, 0.07, 0, 4.2, 0.12, C.creme).s(0.16, 0, 4.2, 0, C.or)
  ],
  notifications: [
    0x7038b8,
    (t, c) =>
      t
        .c(0.3, 0.42, 0.55, 0, 3.4, 0, C.creme)
        .c(0.46, 0.46, 0.08, 0, 3.95, 0, c)
        .c(0.27, 0.27, 0.42, 0, 4.03, 0, C.lampe, 12, undefined, 1.25)
        .c(0.02, 0.46, 0.5, 0, 4.45, 0, c)
  ],
  enregistrements: [
    0xe0588f,
    (t, c) =>
      t
        .t(0.46, 0.07, 0, 4.12, 0, c)
        .s(0.3, 0, 4.34, 0, C.creme, [1, 1.6, 1])
        .b(0.62, 0.07, 0.62, 0, 4.24, 0, c)
  ],
  routines: [
    0xe8742a,
    (t, c) =>
      t
        .b(0.13, 1.1, 0.13, -0.4, 3.3, 0, c)
        .b(0.13, 1.1, 0.13, 0.4, 3.3, 0, c)
        .b(1.15, 0.12, 0.14, 0, 3.98, 0, c)
        .b(1.5, 0.17, 0.22, 0, 4.36, 0, c)
        .b(1.6, 0.07, 0.28, 0, 4.53, 0, C.ardoise)
  ]
}
/** De gauche à droite, dans l'ordre des tours du village. */
export const WIDGETS_DES_TOURS = Object.keys(TOURS_DES_WIDGETS) as HomeWidgetId[]
export const tourDuWidget = (id: HomeWidgetId): T.BufferGeometry =>
  piece(`tour/${id}`, () => {
    const [couleur, coiffer] = TOURS_DES_WIDGETS[id]
    return coiffer(corpsDeTour(couleur), couleur).fin()
  })
export const gong = (): T.BufferGeometry =>
  new Tas()
    .b(0.18, 2.5, 0.18, -0.95, 0, 0, C.bois)
    .b(0.18, 2.5, 0.18, 0.95, 0, 0, C.bois)
    .b(2.7, 0.16, 0.24, 0, 2.5, 0, C.bois)
    .b(2.2, 0.12, 0.16, 0, 2.15, 0, C.bois)
    .c(0.3, 0.52, 0.9, 0, 1.1, 0, C.or, 18)
    .s(0.3, 0, 2, 0, C.or, [1, 0.6, 1])
    .c(0.56, 0.56, 0.1, 0, 1.05, 0, 0x9c6f1c, 18)
    .fin()
export const torii = (): T.BufferGeometry =>
  new Tas()
    .c(0.14, 0.18, 2.7, -1.1, 0, 0, C.rouge)
    .c(0.14, 0.18, 2.7, 1.1, 0, 0, C.rouge)
    .b(2.9, 0.15, 0.18, 0, 2.05, 0, C.rouge)
    .b(3.4, 0.2, 0.32, 0, 2.68, 0, C.rouge)
    .b(3.7, 0.1, 0.4, 0, 2.88, 0, 0x33302f)
    .c(0.22, 0.24, 0.24, -1.1, 0, 0, 0x33302f)
    .c(0.22, 0.24, 0.24, 1.1, 0, 0, 0x33302f)
    .fin()
export const engrenage = (): T.BufferGeometry => {
  const t = new Tas()
    .t(0.95, 0.11, 0, 0, 0, 0x4a525c)
    .c(0.24, 0.24, 0.2, 0, 0, -0.1, 0x343b44, 14, [1.57, 0, 0])
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * 6.283
    t.b(0.17, 0.2, 0.17, Math.cos(a) * 1.02, Math.sin(a) * 1.02, 0, 0x4a525c, [0, 0, a - 1.5708])
    if (i % 2) t.b(0.07, 0.95, 0.07, 0, 0, 0, 0x4a525c, [0, 0, a])
  }
  return t.fin()
}
export const lampadaire = (): T.BufferGeometry =>
  new Tas()
    .c(0.06, 0.09, 1.1, 0, 0, 0, 0x2c333c, 8)
    .b(0.26, 0.3, 0.26, 0, 1.1, 0, C.lampe, undefined, 1.35)
    .add(new T.ConeGeometry(0.27, 0.2, 4).rotateY(0.785), 0x2c333c, 0, 1.5, 0)
    .fin()
/* ---- Les arbres : de vraies feuilles, posées par centaines sur des boules ---- */
type Boule = readonly [number, number, number, number, number?]
function feuilles(
  boules: readonly Boule[],
  n: number,
  taille: number,
  g: number
): T.BufferGeometry {
  const h = hasard(g),
    pos: number[] = [],
    nor: number[] = [],
    col: number[] = []
  const u = new T.Vector3(),
    a = new T.Vector3(),
    b = new T.Vector3(),
    N = new T.Vector3(),
    P = new T.Vector3()
  const haut = Math.max(...boules.map((q) => q[1] + q[3])),
    bas = Math.min(...boules.map((q) => q[1] - q[3]))
  for (const [x, y, z, r, e = 1] of boules) {
    const k = Math.round(n * r * r)
    for (let i = 0; i < k; i++) {
      const v = h() * 1.75 - 0.75,
        an = h() * 6.283,
        q = Math.sqrt(1 - Math.min(1, v * v))
      N.set(q * Math.cos(an), v, q * Math.sin(an))
      P.copy(N).multiplyScalar(r * (0.8 + 0.28 * h()))
      P.y *= e
      P.x += x
      P.y += y
      P.z += z
      u.set(h() - 0.5, h() - 0.5, h() - 0.5).normalize()
      a.crossVectors(N, u)
        .normalize()
        .multiplyScalar(taille * (0.7 + 0.6 * h()))
      b.crossVectors(N, a)
        .normalize()
        .multiplyScalar(taille * 0.6)
        .addScaledVector(N, taille * 0.45 * (h() - 0.3))
      const l = 0.55 + 0.42 * ((P.y - bas) / (haut - bas)) + 0.16 * (h() - 0.5) + 0.1 * v
      for (const [s, t] of [
        [-1, 0],
        [0, -1],
        [1, 0],
        [-1, 0],
        [1, 0],
        [0, 1]
      ]) {
        pos.push(P.x + a.x * s + b.x * t, P.y + a.y * s + b.y * t, P.z + a.z * s + b.z * t)
        nor.push(N.x, N.y * 0.8 + 0.25, N.z)
        col.push(l, l, l)
      }
    }
    const c = new T.IcosahedronGeometry(r * 0.86, 2).scale(1, e, 1).translate(x, y, z)
    const p = c.attributes.position,
      m = c.attributes.normal
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i))
      nor.push(m.getX(i), m.getY(i), m.getZ(i))
      col.push(0.5, 0.5, 0.5)
    }
  }
  const o = new T.BufferGeometry()
  for (const [k, l] of [
    ['position', pos],
    ['normal', nor],
    ['color', col]
  ] as const)
    o.setAttribute(k, new T.Float32BufferAttribute(l, 3))
  return o
}
function tronc(pts: readonly Trio[], r: number): T.BufferGeometry {
  const courbe = new T.CatmullRomCurve3(pts.map((p) => new T.Vector3(...p)))
  const g = new T.TubeGeometry(courbe, 10, r, 7),
    p = g.attributes.position,
    c = new T.Vector3(),
    q = new T.Vector3()
  // Il s'affine en montant.
  for (let i = 0; i < p.count; i++) {
    const k = Math.floor(i / 8) / 10
    courbe.getPointAt(k, c)
    q.fromBufferAttribute(p, i)
      .sub(c)
      .multiplyScalar(1.25 - 0.75 * k)
      .add(c)
    p.setXYZ(i, q.x, q.y, q.z)
  }
  g.computeVertexNormals()
  return teinter(g, 0x6b4430)
}
const ARBRES: Readonly<
  Record<Espece, { t?: readonly Trio[]; r?: number; f: readonly Boule[]; n: number; l: number }>
> = {
  pin: {
    t: [
      [0, -0.2, 0],
      [0.18, 0.6, 0],
      [-0.12, 1.2, 0.05],
      [0.1, 1.8, 0]
    ],
    r: 0.13,
    f: [
      [0, 2.05, 0, 0.72, 0.5],
      [0.72, 1.45, 0.1, 0.62, 0.46],
      [-0.7, 1.2, 0.15, 0.66, 0.46],
      [0.1, 1.5, -0.6, 0.6, 0.45],
      [-0.2, 1.62, 0.55, 0.5, 0.45]
    ],
    n: 210,
    l: 0.13
  },
  rond: {
    t: [
      [0, -0.2, 0],
      [0.05, 0.7, 0],
      [0, 1.4, 0]
    ],
    r: 0.14,
    f: [
      [0, 1.9, 0, 0.85],
      [0.6, 1.5, 0.15, 0.62],
      [-0.6, 1.5, 0.1, 0.66],
      [0.05, 1.45, 0.6, 0.6],
      [0, 1.5, -0.6, 0.6]
    ],
    n: 190,
    l: 0.14
  },
  buisson: {
    f: [
      [0, 0.12, 0, 0.42, 0.8],
      [0.36, 0.06, 0.1, 0.3, 0.8],
      [-0.32, 0.05, 0.12, 0.32, 0.8]
    ],
    n: 260,
    l: 0.12
  }
}
export const maillet = (): T.BufferGeometry =>
  new Tas()
    .c(0.025, 0.025, 0.5, 0, -0.1, 0, C.pont2, 8)
    .add(new T.CylinderGeometry(0.1, 0.1, 0.28, 12).rotateX(1.5708), C.bois, 0, 0.42, 0)
    .fin()
/* ---- Les matières ---- */
const VAR = {
  common: '#include <common>\nvarying vec3 vQ,vG;attribute float k;varying float vK;',
  begin_vertex:
    '#include <begin_vertex>\nvQ=(modelMatrix*vec4(position,1.)).xyz;vG=normalize(mat3(modelMatrix)*normal);vK=k;'
}
const N3 = `varying vec3 vQ,vG;varying float vK;uniform highp sampler3D uV;float n3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return textureLod(uV,(i+f+.5)/32.,0.).r;}`
export const matRoche = (uV: T.Data3DTexture): T.MeshLambertMaterial =>
  modifier(new T.MeshLambertMaterial({ flatShading: true }), 'roche', { uV: { value: uV } }, VAR, {
    common: '#include <common>\n' + N3,
    color_fragment: `{float a=n3(vQ*vec3(.55,.9,.55)),b=n3(vQ*2.3),d=n3(vQ*7.);vec3 c=mix(vec3(.19,.175,.165),vec3(.45,.42,.38),smoothstep(.15,.85,a*.65+b*.35));c*=.84+.32*d;
float f=smoothstep(.09,.0,abs(b-.5))*.35;c*=1.-f;float m=smoothstep(.72,.86,normalize(cross(dFdx(vQ),dFdy(vQ))).y+(a-.5)*.3)*smoothstep(.2,.9,vQ.y+1.1);c=mix(c,mix(vec3(.12,.27,.035),vec3(.3,.5,.07),d*.6+b*.4),m);
c*=mix(.55,1.,smoothstep(-1.4,.8,vQ.y));diffuseColor.rgb=c;}`
  })
export const matSol = (uV: T.Data3DTexture): T.MeshLambertMaterial =>
  modifier(new T.MeshLambertMaterial(), 'sol', { uV: { value: uV } }, VAR, {
    common: '#include <common>\n' + N3,
    color_fragment: `{float a=n3(vQ*1.1),d=n3(vQ*6.);vec2 p=vQ.xz*vec2(1.25,2.1);p.x+=.5*mod(floor(p.y),2.);vec2 g=abs(fract(p)-.5),w=fwidth(p)*1.2;float j=max(smoothstep(.5-w.x-.025,.5-w.x*.2,g.x),smoothstep(.5-w.y-.04,.5-w.y*.2,g.y));
float t=fract(sin(dot(floor(p),vec2(12.9,78.2)))*437.5);vec3 dalle=mix(vec3(.74,.49,.27),vec3(.86,.62,.38),t*.7+d*.3)*(1.-.32*j),herbe=mix(vec3(.13,.3,.035),vec3(.36,.58,.08),a*.5+d*.5);
diffuseColor.rgb=mix(dalle,herbe,smoothstep(.0,.06,vK-.8+(a-.5)*.3));}`
  })
export const matFeuille = (temps: Temps): T.MeshLambertMaterial =>
  modifier(
    new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }),
    'feuille3',
    temps,
    {
      common: '#include <common>\nuniform float uTemps;',
      begin_vertex:
        '#include <begin_vertex>\ntransformed.x+=sin(uTemps*1.2+instanceMatrix[3].x+instanceMatrix[3].z+position.y*2.)*.025*max(0.,position.y);'
    },
    {
      normal_fragment_begin: 'vec3 normal=normalize(vNormal);vec3 nonPerturbedNormal=normal;',
      emissivemap_fragment: 'totalEmissiveRadiance+=diffuseColor.rgb*.16;'
    }
  )
/**
 * Les maisons : chacune se remplit, du sol au toit, de la couleur des demandes qui y ont écrit, à hauteur de
 * leur part. `aEtat` : pâlie (1), hachurée faute de savoir la part (1), demande montrée (1), instant du départ.
 */
export const matMaison = (temps: Temps): T.MeshLambertMaterial =>
  modifier(
    new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }),
    'maison',
    temps,
    {
      common:
        '#include <common>\nattribute float aY;attribute vec4 aEtat,aB0,aB1,aB2;varying float vY;varying vec3 vL;varying vec4 vE,vB0,vB1,vB2;',
      begin_vertex: '#include <begin_vertex>\nvY=aY;vL=position;vE=aEtat;vB0=aB0;vB1=aB1;vB2=aB2;'
    },
    {
      common: `#include <common>
varying float vY;varying vec3 vL;varying vec4 vE,vB0,vB1,vB2;uniform float uTemps,uAllume;vec3 lueur=vec3(0.);
void bande(inout vec3 c,inout float s,vec4 b,float l,float monte){if(b.a<=0.)return;float h=s+b.a*monte,on=step(s,vY)*step(vY,h);
vec3 v=b.rgb*(.5+1.1*l);c=mix(c,v,on*.9);lueur+=on*b.rgb*(.1+vE.z*(.14+.05*sin(uTemps*2.6)));lueur+=vec3(1.,.95,.7)*smoothstep(.022,.0,abs(vY-h))*vE.z*.8*step(h,.995);s=h;}`,
      color_fragment: `#include <color_fragment>
{vec3 c=diffuseColor.rgb;float l=dot(c,vec3(.3,.59,.11)),t=max(0.,uAllume-vE.w),monte=smoothstep(0.,.7,t),pale=vE.x*smoothstep(0.,.5,uAllume);
lueur=(max(c-vec3(.9),vec3(0.))*.9+c*.05)*(1.-pale);c=mix(c,vec3(.42,.43,.46)*(.45+.75*l),pale*.86);
if(vE.y>.5){float r=smoothstep(.35,.5,abs(fract((vL.x+vL.y+vL.z)*2.2)-.5)*1.4);c=mix(c,vB0.rgb*(.5+1.1*l),r*.85*monte);}
else{float s=0.;bande(c,s,vB0,l,monte);bande(c,s,vB1,l,monte);bande(c,s,vB2,l,monte);}
diffuseColor.rgb=c;}`,
      emissivemap_fragment: 'totalEmissiveRadiance+=lueur;'
    }
  )
export const matEau = (temps: Temps): T.ShaderMaterial =>
  new T.ShaderMaterial({
    transparent: true,
    side: T.DoubleSide,
    uniforms: temps,
    vertexShader:
      'varying vec2 v;varying float p;attribute float k;void main(){v=uv;p=k;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec2 v;varying float p;uniform float uTemps;float h(vec2 q){return fract(sin(dot(q,vec2(41.3,289.1)))*4375.5);}float n(vec2 q){vec2 i=floor(q),f=fract(q);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}
void main(){float t=uTemps,s=n(vec2(v.x*22.,v.y*.8-t*2.6))*.6+n(vec2(v.x*48.,v.y*1.6-t*3.6))*.4,q=n(vec2(v.x*7.,v.y*2.2-t*.7));vec3 c=mix(vec3(.04,.42,.62),vec3(.25,.78,.88),s);c=mix(mix(vec3(.05,.45,.58),vec3(.3,.8,.85),q),c,p);
float e=smoothstep(.55,.85,s)*p+smoothstep(.72,.86,q)*(1.-p)*.5+smoothstep(.4,.5,abs(v.x-.5))*.6;gl_FragColor=vec4(mix(c,vec3(.97,1.,1.),clamp(e,0.,.92)),.97);}`
  })

/* ---- Fabriquées une fois : les libérer ne rend que leur place sur la carte graphique ---- */
const fabriquees = new Map<string, T.BufferGeometry>()
export function piece(nom: string, fabriquer: () => T.BufferGeometry): T.BufferGeometry {
  const connue = fabriquees.get(nom)
  if (connue) return connue
  const neuve = fabriquer()
  fabriquees.set(nom, neuve)
  return neuve
}
/** Les arêtes d'une pièce : le trait d'encre qui la dessine. */
export const aretes = (nom: string, g: T.BufferGeometry): T.BufferGeometry =>
  piece(`${nom}/aretes`, () => new T.EdgesGeometry(g, 38))

export const NOMBRE_DE_MODELES = MODELES_DE_MAISON + VIVES.length
export const modeleDeMaison = (n: number): T.BufferGeometry =>
  piece(`maison${n}`, () => {
    const g = n < MODELES_DE_MAISON ? MAISONS[n]() : tour(n - MODELES_DE_MAISON)
    const y = g.attributes.position,
      haut = g.boundingBox?.max.y ?? 1
    g.setAttribute(
      'aY',
      new T.BufferAttribute(
        Float32Array.from({ length: y.count }, (_, i) => y.getY(i) / haut),
        1
      )
    )
    return g
  })
export const gabaritsDesModeles = (): Gabarit[] =>
  Array.from({ length: NOMBRE_DE_MODELES }, (_, n) => {
    const t = (modeleDeMaison(n).boundingBox as T.Box3).getSize(new T.Vector3())
    return { volume: t.x * t.y * t.z, rayon: Math.max(t.x, t.z) / 2, hauteur: t.y }
  })
export const ESPECES = Object.keys(ARBRES) as Espece[]
export const feuillage = (e: Espece): T.BufferGeometry =>
  piece(`feuilles/${e}`, () => feuilles(ARBRES[e].f, ARBRES[e].n, ARBRES[e].l, 11))
/** `null` : un buisson n'a pas de tronc. */
export function troncDe(e: Espece): T.BufferGeometry | null {
  const { t, r } = ARBRES[e]
  return t && r ? piece(`tronc/${e}`, () => tronc(t, r)) : null
}
