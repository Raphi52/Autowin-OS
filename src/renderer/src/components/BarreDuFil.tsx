import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Glyphe } from '../apparence/icones'
import { texteFil } from './chat-view-outils'
import { useBarreSurUneLigne } from './barre-sur-une-ligne'
import './BarreDuFil.css'

/**
 * LA BARRE DU HAUT D'UN FIL, le mien (`chat-view-entete.tsx`) comme celui d'un collègue
 * (`FilDUnCollegue.tsx`) : une capsule posée au-dessus du panneau de la conversation, avec en tête le ☰
 * du téléphone. Elle tient toujours sur une ligne (`barre-sur-une-ligne.ts`) ; ce qui n'y tient plus
 * s'ouvre dessous par « +N ».
 *
 * `children` : les infos (`InfoDuFil`). Celles qui peuvent céder leur place vont dans trois groupes
 * emboîtés, `.barre-fil-reste.est-cran-7`, `-6` et `-5`, un par cran où « +N » les reprend.
 */
export function BarreDuFil({
  tete,
  boutons,
  children,
  listeTelOuverte,
  onBasculerListeTel,
  'data-testid': testid
}: {
  /** La perle d'état, puis le titre du fil. */
  tete: ReactNode
  /** Les boutons des panneaux, au bout : le dernier élément, sur lequel la largeur se mesure. */
  boutons: ReactNode
  children: ReactNode
  /** Sur téléphone, la liste des fils est un tiroir : ouvert ou non. */
  listeTelOuverte: boolean
  onBasculerListeTel: () => void
  'data-testid': string
}): React.JSX.Element {
  const [resteOuvert, setResteOuvert] = useState(false)
  const barreRef = useRef<HTMLElement>(null)
  const capsuleRef = useRef<HTMLDivElement>(null)
  const infosCachees = useBarreSurUneLigne(capsuleRef)
  useEffect(() => {
    if (!resteOuvert) return
    // Les menus du modèle et de la vitesse sont peints dans <body> : y cliquer n'est pas sortir.
    const dehors = (event: PointerEvent): void => {
      const cible = event.target
      if (!(cible instanceof Element) || barreRef.current?.contains(cible)) return
      if (!cible.closest('.model-select-menu, .chat-vitesse-menu')) setResteOuvert(false)
    }
    const echap = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setResteOuvert(false)
    }
    document.addEventListener('pointerdown', dehors)
    document.addEventListener('keydown', echap)
    return () => {
      document.removeEventListener('pointerdown', dehors)
      document.removeEventListener('keydown', echap)
    }
  }, [resteOuvert])

  return (
    <header className="barre-fil" ref={barreRef}>
      <div
        className="barre-fil-capsule"
        data-testid={testid}
        data-reste={resteOuvert || undefined}
        ref={capsuleRef}
      >
        <button
          type="button"
          className="chat-liste-tel-btn"
          aria-label="Conversations"
          aria-expanded={listeTelOuverte}
          onClick={onBasculerListeTel}
        >
          <Glyphe>☰</Glyphe>
        </button>
        <div className="barre-fil-tete">{tete}</div>
        {children}
        <button
          type="button"
          className="barre-fil-plus"
          data-testid="chat-infos-cachees"
          aria-expanded={resteOuvert}
          aria-label={texteFil('entete.reste', { n: infosCachees })}
          title={texteFil('entete.reste', { n: infosCachees })}
          onClick={() => setResteOuvert((o) => !o)}
        >
          +{infosCachees}
        </button>
        <div className="barre-fil-boutons">{boutons}</div>
      </div>
    </header>
  )
}
