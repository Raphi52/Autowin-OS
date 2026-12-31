/**
 * LES NUAGES — un par quartier, et dessus les demandes du jour qui y ont le plus écrit : une par animal.
 * Celles qui n'ont touché aucun fichier partagent un nuage à part, au-dessus du sommet. Le gros panda
 * d'un plan de lots a le sien, plus haut : son travail couvre plusieurs quartiers.
 */
import * as T from 'three'
import type { AnimalAgent } from '../../../shared/quartier-presence'
import type { Maison, PlanDuVillage } from './plan-du-village'
import { faireUnGeste, maillageDe, marcher, Troupe, type Animal } from './ville-animaux'
import { COUCHE_SANS_REFLET, hasard, liberer, vecteur } from './ville-monde'
import { maillet, piece, Tas } from './ville-pieces'
import type { Matieres } from './ville-relief'

export interface DemandeSurNuage {
  cle: string
  couleur: string
  enCours: boolean
  animal: AnimalAgent
  fichiers: ReadonlyMap<string, readonly number[] | null>
  /** Un plan de lots : les demandes qu'il réunit. */
  membres?: ReadonlySet<string>
}

/** Le rang du nuage des plans de lots, à côté de ceux des quartiers. */
export const NUAGE_DES_LOTS = -1

/** Au-delà, l'app garderait des centaines de squelettes en mouvement. */
export const ANIMAUX_MAX = 400
/** Jusque-là, chacun se voit d'assez près pour son maillage fin. */
const FINS_MAX = 24
const TAILLE = 2.05
/** Combien changent de pose à chaque image : dans une foule, ils bougent à tour de rôle. */
const POSES_PAR_IMAGE = 48
/** Le maillet, dans la main droite. */
const EN_MAIN = new T.Matrix4().compose(
  vecteur(-0.055, -0.13, 0.03),
  new T.Quaternion().setFromEuler(new T.Euler(1.5, 0, 0)),
  vecteur(0.42, 0.42, 0.42)
)

/** Le quartier où une demande a le plus écrit ; `null` : aucun fichier connu de la ville. */
export function quartierPrincipal(
  fichiers: DemandeSurNuage['fichiers'],
  quartierDe: ReadonlyMap<string, number>
): number | null {
  const poids = new Map<number, number>()
  for (const [cle, lignes] of fichiers) {
    const q = quartierDe.get(cle)
    if (q === undefined) continue
    poids.set(q, (poids.get(q) ?? 0) + (lignes?.reduce((s, n) => s + n, 0) ?? 0) + 0.01)
  }
  return [...poids].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null
}

interface Formation {
  taille: number
  places: { x: number; y: number; z: number }[]
  large: number
  profond: number
}
/** Comment n animaux se tiennent sur un nuage : en chœur, les rangs du fond un peu plus haut. */
export function former(n: number): Formation {
  const taille = n <= 6 ? 1 : n <= 14 ? 0.82 : n <= 36 ? 0.62 : 0.46
  const parRang = Math.max(1, n <= 3 ? n : Math.ceil(Math.sqrt(n * 1.9)))
  const rangs = Math.ceil(n / parRang)
  const pas = 1.36 * taille
  const places = Array.from({ length: n }, (_, i) => {
    const rang = Math.floor(i / parRang)
    const ici = Math.min(parRang, n - rang * parRang)
    const colonne = (i % parRang) - (ici - 1) / 2
    return {
      x: colonne * pas,
      y: rang * 0.52 * taille,
      z: ((rangs - 1) / 2 - rang) * 0.95 * taille + (i % 2 ? 0.14 : -0.14) * taille
    }
  })
  return {
    taille,
    places,
    large: ((parRang - 1) / 2) * pas + 1.15,
    profond: ((rangs - 1) / 2) * 0.95 * taille + 0.95
  }
}

