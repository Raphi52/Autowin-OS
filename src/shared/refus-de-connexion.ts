/**
 * LE COMPTE DU MODÈLE N'EST PLUS CONNECTÉ : session arrivée à sa durée maximale, jeton expiré ou refusé.
 * Rien ne passe avant une reconnexion, ou le choix d'un autre compte : ni l'agent ni un nouvel essai n'y
 * peuvent rien. Même famille que la limite d'abonnement (`estMurDeQuota`), autre geste.
 *
 * Définition UNIQUE, partagée par l'interface (bouton « Se reconnecter »), les chiens de garde, le
 * classement des échecs, le registre des modèles et les plans de lots. Ancrée sur le vocabulaire
 * d'authentification, pour ne pas avaler un vrai défaut qui citerait « 401 » par hasard.
 */
export function estRefusDeConnexion(texte: string | undefined | null): boolean {
  const text = (texte ?? '').toLowerCase()
  return (
    /\boauth\b[^\n]{0,40}\b(?:expired|expire|invalid)\b/.test(text) ||
    /\baccess token has expired\b/.test(text) ||
    /\bre-?authenticate\b/.test(text) ||
    /\bfailed to authenticate\b/.test(text) ||
    /\bauthentication_error\b/.test(text) ||
    /\binvalid[_ ]api[_ ]key\b/.test(text) ||
    /\bhttp 401\b[^\n]{0,60}\b(?:token|auth|expire|expired)\b/.test(text) ||
    /\b401\b[^\n]{0,40}\b(?:oauth|token|authenticate)\b/.test(text)
  )
}
