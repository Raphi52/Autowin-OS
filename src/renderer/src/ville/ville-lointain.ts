/**
 * LA VILLE AU LOIN — la côte du fond : les tours des widgets devant, et derrière elles une vraie ville
 * de maisons, d'immeubles et de pagodes.
 *
 * Un pixel y vaut environ 0,2 unité : le détail va aux silhouettes, aux toits, aux étages et aux
 * fenêtres. Plus fin, il scintillerait sans se lire.
 */
import * as T from 'three'
import type { HomeWidgetId } from '../components/home-layout'
import { hasard, MER, modifier, PALETTE, semer } from './ville-monde'
import { piece, Tas, teinter, VIVES } from './ville-pieces'
import type { Boite, Matieres } from './ville-relief'

const TOUR = Math.PI * 2
const C = {
  /** Les murs gris purs prennent la couleur de leur bâtiment ; tout le reste garde la sienne. */
  mur: 0xffffff,
  creme: 0xfff4dc,
  pierre: 0x8f8a83,
  ardoise: 0x4d5a6e,
  bois: 0xa8572f,
  boisF: 0x74391f,
  or: 0xd9a531,
  vitre: 0x3f6788,
  lampe: 0xffd98a,
  jardin: 0x5b9a3a,
  rouge: 0xc93a28
} as const
const ECLAT = 1.3

/* ---- De quoi bâtir ---- */
type Pan = readonly [x: number, z: number, large: number, sens: number]
/** Les façades qu'on peut voir : la côte entoure le village, elle ne montre jamais son dos. */
const pansDe = (w: number, d: number, x = 0, z = 0): readonly Pan[] => [
  [x, z + d / 2, w, 0],
  [x + w / 2, z, d, Math.PI / 2],
  [x - w / 2, z, d, -Math.PI / 2]
]
/** Des rangées de fenêtres à plat devant leurs murs ; une sur trois environ est allumée. */
function fenetres(
  t: Tas,
  pans: readonly Pan[],
  y: number,
  rangs: number,
  pas: number,
  trame: number,
  ecart: number,
  graine = 1
): Tas {
  const tirer = hasard(graine * 31 + 7)
  for (const [x, z, large, sens] of pans) {
    const n = Math.max(1, Math.round(large / trame))
    for (let r = 0; r < rangs; r += 1)
      for (let i = 0; i < n; i += 1) {
        const u = ((i + 0.5) / n - 0.5) * large * 0.94
        const allumee = tirer() < 0.36
        const g = new T.PlaneGeometry((large / n) * 0.58, pas * 0.56)
        t.add(
          g,
          allumee ? C.lampe : C.vitre,
          x + Math.cos(sens) * u + Math.sin(sens) * ecart,
          y + (r + 0.52) * pas,
          z - Math.sin(sens) * u + Math.cos(sens) * ecart,
          [0, sens, 0],
          allumee ? ECLAT : 0.85 + tirer() * 0.4
        )
      }
  }
  return t
}
/** Un toit d'ardoise à la pente creuse et aux coins relevés ; `coupe` : il s'arrête à cette part du haut. */
function toit(
  t: Tas,
  a: number,
  b: number,
  haut: number,
  y: number,
  x = 0,
  z = 0,
  couleur: number = C.ardoise,
  coupe = 1
): Tas {
  // Une jupe est courte : sa pente tient en deux rangs.
  const [N, K] = [coupe < 1 ? 2 : 4, 4]
  const faitage = Math.max(0, a - b)
  const pos: number[] = []
  const point = (f: number, u: number, v: number): [number, number, number] => {
    const k = (1 - v) ** 1.2
    const [A, B] = [faitage + (a - faitage) * k, b * k]
    const Y = haut * v ** 1.35 + 0.22 * haut * Math.abs(u) ** 3 * (1 - v) ** 2
    const [px, pz] = [
      [u * A, B],
      [A, -u * B],
      [-u * A, -B],
      [-A, u * B]
    ][f]
    return [px + x, Y + y, pz + z]
  }
  for (let f = 0; f < 4; f += 1)
    for (let j = 0; j < N; j += 1)
      for (let i = 0; i < K; i += 1) {
        const [u0, u1] = [(i / K) * 2 - 1, ((i + 1) / K) * 2 - 1]
        const [v0, v1] = [(j / N) * coupe, ((j + 1) / N) * coupe]
        const [p, q, r, s] = [
          point(f, u0, v0),
          point(f, u1, v0),
          point(f, u1, v1),
          point(f, u0, v1)
        ]
        pos.push(...p, ...q, ...r, ...p, ...r, ...s)
      }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  // Des facettes plates se fondent au loin : la pente s'éclaircit vers l'égout, comme des tuiles usées.
  const peint = teinter(g, couleur)
  const c = peint.attributes.color
  for (let i = 0; i < c.count; i += 1) {
    const k = 1.25 - (0.45 * (pos[i * 3 + 1] - y)) / haut
    c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k)
  }
  t.l.push(peint)
  // La rive, claire, dessine le bord du toit ; elle en cache aussi le dessous.
  t.b(a * 1.94, haut * 0.09, b * 1.94, x, y - haut * 0.05, z, C.boisF)
  if (coupe === 1 && faitage)
    t.b(faitage * 2 + 0.3, haut * 0.13, b * 0.14, x, y + haut * 0.97, z, 0x39424d)
  return t
}
/** Une boule de verdure, à peu de facettes. */
const massif = (t: Tas, r: number, x: number, y: number, z: number): Tas =>
  t.add(new T.IcosahedronGeometry(r, 1).scale(1.25, 0.8, 1), C.jardin, x, y, z)
