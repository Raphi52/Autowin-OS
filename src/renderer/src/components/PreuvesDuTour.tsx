import { useMemo, useState } from 'react'
import { useTextesChatExecution } from '../textes-ecrans/chat-execution'
import { Vignette } from './ArtifactPile'
import { preuvesDuTour, resumeDesPreuves } from './bilan-tour'
import type { AsstMsg } from './chat-view-types'
import './PreuvesDuTour.css'

/**
 * La ligne « Preuves » sous la réponse d'un tour qui a modifié des fichiers. Repliée, elle ne coûte
 * qu'une phrase : le détail et ses images n'existent qu'une fois ouverte, un long fil n'en charge
 * aucune. Rien n'est affiché quand les faits manquent (`preuvesDuTour`).
 */
export function LigneDesPreuves({
  message,
  conversationId,
  onOpenImage
}: {
  message: AsstMsg
  conversationId?: string | null
  onOpenImage?: (image: { src: string; name: string }) => void
}): React.JSX.Element | null {
  const { t } = useTextesChatExecution()
  const [ouverte, setOuverte] = useState(false)
  const preuves = useMemo(() => preuvesDuTour(message), [message])
  if (!preuves) return null
  const images = preuves.captures.flatMap((c) => ('image' in c ? [c.image] : []))
  const origines = preuves.captures.flatMap((c) => ('origine' in c ? [c.origine] : []))
  return (
    <details
      className="preuves-tour"
      data-testid="preuves-tour"
      open={ouverte}
      onToggle={(event) => setOuverte(event.currentTarget.open)}
    >
      <summary>
        <span className="preuves-tour__titre">{t('preuves.titre')}</span>{' '}
        {resumeDesPreuves(preuves).map(({ etat, texte }, rang) => (
          <span key={texte}>
            {rang > 0 ? ' · ' : ''}
            <span data-etat={etat}>{texte}</span>
          </span>
        ))}
      </summary>
      {ouverte && (
        <div className="preuves-tour__detail">
          {preuves.lignes.length + preuves.captures.length === 0 && (
            <p>{t('preuves.aucune.detail')}</p>
          )}
          <ul>
            {preuves.lignes.map(({ etat, libelle }, rang) => (
              <li key={`${rang}-${libelle}`}>
                <span data-etat={etat}>{t(`preuves.etat.${etat}`)}</span>
                <code>{libelle}</code>
              </li>
            ))}
            {origines.map((origine, rang) => (
              <li key={`capture-${rang}`}>
                <span>{t('preuves.etat.capture')}</span>
                <code>{origine}</code>
              </li>
            ))}
          </ul>
          {images.length > 0 && (
            <div className="preuves-tour__images">
              {images.map((image) => (
                <Vignette
                  key={image.id}
                  artifact={image}
                  legende={image.name}
                  conversationId={conversationId}
                  turnId={message.turnId}
                  onOpenImage={onOpenImage}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </details>
  )
}
