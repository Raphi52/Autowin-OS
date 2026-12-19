/** Le couple exact du catalogue, dans l'ordre des sièges. Le premier rédige la synthèse. */
export type MembreCouncil = { provider: string; model: string }

export const MAX_QUESTION_COUNCIL = 8_000

/** La commande seule ouvre les menus, mais une question vide ne doit jamais partir. */
export function questionCouncil(texte: string): string | undefined {
  const contenu = texte.trim()
  const prefixe = /^\/council(?=\s|$)/i.exec(contenu)
  return prefixe ? contenu.slice(prefixe[0].length).trimStart() : undefined
}