/** La matière d'un nuage : des boules blanches, bleutées par-dessous. */
function boules({ large, profond }: Formation, graine: number, marches: number): T.BufferGeometry {
  const tirer = hasard(graine + 60)
  const tas = new Tas()
  const boule = (x: number, y: number, z: number, r: number): Tas =>
    tas.add(new T.SphereGeometry(r, 16, 11), 0xffffff, x, y, z)
  const tour = Math.round(12 + large * 4)
  for (let i = 0; i < tour; i += 1) {
    const a = (i / tour) * Math.PI * 2
    const fond = Math.sin(a) < -0.2
    const y = -0.5 + (fond ? 0.3 + tirer() * 0.4 + marches * 0.7 : tirer() * 0.1)
    boule(
      Math.cos(a) * large * (0.86 + tirer() * 0.2),
      y,
      Math.sin(a) * profond,
      0.5 + tirer() * 0.36
    )
  }
  const dedans = Math.round(6 + large * profond * 1.6)
  for (let i = 0; i < dedans; i += 1) {
    const z = (tirer() - 0.5) * 2 * profond * 0.8
    const y = -0.62 + Math.max(0, 0.5 - z / (2 * profond)) * marches
    boule((tirer() - 0.5) * 2 * large * 0.8, y, z, 0.62)
  }
  const g = tas.fin()
  const p = g.attributes.position
  const c = g.attributes.color
  for (let i = 0; i < p.count; i += 1) {
    const h = Math.max(0, Math.min(1, (p.getY(i) + 1.25) / 1.5))
    c.setXYZ(i, 0.36 + 0.6 * h, 0.5 + 0.47 * h, 0.8 + 0.18 * h)
  }
  return g
}

export interface SurNuage {
  d: DemandeSurNuage
  nuage: Nuage
  groupe: T.Group
  animal: Animal | null
  outil: T.Mesh
  place: { x: number; y: number; z: number }
  taille: number
  but: { x: number; z: number }
  attente: number
  phase: number
  cap: number
  rang: number
}
export interface Nuage {
  /** `null` : les demandes sans fichier ; `NUAGE_DES_LOTS` : les plans de lots. */
  quartier: number | null
  groupe: T.Group
  masse: T.Mesh
  base: T.Vector3
  demi: number
  /** De son socle au-dessus des têtes. */
  sommet: number
  phase: number
}

/** Où flotte le nuage de chaque quartier : devant les hauteurs, ou au-dessus de son île. */
function ancrage(
  quartier: number | null,
  plan: PlanDuVillage,
  maisons: readonly Maison[]
): { base: T.Vector3; echelle: number } {
  const toits = maisons.filter((m) => m.quartier === quartier).map((m) => m.y + m.hauteur)
  const haut = (y: number): number => Math.max(y, ...toits.map((t) => t + 3.4))
  const seul = !plan.terrasses.some((p) => p.quartier === 1)
  if (quartier === NUAGE_DES_LOTS) return { base: vecteur(0, seul ? 30 : 28, -6), echelle: 2.6 }
  if (quartier === null) return { base: vecteur(0, seul ? 24 : 22, -6), echelle: 1.2 }
  if (quartier === 0) return { base: vecteur(seul ? 0 : -13.4, haut(18.8), -1), echelle: 1.35 }
  if (quartier === 1) return { base: vecteur(12.6, haut(18.6), -1), echelle: 1.35 }
  const ile = plan.terrasses.find((p) => p.quartier === quartier)
  return { base: vecteur(ile?.x ?? 0, haut(10.6), (ile?.z ?? 0) - 1), echelle: 1.25 }
}

export class Nuages {
  readonly groupe = new T.Group()
  liste: Nuage[] = []
  animaux: SurNuage[] = []
  private troupes: Troupe[] = []
  private signature = ''
  private tour = 0
  private readonly matiere = new T.MeshLambertMaterial({
    vertexColors: true,
    emissive: 0xffffff,
    emissiveIntensity: 0.12
  })

  constructor(
    private readonly m: Matieres,
    private readonly arrive: () => void
  ) {
    this.matiere.userData.partagee = true
  }

