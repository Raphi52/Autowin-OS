/**
 * LES OUTILS DE LA SCÈNE — la palette du village en plein jour, le hasard qui ne change pas
 * d'un dessin à l'autre, et de quoi poser cent fois la même pièce en un seul appel de dessin.
 *
 * Les couleurs sont celles d'un tableau : un décor, qui ne suit aucun thème.
 */
import {
  Color,
  Data3DTexture,
  DataTexture,
  InstancedMesh,
  LinearFilter,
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
  horizon: 0xcfeafa,
  milieu: 0x5fb2ee,
  zenith: 0x1f7fd6,
  nuageClair: 0xffffff,
  nuageOmbre: 0xb4c8ea,
  montagnes: 0x7fa6cf,
  soleil: 0xfff0d4,
  rivage: 0x9fe6e4,
  lagon: 0x35b3cc,
  large: 0x2389bd
} as const

/** Le niveau de la mer. */
export const MER = -1.12
/** Ce qui ne se reflète pas dans l'eau : les traits d'encre, les buissons, les animaux. */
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

/** Une matière que plusieurs groupes se partagent : `liberer` la laisse à qui l'a créée. */
export function partager<M extends Material>(matiere: M): M {
  matiere.userData.partagee = true
  return matiere
}

/** Pose la même pièce à chaque élément de la liste ; `placer` règle l'objet et rend sa couleur. */
export function semer<E>(
  groupe: Group,
  geometrie: BufferGeometry,
  matiere: Material,
  liste: readonly E[],
  placer: (objet: Object3D, element: E) => number | Color | void
): InstancedMesh | null {
  if (!liste.length) return null
  const piece = new InstancedMesh(geometrie, matiere, liste.length)
  const objet = new Object3D()
  const couleur = new Color()
  liste.forEach((element, i) => {
    objet.rotation.set(0, 0, 0, 'YXZ')
    objet.scale.set(1, 1, 1)
    const teinte = placer(objet, element)
    objet.updateMatrix()
    piece.setMatrixAt(i, objet.matrix)
    if (teinte !== undefined) piece.setColorAt(i, couleur.set(teinte))
  })
  piece.frustumCulled = false
  piece.castShadow = piece.receiveShadow = true
  groupe.add(piece)
  return piece
}

/** Libère les géométries d'un groupe, et ses matières si elles ne sont qu'à lui. */
export function liberer(groupe: Object3D): void {
  groupe.traverse((objet) => {
    const { geometry, material } = objet as Partial<{
      geometry: BufferGeometry
      material: Material
    }>
    geometry?.dispose()
    if (material && !material.userData.partagee) material.dispose()
    if (objet instanceof InstancedMesh) objet.dispose()
  })
  groupe.removeFromParent()
}
