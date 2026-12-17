/** Un travail fini qui entre dans son projet : contrôles, puis branche. Ce que l'écran et « Quitter » annoncent. */
export interface IntegrationEnCours {
  conversationId: string
  /** Quand l'app s'en est chargée (ms). */
  depuis: number
  /** Les intégrations du même projet parties avant elle : elles passent une à la fois. */
  avant: number
}