/** Une terrasse : son parapet et ses massifs. */
function terrasse(t: Tas, w: number, d: number, y: number, x = 0, z = 0): Tas {
  t.b(w + 0.5, 0.55, d + 0.5, x, y, z, C.mur, undefined, 0.8)
  for (const s of [-1, 1]) massif(t, 0.95, x + s * w * 0.27, y + 0.6, z + d * 0.18)
  return t
}

/* ---- Les bâtiments de la ville, en unités du monde ---- */
const immeuble = (w: number, d: number, etages: number, graine: number): Tas => {
  const pas = 2.1
  const haut = 2.6 + etages * pas
  const t = new Tas().b(w, haut, d, 0, 0, 0, C.mur)
  // Le rez-de-chaussée est une boutique sous son auvent.
  t.b(w + 0.3, 2, d + 0.3, 0, 0, 0, C.boisF).b(w + 0.9, 0.35, 1.4, 0, 2, d / 2 + 0.4, C.rouge)
  fenetres(t, pansDe(w + 0.3, d + 0.3), 0.3, 1, 1.7, 2.1, 0.06, graine + 40)
  fenetres(t, pansDe(w, d), 2.6, etages, pas, 1.5, 0.08, graine)
  for (let i = 0; i <= etages; i += 2)
    t.b(w + 0.45, 0.28, d + 0.45, 0, 2.45 + i * pas, 0, C.mur, undefined, 0.72)
  return terrasse(t, w, d, haut)
}
export const MODELES_LOINTAINS: readonly (() => T.BufferGeometry)[] = [
  // la maison basse
  () => {
    const t = new Tas().b(7, 2.7, 5, 0, 0, 0, C.creme).b(7.3, 0.9, 5.3, 0, 0, 0, C.bois)
    fenetres(t, pansDe(7, 5), 0.8, 1, 1.9, 1.7, 0.2, 1)
    return toit(t, 4.6, 3.5, 2.5, 2.7).fin()
  },
  // la maison à étage
  () => {
    const t = new Tas().b(6.4, 2.6, 5, 0, 0, 0, C.creme).b(6.7, 0.8, 5.3, 0, 0, 0, C.bois)
    fenetres(t, pansDe(6.4, 5), 0.8, 1, 1.8, 1.6, 0.2, 2)
    toit(t, 4.3, 3.5, 1.6, 2.6, 0, 0, C.ardoise, 0.45).b(4.8, 2.4, 3.6, 0, 3, 0, C.creme)
    fenetres(t, pansDe(4.8, 3.6), 3.4, 1, 1.8, 1.6, 0.08, 3)
    return toit(t, 3.4, 2.7, 2, 5.3).fin()
  },
  // la pagode
  () => {
    const t = new Tas().b(6.6, 1, 6.6, 0, 0, 0, C.pierre)
    let y = 1
    for (let i = 0; i < 5; i += 1) {
      const w = 4.6 - i * 0.6
      t.b(w, 2.1, w, 0, y, 0, i % 2 ? C.creme : C.rouge)
      fenetres(t, pansDe(w, w), y + 0.1, 1, 1.7, 1.5, 0.08, 4 + i)
      toit(t, w * 0.86, w * 0.86, 1.5, y + 1.9, 0, 0, C.ardoise, i < 4 ? 0.6 : 1)
      y += 2.7
    }
    return t
      .c(0.1, 0.18, 2.4, 0, y + 0.4, 0, C.or, 6)
      .add(new T.IcosahedronGeometry(0.35, 1), C.or, 0, y + 2, 0)
      .fin()
  },
  // l'immeuble de quartier et la barre plus haute
  () => immeuble(7.4, 5.6, 4, 9).b(2, 1.5, 1.8, -1.6, 11.4, -1, C.pierre).fin(),
  () => {
    const t = immeuble(6, 5.6, 7, 12)
    // Une citerne de bois sur ses pieds.
    t.b(1.7, 0.9, 1.7, 1.2, 17.8, -0.8, C.boisF)
    return t
      .c(1, 1, 1.7, 1.2, 18.7, -0.8, C.bois, 10)
      .c(0.05, 1.25, 0.8, 1.2, 20.4, -0.8, C.ardoise, 10)
      .fin()
  },
  // la tour en gradins, coiffée d'un pavillon
  () => {
    const t = new Tas()
    let y = 0
    for (const [w, n] of [
      [7.4, 3],
      [5.8, 3],
      [4.2, 2]
    ]) {
      const h = n * 2.1 + 0.4
      t.b(w, h, w * 0.85, 0, y, 0, C.mur)
      fenetres(t, pansDe(w, w * 0.85), y + 0.2, n, 2.1, 1.45, 0.08, 20 + w)
      t.b(w + 0.5, 0.5, w * 0.85 + 0.5, 0, y + h, 0, C.mur, undefined, 0.75)
      for (const s of [-1, 1]) massif(t, 0.8, s * w * 0.42, y + h + 0.6, w * 0.3)
      y += h + 0.4
    }
    t.b(3, 1.2, 2.6, 0, y, 0, C.bois)
    return toit(t, 2.7, 2.4, 1.9, y + 1.2).fin()
  },
  // la tour ronde à coupole
  () => {
    const t = new Tas()
      .c(3.4, 3.6, 1.4, 0, 0, 0, C.pierre, 16)
      .c(2.9, 2.9, 15, 0, 1.4, 0, C.mur, 16)
    for (let i = 0; i < 7; i += 1) {
      t.c(3.15, 3.15, 0.3, 0, 1.6 + i * 2.1, 0, C.mur, 16, undefined, 0.72)
      const tirer = hasard(50 + i)
      for (let k = -4; k <= 4; k += 1) {
        const a = k * 0.3927
        const allumee = tirer() < 0.36
        const ou: Pan = [Math.sin(a) * 2.93, Math.cos(a) * 2.93, 0, a]
        t.add(
          new T.PlaneGeometry(0.72, 1.15),
          allumee ? C.lampe : C.vitre,
          ou[0],
          2.8 + i * 2.1,
          ou[1],
          [0, a, 0],
          allumee ? ECLAT : 1
        )
      }
    }
    t.c(3.3, 3.3, 0.5, 0, 16.4, 0, C.or, 16)
    t.add(new T.SphereGeometry(2.8, 16, 6, 0, TOUR, 0, 1.57), 0x4f8f8a, 0, 16.9, 0)
    return t.c(0.08, 0.2, 2, 0, 19.5, 0, C.or, 6).fin()
  },
  // les deux tours reliées
  () => {
    const t = new Tas().b(9, 2, 5.6, 0, 0, 0, C.pierre)
    for (const [x, n] of [
      [-2.6, 8],
      [2.6, 6]
    ]) {
      const h = n * 2.1 + 0.3
      t.b(3.4, h, 4.4, x, 2, 0, C.mur)
      fenetres(t, pansDe(3.4, 4.4, x), 2.2, n, 2.1, 1.3, 0.08, 60 + n)
      t.b(3.7, 0.3, 4.7, x, 2 + h / 2, 0, C.mur, undefined, 0.72)
      toit(t, 2.5, 2.9, 1.8, 2 + h, x)
    }
    return t.b(2.4, 1.6, 2.2, 0, 9, 0, C.rouge).fin()
  }
]
export const batimentLointain = (n: number): T.BufferGeometry =>
  piece(`loin/${n}`, MODELES_LOINTAINS[n])

