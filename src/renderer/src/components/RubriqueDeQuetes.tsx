import { useState } from 'react'
import type { ObjetIcone } from '../apparence/dessins-icones'
import { lireBlocsReplies, noterBlocReplie, stockageLocal } from './blocs-replies'
import { IconeDeRubrique, type TonDeRubrique } from './IconeDeRubrique'

/**
 * UNE CATÉGORIE DE L'ONGLET « QUÊTES », ou un groupe dans une catégorie : un en-tête coloré qui replie son
 * contenu. Repliée, elle garde son nom et son résumé, et le reste au prochain lancement.
 */
export function RubriqueDeQuetes({
  id,
  niveau = 'h3',
  icone,
  ton,
  nom,
  compte,
  resume,
  cote,
  className,
  testId,
  cadre,
  children
}: {
  /** Ce sous quoi le repli est retenu. */
  id: string
  niveau?: 'h3' | 'h4'
  icone: ObjetIcone
  ton: TonDeRubrique
  nom: string
  compte?: number
  /** Ce qui reste lisible une fois repliée. */
  resume?: string
  /** Un geste posé à droite de l'en-tête, hors du bouton qui replie. */
  cote?: React.ReactNode
  className?: string
  testId?: string
  cadre?: React.Ref<HTMLElement>
  children: React.ReactNode
}): React.JSX.Element {
  const cle = `quetes:${id}`
  const [replie, setReplie] = useState(() => lireBlocsReplies(stockageLocal())[cle] === true)
  const Titre = niveau
  const basculer = (): void => {
    noterBlocReplie(stockageLocal(), cle, !replie)
    setReplie(!replie)
  }
  return (
    <section ref={cadre} className={className} data-testid={testId}>
      <Titre className="quete-entete" data-ton={ton}>
        <button type="button" aria-expanded={!replie} onClick={basculer}>
          <IconeDeRubrique nom={icone} ton={ton} />
          <span>{nom}</span>
          {compte !== undefined && <em>{compte}</em>}
        </button>
        {cote}
      </Titre>
      {replie ? resume && <div className="quete-resume">{resume}</div> : children}
    </section>
  )
}
