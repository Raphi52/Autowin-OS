/**
 * LA VILLE EN 3D — des cerisiers en fleurs, une ville en terrasses, et un tanuki par demande du jour.
 *
 * Chaque tanuki attend sur son nuage. Tant qu'aucun n'est montré, toutes les demandes du jour sont
 * allumées à leur couleur ; en montrer un n'allume que ses bâtiments, à hauteur de ce qu'il y a écrit.
 *
 * La boucle s'arrête quand la ville n'est pas à l'écran, ralentit quand rien ne bouge, et baisse la
 * finesse de l'image si la carte graphique ne suit pas : l'app reste fluide derrière.
 */
import { fenetreAuRepos } from '../repos-fenetre'
import {
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  NoToneMapping,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  Vector3,
  WebGLRenderer,
  type CanvasTexture,
  type ShaderMaterial
} from 'three'
import type { AnimalAgent, TenueAgent } from '../../../shared/quartier-presence'
import urlAgent from '../assets/quartier/batiments/agent.webp'
import urlBesoins from '../assets/quartier/batiments/besoins.webp'
import urlCaisses from '../assets/quartier/batiments/caisses.webp'
import urlLunette from '../assets/quartier/batiments/observatory.webp'
import urlTache from '../assets/quartier/batiments/task.webp'
import urlTorii from '../assets/quartier/batiments/t_torii.webp'
import urlChat from '../assets/quartier/batiments/chat.webp'
import urlAtelier from '../assets/quartier/batiments/worktree.webp'
import { creerCadence } from '../components/decor-cadence'
import { libererMoteur3d } from '../components/moteur-3d-liberation'
import { pourcent, type QuartierEnVille } from './plan-de-ville'
import { COLONNES, plancheDeLAgent, PROPORTION_AGENT, type GesteDAgent } from './ville-agents'
import { dans, QuartiersEn3d, type Batiment, type BatimentAllume } from './ville-batiments'
import { creerCiel, creerMer, ImageDeVille } from './ville-image'
import {
  COUCHE_SANS_REFLET,
  creerBruits,
  doux,
  liberer,
  MER,
  PALETTE,
  vecteur,
  type Temps
} from './ville-monde'
import { creerNuages, Paysage, type VilleVoisine } from './ville-paysage'

export interface DemandeEnScene {
  cle: string
  titre: string
  /** Une couleur CSS : celle de sa ligne dans la liste. */
  couleur: string
  enCours: boolean
  animal: AnimalAgent
  tenue: TenueAgent | null
  /** Par fichier (chemin en minuscules), ses lignes bloc par bloc ; `null` si nul ne le sait. */
  fichiers: ReadonlyMap<string, readonly number[] | null>
}

export interface VoisineEnScene extends VilleVoisine {
  /** L'écriteau de son île. */
  libelle: string
}

export type CibleDeVille = { demande: string } | { fichier: string } | { projet: string }

export interface SceneDeVille {
  /** La ville du projet et ses voisines ; le décor n'est refait que s'il change vraiment. */
  poser(quartiers: readonly QuartierEnVille[], voisines: readonly VoisineEnScene[]): void
  /** Les demandes du jour, une par tanuki, et celle qu'on montre seule (`null` = toutes). */
  demandes(liste: readonly DemandeEnScene[], montree: string | null): void
  /** Ce que les panneaux couvrent, en pixels : la ville se cadre dans le reste. */
  marges(m: { haut: number; droite: number; bas: number }): void
  cibleSous(clientX: number, clientY: number): CibleDeVille | null
  recadrer(): void
  activer(oui: boolean): void
  liberer(): void
}

/** Le repère de chaque quartier : les objets peints du village, et leur hauteur. */
const REPERES: readonly [string, number][] = [
  [urlChat, 2.6],
  [urlBesoins, 1.9],
  [urlAtelier, 1.7],
  [urlTache, 1.9],
  [urlLunette, 2.1],
  [urlAgent, 2.5],
  [urlTorii, 2.1],
  [urlCaisses, 0.95]
]
const HAUTEUR_TANUKI = 1.75
const NUAGES_MAX = 240
const PERLES_MAX = 700
const ETIQUETTES_MAX = 5
/** Sans geste depuis ce temps, la moitié des images suffit. */
const CALME_MS = 4_000
const FINESSES = [1.25, 1, 0.8, 0.65] as const