/* ---- Les tours des widgets, à leur taille d'origine : la scène les agrandit ---- */
/** Une tour carrée, d'un seul jet ou qui rétrécit à chaque bloc : `blocs` = largeur et nombre d'étages. */
function carree(
  t: Tas,
  c: number,
  blocs: readonly (readonly [number, number])[],
  jupes: boolean
): void {
  const pas = 2.62 / blocs.reduce((s, [, n]) => s + n, 0)
  let y = 0.55
  blocs.forEach(([w, n], b) => {
    const h = n * pas
    t.b(w, h, w, 0, y, 0, c)
    for (const x of [-1, 1])
      for (const z of [-1, 1])
        t.b(0.11, h, 0.11, x * (w / 2 - 0.02), y, z * (w / 2 - 0.02), c, undefined, 0.62)
    fenetres(t, pansDe(w * 0.88, w * 0.88), y, n, pas, 0.27, w * 0.06 + 0.02, 70 + b * 3 + n)
    for (let i = 1; i < n; i += 1)
      t.b(w + 0.05, 0.045, w + 0.05, 0, y + i * pas - 0.03, 0, c, undefined, 0.72)
    y += h
    if (jupes && b < blocs.length - 1)
      toit(t, w * 0.72, w * 0.72, 0.3, y - 0.05, 0, 0, C.ardoise, 0.55)
    else t.b(w + 0.16, 0.08, w + 0.16, 0, y - 0.04, 0, C.creme)
  })
}
/** Une tour à pans : cylindre, prisme ou fût de phare, selon ses côtés et sa largeur du haut. */
function apans(t: Tas, c: number, cotes: number, bas: number, haut: number): void {
  const [rangs, h] = [7, 2.62]
  t.c(haut, bas, h, 0, 0.55, 0, c, cotes)
  const tirer = hasard(cotes * 13)
  const larges = cotes > 8 ? 12 : cotes
  for (let r = 0; r < rangs; r += 1) {
    const y = 0.55 + ((r + 0.5) * h) / rangs
    const R = bas + ((haut - bas) * (y - 0.55)) / h
    if (r) t.c(R + 0.05, R + 0.05, 0.05, 0, y - h / rangs / 2 - 0.02, 0, C.creme, cotes)
    for (let i = 0; i < larges; i += 1) {
      // Un prisme de three tourne ses arêtes, pas ses faces, vers la vue.
      const a = ((i + 0.5) / larges) * TOUR
      if (Math.cos(a) < -0.3) continue
      const allumee = tirer() < 0.4
      const loin = R * Math.cos(cotes > 8 ? 0 : Math.PI / cotes) + 0.025
      t.add(
        new T.PlaneGeometry(((TOUR * R) / larges) * 0.56, 0.21),
        allumee ? C.lampe : C.vitre,
        Math.sin(a) * loin,
        y,
        Math.cos(a) * loin,
        [0, a, 0],
        allumee ? ECLAT : 1
      )
    }
  }
}
type Corps = (t: Tas, c: number) => void
const gradins: Corps = (t, c) =>
  carree(
    t,
    c,
    [
      [1.4, 3],
      [1.14, 3],
      [0.88, 2]
    ],
    false
  )
