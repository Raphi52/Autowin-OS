/**
 * LE PAYSAGE — la falaise de la ville, les îles des autres projets, les cerisiers, les ponts, la mer.
 *
 * Une seule fonction dit la hauteur du sol partout : la terre, les arbres et le rivage de la mer la
 * lisent, donc rien ne flotte et rien ne s'enfonce.
 */
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  DataUtils,
  DoubleSide,
  Group,
  HalfFloatType,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  RedFormat,
  ShaderMaterial,
  Vector3,
  type Data3DTexture,
  type Object3D
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  cubeDeFacade,
  matiereDeFacade,
  matiereDeToit,
  toitArdoise,
  type QuartierPose
} from './ville-batiments'
import type { Rivage } from './ville-image'
import {
  COUCHE_SANS_REFLET,
  hasard,
  mat,
  MER,
  modifier,
  PALETTE,
  semer,
  vecteur,
  type Temps
} from './ville-monde'

export interface VilleVoisine {
  cle: string
  /** Combien de fichiers : la taille de son île. */
  fichiers: number
}

export interface Ile {
  cle: string
  centre: Vector3
  rayon: number
  hauteur: number
}

export const ILES_MAX = 8
const PLAGE = MER + 0.8
const GRADIN = 0.5

/* ---- Le hasard du relief ---- */
const tirage = (x: number, y: number): number => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return s - Math.floor(s)
}
const bruit = (x: number, y: number): number => {
  const i = Math.floor(x)
  const j = Math.floor(y)
  const a = (x - i) ** 2 * (3 - 2 * (x - i))
  const b = (y - j) ** 2 * (3 - 2 * (y - j))
  return (
    (tirage(i, j) * (1 - a) + tirage(i + 1, j) * a) * (1 - b) +
    (tirage(i, j + 1) * (1 - a) + tirage(i + 1, j + 1) * a) * b
  )
}
const pli = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** La terre peinte : herbe unie sur le plat, roche douce dans la pente, sable au bord de l'eau. */
function matiereDeTerre(volume: Data3DTexture): MeshLambertMaterial {
  const teinte = (hexa: number): { value: Color } => ({ value: new Color(hexa) })
  return modifier(
    new MeshLambertMaterial(),
    'terre',
    {
      uVolume: { value: volume },
      h1: teinte(PALETTE.herbe[0]),
      h2: teinte(PALETTE.herbe[1]),
      r1: teinte(PALETTE.roche[0]),
      r2: teinte(PALETTE.roche[1]),
      sable: teinte(PALETTE.sable)
    },
    {
      common: '#include <common>\nvarying vec3 vQ,vG;',
      begin_vertex: '#include <begin_vertex>\nvQ=position;vG=normal;'
    },
    {
      common: `#include <common>
varying vec3 vQ,vG;uniform vec3 h1,h2,r1,r2,sable;uniform highp sampler3D uVolume;
float n3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return textureLod(uVolume,(i+f+.5)/32.,0.).r;}`,
      color_fragment: `{ float plat=smoothstep(.55,.85,normalize(vG).y);
 vec3 roche=mix(r2,r1,smoothstep(.15,.85,n3(vec3(vQ.x*.3,vQ.y*1.3,vQ.z*.3))*.6+n3(vQ*.7)*.4)), herbe=mix(h2,h1,smoothstep(.15,.85,n3(vQ*.55)));
 float y=vQ.y-(${MER.toFixed(2)}); vec3 c=mix(sable,mix(roche,herbe,plat),smoothstep(.16,.5,y)); diffuseColor.rgb=mix(c*vec3(.82,.84,.82),c,smoothstep(.0,.16,y)); }`
    }
  )
}

