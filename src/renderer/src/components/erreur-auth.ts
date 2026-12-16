import { estRefusDeConnexion } from '../../../shared/refus-de-connexion'

/**
 * Reconnait l'echec de tour qui vient d'une SESSION EXPIREE, pas d'un defaut.
 *
 * Vecu le 2026-09-10 : « Failed to authenticate. API Error: 401 OAuth access token has expired.
 * Re-authenticate to continue. » s'affichait avec « ↻ Renvoyer » et « ✎ Reprendre en precisant… ».
 * Les deux sont inutiles : renvoyer le meme prompt echouera a l'identique tant que personne ne
 * s'est reconnecte. Le seul geste utile est le login — c'est donc le seul bouton a offrir.
 *
 * La definition commune (`estRefusDeConnexion`), plus les tournures propres aux autres moteurs (agy).
 */
export function estErreurAuthExpiree(message: string): boolean {
  const text = message.toLowerCase()
  return (
    estRefusDeConnexion(text) ||
    /\bnot logged ?in\b/.test(text) ||
    /\bauthentication (?:required|failed)\b/.test(text) ||
    /pas connect[ée][^\n]{0,30}\bcompte\b/.test(text)
  )
}
