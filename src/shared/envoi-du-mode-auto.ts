/** Absent pour une frappe ou un clic. Le même texte peut avoir deux auteurs dans le même fil. */
export type OrigineDeSaisie = 'mode-auto' | 'redemarrage'

/**
 * Le fil d'une saisie tapée avant que son fil existe : l'écran l'écrit sous ce nom, puis le processus
 * principal la rattache au fil créé quand son 1er tour démarre (`journal-saisie.ts`).
 */
export const FIL_DE_SAISIE_A_NAITRE = 'nouvelle-conversation'

/**
 * LA MENTION QUI SIGNE UN ENVOI DU MODE AUTO, lue des deux côtés.
 *
 * L'écran l'écrit (`ancrerSurLaDemande`, chat-auto-mode.ts) et la relit pour compter les tours
 * automatiques ; le processus principal la lit pour ne pas poser à l'utilisateur la question
 * « deux lectures » sur un texte que l'agent a écrit lui-même (lectures-du-tour.ts). Une seule
 * expression, pour que les deux côtés ne divergent pas.
 *
 * L'ancienne formule (« tâche initiale de ce fil », avant le 2026-09-30) reste lue : elle vit dans
 * les fils déjà écrits. Le groupe 1 rend la demande citée ; il est absent quand le fil ne porte
 * aucune parole de la personne (fil d'un lot, fil ouvert par un agent).
 */
export const ANCRE_DU_MODE_AUTO =
  /\(Mode auto — (?:(?:tâche initiale de ce fil|dernière demande de l'utilisateur) : « ([\s\S]*?) »|aucune demande de l'utilisateur à citer)\./

/** Ce message a-t-il été écrit par l'agent et envoyé seul par le mode auto ? */
export function estUnEnvoiDuModeAuto(texte: string | undefined): boolean {
  return texte !== undefined && ANCRE_DU_MODE_AUTO.test(texte)
}
