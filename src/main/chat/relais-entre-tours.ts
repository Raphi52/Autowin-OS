import type { AutoCloseReport } from '../runs/run-autoclose'

/** Le motif d'un envoi laissé au tour plus récent : une attente, ni un refus à dire ni une réparation à lancer. */
export const MOTIF_LAISSE_AU_SUIVANT = 'tour-plus-recent'

export function laisseAuSuivant(detail: string): AutoCloseReport['project'] {
  return { status: 'skipped', reason: MOTIF_LAISSE_AU_SUIVANT, detail }
}

/** Ce qu'un envoi laisse au tour suivant, tant que l'issue de celui-ci n'est pas connue. */
export interface EnvoiLaisse {
  /** Aucun tour plus récent n'enverra : dire au fil que ce travail est resté dans sa copie. */
  direLeRefus: () => void
  /** Un tour plus récent a jugé toute la copie : cet envoi n'a plus rien à dire. */
  oublier: () => void
}

export interface RelaisDuTour {
  /** Un tour du même fil, reçu après celui-ci, travaille encore ou attend l'issue de son envoi. */
  plusRecent: () => boolean
  /** Ce tour envoie son travail : il reste compté jusqu'à l'issue de l'envoi, pas seulement jusqu'à sa réponse. */
  envoyer: (rapport: Promise<AutoCloseReport | undefined>, laisse?: EnvoiLaisse) => void
}

interface ToursDuFil {
  dernier: number
  vivants: Set<number>
  laisse?: EnvoiLaisse
}

/**
 * LE RELAIS ENTRE DEUX TOURS D'UN MÊME FIL. L'envoi d'un tour contrôle sa copie pendant des minutes, et le tour
 * suivant y écrit déjà : l'envoi juge alors un travail dépassé. La porte prend TOUT l'écart de la copie, donc
 * l'envoi du tour suivant porte aussi celui-ci. Sans savoir qu'un tour plus récent existe, l'app annonçait un refus et
 * lançait une réparation de ce que l'envoi suivant faisait entrer juste après (vécu le 25/12/2026, conv-3190).
 *
 * Un tour coupé n'envoie rien. L'envoi qu'on lui avait laissé redevient alors un refus, dit à ce moment-là : un travail
 * fini ne reste jamais dans sa copie sans un mot.
 */
export class RelaisEntreTours {
  /** Gardé après le dernier tour : un envoi repris plus tard doit voir les tours reçus depuis. */
  readonly #fils = new Map<string, ToursDuFil>()

  /** Compte le tour de sa réception à la fin de `tour`, ou à l'issue de l'envoi qu'il a lancé. */
  async suivre<T>(fil: unknown, tour: (relais: RelaisDuTour) => Promise<T>): Promise<T> {
    if (typeof fil !== 'string' || !fil.trim())
      return tour({ plusRecent: () => false, envoyer: () => undefined })
    const tours = this.#fils.get(fil) ?? { dernier: 0, vivants: new Set<number>() }
    this.#fils.set(fil, tours)
    const rang = ++tours.dernier
    tours.vivants.add(rang)
    let envoie = false
    try {
      return await tour({
        plusRecent: () => [...tours.vivants].some((autre) => autre > rang),
        envoyer: (rapport, laisse) => {
          envoie = true
          const rendu = (issue: AutoCloseReport | undefined): void => {
            tours.laisse?.oublier()
            tours.laisse = estLaisseAuSuivant(issue) ? laisse : undefined
            finir(tours, rang)
          }
          void rapport.then(rendu, () => rendu(undefined))
        }
      })
    } finally {
      if (!envoie) finir(tours, rang)
    }
  }
}

function finir(tours: ToursDuFil, rang: number): void {
  tours.vivants.delete(rang)
  if (tours.vivants.size) return
  const { laisse } = tours
  tours.laisse = undefined
  laisse?.direLeRefus()
}

export function estLaisseAuSuivant(rapport: AutoCloseReport | undefined): boolean {
  const projet = rapport?.project
  return projet?.status === 'skipped' && projet.reason === MOTIF_LAISSE_AU_SUIVANT
}
