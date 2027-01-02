import { useState } from 'react'
import { useTextesChatDecisions } from '../textes-ecrans/chat-decisions'

/** Une étape qui s'ouvre sur son quoi, son pourquoi et son comment, comme une piste proposée dans un fil. */
export function EtapeDetaillee({
  titre,
  quoi = titre,
  pourquoi,
  comment
}: {
  titre: string
  quoi?: string
  pourquoi: React.ReactNode
  comment: React.ReactNode
}): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const [ouverte, setOuverte] = useState(false)
  return (
    <>
      <button
        type="button"
        className="quete-nom"
        aria-expanded={ouverte}
        onClick={() => setOuverte(!ouverte)}
      >
        {titre}
      </button>
      {ouverte && (
        <dl className="quete-detail">
          <dt>{t('candidats.quoi')}</dt>
          <dd>{quoi}</dd>
          <dt>{t('candidats.pourquoi')}</dt>
          <dd>{pourquoi}</dd>
          <dt>{t('candidats.comment')}</dt>
          <dd>{comment}</dd>
        </dl>
      )}
    </>
  )
}
