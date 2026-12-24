/**
 * LE DESSIN D'UN FOND : une toile derrière toute l'application, qui ne doit jamais coûter au travail.
 *  - UNE image, redessinée seulement quand la fenêtre change de taille : aucune boucle, aucun geste
 *    écouté ;
 *  - choisir un fond ne fige pas la page : le dessin se compile en arrière-plan (`compileAsync`).
 * Ce fichier et three.js ne se chargent qu'une fois un fond choisi (import() de FondTableau.tsx).
 */
import { LinearSRGBColorSpace, Mesh, Points, Texture, WebGLRenderer, type Material } from 'three'
import { libererMoteur3d } from '../components/moteur-3d-liberation'
import { FONDS_DESSINES } from './fonds'
import { creerDecor } from './matieres'
import { creerTableau } from './tableau'

/** Nombre de points calculés au plus : il borne la mémoire que l'image garde sur la carte graphique. */
const POINTS = 2.2e6

/**
 * Dessine le fond sur la toile et rend de quoi le libérer.
 * Lève sans WebGL ou sans l'image d'une peinture : la page garde alors son image de repli.
 */
export async function dessinerFond(toile: HTMLCanvasElement, code: string): Promise<() => void> {
  const fond = FONDS_DESSINES[code]
  if (!fond) throw new Error(`fond inconnu : ${code}`)
  const decor = fond.matiere === 'tableau' ? await creerTableau(code, fond.vie) : creerDecor(fond)
  const rendu = new WebGLRenderer({
    canvas: toile,
    antialias: true,
    powerPreference: 'low-power'
  })
  rendu.outputColorSpace = LinearSRGBColorSpace
  await rendu.compileAsync(decor.scene, decor.camera)

  function dessiner(): void {
    const largeur = window.innerWidth
    const hauteur = window.innerHeight
    // Fenêtre réduite : rien à voir, et une toile sans surface ne se dessine pas.
    if (largeur < 40 || hauteur < 40) return
    rendu.setPixelRatio(
      Math.min(1.5, window.devicePixelRatio || 1, Math.sqrt(POINTS / (largeur * hauteur)))
    )
    rendu.setSize(largeur, hauteur, false)
    decor.uniformes.cote.value = decor.camera.aspect = largeur / hauteur
    decor.camera.updateProjectionMatrix()
    decor.cadrer?.(toile.height)
    rendu.render(decor.scene, decor.camera)
  }
  // En style et non par `hidden` : `.decor-de-fond canvas` (theme.css) écrit son propre `display`.
  const cacher = (): void => {
    toile.style.display = 'none'
  }

  window.addEventListener('resize', dessiner)
  toile.addEventListener('webglcontextlost', cacher)
  dessiner()

  return () => {
    window.removeEventListener('resize', dessiner)
    toile.removeEventListener('webglcontextlost', cacher)
    decor.scene.traverse((objet) => {
      if (!(objet instanceof Mesh || objet instanceof Points)) return
      objet.geometry.dispose()
      ;(objet.material as Material).dispose()
    })
    for (const { value } of Object.values(decor.uniformes))
      if (value instanceof Texture) value.dispose()
    libererMoteur3d(rendu)
  }
}
