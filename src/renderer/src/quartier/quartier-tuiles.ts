/**
 * LES WIDGETS DANS LEURS TOURS (D-2 de la fiche du Quartier).
 *
 * Sur la Falaise, chaque tuile de l'Accueil vit dans une tour de la ville. Un clic sur la tour fait
 * sortir le widget, et la tour reste allumée tant qu'il est dehors ; un second clic l'y fait rentrer.
 *
 * Par défaut, toutes les tuiles sont rentrées : sorties d'office, elles recouvriraient entièrement le
 * Quartier. Une tuile rentrée ne lit plus rien (Outlook, micro), exactement comme une tuile éteinte.
 */
import { HOME_WIDGET_IDS, type HomeWidgetId } from '../components/home-layout'
import type { HomeWidgetsVisibility } from '../components/home-widgets-visibility'
import { autowinStorageKey } from '../storage-keys'

export const CLE_TUILES_SORTIES = autowinStorageKey('home.quartier.tuiles-sorties.v1')

/** Chaque tuile et sa tour, dans l'ordre de `grill/agent-hq-japon-town.md`. */
export const TOUR_DU_WIDGET: Readonly<Record<HomeWidgetId, string>> = {
  conversations: 't_bulle',
  mails: 't_enveloppe',
  enregistrements: 't_micro',
  agenda: 't_horloge',
  notifications: 't_phare',
  jarvis: 't_anneau',
  routines: 't_torii'
}

export function widgetDeLaTour(cle: string): HomeWidgetId | null {
  return HOME_WIDGET_IDS.find((id) => TOUR_DU_WIDGET[id] === cle) ?? null
}

const VIDE: ReadonlySet<HomeWidgetId> = new Set()

interface TuilesRetenues {
  /** La MÊME référence tant que rien ne bouge : c'est ce qu'attend `useSyncExternalStore`. */
  lire(): ReadonlySet<HomeWidgetId>
  basculer(id: HomeWidgetId): void
  abonner(rappel: () => void): () => void
  oublier(): void
}

/** Un ensemble de tuiles mémorisé sur le poste. */
function tuilesRetenues(cle: string): TuilesRetenues {
  let courantes: ReadonlySet<HomeWidgetId> | null = null
  const abonnes = new Set<() => void>()
  const lireStockage = (): ReadonlySet<HomeWidgetId> => {
    try {
      const brut = JSON.parse(window.localStorage.getItem(cle) ?? '[]') as unknown
      if (!Array.isArray(brut)) return VIDE
      return new Set(HOME_WIDGET_IDS.filter((id) => brut.includes(id)))
    } catch {
      return VIDE
    }
  }
  const lire = (): ReadonlySet<HomeWidgetId> => {
    if (typeof window === 'undefined') return VIDE
    courantes ??= lireStockage()
    return courantes
  }
  return {
    lire,
    basculer(id) {
      const suivantes = new Set(lire())
      if (suivantes.has(id)) suivantes.delete(id)
      else suivantes.add(id)
      courantes = suivantes
      try {
        window.localStorage.setItem(cle, JSON.stringify([...suivantes]))
      } catch {
        // Sans enregistrement, le choix vit le temps de la session : rien ne casse.
      }
      for (const abonne of abonnes) abonne()
    },
    abonner(rappel) {
      abonnes.add(rappel)
      return () => abonnes.delete(rappel)
    },
    oublier() {
      courantes = null
    }
  }
}

const sorties = tuilesRetenues(CLE_TUILES_SORTIES)
export const lireTuilesSorties = sorties.lire
export const basculerTuileSortie = sorties.basculer
export const abonnerTuilesSorties = sorties.abonner

/**
 * Sur une peinture (réglages d'apparence), il n'y a pas de tours : toutes les tuiles sont là, et on
 * retient celles qu'on a masquées. Un choix à part : il ne touche pas aux tours du Quartier.
 */
export const tuilesMasquees = tuilesRetenues(autowinStorageKey('home.peinture.tuiles-masquees.v1'))

/** Les tuiles sorties, sous la forme que l'Accueil lit (`home-widgets-visibility.ts`). */
export function visibiliteDesSorties(liste: ReadonlySet<HomeWidgetId>): HomeWidgetsVisibility {
  return Object.fromEntries(
    HOME_WIDGET_IDS.map((id) => [id, liste.has(id)])
  ) as HomeWidgetsVisibility
}

/** Pour les tests : oublie ce qui a été lu. */
export const oublierTuilesSorties = sorties.oublier
