import type { IntegrationEnCours } from '../../shared/integration-en-cours'

/**
 * LES PUBLICATIONS QUI SUIVENT UN TOUR, comptées pour que le redémarrage les attende.
 *
 * La publication d'un tour (typage, tests, commit, push) part APRÈS la fin du tour, sans être
 * attendue : le redémarrage au repos ne voyait que les tours et les orchestrations, et la coupait
 * environ une minute plus tard. Mesuré le 2026-11-01 (maintenance) : 4 copies de
 * comparaison abandonnées en 24 h, ouvertes juste avant un redémarrage, et leurs 7 fichiers encore
 * non commités dans `main`.
 *
 * Le plafond n'est pas une attente de plus : sans lui, une publication bloquée (un push qui ne rend
 * jamais la main) interdirait tout redémarrage en silence. Passé ce délai, elle ne compte plus.
 */
export const PLAFOND_PUBLICATION_MS = 30 * 60_000

export interface SuiviDesPublications {
  /**
   * Note le début d'une publication ; rend la fonction qui note sa fin. Elle part à chaque fin de tour, même après
   * une simple question : seule celle dont `laisseDuTravail` rend vrai est annoncée par `integrations`.
   * `projet` est la clé de sa file (`cleDuProjet`) : elle n'attend que celles du même projet.
   */
  debut(conversationId: string, laisseDuTravail?: Promise<boolean>, projet?: string): () => void
  /** Les conversations dont une publication tourne encore, sans doublon. */
  conversations(): string[]
  /** Cette conversation a-t-elle une publication sans issue ? Sans plafond : une longue attente reste une attente. */
  enCours(conversationId: string): boolean
  /** Celles qui portent un travail, dans leur ordre de passage : ce que l'écran et « Quitter » annoncent. */
  integrations(): IntegrationEnCours[]
  /**
   * L'utilisateur a répondu « Laisser finir » : les intégrations annoncées comptent jusqu'à leur
   * vraie fin. Avec le plafond, un redémarrage en file couperait un très long envoi qu'il a choisi
   * d'attendre.
   */
  laisserFinir(): void
}

export function creerSuiviDesPublications(
  maintenant: () => number = Date.now,
  plafondMs: number = PLAFOND_PUBLICATION_MS,
  /** Une intégration annoncée commence ou finit. */
  auChangement: () => void = () => undefined
): SuiviDesPublications {
  const enCours = new Set<{
    conversationId: string
    depuis: number
    projet?: string
    annoncee: boolean
    aLaisserFinir?: boolean
  }>()
  return {
    debut(conversationId, laisseDuTravail, projet) {
      const publication = { conversationId, depuis: maintenant(), projet, annoncee: false }
      enCours.add(publication)
      void laisseDuTravail?.then(
        (oui) => {
          if (!oui || !enCours.has(publication)) return
          publication.annoncee = true
          auChangement()
        },
        () => undefined
      )
      return () => {
        if (enCours.delete(publication) && publication.annoncee) auChangement()
      }
    },
    conversations() {
      const limite = maintenant() - plafondMs
      return [
        ...new Set(
          [...enCours]
            .filter((p) => p.aLaisserFinir || p.depuis > limite)
            .map((p) => p.conversationId)
        )
      ]
    },
    enCours: (conversationId) => [...enCours].some((p) => p.conversationId === conversationId),
    laisserFinir() {
      for (const publication of enCours) if (publication.annoncee) publication.aLaisserFinir = true
    },
    integrations: () => {
      const annoncees = [...enCours].filter((p) => p.annoncee)
      return annoncees.map(({ conversationId, depuis, projet }, rang) => ({
        conversationId,
        depuis,
        avant: annoncees.slice(0, rang).filter((autre) => autre.projet === projet).length
      }))
    }
  }
}
