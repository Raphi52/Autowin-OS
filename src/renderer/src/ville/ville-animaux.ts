/**
 * LES ANIMAUX EN VOLUME — le panda, le tanuki, le renard et le panda roux de l'Accueil : leur maillage,
 * leur squelette, leur marche et leurs gestes. La tenue prend la couleur de la demande.
 */
import * as T from 'three'
import type { AnimalAgent } from '../../../shared/quartier-presence'
import { liberer, modifier } from './ville-monde'

/* ---- Les maillages : dans le code, l'app installée ne sait pas aller lire un fichier voisin ---- */
// `url` avec `inline` : Vite reconnaît alors le `.bin` sans `assetsInclude`, un réglage qu'un serveur de
// dev déjà lancé ne relit pas.
const SOURCES = import.meta.glob<string>('../assets/quartier/volumes/*.bin', {
  query: '?url&inline',
  import: 'default'
})
/** Les positions sont rangées en entiers : 1,1 unité pour 32 000. */
const PAS = 1.1 / 32_000

async function lire(nom: string): Promise<T.BufferGeometry> {
  const source = await SOURCES[`../assets/quartier/volumes/${nom}.bin`]()
  const octets = Uint8Array.from(atob(source.slice(source.indexOf(',') + 1)), (c) =>
    c.charCodeAt(0)
  )
  const flux = new Blob([octets]).stream().pipeThrough(new DecompressionStream('gzip'))
  const tampon = await new Response(flux).arrayBuffer()
  const [n, ni] = new Uint32Array(tampon, 0, 2)
  const brut = new Int16Array(tampon, 8, n * 3)
  let ici = 8 + n * 6
  const index = new Uint16Array(tampon, ici, ni)
  ici += ni * 2
  const colonne = (): Uint8Array => new Uint8Array(tampon, (ici += n) - n, n)
  const [r, v, b, brillant, osA, osB, poids, tenue] = Array.from({ length: 8 }, colonne)

  const position = new Float32Array(n * 3)
  const couleur = new Float32Array(n * 3)
  const os = new Uint8Array(n * 4)
  const part = new Float32Array(n * 4)
  const teinte = new T.Color()
  for (let i = 0; i < n; i += 1) {
    for (let axe = 0; axe < 3; axe += 1) position[i * 3 + axe] = brut[axe * n + i] * PAS
    teinte.setRGB(r[i] / 255, v[i] / 255, b[i] / 255, T.SRGBColorSpace).toArray(couleur, i * 3)
    os.set([osA[i], osB[i]], i * 4)
    part.set([poids[i] / 255, 1 - poids[i] / 255], i * 4)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(position, 3))
  g.setAttribute('color', new T.BufferAttribute(couleur, 3))
  g.setAttribute(
    'aBrillant',
    new T.BufferAttribute(
      Float32Array.from(brillant, (x) => x / 255),
      1
    )
  )
  g.setAttribute('aTenue', new T.BufferAttribute(Float32Array.from(tenue), 1))
  g.setAttribute('skinIndex', new T.BufferAttribute(os, 4))
  g.setAttribute('skinWeight', new T.BufferAttribute(part, 4))
  g.setIndex(new T.BufferAttribute(index, 1))
  g.computeVertexNormals()
  return g
}
const lus = new Map<string, Promise<T.BufferGeometry>>()
/** Le maillage d'un animal, lu une fois ; `leger` : trois fois moins de facettes, pour une foule. */
export function maillageDe(animal: AnimalAgent, leger: boolean): Promise<T.BufferGeometry> {
  const nom = leger ? `${animal}-leger` : animal
  const connu = lus.get(nom)
  if (connu) return connu
  const lecture = lire(nom)
  lus.set(nom, lecture)
  lecture.catch(() => lus.delete(nom))
  return lecture
}

