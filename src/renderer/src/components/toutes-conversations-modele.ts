import type {
  ActionDeTimeline,
  EtatDAction,
  FamilleDAction,
  PageDeTimeline,
  TourDeTimeline,
  VersionDeFil
} from '../../../shared/timeline-multi-fils'
import { formaterDate } from '../langue'

/**
 * CALCUL de la vue « Toutes les conversations » : des actions lues dans les traces aux barres posées sur
 * un axe commun. Sans interface ni horloge : `maintenant` et la largeur sont donnés.
 */
export type Periode = '1h' | '6h' | '24h' | '7j'
const HEURE = 3_600_000
export const DUREE_DE_PERIODE: Record<Periode, number> = {
  '1h': HEURE,
  '6h': 6 * HEURE,
  '24h': 24 * HEURE,
  '7j': 7 * 24 * HEURE
}
export const PERIODES = Object.keys(DUREE_DE_PERIODE) as Periode[]

export interface Fenetre {
  debut: number
  fin: number
}

/** `recul` : nombre de périodes en arrière ; 0 suit l'heure présente. */
export function fenetreDe(periode: Periode, recul: number, maintenant: number): Fenetre {
  const duree = DUREE_DE_PERIODE[periode]
  const fin = maintenant - recul * duree
  return { debut: fin - duree, fin }
}

export interface FilLu {
  version: VersionDeFil
  actions: Map<string, ActionDeTimeline>
  tours: TourDeTimeline[]
  illisibles: number
}
export type FilsLus = ReadonlyMap<string, FilLu>

/** Une page complète ou corrige ce qui est déjà lu ; un fil dont la trace a disparu s'en va. */
export function fusionnerPage(avant: FilsLus, page: PageDeTimeline): FilsLus {
  const presents = page.presents && new Set(page.presents)
  const parti = presents ? [...avant.keys()].filter((id) => !presents.has(id)) : []
  if (!page.fils.length && !parti.length) return avant
  const apres = new Map(avant)
  for (const id of parti) apres.delete(id)
  for (const { id, version, complet, actions, tours, illisibles } of page.fils) {
    const garde = complet ? undefined : apres.get(id)?.actions
    const fusion = new Map(garde)
    for (const action of actions) fusion.set(action.cle, action)
    apres.set(id, { version, actions: fusion, tours, illisibles })
  }
  return apres
}

export interface ConversationDeTimeline {
  id: string
  title: string
  hasStreamingTurn?: boolean
}

export interface BarreDeTimeline {
  cle: string
  /** Action ouverte au clic : la première du groupe. */
  eventId: string
  famille: FamilleDAction
  etat: EtatDAction
  debut: number
  fin: number
  /** Position sur l'axe, de 0 à 100. */
  gauche: number
  largeur: number
  nombre: number
  outils: number
  outilsNonTraces: boolean
  /** Départ écrit, fin absente : `en-cours` si le fil tourne, sinon la fin n'a pas été tracée. */
  sansFin?: 'en-cours' | 'non-tracee'
  resume: string
}

export interface LigneDeTimeline {
  id: string
  titre: string
  enCours: boolean
  actions: number
  echecs: number
  refus: number
  illisibles: number
  derniere: number
  tours: Array<{ id: string; gauche: number; largeur: number }>
  barres: BarreDeTimeline[]
}

/** Deux barres séparées de moins que ceci se lisent comme une seule. */
const ECART_PX = 3
/** Ordre de pose : ce qui vient après passe au-dessus. Un échec n'est donc jamais couvert. */
const RANG_D_ETAT: Record<EtatDAction, number> = { ok: 0, refus: 1, echec: 2 }

