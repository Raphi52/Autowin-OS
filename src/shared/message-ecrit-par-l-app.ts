import { estUnMessageDuPlan } from './plan-de-lots'

/**
 * QUI A ÉCRIT CE MESSAGE ? Dans un fil, le rôle `user` ne le dit pas : l'app et les agents y déposent
 * aussi des missions, des réveils et des ordres, reconnaissables à leur en-tête. Le processus
 * principal (dossier de travail, publication) et l'écran (mode auto, carnet) lisent la MÊME liste :
 * tenues à part, elles ont divergé, et un réveil de plan passait pour la demande de l'utilisateur.
 */

/** Bornes de l'enveloppe de l'événement : elles servent aussi à reconnaître un réveil après coup. */
export const DEBUT_EVENEMENT = '--- ÉVÉNEMENT QUI T’A RÉVEILLÉ ---'
export const FIN_EVENEMENT = '--- fin de l’événement ---'

/**
 * Le message est un réveil composé par `buildWatchdogPrompt`. Il arrive dans le fil avec le rôle
 * `user` alors que personne ne l'a tapé à ce tour : ce qui lit le dernier message comme une demande
 * de l'utilisateur doit pouvoir l'écarter. L'enveloppe est au MILIEU du message (après la consigne
 * de la règle) : on cherche ses deux bornes, chacune seule sur sa ligne et dans l'ordre.
 */
export function estUnReveilDeSurveillance(message: string | undefined): boolean {
  const lignes = (message ?? '').split(/\r?\n/).map((ligne) => ligne.trim())
  const debut = lignes.indexOf(DEBUT_EVENEMENT)
  return debut >= 0 && lignes.indexOf(FIN_EVENEMENT, debut + 1) > debut
}

/**
 * Ce message est-il le tour lancé par un ordre (`promptDOrdre`), et non une demande de l'utilisateur ?
 * Le contrôle des deux lectures ne doit pas demander à un humain de choisir le sens d'un texte qu'un
 * agent a écrit : personne n'est là pour répondre (2026-10-27).
 */
export function estUnPromptDOrdre(message: string | undefined): boolean {
  return /^Ordre de \S+ \(message \S+, écrit par l'agent de ce fil avec ecrire_a_un_fil — pas l'utilisateur\) :/u.test(
    (message ?? '').trimStart()
  )
}

/** Mission ou réveil d'un plan, ordre d'un autre fil, réveil d'une surveillance. */
export function estEcritParLApp(message: string | undefined): boolean {
  return (
    estUnMessageDuPlan(message) || estUnPromptDOrdre(message) || estUnReveilDeSurveillance(message)
  )
}
