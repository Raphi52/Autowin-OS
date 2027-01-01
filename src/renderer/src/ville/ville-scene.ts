/**
 * LA VILLE EN 3D — un village de montagne : son lac d'en haut, ses cascades, et un archipel autour.
 *
 * Une maison est un fichier, d'autant plus grande qu'il est long ; les plus grandes sont en haut. Chaque
 * demande du jour est un animal sur le nuage du quartier où elle a le plus écrit. Tant qu'aucune n'est
 * montrée, toutes allument leurs maisons ; en montrer une n'allume que les siennes, à hauteur de sa part.
 * Un plan de lots est un gros panda : le montrer allume tout ce que ses lots ont touché.
 *
 * La boucle s'arrête quand la ville n'est pas à l'écran, ralentit quand rien ne bouge, et baisse la
 * finesse de l'image si la carte graphique ne suit pas : l'app reste fluide derrière.
 */
import * as T from 'three'
import { fenetreAuRepos } from '../repos-fenetre'
import { creerCadence } from '../components/decor-cadence'
import type { HomeWidgetId } from '../components/home-layout'
import { libererMoteur3d } from '../components/moteur-3d-liberation'
import { formaterNombre } from '../langue'
import type { RectQuartier } from '../quartier/quartier-pont'
import { pourcent, type QuartierEnVille } from './plan-de-ville'
import {
  bord,
  dedans,
  fichiersMontres,
  placerLesMaisons,
  planDuVillage,
  tailleDIle,
  type Maison,
  type PlanDuVillage
} from './plan-du-village'
import { creerCiel, creerMer, ImageDeVille } from './ville-image'
import type { TourLointaine } from './ville-lointain'
import { MaisonsEn3d, type MaisonAllumee } from './ville-maisons'
import { COUCHE_SANS_REFLET, creerBruits, liberer, MER, vecteur, type Temps } from './ville-monde'
import { Nuages, type DemandeSurNuage, type SurNuage } from './ville-nuages'
import { gabaritsDesModeles } from './ville-pieces'
import {
  creerMatieres,
  creerRelief,
  creerVerdure,
  type Relief,
  type VilleVoisine
} from './ville-relief'

export interface DemandeEnScene extends DemandeSurNuage {
  titre: string
}
export interface VoisineEnScene extends VilleVoisine {
  /** L'écriteau de ses îles. */
  libelle: string
}
/** Ce dont on peut s'approcher : un nuage pour lire ses demandes, un quartier pour lire ses fichiers. */
export interface Lieu {
  lieu: 'nuage' | 'quartier'
  /** Le rang du quartier ; `null` : le nuage des demandes sans fichier ; `NUAGE_DES_LOTS` : les plans. */
  rang: number | null
}
export type CibleDeVille =
  { demande: string } | { fichier: string } | { projet: string } | { widget: HomeWidgetId } | Lieu

/** `volet` : jusqu'où descend le panneau de droite ; en dessous, l'image est libre sur toute la largeur. */
export interface MargesDeVille {
  haut: number
  droite: number
  bas: number
  volet: number
}

export interface SceneDeVille {
  /** La ville du projet et ses voisines ; le décor n'est refait que s'il change vraiment. */
  poser(quartiers: readonly QuartierEnVille[], voisines: readonly VoisineEnScene[]): void
  /** Les demandes du jour, une par animal, et celle qu'on montre seule (`null` = toutes). */
  demandes(liste: readonly DemandeEnScene[], montree: string | null): void
  /** Ce que les panneaux couvrent, en pixels : la ville se cadre dans le reste. */
  marges(m: MargesDeVille): void
  cibleSous(clientX: number, clientY: number): CibleDeVille | null
  /** Les tours du fond dont le widget est dehors restent allumées. */
  allumerTours(sorties: ReadonlySet<HomeWidgetId>): void
  /** Où est la tour de ce widget, en pixels de la fenêtre : celle que la souris vient de toucher. */
  rectDeLaTour(widget: HomeWidgetId): RectQuartier | null
  /** Va près d'un lieu, et en repart si on y est déjà ; `null` : revient à toute la ville. */
  approcher(lieu: Lieu | null): void
  recadrer(): void
  activer(oui: boolean): void
  liberer(): void
}

/** Les pastilles des quartiers : assez sombres pour leur texte blanc. */
const PASTILLES = [
  0xc5301f, 0x2560a8, 0x8a6500, 0x1b7a55, 0x6a35b0, 0xb4500f, 0xb83a70, 0x0d7575
] as const
const PERLES_MAX = 4_000
const PARTS_MAX = 8
const NOMS_PRES_MAX = 24
/** Sans geste depuis ce temps, la moitié des images suffit, et la vue se met à dériver. */
const CALME_MS = 4_000
const DERIVE = 0.3
const FINESSES = [1.25, 1, 0.8, 0.65] as const
const TANGAGE = 0.2
const VUE = 32
const DEMI_VUE = Math.tan((VUE * Math.PI) / 360)

