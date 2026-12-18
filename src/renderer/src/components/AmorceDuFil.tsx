import { useEffect, useRef } from 'react'
import { ATTRIBUT_NON_RENDUS } from './chat-mesure-messages'

/**
 * L'AMORCE DU FIL : posée au-dessus du premier message rendu tant que des messages plus anciens
 * attendent (fil-progressif.ts). Quand le lecteur remonte à moins d'un écran d'elle, la tranche
 * précédente se rend ; la fenêtre ne paie que l'historique qu'on vient lire.
 *
 * Elle porte le nombre de messages non rendus : la mesure de la reprise de lecture
 * (`chat-mesure-messages.ts`) en tire le rang de chaque message dans le fil ENTIER.
 *
 * L'appelant la clé sur le début du fil : chaque tranche en fait un NOUVEL élément, dont
 * l'observateur rend aussitôt son état. Une amorce encore à portée après une tranche (messages
 * courts) enchaîne donc la suivante ; un observateur conservé se tairait, faute de changement.
 */
export function AmorceDuFil({
  nonRendus,
  onApproche
}: {
  nonRendus: number
  onApproche: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observateur = new IntersectionObserver(
      (entrees) => {
        if (!entrees.some((entree) => entree.isIntersecting)) return
        observateur.disconnect()
        onApproche()
      },
      // Un écran d'avance au-dessus : la tranche est rendue avant que le lecteur l'atteigne.
      { root: element.closest('.chat-scroll'), rootMargin: '100% 0px 0px 0px' }
    )
    observateur.observe(element)
    return () => observateur.disconnect()
  }, [onApproche])
  return (
    <div
      ref={ref}
      className="fil-amorce"
      aria-hidden="true"
      {...{ [ATTRIBUT_NON_RENDUS]: nonRendus }}
    />
  )
}