  /** Les mêmes demandes aux mêmes places : personne ne bouge, et rien n'est refait (`false`). */
  poser(
    demandes: readonly DemandeSurNuage[],
    plan: PlanDuVillage,
    maisons: readonly Maison[],
    quartierDe: ReadonlyMap<string, number>
  ): boolean {
    const parNuage = new Map<number | null, DemandeSurNuage[]>()
    const montrees = demandes.slice(-ANIMAUX_MAX)
    for (const d of montrees) {
      const q = d.membres ? NUAGE_DES_LOTS : quartierPrincipal(d.fichiers, quartierDe)
      parNuage.set(q, [...(parNuage.get(q) ?? []), d])
    }
    const prevus = [...parNuage].map(([quartier, siennes]) => ({
      quartier,
      siennes,
      ...ancrage(quartier, plan, maisons)
    }))
    const signature = JSON.stringify(
      prevus.map((p) => [p.quartier, p.base, p.siennes.map((d) => [d.cle, d.animal])])
    )
    if (signature === this.signature) {
      this.rafraichir(montrees)
      return false
    }
    this.vider()
    this.signature = signature
    for (const { quartier, siennes, base, echelle } of prevus) {
      const formation = former(siennes.length)
      const marches = Math.max(...formation.places.map((p) => p.y))
      const groupe = new T.Group()
      const masse = new T.Mesh(boules(formation, quartier ?? 9, marches), this.matiere)
      groupe.add(masse)
      // Trop large, il cacherait la montagne : il se resserre.
      const k = Math.min(echelle, 8.5 / (formation.large + 0.6))
      groupe.scale.setScalar(k)
      groupe.position.copy(base)
      this.groupe.add(groupe)
      const nuage: Nuage = {
        quartier,
        groupe,
        masse,
        base,
        demi: (formation.large + 0.6) * k,
        sommet: (marches + 2.2 * formation.taille) * k,
        phase: (quartier ?? 9) * 1.7
      }
      this.liste.push(nuage)
      siennes.forEach((d, i) => this.asseoir(d, nuage, formation, i))
    }
    for (const espece of new Set(montrees.map((d) => d.animal)))
      for (const gros of [false, true]) {
        const siens = this.animaux.filter(
          (x) => x.d.animal === espece && Boolean(x.d.membres) === gros
        )
        // Un gros panda se voit de près, même dans une foule.
        if (siens.length) this.reunir(siens, !gros && montrees.length > FINS_MAX)
      }
    return true
  }

  private asseoir(d: DemandeSurNuage, nuage: Nuage, f: Formation, i: number): void {
    const place = f.places[i]
    const groupe = new T.Group()
    groupe.position.set(place.x, place.y, place.z)
    groupe.visible = false
    nuage.groupe.add(groupe)
    const outil = new T.Mesh(piece('maillet', maillet), this.m.peint)
    outil.matrixAutoUpdate = false
    this.animaux.push({
      d,
      nuage,
      groupe,
      animal: null,
      outil,
      place,
      taille: f.taille,
      but: place,
      attente: 1 + i * 0.4,
      phase: i * 0.37,
      cap: 0,
      rang: i
    })
  }

  /** Ceux d'une même espèce arrivent ensemble, et se dessinent ensemble. */
  private reunir(siens: readonly SurNuage[], leger: boolean): void {
    maillageDe(siens[0].d.animal, leger).then(
      (maillage) => {
        if (!this.animaux.includes(siens[0])) return
        const troupe = new Troupe(maillage, siens.length)
        troupe.piece.layers.set(COUCHE_SANS_REFLET)
        for (const x of siens) {
          x.animal = troupe.ajouter()
          x.animal.teinte.set(x.d.couleur)
          x.animal.corps.scale.setScalar(TAILLE * x.taille)
          x.animal.corps.updateMatrix()
          x.animal.corps.matrixAutoUpdate = false
          x.outil.layers.set(COUCHE_SANS_REFLET)
          x.groupe.add(x.animal.corps)
        }
        this.troupes.push(troupe)
        this.groupe.add(troupe.piece)
        this.arrive()
      },
      (e) => console.warn('[ville] animal indisponible :', e)
    )
  }

