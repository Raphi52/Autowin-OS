/** L'effort appartient à ce conseil uniquement. Le premier membre rédige la synthèse. */
export type MembreCouncil = { provider: string; model: string; reasoningEffort?: string }
export type ModeleCouncil = Pick<MembreCouncil, 'provider' | 'model'> & {
  reasoningEfforts?: readonly string[]
}

export const MIN_MEMBRES_COUNCIL = 3

export const MAX_QUESTION_COUNCIL = 8_000

/** Corrélation locale uniquement. Le processus principal reste seul à nommer le tour. */
export function estTentativeCouncil(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(id)
  )
}

export type EtatTour = {
  active: boolean
  enregistre?: boolean
  motif?: string
  /** L'activité du fil peut être celle d'un autre tour que la tentative sondée. */
  etatConseil?: 'en-cours' | 'termine' | 'interrompu' | 'remplace'
}

/** La commande seule ouvre les menus, mais une question vide ne doit jamais partir. */
export function questionCouncil(texte: string): string | undefined {
  const contenu = texte.trim()
  const prefixe = /^\/council(?=\s|$)/i.exec(contenu)
  return prefixe ? contenu.slice(prefixe[0].length).trimStart() : undefined
}
