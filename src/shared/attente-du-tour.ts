/**
 * LA LIGNE D'ATTENTE DU TOUR : qui on attend, depuis quand, et ce qu'on en sait.
 *
 * Elle voyage comme les autres lignes d'état d'un tour (`StreamChunk.status`), avec une marque en
 * tête : `Attente <état> · <phrase>`. La marque sert à la reconnaître, l'écran n'affiche que la
 * phrase.
 *
 * Ce n'est ni une action, ni une preuve d'avancement : l'app la produit elle-même. Elle n'entre donc
 * dans aucun journal d'actions. Seule celle qui dit « ça avance » ou « attente voulue » repousse un
 * compte à rebours (`prouveQueLeTourVit`).
 */

/**
 * Les états du verdict (`src/main/attentes/verdict-attente.ts`), plus `finie` : plus rien à dire, et
 * `fond` : une tâche de fond (serveur), qui n'est pas un blocage mais peut ne jamais finir.
 */
const ETATS = ['avance', 'attente-legitime', 'fond', 'inconnu', 'fige', 'mort', 'finie'] as const
export type EtatAffiche = (typeof ETATS)[number]

export interface LigneDAttente {
  etat: EtatAffiche
  phrase: string
}

const MARQUE = `Attente (${ETATS.join('|')}) · `
const LIGNE = new RegExp(`^${MARQUE}(.*)$`, 'su')
const DANS_UNE_NOTE = new RegExp(`(^| · )${MARQUE}`, 'gu')

export const ligneDAttente = ({ etat, phrase }: LigneDAttente): string =>
  `Attente ${etat} · ${phrase}`

export function lireLigneDAttente(ligne: string): LigneDAttente | null {
  const lue = LIGNE.exec(ligne)
  return lue && { etat: lue[1] as EtatAffiche, phrase: lue[2]! }
}

export const estLigneDAttente = (ligne: string | undefined): boolean =>
  ligne !== undefined && LIGNE.test(ligne)

/**
 * Ce statut autorise-t-il à attendre encore ? Tout ce que dit le modèle, oui. Une ligne d'attente,
 * seulement si le surveillant a VU l'attente avancer ou la sait voulue : c'est ce qui laisse finir une
 * commande muette une heure. « Fond », « inconnu », « figé » et « mort » laissent courir les filets.
 */
export function prouveQueLeTourVit(statut: string | undefined): boolean {
  const ligne = statut === undefined ? null : lireLigneDAttente(statut)
  return !ligne || ligne.etat === 'avance' || ligne.etat === 'attente-legitime'
}

/**
 * La note d'un travail délégué, telle qu'on la lit. Elle peut porter le nom du modèle devant : seule
 * la marque part. `undefined` : l'attente est finie, il n'y a rien à afficher.
 */
export function sansMarqueDAttente(note: string): string | undefined {
  const lisible = note.replace(DANS_UNE_NOTE, (_marque, avant: string, etat: string) =>
    etat === 'finie' ? '\0' : avant
  )
  return lisible.includes('\0') ? undefined : lisible
}

/** Ce silence mérite d'être vu : rien n'avance, ou le travail est fini et son résultat manque. */
export const attenteInquiete = (etat: EtatAffiche): boolean => etat === 'fige' || etat === 'mort'
