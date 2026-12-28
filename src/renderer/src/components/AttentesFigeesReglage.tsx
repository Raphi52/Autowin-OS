import { useEffect, useState } from 'react'
import { useTextesSettings } from '../textes-ecrans/settings'
import { ModuleHeader } from './ModuleHeader'
import './MascotteReglage.css'
import './OrchestrationBudgetSettings.css'

/**
 * Réglages › Comportement : l'app a-t-elle le droit d'arrêter une commande figée ? L'interrupteur
 * montre ce que le moteur a GARDÉ, jamais ce qu'on lui a demandé.
 */
export function AttentesFigeesReglage(): React.JSX.Element {
  const { t } = useTextesSettings()
  // `null` : pas encore lu, ou illisible. L'interrupteur reste inerte.
  const [permis, setPermis] = useState<boolean | null>(null)
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState(false)

  useEffect(() => {
    let vivant = true
    window.api.attentesAgir().then(
      (lu) => vivant && setPermis(lu),
      () => vivant && setErreur(true)
    )
    return () => {
      vivant = false
    }
  }, [])

  const basculer = async (): Promise<void> => {
    setOccupe(true)
    setErreur(false)
    try {
      setPermis(await window.api.attentesAgir(!permis))
    } catch {
      setErreur(true)
    } finally {
      setOccupe(false)
    }
  }

  return (
    <section
      className="orchestration-budget surface-panel"
      aria-label={t('attentes.titre')}
      data-testid="attentes-figees"
    >
      <ModuleHeader eyebrow={t('attentes.eyebrow')} title={t('attentes.titre')} />
      <p>{t('attentes.description')}</p>
      <button
        type="button"
        role="switch"
        aria-checked={permis === true}
        aria-label={t('attentes.titre')}
        className={`mascotte-switch${permis ? ' is-on' : ''}`}
        disabled={permis === null || occupe}
        data-testid="attentes-figees-switch"
        onClick={() => void basculer()}
      >
        <i />
        <span>{permis === null ? '…' : t(permis ? 'attentes.agit' : 'attentes.observe')}</span>
      </button>
      {erreur && <p role="alert">{t('attentes.erreur')}</p>}
    </section>
  )
}