/* ---- Le squelette, le même pour les quatre ---- */
const OS: readonly [nom: NomDOs, parent: number, x: number, y: number, z: number][] = [
  ['hanches', -1, 0, 0.3, 0],
  ['buste', 0, 0, 0.37, 0],
  ['tete', 1, 0, 0.6, 0],
  ['oG', 2, 0.095, 0.85, -0.03],
  ['oD', 2, -0.095, 0.85, -0.03],
  ['epG', 1, 0.122, 0.535, 0],
  ['coG', 5, 0.178, 0.432, 0],
  ['epD', 1, -0.122, 0.535, 0],
  ['coD', 7, -0.178, 0.432, 0],
  ['cuG', 0, 0.087, 0.28, 0],
  ['tiG', 9, 0.09, 0.185, 0],
  ['piG', 10, 0.09, 0.068, 0],
  ['cuD', 0, -0.087, 0.28, 0],
  ['tiD', 12, -0.09, 0.185, 0],
  ['piD', 13, -0.09, 0.068, 0],
  ['q1', 0, 0, 0.275, -0.11],
  ['q2', 15, 0, 0.258, -0.235],
  ['q3', 16, 0, 0.262, -0.33]
]
type Cote = 'G' | 'D'
type NomDOs =
  | 'hanches'
  | 'buste'
  | 'tete'
  | 'q1'
  | 'q2'
  | 'q3'
  | `${'o' | 'ep' | 'co' | 'cu' | 'ti' | 'pi'}${Cote}`

/** Le feutre : des fibres de près, un liseré clair, et la tenue à la couleur de la demande. */
const feutre = (u: { uPoses: T.IUniform<T.DataTexture> }): T.Material =>
  modifier(
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 }),
    'feutre',
    u,
    {
      common: `#include <common>
attribute float aBrillant,aTenue;attribute vec4 aTeinte,skinIndex,skinWeight;varying float vG,vT;varying vec3 vO;varying vec4 vTeinte;uniform highp sampler2D uPoses;
mat4 osDe(float i){ivec2 p=ivec2(int(i)*4,gl_InstanceID);return mat4(texelFetch(uPoses,p,0),texelFetch(uPoses,p+ivec2(1,0),0),texelFetch(uPoses,p+ivec2(2,0),0),texelFetch(uPoses,p+ivec2(3,0),0));}`,
      skinbase_vertex:
        'mat4 peau=skinWeight.x*osDe(skinIndex.x)+skinWeight.y*osDe(skinIndex.y)+skinWeight.z*osDe(skinIndex.z)+skinWeight.w*osDe(skinIndex.w);',
      skinnormal_vertex: 'objectNormal=(peau*vec4(objectNormal,0.)).xyz;',
      begin_vertex: '#include <begin_vertex>\nvG=aBrillant;vT=aTenue;vO=position;vTeinte=aTeinte;',
      skinning_vertex: 'transformed=(peau*vec4(transformed,1.)).xyz;'
    },
    {
      common: `#include <common>
varying float vG,vT;varying vec3 vO;varying vec4 vTeinte;
float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}`,
      color_fragment: `#include <color_fragment>
{float fc=vn(vO*260.)*.6+vn(vO*90.)*.4;vec3 c=diffuseColor.rgb;float l=dot(c,vec3(.3,.59,.11));c=mix(c,vTeinte.rgb*min(1.7,.3+l*3.6),vT);c=mix(c,vec3(.55,.57,.62)*(.35+.9*l),vTeinte.a*.8);diffuseColor.rgb=c*mix(.76+.5*fc,1.,vG);}`,
      roughnessmap_fragment:
        '#include <roughnessmap_fragment>\nroughnessFactor=mix(roughnessFactor,.1,vG);',
      emissivemap_fragment:
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance+=(1.-vG)*diffuseColor.rgb*pow(1.-clamp(dot(normalize(vViewPosition),normal),0.,1.),2.4)*.55;'
    }
  )

export interface Animal {
  /** Où il se tient, et sa taille. Rien ne s'y dessine : c'est sa troupe qui le dessine. */
  corps: T.Object3D
  os: Record<NomDOs, T.Bone>
  teinte: T.Color
  /** 1 : en retrait, une autre demande est montrée. */
  pale: number
  /** Ce qu'il fait à l'arrêt ; `null` : il marche. */
  geste: Geste | null
  /** Ses os ont bougé : à appeler après une pose. */
  poser(): void
}

/** Chaque os tient en quatre pixels de la texture des poses ; chaque animal, sur une ligne. */
const PIXELS_PAR_OS = 4

/**
 * Tous les animaux d'un même maillage, dessinés en un seul appel : une foule de 255 demandes coûte
 * autant d'appels qu'une poignée. Leurs poses se lisent dans une texture, une ligne par animal.
 */
export class Troupe {
  readonly piece: T.InstancedMesh
  private readonly membres: Animal[] = []
  private readonly poses: Float32Array
  private readonly texture: T.DataTexture
  private readonly teintes: T.InstancedBufferAttribute

