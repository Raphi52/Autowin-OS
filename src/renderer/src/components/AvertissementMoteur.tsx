import { useEffect, useRef, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import {
  messageMoteurPerime,
  type EtatDuMoteurAffiche,
  type GesteDeRedemarrage
} from '../../../shared/moteur-perime'
import { useTextes } from '../textes'

/** Une correction du moteur peut arriver à tout moment, et le nombre de fils bouge sans cesse. */
export const RELECTURE_DU_MOTEUR_MS = 30_000

/**
 * L'avertissement « moteur périmé » du menu : ce qui attend un redémarrage, combien de fils le
 * retiennent, et le geste pour le faire venir. Rien n'est rendu quand l'état est sain.
 */
export function AvertissementMoteur(): React.JSX.Element | null {
  const { t } = useTextes()
  const [etat, setEtat] = useState<EtatDuMoteurAffiche | null>(null)
  const [refuse, setRefuse] = useState(false)
  const relire = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    let monte = true
    let derniere = 0
    relire.current = async () => {
      const rang = ++derniere
      // Un pied de page ne fait jamais tomber l'interface : une panne le laisse absent.
      const lu = (await window.api.etatDuMoteur?.().catch(() => null)) ?? null
      if (monte && rang === derniere) setEtat(lu)
    }
    void relire.current()
    const minuterie = setInterval(() => void relire.current(), RELECTURE_DU_MOTEUR_MS)
    return () => {
      monte = false
      clearInterval(minuterie)
    }
  }, [])

  const redemarrage = etat?.redemarrage
  const message =
    (etat && messageMoteurPerime(etat)) ||
    (redemarrage?.enFile ? t('moteur.redemarrageEnFile') : undefined)
  if (!message) return null

  const compte = redemarrage
    ? t('moteur.fils', { cours: redemarrage.filsEnCours, attente: redemarrage.filsEnAttente })
    : ''
  const geste: GesteDeRedemarrage = redemarrage?.departsRetenus ? 'laisser-repartir' : 'redemarrer'
  const agir = async (): Promise<void> => {
    const reponse = await window.api.redemarrerLeMoteur(geste).catch(() => ({ ok: false }))
    setRefuse(!reponse.ok)
    await relire.current()
  }
  return (
    <div
      className="rail-foot rail-foot--perime"
      role="status"
      title={compte ? `${message}\n${compte}` : message}
    >
      <Glyphe>⚠</Glyphe>
      {redemarrage && redemarrage.filsEnAttente > 0 && (
        <span className="rail-perime-nombre"> {redemarrage.filsEnAttente}</span>
      )}
      <span className="rail-perime-detail"> {message}</span>
      {redemarrage && (
        <div className="rail-perime-detail">
          {compte}
          {refuse && <div>{t('moteur.refus')}</div>}
          <button
            type="button"
            className="btn btn-ghost rail-perime-geste"
            onClick={() => void agir()}
          >
            {t(geste === 'redemarrer' ? 'moteur.redemarrer' : 'moteur.laisserRepartir')}
          </button>
        </div>
      )}
    </div>
  )
}