const pagode: Corps = (t, c) =>
  carree(
    t,
    c,
    [
      [1.3, 2],
      [1.16, 2],
      [1.02, 2],
      [0.88, 2]
    ],
    true
  )
const beffroi: Corps = (t, c) =>
  carree(
    t,
    c,
    [
      [1.22, 5],
      [1.06, 3]
    ],
    true
  )
const droite: Corps = (t, c) => carree(t, c, [[1.2, 8]], false)

/** Les tours du fond, une par widget : la couleur et l'emblème de sa tour au village. */
const TOURS_DES_WIDGETS: Readonly<
  Record<
    HomeWidgetId,
    readonly [couleur: number, corps: Corps, embleme: (t: Tas, c: number) => Tas]
  >
> = {
  conversations: [
    0x2f6db5,
    gradins,
    (t, c) => {
      t.s(0.62, 0, 4.2, 0, c, [1.15, 0.85, 0.2]).s(0.52, 0, 4.2, 0.05, C.creme, [1.15, 0.82, 0.2])
      for (const x of [-0.27, 0, 0.27]) t.s(0.08, x, 4.2, 0.16, c)
      return t
    }
  ],
  mails: [
    0xdc3a26,
    droite,
    (t, c) =>
      t
        .b(1.3, 0.92, 0.16, 0, 3.66, 0, c)
        .b(1.12, 0.74, 0.18, 0, 3.75, 0, C.creme)
        .b(0.07, 0.68, 0.2, -0.53, 4.45, 0.01, c, [0, 0, -2.18])
        .b(0.07, 0.68, 0.2, 0.53, 4.45, 0.01, c, [0, 0, 2.18])
  ],
  agenda: [
    0xf0c02c,
    beffroi,
    (t, c) =>
      t
        .t(0.56, 0.12, 0, 4.25, 0, c)
        .c(0.5, 0.5, 0.1, 0, 4.25, -0.05, C.creme, 24, [1.57, 0, 0])
        .b(0.08, 0.4, 0.05, 0, 4.22, 0.08, C.boisF)
        .b(0.08, 0.28, 0.05, 0, 4.25, 0.08, C.boisF, [0, 0, -1.9])
  ],
  jarvis: [
    0x23966a,
    (t, c) => apans(t, c, 20, 0.66, 0.6),
    (t, c) =>
      t.t(0.52, 0.15, 0, 4.2, 0, c).t(0.52, 0.07, 0, 4.2, 0.12, C.creme).s(0.16, 0, 4.2, 0, C.or)
  ],
  notifications: [
    0x7038b8,
    (t, c) => apans(t, c, 16, 0.78, 0.46),
    (t, c) =>
      t
        .c(0.3, 0.42, 0.55, 0, 3.4, 0, C.creme)
        .c(0.46, 0.46, 0.08, 0, 3.95, 0, c)
        .c(0.27, 0.27, 0.42, 0, 4.03, 0, C.lampe, 12, undefined, ECLAT)
        .c(0.02, 0.46, 0.5, 0, 4.45, 0, c)
  ],
  enregistrements: [
    0xe0588f,
    (t, c) => apans(t, c, 8, 0.74, 0.6),
    (t, c) =>
      t
        .t(0.46, 0.07, 0, 4.12, 0, c)
        .s(0.3, 0, 4.34, 0, C.creme, [1, 1.6, 1])
        .b(0.62, 0.07, 0.62, 0, 4.24, 0, c)
  ],
  routines: [
    0xe8742a,
    pagode,
    (t, c) =>
      t
        .b(0.13, 1.1, 0.13, -0.4, 3.3, 0, c)
        .b(0.13, 1.1, 0.13, 0.4, 3.3, 0, c)
        .b(1.15, 0.12, 0.14, 0, 3.98, 0, c)
        .b(1.5, 0.17, 0.22, 0, 4.36, 0, c)
        .b(1.6, 0.07, 0.28, 0, 4.53, 0, 0x566273)
  ]
}
/** De gauche à droite, dans l'ordre des tours du village. */
export const WIDGETS_DES_TOURS = Object.keys(TOURS_DES_WIDGETS) as HomeWidgetId[]
/** Où commence l'emblème d'une tour, dans sa taille d'origine. */
export const EMBLEME = 3.4
export const tourDuWidget = (id: HomeWidgetId): T.BufferGeometry =>
  piece(`tour/${id}`, () => {
    const [c, corps, embleme] = TOURS_DES_WIDGETS[id]
    // Le parvis, puis l'entrée : un socle de pierre, un hall éclairé, son auvent d'ardoise.
    const t = new Tas()
      .b(2.05, 0.42, 2.05, 0, -0.42, 0, 0xb3a896)
      .b(1.8, 0.16, 1.8, 0, 0, 0, 0xcdc2ae)
      .b(1.6, 0.4, 1.6, 0, 0.16, 0, C.boisF)
    fenetres(t, pansDe(1.6, 1.6), 0.2, 1, 0.3, 0.3, 0.02, 90)
    toit(t, 1.02, 1.02, 0.34, 0.48, 0, 0, C.ardoise, 0.42)
    corps(t, c)
    // La terrasse du haut, son garde-corps, et le mât qui porte l'emblème.
    t.b(1.16, 0.09, 1.16, 0, 3.15, 0, C.creme).b(1.22, 0.05, 1.22, 0, 3.24, 0, C.or)
    t.b(0.62, 0.2, 0.62, 0, 3.24, 0, c, undefined, 0.8).b(
      0.16,
      0.5,
      0.16,
      0,
      3.3,
      0,
      c,
      undefined,
      0.8
    )
    return embleme(t, c).fin()
  })

