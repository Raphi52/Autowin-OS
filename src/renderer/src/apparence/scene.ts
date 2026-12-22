/**
 * LE FOND EN MOUVEMENT : une toile derrière toute l'application, qui ne doit jamais coûter au travail.
 *  - trente images par seconde au plus, et aucune hors de l'Accueil, fenêtre cachée, ou fenêtre sans le
 *    focus que la souris a quittée depuis `REGARD_MS` : le dessin s'arrête alors sur son image ;
 *  - sans carte graphique (Bureau à distance, poste nu), UNE image fixe : l'animer chargerait le
 *    processeur ;
 *  - une carte trop lente rend d'abord moins de points, puis moins d'images par seconde ;
 *  - changer de fond ne fige pas la page : le dessin se compile en arrière-plan (`compileAsync`) et la
 *    carte est chronométrée sans l'attendre (`EXT_disjoint_timer_query_webgl2`).
 * Ce fichier et three.js ne se chargent qu'une fois un fond animé choisi (import() de FondTableau.tsx).
 */
import { LinearSRGBColorSpace, Mesh, Points, Texture, WebGLRenderer, type Material } from 'three'
import { libererMoteur3d } from '../components/moteur-3d-liberation'
import { FONDS_ANIMES } from './fonds'
import { creerDecor } from './matieres'
import { creerTableau } from './tableau'

export interface FondAnime {
  /** Faux : l'Accueil n'est pas affiché, le dessin s'arrête là où il est. */
  animer(oui: boolean): void
  detruire(): void
}

const IMAGE_MS = 1000 / 30
/** Durée de l'élan d'un clic, en secondes. */
const ELAN = 3.2
/** Nombre de points calculés au plus par image. */
const POINTS = 2.2e6
/** Budget (ms) d'une image à 30 images/s, mesuré jusqu'à ce que la carte ait fini. */
const LENT = 14

/** À définition minimale, espacer les images à coût égal par seconde, sans figer le décor. */
export const intervalleFond = (ms: number): number => IMAGE_MS * Math.max(1, ms / LENT)

/** Une souris passée sur l'app garde le fond animé ce temps-là, même fenêtre sans le focus. */
export const REGARD_MS = 10_000

/** Quelqu'un regarde-t-il le fond ? Fenêtre active, ou souris passée il y a moins de REGARD_MS. */
export const regarde = (focus: boolean, maintenant: number, survol: number): boolean =>
  focus || maintenant - survol < REGARD_MS

/** Vrai quand le dessin est calculé par le processeur, faute de carte graphique. */
export const sansCarte = (nom: string): boolean =>
  /swiftshader|llvmpipe|software|basic render/i.test(nom)

/** Un clic sur un panneau ou un bouton ne lance pas l'élan du fond : il n'est pas pour lui. */
const SUR_UN_PANNEAU = 'button, a, input, textarea, select, .rail, .home-tile, .view-page, [role]'