  private rafraichir(demandes: readonly DemandeSurNuage[]): void {
    const parCle = new Map(demandes.map((d) => [d.cle, d]))
    for (const x of this.animaux) {
      x.d = parCle.get(x.d.cle) ?? x.d
      x.animal?.teinte.set(x.d.couleur)
    }
  }

  /** Un point au-dessus de la tête de l'animal, dans la scène telle qu'elle vient d'être dessinée. */
  tete(x: SurNuage, vers: T.Vector3, plus = 0): T.Vector3 {
    return vers.set(0, (1.9 + plus) * x.taille, 0).applyMatrix4(x.groupe.matrixWorld)
  }

  animer(s: number, dt: number, lacet: number, montree: string | null, immobile: boolean): void {
    const k = 1 - Math.exp(-dt * 4.2)
    for (const n of this.liste)
      n.groupe.position.y = n.base.y + (immobile ? 0 : Math.sin(s * 0.7 + n.phase) * 0.18)
    const tours = Math.ceil(this.animaux.length / POSES_PAR_IMAGE)
    this.tour += 1
    const membres = this.animaux.find((x) => x.d.cle === montree)?.d.membres
    this.animaux.forEach((x, i) => {
      const { animal, groupe, place } = x
      if (!animal) return
      const elu = x.d.cle === montree
      const pose = elu || i % tours === this.tour % tours
      const libre = !immobile && !elu && !x.d.enCours && this.animaux.length <= FINS_MAX
      if (libre && (x.attente -= dt) < 0) {
        x.attente = 5 + Math.random() * 6
        x.but = {
          x: place.x + (Math.random() - 0.5) * 0.5,
          z: place.z + (Math.random() - 0.5) * 0.4
        }
      }
      const [dx, dz] = [x.but.x - groupe.position.x, x.but.z - groupe.position.z]
      const loin = Math.hypot(dx, dz)
      const marche = libre && loin > 0.03
      if (marche) {
        const pas = Math.min(loin, dt * 0.45) / loin
        groupe.position.x += dx * pas
        groupe.position.z += dz * pas
        marcher(animal, (x.phase += dt * 1.1))
      } else if (pose)
        faireUnGeste(
          animal,
          elu ? 'joie' : x.d.enCours ? 'travail' : 'salut',
          immobile ? 0 : s + x.rang
        )
      if (pose) animal.poser()
      // Son groupe ne montre que l'outil : sans lui, la scène n'a rien à y parcourir.
      const travaille = !elu && x.d.enCours
      if (travaille !== groupe.visible) {
        groupe.visible = travaille
        if (travaille) animal.corps.add(x.outil)
        else x.outil.removeFromParent()
      }
      if (travaille) x.outil.matrix.multiplyMatrices(animal.os.coD.matrixWorld, EN_MAIN)
      // À l'arrêt, il regarde qui le regarde.
      const face = marche ? Math.atan2(dx, dz) : lacet
      const vers = face - x.cap
      x.cap += Math.atan2(Math.sin(vers), Math.cos(vers)) * k
      groupe.rotation.y = x.cap
      groupe.position.y = place.y + (elu && !immobile ? Math.abs(Math.sin(s * 5)) * 0.12 : 0)
      const enRetrait = montree !== null && !elu && !membres?.has(x.d.cle)
      animal.pale += (Number(enRetrait) - animal.pale) * k
      groupe.scale.setScalar(groupe.scale.x + ((elu ? 1.28 : 1) - groupe.scale.x) * k)
    })
  }

  /** Les places de la scène sont calculées : les troupes s'y rangent. */
  suivre(): void {
    for (const t of this.troupes) t.suivre()
  }

  private vider(): void {
    for (const t of this.troupes) t.liberer()
    this.troupes = []
    for (const n of this.liste) liberer(n.groupe)
    this.animaux = []
    this.liste = []
  }
  liberer(): void {
    this.vider()
    this.matiere.dispose()
  }
}