interface Tanuki {
  d: DemandeEnScene
  corps: Mesh<PlaneGeometry, MeshBasicMaterial>
  texture: CanvasTexture | null
  geste: string
  place: Vector3
  position: Vector3
  taille: number
}

/**
 * Où flotte chaque tanuki : en ronde devant la ville, puis dans le ciel quand il y en a beaucoup. Plus
 * ils sont nombreux, plus ils sont petits : tous restent à l'image.
 */
export function placesDesTanukis(
  n: number,
  ville: { centre: number; demi: number; devant: number; sommet: number }
): { taille: number; places: Vector3[] } {
  const taille = n <= 9 ? 0.95 : n <= 24 ? 0.78 : n <= 60 ? 0.6 : 0.48
  const large = 2 * (ville.demi + 3)
  const parRang = Math.max(3, Math.floor(large / (3.3 * taille)))
  const places: Vector3[] = []
  for (let reste = n, rang = 0; reste > 0; reste -= parRang, rang += 1) {
    const ici = Math.min(parRang, reste)
    for (let i = 0; i < ici; i += 1) {
      const u = ici === 1 ? 0 : ((i / (ici - 1)) * 2 - 1) * Math.min(1, 0.35 + ici / parRang)
      const pas = i % 2
      if (rang === 0) {
        const t = Math.PI * (0.5 - u * 0.56)
        const y = 0.6 + (1 - Math.sin(t)) * 6.4 + pas * 0.4
        const x = ville.centre + Math.cos(t) * (ville.demi + 1.9)
        places.push(vecteur(x, y, ville.devant - 3 + Math.sin(t) * 7.6))
      } else {
        const x = ville.centre + u * (ville.demi + 1)
        const y = ville.sommet + 3.4 - u * u * 2.6 + pas * 0.45 + (rang - 1) * 2.5 * taille
        places.push(vecteur(x, y, ville.devant - 5))
      }
    }
  }
  return { taille, places }
}

