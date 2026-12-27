/**
 * LES OUTILS DE LA SCÈNE — la lumière et la palette des cerisiers en fleurs, le hasard qui ne change pas
 * d'un dessin à l'autre, et de quoi poser cent fois la même pièce en un seul appel de dessin.
 *
 * Les couleurs sont celles d'un tableau : un décor, qui ne suit aucun thème.
 */
import {
  BackSide,
  Color,
  Data3DTexture,
  DataTexture,
  InstancedMesh,
  LinearFilter,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  RedFormat,
  RepeatWrapping,
  Vector3,
  type BufferGeometry,
  type Group,
  type IUniform,
  type Material
} from 'three'

export const PALETTE = {
  horizon: 0xfbe3e8,
  milieu: 0xa9cdf0,
  zenith: 0x5b93d6,
  nuageClair: 0xfffafa,
  nuageOmbre: 0xd3b7d6,
  montagnes: 0x7f8fc0,
  soleil: 0xffe9dc,
  rivage: 0xa4ead9,
  lagon: 0x4db4c6,
  large: 0x3c80b4,
  lumiere: 0xfff0dc,
  ciel: 0xf0eaff,
  sol: 0xc09a90,
  herbe: [0xa2c65c, 0x7fae52],
  roche: [0xcdb79b, 0x92807a],
  sable: 0xf4e2b4,
  arbres: [0x9cc355, 0x6fa74c, 0xb0cf63],
  pins: 0x4f8a50,
  fleurs: [0xff9fc0, 0xffbdd3, 0xffd6e3, 0xfa86ae],
  toits: [0x55689c, 0x4c7f94, 0x8a5f86, 0x5d6a8c],
  murs: [0xfff3dc, 0xfbe6c4, 0xf6ddd0],
  bois: 0x7d4a2e,
  petale: 0xffa9c8,
  encre: 0x5a3a2c
} as const

/** Le niveau de la mer. */
export const MER = -1.12
/** Ce qui ne se reflète pas dans l'eau : les contours, les pétales, les arcs de lumière. */
export const COUCHE_SANS_REFLET = 1

export const vecteur = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)

/** Un hasard qui rend toujours la même suite pour la même graine : la ville ne bouge pas toute seule. */
export function hasard(graine: number): () => number {
  let etat = (graine * 2654435761) >>> 0 || 1
  return () => (etat = (Math.imul(etat, 1664525) + 1013904223) >>> 0) / 4294967296
}

export const doux = (x: number): number => {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

export interface Temps extends Record<string, IUniform> {
  /** Les secondes écoulées : l'eau, le vent. */
  uTemps: IUniform<number>
  /** Les secondes depuis que ces bâtiments s'allument. */
  uAllume: IUniform<number>
}

/** Les bruits que lisent les shaders : dans des textures, ils coûtent une lecture au lieu d'un calcul. */
export function creerBruits(): { plan: DataTexture; volume: Data3DTexture } {
  const remplir = (taille: number, graine: number): Uint8Array<ArrayBuffer> => {
    const tirer = hasard(graine)
    return Uint8Array.from({ length: taille }, () => Math.floor(tirer() * 256))
  }
  const volume = new Data3DTexture(remplir(32 ** 3, 7), 32, 32, 32)
  volume.format = RedFormat
  volume.wrapR = RepeatWrapping
  volume.unpackAlignment = 1
  const plan = new DataTexture(remplir(256 * 256 * 4, 21), 256, 256)
  for (const t of [volume, plan]) {
    t.minFilter = t.magFilter = LinearFilter
    t.wrapS = t.wrapT = RepeatWrapping
    t.needsUpdate = true
  }
  return { plan, volume }
}

/** Ajoute du code à une matière de three : chaque remplacement vise un de ses `#include`. */
export function modifier<M extends Material>(
  matiere: M,
  cle: string,
  uniformes: Record<string, IUniform>,
  sommets: Record<string, string>,
  pixels: Record<string, string> = {}
): M {
  const appliquer = (source: string, ajouts: Record<string, string>): string =>
    Object.entries(ajouts).reduce(
      (s, [bloc, code]) => s.replace(`#include <${bloc}>`, () => code),
      source
    )
  matiere.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniformes)
    shader.vertexShader = appliquer(shader.vertexShader, sommets)
    shader.fragmentShader = appliquer(shader.fragmentShader, pixels)
  }
  matiere.customProgramCacheKey = () => cle
  return matiere
}

export const mat = (couleur = 0xffffff): MeshLambertMaterial =>
  new MeshLambertMaterial({ color: couleur })

/** Un trait fin autour d'une pièce : il dessine sans alourdir. Il suit les places de la pièce. */
export function contour(piece: InstancedMesh, epaisseur: number): InstancedMesh {
  piece.geometry.computeBoundingBox()
  const centre = piece.geometry.boundingBox?.getCenter(new Vector3()) ?? new Vector3()
  const matiere = modifier(
    new MeshBasicMaterial({ color: PALETTE.encre, side: BackSide }),
    `contour${epaisseur}`,
    { uCentre: { value: centre } },
    {
      common: '#include <common>\nuniform vec3 uCentre;',
      begin_vertex: `vec3 ech=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));
vec3 transformed=position+sign(position-uCentre)*${epaisseur.toFixed(4)}/max(ech,vec3(.001));`
    }
  )
  const trait = new InstancedMesh(piece.geometry, matiere, piece.instanceMatrix.count)
  trait.instanceMatrix = piece.instanceMatrix
  trait.count = piece.count
  trait.frustumCulled = false
  trait.layers.set(COUCHE_SANS_REFLET)
  return trait
}

/** Pose la même pièce à chaque élément de la liste ; `placer` règle l'objet et rend sa couleur. */
export function semer<T>(
  groupe: Group,
  geometrie: BufferGeometry,
  matiere: Material,
  liste: readonly T[],
  placer: (objet: Object3D, element: T) => number | Color | void,
  trait = 0
): void {
  if (!liste.length) return void geometrie.dispose()
  const piece = new InstancedMesh(geometrie, matiere, liste.length)
  const objet = new Object3D()
  const couleur = new Color()
  liste.forEach((element, i) => {
    objet.rotation.set(0, 0, 0)
    objet.scale.set(1, 1, 1)
    const teinte = placer(objet, element)
    objet.updateMatrix()
    piece.setMatrixAt(i, objet.matrix)
    if (teinte !== undefined) piece.setColorAt(i, couleur.set(teinte))
  })
  piece.frustumCulled = false
  piece.castShadow = piece.receiveShadow = true
  groupe.add(piece)
  if (trait) groupe.add(contour(piece, trait))
}

/** Libère les géométries et les matières d'un groupe, et ce que chaque matière porte. */
export function liberer(groupe: Object3D): void {
  groupe.traverse((objet) => {
    const { geometry, material } = objet as Partial<{
      geometry: BufferGeometry
      material: Material
    }>
    geometry?.dispose()
    if (!material) return
    if ('map' in material) (material as MeshLambertMaterial).map?.dispose()
    material.dispose()
    if (objet instanceof InstancedMesh) objet.dispose()
  })
  groupe.removeFromParent()
}
