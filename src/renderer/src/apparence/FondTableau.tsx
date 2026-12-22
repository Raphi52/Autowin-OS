import { useEffect, useRef, useState } from 'react'
import type { FondAnime } from './scene'
import './apparence.css'

/**
 * LE FOND CHOISI, derrière toute l'application (même place que `DecorDeFond`, qu'il remplace).
 *
 * Il ne bouge que sur l'Accueil ; dans les autres vues, il reste affiché sur sa dernière image, sans
 * rien calculer. Le moteur (scene.ts et three.js) arrive après : d'ici là, et pour de bon sans WebGL,
 * on voit la même peinture, immobile, posée sur le `body` par theme-tableaux.css.
 */
export function FondTableau({ code, actif }: { code: string; actif: boolean }): React.JSX.Element {
  const hote = useRef<HTMLDivElement>(null)
  const [fond, retenir] = useState<FondAnime | null>(null)

  useEffect(() => {
    const boite = hote.current
    if (!boite || typeof WebGL2RenderingContext === 'undefined') return
    // Une toile neuve à chaque fond : le contexte graphique d'une toile fermée ne se rouvre pas.
    const toile = document.createElement('canvas')
    toile.className = 'fond-tableau'
    boite.append(toile)
    let parti = false
    let dessine: FondAnime | null = null
    void import('./scene')
      .then(async ({ creerFond }) => {
        if (parti) return
        const cree = await creerFond(toile, code)
        // Le fond a changé pendant que la peinture se chargeait.
        if (parti) {
          cree.detruire()
          return
        }
        dessine = cree
        toile.dataset.pret = 'true'
        retenir(cree)
      })
      .catch((erreur: unknown) => console.error('[apparence] fond non animé', erreur))
    return () => {
      parti = true
      dessine?.detruire()
      toile.remove()
      retenir(null)
    }
  }, [code])

  useEffect(() => fond?.animer(actif), [fond, actif])

  return <div ref={hote} className="decor-de-fond" aria-hidden="true" />
}
