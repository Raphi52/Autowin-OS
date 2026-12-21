/**
 * Identifiant du profil « Défaut » d'Agent Studio. Ce profil est porté par le code
 * (`src/main/profil/profil-defaut.ts`), jamais par le fichier des profils du poste : l'écran doit
 * donc le reconnaître pour ne pas proposer de le supprimer, et le processus principal pour le refuser.
 */
export const ID_DU_PROFIL_DEFAUT = 'defaut'

/**
 * Modèle du profil « Défaut », et relais quand le quota de Fable est épuisé (`bascule-auto.ts`). Une
 * seule source : changer de version par défaut se fait ici. Un modèle neuf veut aussi son prix dans
 * `src/shared/cost-estimate.ts` et `scripts/poids-du-contexte.mjs`, dont le test le réclame.
 */
export const MODELE_PAR_DEFAUT = 'claude-opus-5-6'
