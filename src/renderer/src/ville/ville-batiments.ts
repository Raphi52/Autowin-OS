/**
 * LES BÂTIMENTS — des quartiers en terrasses sur la falaise, et des tours qui se remplissent.
 *
 * Un quartier est un dossier, une tour un fichier, un étage une classe ou une fonction. Montrer une
 * demande remplit chaque étage à hauteur de la part de ses lignes qu'elle a écrites. Une part que
 * personne ne connaît se dit en hachures : l'inconnu n'est pas zéro.
 */
import {
  Box3,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { habitants, type FichierEnVille, type QuartierEnVille } from './plan-de-ville'
import { contour, hasard, mat, modifier, PALETTE, semer, vecteur, type Temps } from './ville-monde'

const PLACES_MAX = 6
const PAS = 1.95
const LARGEUR = 1.24
const MARCHE = 3.4
const ETAGES_MAX = 5

export interface QuartierPose extends QuartierEnVille {
  rang: number
  places: number
  rangees: number
  colonnes: number
  l: number
  p: number
  x: number
  y: number
  z: number
  terrasse: number
  /** De quel côté se tient le repère du quartier (torii, lunette…). */
  cote: 1 | -1
}

interface Etage {
  nom: string
  /** `null` : cet étage est un morceau d'un fichier d'un seul bloc ; sa part est celle du fichier. */
  bloc: number | null
  lignes: number
  y: number
  h: number
}

export interface Batiment {
  fichier: FichierEnVille
  quartier: QuartierPose
  pied: Vector3
  etages: Etage[]
  hauteur: number
  premier: number
}

/** Ce qu'une demande a écrit : par fichier, ses lignes bloc par bloc, ou `null` si nul ne le sait. */
export interface Lueur {
  cle: string
  couleur: Color
  fichiers: ReadonlyMap<string, readonly number[] | null>
}

export interface BatimentAllume {
  batiment: Batiment
  connu: boolean
  lignes: number
  /** De 0 à 1. */
  part: number
  /** La part de chaque étage, du sol au toit. */
  etages: number[]
  /** Quand il s'allume, en secondes. */
  depart: number
}

/** Pose les quartiers sur trois terrasses au plus, les plus larges en bas. */
export function poserLesQuartiers(quartiers: readonly QuartierEnVille[]): QuartierPose[] {
  const poses = quartiers.map((q, rang): QuartierPose => {
    const places = Math.max(2, Math.min(PLACES_MAX, Math.round(Math.sqrt(q.fichiers.length) * 0.6)))
    const rangees = places > 4 ? 2 : 1
    const colonnes = Math.ceil(places / rangees)
    return {
      ...q,
      rang,
      places,
      rangees,
      colonnes,
      l: colonnes * PAS + 2.5,
      p: rangees * PAS * 1.12 + 1.15,
      x: 0,
      y: 0,
      z: 0,
      terrasse: 0,
      cote: rang % 2 ? 1 : -1
    }
  })
  const n = Math.min(3, Math.ceil(poses.length / 2.4))
  const large = (liste: QuartierPose[]): number => liste.reduce((s, q) => s + q.l + 1.1, 0)
  const terrasses = Array.from({ length: n }, (): QuartierPose[] => [])
  for (const q of [...poses].sort((a, b) => b.l - a.l))
    terrasses.sort((a, b) => large(a) - large(b))[0].push(q)
  terrasses.sort((a, b) => large(b) - large(a))
  terrasses.forEach((liste, t) => {
    let x = -large(liste) / 2 + (t - (n - 1) / 2) * 0.9
    liste
      .sort((a, b) => ((a.rang * 7) % 5) - ((b.rang * 7) % 5))
      .forEach((q, i) => {
        q.x = x + q.l / 2 + 0.55
        q.y = 1 + t * MARCHE + [0.25, -0.2, 0.1][(i + t) % 3]
        q.z = -t * 6 + [0, 0.45, -0.1][(i * 2 + t) % 3]
        q.terrasse = t
        x += q.l + 1.1
      })
  })
  return poses
}

/** Un point de la terrasse d'un quartier, compté depuis son centre. */
export const dans = (q: QuartierPose, x: number, z: number, y = 0): Vector3 =>
  vecteur(q.x + x, q.y + y, q.z + z)

/** Des planches presque unies : une nuance par planche, un joint à peine marqué. */
function planches(): CanvasTexture {
  const toile = document.createElement('canvas')
  toile.width = toile.height = 512
  const x = toile.getContext('2d')
  const tirer = hasard(4)
  if (x)
    for (let i = 0; i < 8; i += 1) {
      x.fillStyle = `hsl(${31 + tirer() * 3},48%,${67 + tirer() * 4}%)` // couleur-fixe: bois du décor
      x.fillRect(0, i * 64, 512, 64)
      x.fillStyle = 'rgba(120,68,28,.22)' // couleur-fixe: joint des planches
      x.fillRect(0, i * 64, 512, 2)
    }
  const texture = new CanvasTexture(toile)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

/** Toit d'ardoise : pente creuse, coins relevés, faîtage. */
export function toitArdoise(): BufferGeometry {
  const points: number[] = []
  const indices: number[] = []
  const teintes: number[] = []
  const N = 8
  const K = 12
  for (let face = 0; face < 4; face += 1)
    for (let j = 0; j <= N; j += 1)
      for (let i = 0; i <= K; i += 1) {
        const v = j / N
        const u = (i / K) * 2 - 1
        const a = 0.3 + 0.34 * (1 - v) ** 1.5
        const b = 0.02 + 0.6 * (1 - v) ** 1.35
        const y = 0.62 * v ** 1.25 + 0.16 * u ** 4 * (1 - v) ** 2
        points.push(
          ...[
            [u * a, y, b],
            [a, y, -u * b],
            [-u * a, y, -b],
            [-a, y, u * b]
          ][face]
        )
        const g = (i % 2 ? 1 : 0.94) * (j === 0 ? 0.88 : 1)
        teintes.push(g, g, g)
        if (i < K && j < N) {
          const o = face * (N + 1) * (K + 1) + j * (K + 1) + i
          indices.push(o, o + 1, o + K + 2, o, o + K + 2, o + K + 1)
        }
      }
  const pans = new BufferGeometry()
  pans.setAttribute('position', new Float32BufferAttribute(points, 3))
  pans.setAttribute('color', new Float32BufferAttribute(teintes, 3))
  pans.setIndex(indices)
  pans.computeVertexNormals()
  const faite = new BoxGeometry(0.72, 0.1, 0.1).translate(0, 0.64, 0)
  faite.deleteAttribute('uv')
  faite.setAttribute('color', new Float32BufferAttribute(new Array(72).fill(0.72), 3))
  return mergeGeometries([pans, faite])
}

export const matiereDeToit = (): MeshLambertMaterial =>
  new MeshLambertMaterial({ vertexColors: true, side: DoubleSide })

/**
 * Façade lisse : enduit uni, colombages fins, fenêtres à un croisillon. `aRempli` dit la part écrite,
 * l'instant où elle monte, si elle se compte à l'étage (1) ou sur la tour (0), et si elle est
 * connue (1), inconnue (2) ou absente (0).
 */
export function matiereDeFacade(temps: Temps): MeshLambertMaterial {
  const teinte = (hexa: number): { value: Color } => ({ value: new Color(hexa) })
  return modifier(
    new MeshLambertMaterial(),
    'facade',
    {
      ...temps,
      m1: teinte(PALETTE.murs[0]),
      m2: teinte(PALETTE.murs[1]),
      m3: teinte(PALETTE.murs[2]),
      uBois: teinte(PALETTE.bois)
    },
    {
      common: `#include <common>
attribute vec4 aTaille,aEtage,aRempli;attribute vec3 aTeinte;varying vec3 vP,vN2,vD;varying vec4 vT,vH,vA;`,
      begin_vertex:
        '#include <begin_vertex>\nvP=position;vN2=normal;vT=aTaille;vH=aEtage;vA=aRempli;vD=aTeinte;'
    },
    {
      common: `#include <common>
uniform float uAllume,uTemps;uniform vec3 m1,m2,m3,uBois;varying vec3 vP,vN2,vD;varying vec4 vT,vH,vA;vec3 lueur=vec3(0.);
float tirage(vec2 p){return fract(sin(dot(p,vec2(41.7,289.3)))*4375.85);} float trait(float x,float l,float w){return smoothstep(l+w,l-w*.2,x);}`,
      color_fragment: `{
 bool mur=abs(vN2.y)<.5, cx=abs(vN2.x)>.5; float larg=cx?vT.z:vT.x, u=(cx?vP.z:vP.x)+.5, H=vT.y, h=vP.y*H; vec2 d=vec2(u*larg,h), w=fwidth(d)*1.1+1e-5;
 float n=max(2.,floor(larg/.44+.5)), cw=larg/n, q=u*n, gx=(fract(q)-.5)*cw, a=tirage(vec2(floor(q),vH.w+7.*floor(h/(H/max(1.,floor(H/.95+.35)))))+vT.w*31.+(cx?5.:0.)), t=fract(vT.w*7.3);
 vec3 c=t<.45?m1:t<.78?m2:m3; float rang=max(1.,floor(H/.95+.35)), R=H/rang, hr=mod(h,R), bas=R*.2, ht=R*.76, mi=(bas+ht)*.5, dh=(ht-bas)*.5, lw=cw*.31; vec2 f=vec2(abs(gx),abs(hr-mi));
 float ouverte=step(.36,a), cadre=trait(f.x,lw+.03,w.x)*trait(f.y,dh+.03,w.y)*ouverte, vitre=trait(f.x,lw,w.x)*trait(f.y,dh,w.y)*ouverte;
 float croix=max(trait(f.x,.007,w.x),trait(f.y,.007,w.y))*.7; vec3 verre=mix(vec3(.98,.86,.62),vec3(.34,.48,.58)+.18*vP.y,step(.7,a));
 c=mix(c,uBois,cadre); c=mix(c,mix(verre,uBois*1.3,croix),vitre);
 float coin=min(u,1.-u)*larg, poutre=max(trait(coin,.045,w.x),max(trait(h,.035,w.y),trait(H-h,.04,w.y))); c=mix(c,uBois*1.15,poutre);
 float fen=vitre*(1.-poutre)*(1.-croix); c*=mix(.82,1.,smoothstep(0.,min(.3,H*.45),H-h)); if(!mur) c=uBois;
 float monte=smoothstep(vA.y,vA.y+.5,uAllume), on=0., bord=0.; bool connu=vA.w>.5&&vA.w<1.5, inconnu=vA.w>1.5;
 if(connu){ float lim=vA.z<.5?vA.x*vH.z*monte-vH.x:vA.x*H*monte;
  if(mur){ on=smoothstep(w.y,-w.y,h-lim)*step(.0001,vA.x); bord=vA.x<.995&&vA.x>.001?trait(abs(h-lim),.02,w.y)*step(.01,monte):0.; } else on=step(.995,vA.x)*monte; }
 vec3 vif=mix(vD*(.95+.06*c.r),vD*.42,max(poutre,max(cadre-vitre,0.))); vif=mix(vif,mix(vD,vec3(1.,.96,.8),.72),fen); c=mix(c,vif,on);
 if(inconnu&&mur) c=mix(c,mix(c,vD,.7),smoothstep(.4,.6,abs(fract((d.x+d.y)*3.)-.5)*2.)*monte*.8);
 c=mix(c,vec3(1.,1.,.94),bord); lueur=c*.13*(1.-on)+vif*on*(.27+.04*sin(uTemps*2.6))+vec3(1.,.95,.7)*bord*.7+vec3(1.,.9,.62)*fen*on*.25; diffuseColor.rgb=c; }`,
      emissivemap_fragment: '#include <emissivemap_fragment>\ntotalEmissiveRadiance+=lueur;'
    }
  )
}

/** Un cube posé au sol, avec ce que la façade lit : sa taille, son étage, sa part écrite, sa couleur. */
export function cubeDeFacade(n: number): BoxGeometry {
  const cube = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  for (const [nom, taille] of [
    ['aTaille', 4],
    ['aEtage', 4],
    ['aRempli', 4],
    ['aTeinte', 3]
  ] as const)
    cube.setAttribute(nom, new InstancedBufferAttribute(new Float32Array(n * taille), taille))
  return cube
}
const donnee = (geometrie: BufferGeometry, nom: string): InstancedBufferAttribute =>
  geometrie.getAttribute(nom) as InstancedBufferAttribute

type Planche = [centre: Vector3, l: number, h: number, p: number, teinte: number, sens?: Quaternion]

export class QuartiersEn3d {
  readonly groupe = new Group()
  readonly quartiers: QuartierPose[]
  /** Les points que la caméra garde dans l'image. */
  readonly bornes: Vector3[] = []
  readonly centre: Vector3
  readonly diametre: number
  /** Où planter des arbres au bord des terrasses, et leur taille. */
  readonly bosquets: [Vector3, number][] = []
  batiments: Batiment[] = []

  private readonly bois: Planche[] = []
  private readonly murs: InstancedMesh<BoxGeometry, MeshLambertMaterial>
  private readonly toits: InstancedMesh<BufferGeometry, MeshLambertMaterial>
  private readonly traits: InstancedMesh[]
  private readonly logis: (string | null)[][]
  private deLEtage: { batiment: Batiment; etage: number }[] = []

  constructor(quartiers: readonly QuartierEnVille[], temps: Temps) {
    this.quartiers = poserLesQuartiers(quartiers)
    this.logis = this.quartiers.map((q) => new Array<string | null>(q.places).fill(null))
    const tirer = hasard(5)
    for (const q of this.quartiers) {
      this.terrasse(q)
      for (const s of [-1, 1]) {
        this.bosquets.push([
          dans(q, s * (q.l / 2 + 0.25), -q.p / 2 + 0.2, -0.2),
          0.75 + tirer() * 0.5
        ])
        if (tirer() < 0.7)
          this.bosquets.push([
            dans(q, s * (q.l / 2 - 0.6 - tirer()), q.p / 2 - 0.05, -0.85 - tirer() * 0.6),
            0.45 + tirer() * 0.2
          ])
        for (const b of [-1, 1])
          this.bornes.push(dans(q, (s * q.l) / 2, (b * q.p) / 2, b < 0 ? 4.6 : -0.6))
      }
      this.escalierVersLeBas(q)
    }
    this.cascades(temps)
    semer(
      this.groupe,
      new BoxGeometry(1, 1, 1),
      mat(),
      this.bois,
      (o, [centre, l, h, p, teinte, sens]) => {
        o.position.copy(centre)
        if (sens) o.quaternion.copy(sens)
        o.scale.set(l, h, p)
        return teinte
      },
      0.008
    )
    const boite = new Box3().setFromPoints(this.bornes)
    this.centre = boite.getCenter(new Vector3())
    this.diametre = boite.getSize(new Vector3()).length()

    const n = Math.max(1, this.quartiers.reduce((s, q) => s + q.places, 0) * ETAGES_MAX)
    this.murs = new InstancedMesh(cubeDeFacade(n), matiereDeFacade(temps), n)
    this.toits = new InstancedMesh(toitArdoise(), matiereDeToit(), n)
    this.toits.setColorAt(0, new Color())
    for (const m of [this.murs, this.toits]) {
      m.frustumCulled = false
      m.castShadow = m.receiveShadow = true
      m.instanceMatrix.setUsage(DynamicDrawUsage)
    }
    this.traits = [contour(this.murs, 0.008), contour(this.toits, 0.008)]
    this.groupe.add(this.murs, this.toits, ...this.traits)
  }

  private poutre(...planche: Planche): void {
    this.bois.push(planche)
  }

  private terrasse(q: QuartierPose): void {
    this.poutre(dans(q, 0, 0, -0.09), q.l, 0.18, q.p, 0xd2a56e)
    this.poutre(dans(q, 0, 0, -0.28), q.l - 0.12, 0.2, q.p - 0.12, 0x8f4e36)
    const sol = new Mesh(
      new PlaneGeometry(q.l - 0.05, q.p - 0.05).rotateX(-Math.PI / 2),
      new MeshLambertMaterial({ map: planches() })
    )
    const uv = sol.geometry.attributes.uv
    for (let i = 0; i < uv.count; i += 1)
      uv.setXY(i, (uv.getX(i) * q.l) / 4, (uv.getY(i) * q.p) / 4)
    sol.position.copy(dans(q, 0, 0, 0.006))
    sol.receiveShadow = true
    this.groupe.add(sol)
    const pilotis = Math.max(1, Math.round(q.l / 2.7))
    for (let i = 0; i <= pilotis; i += 1)
      this.poutre(
        dans(q, -q.l / 2 + 0.25 + ((q.l - 0.5) * i) / pilotis, q.p / 2 - 0.25, (-1.3 - q.y - 0.38) / 2 - 0.19), // prettier-ignore
        0.2,
        q.y + 1.3 - 0.38,
        0.2,
        0xb0744a
      )
    if (q.rang % 2 && !q.terrasse) return
    const barreaux = Math.round(q.l / 0.75)
    for (let i = 0; i <= barreaux; i += 1)
      this.poutre(
        dans(q, -q.l / 2 + 0.1 + ((q.l - 0.2) * i) / barreaux, q.p / 2 - 0.09, 0.17),
        0.07,
        0.34,
        0.07,
        0xe3b05c
      )
    this.poutre(dans(q, 0, q.p / 2 - 0.09, 0.35), q.l - 0.1, 0.06, 0.09, 0xeec071)
  }

  private escalierVersLeBas(q: QuartierPose): void {
    if (q.rang % 3 === 2 && q.terrasse) return
    const dessous = this.quartiers
      .filter((x) => x.terrasse === q.terrasse - 1)
      .sort((a, b) => Math.abs(a.x - q.x) - Math.abs(b.x - q.x))[0]
    const bas = dessous ? dessous.y : -1.1
    const s = -q.cote
    const x = q.x + s * (q.l / 2 - 0.9)
    const z = q.z + q.p / 2 + 0.5
    const a = vecteur(x, q.y, z)
    const b = vecteur(x - s * (q.y - bas) * 0.95, bas, z)
    this.poutre(vecteur(x + s * 0.55, q.y - 0.08, z - 0.05), 1.2, 0.14, 1.05, 0xdba769)
    const D = b.clone().sub(a)
    const n = Math.max(3, Math.round(Math.abs(D.y) / 0.2))
    for (let i = 0; i < n; i += 1)
      this.poutre(
        a.clone().addScaledVector(D, (i + 0.5) / n),
        Math.max(0.2, (Math.abs(D.x) / n) * 1.15),
        0.07,
        0.95,
        0xe2b472
      )
    const sens = new Quaternion().setFromUnitVectors(vecteur(1, 0, 0), D.clone().normalize())
    for (const c of [-1, 1])
      this.poutre(
        a
          .clone()
          .lerp(b, 0.5)
          .add(vecteur(0, 0, c * 0.475)),
        D.length() + 0.15,
        0.24,
        0.1,
        0xc98f50,
        sens
      )
  }

  /** Une cascade dans chaque creux de la falaise. */
  private cascades(temps: Temps): void {
    const chutes: PlaneGeometry[] = []
    for (const t of [1, 2]) {
      const rang = this.quartiers.filter((q) => q.terrasse === t).sort((a, b) => a.x - b.x)
      const bas = Math.min(...this.quartiers.map((q) => q.y)) - 0.4 + (t - 1) * MARCHE
      for (const q of rang.slice(0, -1)) {
        const haut = q.y - 0.5
        chutes.push(
          new PlaneGeometry(0.95, haut - bas, 6, 8).translate(
            q.x + q.l / 2 + 0.55,
            (haut + bas) / 2,
            q.z + q.p / 2 - 0.05
          )
        )
      }
    }
    if (!chutes.length) return
    const eau = modifier(
      new MeshBasicMaterial({ side: DoubleSide }),
      'cascade',
      temps,
      {
        common: '#include <common>\nvarying vec2 vW;varying vec3 vQ;',
        begin_vertex: '#include <begin_vertex>\nvW=uv;vQ=position;'
      },
      {
        common: '#include <common>\nvarying vec2 vW;varying vec3 vQ;uniform float uTemps;',
        color_fragment: `{ float a=sin(vW.x*15.+sin(vQ.y*.8)*.5), f=fract(vQ.y*.35+uTemps*.55+a*.25);
 vec3 c=mix(vec3(.68,.9,.97),vec3(1.),smoothstep(.1,.5,f)*smoothstep(1.,.5,f)*.7+.15*a); c=mix(c,vec3(1.),smoothstep(.16,.0,vW.y));
 if(abs(vW.x-.5)>.5-.05*(1.+sin(vQ.y*3.+uTemps*3.)))discard; diffuseColor.rgb=c; }`
      }
    )
    this.groupe.add(new Mesh(mergeGeometries(chutes), eau))
    for (const c of chutes) c.dispose()
  }

  /** Fait entrer dans leur quartier les fichiers voulus ; les autres places vont aux plus gros. */
  habiter(voulus: readonly string[]): void {
    this.batiments = this.quartiers.flatMap((q, k) => {
      const parCle = new Map(q.fichiers.map((f) => [f.cle, f]))
      this.logis[k] = habitants(this.logis[k], voulus, [...parCle.keys()])
      return this.logis[k].flatMap((cle, i) => {
        const fichier = cle === null ? undefined : parCle.get(cle)
        if (!fichier) return []
        const rangee = Math.floor(i / q.colonnes)
        const pied = dans(
          q,
          -q.cote + ((i % q.colonnes) - (q.colonnes - 1) / 2) * PAS,
          (q.rangees > 1 ? (rangee ? 1 : -1) : 0) * PAS * 0.56 - 0.12
        )
        return [{ fichier, quartier: q, pied, premier: 0, ...monter(fichier) }]
      })
    })
    this.deLEtage = []
    const objet = new Object3D()
    const tailles = donnee(this.murs.geometry, 'aTaille')
    const etages = donnee(this.murs.geometry, 'aEtage')
    for (const [k, b] of this.batiments.entries()) {
      b.premier = this.deLEtage.length
      b.etages.forEach((e, i) => {
        const l = LARGEUR * (1 - i * 0.05)
        const n = b.premier + i
        const dernier = i === b.etages.length - 1
        this.deLEtage.push({ batiment: b, etage: i })
        objet.position.copy(b.pied).setY(b.pied.y + e.y)
        objet.scale.set(l, e.h, l * 0.94)
        objet.updateMatrix()
        this.murs.setMatrixAt(n, objet.matrix)
        tailles.setXYZW(n, l, e.h, l * 0.94, ((k * 13 + i * 7) % 97) / 97)
        etages.setXYZW(n, e.y, e.h, b.hauteur, i)
        objet.position.y += e.h - (dernier ? 0.02 : 0.07)
        const large = l * (dernier ? 1.24 : 1.17)
        objet.scale.set(large, dernier ? 0.92 : 0.32, large)
        objet.updateMatrix()
        this.toits.setMatrixAt(n, objet.matrix)
      })
    }
    for (const m of [this.murs, this.toits, ...this.traits]) m.count = this.deLEtage.length
    for (const m of [this.murs, this.toits]) {
      m.instanceMatrix.needsUpdate = true
      m.boundingSphere = null
    }
    tailles.needsUpdate = etages.needsUpdate = true
  }

  /**
   * Allume ce que ces demandes ont écrit. Quand plusieurs ont touché le même étage, il prend la couleur
   * de celle qui y a mis le plus de lignes.
   */
  allumer(lueurs: readonly Lueur[]): BatimentAllume[] {
    const rempli = donnee(this.murs.geometry, 'aRempli')
    const teinte = donnee(this.murs.geometry, 'aTeinte')
    ;(rempli.array as Float32Array).fill(0)
    const toit = new Color()
    const allumes: BatimentAllume[] = []
    const ordre = [...this.batiments].sort((a, b) => a.pied.x - b.pied.x)
    for (const b of ordre) {
      b.etages.forEach((_, i) =>
        this.toits.setColorAt(b.premier + i, toit.set(PALETTE.toits[b.quartier.rang % 4]))
      )
      const touches = lueurs.flatMap((l) => {
        const lignes = l.fichiers.get(b.fichier.cle)
        return lignes === undefined ? [] : [{ l, lignes: b.fichier.mesure ? lignes : null }]
      })
      if (!touches.length) continue
      const depart = 0.15 + (allumes.length / Math.max(8, ordre.length)) * 0.8
      const total = b.fichier.mesure?.lignes || 1
      const somme = (lignes: readonly number[] | null): number =>
        lignes?.reduce((s, n) => s + n, 0) ?? 0
      const partDe = (lignes: readonly number[] | null, e: Etage): number =>
        !lignes ? 0 : e.bloc === null ? somme(lignes) / total : (lignes[e.bloc] ?? 0) / e.lignes
      const parts = b.etages.map((e, i) => {
        const [mieux] = [...touches].sort((x, y) => partDe(y.lignes, e) - partDe(x.lignes, e))
        const part = Math.min(1, partDe(mieux.lignes, e))
        const code = mieux.lignes ? 1 : 2
        rempli.setXYZW(b.premier + i, part, depart, e.bloc === null ? 0 : 1, code)
        mieux.l.couleur.toArray(teinte.array, (b.premier + i) * 3)
        if (part > 0.995) this.toits.setColorAt(b.premier + i, mieux.l.couleur)
        return part
      })
      const lignes = Math.max(...touches.map((t) => somme(t.lignes)))
      allumes.push({
        batiment: b,
        connu: touches.some((t) => t.lignes !== null),
        lignes,
        part: Math.min(1, lignes / total),
        etages: parts,
        depart
      })
    }
    rempli.needsUpdate = teinte.needsUpdate = true
    if (this.toits.instanceColor) this.toits.instanceColor.needsUpdate = true
    return allumes
  }

  /** Ce que la souris peut toucher, et la tour que cette instance dessine. */
  get touchable(): InstancedMesh {
    return this.murs
  }
  batimentDe(instance: number): Batiment | null {
    return this.deLEtage[instance]?.batiment ?? null
  }
}

/** Les étages d'un fichier : un par classe ou fonction, hauts de leur part de lignes. */
function monter({ mesure }: FichierEnVille): Pick<Batiment, 'etages' | 'hauteur'> {
  const voulue = (0.8 + Math.min(2.9, Math.sqrt(mesure?.lignes ?? 40) * 0.078)) * 1.3
  const blocs = mesure?.blocs ?? []
  if (blocs.length < 2) {
    const n = Math.max(1, Math.min(ETAGES_MAX, Math.round(voulue / 0.72)))
    const h = voulue / n
    const etages = Array.from({ length: n }, (_, i) => ({
      nom: blocs[0]?.nom ?? '',
      bloc: null,
      lignes: mesure?.lignes ?? 0,
      y: i * h,
      h
    }))
    return { etages, hauteur: voulue }
  }
  const total = blocs.reduce((s, b) => s + b.lignes, 0) || 1
  const parts = blocs.map((b) => Math.max(0.13, b.lignes / total))
  const somme = parts.reduce((s, p) => s + p, 0)
  const hauteur = Math.max(voulue, blocs.length * 0.5)
  let y = 0
  const etages = blocs.map((b, i) => {
    const h = (hauteur * parts[i]) / somme
    const etage = { nom: b.nom, bloc: i, lignes: Math.max(1, b.lignes), y, h }
    y += h
    return etage
  })
  return { etages, hauteur }
}