  constructor(maillage: T.BufferGeometry, places: number) {
    const large = OS.length * PIXELS_PAR_OS
    this.poses = new Float32Array(large * 4 * places)
    this.texture = new T.DataTexture(this.poses, large, places, T.RGBAFormat, T.FloatType)
    this.teintes = new T.InstancedBufferAttribute(new Float32Array(places * 4), 4)
    // Ses propres teintes, mais les sommets du maillage : il reste à qui l'a lu.
    const g = new T.BufferGeometry()
    g.setIndex(maillage.index)
    for (const [nom, a] of Object.entries(maillage.attributes)) g.setAttribute(nom, a)
    g.setAttribute('aTeinte', this.teintes)
    this.piece = new T.InstancedMesh(g, feutre({ uPoses: { value: this.texture } }), places)
    this.piece.count = 0
    this.piece.frustumCulled = false
  }

  ajouter(): Animal {
    const rang = this.membres.length
    const os = OS.map(() => new T.Bone())
    OS.forEach(([, parent, x, y, z], i) => {
      const p = parent < 0 ? null : OS[parent]
      os[i].position.set(x - (p?.[2] ?? 0), y - (p?.[3] ?? 0), z - (p?.[4] ?? 0))
      if (p) os[parent].add(os[i])
    })
    os[0].updateMatrixWorld(true)
    const repos = os.map((o) => o.matrixWorld.clone().invert())
    const pose = new T.Matrix4()
    const animal: Animal = {
      corps: new T.Object3D(),
      os: Object.fromEntries(OS.map(([nom], i) => [nom, os[i]])) as Record<NomDOs, T.Bone>,
      teinte: new T.Color(),
      pale: 0,
      geste: null,
      poser: () => {
        os[0].updateMatrixWorld(true)
        const debut = rang * OS.length * PIXELS_PAR_OS * 4
        os.forEach((o, i) =>
          pose.multiplyMatrices(o.matrixWorld, repos[i]).toArray(this.poses, debut + i * 16)
        )
        this.texture.needsUpdate = true
      }
    }
    animal.poser()
    this.membres.push(animal)
    this.piece.count = this.membres.length
    return animal
  }

  /** Reporte la place et la couleur de chacun ; à appeler une fois les places de la scène calculées. */
  suivre(): void {
    this.membres.forEach(({ corps, teinte, pale }, i) => {
      this.piece.setMatrixAt(i, corps.matrixWorld)
      this.teintes.setXYZW(i, teinte.r, teinte.g, teinte.b, pale)
    })
    this.piece.instanceMatrix.needsUpdate = this.teintes.needsUpdate = true
  }

  liberer(): void {
    this.texture.dispose()
    liberer(this.piece)
  }
}

/* ---- La marche : le pied roule autour de son point d'appui, il ne glisse pas ---- */
const CUISSE = 0.096
const TIBIA = 0.117
const FOULEE = 0.098
const APPUI = 0.62
const CHEVILLE = 0.068
const ORTEILS = 0.13
const TALON = 0.06
const HANCHES = OS[0][3]
type Pied = [z: number, y: number, angle: number]
const douce = (u: number): number => u * u * (3 - 2 * u)

function contact(z: number, a: number): Pied {
  const [c, s] = [Math.cos(a), Math.sin(a)]
  return a > 0
    ? [z + ORTEILS + CHEVILLE * s - ORTEILS * c, CHEVILLE * (c - 1) + ORTEILS * s, a]
    : [z - TALON + CHEVILLE * s + TALON * c, CHEVILLE * (c - 1) - TALON * s, a]
}
function appui(u: number): Pied {
  const z = FOULEE - 2 * FOULEE * u
  if (u < 0.14) return contact(z, -0.38 * (1 - u / 0.14) ** 2)
  return contact(z, u > 0.64 ? 0.85 * ((u - 0.64) / 0.36) ** 2 : 0)
}
function pied(phase: number): Pied {
  const t = phase - Math.floor(phase)
  if (t < APPUI) return appui(t / APPUI)
  const u = (t - APPUI) / (1 - APPUI)
  const [a, b, v] = [appui(1), appui(0), douce(u)]
  return [
    a[0] + (b[0] - a[0]) * v,
    a[1] + (b[1] - a[1]) * u + 0.066 * Math.sin(Math.PI * u) ** 1.15,
    a[2] + (b[2] - a[2]) * v
  ]
}
function jambe(os: Animal['os'], cote: Cote, phase: number, bas: number, k: number): void {
  const [z, y, angle] = pied(phase).map((x) => x * k)
  const dy = y + bas - 0.212
  const d = Math.min(CUISSE + TIBIA - 0.001, Math.hypot(z, dy))
  const coin = (a: number, b: number, c: number): number =>
    Math.acos(Math.min(1, (a * a + b * b - c * c) / (2 * a * b)))
  const cuisse = -(Math.atan2(z, -dy) + coin(CUISSE, d, TIBIA))
  const tibia = Math.PI - coin(CUISSE, TIBIA, d)
  os[`cu${cote}`].rotation.x = cuisse
  os[`ti${cote}`].rotation.x = tibia
  os[`pi${cote}`].rotation.x = angle - cuisse - tibia
}