/* ---- Où tout se pose ---- */
export const RAYON_DES_TOURS = 250
export const TAILLE_DE_TOUR = 5.5
/** Le dessus de la côte bâtie : les bâtiments s'y enfoncent, jamais au ras. */
export const SOL_DE_LA_COTE = MER + 3
/** Les sept widgets, six fois : où que tourne la vue, chacun a sa tour devant. */
const COURONNES = 6
const PAS_DES_TOURS = TOUR / (COURONNES * WIDGETS_DES_TOURS.length)

export const toursDesWidgets = (): { widget: HomeWidgetId; angle: number }[] =>
  WIDGETS_DES_TOURS.flatMap((widget, i) =>
    Array.from({ length: COURONNES }, (_, k) => ({
      widget,
      angle: (i - (WIDGETS_DES_TOURS.length - 1) / 2 + k * WIDGETS_DES_TOURS.length) * PAS_DES_TOURS
    }))
  )

export interface BatimentLointain {
  modele: number
  rangee: number
  angle: number
  x: number
  y: number
  z: number
  echelle: number
  couleur: number
}
const FACADES = [0xf2e3c6, 0xe9c9a0, 0xd98f6c, 0xb9cfd8, 0xf4efe6, 0xc4b5d6, 0xa9c7b0, 0xe6b3a8]
/** De l'eau vers les terres : les maisons, les immeubles, puis les plus hauts. */
const RANGEES = [
  { rayon: 262, modeles: [0, 1, 0, 1, 2], vide: 0.16, air: 1.2 },
  { rayon: 275, modeles: [3, 1, 3, 2, 7], vide: 0.1, air: 1.6 },
  { rayon: 292, modeles: [4, 5, 6, 7, 4, 5], vide: 0.06, air: 2.2 }
] as const