/** Lève sans WebGL ou sans l'image d'une peinture : la page garde alors sa peinture immobile. */
export async function creerFond(toile: HTMLCanvasElement, code: string): Promise<FondAnime> {
  const fond = FONDS_ANIMES[code]
  if (!fond) throw new Error(`fond inconnu : ${code}`)
  const decor = fond.matiere === 'tableau' ? await creerTableau(code, fond.vie) : creerDecor(fond)
  const rendu = new WebGLRenderer({
    canvas: toile,
    antialias: true,
    powerPreference: 'low-power'
  })
  rendu.outputColorSpace = LinearSRGBColorSpace
  await rendu.compileAsync(decor.scene, decor.camera)
  const u = decor.uniformes
  const gl = rendu.getContext() as WebGL2RenderingContext
  const infos = gl.getExtension('WEBGL_debug_renderer_info')
  let fixe = sansCarte(String(gl.getParameter(infos ? infos.UNMASKED_RENDERER_WEBGL : gl.RENDERER)))
  let actif = true
  let finesse = 1
  let demande = 0
  let precedente = 0
  let t = 6
  let depart = -ELAN
  let largeur = 0
  let hauteur = 0
  let mesures: number[] = []
  let survol = -Infinity
  const vu = (): boolean => regarde(document.hasFocus(), performance.now(), survol)
  const but = { x: 0, y: 0 }

  function dessiner(): void {
    const elan = (t - depart) / ELAN
    u.t.value = t
    u.o.value = elan >= 0 && elan < 1 ? 1 - elan : 0
    decor.avancer?.(t, toile.height)
    rendu.render(decor.scene, decor.camera)
  }

  function mesurer(): void {
    largeur = window.innerWidth
    hauteur = window.innerHeight
    if (largeur < 40 || hauteur < 40) return
    rendu.setPixelRatio(
      Math.min(
        1.5,
        window.devicePixelRatio || 1,
        Math.sqrt((POINTS * finesse) / (largeur * hauteur))
      )
    )
    rendu.setSize(largeur, hauteur, false)
    u.cote.value = decor.camera.aspect = largeur / hauteur
    decor.camera.updateProjectionMatrix()
    // Changer la taille efface la toile : elle se redessine aussitôt, sinon le fond clignote.
    dessiner()
  }

  /** Les premières images déterminent la définition, puis la cadence du fond. */
  let intervalle = IMAGE_MS
  let juge = false
  let definition = 0
  function juger(ms: number): void {
    mesures.push(ms)
    if (mesures.length < 8) return
    const milieu = mesures.slice(2).sort((a, b) => a - b)[3]
    mesures = []
    if (milieu > LENT && finesse > 0.3) {
      finesse *= 0.5
      definition++
      mesurer()
      return
    }
    intervalle = intervalleFond(milieu)
    juge = true
    // Lisible dans la page : ce que coûte une image sur ce poste, et la cadence qui en découle.
    toile.dataset.image = `${milieu.toFixed(1)} ms, une toutes les ${Math.round(intervalle)} ms`
  }

  // Le temps d'une image se lit quelques images plus tard, sans l'attendre. Une mesure prise à
  // l'ancienne définition, ou pendant que la carte changeait de régime (disjoint), ne compte pas.
  const chrono = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number
    GPU_DISJOINT_EXT: number
  } | null
  let enCours: { requete: WebGLQuery; definition: number }[] = []
  function relever(): void {
    if (!chrono) return
    const perturbee = gl.getParameter(chrono.GPU_DISJOINT_EXT) as boolean
    while (enCours[0] && gl.getQueryParameter(enCours[0].requete, gl.QUERY_RESULT_AVAILABLE)) {
      const mesure = enCours.shift()
      if (!mesure) return
      const ns = gl.getQueryParameter(mesure.requete, gl.QUERY_RESULT) as number
      gl.deleteQuery(mesure.requete)
      if (!juge && !perturbee && mesure.definition === definition) juger(ns / 1e6)
    }
  }

  const temoin = new Uint8Array(4)
  function tourner(instant: number): void {
    demande = 0
    if (fixe || !actif || document.hidden || !vu()) return
    demande = requestAnimationFrame(tourner)
    if (instant - precedente < intervalle - 4) return
    const dt = Math.min(Math.max(100, intervalle), instant - precedente) / 1000
    precedente = instant
    if (largeur < 40 || hauteur < 40) return
    t += dt
    const suivre = 1 - Math.exp(-dt * 4)
    const s = u.s.value
    s.set(s.x + (but.x - s.x) * suivre, s.y + (but.y - s.y) * suivre)
    if (juge) {
      dessiner()
      return
    }
    if (chrono) {
      relever()
      const requete = gl.createQuery()
      gl.beginQuery(chrono.TIME_ELAPSED_EXT, requete)
      dessiner()
      gl.endQuery(chrono.TIME_ELAPSED_EXT)
      enCours.push({ requete, definition })
      return
    }
    // Sans chronomètre, lire un point attend que la carte ait fini : sinon on ne mesure que l'envoi.
    const debut = performance.now()
    dessiner()
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, temoin)
    juger(performance.now() - debut)
  }

  const reveiller = (): void => {
    if (!demande && !fixe && actif && !document.hidden && vu())
      demande = requestAnimationFrame(tourner)
  }
  // La toile est sous toute l'app et ne reçoit aucun clic : les gestes se lisent sur la fenêtre.
  const suivreSouris = (e: PointerEvent): void => {
    if (!actif) return
    survol = performance.now()
    reveiller()
    but.x = (e.clientX / largeur) * 2 - 1
    but.y = 1 - (e.clientY / hauteur) * 2
  }
  /** Un clic donne un élan à la matière, à l'endroit du clic. */
  const elancer = (e: PointerEvent): void => {
    if (!actif || (e.target instanceof Element && e.target.closest(SUR_UN_PANNEAU))) return
    u.oc.value.set(e.clientX / hauteur, 1 - e.clientY / hauteur)
    depart = t
  }
  const perdre = (e: Event): void => {
    e.preventDefault()
    fixe = true
    toile.hidden = true
  }

  window.addEventListener('resize', mesurer)
  window.addEventListener('pointermove', suivreSouris, { passive: true })
  window.addEventListener('pointerdown', elancer, { passive: true })
  document.addEventListener('visibilitychange', reveiller)
  window.addEventListener('focus', reveiller)
  toile.addEventListener('webglcontextlost', perdre)
  mesurer()
  toile.dataset.mouvement = fixe ? 'fixe' : 'anime'
  reveiller()

  return {
    animer(oui) {
      actif = oui
      reveiller()
    },
    detruire() {
      fixe = true
      cancelAnimationFrame(demande)
      window.removeEventListener('resize', mesurer)
      window.removeEventListener('pointermove', suivreSouris)
      window.removeEventListener('pointerdown', elancer)
      document.removeEventListener('visibilitychange', reveiller)
      window.removeEventListener('focus', reveiller)
      toile.removeEventListener('webglcontextlost', perdre)
      for (const { requete } of enCours) gl.deleteQuery(requete)
      enCours = []
      decor.scene.traverse((objet) => {
        if (!(objet instanceof Mesh || objet instanceof Points)) return
        objet.geometry.dispose()
        ;(objet.material as Material).dispose()
      })
      for (const { value } of Object.values(u)) if (value instanceof Texture) value.dispose()
      libererMoteur3d(rendu)
    }
  }
}
