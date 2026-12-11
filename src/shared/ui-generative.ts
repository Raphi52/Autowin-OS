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
 * Le mot qui suit `page-react` sur la ligne d'ouverture d'une page qui ne porte que les sections
 * changées : le fil la lit par-dessus la page précédente (page-react-fil.ts).
 */
export const MOT_SUITE = 'suite'

/**
 * Les clés que `autowin.useMemoire` pose dans le stockage d'une page React (composants-page.mjs) :
 * le fil les garde pour ses pages suivantes et les joint au message d'un clic (page-react-fil.ts).
 */
export const PREFIXE_MEMOIRE = 'aw-memoire:'

/**
 * Le message qui part quand l'utilisateur clique un lien de la page : le libellé cliqué, et de quoi
 * dire à l'agent que la page affichée est sa réponse précédente. `etatDeLaPage` : ce que la page
 * garde en mémoire (filtre, onglet, saisie), pour que la page suivante en tienne compte.
 */
export function messageDuClic(libelle: string, etatDeLaPage = ''): string {
  const etat = etatDeLaPage.trim()
  return `Clic sur le lien « ${libelle.trim()} » de la page affichée.${etat ? ` État de la page : ${etat}.` : ''}`
}
