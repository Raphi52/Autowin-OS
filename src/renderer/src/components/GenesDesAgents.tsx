import { useEffect, useState } from 'react'
import { JOURS_DES_GENES, type GenesDesAgents as Genes } from '../../../shared/genes'
import { formaterDate } from '../langue'
import { useTextes } from '../textes'
import { useTextesSettings } from '../textes-ecrans/settings'

/**
 * Réglages › Diagnostic : ce qui gêne les agents. En haut, ce que l'app a mesuré (les outils qui ont
 * bloqué le plus de conversations) ; en dessous, ce qu'un agent a signalé en une phrase. Les deux
 * restent séparés : une phrase d'agent n'est pas une mesure.
 */
export function GenesDesAgents(): React.JSX.Element {
  const { t } = useTextesSettings()
  const { t: principal } = useTextes()
  const [genes, setGenes] = useState<Genes | 'illisible' | null>(null)

  useEffect(() => {
    let demonte = false
    window.api.genesDesAgents().then(
      (lues) => {
        if (!demonte) setGenes(lues)
      },
      () => {
        if (!demonte) setGenes('illisible')
      }
    )
    return () => {
      demonte = true
    }
  }, [])

  const jours = { jours: JOURS_DES_GENES }
  return (
    <section
      className="settings-execution-workspace surface-panel"
      aria-label={t('genes.titre')}
      data-testid="genes-des-agents"
    >
      <header>
        <div>
          <span className="domain-eyebrow">{principal('settings.preflight.eyebrow')}</span>
          <h2>{t('genes.titre')}</h2>
        </div>
      </header>
      {genes === 'illisible' && (
        <p className="domain-warning" role="alert">
          {t('genes.erreur')}
        </p>
      )}
      {genes && genes !== 'illisible' && (
        <>
          {genes.mesurees.length === 0 ? (
            <p>{t('genes.aucune', jours)}</p>
          ) : (
            <>
              <p>{t('genes.description', jours)}</p>
              <ol className="settings-preflight-list" data-testid="genes-mesurees">
                {genes.mesurees.map(({ outil, fils, message }) => (
                  <li key={outil}>
                    <strong>{outil}</strong>
                    <span>{t(fils > 1 ? 'genes.fils' : 'genes.fil', { n: fils })}</span>
                    <span>
                      {t('genes.message')} <code>{message}</code>
                    </span>
                  </li>
                ))}
              </ol>
            </>
          )}
          <h3>{t('genes.signalees')}</h3>
          {genes.signalees.length === 0 ? (
            <p>{t('genes.aucuneSignalee')}</p>
          ) : (
            <ul className="settings-preflight-list" data-testid="genes-signalees">
              {genes.signalees.map(({ gene, conversationId, derniereFois }) => (
                <li key={`${conversationId}:${gene}`}>
                  <strong>{gene}</strong>
                  <span>
                    {conversationId} ·{' '}
                    {formaterDate(derniereFois, { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