/** Un feuillage en boules lisses, plus clair en haut, qui penche à peine dans le vent. */
function feuillage(boules: readonly (readonly number[])[]): BufferGeometry {
  const pieces = boules.map(([x, y, z, r, aplati = 1]) =>
    new IcosahedronGeometry(r * 1.18, 3).scale(1, aplati, 1).translate(x, y, z)
  )
  const g = mergeGeometries(pieces)
  for (const p of pieces) p.dispose()
  return g
}
const matiereDeFeuille = (temps: Temps): MeshLambertMaterial =>
  modifier(
    new MeshLambertMaterial({ emissive: 0xffffff }),
    'feuillage',
    temps,
    {
      common: '#include <common>\nvarying float vK;uniform float uTemps;',
      begin_vertex: `#include <begin_vertex>
vK=clamp((position.y-.35)/1.15,0.,1.)+normal.y*.22; transformed.x+=sin(uTemps*1.1+instanceMatrix[3].x*.8+instanceMatrix[3].z)*.03*position.y;`
    },
    {
      common: '#include <common>\nvarying float vK;',
      color_fragment:
        '#include <color_fragment>\ndiffuseColor.rgb*=mix(vec3(.72,.7,.82),vec3(1.1,1.07,1.),smoothstep(-.1,1.,vK));',
      emissivemap_fragment: 'totalEmissiveRadiance=diffuseColor.rgb*.2;'
    }
  )

/** Les pétales que le vent emporte. */
function petales(temps: Temps, centre: Vector3, demi: number): Mesh {
  const n = 130
  const tirer = hasard(77)
  const petale = new PlaneGeometry(1, 0.62)
  const g = new InstancedBufferGeometry()
  g.index = petale.index
  g.setAttribute('position', petale.attributes.position)
  g.setAttribute('o', new InstancedBufferAttribute(Float32Array.from({ length: n * 4 }, tirer), 4))
  g.instanceCount = n
  const large = (demi * 5).toFixed(1)
  const vol = new Mesh(
    g,
    new ShaderMaterial({
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      uniforms: { ...temps, c: { value: new Color(PALETTE.petale) } },
      vertexShader: `attribute vec4 o;uniform float uTemps;varying vec2 q;void main(){ q=position.xy*2.; float t=uTemps*(.3+o.w*.35);
 vec3 p=vec3(mod(o.x*${large}+t*1.5,${large})-${(demi * 2.5).toFixed(1)}+${centre.x.toFixed(1)},mod(o.y*15.-t*.75,15.)-1.,(o.z-.55)*26.+${centre.z.toFixed(1)}); p.y+=sin(t*2.3+o.x*30.)*.35;
 vec4 m=viewMatrix*vec4(p,1.); float a=t*2.4+o.x*40.; vec2 k=position.xy*vec2(.23+.1*o.w); k.y*=abs(sin(a*.7))*.8+.2; m.xy+=mat2(cos(a),sin(a),-sin(a),cos(a))*k; gl_Position=projectionMatrix*m; }`,
      fragmentShader:
        'varying vec2 q;uniform vec3 c;void main(){float a=smoothstep(1.,.7,length(q*vec2(1.,1.6)));if(a<.02)discard;gl_FragColor=vec4(c,a*.9);}'
    })
  )
  vol.frustumCulled = false
  vol.renderOrder = 4
  vol.layers.set(COUCHE_SANS_REFLET)
  return vol
}

/** Un nuage de l'Accueil : dessus blanc, dessous à la couleur de la demande qu'il porte. */
const BOUFFEES = [
  [0, 0, 0, 0.62],
  [0.62, -0.06, 0.1, 0.5],
  [-0.62, -0.05, 0.08, 0.52],
  [0.3, 0.14, 0.3, 0.44],
  [-0.3, 0.12, 0.32, 0.45],
  [1.12, -0.16, 0, 0.34],
  [-1.14, -0.16, 0, 0.35],
  [0.05, -0.12, 0.5, 0.42],
  [0.7, -0.14, 0.4, 0.34],
  [-0.72, -0.14, 0.4, 0.34]
] as const
export function creerNuages(n: number): InstancedMesh {
  const pieces = BOUFFEES.map(([x, y, z, r]) => new IcosahedronGeometry(r, 5).translate(x, y, z))
  const nuages = new InstancedMesh(
    mergeGeometries(pieces),
    modifier(
      new MeshBasicMaterial({ fog: false }),
      'nuage',
      {},
      {
        common: '#include <common>\nvarying vec3 vN2,vP2;',
        begin_vertex: '#include <begin_vertex>\nvN2=normal;vP2=position;'
      },
      {
        common: '#include <common>\nvarying vec3 vN2,vP2;',
        color_fragment: `#include <color_fragment>
{ vec3 n=normalize(vN2), k=diffuseColor.rgb; float t=n.y*.6-n.x*.28+n.z*.14+vP2.y*.6; vec3 c=mix(k*.75,k,smoothstep(-.75,-.35,t)); c=mix(c,mix(k,vec3(1.),.6),smoothstep(-.4,.05,t)); diffuseColor.rgb=mix(c,vec3(1.,.995,.98),smoothstep(-.05,.38,t)); }`
      }
    ),
    n
  )
  for (const p of pieces) p.dispose()
  nuages.setColorAt(0, new Color())
  nuages.frustumCulled = false
  nuages.count = 0
  return nuages
}

