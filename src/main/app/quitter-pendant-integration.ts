import type { IntegrationEnCours } from '../../shared/integration-en-cours'

/** Ce que la boîte de dialogue reçoit ; le bouton 0 garde Autowin ouvert. */
export interface QuestionDeSortie {
  message: string
  detail: string
  buttons: [string, string]
}

const ENTREES_NOMMEES = 3

/**
 * « QUITTER » PENDANT QU'UN TRAVAIL ENTRE DANS SON PROJET. Le redémarrage attend cette intégration,
 * « Quitter » la coupait sans un mot. Mesuré le 17/12/2026 : deux changements d'écran perdus de vue en une
 * matinée, parce que l'utilisateur quittait et rouvrait pour les voir arriver, ce qui relançait leurs
 * contrôles de zéro (durée médiane : un quart d'heure).
 *
 * Rend vrai quand la sortie peut se faire. Une question impossible à poser ne retient jamais la sortie :
 * le travail coupé reprend à la réouverture.
 */
export async function sortieConfirmee(entree: {
  integrations: readonly IntegrationEnCours[]
  titreDuFil: (conversationId: string) => string | undefined
  demander: (question: QuestionDeSortie) => Promise<number>
  maintenant?: number
}): Promise<boolean> {
  const { integrations } = entree
  if (!integrations.length) return true
  const maintenant = entree.maintenant ?? Date.now()
  const lignes = integrations.slice(0, ENTREES_NOMMEES).map((integration) => {
    const minutes = Math.floor((maintenant - integration.depuis) / 60_000)
    const titre = entree.titreDuFil(integration.conversationId) ?? integration.conversationId
    return `• ${titre} (${minutes < 1 ? 'à l’instant' : `depuis ${minutes} min`})`
  })
  const reste = integrations.length - lignes.length
  if (reste > 0) lignes.push(`• et ${reste} de plus`)
  const un = integrations.length === 1
  try {
    const choix = await entree.demander({
      message: un
        ? 'Un travail terminé n’est pas encore entré dans son projet'
        : `${integrations.length} travaux terminés ne sont pas encore entrés dans leur projet`,
      detail: [
        ...lignes,
        '',
        un
          ? 'Ses contrôles tournent. Il entrera tout seul : redémarrer ne l’accélère pas.'
          : 'Leurs contrôles tournent. Ils entreront tout seuls : redémarrer ne les accélère pas.',
        'Si tu quittes, les contrôles repartiront de zéro à la prochaine ouverture.'
      ].join('\n'),
      buttons: ['Laisser finir', 'Quitter quand même']
    })
    return choix === 1
  } catch (erreur) {
    console.warn('[sortie] question impossible, la sortie se fait :', erreur)
    return true
  }
}
