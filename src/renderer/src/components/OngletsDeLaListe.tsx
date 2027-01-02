import { useRef } from 'react'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { IconeDeRubrique } from './IconeDeRubrique'
import { ONGLETS_DE_LA_LISTE, type OngletDeLaListe } from './vue-des-fils'
import './OngletsDeLaListe.css'

const LIBELLES = { fils: 'onglet.fils', quetes: 'onglet.quetes' } as const

/**
 * CE QUE LA LISTE MONTRE : les fils ou les quêtes. Un rang au-dessus du classement, qui vaut pour les
 * deux. Une seule étape de tabulation, puis les flèches passent d'un onglet à l'autre.
 */
export function OngletsDeLaListe({
  onglet,
  choisir,
  sansQuetes
}: {
  onglet: OngletDeLaListe
  choisir: (onglet: OngletDeLaListe) => void
  /** La raison pour laquelle « Quêtes » n'a rien à montrer ici ; absente : l'onglet est offert. */
  sansQuetes?: string
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const boite = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={boite}
      className="conv-onglets"
      role="tablist"
      aria-label={t('onglet.aria')}
      data-testid="conv-onglets"
      onKeyDown={(event) => {
        if ((event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') || sansQuetes) return
        event.preventDefault()
        const autre = onglet === 'fils' ? 'quetes' : 'fils'
        choisir(autre)
        boite.current?.querySelector<HTMLButtonElement>(`[data-onglet='${autre}']`)?.focus()
      }}
    >
      {ONGLETS_DE_LA_LISTE.map((o) => {
        const refus = o === 'quetes' ? sansQuetes : undefined
        return (
          <button
            key={o}
            type="button"
            role="tab"
            data-onglet={o}
            aria-selected={o === onglet}
            tabIndex={o === onglet ? 0 : -1}
            disabled={refus !== undefined}
            title={refus}
            onClick={() => choisir(o)}
          >
            {o === 'fils' ? (
              <IconeDeRubrique nom="chat" ton="violet" />
            ) : (
              <IconeDeRubrique nom="drapeau" ton="gold" />
            )}
            <span>{t(LIBELLES[o])}</span>
          </button>
        )
      })}
    </div>
  )
}
