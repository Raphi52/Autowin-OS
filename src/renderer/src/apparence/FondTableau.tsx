import { useEffect, useRef } from 'react'
import './apparence.css'

/**
 * LE FOND CHOISI, derrière toutes les vues sauf l'Accueil, qui garde le Quartier (`DecorDeFond`).
 *
 * C'est UNE image immobile : rien ne bouge derrière le travail. Le moteur (scene.ts et three.js) arrive après : d'ici là, et pour de bon sans WebGL, on voit
 * la même peinture posée sur le `body` par theme-tableaux.css. Une matière n'y est qu'une image floue :
 * c'est ce dessin qui la rend nette.
 */
export function FondTableau({
  code,
  visible
}: {
  code: string
  visible: boolean
}): React.JSX.Element {
  const hote = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const boite = hote.current
    if (!boite || typeof WebGL2RenderingContext === 'undefined') return
    // Une toile neuve à chaque fond : le contexte graphique d'une toile fermée ne se rouvre pas.
    const toile = document.createElement('canvas')
    toile.className = 'fond-tableau'
    boite.append(toile)
    let parti = false
    let liberer: (() => void) | null = null
    void import('./scene')
      .then(async ({ dessinerFond }) => {
        if (parti) return
        const fermer = await dessinerFond(toile, code)
        // Le fond a changé pendant que la peinture se chargeait.
        if (parti) {
          fermer()
          return
        }
        liberer = fermer
        toile.dataset.pret = 'true'
      })
      .catch((erreur: unknown) => console.error('[apparence] fond non dessiné', erreur))
    return () => {
      parti = true
      liberer?.()
      toile.remove()
    }
  }, [code])

  // Caché sur l'Accueil sans être démonté : y repasser ne reconstruit rien. Le style en ligne l'emporte
  // sur le `display` des thèmes, comme dans `DecorDeFond`.
  return (
    <div
      ref={hote}
      className="decor-de-fond"
      aria-hidden="true"
      style={visible ? undefined : { display: 'none' }}
    />
  )
}
