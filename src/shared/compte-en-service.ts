/** Le compte dont un fil consomme les tokens, tel que l'en-tête du fil l'écrit. */
export interface CompteEnService {
  /** Le fournisseur du compte : pas forcément celui du fil, une bascule peut en changer. */
  fournisseur: string
  compte: string
  nom: string
  /** Présent : ce compte répond à la place de celui du fil, dont voici le nom. */
  remplace?: string
}
