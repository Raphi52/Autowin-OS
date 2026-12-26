/**
 * LA VILLE EN 3D — une baie, des quartiers sur pilotis, des immeubles à toits d'ardoise.
 *
 * Un étage à la couleur de la demande qui l'a posé. Prouvé : murs de papier et fenêtres éclairées ;
 * sans preuve ou refusé : la charpente seule, sous un toit rouge si le refus est le dernier mot ; en cours : translucide, il monte sous les yeux.
 *
 * Tout ce qui se répète passe par des InstancedMesh : une ville de 600 fichiers et 1 500 étages tient
 * en une trentaine d'appels de dessin. La boucle s'arrête quand la ville n'est pas à l'écran.
 *
 * Les couleurs sont celles de la peinture de l'Accueil : un décor, qui ne suit aucun thème.
 */
import {
  AmbientLight,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  Fog,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Sprite,
  SpriteMaterial,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
  type Material
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { AnimalAgent, TenueAgent } from '../../../shared/quartier-presence'
import type { StatutDemande } from '../../../shared/carte-des-besoins'
import { libererMoteur3d } from '../components/moteur-3d-liberation'
import { teinteDeLaDemande, type PlanDeVille } from './plan-de-ville'
import {
  eau,
  facadeEnCharpente,
  facadeFinie,
  halo,
  hasard,
  planches,
  toitJaponais,
  tuiles
} from './ville-matieres'
import { COLONNES, plancheDeLAgent, PROPORTION_AGENT, type GesteDAgent } from './ville-agents'

export interface AgentEnVille {
  id: string
  /** L'immeuble où il travaille ; `null` = il attend sur le quai. */
  chemin: string | null
  geste: GesteDAgent
  animal: AnimalAgent
  tenue: TenueAgent | null
}

export type CibleDeVille = { immeuble: number; rang: number } | { agent: string }

export interface SceneDeVille {
  poser(plan: PlanDeVille, demandes: readonly { cle: string; statut: StatutDemande }[]): void
  /** Montre les demandes d'avant ce rang ; `anime` : les étages neufs tombent du ciel. */
  montrer(jusqua: number, anime: boolean): void
  /** Les bords de la toile que couvrent les panneaux : la ville se centre dans ce qui reste. */
  marges(m: { haut: number; droite: number; bas: number }): void
  /** Garde leur couleur à ces seules demandes ; `null` = toutes. */
  isoler(rangs: ReadonlySet<number> | null): void
  survoler(cible: CibleDeVille | null): void
  agents(liste: readonly AgentEnVille[]): void
  cibleSous(clientX: number, clientY: number): CibleDeVille | null
  recadrer(): void
  activer(actif: boolean): void
  liberer(): void
}

const IMAGE_MS = 32
const CHUTE_MS = 620
const COTE = 0.82
const Y_EAU = -0.62
const TOITS = [0xeaf3ff, 0xd7e6f6, 0xe9e4f7, 0xd6efe2]
/** Le toit d'un fichier dont la dernière demande a été refusée : il se voit de loin. */
const TOIT_REFUSE = 0xff7d63
const PALE = new Color(0xe6ddcd)

type Matiere = 'plein' | 'charpente' | 'verre'
const MATIERE: Readonly<Record<StatutDemande, Matiere>> = {
  prouve: 'plein',
  'sans-preuve': 'charpente',
  refuse: 'charpente',
  'en-cours': 'verre'
}

const rebond = (k: number): number => {
  const u = Math.min(1, Math.max(0, k)) - 1
  return 1 + 2.1 * u * u * u + 1.1 * u * u
}

/** Lève sans WebGL : la vue le dit alors en clair. */
export function creerSceneDeVille(
  toile: HTMLCanvasElement,
  reperes: { quartiers: HTMLElement; agents: HTMLElement }
): SceneDeVille {
  const rendu = new WebGLRenderer({ canvas: toile, antialias: true, alpha: true })
  rendu.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  rendu.shadowMap.enabled = true
  rendu.shadowMap.type = PCFSoftShadowMap
  rendu.shadowMap.autoUpdate = false
  const scene = new Scene()
  const brume = new Fog(0xd6eef3, 30, 120)
  scene.fog = brume
  const camera = new PerspectiveCamera(32, 1, 0.1, 600)
  const orbite = new OrbitControls(camera, toile)
  orbite.enableDamping = true
  orbite.zoomToCursor = true
  orbite.screenSpacePanning = false
  orbite.minPolarAngle = 0.15
  orbite.maxPolarAngle = 1.42

  scene.add(new HemisphereLight(0xf4fbff, 0xcfae86, 1.5), new AmbientLight(0xfff3e0, 0.55))
  const soleil = new DirectionalLight(0xfff0d2, 2.3)
  soleil.castShadow = true
  soleil.shadow.mapSize.set(2048, 2048)
  soleil.shadow.bias = -0.0006
  soleil.shadow.normalBias = 0.03
  scene.add(soleil, soleil.target)

  const T = {
    eau: eau(),
    planches: planches(),
    fini: facadeFinie(),
    charpente: facadeEnCharpente(),
    tuiles: tuiles(),
    halo: halo()
  }
  T.tuiles.repeat.set(8, 2)
  const matieres = {
    eau: new MeshLambertMaterial({ map: T.eau }),
    planche: new MeshLambertMaterial({ map: T.planches }),
    bois: new MeshLambertMaterial({ color: 0x8a5a34 }),
    vermillon: new MeshLambertMaterial({ color: 0xc8452f }),
    noyer: new MeshLambertMaterial({ color: 0x3a2a24 }),
    roche: new MeshLambertMaterial({ color: 0x9c9a92, flatShading: true }),
    mousse: new MeshLambertMaterial({ color: 0x86a95c, flatShading: true }),
    fleurs: new MeshLambertMaterial({ color: 0xf6b7cb, flatShading: true }),
    lanterne: new MeshBasicMaterial({ color: 0xffdf9c }),
    toit: new MeshLambertMaterial({ map: T.tuiles, flatShading: true, side: DoubleSide }),
    auvent: new MeshLambertMaterial({ color: 0x62707f }),
    plein: new MeshLambertMaterial({ map: T.fini }),
    charpente: new MeshLambertMaterial({ map: T.charpente, alphaTest: 0.5, side: DoubleSide }),
    verre: new MeshLambertMaterial({ map: T.fini, transparent: true, opacity: 0.55 }),
    dalle: new MeshLambertMaterial({ color: 0xd9b98a }),
    ecume: new MeshBasicMaterial({
      map: T.halo,
      color: 0xf3fffc,
      transparent: true,
      opacity: 0.5,
      depthWrite: false
    })
  } satisfies Record<string, Material>
  const G = {
    boite: new BoxGeometry(1, 1, 1),
    etage: new BoxGeometry(COTE, 1, COTE).translate(0, 0.5, 0),
    poteau: new CylinderGeometry(0.07, 0.08, 1, 6),
    toit: toitJaponais(),
    rocher: new CylinderGeometry(0.62, 0.95, 0.7, 7),
    motte: new CylinderGeometry(0.55, 0.64, 0.16, 7),
    touffe: new IcosahedronGeometry(0.42, 1),
    plan: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  } satisfies Record<string, BufferGeometry>

  const mer = new Mesh(new PlaneGeometry(900, 900).rotateX(-Math.PI / 2), matieres.eau)
  T.eau.repeat.set(75, 75)
  mer.position.y = Y_EAU
  mer.receiveShadow = true
  scene.add(mer)

  let plan: PlanDeVille = { quartiers: [], immeubles: [], rayon: 4 }
  let demandes: readonly { cle: string; statut: StatutDemande }[] = []
  let jusqua = 0
  let isoles: ReadonlySet<number> | null = null
  let survol: CibleDeVille | null = null
  let sale = true
  let rayonCadre = 0
  /** Quand chaque étage est apparu : `chemin|demande`, pour qu'une relecture ne le refasse pas tomber. */
  let naissances = new Map<string, number>()
  let parChemin = new Map<string, number>()

  const decor = new Group()
  const batis = new Group()
  scene.add(decor, batis)
  let etages: Record<Matiere, InstancedMesh> | null = null
  let toits: InstancedMesh | null = null
  let auvents: InstancedMesh | null = null
  /** L'étage que dessine chaque instance : c'est ce que vise le pointeur. */
  const visees: Record<Matiere | 'toit', { immeuble: number; rang: number }[]> = {
    plein: [],
    charpente: [],
    verre: [],
    toit: []
  }

  const lueur = new Mesh(
    G.plan,
    new MeshBasicMaterial({
      map: T.halo,
      color: 0xffc94d,
      transparent: true,
      opacity: 0,
      depthWrite: false
    })
  )
  lueur.visible = false
  /** Un rai de lumière monte de l'immeuble en chantier : il se repère d'un bout à l'autre de la ville. */
  const rai = new Mesh(
    new CylinderGeometry(0.32, 0.5, 1, 12, 1, true).translate(0, 0.5, 0),
    new MeshBasicMaterial({
      color: 0xffdf8a,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: DoubleSide,
      fog: false
    })
  )
  rai.visible = false
  scene.add(lueur, rai)

  const m = new Matrix4()
  const c = new Color()
  const o = new Object3D()

  function vider(groupe: Group): void {
    for (const enfant of [...groupe.children]) {
      groupe.remove(enfant)
      if (enfant instanceof InstancedMesh) enfant.dispose()
      else if (enfant instanceof Mesh && enfant.userData.aLui) enfant.geometry.dispose()
    }
  }

  function repeter(
    geometrie: BufferGeometry,
    matiere: Material,
    places: readonly { x: number; y: number; z: number; l?: number; h?: number; p?: number }[]
  ): void {
    if (!places.length) return
    const maille = new InstancedMesh(geometrie, matiere, places.length)
    places.forEach((q, i) => {
      o.position.set(q.x, q.y, q.z)
      o.rotation.set(0, 0, 0)
      o.scale.set(q.l ?? 1, q.h ?? 1, q.p ?? 1)
      o.updateMatrix()
      maille.setMatrixAt(i, o.matrix)
    })
    maille.castShadow = true
    maille.receiveShadow = true
    maille.frustumCulled = false
    decor.add(maille)
  }

  /** Les quais, leurs pilotis, les ponts vermillon, les cerisiers et le torii. */
  function batirLeDecor(): void {
    vider(decor)
    const poteaux: { x: number; y: number; z: number; h: number }[] = []
    const bords: { x: number; y: number; z: number; l: number; h: number; p: number }[] = []
    const tabliers: typeof bords = []
    const garde: typeof bords = []
    const lanternes: typeof bords = []
    const rochers: { x: number; y: number; z: number }[] = []
    const touffes: { x: number; y: number; z: number; l: number; h: number; p: number }[] = []
    const alea = hasard(plan.quartiers.length * 97 + 5)
    plan.quartiers.forEach((q, i) => {
      const { x, z, largeur: l, profondeur: p } = q
      const dessus = new PlaneGeometry(l, p).rotateX(-Math.PI / 2)
      // Une lame garde la même largeur sur un grand et un petit quai.
      const uv = dessus.attributes.uv
      for (let k = 0; k < uv.count; k += 1) uv.setXY(k, uv.getX(k) * (l / 3), uv.getY(k) * (p / 3))
      const sol = new Mesh(dessus, matieres.planche)
      sol.userData.aLui = true
      sol.position.set(x, 0, z)
      sol.receiveShadow = true
      decor.add(sol)
      bords.push({ x, y: -0.1, z, l: l + 0.12, h: 0.18, p: p + 0.12 })
      const ecume = new Mesh(G.plan, matieres.ecume)
      ecume.position.set(x, Y_EAU + 0.02, z)
      ecume.scale.set(l * 1.35 + 1.6, 1, p * 1.35 + 1.6)
      decor.add(ecume)
      for (const s of [-1, 1]) {
        const nx = Math.max(1, Math.round(l / 1.8))
        for (let k = 0; k <= nx; k += 1)
          poteaux.push({ x: x - l / 2 + (l * k) / nx, y: -0.62, z: z + (s * p) / 2, h: 1.1 })
        const nz = Math.max(1, Math.round(p / 1.8))
        for (let k = 1; k < nz; k += 1)
          poteaux.push({ x: x + (s * l) / 2, y: -0.62, z: z - p / 2 + (p * k) / nz, h: 1.1 })
        lanternes.push({
          x: x + s * (l / 2 - 0.12),
          y: 0.42,
          z: z + p / 2 - 0.12,
          l: 0.17,
          h: 0.24,
          p: 0.17
        })
        bords.push({
          x: x + s * (l / 2 - 0.12),
          y: 0.15,
          z: z + p / 2 - 0.12,
          l: 0.07,
          h: 0.32,
          p: 0.07
        })
      }
      // Un pont vers le quai déjà posé le plus proche qui lui fait face : tout se rejoint à pied.
      let pont: { d: number; x: number; z: number; l: number; p: number } | null = null
      for (const r of plan.quartiers.slice(0, i)) {
        const dx = Math.abs(r.x - x) - (r.largeur + l) / 2
        const dz = Math.abs(r.z - z) - (r.profondeur + p) / 2
        const enX = dz < -0.9 && dx > 0
        if (!enX && !(dx < -0.9 && dz > 0)) continue
        const ecart = enX ? dx : dz
        if (pont && pont.d <= ecart) continue
        const milieu = (a: number, la: number, b: number, lb: number): number =>
          (Math.max(a - la / 2, b - lb / 2) + Math.min(a + la / 2, b + lb / 2)) / 2
        pont = enX
          ? {
              d: ecart,
              x: x + Math.sign(r.x - x) * (l / 2 + ecart / 2),
              z: milieu(z, p, r.z, r.profondeur),
              l: ecart + 0.3,
              p: 0.7
            }
          : {
              d: ecart,
              x: milieu(x, l, r.x, r.largeur),
              z: z + Math.sign(r.z - z) * (p / 2 + ecart / 2),
              l: 0.7,
              p: ecart + 0.3
            }
      }
      if (pont) {
        tabliers.push({ x: pont.x, y: -0.02, z: pont.z, l: pont.l, h: 0.12, p: pont.p })
        for (const s of [-1, 1])
          garde.push(
            pont.l > pont.p
              ? { x: pont.x, y: 0.24, z: pont.z + s * 0.33, l: pont.l, h: 0.07, p: 0.06 }
              : { x: pont.x + s * 0.33, y: 0.24, z: pont.z, l: 0.06, h: 0.07, p: pont.p }
          )
      }
      const cote = alea() > 0.5 ? 1 : -1
      const rx = x + cote * (l / 2 + 0.55)
      const rz = z - p / 2 - 0.45
      rochers.push({ x: rx, y: Y_EAU + 0.3, z: rz })
      poteaux.push({ x: rx, y: 0.6, z: rz, h: 1.2 })
      for (let k = 0; k < 6; k += 1) {
        const t = 0.75 + alea() * 0.7
        touffes.push({
          x: rx + (alea() - 0.5) * 0.95,
          y: 1.3 + alea() * 0.65,
          z: rz + (alea() - 0.5) * 0.95,
          l: t,
          h: t * 0.8,
          p: t
        })
      }
    })
    const devant = Math.max(0, ...plan.quartiers.map((q) => q.z + q.profondeur / 2))
    if (plan.quartiers.length) {
      const z = devant + 3.2
      for (const s of [-1, 1]) garde.push({ x: s * 1.1, y: 0.75, z, l: 0.22, h: 3, p: 0.22 })
      garde.push({ x: 0, y: 1.75, z, l: 2.7, h: 0.15, p: 0.18 })
      garde.push({ x: 0, y: 2.22, z, l: 3.3, h: 0.2, p: 0.26 })
      repeter(G.boite, matieres.noyer, [{ x: 0, y: 2.37, z, l: 3.5, h: 0.1, p: 0.34 }])
    }
    repeter(G.boite, matieres.bois, bords)
    repeter(G.poteau, matieres.bois, poteaux)
    repeter(G.boite, matieres.dalle, tabliers)
    repeter(G.boite, matieres.vermillon, garde)
    repeter(G.boite, matieres.lanterne, lanternes)
    repeter(G.rocher, matieres.roche, rochers)
    repeter(
      G.motte,
      matieres.mousse,
      rochers.map((r) => ({ ...r, y: r.y + 0.4 }))
    )
    repeter(G.touffe, matieres.fleurs, touffes)
  }

  function batirLesMailles(): void {
    vider(batis)
    const combien = Math.max(
      1,
      plan.immeubles.reduce((n, i) => n + i.etages.length, 0)
    )
    const maille = (g: BufferGeometry, mat: Material | Material[], n: number): InstancedMesh => {
      const im = new InstancedMesh(g, mat, n)
      im.instanceMatrix.setUsage(DynamicDrawUsage)
      im.frustumCulled = false
      im.castShadow = true
      im.receiveShadow = true
      im.count = 0
      // La couleur se déclare avant la première image, sinon le programme se compile sans elle.
      im.setColorAt(0, PALE)
      batis.add(im)
      return im
    }
    const murs = (mat: Material): Material[] => [mat, mat, matieres.dalle, matieres.dalle, mat, mat]
    etages = {
      plein: maille(G.etage, murs(matieres.plein), combien),
      charpente: maille(G.etage, murs(matieres.charpente), combien),
      verre: maille(G.etage, matieres.verre, combien)
    }
    etages.verre.castShadow = false
    toits = maille(G.toit, matieres.toit, Math.max(1, plan.immeubles.length))
    auvents = maille(G.boite, matieres.auvent, combien)
  }

  /** Repose chaque étage à sa place du moment. Rend vrai tant qu'un étage tombe encore. */
  function reposer(maintenant: number): boolean {
    if (!etages || !toits || !auvents) return false
    let enMouvement = false
    const compte: Record<Matiere, number> = { plein: 0, charpente: 0, verre: 0 }
    let nAuvents = 0
    let nToits = 0
    for (const liste of Object.values(visees)) liste.length = 0
    plan.immeubles.forEach((im, i) => {
      let y = 0
      let dernier = -1
      let ecrase = 1
      for (const rang of im.etages) {
        if (rang >= jusqua) break
        const d = demandes[rang]
        if (!d) continue
        const ne = naissances.get(`${im.chemin}|${d.cle}`) ?? -Infinity
        const k = (maintenant - ne) / CHUTE_MS
        if (k < 1) enMouvement = true
        if (k <= 0) continue
        const pose = k >= 1 ? 1 : rebond(k)
        const h = im.hauteurDEtage * Math.max(0.05, pose)
        const matiere = MATIERE[d.statut]
        const vise =
          survol !== null && 'immeuble' in survol && survol.immeuble === i && survol.rang === rang
        const eteint = isoles !== null && !isoles.has(rang)
        m.makeScale(vise ? 1.1 : 1, h - 0.05, vise ? 1.1 : 1)
        m.setPosition(im.x, y + (k < 1 ? (1 - Math.min(1, k * 1.4)) * 1.6 : 0), im.z)
        const n = compte[matiere]++
        etages![matiere].setMatrixAt(n, m)
        if (eteint) c.copy(PALE)
        else c.setHSL(teinteDeLaDemande(rang), 0.62, 0.62)
        if (vise) c.offsetHSL(0, 0.1, 0.1)
        etages![matiere].setColorAt(n, c)
        visees[matiere].push({ immeuble: i, rang })
        y += h
        m.makeScale(COTE + 0.14, 0.05, COTE + 0.14)
        m.setPosition(im.x, y - 0.03, im.z)
        auvents!.setMatrixAt(nAuvents, m)
        auvents!.setColorAt(nAuvents, eteint ? PALE : c.set(0xffffff))
        nAuvents += 1
        dernier = rang
        ecrase = Math.min(1, Math.max(0.05, k))
      }
      if (dernier < 0) return
      m.makeScale(0.86, 0.72 * (im.etages.length === 1 ? ecrase : 1), 0.86)
      m.setPosition(im.x, y - 0.01, im.z)
      toits!.setMatrixAt(nToits, m)
      // Une demande choisie peint aussi le toit de ses immeubles : un étage caché se retrouve d'en haut.
      const montre =
        isoles === null ? -1 : (im.etages.findLast((r) => r < jusqua && isoles!.has(r)) ?? -1)
      if (montre >= 0) c.setHSL(teinteDeLaDemande(montre), 0.8, 0.72)
      else if (isoles !== null) c.copy(PALE)
      else if (demandes[dernier].statut === 'refuse') c.setHex(TOIT_REFUSE)
      else c.setHex(TOITS[im.quartier % TOITS.length])
      toits!.setColorAt(nToits, c)
      visees.toit.push({ immeuble: i, rang: dernier })
      nToits += 1
    })
    for (const cle of ['plein', 'charpente', 'verre'] as const) etages[cle].count = compte[cle]
    toits.count = nToits
    auvents.count = nAuvents
    for (const im of [...Object.values(etages), toits, auvents]) {
      im.instanceMatrix.needsUpdate = true
      if (im.instanceColor) im.instanceColor.needsUpdate = true
      im.boundingSphere = null
    }
    rendu.shadowMap.needsUpdate = true
    return enMouvement
  }

  /* ---- Les agents ---- */
  interface Personnage {
    agent: AgentEnVille
    sprite: Sprite
    texture: Texture | null
    planche: string
    but: Vector3
  }
  const personnages = new Map<string, Personnage>()

  /** Plus la ville est grande, plus la caméra recule : l'agent grandit pour rester lisible. */
  const tailleDAgent = (): number => 2.5 * Math.max(1, plan.rayon / 11)

  function placeDe(agent: AgentEnVille, rang: number): Vector3 {
    const i = agent.chemin === null ? undefined : parChemin.get(agent.chemin.toLowerCase())
    if (i !== undefined) {
      const im = plan.immeubles[i]
      return new Vector3(im.x + 0.1, 0, im.z + 0.62)
    }
    const q = plan.quartiers[0]
    if (!q) return new Vector3(rang * 0.9, 0, 0)
    return new Vector3(q.x - q.largeur / 2 + 0.6 + rang * 0.8, 0, q.z + q.profondeur / 2 - 0.25)
  }

  function habiller(p: Personnage): void {
    const { animal, tenue, geste } = p.agent
    const cle = `${animal}|${tenue}|${geste}`
    if (p.planche === cle) return
    p.planche = cle
    void plancheDeLAgent(animal, tenue, geste)
      .then((source) => {
        if (p.planche !== cle || !personnages.has(p.agent.id)) return
        // Chaque personnage lit sa propre case de la planche partagée.
        p.texture?.dispose()
        p.texture = source.clone()
        p.texture.repeat.set(1 / COLONNES, 1)
        p.sprite.material.map = p.texture
        p.sprite.material.needsUpdate = true
        p.sprite.visible = true
      })
      .catch(() => {
        // Sans son dessin, l'agent garde son étiquette et sa lueur : la ville reste lisible.
        p.planche = ''
      })
  }

  function poserAgents(liste: readonly AgentEnVille[]): void {
    const vus = new Set(liste.map((a) => a.id))
    for (const [id, p] of personnages)
      if (!vus.has(id)) {
        scene.remove(p.sprite)
        p.texture?.dispose()
        p.sprite.material.dispose()
        personnages.delete(id)
      }
    liste.forEach((agent, rang) => {
      let p = personnages.get(agent.id)
      const but = placeDe(agent, rang)
      if (!p) {
        const sprite = new Sprite(
          // Dessiné par-dessus les tours : on cherche des yeux qui travaille, pas ce qui le cache.
          new SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false })
        )
        sprite.center.set(0.5, 0.18)
        sprite.renderOrder = 10
        sprite.position.copy(but)
        sprite.visible = false
        scene.add(sprite)
        p = { agent, sprite, texture: null, planche: '', but }
        personnages.set(agent.id, p)
      }
      p.agent = agent
      p.but = but
      p.sprite.scale.set(tailleDAgent() * PROPORTION_AGENT, tailleDAgent(), 1)
      habiller(p)
    })
  }

  /* ---- La caméra, les étiquettes, la boucle ---- */
  function cadrer(): void {
    const r = plan.rayon
    const libre = largeur ? (largeur - bords.droite) / (hauteur - bords.haut - bords.bas) : 1.4
    const large = Math.max(0.5, Math.min(1.7, libre))
    const distance =
      (r * 1.45) / Math.tan(MathUtils.degToRad(camera.fov / 2)) / Math.min(1.35, large)
    orbite.target.set(0, 0.4, r * 0.06)
    camera.position.set(distance * 0.36, distance * 0.47, distance * 0.81)
    orbite.minDistance = 4
    orbite.maxDistance = distance * 2.2
    brume.near = distance * 1.05
    brume.far = distance * 2.5
    soleil.position.set(-r * 1.1, r * 1.9 + 6, r * 0.9)
    const vue = soleil.shadow.camera
    vue.left = vue.bottom = -r * 1.6
    vue.right = vue.top = r * 1.6
    vue.far = r * 6 + 30
    vue.updateProjectionMatrix()
    orbite.update()
    rayonCadre = r
    sale = true
  }

  let largeur = 0
  let hauteur = 0
  function mesurer(): void {
    const l = toile.clientWidth
    const h = toile.clientHeight
    if (!l || !h || (l === largeur && h === hauteur)) return
    const premiere = largeur === 0
    largeur = l
    hauteur = h
    rendu.setSize(l, h, false)
    camera.aspect = l / h
    decaler()
    if (premiere) cadrer()
  }
  /** Décale l'image, pas la caméra : la ville tourne toujours autour de son centre. */
  let bords = { haut: 0, droite: 0, bas: 0 }
  function decaler(): void {
    if (!largeur) return
    camera.setViewOffset(
      largeur,
      hauteur,
      bords.droite / 2,
      (bords.bas - bords.haut) / 2,
      largeur,
      hauteur
    )
  }
  const observateur = new ResizeObserver(mesurer)
  observateur.observe(toile)

  const v = new Vector3()
  function ecran(x: number, y: number, z: number): { x: number; y: number } | null {
    v.set(x, y, z).project(camera)
    if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) return null
    return { x: ((v.x + 1) / 2) * largeur, y: ((1 - v.y) / 2) * hauteur }
  }
  function poserRepere(el: HTMLElement, p: { x: number; y: number } | null): void {
    el.style.visibility = p ? 'visible' : 'hidden'
    if (p)
      el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -50%)`
  }
  function poserLesReperes(): void {
    const pris: { x: number; y: number; l: number; h: number }[] = []
    // Les agents d'abord : le nom d'un quartier s'efface plutôt que de cacher celui qui y travaille.
    for (const el of reperes.agents.children as HTMLCollectionOf<HTMLElement>) {
      const position = personnages.get(el.dataset.agent ?? '')?.sprite.position
      const pied = position ? ecran(position.x, position.y, position.z) : null
      const tete = position
        ? ecran(position.x, position.y + tailleDAgent() * 1.12, position.z)
        : null
      poserRepere(el, tete)
      if (pied && tete)
        pris.push({ x: pied.x, y: (pied.y + tete.y) / 2, l: 70, h: pied.y - tete.y + 24 })
    }
    plan.quartiers.forEach((q, i) => {
      const el = reperes.quartiers.children[i] as HTMLElement | undefined
      if (!el) return
      let p = ecran(q.x, 0, q.z + q.profondeur / 2 + 0.45)
      const l = el.textContent ? el.textContent.length * 7 + 20 : 0
      // Deux noms qui se marchent dessus : le plus petit quartier se tait.
      if (
        p &&
        pris.some(
          (r) => Math.abs(r.x - p!.x) < (r.l + l) / 2 && Math.abs(r.y - p!.y) < (r.h + 20) / 2
        )
      )
        p = null
      if (p) pris.push({ ...p, l, h: 20 })
      poserRepere(el, p)
    })
  }

  let actif = false
  let image = 0
  let derniere = 0
  function boucle(temps: number): void {
    if (!actif) return
    image = requestAnimationFrame(boucle)
    if (document.hidden || temps - derniere < IMAGE_MS || !largeur) return
    const dt = Math.min(0.1, (temps - derniere) / 1000)
    derniere = temps
    orbite.update()
    T.eau.offset.set(temps * 0.0000035, temps * 0.000006)
    matieres.verre.opacity = 0.55 + 0.17 * Math.sin(temps / 420)
    if (sale) sale = reposer(performance.now())
    let auTravail: Personnage | null = null
    for (const p of personnages.values()) {
      p.sprite.position.lerp(p.but, 1 - Math.exp(-dt * 4))
      const pas = Math.floor(temps / (p.agent.geste === 'ecrit' ? 75 : 330)) % COLONNES
      if (p.texture) p.texture.offset.x = pas / COLONNES
      if (p.agent.geste === 'ecrit' && p.agent.chemin !== null) auTravail = p
    }
    lueur.visible = rai.visible = auTravail !== null
    if (auTravail) {
      const battement = 0.5 + 0.5 * Math.sin(temps / 260)
      lueur.position.set(auTravail.but.x - 0.1, 0.03, auTravail.but.z - 0.62)
      lueur.scale.setScalar(2.6 + battement * 0.7)
      ;(lueur.material as MeshBasicMaterial).opacity = 0.5 + battement * 0.4
      rai.position.copy(lueur.position)
      rai.scale.set(1, 6 + plan.rayon * 0.5, 1)
      rai.material.opacity = 0.22 + battement * 0.2
    }
    rendu.render(scene, camera)
    poserLesReperes()
  }

  const rayonDeVisee = new Raycaster()
  const souris = new Vector2()

  return {
    poser(nouveauPlan, nouvelles) {
      plan = nouveauPlan
      demandes = nouvelles
      parChemin = new Map(plan.immeubles.map((im, i) => [im.chemin.toLowerCase(), i]))
      survol = null
      batirLeDecor()
      batirLesMailles()
      if (Math.abs(plan.rayon - rayonCadre) > rayonCadre * 0.25) cadrer()
      poserAgents([...personnages.values()].map((p) => p.agent))
      sale = true
    },
    montrer(nouveau, anime) {
      const maintenant = performance.now()
      const suivantes = new Map<string, number>()
      let neufs = 0
      for (const im of plan.immeubles)
        for (const rang of im.etages) {
          if (rang >= nouveau || !demandes[rang]) continue
          const cle = `${im.chemin}|${demandes[rang].cle}`
          const connue = naissances.get(cle)
          suivantes.set(
            cle,
            connue ?? (anime ? maintenant + Math.min(700, 45 * neufs++) : -Infinity)
          )
        }
      naissances = suivantes
      jusqua = nouveau
      sale = true
    },
    isoler(rangs) {
      isoles = rangs
      sale = true
    },
    survoler(cible) {
      survol = cible
      sale = true
    },
    agents: poserAgents,
    cibleSous(clientX, clientY) {
      if (!etages || !toits) return null
      const r = toile.getBoundingClientRect()
      souris.set(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2)
      rayonDeVisee.setFromCamera(souris, camera)
      const touches = rayonDeVisee.intersectObjects(
        [
          etages.plein,
          etages.charpente,
          etages.verre,
          toits,
          ...[...personnages.values()].map((p) => p.sprite).filter((s) => s.visible)
        ],
        false
      )
      const premier = touches[0]
      if (!premier) return null
      for (const [id, p] of personnages) if (p.sprite === premier.object) return { agent: id }
      const n = premier.instanceId
      if (n === undefined) return null
      const cle =
        premier.object === toits
          ? 'toit'
          : (['plein', 'charpente', 'verre'] as const).find((k) => etages![k] === premier.object)
      return cle ? (visees[cle][n] ?? null) : null
    },
    marges(m) {
      bords = m
      decaler()
      cadrer()
    },
    recadrer: cadrer,
    activer(oui) {
      if (oui === actif) return
      actif = oui
      cancelAnimationFrame(image)
      if (!oui) return
      mesurer()
      image = requestAnimationFrame(boucle)
    },
    liberer() {
      actif = false
      cancelAnimationFrame(image)
      observateur.disconnect()
      orbite.dispose()
      poserAgents([])
      vider(decor)
      vider(batis)
      for (const g of Object.values(G)) g.dispose()
      mer.geometry.dispose()
      rai.geometry.dispose()
      for (const mat of [...Object.values(matieres), lueur.material as Material, rai.material])
        mat.dispose()
      for (const t of Object.values(T)) t.dispose()
      soleil.dispose()
      libererMoteur3d(rendu)
    }
  }
}
