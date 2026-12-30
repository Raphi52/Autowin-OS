/**
 * La corbeille des conversations à l'écran : la carte des fils supprimés depuis moins de 30 jours
 * (restaurer, ou effacer pour de bon). Une suppression, elle, n'affiche aucun avis.
 *
 * Rendue dans `body`, comme la carte de suppression : dans le panneau du chat, la poignée de largeur
 * de la liste passerait au-dessus. Elle reprend son habillage (`.delete-confirm-card--fils`).
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import type { ContenuDeLaCorbeille, FilEnCorbeille } from '../../../shared/corbeille-conversations'
import type { CorbeilleDuChat, RaisonDEchec } from './corbeille-du-chat'

export function CorbeilleConversations({
  corbeille
}: {
  corbeille: CorbeilleDuChat
}): React.JSX.Element | null {
  return corbeille.ouverte ? (
    <CarteCorbeille onFermer={corbeille.fermer} onRestaurer={corbeille.restaurer} />
  ) : null
}

function CarteCorbeille({
  onFermer,
  onRestaurer
}: {
  onFermer: () => void
  onRestaurer: CorbeilleDuChat['restaurer']
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const [contenu, setContenu] = useState<ContenuDeLaCorbeille | null>(null)
  const [echec, setEchec] = useState<RaisonDEchec | 'lecture' | null>(null)
  /** Le fil dont l'effacement définitif attend un second clic. */
  const [aConfirmer, setAConfirmer] = useState<string | null>(null)
  const [enCours, setEnCours] = useState<string | null>(null)

  const lire = async (): Promise<void> => {
    try {
      setContenu(await window.api.conversationsCorbeille())
    } catch {
      setEchec('lecture')
    }
  }
  useEffect(() => {
    let montee = true
    window.api.conversationsCorbeille().then(
      (lu) => montee && setContenu(lu),
      () => montee && setEchec('lecture')
    )
    return () => {
      montee = false
    }
  }, [])
  useEffect(() => {
    const surTouche = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onFermer()
    }
    window.addEventListener('keydown', surTouche)
    return () => window.removeEventListener('keydown', surTouche)
  }, [onFermer])

  const agir = async (
    id: string,
    geste: () => Promise<RaisonDEchec | undefined>
  ): Promise<void> => {
    if (enCours) return
    setEnCours(id)
    setEchec(null)
    const raison = await geste()
    if (raison) setEchec(raison)
    setAConfirmer(null)
    await lire()
    setEnCours(null)
  }
  const restaurer = (id: string): Promise<void> => agir(id, () => onRestaurer(id))
  const effacer = (id: string): Promise<void> =>
    agir(id, async () => {
      try {
        await window.api.conversationsEffacerDefinitivement(id)
        return undefined
      } catch {
        return 'erreur'
      }
    })

  return createPortal(
    <div className="delete-confirm-layer" role="presentation" onClick={onFermer}>
      <section
        className="delete-confirm-card delete-confirm-card--fils corbeille-carte"
        role="dialog"
        aria-modal="true"
        aria-labelledby="corbeille-titre"
        data-testid="corbeille-carte"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="corbeille-titre">{t('corbeille.titre')}</h2>
        <p>{t('corbeille.detail')}</p>
        {echec && (
          <p className="c-danger" role="alert">
            {t(`corbeille.echec.${echec}`)}
          </p>
        )}
        {contenu && contenu.fils.length === 0 && <p>{t('corbeille.vide')}</p>}
        {contenu && contenu.fils.length > 0 && (
          <ul className="delete-confirm-fils corbeille-fils">
            {contenu.fils.map((fil) => (
              <li key={fil.id} className="delete-confirm-fil" data-fil={fil.id}>
                <span className="corbeille-fil-texte">
                  <span className="delete-confirm-fil-titre" title={fil.titre}>
                    {fil.titre}
                  </span>
                  <EtatDuFil fil={fil} />
                </span>
                <button
                  type="button"
                  className="btn"
                  data-testid="corbeille-restaurer"
                  disabled={enCours !== null}
                  onClick={() => void restaurer(fil.id)}
                >
                  {t('corbeille.restaurer')}
                </button>
                <button
                  type="button"
                  className={`btn${aConfirmer === fil.id ? ' delete-confirm-danger' : ''}`}
                  data-testid="corbeille-effacer"
                  disabled={enCours !== null}
                  onClick={() =>
                    aConfirmer === fil.id ? void effacer(fil.id) : setAConfirmer(fil.id)
                  }
                >
                  {aConfirmer === fil.id ? t('corbeille.confirmer') : t('corbeille.effacer')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {contenu && contenu.illisibles.length > 0 && (
          <p>{t('corbeille.illisibles', { noms: contenu.illisibles.join(', ') })}</p>
        )}
        <div className="delete-confirm-actions delete-confirm-actions--pile">
          <button type="button" className="btn delete-confirm-cancel" onClick={onFermer} autoFocus>
            {t('corbeille.fermer')}
          </button>
        </div>
      </section>
    </div>,
    document.body
  )
}

function EtatDuFil({ fil }: { fil: FilEnCorbeille }): React.JSX.Element {
  const { t, langue } = useTextesChatFil()
  const { supprimeLe, joursRestants } = fil
  const morceaux = [`${fil.messages} msg`]
  if (supprimeLe === undefined || joursRestants === undefined)
    morceaux.push(t('corbeille.sansDate'))
  else {
    morceaux.push(
      t('corbeille.supprimeLe', { date: new Date(supprimeLe).toLocaleDateString(langue) }),
      joursRestants > 1
        ? t('corbeille.reste.plusieurs', { n: joursRestants })
        : t('corbeille.reste.dernier')
    )
  }
  return <span className="delete-confirm-fil-nombre">{morceaux.join(' · ')}</span>
}
