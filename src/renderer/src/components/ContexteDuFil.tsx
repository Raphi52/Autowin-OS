import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { InfoDuFil } from './InfoDuFil'

/**
 * Le survol n'ouvre qu'une fois posé (la souris traverse l'info pour aller aux boutons voisins) et ne
 * referme qu'un instant après la sortie : le détail est quelques pixels plus bas que la barre.
 */
const SURVOL_POSE_MS = 250

/**
 * LA PART OCCUPÉE DE LA FENÊTRE DU MODÈLE, dans la barre du haut du fil : le pourcentage et sa jauge.
 *
 * Le survol ouvre le détail fabriqué par le parent, le clic le FIGE pour qu'on puisse viser
 * « Compacter » ; un clic ailleurs ou Échap le referme. Occupation inconnue (`ratio` absent) : rien
 * n'est rendu, « 0 % » affirmerait à tort que le fil est vide.
 */
export function ContexteDuFil({
  ratio,
  title,
  panelNode
}: {
  /** Part occupée de la fenêtre du modèle, entre 0 et 1 ; absente = on ne SAIT pas. */
  ratio?: number
  /** Les nombres exacts, au survol, tant que le détail est fermé. */
  title?: string
  /** Le détail (avec l'action Compacter), fabriqué par le parent. */
  panelNode?: ReactNode
}): React.JSX.Element | null {
  const { t } = useTextesChatFil()
  const [survole, setSurvole] = useState(false)
  const [fige, setFige] = useState(false)
  const infoRef = useRef<HTMLSpanElement>(null)
  const attente = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(attente.current), [])
  const prevoirLeSurvol = (pose: boolean): void => {
    clearTimeout(attente.current)
    attente.current = setTimeout(() => setSurvole(pose), SURVOL_POSE_MS)
  }
  const ouvert = survole || fige
  const fermer = useCallback((): void => {
    clearTimeout(attente.current)
    setSurvole(false)
    setFige(false)
  }, [])
  useEffect(() => {
    if (!ouvert) return
    const dehors = (event: PointerEvent): void => {
      if (!infoRef.current?.contains(event.target as Node)) fermer()
    }
    const echap = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') fermer()
    }
    document.addEventListener('pointerdown', dehors)
    document.addEventListener('keydown', echap)
    return () => {
      document.removeEventListener('pointerdown', dehors)
      document.removeEventListener('keydown', echap)
    }
  }, [ouvert, fermer])

  if (ratio == null) return null
  const pourcent = Math.round(Math.min(1, Math.max(0, ratio)) * 100)
  return (
    <InfoDuFil
      nom="contexte"
      icone={['contexte', '📚']}
      etiquette={t('contexte.libelle')}
      data-testid="chat-contexte"
      onPointerEnter={() => prevoirLeSurvol(true)}
      onPointerLeave={() => prevoirLeSurvol(false)}
    >
      <span ref={infoRef} className="barre-fil-contexte">
        <button
          type="button"
          className="barre-fil-valeur"
          aria-expanded={ouvert}
          title={ouvert ? undefined : title}
          // Ouvert par le survol, le premier clic le fige ; le suivant le ferme.
          onClick={() => (fige ? fermer() : setFige(true))}
        >
          {pourcent} %
        </button>
        <span className="barre-fil-jauge" aria-hidden="true">
          <i style={{ width: `${pourcent}%` }} />
        </span>
        {ouvert && panelNode}
      </span>
    </InfoDuFil>
  )
}
