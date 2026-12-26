/** La fourchette habituelle d'une commande : du premier au troisième quart des tours mesurés. */
export interface DureeHabituelle {
  basMs: number
  hautMs: number
  /** Tours mesurés, jamais moins de `TOURS_MIN`. */
  tours: number
}

/** En dessous, une fourchette ne dirait rien : on n'affiche rien. */
export const TOURS_MIN = 10
