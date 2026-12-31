import React, { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import {
  effacerPeinture,
  indexSuivant,
  occurrencesDansLeDom,
  peindreOccurrences,
  revelerOccurrence
} from './chat-find'

/**
 * Barre « Ctrl+F » du fil.
 *
 * COMPOSANT SÉPARÉ À DESSEIN : le terme cherché vit ici, pas dans `ChatView`. Frapper un
 * caractère ne re-rend donc que cette barre — les N messages du fil, mémoïsés, ne bougent pas
 * (le gel mesuré à la frappe, `ChatView.frappe-cout.test.tsx`, reste fermé).
 *
 * La recherche lit le DOM DÉJÀ RENDU (`occurrencesDansLeDom`), donc elle voit exactement ce que
 * l'utilisateur voit, y compris le texte produit par le rendu Markdown.
 */

/** Le fil ne se relit qu'après une pause de frappe : chercher à chaque touche balaie tout le DOM. */
const AMORTISSEMENT_MS = 160

export function ChatFindBar({
  racine,
  onFermer
}: {
  /** Le conteneur défilant du fil, lu au moment de la recherche (il peut changer de contenu). */
  racine: () => HTMLElement | null
  onFermer: () => void
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const [terme, setTerme] = useState('')
  const [rang, setRang] = useState(-1)
  const [total, setTotal] = useState(0)
  const champRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    champRef.current?.focus()
    champRef.current?.select()
  }, [])

  // Toute peinture disparaît avec la barre : un surlignage survivant à la fermeture serait un
  // décor qu'aucun geste ne pourrait plus retirer.
  useEffect(() => () => effacerPeinture(), [])

  /**
   * Relit le fil et se place sur une occurrence. `pas = 0` = nouvelle recherche (on repart de la
   * première), sinon on avance ou recule EN BOUCLE. Toujours une relecture du DOM : le fil peut
   * avoir grandi (tour en cours) depuis la frappe précédente.
   */
  const parcourir = (recherche: string, pas: number, rangCourant: number): void => {
    const plages = occurrencesDansLeDom(racine(), recherche)
    setTotal(plages.length)
    if (plages.length === 0) {
      setRang(-1)
      peindreOccurrences([], null)
      return
    }
    const suivant = pas === 0 ? 0 : indexSuivant(rangCourant, plages.length, pas)
    setRang(suivant)
    peindreOccurrences(plages, plages[suivant] ?? null)
    revelerOccurrence(plages[suivant])
  }

  /**
   * Seul un NOUVEAU TERME ramène à la première occurrence. Le corps passe par un `useEffectEvent`
   * pour que `racine` n'entre pas dans les dépendances : `ChatView` la recrée à chaque rendu, et le
   * fil se redessine sans cesse pendant un tour — chaque rendu relançait la recherche et faisait
   * remonter le fil jusqu'au premier mot, en boucle.
   */
  const nouvelleRecherche = useEffectEvent((recherche: string) => parcourir(recherche, 0, -1))

  useEffect(() => {
    const attente = window.setTimeout(() => nouvelleRecherche(terme), AMORTISSEMENT_MS)
    return () => window.clearTimeout(attente)
  }, [terme])

  const etiquette = total > 0 ? `${rang + 1}/${total}` : terme.trim() ? t('recherche.aucun') : ' '

  return (
    <div className="chat-find" data-testid="chat-find" role="search">
      <span className="chat-find-icone" aria-hidden="true">
        <Glyphe>⌕</Glyphe>
      </span>
      <input
        ref={champRef}
        className="chat-find-input"
        data-testid="chat-find-input"
        type="text"
        value={terme}
        placeholder={t('recherche.champ')}
        aria-label={t('recherche.champ')}
        onChange={(event) => setTerme(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onFermer()
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            parcourir(terme, event.shiftKey ? -1 : 1, rang)
          }
        }}
      />
      <span className="chat-find-count" data-testid="chat-find-count" aria-live="polite">
        {etiquette}
      </span>
      <button
        type="button"
        className="chat-find-nav"
        aria-label={t('recherche.precedent')}
        title={t('recherche.precedent.titre')}
        disabled={total === 0}
        onClick={() => parcourir(terme, -1, rang)}
      >
        <Glyphe>↑</Glyphe>
      </button>
      <button
        type="button"
        className="chat-find-nav"
        aria-label={t('recherche.suivant')}
        title={t('recherche.suivant.titre')}
        disabled={total === 0}
        onClick={() => parcourir(terme, 1, rang)}
      >
        <Glyphe>↓</Glyphe>
      </button>
      <button
        type="button"
        className="chat-find-close"
        data-testid="chat-find-close"
        aria-label={t('recherche.fermer')}
        title={t('recherche.fermer.titre')}
        onClick={onFermer}
      >
        <Glyphe>✕</Glyphe>
      </button>
    </div>
  )
}