export function creerSceneDeVille(toile: HTMLCanvasElement, reperes: HTMLElement): SceneDeVille {
  const rendu = new T.WebGLRenderer({
    canvas: toile,
    antialias: false,
    powerPreference: 'high-performance'
  })
  rendu.shadowMap.enabled = true
  rendu.shadowMap.type = T.PCFShadowMap
  rendu.shadowMap.autoUpdate = false
  rendu.toneMapping = T.NoToneMapping
  const image = new ImageDeVille(rendu)
  const bruits = creerBruits()
  const temps: Temps = { uTemps: { value: 0 }, uAllume: { value: 9 } }
  const matieres = creerMatieres(temps, bruits.volume)
  const gabarits = gabaritsDesModeles()

  const scene = new T.Scene()
  // Chaque image se dessine deux fois, reflet compris : les places se calculent une fois, dans `boucle`.
  scene.matrixWorldAutoUpdate = false
  const camera = new T.PerspectiveCamera(VUE, 1, 1, 1900)
  camera.layers.enable(COUCHE_SANS_REFLET)
  const soleil = new T.DirectionalLight(0xfff1da, 3.5)
  soleil.position.set(-38, 62, 44)
  soleil.target.position.set(0, 4, -8)
  soleil.castShadow = true
  soleil.shadow.mapSize.set(3072, 3072)
  Object.assign(soleil.shadow.camera, {
    left: -46,
    right: 46,
    top: 40,
    bottom: -40,
    near: 5,
    far: 170
  })
  soleil.shadow.bias = -0.0006
  soleil.shadow.normalBias = 0.05
  const ciel = creerCiel(rendu, bruits.volume)
  scene.add(new T.HemisphereLight(0xcfe6ff, 0xd8b48c, 2.5), soleil, soleil.target, ciel)

  const nuages = new Nuages(matieres, () => (aRanger = true))
  const perles = new T.InstancedMesh(
    new T.IcosahedronGeometry(1, 1),
    new T.MeshBasicMaterial(),
    PERLES_MAX
  )
  perles.setColorAt(0, new T.Color())
  perles.count = 0
  perles.frustumCulled = false
  perles.layers.set(COUCHE_SANS_REFLET)
  scene.add(nuages.groupe, perles)

  let quartiers: readonly QuartierEnVille[] = []
  let quartierDe = new Map<string, number>()
  let voisines: readonly VoisineEnScene[] = []
  let sorties: ReadonlySet<HomeWidgetId> = new Set()
  let liste: readonly DemandeEnScene[] = []
  let montree: string | null = null
  let lieu: Lieu | null = null

  let plan: PlanDuVillage | null = null
  let relief: Relief | null = null
  let mer: T.Mesh<T.PlaneGeometry, T.ShaderMaterial> | null = null
  let village: MaisonsEn3d | null = null
  let plantations: T.Group | null = null
  let signature = ''
  let logis = ''
  let allumees: MaisonAllumee[] = []
  let traits: { t: SurNuage; but: T.Vector3 }[] = []

  /* ---- Les étiquettes : des mots posés sur l'image, qui s'effacent plutôt que de se recouvrir ---- */
  interface Etiquette {
    el: HTMLElement
    ou: (vers: T.Vector3) => T.Vector3
    ecarts: readonly number[]
    projet?: string
    /** La demi-largeur du lieu nommé, quand il dépasse de son nom. */
    rayon?: number
    /** Un nom de la ville passe derrière la montagne avec elle. */
    cache: boolean
    large: number
    cadre: [x: number, y: number, large: number, haut: number] | null
  }
  let parts: Etiquette[] = []
  let ecriteaux: Etiquette[] = []
  function etiquette(
    classe: string,
    texte: string,
    ou: T.Vector3 | Etiquette['ou'],
    ecarts: readonly number[],
    couleur?: string
  ): Etiquette {
    const el = document.createElement('span')
    el.className = classe
    el.textContent = texte
    if (couleur) el.style.setProperty('--teinte', couleur)
    reperes.append(el)
    const lire = ou instanceof T.Vector3 ? (vers: T.Vector3): T.Vector3 => vers.copy(ou) : ou
    return { el, ou: lire, ecarts, cache: false, large: 0, cadre: null }
  }

  /* ---- La caméra : elle tourne autour d'un point, au centre de la place laissée libre ---- */
  let largeur = 0
  let hauteur = 0
  let bords: MargesDeVille = { haut: 0, droite: 0, bas: 0, volet: 0 }
  let zoom = 1
  /** Où va la vue, et où elle en est. */
  const but = { c: vecteur(0, 6, -5), d: 70, lacet: 0, tangage: TANGAGE }
  const vue = { c: vecteur(0, 6, -5), d: 70, lacet: 0, tangage: TANGAGE }
  let aCadrer = true
  let sauter = true
  /** Un tour de caméra à la main arrête la dérive jusqu'au prochain recadrage. */
  let libre = true
  let derive = 0
  /** Les étiquettes ne se rangent que si l'image a bougé. */
  let aRanger = true
  const v = new T.Vector3()
  const w = new T.Vector3()
  const essai = new T.PerspectiveCamera(VUE, 1, 1, 1900)

  const placer = (c: T.Camera, p: typeof vue, lacet = p.lacet): void => {
    c.position.set(
      p.c.x + Math.sin(lacet) * Math.cos(p.tangage) * p.d,
      Math.max(1.2, p.c.y + Math.sin(p.tangage) * p.d),
      p.c.z + Math.cos(lacet) * Math.cos(p.tangage) * p.d
    )
    c.lookAt(p.c)
    c.updateMatrixWorld()
  }
  /** La part de l'image que les panneaux laissent, en largeur et en hauteur. */
  const place = (): { l: number; h: number } => ({
    l: Math.max(0.35, 1 - bords.droite / largeur),
    h: Math.max(0.4, 1 - (bords.haut + bords.bas) / hauteur)
  })
  function decentrer(): void {
    camera.aspect = largeur / hauteur
    camera.setViewOffset(
      largeur,
      hauteur,
      bords.droite / 2,
      (bords.bas - bords.haut) / 2,
      largeur,
      hauteur
    )
  }
  /** La distance et la hauteur du regard qui font tenir toute la ville dans la place libre. */
  function cadrer(): void {
    if (!plan || !largeur) return
    aCadrer = false
    aRanger = true
    const { l, h } = place()
    if (lieu) return viser(lieu, l, h)
    const points = [
      ...plan.terrasses.flatMap((p) => [
        vecteur(p.x - p.rx, MER, p.z),
        vecteur(p.x + p.rx, MER, p.z),
        vecteur(p.x, MER, p.z + p.rz)
      ]),
      ...plan.pics.map((p) => vecteur(p.x, p.h + 1, p.z)),
      ...nuages.liste.flatMap(({ base, demi, sommet }) => [
        vecteur(base.x - demi, base.y, base.z),
        vecteur(base.x + demi, base.y + sommet, base.z)
      ])
    ]
    essai.aspect = largeur / hauteur
    essai.updateProjectionMatrix()
    Object.assign(but, { d: 60, lacet: 0, tangage: TANGAGE })
    but.c.set(0, 6, -5)
    for (let tour = 0; tour < 10; tour += 1) {
      placer(essai, but)
      let [cote, bas, haut] = [0, 9, -9]
      for (const p of points) {
        v.copy(p).project(essai)
        cote = Math.max(cote, Math.abs(v.x))
        bas = Math.min(bas, v.y)
        haut = Math.max(haut, v.y)
      }
      but.c.y += ((haut + bas) / 2) * DEMI_VUE * but.d
      but.d *= Math.max(cote / l, (haut - bas) / 2 / h) * 1.03
    }
  }
  function viser({ lieu: quoi, rang }: Lieu, l: number, h: number): void {
    const nuage = quoi === 'nuage' ? nuages.liste.find((n) => n.quartier === rang) : undefined
    const siennes =
      quoi === 'quartier' ? (village?.maisons.filter((m) => m.quartier === rang) ?? []) : []
    if (!nuage && !siennes.length) return approcher(null)
    let [large, haut] = [0, 0]
    if (nuage) {
      but.c.copy(nuage.base).setY(nuage.base.y + nuage.sommet / 2 - 0.4)
      ;[large, haut] = [nuage.demi + 1, nuage.sommet / 2 + 1.6]
    } else {
      const boite = new T.Box3()
      for (const m of siennes) {
        boite.expandByPoint(v.set(m.x - m.rayon, m.y, m.z))
        boite.expandByPoint(v.set(m.x + m.rayon, m.y + m.hauteur, m.z))
      }
      boite.getCenter(but.c)
      ;[large, haut] = [(boite.max.x - boite.min.x) / 2 + 1, (boite.max.y - boite.min.y) / 2 + 2.5]
    }
    but.d = Math.max(9, large / (DEMI_VUE * (largeur / hauteur) * l), haut / (DEMI_VUE * h)) + 3
  }

  /* ---- Bâtir ---- */
  function batirLeDecor(): void {
    const ancien = { relief, mer, village, plantations }
    for (const e of ecriteaux) e.el.remove()
    ecriteaux = []
    plan = relief = mer = village = plantations = null
    logis = ''
    if (quartiers.length) {
      plan = planDuVillage(quartiers)
      relief = creerRelief(plan, voisines, matieres)
      relief.allumerTours(sorties)
      mer = creerMer(temps, bruits.plan, relief.rivage, image)
      scene.add(relief.groupe, mer)
      quartiers.forEach((_, rang) => {
        const [bas] = (plan as PlanDuVillage).terrasses.filter((p) => p.quartier === rang)
        const pied = bord(bas, Math.PI / 2, 1.2)
        const couleur = `#${PASTILLES[rang % PASTILLES.length].toString(16).padStart(6, '0')}`
        const ou = vecteur(pied.x, MER + 0.2, pied.z)
        ecriteaux.push(etiquette('ville__quartier', '', ou, [0, 18, -18, 34, -34, 50], couleur))
      })
      for (const { cle, centre, rayon, sommet } of relief.voisines) {
        const ou = vecteur(centre.x, sommet, centre.z)
        const e = etiquette('ville__ile', '', ou, [-26, -48, -4, -70, 18, 40, 62])
        e.projet = cle
        e.rayon = rayon
        ecriteaux.push(e)
      }
    }
    // L'ancien décor part après l'arrivée du neuf : la carte graphique garde ses programmes.
    for (const g of [ancien.relief?.groupe, ancien.mer, ancien.village?.groupe, ancien.plantations])
      if (g) liberer(g)
    ancien.relief?.rivage.profondeur.dispose()
  }

  /** Un plan redit ce que ses lots ont écrit : il ne compte que montré. */
  const sansLesPlans = (): DemandeEnScene[] => liste.filter((d) => !d.membres || d.cle === montree)

  /** Ce que chaque demande a écrit pèse : les fichiers les plus travaillés sont sûrs d'avoir leur maison. */
  function voulus(): string[] {
    const poids = new Map<string, number>()
    for (const d of sansLesPlans())
      for (const [cle, n] of d.fichiers)
        poids.set(cle, (poids.get(cle) ?? 0) + (n?.reduce((s, x) => s + x, 0) ?? 0.5))
    const seule = liste.find((d) => d.cle === montree)
    return [...poids]
      .sort(
        (a, b) =>
          Number(seule?.fichiers.has(b[0]) ?? 0) - Number(seule?.fichiers.has(a[0]) ?? 0) ||
          b[1] - a[1]
      )
      .map(([cle]) => cle)
  }
  function loger(): void {
    if (!plan) return
    const cles = voulus()
    const montres = quartiers.map((q, rang) => fichiersMontres(q, rang, cles))
    const neuf = montres
      .map((l) =>
        l
          .map((f) => `${f.cle}:${f.mesure?.lignes ?? '?'}`)
          .sort()
          .join()
      )
      .join('|')
    if (neuf === logis) return
    logis = neuf
    const avant = village
    const vertes = plantations
    const maisons = placerLesMaisons(plan, quartiers, cles, gabarits, avant?.maisons)
    village = new MaisonsEn3d(maisons, matieres)
    plantations = creerVerdure(plan, maisons, matieres)
    scene.add(village.groupe, plantations)
    if (avant) liberer(avant.groupe)
    if (vertes) liberer(vertes)
    rendu.shadowMap.needsUpdate = true
  }

  /* ---- Dire ce qu'on voit ---- */
  const nomDe = (m: Maison): string => m.fichier.chemin.slice(m.fichier.chemin.lastIndexOf('/') + 1)
  const toit = (m: Maison): T.Vector3 => vecteur(m.x, m.y + m.hauteur, m.z)
  function dire(
    fort: string,
    mot: string,
    ou: Parameters<typeof etiquette>[2],
    couleur: string
  ): void {
    const e = etiquette('ville__part', ` ${mot}`, ou, [-24, -46, -2, -68, 20, 42], couleur)
    if (fort) {
      const b = document.createElement('b')
      b.textContent = fort
      e.el.prepend(b)
    }
    parts.push(e)
  }
  const titreDe = (x: SurNuage): string => liste.find((d) => d.cle === x.d.cle)?.titre ?? ''
  function nommer(): void {
    for (const e of parts) e.el.remove()
    parts = []
    traits = []
    aRanger = true
    const seule = montree === null ? null : liste.find((d) => d.cle === montree)
    if (seule) {
      const t = nuages.animaux.find((x) => x.d.cle === montree)
      for (const { maison, part } of allumees) {
        if (parts.length < PARTS_MAX)
          dire(part === null ? '?' : pourcent(part), nomDe(maison), toit(maison), seule.couleur)
        if (t) traits.push({ t, but: toit(maison) })
      }
    } else if (lieu?.lieu === 'nuage') {
      for (const x of nuages.animaux
        .filter((a) => a.nuage.quartier === lieu?.rang)
        .slice(0, NOMS_PRES_MAX))
        dire('', titreDe(x), (vers) => nuages.tete(x, vers, 0.25), x.d.couleur)
    } else if (lieu) {
      const siennes = village?.maisons.filter((m) => m.quartier === lieu?.rang) ?? []
      const couleur = ecriteaux[lieu.rang ?? 0]?.el.style.getPropertyValue('--teinte') ?? ''
      for (const m of siennes.slice(0, NOMS_PRES_MAX))
        dire(
          m.fichier.mesure ? formaterNombre(m.fichier.mesure.lignes) : '?',
          nomDe(m),
          toit(m),
          couleur
        )
    } else
      // De loin, seuls les gros pandas portent leur nom : un par plan, ils sont peu nombreux.
      for (const x of nuages.animaux.filter((a) => a.d.membres))
        dire('', titreDe(x), (vers) => nuages.tete(x, vers, 0.05), x.d.couleur)
  }
  function ecrire(e: Etiquette | undefined, texte: string): void {
    if (!e || e.el.textContent === texte) return
    e.el.textContent = texte
    e.large = 0
    aRanger = true
  }

  function eclairer(): void {
    if (!plan) return
    loger()
    if (nuages.poser(liste, plan, village?.maisons ?? [], quartierDe)) {
      if (lieu?.lieu === 'nuage') lieu = null
      aCadrer = true
    }
    allumees =
      village?.allumer(
        sansLesPlans()
          .filter((d) => montree === null || d.cle === montree)
          .map((d) => ({ couleur: new T.Color(d.couleur), fichiers: d.fichiers })),
        montree !== null
      ) ?? []
    temps.uAllume.value = 0
    quartiers.forEach((q, rang) => {
      const n = nuages.animaux.filter((x) => x.nuage.quartier === rang).length
      ecrire(ecriteaux[rang], n ? `${q.nom} · ${n}` : q.nom)
    })
    nommer()
  }
  function approcher(vers: Lieu | null): void {
    const meme = vers && lieu?.lieu === vers.lieu && lieu.rang === vers.rang
    if (!vers && !lieu) return
    lieu = meme ? null : vers
    zoom = 1
    aCadrer = true
    dernierGeste = performance.now()
    nommer()
  }

  /* ---- Les perles de lumière, de l'animal montré vers chacune de ses maisons ---- */
  const objet = new T.Object3D()
  const teinte = new T.Color()
  const VIF = new T.Color(1.4, 1.35, 1.2)
  const pixel = (p: T.Vector3): number => (2 * DEMI_VUE * p.distanceTo(camera.position)) / hauteur
  function perler(): void {
    perles.count = 0
    const s = temps.uAllume.value
    for (const { t, but: arrivee } of traits) {
      const depart = t.groupe.localToWorld(vecteur(0, 0.7 * t.taille, 0))
      const long = depart.distanceTo(arrivee)
      const milieu = depart.clone().lerp(arrivee, 0.5)
      milieu.y = Math.max(depart.y, arrivee.y) + 0.6
      // Le trait s'écarte de la montagne quand elle est sur sa route.
      const ecart = Math.hypot(milieu.x, milieu.z + 6)
      if (ecart > 0.1 && ecart < 13 && long > 14) {
        milieu.x *= 13 / ecart
        milieu.z = -6 + (milieu.z + 6) * (13 / ecart)
      }
      // Un plan relie des dizaines de maisons : ses traits s'espacent plutôt que d'en laisser sans.
      const n = Math.min(
        Math.max(10, Math.ceil(long / 0.36)),
        Math.floor(PERLES_MAX / traits.length) - 1
      )
      for (let j = 0; j <= n && j / n <= s / 0.7 && perles.count < PERLES_MAX; j += 1) {
        const u = j / n
        const vif = immobile ? 0 : Math.max(0, 1 - Math.abs(((s * 0.45) % 1.15) - u) * 9)
        objet.position
          .set(0, 0, 0)
          .addScaledVector(depart, (1 - u) ** 2)
          .addScaledVector(milieu, 2 * u * (1 - u))
          .addScaledVector(arrivee, u * u)
        objet.scale.setScalar(pixel(objet.position) * (1 + 0.8 * vif))
        objet.updateMatrix()
        perles.setMatrixAt(perles.count, objet.matrix)
        perles.setColorAt(perles.count, teinte.set(t.d.couleur).lerp(VIF, vif * 0.8))
        perles.count += 1
      }
    }
    perles.instanceMatrix.needsUpdate = true
    if (perles.instanceColor) perles.instanceColor.needsUpdate = true
  }

  /* ---- Ranger les mots ---- */
  const visee = new T.Raycaster()
  const souris = new T.Vector2()
  const ecran = (p: T.Vector3): { x: number; y: number; devant: boolean } => {
    p.project(camera)
    return { x: (p.x * 0.5 + 0.5) * largeur, y: (0.5 - p.y * 0.5) * hauteur, devant: p.z < 1 }
  }
  /** Le rectangle qu'un animal occupe à l'écran. */
  function boite(x: SurNuage): [number, number, number, number] {
    const haut = nuages.tete(x, v)
    const k = 1 / pixel(haut)
    const a = ecran(haut)
    const b = ecran(w.setFromMatrixPosition(x.groupe.matrixWorld))
    const demi = 0.6 * x.taille * x.nuage.groupe.scale.x * k
    return [a.x - demi, a.y, demi * 2, Math.max(4, b.y - a.y)]
  }
  /** Le rectangle d'une tour du fond à l'écran ; `null` : elle n'est pas dans ce qu'on voit. */
  function cadreDeTour(t: TourLointaine): [number, number, number, number] | null {
    const pied = ecran(v.copy(t.pied))
    if (!pied.devant || pied.x < 0 || pied.x > largeur - bords.droite) return null
    const demi = t.demi / pixel(t.pied)
    const haut = ecran(v.copy(t.pied).setY(t.pied.y + t.haut))
    return [pied.x - demi, haut.y, demi * 2, pied.y - haut.y]
  }
  /**
   * Un nom passe derrière la montagne quand son lieu est caché. Seule la ville cache une île du large :
   * les rochers de l'île, devant son nom, l'effaceraient presque toujours.
   */
  function cacher(): void {
    if (!relief) return
    for (const e of ecriteaux) {
      v.copy(e.ou(w))
      if (!e.projet) v.setY(1.5)
      v.sub(camera.position)
      const loin = v.length()
      visee.set(camera.position, v.normalize())
      visee.far = loin - 1.5
      const roches = visee.intersectObject(relief.roc, false)
      e.cache = e.projet ? roches.some(sousLaVille) : roches.length > 0
    }
    visee.far = Infinity
  }
  function ranger(): void {
    const pris: [number, number, number, number][] = []
    for (const e of [...parts, ...ecriteaux]) {
      // Un nom de lieu ne passe jamais devant un animal.
      if (e === ecriteaux[0]) pris.push(...nuages.animaux.map(boite))
      e.cadre = null
      e.large ||= e.el.offsetWidth
      const p = ecran(e.ou(w))
      // Une île à demi sortie, ou à demi sous le panneau, garde son nom sur la part qu'on voit.
      const demi = e.rayon ? e.rayon / pixel(e.ou(w)) : 20
      if (!e.cache && p.devant && p.x > -demi)
        for (const ecart of e.ecarts) {
          const y = p.y + ecart
          const bout = y < bords.volet ? largeur - bords.droite : largeur
          if (p.x > bout + demi) continue
          const x = Math.max(4, Math.min(bout - e.large - 4, p.x - e.large / 2))
          const visible = y > 4 && y < hauteur - bords.bas - 22
          const seul = pris.every(
            ([a, b, l, h]) => x >= a + l + 4 || x + e.large + 4 <= a || y >= b + h || y + 21 <= b
          )
          if (!visible || !seul) continue
          e.cadre = [x, y, e.large, 21]
          break
        }
      e.el.style.visibility = e.cadre ? 'visible' : 'hidden'
      if (!e.cadre) continue
      pris.push(e.cadre)
      e.el.style.transform = `translate(${e.cadre[0].toFixed(1)}px, ${e.cadre[1].toFixed(1)}px)`
    }
  }

  /* ---- La boucle ---- */
  const immobile = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const vive = creerCadence()
  const calme = creerCadence(30)
  /** Personne ne se sert de la fenêtre : `dt` est borné à 0,1 s, en dessous la ville ralentirait. */
  const absent = creerCadence(10)
  let actif = false
  let prochaine = 0
  let derniere = 0
  let dernierGeste = 0
  let finesse = 0
  let lentes = 0
  let images = 0

  function dimensionner(): void {
    rendu.setPixelRatio(Math.min(window.devicePixelRatio || 1, FINESSES[finesse]))
    rendu.setSize(largeur, hauteur, false)
    image.taille(rendu.domElement.width, rendu.domElement.height)
  }
  /** Trop d'images en retard : l'image perd un peu de finesse plutôt que de saccader. */
  function surveiller(dt: number): void {
    images += 1
    if (dt > 0.03 && dt < 0.1) lentes += 1
    if (images < 90) return
    if (lentes > 40 && finesse < FINESSES.length - 1) {
      finesse += 1
      dimensionner()
    }
    images = lentes = 0
  }
  function suivre(dt: number, maintenant: number): void {
    if (aCadrer) cadrer()
    if (libre && !immobile && maintenant - dernierGeste > CALME_MS) derive += dt
    const lacet = but.lacet + (libre ? DERIVE * Math.sin(derive * 0.09) : 0)
    const k = sauter ? 1 : 1 - Math.exp(-dt * 3.2)
    const kTour = sauter ? 1 : 1 - Math.exp(-dt * (libre ? 2.4 : 9))
    const d = but.d * zoom
    const bouge =
      Math.abs(vue.lacet - lacet) + Math.abs(vue.tangage - but.tangage) > 0.0004 ||
      Math.abs(vue.d - d) > 0.02 ||
      vue.c.distanceToSquared(but.c) > 0.0004
    vue.lacet += (lacet - vue.lacet) * kTour
    vue.tangage += (but.tangage - vue.tangage) * kTour
    vue.d += (d - vue.d) * k
    vue.c.lerp(but.c, k)
    sauter = false
    placer(camera, vue)
    // Près d'un nuage, les mots suivent les animaux qui flottent.
    if (bouge || lieu?.lieu === 'nuage') aRanger = true
  }

  let tic = 0
  function boucle(maintenant: number): void {
    if (!actif) return
    prochaine = requestAnimationFrame(boucle)
    const reveille = maintenant - dernierGeste < CALME_MS || temps.uAllume.value < 2
    const alors = vive.doitDessiner(maintenant)
    const repos = calme.doitDessiner(maintenant)
    const seul = absent.doitDessiner(maintenant)
    const du = fenetreAuRepos() ? seul : reveille ? alors : repos
    if (document.hidden || !largeur || !relief || !mer || !du) return
    const dt = Math.min(0.1, (maintenant - derniere) / 1000)
    derniere = maintenant
    if (reveille) surveiller(dt)
    const debut = performance.now()
    const s = (temps.uTemps.value += dt)
    temps.uAllume.value += dt
    suivre(dt, maintenant)
    mer.rotation.y = vue.lacet
    ciel.rotation.y = vue.lacet * 0.6
    ;(mer.material.uniforms.uBrume.value as T.Vector2).set(vue.d + 60, 1100)
    relief.animer(immobile ? 0 : s)
    nuages.animer(s, dt, vue.lacet, montree, immobile)
    scene.updateMatrixWorld()
    nuages.suivre()
    perler()
    if (aRanger) {
      aRanger = false
      if (tic++ % 8 === 0) cacher()
      ranger()
    }
    image.dessiner(scene, camera, vue.c, mer, ciel)
    const cout = performance.now() - debut
    vive.noterCout(cout)
    calme.noterCout(cout)
  }

  function mesurer(): void {
    const l = toile.clientWidth
    const h = toile.clientHeight
    if (!l || !h || (l === largeur && h === hauteur)) return
    largeur = l
    hauteur = h
    decentrer()
    dimensionner()
    aCadrer = sauter = true
  }
  const observateur = new ResizeObserver(mesurer)
  observateur.observe(toile)

  /* ---- Tourner en glissant, s'approcher à la molette ---- */
  const ecoute = new AbortController()
  const { signal } = ecoute
  let prise: { x: number; y: number; lacet: number; tangage: number } | null = null
  toile.addEventListener(
    'pointerdown',
    (e) => {
      prise = { x: e.clientX, y: e.clientY, lacet: vue.lacet, tangage: vue.tangage }
      toile.setPointerCapture(e.pointerId)
    },
    { signal }
  )
  toile.addEventListener(
    'pointermove',
    (e) => {
      dernierGeste = performance.now()
      if (!prise || !e.buttons) return
      const [dx, dy] = [e.clientX - prise.x, e.clientY - prise.y]
      if (libre && Math.hypot(dx, dy) < 5) return
      libre = false
      but.lacet = prise.lacet - dx * 0.0065
      but.tangage = Math.max(0.06, Math.min(1.15, prise.tangage + dy * 0.005))
    },
    { signal }
  )
  toile.addEventListener('pointerup', () => (prise = null), { signal })
  toile.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      dernierGeste = performance.now()
      const avant = zoom
      zoom = Math.max(0.2, Math.min(1.35, zoom * Math.exp(e.deltaY * 0.0011)))
      // On s'approche de ce que la souris montre, et on revient au centre en reculant.
      if (zoom >= 1 && avant < 1) aCadrer = true
      if (zoom >= avant) return
      viserSouris(e.clientX, e.clientY)
      const touche = terrain()
      if (touche) but.c.lerp(touche.point, 1 - zoom / avant)
    },
    { signal, passive: false }
  )
  function viserSouris(clientX: number, clientY: number): { x: number; y: number } {
    const r = toile.getBoundingClientRect()
    const [x, y] = [clientX - r.left, clientY - r.top]
    souris.set((x / largeur) * 2 - 1, 1 - (y / hauteur) * 2)
    visee.setFromCamera(souris, camera)
    return { x, y }
  }
  /** La roche ou le sol sous le rayon. */
  const terrain = (): T.Intersection | undefined =>
    relief ? visee.intersectObjects([relief.roc, relief.sol], false)[0] : undefined

  return {
    poser(neufs, autour) {
      quartiers = neufs
      voisines = autour
      quartierDe = new Map(neufs.flatMap((q, rang) => q.fichiers.map((f) => [f.cle, rang])))
      const neuve = JSON.stringify([
        neufs.map((q, rang) => [q.nom, rang < 2 ? 0 : tailleDIle(q)]),
        autour.map((x) => [x.cle, Math.round(Math.log2(1 + x.fichiers))])
      ])
      if (neuve !== signature) {
        signature = neuve
        batirLeDecor()
        lieu = null
        aCadrer = sauter = libre = true
        derive = 0
      }
      for (const e of ecriteaux)
        if (e.projet) ecrire(e, autour.find((x) => x.cle === e.projet)?.libelle ?? '')
      eclairer()
    },
    demandes(nouvelles, seule) {
      liste = nouvelles
      montree = seule
      dernierGeste = performance.now()
      eclairer()
    },
    marges(m) {
      bords = m
      if (largeur) decentrer()
      aCadrer = true
    },
    cibleSous(clientX, clientY) {
      if (!relief || !plan || !village || !largeur) return null
      const { x, y } = viserSouris(clientX, clientY)
      const sous = ([a, b, l, h]: readonly number[]): boolean =>
        x >= a && x <= a + l && y >= b && y <= b + h
      const mot = ecriteaux.findIndex((e) => e.cadre && sous(e.cadre))
      if (mot >= 0) {
        const { projet } = ecriteaux[mot]
        return projet ? { projet } : { lieu: 'quartier', rang: mot }
      }
      const loin = (a: SurNuage): number => a.groupe.getWorldPosition(v).distanceTo(camera.position)
      const [animal] = nuages.animaux
        .filter((a) => sous(boite(a)))
        .sort((a, b) => loin(a) - loin(b))
      if (animal) return { demande: animal.d.cle }
      const sol = terrain()
      const maison = village.sous(visee)
      const [masse] = visee.intersectObjects(
        nuages.liste.map((n) => n.masse),
        false
      )
      const devant = Math.min(sol?.distance ?? Infinity, maison?.distance ?? Infinity)
      if (masse && masse.distance < devant) {
        const nuage = nuages.liste.find((n) => n.masse === masse.object)
        return { lieu: 'nuage', rang: nuage?.quartier ?? null }
      }
      if (maison && maison.distance <= devant) return { fichier: maison.maison.fichier.cle }
      if (sol) {
        const { point } = sol
        const [socle] = plan.terrasses
          .filter((p) => p.h > point.y - 0.6 && dedans(p, point.x, point.z, 1.25))
          .sort((a, b) => a.h - b.h)
        if (typeof socle?.quartier === 'number') return { lieu: 'quartier', rang: socle.quartier }
      }
      if (!sol)
        for (const t of relief.tours) {
          const cadre = cadreDeTour(t)
          if (cadre && sous(cadre)) return { widget: t.widget }
        }
      const [grappe] = relief.voisines
        .map((g) => ({ cle: g.cle, loin: visee.ray.distanceToPoint(g.centre) / g.rayon }))
        .filter((g) => g.loin < 1)
        .sort((a, b) => a.loin - b.loin)
      return grappe && !sousLaVille(sol) ? { projet: grappe.cle } : null
    },
    allumerTours(dehors) {
      sorties = dehors
      relief?.allumerTours(dehors)
    },
    rectDeLaTour(widget) {
      if (!relief || !largeur) return null
      const x = (souris.x * 0.5 + 0.5) * largeur
      const [cadre] = relief.tours
        .flatMap((t) => (t.widget === widget ? [cadreDeTour(t)] : []))
        .filter((c) => c !== null)
        .sort((a, b) => Math.abs(a[0] - x) - Math.abs(b[0] - x))
      if (!cadre) return null
      const r = toile.getBoundingClientRect()
      return { x: r.left + cadre[0], y: r.top + cadre[1], w: cadre[2], h: cadre[3] }
    },
    approcher,
    recadrer() {
      approcher(null)
      zoom = 1
      derive = 0
      aCadrer = libre = true
      dernierGeste = performance.now()
    },
    activer(oui) {
      if (oui === actif) return
      actif = oui
      cancelAnimationFrame(prochaine)
      if (!oui) return
      mesurer()
      dernierGeste = derniere = performance.now()
      prochaine = requestAnimationFrame(boucle)
    },
    liberer() {
      actif = false
      cancelAnimationFrame(prochaine)
      observateur.disconnect()
      ecoute.abort()
      nuages.liberer()
      relief?.rivage.profondeur.dispose()
      for (const g of [relief?.groupe, mer, village?.groupe, plantations, perles, ciel])
        if (g) liberer(g)
      for (const m of Object.values(matieres)) m.dispose()
      bruits.plan.dispose()
      bruits.volume.dispose()
      image.liberer()
      soleil.dispose()
      reperes.replaceChildren()
      libererMoteur3d(rendu)
    }
  }

  /** Un clic arrêté par la montagne ne traverse pas jusqu'aux villes du large. */
  function sousLaVille(touche: T.Intersection | undefined): boolean {
    return touche !== undefined && Math.hypot(touche.point.x, touche.point.z) < 50
  }
}
