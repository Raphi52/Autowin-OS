/**
 * PAGES REACT DU CHAT — ce que le chat et le processus principal partagent.
 *
 * Un interrupteur de la saisie (`Conversation.uiGenerative`) fait répondre CE fil en page React :
 * chaque tour reçoit la consigne d'écrire sa réponse dans un bloc ```page-react
 * (`src/main/consignes/consigne-ui-generative.ts`), que le fil affiche section par section pendant
 * qu'il s'écrit. L'agent reste celui du chat, avec ses outils (internet, Brain, conversations).
 */

/** Le langage du bloc qui porte la page : le fil le rend en page, jamais en code. */
export const FORME_PAGE_REACT = 'page-react'

/**
 * Le message qui part quand l'utilisateur clique un lien de la page : le libellé cliqué, et de quoi
 * dire à l'agent que la page affichée est sa réponse précédente.
 */
export function messageDuClic(libelle: string): string {
  return `Clic sur le lien « ${libelle.trim()} » de la page affichée.`
}
