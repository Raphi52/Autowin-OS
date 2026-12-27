/**
 * LES MAISONS EN 3D — un fichier, une maison. Celles d'un même modèle se dessinent en un seul appel ;
 * chacune garde sa taille, et se remplit de la couleur des demandes à hauteur de ce qu'elles y ont écrit.
 */
import * as T from 'three'
import type { Maison } from './plan-du-village'
import { COUCHE_SANS_REFLET } from './ville-monde'
import { aretes, modeleDeMaison } from './ville-pieces'
import type { Matieres } from './ville-relief'

export interface Lueur {
  couleur: T.Color
  /** Par fichier, ses lignes bloc par bloc ; `null` si nul ne le sait. */
  fichiers: ReadonlyMap<string, readonly number[] | null>
}
export interface MaisonAllumee {
  maison: Maison
  lignes: number
  /** De 0 à 1 ; `null` : on sait qu'une demande l'a touchée, pas de combien. */
  part: number | null
}

const BANDES = ['aB0', 'aB1', 'aB2'] as const
/** En dessous, une bande ne se verrait pas : une ligne écrite n'est pas rien. */
const BANDE_MIN = 0.08
/** Le temps que la perle de lumière arrive avant que la maison s'allume. */
const DEPART = 0.7

export const partDe = (m: Maison, lignes: readonly number[] | null): number | null => {
  const total = m.fichier.mesure?.lignes
  return lignes && total ? Math.min(1, lignes.reduce((s, n) => s + n, 0) / total) : null
}

export class MaisonsEn3d {
  readonly groupe = new T.Group()
  private readonly lots: { piece: T.InstancedMesh; maisons: Maison[] }[] = []

  constructor(
    readonly maisons: readonly Maison[],
    m: Matieres
  ) {
    const objet = new T.Object3D()
    const point = new T.Vector3()
    const traits: number[] = []
    for (const modele of new Set(maisons.map((x) => x.modele))) {
      const siennes = maisons.filter((x) => x.modele === modele)
      const source = modeleDeMaison(modele)
      const arete = aretes(`maison${modele}`, source).attributes.position
      // Ses propres attributs par maison, mais les sommets du modèle.
      const g = new T.BufferGeometry()
      g.setIndex(source.index)
      for (const [nom, a] of Object.entries(source.attributes)) g.setAttribute(nom, a)
      for (const nom of ['aEtat', ...BANDES])
        g.setAttribute(nom, new T.InstancedBufferAttribute(new Float32Array(siennes.length * 4), 4))
      const piece = new T.InstancedMesh(g, m.maison, siennes.length)
      siennes.forEach((x, i) => {
        objet.position.set(x.x, x.y, x.z)
        objet.rotation.y = x.sens
        objet.scale.setScalar(x.echelle)
        objet.updateMatrix()
        piece.setMatrixAt(i, objet.matrix)
        for (let j = 0; j < arete.count; j += 1)
          traits.push(...point.fromBufferAttribute(arete, j).applyMatrix4(objet.matrix).toArray())
      })
      piece.castShadow = piece.receiveShadow = true
      piece.frustumCulled = false
      this.lots.push({ piece, maisons: siennes })
      this.groupe.add(piece)
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(traits, 3))
    const encre = new T.LineSegments(g, m.encre)
    encre.layers.set(COUCHE_SANS_REFLET)
    encre.frustumCulled = false
    this.groupe.add(encre)
  }

  /** `seule` : une demande est montrée, tout ce qu'elle n'a pas touché pâlit. */
  allumer(lueurs: readonly Lueur[], seule: boolean): MaisonAllumee[] {
    const allumees: MaisonAllumee[] = []
    for (const { piece, maisons } of this.lots) {
      const etat = piece.geometry.getAttribute('aEtat') as T.BufferAttribute
      const bandes = BANDES.map((nom) => piece.geometry.getAttribute(nom) as T.BufferAttribute)
      maisons.forEach((maison, i) => {
        const siennes = lueurs
          .flatMap((l) => {
            const lignes = l.fichiers.get(maison.fichier.cle)
            return lignes === undefined ? [] : [{ l, lignes, part: partDe(maison, lignes) }]
          })
          .sort((a, b) => (b.part ?? 0) - (a.part ?? 0))
        const connues = siennes.filter((x) => x.part !== null)
        const hachuree = siennes.length > 0 && !connues.length
        etat.setXYZW(
          i,
          Number(seule && !siennes.length),
          Number(hachuree),
          Number(seule),
          seule ? DEPART : 0
        )
        let reste = 1
        bandes.forEach((b, rang) => {
          const x = (hachuree ? siennes : connues)[rang]
          const haut = x ? Math.min(reste, Math.max(BANDE_MIN, x.part ?? 0)) : 0
          reste -= haut
          const c = x?.l.couleur
          b.setXYZW(i, c?.r ?? 0, c?.g ?? 0, c?.b ?? 0, haut)
        })
        if (siennes.length)
          allumees.push({
            maison,
            lignes: siennes.reduce((s, x) => s + (x.lignes?.reduce((a, n) => a + n, 0) ?? 0), 0),
            part: siennes[0].part
          })
      })
      for (const a of [etat, ...bandes]) a.needsUpdate = true
    }
    return allumees.sort((a, b) => b.lignes - a.lignes)
  }

  /** La maison que ce rayon touche en premier, et à quelle distance. */
  sous(visee: T.Raycaster): { maison: Maison; distance: number } | null {
    const [touche] = visee.intersectObjects(
      this.lots.map((l) => l.piece),
      false
    )
    const lot = this.lots.find((l) => l.piece === touche?.object)
    return lot && touche.instanceId !== undefined
      ? { maison: lot.maisons[touche.instanceId], distance: touche.distance }
      : null
  }
}