/** La ville, toujours la même : chaque rangée fait le tour de la baie sans que rien ne s'y chevauche. */
export function implanter(): BatimentLointain[] {
  const tirer = hasard(23)
  return RANGEES.flatMap(({ rayon, modeles, vide, air }, rangee) => {
    const bati: BatimentLointain[] = []
    for (let s = 0; s < TOUR * rayon - 11;) {
      const echelle = 0.86 + tirer() * 0.34
      const large = (n: number): number =>
        (batimentLointain(n).boundingBox as T.Box3).max.x * 2 * echelle
      let modele: number = modeles[Math.floor(tirer() * modeles.length)]
      const angle = (s + large(modele) / 2) / rayon
      // Derrière une tour de widget, rien de haut : son emblème se détache sur le ciel.
      const ecart = Math.abs(angle / PAS_DES_TOURS - Math.round(angle / PAS_DES_TOURS))
      if (ecart * PAS_DES_TOURS * RAYON_DES_TOURS < 12) modele = rangee === 2 ? 3 : 1
      const place = large(modele) + air
      const a = (s + place / 2) / rayon
      s += place
      if (tirer() < vide) continue
      const r = rayon + (tirer() - 0.5) * 3
      bati.push({
        modele,
        rangee,
        angle: a,
        x: Math.sin(a) * r,
        y: SOL_DE_LA_COTE - 0.4,
        z: -Math.cos(a) * r,
        echelle,
        couleur:
          tirer() < 0.16
            ? new T.Color(VIVES[Math.floor(tirer() * VIVES.length)])
                .lerp(new T.Color(C.creme), 0.35)
                .getHex()
            : FACADES[Math.floor(tirer() * FACADES.length)]
      })
    }
    return bati
  })
}

