import { useEffect, useState, useSyncExternalStore } from 'react'
import type { IntegrationEnCours } from '../../../shared/integration-en-cours'
import { abonnerALaMinute } from './heure-de-la-liste'
import { texteFil } from './chat-view-outils'
import { INTEGRATIONS_A_RELIRE } from './integrations-a-relire'

/**
 * CE QUE LE FIL A FINI ENTRE DANS SON PROJET. Les contrôles durent en général un quart d'heure : sans cette
 * ligne, la réponse dit « c'est fait », rien ne change à l'écran, et l'utilisateur redémarre pour voir
 * arriver son travail, ce qui relance les contrôles.
 */
export function IntegrationDuFil({ fil }: { fil: string }): React.JSX.Element | null {
  const [integrations, setIntegrations] = useState<IntegrationEnCours[]>([])
  useEffect(() => {
    let vivant = true
    const lire = (): void =>
      void window.api
        .getIntegrationsEnCours?.()
        .then((lues) => {
          if (vivant) setIntegrations(lues)
        })
        .catch((erreur) => console.warn('[integrations] lecture impossible :', erreur))
    lire()
    window.addEventListener(INTEGRATIONS_A_RELIRE, lire)
    return () => {
      vivant = false
      window.removeEventListener(INTEGRATIONS_A_RELIRE, lire)
    }
  }, [])
  const integration = integrations.find((autre) => autre.conversationId === fil)
  return integration ? <LigneDIntegration integration={integration} /> : null
}

function LigneDIntegration({
  integration
}: {
  integration: IntegrationEnCours
}): React.JSX.Element {
  const minutes = useSyncExternalStore(abonnerALaMinute, () =>
    Math.max(0, Math.floor((Date.now() - integration.depuis) / 60_000))
  )
  const { avant } = integration
  const texte =
    avant > 0
      ? texteFil(avant > 1 ? 'integration.file.plusieurs' : 'integration.file.un', { n: avant })
      : texteFil('integration.controles', {
          depuis: minutes > 0 ? texteFil('integration.depuis', { minutes }) : ''
        })
  return (
    <div className="chat-workflow-notice fade-in" data-testid="chat-integration" role="status">
      <span>{texte}</span>
    </div>
  )
}
