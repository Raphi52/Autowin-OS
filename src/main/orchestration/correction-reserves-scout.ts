import { parseScoutTable } from '../../shared/scout-table'

/**
 * LES REMARQUES MINEURES DU JUGE SUR UN `/scout` SONT CORRIGÉES UNE FOIS, SANS NOUVELLE RELECTURE.
 *
 * Deux extrêmes ont été mesurés. Relancer scout + juge à chaque remarque mineure ne converge pas :
 * une liste corrigée porte de nouvelles ancres, donc de nouvelles remarques (7 juges, 8,8 $). Ne rien
 * corriger rendait une liste que le juge savait fausse, à charge pour l'utilisateur de la revérifier.
 * Entre les deux : un passage de scout avec les remarques, puis la liste est livrée, et le résultat dit
 * que cette dernière version n'a pas été relue.
 *
 * Ce module écrit la consigne et juge la sortie ; l'appel au modèle vit dans l'orchestrateur.
 */
export function consigneDeCorrection(reserves: readonly string[]): string {
  return [
    '[CORRECTION FINALE] Le juge accepte ta liste, avec ces remarques mineures :',
    ...reserves.map((reserve) => `- ${reserve}`),
    'Vérifie chaque remarque sur ce qu’elle cite, puis corrige ta liste. Une remarque fausse : garde ta version et dis pourquoi en une ligne.',
    'Rends la liste ENTIÈRE, toutes les pistes, au même format : elle remplace la précédente. Un compte rendu de tes corrections ne suffit pas.',
    'Ne cherche aucune nouvelle piste. Personne ne relira cette version : n’y écris que ce que tu as vérifié.'
  ].join('\n')
}

/**
 * La sortie de la correction peut-elle remplacer la liste relue ? Un compte rendu (« j'ai corrigé les
 * trois remarques ») effacerait toutes les pistes : sans tableau, la liste relue est gardée. Une liste
 * relue elle-même sans tableau (« rien trouvé ») n'a rien à perdre.
 */
export function correctionUtilisable(listeRelue: string, corrigee: string): boolean {
  if (!corrigee.trim()) return false
  return !parseScoutTable(listeRelue) || Boolean(parseScoutTable(corrigee))
}