/* ---- La matière du fond ---- */
const COULEUR_DU_MUR = `#ifdef USE_INSTANCING_COLOR
vColor=vec4(color,1.);if(color.r==color.g&&color.g==color.b)vColor.rgb*=instanceColor.rgb;
#else
#include <color_vertex>
#endif`
/**
 * L'air bleuit le pied des bâtiments et ceux du fond, et laisse les sommets nets. `allumee` : la tour dont
 * le widget est dehors perce la brume, ses fenêtres en or.
 */
export const matLointain = (allumee = false): T.MeshLambertMaterial =>
  modifier(
    new T.MeshLambertMaterial({ vertexColors: true }),
    allumee ? 'lointain-allume' : 'lointain',
    { uAir: { value: new T.Color(PALETTE.horizon) } },
    {
      common: '#include <common>\nvarying vec3 vLoin;',
      color_vertex: COULEUR_DU_MUR,
      begin_vertex: `#include <begin_vertex>
{vec4 q=vec4(transformed,1.);
#ifdef USE_INSTANCING
q=instanceMatrix*q;
#endif
vLoin=(modelMatrix*q).xyz;}`
    },
    {
      common: '#include <common>\nvarying vec3 vLoin;uniform vec3 uAir;',
      emissivemap_fragment: `totalEmissiveRadiance+=step(1.01,vColor.r)*vec3(1.,.72,.34)*${allumee ? '1.3' : '.4'}${allumee ? '+diffuseColor.rgb*.45' : ''};`,
      opaque_fragment: `#include <opaque_fragment>
{float bas=smoothstep(16.,-1.,vLoin.y),fond=smoothstep(252.,300.,length(vLoin.xz));
gl_FragColor.rgb=mix(gl_FragColor.rgb,uAir,${allumee ? '.05' : '.12+.2*bas+.26*fond'});}`
    }
  )

/** Une des tours du fond : son pied, sa hauteur, sa demi-largeur. */
export interface TourLointaine {
  widget: HomeWidgetId
  pied: T.Vector3
  haut: number
  demi: number
}
export interface Lointain {
  tours: readonly TourLointaine[]
  /** Les tours dont le widget est dehors. */
  allumerTours(sorties: ReadonlySet<HomeWidgetId>): void
}

const SECTEURS = 8
/** Un bouquet d'arbres, réduit à ses masses. */
const bosquet = (): T.BufferGeometry =>
  piece('loin/bosquet', () => {
    const t = new Tas()
    for (const [x, y, z, r] of [
      [0, 1.5, 0, 1.7],
      [1.7, 1, 0.3, 1.2],
      [-1.6, 1.1, 0.2, 1.3],
      [0.5, 2.5, -0.2, 1.1]
    ])
      t.add(new T.IcosahedronGeometry(r, 1), C.mur, x, y, z, undefined, 0.8 + y * 0.12)
    return t.fin()
  })