export function creerSceneDeVille(toile: HTMLCanvasElement, reperes: HTMLElement): SceneDeVille {
  const rendu = new WebGLRenderer({
    canvas: toile,
    antialias: false,
    powerPreference: 'high-performance'
  })
  rendu.shadowMap.enabled = true
  rendu.shadowMap.type = PCFShadowMap
  rendu.shadowMap.autoUpdate = false
  rendu.toneMapping = NoToneMapping
  const image = new ImageDeVille(rendu)
  const bruits = creerBruits()
  const temps: Temps = { uTemps: { value: 0 }, uAllume: { value: 9 } }

  const scene = new Scene()
  const brume = (scene.fog = new Fog(PALETTE.horizon, 100, 400))
  const camera = new PerspectiveCamera(32, 1, 3, 1900)
  camera.layers.enable(COUCHE_SANS_REFLET)
  const soleil = new DirectionalLight(PALETTE.lumiere, 2.8)
  soleil.castShadow = true
  soleil.shadow.mapSize.set(2560, 2560)
  soleil.shadow.bias = -0.0005
  soleil.shadow.normalBias = 0.05
  soleil.shadow.radius = 3
  const ciel = creerCiel(rendu, bruits.volume)
  scene.add(new HemisphereLight(PALETTE.ciel, PALETTE.sol, 1.75), soleil, soleil.target, ciel)

  const nuages = creerNuages(NUAGES_MAX)
  const perles = new InstancedMesh(
    new SphereGeometry(1, 10, 8),
    new MeshBasicMaterial({ transparent: true }),
    PERLES_MAX
  )
  perles.setColorAt(0, new Color())
  perles.count = 0
  perles.frustumCulled = false
  perles.renderOrder = 5
  perles.layers.set(COUCHE_SANS_REFLET)
  scene.add(nuages, perles)
  const feuilleDeTanuki = new PlaneGeometry(1, 1).translate(0, 0.32, 0)

  let ville: QuartiersEn3d | null = null
  let pays: Paysage | null = null
  let mer: Mesh<PlaneGeometry, ShaderMaterial> | null = null
  let decor = new Group()
  let signature = ''
  let debout: Mesh[] = []
  let voisines: readonly VoisineEnScene[] = []
  let liste: readonly DemandeEnScene[] = []
  let montree: string | null = null
  let tanukis: Tanuki[] = []
  let allumes: BatimentAllume[] = []

  /* ---- Les étiquettes : des mots posés sur l'image, qui s'effacent plutôt que de se recouvrir ---- */
  interface Etiquette {
    el: HTMLElement
    ou: () => Vector3
    ecarts: readonly number[]
    projet?: string
    large: number
    cadre: [number, number, number, number] | null
  }
  let etiquettes: Etiquette[] = []
  let ecriteaux: Etiquette[] = []
  function etiquette(
    classe: string,
    texte: string,
    ou: () => Vector3,
    ecarts: readonly number[],
    projet?: string
  ): Etiquette {
    const el = document.createElement('span')
    el.className = classe
    el.textContent = texte
    reperes.append(el)
    return { el, ou, ecarts, projet, large: 0, cadre: null }
  }

  /* ---- La caméra ---- */
  let largeur = 0
  let hauteur = 0
  let bords = { haut: 0, droite: 0, bas: 0 }
  let lacet = 0
  let tangage = 0
  let zoom = 1
  let cadre: { cible: Vector3; distance: number } | null = null
  const position = vecteur(0, 0, 60)
  const regard = vecteur(0, 0, 0)
  let sauter = true
  /** Les étiquettes ne se recalculent que si l'image a bougé. */
  let aRanger = true
  const essai = new PerspectiveCamera(32, 1, 3, 1900)
  const v = new Vector3()
  const w = new Vector3()

  const direction = (): Vector3 => {
    const e = Math.min(1.2, Math.max(0.05, 0.12 + tangage))
    return vecteur(Math.sin(lacet) * Math.cos(e), Math.sin(e), Math.cos(lacet) * Math.cos(e))
  }
  /** La distance et le point regardé qui font tenir toute la ville dans la place laissée libre. */
  function cadrer(): void {
    cadre = null
    if (!ville || !pays || !largeur) return
    const libre = Math.max(0.35, 1 - bords.droite / largeur)
    const x0 = 0.13 * libre
    const x1 = 0.87 * libre
    const y0 = Math.min(0.4, (bords.haut + 14) / hauteur)
    const y1 = Math.max(0.6, 1 - (bords.bas + 26) / hauteur)
    const avant = pays.devant + 3.2
    const points = [
      ...ville.bornes,
      ...ville.bornes.map((p) => vecteur(p.x, MER, avant)),
      ...tanukis.flatMap(({ place: p, taille }) => [
        vecteur(p.x - taille, p.y - 0.6 * taille, p.z),
        vecteur(p.x + taille, p.y + 2 * taille, p.z)
      ])
    ]
    const cible = points
      .reduce((s, p) => s.add(p), new Vector3())
      .divideScalar(Math.max(1, points.length))
    const sens = direction()
    essai.aspect = camera.aspect
    essai.updateProjectionMatrix()
    let distance = 60
    for (let tour = 0; tour < 9; tour += 1) {
      essai.position.copy(cible).addScaledVector(sens, distance)
      essai.lookAt(cible)
      essai.updateMatrixWorld()
      let [gauche, droite, bas, haut] = [9, -9, 9, -9]
      for (const p of points) {
        v.copy(p).project(essai)
        gauche = Math.min(gauche, v.x)
        droite = Math.max(droite, v.x)
        bas = Math.min(bas, v.y)
        haut = Math.max(haut, v.y)
      }
      const demi = Math.tan((camera.fov * Math.PI) / 360) * distance
      cible.addScaledVector(
        v.setFromMatrixColumn(essai.matrixWorld, 0),
        ((gauche + droite) / 2 - (x0 + x1 - 1)) * demi * camera.aspect
      )
      cible.addScaledVector(
        v.setFromMatrixColumn(essai.matrixWorld, 1),
        ((bas + haut) / 2 - (1 - y0 - y1)) * demi
      )
      distance *= Math.max((droite - gauche) / ((x1 - x0) * 2), (haut - bas) / ((y1 - y0) * 2))
    }
    cadre = { cible, distance }
    aRanger = true
  }

  /* ---- Refaire le décor ---- */
  function batirLeDecor(quartiers: readonly QuartierEnVille[]): void {
    liberer(decor)
    pays?.rivage.profondeur.dispose()
    decor = new Group()
    ville = pays = mer = null
    debout = []
    for (const e of ecriteaux) e.el.remove()
    ecriteaux = []
    scene.add(decor)
    if (!quartiers.length) return
    const neuve = (ville = new QuartiersEn3d(quartiers, temps))
    const autour = (pays = new Paysage(
      neuve.quartiers,
      neuve.bosquets,
      voisines,
      temps,
      bruits.volume
    ))
    mer = creerMer(temps, bruits.plan, autour.rivage, image)
    decor.add(neuve.groupe, autour.groupe, mer)
    for (const q of neuve.quartiers) {
      const [url, h] = REPERES[q.rang % REPERES.length]
      const objet = new Mesh(
        new PlaneGeometry(1, 1).translate(0, 0.5, 0),
        new MeshBasicMaterial({ alphaTest: 0.08, transparent: true, visible: false })
      )
      objet.position.copy(dans(q, q.cote * (q.l / 2 - 1.05), -0.25))
      new TextureLoader().load(url, (texture) => {
        texture.colorSpace = SRGBColorSpace
        texture.anisotropy = 8
        const { width, height } = texture.image as { width: number; height: number }
        objet.scale.set((h * width) / height, h, 1)
        objet.material.map = texture
        objet.material.visible = true
        objet.material.needsUpdate = true
      })
      debout.push(objet)
      decor.add(objet)
      const pied = dans(q, 0, q.p / 2 + 0.05, -0.32)
      ecriteaux.push(etiquette('ville__quartier', q.nom, () => pied, [2, 12]))
    }
    for (const ile of autour.iles) {
      const pied = ile.centre.clone().add(vecteur(0, 0, ile.rayon * 1.12))
      ecriteaux.push(etiquette('ville__ile', '', () => pied, [2, 18, -26, -48], ile.cle))
    }
    const { centre, diametre } = neuve
    const r = diametre * 0.72
    soleil.target.position.copy(centre)
    soleil.position.copy(centre).add(vecteur(-42, 56, 47.6))
    Object.assign(soleil.shadow.camera, {
      left: -r,
      right: r,
      top: r,
      bottom: -r,
      near: 1,
      far: 180
    })
    soleil.shadow.camera.updateProjectionMatrix()
  }

  /* ---- Les tanukis ---- */
  function habiller(t: Tanuki): void {
    const geste: GesteDAgent = t.d.enCours ? 'ecrit' : 'salue'
    const cle = `${t.d.animal}|${t.d.tenue ?? ''}|${geste}`
    if (t.geste === cle) return
    t.geste = cle
    plancheDeLAgent(t.d.animal, t.d.tenue, geste).then(
      (planche) => {
        if (t.geste !== cle || !tanukis.includes(t)) return
        t.texture?.dispose()
        // Chacun avance à son rythme : la même image, mais son propre décalage.
        t.texture = planche.clone()
        t.texture.repeat.set(1 / COLONNES, 1)
        t.corps.material.map = t.texture
        t.corps.material.visible = true
        t.corps.material.needsUpdate = true
      },
      (e) => console.warn('[ville] personnage indisponible :', e)
    )
  }
  function retirer(t: Tanuki): void {
    t.texture?.dispose()
    t.corps.material.dispose()
    t.corps.removeFromParent()
  }
  function asseoir(): void {
    const avant = new Map(tanukis.map((t) => [t.d.cle, t]))
    const { places, taille } = pays
      ? placesDesTanukis(Math.min(liste.length, NUAGES_MAX), pays)
      : { places: [], taille: 1 }
    tanukis = places.map((place, i) => {
      const d = liste[i]
      const connu = avant.get(d.cle)
      avant.delete(d.cle)
      if (connu) {
        Object.assign(connu, { d, place })
        return connu
      }
      const corps = new Mesh(
        feuilleDeTanuki,
        new MeshBasicMaterial({ transparent: true, alphaTest: 0.3, visible: false, fog: false })
      )
      scene.add(corps)
      return { d, corps, texture: null, geste: '', place, position: place.clone(), taille }
    })
    avant.forEach(retirer)
    tanukis.forEach(habiller)
    nuages.count = tanukis.length
    const couleur = new Color()
    tanukis.forEach((t, i) => nuages.setColorAt(i, couleur.set(t.d.couleur)))
    if (nuages.instanceColor) nuages.instanceColor.needsUpdate = true
  }

  /** Une étiquette par étage le plus rempli : le pourcentage écrit, et la classe ou la fonction. */
  function nommer(): void {
    for (const e of etiquettes) e.el.remove()
    etiquettes = []
    if (montree === null) return
    const mieux = [...allumes].sort((a, b) => b.lignes - a.lignes)
    const parTour = mieux.length < 3 ? 3 : 1
    for (const { batiment: b, connu, part, etages } of mieux) {
      const haut = (y: number): Vector3 => b.pied.clone().setY(b.pied.y + y)
      const nom = b.fichier.chemin.slice(b.fichier.chemin.lastIndexOf('/') + 1)
      const poser = (p: string, mot: string, y: number): void => {
        const point = haut(y)
        const e = etiquette('ville__part', ` ${mot}`, () => point, [-9, -28, 11, -47, 31, 51])
        const fort = document.createElement('b')
        fort.textContent = p
        e.el.prepend(fort)
        etiquettes.push(e)
      }
      const parBloc = b.etages.map((e, i) => ({ e, part: etages[i] })).filter((x) => x.part > 0)
      if (!connu) poser('?', nom, b.hauteur + 0.6)
      else if (b.etages[0].bloc === null || !parBloc.length)
        poser(pourcent(part), nom, b.hauteur + 0.6)
      else
        parBloc
          .sort((x, y) => y.part * y.e.lignes - x.part * x.e.lignes)
          .slice(0, parTour)
          .forEach(({ e, part: p }) => poser(pourcent(p), e.nom || nom, e.y + e.h / 2))
    }
    for (const e of etiquettes.splice(ETIQUETTES_MAX)) e.el.remove()
  }

  function eclairer(): void {
    if (!ville) return
    const lueurs = liste
      .filter((d) => montree === null || d.cle === montree)
      .map((d) => ({ cle: d.cle, couleur: new Color(d.couleur), fichiers: d.fichiers }))
    const poids = (n: readonly number[] | null): number => n?.reduce((s, x) => s + x, 0) ?? 0.5
    const parPoids = (d: DemandeEnScene): string[] =>
      [...d.fichiers].sort((a, b) => poids(b[1]) - poids(a[1])).map(([cle]) => cle)
    // La demande montrée d'abord, puis les autres du jour : ce qu'elles ont écrit habite la ville.
    const ordre = [...liste].sort((a, b) => Number(b.cle === montree) - Number(a.cle === montree))
    ville.habiter([...new Set(ordre.flatMap(parPoids))])
    allumes = ville.allumer(lueurs)
    temps.uAllume.value = 0
    rendu.shadowMap.needsUpdate = true
    nommer()
    aRanger = true
  }

  /* ---- L'arc de lumière du tanuki montré vers chacun de ses bâtiments ---- */
  const objet = new Object3D()
  const teinte = new Color()
  const pixel = (p: Vector3): number =>
    (2 * Math.tan((camera.fov * Math.PI) / 360) * p.distanceTo(camera.position)) / hauteur
  function arcs(): void {
    perles.count = 0
    const s = temps.uAllume.value
    const t = montree === null ? undefined : tanukis.find((x) => x.d.cle === montree)
    if (!t || s > 3.4) return
    const depart = t.position.clone().setY(t.position.y + 0.2 * t.taille)
    for (const x of [...allumes].sort((a, b) => b.lignes - a.lignes).slice(0, 9)) {
      const avance = doux((s - x.depart + 0.35) / 0.4)
      const but = x.batiment.pied.clone()
      but.y += x.batiment.hauteur * Math.max(0.12, x.part)
      but.z += 0.6
      const sommet = depart.clone().lerp(but, 0.5)
      sommet.y += depart.distanceTo(but) * 0.28 + 0.6
      for (let j = 0; j <= 30 && j / 30 <= avance && perles.count < PERLES_MAX; j += 1) {
        const u = j / 30
        objet.position
          .set(0, 0, 0)
          .addScaledVector(depart, (1 - u) ** 2)
          .addScaledVector(sommet, 2 * u * (1 - u))
          .addScaledVector(but, u * u)
        const vif = Math.max(0, 1 - Math.abs(((s * 0.7) % 1) - u) * 6)
        objet.quaternion.identity()
        objet.scale.setScalar(pixel(objet.position) * (1.5 + 1.8 * vif))
        objet.updateMatrix()
        perles.setMatrixAt(perles.count, objet.matrix)
        perles.setColorAt(perles.count, teinte.set(vif > 0.3 ? 0xfffbe0 : t.d.couleur))
        perles.count += 1
      }
    }
    perles.instanceMatrix.needsUpdate = true
    if (perles.instanceColor) perles.instanceColor.needsUpdate = true
  }

  const immobile = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  function animer(dt: number): void {
    const s = temps.uTemps.value
    const taille = pays ? placesDesTanukis(tanukis.length, pays).taille : 1
    tanukis.forEach((t, i) => {
      const seul = t.d.cle === montree
      v.copy(t.place)
      if (!immobile) {
        v.x += Math.sin(s * 0.35 + i * 1.7) * 0.16 * taille
        v.y += Math.sin(s * 0.9 + i * 1.3) * 0.13 * taille
      }
      t.position.lerp(v, 1 - Math.exp(-dt * 7))
      t.taille += (taille * (seul ? 1.3 : 1) - t.taille) * Math.min(1, dt * 9)
      objet.position.copy(t.position)
      objet.quaternion.copy(camera.quaternion)
      objet.scale.setScalar(0.92 * t.taille)
      objet.updateMatrix()
      nuages.setMatrixAt(i, objet.matrix)
      const saut = seul && !immobile ? Math.abs(Math.sin(s * 4.2)) * 0.16 : 0
      const h = HAUTEUR_TANUKI * t.taille
      t.corps.position
        .set(0, (0.2 + saut) * t.taille, 0.75 * t.taille)
        .applyQuaternion(camera.quaternion)
        .add(t.position)
      t.corps.quaternion.copy(camera.quaternion)
      t.corps.scale.set(h * PROPORTION_AGENT, h, 1)
      const vit = !immobile && (t.d.enCours || seul)
      if (t.texture)
        t.texture.offset.x = vit
          ? (Math.floor(s * (t.d.enCours ? 13 : 9)) % COLONNES) / COLONNES
          : 0
    })
    nuages.instanceMatrix.needsUpdate = true
  }

  const ecran = (p: Vector3): { x: number; y: number; devant: boolean } => {
    w.copy(p).project(camera)
    return {
      x: (w.x * 0.5 + 0.5) * largeur,
      y: (0.5 - w.y * 0.5) * hauteur,
      devant: w.z < 1
    }
  }
  /** Le rectangle qu'un tanuki et son nuage occupent à l'écran. */
  function boite(t: Tanuki): [number, number, number, number] {
    const p = ecran(t.position)
    const k = t.taille / pixel(t.position)
    return [p.x - k * 0.85, p.y - k * 1.7, k * 1.7, k * 2.2]
  }
  function ranger(): void {
    const pris = tanukis.map(boite)
    const libre = largeur - bords.droite
    // Les noms des quartiers passent en dernier : ils s'effacent devant les parts et les autres villes.
    const parRang = [
      ...etiquettes,
      ...ecriteaux.filter((x) => x.projet),
      ...ecriteaux.filter((x) => !x.projet)
    ]
    for (const e of parRang) {
      e.cadre = null
      e.large ||= e.el.offsetWidth
      const p = ecran(e.ou())
      const x = Math.max(4, Math.min(libre - e.large - 4, p.x - e.large / 2))
      if (p.devant && p.x > -20 && p.x < libre + 20)
        for (const ecart of e.ecarts) {
          const y = p.y + ecart
          const dedans = y > bords.haut * 0.7 && y < hauteur - bords.bas - 20
          const seul = pris.every(
            ([a, b, l, h]) =>
              x >= a + l + 3 || x + e.large + 3 <= a || y >= b + h + 1 || y + 20 <= b
          )
          if (!dedans || !seul) continue
          e.cadre = [x, y, e.large, 20]
          break
        }
      e.el.style.visibility = e.cadre ? 'visible' : 'hidden'
      if (!e.cadre) continue
      pris.push(e.cadre)
      e.el.style.transform = `translate(${x.toFixed(1)}px, ${e.cadre[1].toFixed(1)}px)`
    }
  }

  /* ---- La boucle ---- */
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

  function boucle(maintenant: number): void {
    if (!actif) return
    prochaine = requestAnimationFrame(boucle)
    const reveille = maintenant - dernierGeste < CALME_MS || temps.uAllume.value < 2
    const alors = vive.doitDessiner(maintenant)
    const repos = calme.doitDessiner(maintenant)
    const seul = absent.doitDessiner(maintenant)
    const du = fenetreAuRepos() ? seul : reveille ? alors : repos
    if (document.hidden || !largeur || !ville || !pays || !mer || !du) return
    const dt = Math.min(0.1, (maintenant - derniere) / 1000)
    derniere = maintenant
    if (reveille) surveiller(dt)
    const debut = performance.now()
    temps.uTemps.value += dt
    temps.uAllume.value += dt
    if (!cadre) cadrer()
    if (!cadre) return
    const suivre = sauter ? 1 : 1 - Math.exp(-dt * 6)
    v.copy(cadre.cible).addScaledVector(direction(), cadre.distance * zoom)
    if (
      sauter ||
      position.distanceToSquared(v) > 0.0004 ||
      regard.distanceToSquared(cadre.cible) > 0.0004
    )
      // prettier-ignore
      aRanger = true
    position.lerp(v, suivre)
    regard.lerp(cadre.cible, suivre)
    sauter = false
    camera.position.copy(position)
    camera.lookAt(regard)
    camera.updateMatrixWorld()
    const distance = position.distanceTo(regard)
    brume.near = distance + 15
    brume.far = distance + 270
    ;(mer.material.uniforms.uBrume.value as Vector2).set(distance + 96, 1500)
    for (const o of debout)
      o.rotation.y = Math.atan2(camera.position.x - o.position.x, camera.position.z - o.position.z)
    animer(dt)
    arcs()
    if (aRanger) {
      aRanger = false
      ranger()
    }
    image.dessiner(scene, camera, regard, mer, ciel)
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
    camera.aspect = l / h
    camera.updateProjectionMatrix()
    dimensionner()
    cadrer()
    sauter = true
  }
  const observateur = new ResizeObserver(mesurer)
  observateur.observe(toile)

  /* ---- Tourner en glissant, s'approcher à la molette ---- */
  const ecoute = new AbortController()
  let prise: { x: number; y: number; lacet: number; tangage: number } | null = null
  toile.addEventListener(
    'pointerdown',
    (e) => {
      prise = { x: e.clientX, y: e.clientY, lacet, tangage }
      toile.setPointerCapture(e.pointerId)
    },
    { signal: ecoute.signal }
  )
  toile.addEventListener(
    'pointermove',
    (e) => {
      dernierGeste = performance.now()
      if (!prise || !e.buttons) return
      lacet = Math.max(-0.75, Math.min(0.75, prise.lacet - (e.clientX - prise.x) * 0.005))
      tangage = Math.max(-0.05, Math.min(0.6, prise.tangage + (e.clientY - prise.y) * 0.004))
    },
    { signal: ecoute.signal }
  )
  toile.addEventListener('pointerup', () => (prise = null), { signal: ecoute.signal })
  toile.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      dernierGeste = performance.now()
      const avant = zoom
      zoom = Math.max(0.3, Math.min(1.35, zoom * Math.exp(e.deltaY * 0.0011)))
      // On s'approche de ce que la souris montre, et on revient au centre en reculant.
      if (!cadre || !ville || zoom === avant) return
      if (zoom >= 1) return cadrer()
      const r = toile.getBoundingClientRect()
      souris.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2)
      visee.setFromCamera(souris, camera)
      const touche = visee.intersectObject(ville.touchable, false)[0]?.point
      if (touche && zoom < avant) cadre.cible.lerp(touche, 1 - zoom / avant)
    },
    { signal: ecoute.signal, passive: false }
  )

  const visee = new Raycaster()
  const souris = new Vector2()

  return {
    poser(quartiers, autour) {
      voisines = autour
      const neuve = JSON.stringify([
        quartiers.map((q) => [q.nom, Math.round(Math.sqrt(q.fichiers.length) * 0.6)]),
        autour.map((x) => x.cle)
      ])
      if (neuve !== signature) {
        signature = neuve
        batirLeDecor(quartiers)
        asseoir()
        cadre = null
        sauter = true
      } else ville?.quartiers.forEach((q, i) => (q.fichiers = quartiers[i].fichiers))
      for (const e of ecriteaux) {
        const voisine = autour.find((x) => x.cle === e.projet)
        if (!voisine || e.el.textContent === voisine.libelle) continue
        e.el.textContent = voisine.libelle
        e.large = 0
      }
      eclairer()
    },
    demandes(nouvelles, seule) {
      const memes =
        nouvelles.length === liste.length && nouvelles.every((d, i) => d.cle === liste[i].cle)
      liste = nouvelles
      montree = seule
      asseoir()
      if (!memes) cadre = null
      dernierGeste = performance.now()
      eclairer()
    },
    marges(m) {
      bords = m
      cadre = null
    },
    cibleSous(clientX, clientY) {
      if (!ville || !pays || !largeur) return null
      const r = toile.getBoundingClientRect()
      const x = clientX - r.left
      const y = clientY - r.top
      const dedans = ([a, b, l, h]: readonly number[]): boolean =>
        x >= a && x <= a + l && y >= b && y <= b + h
      const ecriteau = ecriteaux.find((e) => e.projet && e.cadre && dedans(e.cadre))
      if (ecriteau?.projet) return { projet: ecriteau.projet }
      const [proche] = tanukis
        .filter((t) => dedans(boite(t)))
        .sort((a, b) => {
          const loin = (t: Tanuki): number => Math.abs(ecran(t.position).x - x)
          return loin(a) - loin(b)
        })
      if (proche) return { demande: proche.d.cle }
      souris.set((x / largeur) * 2 - 1, 1 - (y / hauteur) * 2)
      visee.setFromCamera(souris, camera)
      const touche = visee.intersectObject(ville.touchable, false)[0]
      const tour: Batiment | null =
        touche?.instanceId === undefined ? null : ville.batimentDe(touche.instanceId)
      if (tour) return { fichier: tour.fichier.cle }
      const [ile] = pays.iles
        .map((i) => ({
          cle: i.cle,
          loin:
            visee.ray.distanceToPoint(v.copy(i.centre).setY(i.centre.y + i.hauteur * 0.4)) / i.rayon
        }))
        .filter((i) => i.loin < 1)
        .sort((a, b) => a.loin - b.loin)
      return ile ? { projet: ile.cle } : null
    },
    recadrer() {
      lacet = tangage = 0
      zoom = 1
      cadre = null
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
      tanukis.forEach(retirer)
      tanukis = []
      pays?.rivage.profondeur.dispose()
      for (const g of [decor, nuages, perles, ciel]) liberer(g)
      feuilleDeTanuki.dispose()
      bruits.plan.dispose()
      bruits.volume.dispose()
      image.liberer()
      soleil.dispose()
      reperes.replaceChildren()
      libererMoteur3d(rendu)
    }
  }
}