export function construireLignes({
  fils,
  conversations,
  fenetre,
  maintenant,
  largeurPx,
  recherche = '',
  echecsSeulement = false
}: {
  fils: FilsLus
  conversations: readonly ConversationDeTimeline[]
  fenetre: Fenetre
  maintenant: number
  largeurPx: number
  recherche?: string
  echecsSeulement?: boolean
}): LigneDeTimeline[] {
  const { debut, fin } = fenetre
  const duree = fin - debut
  const parPx = duree / Math.max(1, largeurPx)
  const place = (a: number, z: number): { gauche: number; largeur: number } => {
    const de = Math.max(a, debut)
    return {
      gauche: ((de - debut) / duree) * 100,
      largeur: (Math.max(0, Math.min(z, fin) - de) / duree) * 100
    }
  }
  const aiguille = recherche.trim().toLocaleLowerCase('fr')
  const lignes: LigneDeTimeline[] = []

  for (const { id, title, hasStreamingTurn } of conversations) {
    const fil = fils.get(id)
    if (!fil || (aiguille && !title.toLocaleLowerCase('fr').includes(aiguille))) continue
    const enCours = hasStreamingTurn === true
    const finDuTour = new Map(fil.tours.map((tour) => [tour.id, tour.fin]))
    const groupes = new Map<string, BarreDeTimeline[]>()
    const ligne: LigneDeTimeline = {
      id,
      titre: title,
      enCours,
      actions: 0,
      echecs: 0,
      refus: 0,
      illisibles: fil.illisibles,
      derniere: 0,
      tours: [],
      barres: []
    }
    for (const action of fil.actions.values()) {
      const z = action.ouverte
        ? Math.max(
            action.debut,
            enCours ? maintenant : (finDuTour.get(action.tourId) ?? action.fin)
          )
        : action.fin
      if (z < debut || action.debut > fin) continue
      const outils = action.outils ?? 0
      ligne.actions += 1 + outils
      ligne.echecs += (action.etat === 'echec' ? 1 : 0) + (action.outilsEnEchec ?? 0)
      ligne.refus += action.etat === 'refus' ? 1 : 0
      ligne.derniere = Math.max(ligne.derniere, z)
      const cle = `${action.famille}|${action.etat}`
      const groupe = groupes.get(cle) ?? []
      if (!groupe.length) groupes.set(cle, groupe)
      groupe.push({
        cle: action.cle,
        eventId: action.eventId,
        famille: action.famille,
        etat: action.etat,
        debut: action.debut,
        fin: z,
        gauche: 0,
        largeur: 0,
        nombre: 1,
        outils,
        outilsNonTraces: action.outilsNonTraces === true,
        ...(action.ouverte
          ? { sansFin: enCours ? ('en-cours' as const) : ('non-tracee' as const) }
          : {}),
        resume: action.resume
      })
    }
    if (!ligne.actions || (echecsSeulement && !ligne.echecs && !ligne.refus)) continue

    for (const groupe of groupes.values()) {
      groupe.sort((a, b) => a.debut - b.debut)
      let courante: BarreDeTimeline | undefined
      for (const barre of groupe) {
        if (courante && barre.debut - Math.max(courante.fin, debut) <= ECART_PX * parPx) {
          courante.fin = Math.max(courante.fin, barre.fin)
          courante.nombre += 1
          courante.outils += barre.outils
          courante.outilsNonTraces ||= barre.outilsNonTraces
          if (barre.sansFin) courante.sansFin = barre.sansFin
        } else {
          courante = barre
          ligne.barres.push(barre)
        }
      }
    }
    for (const barre of ligne.barres) Object.assign(barre, place(barre.debut, barre.fin))
    ligne.barres.sort((a, b) => RANG_D_ETAT[a.etat] - RANG_D_ETAT[b.etat] || a.debut - b.debut)
    ligne.tours = fil.tours
      .filter((tour) => tour.fin >= debut && tour.debut <= fin)
      .map((tour) => ({ id: tour.id, ...place(tour.debut, tour.fin) }))
    lignes.push(ligne)
  }
  return lignes.sort(
    (a, b) =>
      Number(b.enCours) - Number(a.enCours) ||
      b.derniere - a.derniere ||
      a.id.localeCompare(b.id, 'en', { numeric: true })
  )
}

export interface GraduationDeTimeline {
  a: number
  gauche: number
  libelle: string
}

/** Des graduations sur des heures rondes, en heure locale, assez espacées pour la largeur. */
export function graduations(
  { debut, fin }: Fenetre,
  periode: Periode,
  largeurPx: number
): GraduationDeTimeline[] {
  const minutes = {
    '1h': [10, 15, 30],
    '6h': [60, 120],
    '24h': [180, 360, 720],
    '7j': [1440, 2880]
  }[periode]
  const nombreMax = Math.max(2, Math.floor(largeurPx / 72))
  const pas =
    minutes.find((m) => (fin - debut) / (m * 60_000) <= nombreMax) ?? minutes[minutes.length - 1]
  const curseur = new Date(debut)
  curseur.setHours(0, 0, 0, 0)
  const rendu: GraduationDeTimeline[] = []
  // `setMinutes` et non une addition : une journée de changement d'heure garde ses heures rondes.
  while (curseur.getTime() <= fin) {
    const a = curseur.getTime()
    if (a >= debut) {
      const minuit = curseur.getHours() === 0 && curseur.getMinutes() === 0
      rendu.push({
        a,
        gauche: ((a - debut) / (fin - debut)) * 100,
        libelle: formaterDate(
          a,
          minuit ? { weekday: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit' }
        )
      })
    }
    curseur.setMinutes(curseur.getMinutes() + pas)
  }
  return rendu
}