/** La côte, sa ville et ses tours de widgets. */
export function creerLointain(groupe: T.Group, boites: Boite[], m: Matieres): Lointain {
  const poser = <E>(
    g: T.BufferGeometry,
    liste: readonly E[],
    placer: Parameters<typeof semer<E>>[4]
  ): T.InstancedMesh | null => {
    const rangee = semer(groupe, g, m.lointain, liste, placer)
    // Hors de portée du soleil du village : ni ombre portée, ni ombre reçue.
    if (rangee) rangee.castShadow = rangee.receiveShadow = false
    return rangee
  }

  const brume = new T.Color(PALETTE.horizon)
  // Le quai de pierre, la bande de jardins, puis les terres.
  for (let i = 0; i < 90; i += 1) {
    const a = (i / 90) * TOUR
    for (const [r, c, h, p] of [
      [243, 0xe6d3a6, 0.9, 14],
      [252.4, 0xb3a896, 2.3, 14],
      [285.5, 0x79a65a, SOL_DE_LA_COTE - MER, 60]
    ] as const)
      boites.push([
        Math.sin(a) * r,
        MER,
        -Math.cos(a) * r,
        // Deux morceaux voisins se touchent au bord le plus éloigné, sans jour entre eux.
        2 * (r + p / 2) * Math.tan(TOUR / 180) + 0.1,
        h,
        p,
        new T.Color(c).lerp(brume, 0.22),
        0,
        -a
      ])
  }

  /** Par secteurs : la carte graphique ne reçoit que ceux qui sont devant. */
  const semerAutour = <E extends { angle: number }>(
    g: T.BufferGeometry,
    liste: readonly E[],
    placer: Parameters<typeof semer<E>>[4]
  ): void => {
    for (let k = 0; k < SECTEURS; k += 1) {
      const siens = liste.filter((e) => Math.floor((e.angle / TOUR) * SECTEURS) === k)
      const rangee = poser(g, siens, placer)
      if (rangee) rangee.frustumCulled = true
    }
  }

  const batiments = implanter()
  MODELES_LOINTAINS.forEach((_, n) =>
    semerAutour(
      batimentLointain(n),
      batiments.filter((b) => b.modele === n),
      (o, b) => {
        o.position.set(b.x, b.y, b.z)
        o.rotation.y = -b.angle
        o.scale.setScalar(b.echelle)
        return b.couleur
      }
    )
  )
  const tirer = hasard(77)
  const arbres = Array.from({ length: 170 }, () => ({ angle: tirer() * TOUR }))
  semerAutour(bosquet(), arbres, (o, { angle: a }) => {
    const r = 256.5 + tirer() * 1.4
    o.position.set(Math.sin(a) * r, SOL_DE_LA_COTE - 0.6, -Math.cos(a) * r)
    o.rotation.y = tirer() * TOUR
    o.scale.setScalar(0.7 + tirer() * 0.5)
    return tirer() < 0.25 ? 0xf2a9c4 : [0x4d9a34, 0x68ad3d, 0x3f8743][Math.floor(tirer() * 3)]
  })

  const tours: TourLointaine[] = []
  const pieces = new Map<HomeWidgetId, T.InstancedMesh>()
  const places = toursDesWidgets()
  WIDGETS_DES_TOURS.forEach((widget, i) => {
    const forme = tourDuWidget(widget)
    const etirement = TAILLE_DE_TOUR + (i % 3) * 0.9
    const siennes = places.filter((t) => t.widget === widget)
    const rangee = poser(forme, siennes, (o, { angle }) => {
      o.position.set(
        Math.sin(angle) * RAYON_DES_TOURS,
        MER + 2.4,
        -Math.cos(angle) * RAYON_DES_TOURS
      )
      o.rotation.y = -angle
      o.scale.set(TAILLE_DE_TOUR, etirement, TAILLE_DE_TOUR)
      tours.push({
        widget,
        pied: o.position.clone(),
        haut: (forme.boundingBox as T.Box3).max.y * etirement,
        demi: 0.9 * TAILLE_DE_TOUR
      })
    })
    if (rangee) pieces.set(widget, rangee)
  })
  return {
    tours,
    allumerTours(sorties) {
      for (const [widget, rangee] of pieces)
        rangee.material = sorties.has(widget) ? m.lointainAllume : m.lointain
    }
  }
}