export class Paysage {
  readonly groupe = new Group()
  readonly iles: Ile[]
  readonly rivage: Rivage
  readonly centre: number
  readonly demi: number
  readonly devant: number
  readonly sommet: number

  constructor(
    quartiers: readonly QuartierPose[],
    bosquets: readonly [Vector3, number][],
    voisines: readonly VilleVoisine[],
    temps: Temps,
    volume: Data3DTexture
  ) {
    const g = this.groupe
    const tirer = hasard(11)
    const X0 = Math.min(...quartiers.map((q) => q.x - q.l / 2))
    const X1 = Math.max(...quartiers.map((q) => q.x + q.l / 2))
    const Z0 = Math.min(...quartiers.map((q) => q.z - q.p / 2))
    const Z1 = Math.max(...quartiers.map((q) => q.z + q.p / 2))
    const demi = (this.demi = Math.max(8, (X1 - X0) / 2))
    const cx = (this.centre = (X0 + X1) / 2)
    const haut = (this.sommet = Math.max(...quartiers.map((q) => q.y)) + 3)
    this.devant = Z1

    this.iles = voisines
      .slice(0, ILES_MAX)
      .map(({ cle, fichiers }) => ({ cle, r: Math.min(4.6, 2 + Math.sqrt(fichiers) * 0.125) }))
      .sort((a, b) => a.r - b.r)
      .map(({ cle, r }, k) => {
        const s = k % 2 ? 1 : -1
        const j = k >> 1
        const x = cx + s * (demi + r + [2.2, 8.4, 3.2, 15][j] + tirer())
        const z = Z1 - [0.5, 9, 21, 31][j] - (s > 0 ? 2.4 : 0)
        return { cle, rayon: r, hauteur: 2.4 + r * 0.75, centre: vecteur(x, MER, z) }
      })
    const { iles } = this

    /* ---- Le relief ---- */
    const pics = [
      [-0.46, 4.4, 3.4],
      [0.17, 7.4, 4.6],
      [0.6, 4, 3.4],
      [-0.9, 2, 2.6],
      [1, 1.4, 2.4]
    ].map(([u, h, e], i) => ({
      x: cx + u * demi * 0.8,
      z: Z0 - 3.4 - (i % 2) * 1.6,
      y: (haut - 3) * (1 - Math.abs(u) * 0.35) + h,
      e
    }))
    const sol = (x: number, z: number): number => {
      const n = bruit(x * 0.5 + 3, z * 0.5) * 0.7 + bruit(x * 1.05 + 5, z * 1.05) * 0.3 - 0.5
      const dx = Math.max(X0 - 0.6 - x, x - X1 - 0.6, 0)
      const dz = Math.max(Z0 - 6 - z, z - Z1 - 0.5, 0)
      const d = Math.hypot(dx, dz) + n * 2.4 - 0.2
      let h = MER + 0.5 - d * (d < 0 ? 0.12 : 0.42)
      for (const q of quartiers) {
        const ex = Math.abs(x - q.x) - q.l / 2 - 0.3
        const ez = Math.max(z - q.z - q.p / 2 + 0.5, (q.z - z - q.p / 2 - 1.2) * 0.4)
        const bord = Math.max(ex, ez) > -0.2 ? n * 1.2 : 0
        const dehors = Math.max(0, Math.hypot(Math.max(ex, 0), Math.max(ez, 0)) + bord)
        h = Math.max(h, q.y - 0.4 - dehors * 4.4)
      }
      for (const p of pics) {
        const r = Math.hypot(x - p.x, (z - p.z) * 1.15)
        const pente = Math.max(0, r - 0.5) * (2.1 - p.e * 0.12)
        h = Math.max(h, p.y - pente - Math.abs(n) * 2.6 * Math.min(1, r))
      }
      for (const { centre, rayon } of iles) {
        const X = x - centre.x
        const Z = z - centre.z
        const r = Math.hypot(X, Z)
        if (r > rayon * 1.2 + 14) continue
        const u = r / rayon
        const bord = r - rayon * 1.06 + n * 1.5
        let y = PLAGE + GRADIN * (pli(0.84, 0.76, u) + pli(0.5, 0.42, u))
        if (bord > 0) y = Math.max(y - bord * 2.8, MER + 0.26 - Math.max(0, bord - 0.25) * 0.42)
        const mont = Math.hypot(X - rayon * 0.25, Z + rayon * 0.72)
        h = Math.max(h, y, PLAGE + rayon * 0.95 - mont * 1.75 - Math.abs(n) * 2)
      }
      return h
    }

    const terre = matiereDeTerre(volume)
    const terrain = (x0: number, x1: number, z0: number, z1: number, pas: number): void => {
      const G = new PlaneGeometry(
        x1 - x0,
        z1 - z0,
        Math.ceil((x1 - x0) / pas),
        Math.ceil((z1 - z0) / pas)
      )
        .rotateX(-Math.PI / 2)
        .translate((x0 + x1) / 2, 0, (z0 + z1) / 2)
      const p = G.attributes.position
      for (let i = 0; i < p.count; i += 1) p.setY(i, sol(p.getX(i), p.getZ(i)))
      const faces = G.index?.array ?? []
      const seches: number[] = []
      for (let i = 0; i < faces.length; i += 3) {
        const trio = [faces[i], faces[i + 1], faces[i + 2]]
        if (trio.some((s) => p.getY(s) > MER - 0.5)) seches.push(...trio)
      }
      G.setIndex(seches)
      G.computeVertexNormals()
      const m = new Mesh(G, terre)
      m.castShadow = m.receiveShadow = true
      g.add(m)
    }
    terrain(X0 - 3, X1 + 3, Z0 - 10, Z1 + 3, 0.19)
    for (const { centre: c, rayon: r } of iles)
      terrain(c.x - r * 1.1 - 2, c.x + r * 1.1 + 2, c.z - r * 1.1 - 2.2, c.z + r * 1.1 + 2, 0.22)

    /* ---- Le rivage, lu par la mer ---- */
    const xa = Math.min(...iles.map((v) => v.centre.x - v.rayon), X0) - 14
    const xb = Math.max(...iles.map((v) => v.centre.x + v.rayon), X1) + 14
    const za = Math.min(...iles.map((v) => v.centre.z - v.rayon), Z0 - 6) - 12
    const zb = Z1 + 18
    const NX = 320
    const NZ = 240
    const fonds = new Uint16Array(NX * NZ)
    for (let j = 0; j < NZ; j += 1)
      for (let i = 0; i < NX; i += 1) {
        const x = xa + ((i + 0.5) / NX) * (xb - xa)
        const z = za + ((j + 0.5) / NZ) * (zb - za)
        const fond = Math.max(-0.2, Math.min(1, (MER - sol(x, z)) / 9))
        fonds[j * NX + i] = DataUtils.toHalfFloat(fond)
      }
    const profondeur = new DataTexture(fonds, NX, NZ, RedFormat, HalfFloatType)
    profondeur.minFilter = profondeur.magFilter = LinearFilter
    profondeur.needsUpdate = true
    this.rivage = { profondeur, zone: [(xa + xb) / 2, (za + zb) / 2, xb - xa, zb - za] }

    /* ---- Les maisons des îles : serrées et hautes au centre, basses au bord ---- */
    const cerisiers: Arbre[] = []
    const feuillus: Arbre[] = []
    const pins: Arbre[] = []
    const planter = (x: number, z: number, taille: number): void => {
      const t = tirer()
      const arbre: Arbre = [vecteur(x, sol(x, z) - 0.06, z), taille, tirer()]
      ;(t < 0.84 ? cerisiers : t < 0.94 ? feuillus : pins).push(arbre)
    }
    const murs: Mur[] = []
    const toits: Toit[] = []
    iles.forEach(({ centre: c, rayon: r }, k) => {
      const n = Math.round(8 + r * r * 2)
      const poses: [number, number][] = []
      for (let i = 0; i < n * 3 && poses.length < n; i += 1) {
        const q = Math.sqrt((i + 0.5) / (n * 1.25))
        if (q > 0.96) break
        const angle = i * 2.39996 + k
        const x = Math.cos(angle) * q * r + (tirer() - 0.5) * 0.25
        const z = Math.sin(angle) * q * r + (tirer() - 0.5) * 0.25
        let y = PLAGE + (q < 0.44 ? 2 : q < 0.78 ? 1 : 0) * GRADIN - 0.05
        if (sol(c.x + x, c.z + z) > y + 0.35) continue
        if (poses.some(([a, b]) => Math.hypot(a - x, b - z) < 0.98)) continue
        poses.push([x, z])
        const etages = Math.max(1, Math.min(4, Math.round((1 - q) * 2.6 + tirer() * 1.4)))
        const large = 0.66 + tirer() * 0.22
        const tour = Math.round(tirer() * 3) * 0.12 + k * 0.4
        const ardoise = PALETTE.toits[(k + (tirer() < 0.25 ? 1 : 0)) % 4]
        for (let e = 0; e < etages; e += 1) {
          const l = large * (1 - e * 0.1)
          const h = 0.46 + tirer() * 0.1
          murs.push({ p: vecteur(c.x + x, y, c.z + z), l, h, tour, e })
          y += h
          const p = vecteur(c.x + x, y - 0.03, c.z + z)
          toits.push({ p, l, tour, dernier: e === etages - 1, ardoise })
        }
      }
      for (let i = 0; i < r * 9; i += 1) {
        const angle = tirer() * Math.PI * 2
        const d = r * (0.9 + tirer() * 0.2)
        const x = c.x + Math.cos(angle) * d
        const z = c.z + Math.sin(angle) * d
        if (sol(x, z) > MER + 0.4) planter(x, z, 0.55 + tirer() * 0.5)
      }
      for (let i = 0; i < r * 8; i += 1) {
        const x = c.x + r * 0.25 + (tirer() - 0.5) * r * 1.3
        const z = c.z - r * 0.72 + (tirer() - 0.5) * r * 1.1
        if (sol(x, z) > PLAGE + 0.4) planter(x, z, 0.5 + tirer() * 0.45)
      }
    })

    /* ---- La forêt de la montagne, derrière et autour de la ville ---- */
    const libre = (x: number, z: number): boolean =>
      quartiers.every(
        (q) => Math.abs(x - q.x) > q.l / 2 + 0.25 || Math.abs(z - q.z) > q.p / 2 + 0.3
      )
    const foret: [number, number][] = []
    for (let i = 0; i < 1500 && foret.length < 300; i += 1) {
      const x = X0 - 1.6 + tirer() * (X1 - X0 + 3.2)
      const z = Z0 - 7.5 + tirer() * (Z1 - Z0 + 8.6)
      const h = sol(x, z)
      if (h < MER + 0.5 || !libre(x, z)) continue
      if (pics.some((p) => Math.hypot(x - p.x, z - p.z) < 0.9)) continue
      if (Math.hypot(sol(x + 0.25, z) - h, sol(x, z + 0.25) - h) / 0.25 > 2.4) continue
      if (foret.some(([a, b]) => Math.hypot(a - x, b - z) < 0.5)) continue
      foret.push([x, z])
      planter(x, z, 0.7 + tirer() * 0.75)
    }
    for (const [v, e] of bosquets)
      (tirer() < 0.45 ? cerisiers : feuillus).push([v, e * 1.05, tirer()])

    /* ---- Les ponts d'une île à l'autre ---- */
    const pieces: Piece[] = []
    const pont = (A: Vector3, B: Vector3, l = 1): void => {
      const D = B.clone().sub(A)
      const n = Math.ceil(D.length() / 0.2)
      const tour = Math.atan2(D.x, D.z)
      const fleche = Math.min(1.3, D.length() * 0.15)
      const cote = (w: Vector3, s: number, y: number): Vector3 =>
        w.clone().add(vecteur((Math.cos(tour) * s * l) / 2, y, (-Math.sin(tour) * s * l) / 2))
      for (let i = 0; i <= n; i += 1) {
        const w = A.clone().lerp(B, i / n)
        w.y += Math.sin((i / n) * Math.PI) * fleche
        pieces.push([w, l, 0.07, 0.2, tour, 0xd9a566])
        for (const s of [-1, 1]) {
          pieces.push([cote(w, s, 0.44), 0.06, 0.06, 0.23, tour, 0xdb4f3e])
          if (i % 4 === 0) {
            pieces.push([cote(w, s, 0.26), 0.085, 0.56, 0.085, tour, 0xc23a2d])
            pieces.push([cote(w, s, 0.56), 0.13, 0.06, 0.13, tour, 0x3b3c4e])
          }
          if (i > 2 && i < n - 2 && i % 9 === 4)
            pieces.push([cote(w, s * 0.8, -0.8 - w.y / 2), 0.11, w.y + 1.5, 0.11, tour, 0x9a3a2c])
        }
      }
    }
    const quai = (v: Ile, vers: Vector3): Vector3 => {
      const d = vecteur(vers.x - v.centre.x, 0, vers.z - v.centre.z).normalize()
      return v.centre
        .clone()
        .setY(PLAGE + 0.06)
        .addScaledVector(d, v.rayon * 0.99)
    }
    for (const s of [0, 1]) {
      const rangee = iles.filter((_, k) => k % 2 === s)
      if (rangee[0]) {
        const depart = vecteur(s ? X1 - 0.2 : X0 + 0.2, 0.75, Z1 - 1.6)
        pont(depart, quai(rangee[0], depart))
      }
      rangee
        .slice(1)
        .forEach((v, i) => pont(quai(rangee[i], v.centre), quai(v, rangee[i].centre), 0.9))
    }

    /* ---- Tout poser ---- */
    if (murs.length) {
      const cube = cubeDeFacade(murs.length)
      murs.forEach(({ l, h, e }, i) => {
        const taille = cube.getAttribute('aTaille') as InstancedBufferAttribute
        const etage = cube.getAttribute('aEtage') as InstancedBufferAttribute
        taille.setXYZW(i, l, h, l, ((i * 37) % 97) / 97)
        etage.setXYZW(i, 0, h, h, e)
      })
      semer(
        g,
        cube,
        matiereDeFacade(temps),
        murs,
        (o, { p, l, h, tour }) => {
          o.position.copy(p)
          o.rotation.y = tour
          o.scale.set(l, h, l)
        },
        0.009
      )
      semer(
        g,
        toitArdoise(),
        matiereDeToit(),
        toits,
        (o, { p, l, tour, dernier, ardoise }) => {
          o.position.copy(p)
          o.rotation.y = tour
          o.scale.set(l * 1.24, dernier ? 0.62 : 0.24, l * 1.24)
          return ardoise
        },
        0.009
      )
    }
    const dresser = (o: Object3D, [v, e, t]: Arbre): void => {
      o.position.copy(v)
      o.rotation.y = t * 6
      o.scale.setScalar(e * 1.15)
    }
    const choisir = (nuances: readonly number[], t: number): number =>
      nuances[Math.floor(t * nuances.length)]
    const feuille = matiereDeFeuille(temps)
    semer(
      g,
      feuillage([
        [0, 0.95, 0, 0.42, 0.8],
        [0.46, 0.86, 0.1, 0.34, 0.75],
        [-0.46, 0.9, 0.04, 0.35, 0.75],
        [0.1, 0.8, 0.42, 0.32, 0.7],
        [-0.15, 0.84, -0.4, 0.32, 0.7],
        [0.1, 1.2, -0.05, 0.3, 0.8]
      ]),
      feuille,
      cerisiers,
      (o, arbre) => {
        dresser(o, arbre)
        return choisir(PALETTE.fleurs, arbre[2])
      }
    )
    semer(
      g,
      feuillage([
        [0, 0.92, 0, 0.42],
        [0.34, 0.76, 0.1, 0.32],
        [-0.33, 0.8, 0.05, 0.33],
        [0.05, 0.7, 0.34, 0.3],
        [0.02, 1.24, -0.05, 0.3]
      ]),
      feuille,
      feuillus,
      (o, arbre) => {
        dresser(o, arbre)
        return choisir(PALETTE.arbres, arbre[2])
      }
    )
    semer(
      g,
      feuillage([
        [0, 0.5, 0, 0.48, 0.42],
        [0.1, 0.86, 0.03, 0.4, 0.42],
        [-0.06, 1.2, 0, 0.31, 0.45],
        [0.03, 1.5, 0, 0.2, 0.6]
      ]),
      feuille,
      pins,
      (o, arbre) => {
        dresser(o, arbre)
        return PALETTE.pins
      }
    )
    semer(
      g,
      new CylinderGeometry(0.045, 0.1, 0.9, 8).translate(0, 0.42, 0),
      mat(0x7a5038),
      [...cerisiers, ...feuillus, ...pins],
      dresser
    )
    semer(
      g,
      new BoxGeometry(1, 1, 1),
      mat(),
      pieces,
      (o, [v, l, h, p, tour, teinte]) => {
        o.position.copy(v)
        o.rotation.y = tour
        o.scale.set(l, h, p)
        return teinte
      },
      0.007
    )
    this.voiliers(sol)
    g.add(petales(temps, vecteur(cx, 0, Z1), demi))
  }