/** La phase va de 0 à 1 par foulée ; `k` à 0 : debout, à l'arrêt. */
export function marcher(animal: Animal, phase: number, k = 1): void {
  const { os } = animal
  animal.geste = null
  const onde = (tours: number, retard = 0): number => Math.sin(TAU * tours * (phase - retard)) * k
  const rebond = -0.011 * Math.cos(2 * TAU * (phase - 0.06)) * k
  const baisse = 0.028 * (0.3 + 0.7 * k)
  os.hanches.position.y = HANCHES - baisse + rebond
  os.buste.rotation.set(0.05 + 0.02 * onde(2, 0.06), -0.2 * onde(1), 0.05 * onde(1, 0.08))
  os.tete.rotation.set(-0.05 + 0.025 * onde(2, 0.16), 0.1 * onde(1), 0.03 * onde(1, 0.2))
  jambe(os, 'G', phase, baisse - rebond, k)
  jambe(os, 'D', phase + 0.5, baisse - rebond, k)
  const bras = 0.52 * onde(1, -0.02)
  os.epG.rotation.set(bras, 0, -0.12)
  os.epD.rotation.set(-bras, 0, 0.12)
  os.coG.rotation.x = -0.22 + 0.2 * onde(1, 0.08)
  os.coD.rotation.x = -0.22 - 0.2 * onde(1, 0.08)
  os.oG.rotation.set(0.13 * onde(2, 0.22), 0, -0.05)
  os.oD.rotation.set(0.13 * onde(2, 0.22), 0, 0.05)
  const queue = 0.34 * onde(1, 0.1)
  os.q1.rotation.y = queue
  os.q2.rotation.y = queue * 0.7
  os.q3.rotation.y = queue * 0.8
}
const TAU = Math.PI * 2

export type Geste = 'travail' | 'salut' | 'joie'
/** À l'arrêt : il travaille au maillet, il salue, ou il ouvre les bras. */
export function faireUnGeste(animal: Animal, geste: Geste, t: number): void {
  // Debout, ses jambes ne bougent plus : elles se posent en commençant le geste, pas à chaque image.
  if (animal.geste !== geste) marcher(animal, 0.25, 0)
  animal.geste = geste
  const { os } = animal
  const a = Math.sin(t * 5)
  os.buste.rotation.set(0.02, 0, 0)
  os.tete.rotation.set(-0.04, 0.06 * Math.sin(t * 0.9), 0.05 * Math.sin(t * 1.3))
  os.q2.rotation.y = 0.3 * Math.sin(t * 2)
  if (geste === 'salut') {
    os.epD.rotation.set(-0.2, 0, -2.1 + 0.28 * a)
    os.coD.rotation.x = -0.35
    os.tete.rotation.z = 0.1
  } else if (geste === 'joie') {
    os.epD.rotation.set(-0.3, 0, -1.9 - 0.25 * a)
    os.epG.rotation.set(-0.3, 0, 1.9 + 0.25 * a)
  } else {
    const u = (t * 1.1) % 1
    const leve = u < 0.6 ? douce(u / 0.6) : 1 - ((u - 0.6) / 0.4) ** 2
    os.epD.rotation.set(-0.9 - 1.5 * leve, 0, 0.1)
    os.coD.rotation.x = -0.45
    os.epG.rotation.set(-0.3, 0, -0.1)
    os.buste.rotation.x = 0.16 * (1 - leve)
  }
}
