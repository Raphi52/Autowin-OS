/**
 * Mesure du fil, ISOLEE du composant.
 *
 * Un fichier de composants qui exporte AUSSI une fonction casse le rafraichissement a chaud :
 * `vite-plugin-react` refuse le module (« Could not Fast Refresh ») et invalide son PARENT — tout
 * l'arbre React est remonte, l'etat local perdu. Mesure du 2026-09-02 (journal du serveur de dev,
 * `hmr invalidate /src/components/ChatView.tsx ... "mesurerMessagesRendus" export is incompatible`,
 * suivi de `hmr update /src/App.tsx`) : en mosaique, les fenetres disparaissaient puis revenaient
 * vides a chaque edition. Meme regle que `chat-mosaic-grille.ts`.
 */

/** Porté par l'amorce du fil (`AmorceDuFil.tsx`) : nombre de messages plus anciens non rendus. */
export const ATTRIBUT_NON_RENDUS = 'data-messages-non-rendus'

/**
 * Haut de CHAQUE message rendu DANS LE CONTENU du conteneur de défilement — la valeur de
 * `scrollTop` qui poserait ce message en haut du champ. C'est l'ancre structurelle de la reprise de
 * lecture. On passe par `getBoundingClientRect` (et non `offsetTop`, relatif au parent positionné)
 * pour rester juste même si un ancêtre intermédiaire est positionné.
 *
 * La position à l'écran d'un message DÉPEND du défilement : on lui rajoute donc `scrollTop`.
 * Défaut (2026-10-17) : `scrollTop` était ajouté puis retranché, la mesure devenait
 * relative au haut VISIBLE ; la cible de reprise valait alors 2 × retenue − courante, et le fil
 * sautait à chaque image entre deux positions symétriques (620 ↔ 27 282 px mesurés).
 */
export function mesurerMessagesRendus(conteneur: HTMLElement): { offsetTop: number }[] {
  const origine = conteneur.getBoundingClientRect().top + (conteneur.clientTop || 0)
  const defilement = conteneur.scrollTop
  const rendus = Array.from(conteneur.querySelectorAll<HTMLElement>('.msg')).map((element) => ({
    offsetTop: Math.round(element.getBoundingClientRect().top - origine + defilement)
  }))
  // Le fil se charge à la demande (fil-progressif.ts) : les messages pas encore rendus comptent
  // en tête, posés au début du contenu, pour que l'ancre reste un rang du fil ENTIER. Retenue sur
  // un fil remonté de deux tranches, elle désigne le même message sur un fil rouvert par sa fin.
  const amorce = conteneur.querySelector?.<HTMLElement>(`[${ATTRIBUT_NON_RENDUS}]`)
  const nonRendus = Number(amorce?.getAttribute(ATTRIBUT_NON_RENDUS)) || 0
  if (nonRendus <= 0) return rendus
  return [...Array.from({ length: nonRendus }, () => ({ offsetTop: 0 })), ...rendus]
}