  private voiliers(sol: (x: number, z: number) => number): void {
    const flotte: [Vector3, number][] = []
    for (let i = 0; i < 8; i += 1) {
      const x = this.centre + (i % 2 ? 1 : -1) * (this.demi * 0.72 + i * 2.2)
      const z = this.devant + 6.6 - i * 3.6
      if (sol(x, z) < MER - 0.55) flotte.push([vecteur(x, MER + 0.03, z), i])
    }
    const amarrer = (o: Object3D, [v, i]: [Vector3, number]): void => {
      o.position.copy(v)
      o.rotation.y = 0.35 + i * 0.9
    }
    const voile = (x: number, l: number, h: number): PlaneGeometry => {
      const v = new PlaneGeometry(l, h, 8, 8).translate(l / 2, 0, 0)
      const p = v.attributes.position
      for (let i = 0; i < p.count; i += 1) {
        const u = p.getX(i) / l
        const t = p.getY(i) / h + 0.5
        const bombe = 0.22 * Math.sin(u * 3.1) * (1 - t * 0.4)
        p.setXYZ(i, x + p.getX(i) * (1 - t * 0.45), 0.42 + p.getY(i) + h / 2, bombe)
      }
      v.computeVertexNormals()
      return v
    }
    const coque = new CylinderGeometry(0.46, 0.2, 0.32, 20, 1)
    const p = coque.attributes.position
    for (let i = 0; i < p.count; i += 1) {
      const x = p.getX(i) * 2.1
      p.setXYZ(i, x, p.getY(i) + 0.13 + x * x * 0.12, p.getZ(i) * 0.8)
    }
    coque.computeVertexNormals()
    semer(this.groupe, coque, mat(0x9a5636), flotte, amarrer, 0.008)
    semer(
      this.groupe,
      new CylinderGeometry(0.025, 0.035, 2, 8).translate(-0.05, 1.1, 0),
      mat(0x6b4326),
      flotte,
      amarrer
    )
    semer(
      this.groupe,
      mergeGeometries([voile(-0.02, 0.95, 1.45), voile(-0.75, 0.62, 0.9)]),
      new MeshLambertMaterial({ side: DoubleSide, emissive: 0xffffff, emissiveIntensity: 0.2 }),
      flotte,
      (o, bateau) => {
        amarrer(o, bateau)
        return bateau[1] % 3 ? 0xfff4e0 : 0xf2937f
      }
    )
  }
}

type Arbre = [pied: Vector3, taille: number, nuance: number]
type Piece = [centre: Vector3, l: number, h: number, p: number, tour: number, teinte: number]
interface Mur {
  p: Vector3
  l: number
  h: number
  tour: number
  e: number
}
interface Toit {
  p: Vector3
  l: number
  tour: number
  dernier: boolean
  ardoise: number
}
