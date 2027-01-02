import {
  type PlanDeLots,
  type RougeALEntree,
  type LotDuPlan,
  type IssueDuTour,
  type ActiviteDeRun,
  CRITERE_MIN,
  MOTIF_MAX,
  RENVOIS_MAX,
  REPARATIONS_DE_LOT_MAX,
  RAISON_MAX,
  REFUS_RAPPELES_MAX,
  LIBELLE_STATUT,
  planSuspendu,
  LIBELLE_ETAT,
  listeDeLots,
  nombreRenvois,
  normaliserChemin,
  prerequisDe,
  paralleleRelu,
  PARALLELE_MAX
} from './plan-de-lots-contrats'
import {
  activiteDeLEnvoi,
  echecQueLAppReprend,
  estUnePanneDeLancement,
  examinerFinDeTour,
  RAISON_ENVOI_A_REPRENDRE,
  refusDuCompte,
  resultatDePublication,
  raisonDAttenteDePublication,
  verifierPreuveEtEcart
} from './plan-de-lots-preuves'
import { fichiersCommuns } from './plan-de-lots-enchainement'

/**
 * Les lots qui peuvent partir MAINTENANT, dans l'ordre du plan : places libres (parallélisme),
 * tous les prérequis (« apres ») faits, et aucun fichier annoncé en commun avec un lot en cours
 * quand les deux écrivent dans le même dossier (`ecritAPart`).
 * Un lot bloqué par un fichier ou un prérequis laisse passer le suivant qui est libre, sans prendre
 * de place ni réserver ses fichiers.
 * Un prérequis fini, vérifié et seulement en attente d'entrer ne retient plus (`prerequisEnAvance`).
 *
 * `filOccupe` : un lot qui repart dans SON fil (relance, reprise) attend tant qu'un tour y tourne,
 * sans prendre de place. Sinon un agent repris après un redémarrage et un nouvel agent écriraient
 * dans la même session (objection du juge).
 */
export function lotsAPartir(plan: PlanDeLots, filOccupe?: (fil: string) => boolean): number[] {
  if (plan.statut !== 'en-cours') return []
  const enCours = plan.lots.filter((l) => l.etat === 'en-cours')
  let places = plan.parallele - enCours.length
  const pris = fichiersPris(plan, enCours)
  const partants: number[] = []
  for (const lot of plan.lots) {
    if (places <= 0) break
    if (lot.etat !== 'a-faire') continue
    if (prerequisRestants(plan, lot).length) continue
    if (lot.fil && filOccupe?.(lot.fil)) continue
    if (conflitDeFichiers(plan, lot, pris)) continue
    reserverFichiers(plan, pris, lot)
    partants.push(lot.rang)
    places--
  }
  return partants
}

/** Chemin normalisé → le lot qui le modifie, et le chemin tel qu'il l'a annoncé (pour l'écran). */
type FichiersPris = Map<string, { rang: number; chemin: string }>

/**
 * Le lot écrit-il dans SA copie, la sienne (`copiesSeparees`) ou celle de sa branche ? Ses fichiers ne
 * croisent alors ceux de personne : il peut tourner en même temps qu'un lot qui annonce les mêmes.
 */
const ecritAPart = (plan: PlanDeLots, lot: LotDuPlan): boolean =>
  plan.copiesSeparees === true || Boolean(lot.branche)

function fichiersPris(plan: PlanDeLots, lots: readonly LotDuPlan[]): FichiersPris {
  const pris: FichiersPris = new Map()
  for (const lot of lots) reserverFichiers(plan, pris, lot)
  return pris
}

function reserverFichiers(plan: PlanDeLots, pris: FichiersPris, lot: LotDuPlan): void {
  if (ecritAPart(plan, lot)) return
  for (const chemin of lot.fichiers) pris.set(normaliserChemin(chemin), { rang: lot.rang, chemin })
}

function prerequisNonFaits(plan: PlanDeLots, lot: LotDuPlan): number[] {
  const etats = new Map(plan.lots.map((l) => [l.rang, l.etat]))
  return prerequisDe(lot).filter((r) => etats.get(r) !== 'fait')
}

/**
 * Le seul lot que `lot` attende encore, s'il peut partir du travail de celui-ci avant son entrée. UN SEUL
 * niveau : bâtir sur un lot lui-même en avance ferait refaire toute la chaîne si le premier change. Un lot qui
 * a déjà son fil a déjà sa copie, partie d'ailleurs : il attend comme avant.
 */
function prerequisAnticipable(plan: PlanDeLots, lot: LotDuPlan): LotDuPlan | undefined {
  if (!plan.copiesSeparees || lot.branche || lot.fil) return undefined
  const [rang, autre] = prerequisNonFaits(plan, lot)
  const attendu = plan.lots.find((l) => l.rang === rang)
  if (autre !== undefined || attendu?.etat !== 'en-cours' || attendu.branche) return undefined
  return departDuLotEnAvance(plan, attendu) ? undefined : attendu
}

/** Un lot n'attend-il plus que le travail de celui-ci, avec une place pour partir ? */
export function avanceUtile(plan: PlanDeLots, rang: number): boolean {
  const enCours = plan.lots.filter((l) => l.etat === 'en-cours').length
  return (
    plan.statut === 'en-cours' &&
    enCours < plan.parallele &&
    plan.lots.some((l) => l.etat === 'a-faire' && prerequisAnticipable(plan, l)?.rang === rang)
  )
}

export const noterAvance = (plan: PlanDeLots, rang: number, commit: string): PlanDeLots =>
  avanceUtile(plan, rang) ? avecLot(plan, rang, { avance: commit }) : plan

/** Le commit d'où ce lot est parti, tant que son prérequis n'est pas entré : jusque-là il n'entre pas non plus. */
export function departDuLotEnAvance(plan: PlanDeLots, lot: LotDuPlan): string | undefined {
  const parti = lot.partiEnAvanceSur
  if (!parti) return undefined
  return plan.lots.find((l) => l.rang === parti.rang)?.etat === 'fait' ? undefined : parti.commit
}

function prerequisEnAvance(
  plan: PlanDeLots,
  lot: LotDuPlan
): { rang: number; commit: string } | undefined {
  const attendu = prerequisAnticipable(plan, lot)
  return attendu?.avance ? { rang: attendu.rang, commit: attendu.avance } : undefined
}

const prerequisRestants = (plan: PlanDeLots, lot: LotDuPlan): number[] =>
  prerequisEnAvance(plan, lot) ? [] : prerequisNonFaits(plan, lot)

/** Le premier lot qui tient un fichier de `lot`, et les chemins qu'ils annoncent tous les deux. */
function conflitDeFichiers(
  plan: PlanDeLots,
  lot: LotDuPlan,
  pris: FichiersPris
): { rang: number; fichiers: string[] } | undefined {
  if (ecritAPart(plan, lot)) return undefined
  let conflit: { rang: number; fichiers: string[] } | undefined
  for (const f of lot.fichiers) {
    const tenu = pris.get(normaliserChemin(f))
    if (!tenu) continue
    if (!conflit) conflit = { rang: tenu.rang, fichiers: [] }
    if (tenu.rang === conflit.rang) conflit.fichiers.push(tenu.chemin)
  }
  return conflit
}

/** Pourquoi un lot « à faire » d'un plan en cours ne part pas encore. */
export type AttenteDuLot =
  /** Ses prérequis (« apres ») qui ne sont pas encore faits. */
  | { genre: 'prerequis'; rangs: number[] }
  /** Un lot en cours modifie les mêmes fichiers : ils ne tournent pas en même temps. */
  | { genre: 'fichiers'; rang: number; fichiers: string[] }
  /** Toutes les places (`parallele`) sont prises. */
  | { genre: 'place' }

/**
 * La raison d'attente d'un lot, tirée des MÊMES règles que `lotsAPartir` (2026-11-21 : le lot 11
 * affichait « après 9 » alors que le 9 était fait ; il attendait en réalité le lot 10, qui modifiait
 * le même dossier — « si on peut pas paralléliser, faut être cohérent sur pourquoi »).
 * Ordre : prérequis, puis fichiers, puis place — la raison qui durera le plus longtemps d'abord.
 * `undefined` : rien ne le retient, il part au prochain passage du coordinateur.
 */
export function attenteDuLot(plan: PlanDeLots, lot: LotDuPlan): AttenteDuLot | undefined {
  if (plan.statut !== 'en-cours' || lot.etat !== 'a-faire') return undefined
  const restants = prerequisRestants(plan, lot)
  if (restants.length) return { genre: 'prerequis', rangs: restants }
  const enCours = plan.lots.filter((l) => l.etat === 'en-cours')
  const conflit = conflitDeFichiers(plan, lot, fichiersPris(plan, enCours))
  if (conflit) return { genre: 'fichiers', ...conflit }
  if (enCours.length >= plan.parallele) return { genre: 'place' }
  return undefined
}

/**
 * Le chef change en route le nombre de lots qui tournent ensemble. Un plan déposé avant « une copie par
 * fil » gardait à vie sa file sur les fichiers communs : `enCopies` (le dossier en ouvre aujourd'hui) la
 * lève aussi, et seul ce geste explicite le fait. Baisser ne coupe aucun lot déjà parti.
 */
export function reglerParallele(
  plan: PlanDeLots,
  parallele: unknown,
  enCopies: boolean
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  if (
    typeof parallele !== 'number' ||
    !Number.isInteger(parallele) ||
    parallele < 1 ||
    parallele > PARALLELE_MAX
  )
    return { ok: false, erreur: `« parallele » : entier de 1 à ${PARALLELE_MAX} attendu.` }
  if (plan.statut === 'termine' || plan.statut === 'refuse' || plan.statut === 'remplace')
    return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : plus aucun lot à lancer.` }
  return {
    ok: true,
    plan: { ...plan, parallele, ...(enCopies ? { copiesSeparees: true } : {}) }
  }
}

const avecLot = (plan: PlanDeLots, rang: number, modif: Partial<LotDuPlan>): PlanDeLots => ({
  ...plan,
  lots: plan.lots.map((l) => (l.rang === rang ? { ...l, ...modif } : l))
})

/** Le lot `rang` part dans `fil` : il compte un tour, AVANT le lancement (la place est réservée). */
export function marquerLance(
  plan: PlanDeLots,
  rang: number,
  fil: string,
  maintenant: number
): PlanDeLots {
  // Une relance garde l'heure du PREMIER départ (plan-59c9ac57, lot 3 portait 12:19
  // au lieu de 09:15). La durée compte donc l'attente entre deux passages.
  const lot = plan.lots.find((l) => l.rang === rang)
  const premierDebut = lot?.debut
  const dernierPassage =
    lot?.passage !== undefined && lot.fin !== undefined ? Math.max(0, lot.fin - lot.passage) : 0
  const p = avecLot(plan, rang, {
    etat: 'en-cours',
    fil,
    tour: undefined,
    tourDuChef: undefined,
    agentAdopte: undefined,
    raison: undefined,
    rappelsAuChef: undefined,
    debut: premierDebut ?? maintenant,
    fin: undefined,
    passage: maintenant,
    travailAvant: (lot?.travailAvant ?? 0) + dernierPassage || undefined,
    avance: undefined,
    // Renvoyé dans sa copie avant l'entrée de son prérequis, il en porte toujours le travail.
    partiEnAvanceSur:
      lot &&
      (prerequisEnAvance(plan, lot) ??
        (departDuLotEnAvance(plan, lot) ? lot.partiEnAvanceSur : undefined))
  })
  return { ...p, toursLances: plan.toursLances + 1 }
}

/**
 * Un lot en cours est signalé au chef à 1 h de travail, puis toutes les heures. C'était
 * 2 h : le 30/12/2026 (plan-502d009e), cinq lots en file depuis 10 h 25 n'ont été signalés qu'à midi.
 */
export const LOT_QUI_TRAINE_MS = 60 * 60_000

/** Le temps de travail d'un lot en cours, passages précédents compris, sans l'attente entre deux. */
export const travailDuLot = (lot: LotDuPlan, maintenant: number): number =>
  (lot.travailAvant ?? 0) + (lot.passage === undefined ? 0 : maintenant - lot.passage)

/**
 * LES LOTS QUI AVANCENT SANS FINIR. Le chef n'était réveillé qu'à la FIN d'un lot : le lot 23 de
 * plan-39b038a7 (28/12/2026) a passé 5 h 15 sur 6 h 18 à attendre ses propres simulations, onze lots
 * derrière lui, et c'est l'utilisateur qui l'a vu. Rien n'est coupé ici : le chef tranche.
 * Un lot dont la reprise est en file (rien ne tourne) ne compte pas. Un lot qu'aucun autre n'attend
 * compte : il retient le contrôle final. Exclu jusqu'au 29/12/2026, le dernier lot du plan-b5c66240 a
 * travaillé 8 h sans réveiller personne.
 */
export function lotsQuiTrainent(plan: PlanDeLots, maintenant: number): LotDuPlan[] {
  if (plan.statut !== 'en-cours') return []
  return plan.lots.filter(
    (lot) =>
      lot.etat === 'en-cours' &&
      !lot.repriseEnFile &&
      lot.passage !== undefined &&
      travailDuLot(lot, maintenant) >= LOT_QUI_TRAINE_MS * ((lot.alertesDeLenteur ?? 0) + 1)
  )
}

/**
 * LE MÊME TRAVAIL FAIT DEUX FOIS : les lots en cours, de tous les plans du même projet, qui annoncent
 * les fichiers de `lot`. Le 28/12/2026, deux plans réglaient la même difficulté en même temps, chacun
 * avec ses heures de simulation, et aucun chef ne voyait le plan de l'autre.
 *
 * Un lot qui n'annonce aucun fichier (la correction du contrôle final) reprend tout son plan : il compte
 * pour les fichiers de tous ses lots.
 */
export function lotsSurLesMemesFichiers(
  plans: readonly PlanDeLots[],
  plan: PlanDeLots,
  lot: LotDuPlan
): Array<{ plan: PlanDeLots; lot: LotDuPlan; communs: string[] }> {
  const dossier = (p: PlanDeLots): string => normaliserChemin(p.dossier ?? '')
  const travailles = (p: PlanDeLots, l: LotDuPlan): Pick<LotDuPlan, 'fichiers'> =>
    l.fichiers.length ? l : { fichiers: [...new Set(p.lots.flatMap((x) => x.fichiers))] }
  const siens = travailles(plan, lot)
  return plans
    .filter((p) => p.statut === 'en-cours' && dossier(p) === dossier(plan))
    .flatMap((p) =>
      p.lots
        .filter((l) => l.etat === 'en-cours' && (p.id !== plan.id || l.rang !== lot.rang))
        .map((l) => ({ plan: p, lot: l, communs: fichiersCommuns(siens, travailles(p, l)) }))
    )
    .filter((v) => v.communs.length > 0)
}

/** Les paliers d'une heure déjà franchis sont comptés d'un coup : un chef longtemps occupé n'a qu'un réveil. */
export function noterLenteur(plan: PlanDeLots, rang: number, maintenant: number): PlanDeLots {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (lot?.passage === undefined) return plan
  return avecLot(plan, rang, {
    alertesDeLenteur: Math.floor(travailDuLot(lot, maintenant) / LOT_QUI_TRAINE_MS)
  })
}

/** Le tour du lot est connu (le lancement rend la main au DÉMARRAGE du tour). */
export function noterTourDuLot(plan: PlanDeLots, rang: number, tour: string): PlanDeLots {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (!lot || lot.etat !== 'en-cours' || lot.tour) return plan
  return avecLot(plan, rang, { tour })
}

/** Le chef fait livrer autrement un lot qui attend sa publication : ce tour-là compte aussi. */
export function noterTourDuChef(plan: PlanDeLots, rang: number, tour: string): PlanDeLots {
  const lot = plan.lots.find((l) => l.rang === rang)
  return lot?.etat === 'attend-publication' ? avecLot(plan, rang, { tourDuChef: tour }) : plan
}

/**
 * Les lots en échec (ou interrompus) qui retiennent des lots à faire, directement ou par une
 * chaîne de prérequis eux-mêmes à faire — chacun avec les rangs qu'il bloque, dans l'ordre du plan.
 */
function blocagesParPrerequis(plan: PlanDeLots): Array<{ lot: LotDuPlan; bloques: number[] }> {
  const parRang = new Map(plan.lots.map((l) => [l.rang, l]))
  const bloques = new Map<number, { lot: LotDuPlan; rangs: Set<number> }>()
  for (const lot of plan.lots) {
    if (lot.etat !== 'a-faire') continue
    // `vus` borne la remontée : un plan abîmé sur disque peut porter un cycle.
    const vus = new Set<number>()
    const remonter = (courant: LotDuPlan): void => {
      for (const r of prerequisDe(courant)) {
        const p = parRang.get(r)
        if (!p || vus.has(r)) continue
        vus.add(r)
        if (p.etat === 'echec' || p.etat === 'interrompu') {
          const b = bloques.get(r) ?? { lot: p, rangs: new Set<number>() }
          b.rangs.add(lot.rang)
          bloques.set(r, b)
        } else if (p.etat === 'a-faire') remonter(p)
      }
    }
    remonter(lot)
  }
  return [...bloques.values()]
    .sort((a, b) => a.lot.rang - b.lot.rang)
    .map((b) => ({ lot: b.lot, bloques: [...b.rangs].sort((x, y) => x - y) }))
}

const tousFaits = (plan: PlanDeLots): boolean =>
  plan.lots.length > 0 && plan.lots.every((l) => l.etat === 'fait')

export function jugementFinalAttendu(plan: PlanDeLots): boolean {
  return plan.statut === 'en-cours' && !plan.jugementFinal && tousFaits(plan)
}

const enAttenteDuChef = (plan: PlanDeLots): number[] =>
  plan.lots.filter((l) => l.etat === 'attend-chef').map((l) => l.rang)

const attenteDuChef = (rangs: number[]): string =>
  `${listeDeLots(rangs)} ${rangs.length > 1 ? 'attendent' : 'attend'} la réponse du chef.`

/** Tout est fait, et seule la relecture finale (ou la suite complète qui la précède) retient le plan. */
export function relectureEnEchec(plan: PlanDeLots): boolean {
  const avis = plan.jugementFinal?.etat
  return (
    plan.statut === 'bloque' && tousFaits(plan) && (avis === 'refuse' || avis === 'indisponible')
  )
}

/** Les avis défavorables à rappeler au juge suivant, celui qu'on efface compris. */
export function refusARappeler(plan: PlanDeLots): Pick<PlanDeLots, 'refusPrecedents'> {
  if (plan.jugementFinal?.etat !== 'refuse') return {}
  return {
    refusPrecedents: [...(plan.refusPrecedents ?? []), plan.jugementFinal.detail].slice(
      -REFUS_RAPPELES_MAX
    )
  }
}

/** Refus commun des deux gestes de l’utilisateur sur la relecture finale. */
const SANS_RELECTURE_EN_ECHEC =
  'la relecture finale de ce plan n’est pas en échec, ou un lot reste à faire : rien à décider ici.'

/** GESTE DE L’UTILISATEUR (tableau des lots), jamais du chef : lui ne se dispense pas d’être relu. */
export function renoncerALaRelecture(
  plan: PlanDeLots,
  maintenant: number
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  const avis = plan.jugementFinal
  if (!relectureEnEchec(plan) || (avis?.etat !== 'refuse' && avis?.etat !== 'indisponible'))
    return { ok: false, erreur: SANS_RELECTURE_EN_ECHEC }
  const rendu = avis.etat === 'refuse' ? 'défavorable' : 'indisponible'
  const motif = avis.avantLeJuge ? `suite complète ${rendu}` : `relecture ${rendu}`
  return {
    ok: true,
    plan: statutApres({
      ...plan,
      ...refusARappeler(plan),
      jugementFinal: {
        etat: 'renonce',
        detail: `Terminé sans relecture finale, au choix de l’utilisateur (dernier essai : ${motif}).`,
        le: maintenant,
        avisEcarte: avis.detail
      }
    })
  }
}

/** GESTE DE L’UTILISATEUR : l’avis est effacé, le chemin normal rejoue la suite complète puis le juge. */
export function refaireLaRelecture(
  plan: PlanDeLots
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  if (!relectureEnEchec(plan)) return { ok: false, erreur: SANS_RELECTURE_EN_ECHEC }
  return {
    ok: true,
    plan: statutApres({ ...plan, ...refusARappeler(plan), jugementFinal: undefined })
  }
}

/** Un arrêt de l’utilisateur et une suspension de quota priment sur la fin du dernier lot. */
function statutApres(plan: PlanDeLots): PlanDeLots {
  if (tousFaits(plan) && ['en-cours', 'interrompu', 'bloque'].includes(plan.statut))
    return statutDuJugement(plan)
  if (
    plan.lots.length &&
    (plan.statut === 'en-cours' || plan.statut === 'interrompu') &&
    plan.lots.every((l) => l.etat === 'fait' || l.etat === 'echec')
  ) {
    const echecs = plan.lots.filter((l) => l.etat === 'echec').map((l) => l.rang)
    return {
      ...plan,
      statut: 'bloque',
      raison: `Jugement final impossible tant que ${listeDeLots(echecs)} ${echecs.length > 1 ? 'sont' : 'est'} en échec.`
    }
  }
  if (plan.statut !== 'en-cours' || plan.lots.some((l) => l.etat === 'en-cours')) return plan
  return statutSansLotEnCours(plan)
}

function statutDuJugement(plan: PlanDeLots): PlanDeLots {
  const avis = plan.jugementFinal
  if (avis?.etat === 'accepte')
    return { ...plan, statut: 'termine', raison: `Jugement final favorable — ${avis.detail}` }
  if (avis?.etat === 'renonce') return { ...plan, statut: 'termine', raison: avis.detail }
  if (avis && avis.etat !== 'en-cours') {
    if (avis.avantLeJuge) {
      const etat = avis.etat === 'refuse' ? 'rouge' : 'indisponible'
      const raison = `Suite complète de fin de plan ${etat} — ${avis.detail}`
      return { ...plan, statut: 'bloque', raison }
    }
    const motif = avis.etat === 'refuse' ? 'défavorable' : 'indisponible'
    return { ...plan, statut: 'bloque', raison: `Jugement final ${motif} — ${avis.detail}` }
  }
  const raison = avis
    ? 'Jugement final en cours.'
    : 'Tous les lots sont faits. Jugement final en attente.'
  return plan.statut === 'en-cours' && plan.raison === raison
    ? plan
    : { ...plan, statut: 'en-cours', raison }
}

function statutSansLotEnCours(plan: PlanDeLots): PlanDeLots {
  // Un lot qui attend la réponse du chef n'est pas fini : le plan reste en cours, et le DIT.
  // Ni « terminé », ni « bloqué : un lot attendu a échoué ».
  const attendent = enAttenteDuChef(plan)
  if (attendent.length) return { ...plan, raison: attenteDuChef(attendent) }
  if (lotsAPartir(plan).length) return plan
  const aPublier = plan.lots.filter((l) => l.etat === 'attend-publication').map((l) => l.rang)
  // Un lot qui attend sa publication n'a besoin d'aucun tour : le plan reste en cours, et ses
  // dépendants partiront quand son travail sera dans la base.
  if (aPublier.length) {
    const qui = `${listeDeLots(aPublier)} ${aPublier.length > 1 ? 'attendent leur' : 'attend sa'}`
    return {
      ...plan,
      raison: `${qui} publication : travail vérifié, gardé de côté jusqu’au commit des fichiers qui le bloquent.`
    }
  }
  // Un prérequis en échec retient ses dépendants : le plan le dit bloqué, avec le lot à relancer.
  const blocages = blocagesParPrerequis(plan)
  if (blocages.length) {
    const qui = blocages.map(
      (b) => `le lot ${b.lot.rang} (${LIBELLE_ETAT[b.lot.etat]}) bloque ${listeDeLots(b.bloques)}`
    )
    const relance = blocages.some((b) => b.lot.relanceManuelle)
      ? 'seul le bouton « Relancer » peut reprendre les lots refusés sans relance'
      : `relance-${blocages.length > 1 ? 'les' : 'le'} avec plan_de_lots (action « relancer »)`
    return { ...plan, statut: 'bloque', raison: `${qui.join(' ; ')} — ${relance}.` }
  }
  const aRecevoir = plan.lots.filter((l) => l.etat === 'a-recevoir').map((l) => l.rang)
  // Un lot rendu attend le geste du chef, qui ne coûte aucun tour : le plan reste en cours, et ses
  // dépendants partiront à sa validation.
  if (aRecevoir.length) {
    const qui = `${listeDeLots(aRecevoir)} ${aRecevoir.length > 1 ? 'attendent' : 'attend'}`
    return {
      ...plan,
      raison: `${qui} la réception du chef : la suite part à sa validation.`
    }
  }
  // Plus rien ne repart seul : un lot interrompu ou en échec qu'aucun lot n'attend, ou un prérequis
  // qui ne sera jamais fait (plan abîmé sur disque). Le plan le dit, au lieu de rester « en cours »
  // sans rien lancer.
  const restants = plan.lots.filter((l) => l.etat !== 'fait').map((l) => l.rang)
  const plusieurs = restants.length > 1
  return {
    ...plan,
    statut: 'bloque',
    raison: restants.length
      ? `${listeDeLots(restants)} ne ${plusieurs ? 'repartent' : 'repart'} pas seul${plusieurs ? 's' : ''} : relance avec plan_de_lots (action « relancer »), ou clos le plan.`
      : 'plan sans lot : rien à lancer.'
  }
}

/** Ce que le plan suspendu dit à l'utilisateur : la cause, et le geste qui la lève. */
const suspensionPar = (
  refus: 'quota' | 'connexion',
  rang: number
): Pick<PlanDeLots, 'suspension' | 'raison'> =>
  refus === 'quota'
    ? {
        suspension: undefined,
        raison: `limite de quota atteinte pendant le lot ${rang} : le plan repart seul dès qu’un compte répond.`
      }
    : {
        suspension: 'connexion',
        raison: `connexion du modèle refusée pendant le lot ${rang} : reconnecte le compte ou choisis-en un autre, puis « Reprendre ». Aucun lot ne repart seul.`
      }

/**
 * Un travail validé dans le fil de ce lot vaut pour lui, même hors de son tour compté. Remis en file
 * pendant qu'un tour y travaillait encore, un lot réussi repartait sinon de zéro. Refusé par le chef,
 * il attend une correction : le succès d'un tour commencé avant le refus n'y répond pas.
 */
export const lotRattrapable = (lot: LotDuPlan): boolean =>
  lot.etat === 'echec' || (lot.etat === 'a-faire' && lot.refus === undefined)

/**
 * Fin d'un tour dans le fil `fil`. Seule la fin du tour d'un lot EN COURS compte : une seconde
 * annonce, un fil hors plan ou un autre tour du même fil ne changent rien (plan rendu tel quel).
 * Exception : dans le fil d'un lot en ÉCHEC ou remis en file, un tour dont l'`orchestrate` est validé
 * le rattrape (`lotRattrapable`).
 * Un échec ne relance rien ici (`reparerLot`). Un mur de QUOTA suspend le plan entier, jusqu'au retour d'un compte.
 *
 * La preuve automatique fait partir les dépendants. Une simple réponse, même affirmative,
 * laisse le lot « à recevoir » et ses dépendants attendent le chef.
 *
 * Exception : la fin du tour REPRIS d'un lot interrompu (son agent a survécu au redémarrage) est
 * notée — sinon son résultat et son compte rendu étaient perdus (objection du juge).
 * Le plan reste interrompu tant que des lots attendent encore. Un
 * agent PERDU (mort avec l'app) n'apporte rien : le lot reste interrompu, la reprise le relance.
 *
 * Un tour fini sans erreur dont la réponse se déclare bloquée (« ⛔ Bloqué », « ⚠️ Non résolu »)
 * est un ÉCHEC, avec sa ligne de blocage pour raison : noté « fait », le chef ne le relançait pas.
 * Seule la réponse visible compte, pas une suggestion invisible qui citerait le marqueur.
 * Même chose pour un `orchestrate` en échec hors quota (copie de travail expirée) : le
 * tour finit `ok` sur « Échec du workflow », et « fait » rendait le lot impossible à relancer.
 *
 * LIMITE D'USAGE (plan-c21413ba, 2026-10-28) : un lot coupé par le mur — erreur du tour
 * OU de son `orchestrate` — est en ÉCHEC, et son tour, qu'il n'a pas pu dépenser, n'est pas compté.
 * Sans cela, 3 lots coupés étaient notés « fait » sans une ligne écrite. Le mur se lit sur ces
 * erreurs seulement, jamais dans la réponse : un lot qui travaille sur la détection du quota cite
 * la phrase dans son résumé.
 *
 * Une CONNEXION EXPIRÉE suit exactement la même règle (`refusDuCompte`) : seul le geste change.
 */
export function noterFinDeTour(
  plan: PlanDeLots,
  fil: string,
  issue: IssueDuTour,
  maintenant: number
): { plan: PlanDeLots; effet: 'note' | 'deja-note' | 'hors-plan' | 'autre-tour'; lot?: LotDuPlan } {
  const lot = plan.lots.find((l) => l.fil === fil)
  if (!lot) return { plan, effet: 'hors-plan' }
  const reprisApresRedemarrage =
    lot.etat === 'interrompu' && issue.repris === true && issue.perdu !== true
  // Lot en échec repris À LA MAIN dans son fil (hors « Relancer ») : un travail validé par le
  // contrôle final le rattrape. Sans cela le tableau le gardait en échec et proposait de tout refaire.
  const rattrapage =
    lotRattrapable(lot) &&
    issue.orchestrationReussie === true &&
    (!issue.tour || issue.tour !== lot.tour)
  // Un nouveau tour annule la reprise de l'envoi et renvoie toute la copie : c'est lui qui conclut.
  const envoiRemplace = lot.etat === 'attend-publication' && lot.raison === RAISON_ENVOI_A_REPRENDRE
  if (lot.etat !== 'en-cours' && !reprisApresRedemarrage && !rattrapage && !envoiRemplace)
    return { plan, effet: 'deja-note', lot }
  if (lot.etat === 'en-cours' && lot.agentAdopte && !issue.repris)
    return { plan, effet: 'autre-tour', lot }
  // Le tour du rattrapage n'est jamais celui du premier essai : ce contrôle ne vaut que pour l'essai.
  if (!rattrapage && !envoiRemplace && issue.tour && lot.tour && issue.tour !== lot.tour)
    return { plan, effet: 'autre-tour', lot }
  const { resultat, refusCompte } = examinerFinDeTour(plan.chef, issue)
  // Un rattrapage sans preuve laisse l’échec d’origine intact et ne rend aucun tour.
  if (rattrapage && resultat.etat !== 'fait') return { plan, effet: 'deja-note', lot }
  let suivant = avecLot(plan, lot.rang, {
    ...resultat,
    // Le lancement rend la main avant de connaître le tour : sans lui, un essai précédent refusé
    // décidait à la place de celui-ci (`suivreLesPublications`).
    tour: issue.tour ?? lot.tour,
    fin: maintenant,
    repriseEnFile: undefined,
    agentAdopte: undefined,
    runsAPublier: undefined
  })
  if (rattrapage && suivant.statut === 'bloque')
    suivant = { ...suivant, statut: 'en-cours', raison: undefined }
  // TOUR RENDU (2026-10-29, demande de l'utilisateur) : le mur de quota, et
  // tout lancement qui n'a jamais démarré — premier départ ou relance par le chef, l'utilisateur ou
  // un ordre. `marquerLance` compte le tour AVANT le lancement ; il n'a rien coûté. Une seule fois,
  // même quand le refus de lancement vient lui-même du mur.
  if (refusCompte || issue.nonDemarre === true)
    suivant = { ...suivant, toursLances: Math.max(0, suivant.toursLances - 1) }
  if (refusCompte && suivant.statut === 'en-cours')
    suivant = { ...suivant, statut: 'suspendu-quota', ...suspensionPar(refusCompte, lot.rang) }
  suivant = statutApres(suivant)
  return { plan: suivant, effet: 'note', lot: suivant.lots.find((l) => l.rang === lot.rang) }
}

/** Un lot qui n'a pas pu partir (fil non créé) : en échec, sans compter de tour. */
export function marquerEchec(
  plan: PlanDeLots,
  rang: number,
  raison: string,
  maintenant: number
): PlanDeLots {
  return statutApres(
    avecLot(plan, rang, { etat: 'echec', raison: raison.slice(0, RAISON_MAX), fin: maintenant })
  )
}

/** La demande de commit est partie (ou personne ne tient les fichiers) : la raison le dit. */
export function noterDemandeDeCommit(
  plan: PlanDeLots,
  rang: number,
  fichiers: readonly string[],
  fils: readonly string[]
): PlanDeLots {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (!lot || lot.etat !== 'attend-publication') return plan
  return avecLot(plan, rang, { raison: raisonDAttenteDePublication(fichiers, fils) })
}

/** Les états d'un run dont le travail est entré dans la base (`run-worktree-coordinator.ts`). */
const RUN_PUBLIE: ReadonlySet<string> = new Set(['published', 'complete', 'cleanup-pending'])

const RUN_EN_ROUTE: ReadonlySet<string> = new Set(['blocked', 'pending', 'integrating'])

/**
 * Le travail bloqué puis publié PENDANT le tour du lot : personne ne l'a vu bloqué, le lot n'attendait
 * pas encore. Le lien est le tour, pas l'heure (`debut` survit aux relances). Le DERNIER run du tour
 * doit être entré, sans qu'un autre travail valable de ce tour reste dehors.
 */
function publiePendantLeTour(
  duFil: readonly ActiviteDeRun[],
  tour: string | undefined
): ActiviteDeRun | undefined {
  const duTour = tour ? duFil.filter((a) => a.turnId === tour) : []
  if (duTour.some((a) => RUN_EN_ROUTE.has(a.publication ?? '') && a.verdict !== 'red'))
    return undefined
  const [dernier] = duTour.sort((a, b) => (b.startedAtMs ?? 0) - (a.startedAtMs ?? 0))
  return dernier && RUN_PUBLIE.has(dernier.publication ?? '') ? dernier : undefined
}

/**
 * Le travail attendu n'entrera plus seul : tous les runs en route du tour du lot (à défaut, du fil) sont
 * arrêtés. Un seul que l'app reprend encore suffit à attendre.
 */
function arreteSansEntrer(
  duFil: readonly ActiviteDeRun[],
  tour: string | undefined
): ActiviteDeRun | undefined {
  const enRoute = duFil.filter((a) => RUN_EN_ROUTE.has(a.publication ?? ''))
  const duTour = enRoute.filter((a) => tour && a.turnId === tour)
  const suivis = duTour.length ? duTour : enRoute
  return suivis.every((a) => a.plusDeReprise) ? suivis.at(-1) : undefined
}

/**
 * LE LOT SUIT SON TRAVAIL GARDÉ DE CÔTÉ. Pour chaque lot qui attend sa publication : un run de son
 * fil vu BLOQUÉ est retenu. Sa publication avec contrôles réussis libère la suite, comme celle déjà
 * faite avant la fin du tour (`publiePendantLeTour`).
 * Sans résultat des contrôles, le chef garde la réception. Reprises épuisées : le lot est en échec, avec la cause.
 */
export function suivreLesPublications(
  plan: PlanDeLots,
  activites: readonly ActiviteDeRun[],
  maintenant: number
): { plan: PlanDeLots; publies: number[]; arretes: number[] } {
  let suivant = plan
  const publies: number[] = []
  const arretes: number[] = []
  for (const lot of plan.lots) {
    if (lot.etat !== 'attend-publication' || !lot.fil) continue
    const envoi = lot.raison === RAISON_ENVOI_A_REPRENDRE ? activiteDeLEnvoi(lot.fil) : undefined
    const duFil = activites.filter(
      (a) => a.conversationId === lot.fil && (!envoi || a.agentId === envoi)
    )
    if (!duFil.length) continue
    const retenus = lot.runsAPublier ?? []
    const publie =
      duFil.find(
        (a) =>
          (a.agentId === envoi || retenus.includes(a.agentId)) &&
          RUN_PUBLIE.has(a.publication ?? '')
      ) ??
      publiePendantLeTour(duFil, lot.tour) ??
      publiePendantLeTour(duFil, lot.tourDuChef)
    if (publie) {
      const resultat = resultatDePublication(publie.verdict)
      suivant = avecLot(suivant, lot.rang, {
        ...resultat,
        runsAPublier: undefined,
        tourDuChef: undefined,
        fin: maintenant
      })
      publies.push(lot.rang)
      continue
    }
    const arrete = arreteSansEntrer(duFil, lot.tour)
    if (arrete) {
      suivant = marquerEchec(
        suivant,
        lot.rang,
        `le travail n’est pas entré : ${arrete.detail || 'l’app ne le reprend plus seule'}`,
        maintenant
      )
      arretes.push(lot.rang)
      continue
    }
    const nouveaux = duFil
      .filter((a) => a.publication === 'blocked' && a.verdict !== 'red')
      .map((a) => a.agentId)
      .filter((id) => !retenus.includes(id))
    if (nouveaux.length)
      suivant = avecLot(suivant, lot.rang, { runsAPublier: [...retenus, ...nouveaux] })
  }
  return { plan: publies.length ? statutApres(suivant) : suivant, publies, arretes }
}

export { statutApres as statutApresLancements }

/** Un fil déjà repris par l’application au démarrage garde sa place, sans second lancement. */
export function relireAuDemarrage(lu: PlanDeLots, tourActif: (fil: string) => boolean): PlanDeLots {
  // La reprise d'un envoi ne vit qu'en mémoire : personne ne la rejouera, le lot l'attendrait toujours.
  const p = lu.lots
    .filter((l) => l.etat === 'attend-publication' && l.raison === RAISON_ENVOI_A_REPRENDRE)
    .reduce(
      (plan, l) =>
        marquerEchec(
          plan,
          l.rang,
          'l’app a redémarré avant le nouvel essai : le travail est resté dans la copie du fil.',
          l.fin ?? Date.now()
        ),
      lu
    )
  const interrompu = interrompreAuDemarrage({
    ...sansPauseAbandonnee(p),
    parallele: paralleleRelu(p.parallele),
    avertissements: p.avertissements ?? [],
    // Une décision abîmée sur disque est sautée, pas le plan.
    ...(p.decisions
      ? {
          decisions: p.decisions.filter(
            (d) =>
              !!d &&
              typeof d.texte === 'string' &&
              typeof d.de === 'string' &&
              typeof d.le === 'number'
          )
        }
      : {})
  })
  return interrompu.lots.reduce(
    (plan, l) =>
      l.fil && l.etat === 'interrompu' && tourActif(l.fil) ? adopterLotRepris(plan, l.fil) : plan,
    interrompu
  )
}

/**
 * Redémarrage de l'app : un lot en cours a perdu son SUIVI, pas forcément son agent. Un agent reconnu
 * vivant ensuite remet son lot en cours (`adopterLotRepris`) ; les autres repartent une fois ces
 * survivants connus (`reprendreApresRedemarrage`).
 */
export function interrompreAuDemarrage(plan: PlanDeLots): PlanDeLots {
  const avis = plan.jugementFinal
  // Ne jamais déduire un accord du seul état des lots ou repayer un avis devenu illisible.
  if (avis !== undefined && tousFaits(plan)) {
    if (
      avis &&
      avis.etat !== 'en-cours' &&
      ['accepte', 'refuse', 'indisponible', 'renonce'].includes(avis.etat) &&
      typeof avis.detail === 'string' &&
      avis.detail.trim()
    )
      return plan
    const statut = plan.statut === 'termine' ? 'en-cours' : plan.statut
    // Coupée par le redémarrage, la relecture n'a rien rendu : elle se refait, sans attendre personne.
    if (avis?.etat === 'en-cours') return statutApres({ ...plan, statut, jugementFinal: undefined })
    return statutApres({
      ...plan,
      statut,
      jugementFinal: { etat: 'indisponible', detail: 'Décision illisible sur disque.' }
    })
  }
  const tournait = plan.lots.some((l) => l.etat === 'en-cours')
  // Aucun lot ne tournait : rien n'a été interrompu, le plan reste tel quel. Un lot qui attend le
  // chef repart par son ordre, un lot qui attend sa publication par la base, un lot rendu par la
  // réception du chef ; un lot resté à lancer (fermeture engagée) repart seul
  // (`CoordinateurDesPlans.lancerApresDemarrage`).
  if (!tournait) return plan
  return {
    ...plan,
    statut: plan.statut === 'en-cours' ? 'interrompu' : plan.statut,
    raison: plan.statut === 'en-cours' ? RAISON_REDEMARRAGE : plan.raison,
    // La file des reprises meurt avec l'app : une reprise qui y attendait est à refaire.
    lots: plan.lots.map((l) =>
      l.etat === 'en-cours'
        ? {
            ...l,
            etat: 'interrompu',
            raison: 'l’app a redémarré pendant ce lot.',
            repriseEnFile: undefined
          }
        : l
    )
  }
}

const RAISON_REDEMARRAGE = 'l’app a redémarré pendant le plan : ses lots coupés repartent seuls.'

/** La seconde phrase est sur les plans enregistrés quand il fallait encore cliquer « Reprendre ». */
const RAISONS_DE_REDEMARRAGE: ReadonlySet<string | undefined> = new Set([
  RAISON_REDEMARRAGE,
  'l’app a redémarré pendant le plan : reprends-le avec le bouton « Reprendre ».'
])

/**
 * LE PLAN COUPÉ PAR UN REDÉMARRAGE REPART SANS CLIC (demande de l'utilisateur) : fermée le soir,
 * rouverte le matin, l'app laissait ses plans à l'arrêt. La raison fait le tri, car un plan importé
 * d'un autre poste est « interrompu » lui aussi et attend que son dossier soit vérifié.
 *
 * Un fil occupé n'est pas adopté, contrairement au bouton : les agents survivants le sont déjà, il
 * reste donc un tour étranger au lot, dont la fin ne le conclurait jamais. Le lot part après lui.
 */
export function reprendreApresRedemarrage(plan: PlanDeLots): PlanDeLots {
  if (plan.statut !== 'interrompu' || !RAISONS_DE_REDEMARRAGE.has(plan.raison)) return plan
  const repris = reprendrePlan(plan)
  return repris.ok ? repris.plan : plan
}

/**
 * AUCUN PLAN N'ATTEND UN REDÉMARRAGE D'AUTOWIN (choix de l'utilisateur, 2026-12-19). Chaque
 * changement du moteur, venu de n'importe quel fil, arrêtait les plans à la fin de leur lot jusqu'au
 * redémarrage, qui attend que plus rien ne tourne nulle part : la nuit du 19/12, chaque lot des
 * plans suivis n'est reparti qu'au redémarrage suivant, jusqu'à 1 h 40 plus tard. Le nouveau code se
 * charge désormais au prochain moment calme ; un plan qui corrige Autowin pour lui-même continue sur
 * l'ancien code jusque-là.
 *
 * Cette phrase reste sur les plans enregistrés pendant une ancienne pause : relu, le plan l'oublie,
 * sinon le tableau la montrerait à côté de lots qui tournent.
 */
export const RAISON_PAUSE_ABANDONNEE =
  'en pause : Autowin redémarre pour charger son nouveau code dès que les lots en cours ont fini ; le plan repart seul ensuite.'

function sansPauseAbandonnee(plan: PlanDeLots): PlanDeLots {
  return plan.raison === RAISON_PAUSE_ABANDONNEE ? { ...plan, raison: undefined } : plan
}

const RAISON_REPRISE_EN_FILE =
  'sa reprise attend son tour dans la file des reprises, après le redémarrage : rien ne tourne encore. « Relancer » le fait repartir tout de suite.'

/**
 * LE PLAN SUIT L'AGENT QUI A SURVÉCU (2026-10-30, demande de l'utilisateur). Vécu sur
 * plan-b4358910 : l'app redémarre, l'agent du lot 1 continue, et le chef affiche « interrompu » à côté
 * d'un fil qui tourne. Dès qu'un travail est reconnu dans le fil d'un lot (tour de chat repris, run
 * rattaché ou relancé), ce lot redevient en cours, sans nouveau tour. Le plan repart avec lui SAUF
 * s'il reste un lot interrompu : celui-là a perdu son agent, `reprendreApresRedemarrage` le relance.
 *
 * `tour` : le travail d'un AUTRE tour du même fil (ancien point de reprise) n'adopte pas le lot.
 *
 * Le premier geste d'une reprise qui attendait dans la file (`noterRepriseEnFile`) retire sa marque :
 * un agent tourne désormais, le lot n'est plus relançable.
 */
export function adopterLotRepris(plan: PlanDeLots, fil: string, tour?: string): PlanDeLots {
  const enFile = plan.lots.find((l) => l.fil === fil && l.etat === 'en-cours' && l.repriseEnFile)
  if (enFile) {
    const attendu = enFile.repriseEnFile?.tour
    return tour && attendu && tour !== attendu
      ? plan
      : avecLot(plan, enFile.rang, { repriseEnFile: undefined, raison: undefined })
  }
  const lot = plan.lots.find((l) => l.fil === fil && l.etat === 'interrompu')
  if (!lot || (tour && lot.tour && tour !== lot.tour)) return plan
  const adopte = avecLot(plan, lot.rang, {
    etat: 'en-cours',
    raison: undefined,
    agentAdopte: true
  })
  return adopte.statut === 'interrompu' && !adopte.lots.some((l) => l.etat === 'interrompu')
    ? { ...adopte, statut: 'en-cours', raison: undefined }
    : adopte
}

/**
 * LA REPRISE MISE EN FILE N'EST PAS UN AGENT AU TRAVAIL (plan-db54feb7, 12/11/2026). Au redémarrage, le
 * travail d'un lot repart par la file des reprises, qui les fait passer une par une et chacune
 * jusqu'à sa fin : celle du lot 1 y a attendu 5 h 14, fil muet, pendant que le tableau le disait en
 * cours et que « relancer » répondait « rien à relancer ». Le lot est adopté comme avant — « Reprendre »
 * n'y lance pas un second agent —, mais marqué : il se relance (`relancerLot`), et la reprise
 * remplacée ne part plus (`repriseAbandonnee`). Un second appel pour le même lot ne change rien.
 */
export function noterRepriseEnFile(
  plan: PlanDeLots,
  fil: string,
  tour: string | undefined,
  maintenant: number
): PlanDeLots {
  if (plan.lots.some((l) => l.fil === fil && l.repriseEnFile)) return plan
  const adopte = adopterLotRepris(plan, fil, tour)
  if (adopte === plan) return plan
  const lot = adopte.lots.find((l) => l.fil === fil && l.etat === 'en-cours')
  if (!lot) return adopte
  return avecLot(adopte, lot.rang, {
    raison: RAISON_REPRISE_EN_FILE,
    repriseEnFile: { depuis: maintenant, ...(tour ? { tour } : {}) }
  })
}

/** Vrai quand la reprise de ce tour, encore en file, a été remplacée par une relance du lot. */
export function repriseAbandonnee(plan: PlanDeLots, fil: string, tour?: string): boolean {
  return plan.lots.some((l) => l.fil === fil && (l.reprisesAbandonnees ?? []).includes(tour ?? ''))
}

/**
 * Les états d'où un lot se relance. `attend-publication` en est : c'est la sortie de l'utilisateur
 * si personne ne commite les fichiers qui bloquent (le chef, lui, en est empêché par son outil,
 * `plans-de-lots-app.ts`). Un lot en cours seulement quand sa reprise attend dans la file : rien ne tourne.
 */
export function lotRelancable(lot: LotDuPlan): boolean {
  return (
    lot.etat === 'echec' ||
    lot.etat === 'interrompu' ||
    lot.etat === 'attend-publication' ||
    (lot.etat === 'en-cours' && lot.repriseEnFile !== undefined)
  )
}

/**
 * Reprise d'un plan suspendu (quota), interrompu (redémarrage) ou arrêté : le bouton du tableau, et
 * l'app après un redémarrage (`reprendreApresRedemarrage`). Un plan arrêté ne repart que par le
 * bouton. Les lots interrompus repartent dans LEUR fil.
 *
 * `filOccupe` : un lot interrompu dont le fil tourne encore (agent repris après le redémarrage) est
 * ADOPTÉ — remis en cours sans nouveau tour, sa fin le notera. Le relancer aurait mis un second
 * agent dans la même session (objection du juge).
 */
export function reprendrePlan(
  plan: PlanDeLots,
  filOccupe?: (fil: string) => boolean
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  if (!['suspendu-quota', 'interrompu', 'arrete'].includes(plan.statut))
    return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : rien à reprendre.` }
  const repris: PlanDeLots = {
    ...plan,
    statut: 'en-cours',
    suspension: undefined,
    raison: undefined,
    lots: plan.lots.map((l): LotDuPlan => {
      if (l.etat === 'interrompu' && l.fil && filOccupe?.(l.fil))
        return { ...l, etat: 'en-cours', raison: undefined, agentAdopte: true }
      // Un lot coupé par le compte n'a pas échoué sur son contenu : il repart avec le plan.
      return l.etat === 'interrompu' ||
        (l.etat === 'echec' && !l.relanceManuelle && refusDuCompte(l.raison))
        ? { ...l, etat: 'a-faire', raison: undefined, tour: undefined }
        : l
    })
  }
  return { ok: true, plan: statutApres(repris) }
}

function refusDeRelance(plan: PlanDeLots): { ok: false; erreur: string } | undefined {
  if (plan.statut === 'suspendu-quota')
    return {
      ok: false,
      erreur: `${planSuspendu(plan)} : ${plan.suspension ? 'seul l’utilisateur le reprend (bouton « Reprendre » du tableau)' : 'l’app le reprend seule dès qu’un compte répond (« Reprendre » du tableau le fait tout de suite)'}.`
    }
  if (!['en-cours', 'termine', 'bloque'].includes(plan.statut))
    return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : relance impossible.` }
  return undefined
}

/** Un ordre pour un lot rendu vaut refus. Pour un lot en attente, il porte la réponse à sa question. */
export function repriseParOrdre(
  plan: PlanDeLots,
  lot: LotDuPlan,
  prompt: string
): ReturnType<typeof refuserLot> {
  if (lot.etat === 'a-recevoir') return refuserLot(plan, lot.rang, prompt.slice(0, MOTIF_MAX))
  if (lot.etat === 'a-faire' || lot.etat === 'attend-chef')
    return reprendreLotEnAttente(plan, lot.rang)
  return relancerLot(plan, lot.rang)
}

/**
 * Le chef reprend par ordre un lot qui attend sa réponse ou une place. Une remise en file
 * rejouerait la demande initiale sans la réponse. Les limites de lancement restent les mêmes.
 */
export function reprendreLotEnAttente(
  plan: PlanDeLots,
  rang: number
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (!lot || (lot.etat !== 'a-faire' && lot.etat !== 'attend-chef'))
    return { ok: false, erreur: `le lot ${rang} n’attend ni place ni réponse du chef.` }
  const refus = refusDeRelance(plan)
  if (refus) return refus
  return { ok: true, plan: { ...plan, statut: 'en-cours', raison: undefined } }
}

/**
 * Relance d'un lot en échec ou interrompu, demandée par le chef. Elle compte un tour de plus.
 * Refusée sur un plan suspendu par le quota : seul l'utilisateur reprend après la limite. Permise
 * sur un plan BLOQUÉ : relancer le lot fautif est la seule sortie, ses dépendants suivront.
 * Un lot dont la reprise attendait dans la file la voit abandonnée (`repriseAbandonnee`).
 */
export function relancerLot(
  plan: PlanDeLots,
  rang: number,
  origine: 'chef' | 'tableau' = 'chef'
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (!lot)
    return { ok: false, erreur: `lot ${rang} inconnu : le plan a ${plan.lots.length} lots.` }
  const refus = refusDeRelance(plan)
  if (refus) return refus
  if (lot.etat === 'attend-chef')
    return {
      ok: false,
      erreur: `le lot ${rang} attend la réponse du chef. Quand elle permet de reprendre, envoie-la avec ecrire_a_un_fil, nature « ordre ».`
    }
  if (!lotRelancable(lot))
    return { ok: false, erreur: `le lot ${rang} est ${LIBELLE_ETAT[lot.etat]} : rien à relancer.` }
  if (lot.relanceManuelle && origine !== 'tableau')
    return {
      ok: false,
      erreur: `lot ${rang} refusé sans relance. Seul l’utilisateur peut choisir « Relancer » dans le tableau.`
    }
  const enFile = lot.repriseEnFile
  const p = avecLot(plan, rang, {
    etat: 'a-faire',
    ...(origine === 'tableau' ? { renvois: 0, relanceManuelle: undefined } : {}),
    raison: undefined,
    reparation: echecQueLAppReprend(lot) ? { essai: 0, raison: lot.raison ?? '' } : undefined,
    tour: undefined,
    ...(enFile
      ? {
          repriseEnFile: undefined,
          reprisesAbandonnees: [...(lot.reprisesAbandonnees ?? []), enFile.tour ?? '']
        }
      : {})
  })
  return { ok: true, plan: { ...p, statut: 'en-cours', raison: undefined } }
}

/**
 * UN LOT EN ÉCHEC REPART SEUL, comme le fil d'une conversation (`reparation-du-refus.ts`). Le 30/12/2026,
 * quatre lots de plan-502d009e se sont arrêtés pour une icône, un mot manquant ou un git trop lent après
 * un redémarrage, travail gardé par ailleurs. Rend `undefined` quand il faut attendre
 * (`plan-de-lots-veille.ts`) ou que le chef doit agir : relances épuisées, arrêt voulu, plan à l'arrêt.
 */
export function reparerLot(
  plan: PlanDeLots,
  rang: number,
  rouge?: RougeALEntree
): PlanDeLots | undefined {
  const lot = plan.lots.find((l) => l.rang === rang)
  const faits = lot?.reparation?.essai ?? 0
  if (!lot || !echecQueLAppReprend(lot) || estUnePanneDeLancement(lot.raison)) return undefined
  if (faits >= REPARATIONS_DE_LOT_MAX) return undefined
  const relance = relancerLot(plan, rang)
  if (!relance.ok) return undefined
  return avecLot(relance.plan, rang, {
    reparation: { essai: faits + 1, raison: lot.raison ?? '', ...(rouge ? { rouge } : {}) }
  })
}

/**
 * Un lot passé « fait » par les contrôles automatiques n'a jamais été reçu : un chiffre visé et manqué
 * n'avait alors aucune place sur sa ligne. Seul l'écart s'ajoute ; l'issue, sa raison et sa date restent.
 */
function noterLEcartDUnLotFait(
  plan: PlanDeLots,
  lot: LotDuPlan,
  preuve: unknown,
  ecart: unknown
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  const controle = verifierPreuveEtEcart(
    plan,
    { du: `du lot ${lot.rang}`, sujet: `le lot ${lot.rang}`, critere: lot.critere },
    preuve,
    ecart
  )
  if (!controle.ok) return controle
  const { sousLeBut } = controle.champs
  if (!sousLeBut)
    return { ok: false, erreur: `le lot ${lot.rang} est déjà fait : seul un écart s’y ajoute.` }
  return { ok: true, plan: avecLot(plan, lot.rang, { sousLeBut }) }
}

/** Une réception individuelle peut débloquer le plan sans consommer un tour. */
export function validerLot(
  plan: PlanDeLots,
  rang: number,
  preuve: unknown,
  maintenant: number,
  ecart: unknown
): { ok: true; plan: PlanDeLots } | { ok: false; erreur: string } {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (!lot)
    return { ok: false, erreur: `lot ${rang} inconnu : le plan a ${plan.lots.length} lots.` }
  if (lot.etat === 'fait' && !lot.sousLeBut) return noterLEcartDUnLotFait(plan, lot, preuve, ecart)
  // « attend-publication » : son travail peut entrer par une autre copie que le run guetté, qui ne
  // publiera alors jamais. Sans ce geste, le plan attendrait sans fin.
  if (lot.etat !== 'echec' && lot.etat !== 'a-recevoir' && lot.etat !== 'attend-publication')
    return {
      ok: false,
      erreur: `le lot ${rang} est ${LIBELLE_ETAT[lot.etat]} : seul un lot à recevoir, en échec ou qui attend sa publication se valide.`
    }
  const controle = verifierPreuveEtEcart(
    plan,
    { du: `du lot ${rang}`, sujet: `le lot ${rang}`, critere: lot.critere },
    preuve,
    ecart
  )
  if (!controle.ok) return controle
  const fait = avecLot(plan, rang, {
    ...controle.champs,
    runsAPublier: undefined,
    fin: maintenant
  })
  return {
    ok: true,
    plan: statutApres(
      fait.statut === 'bloque' ? { ...fait, statut: 'en-cours', raison: undefined } : fait
    )
  }
}

/**
 * CLÔTURE DIRECTE DU PLAN PAR LE CHEF : quand le chef a fini lui-même les lots restants (échecs et
 * dépendants « à faire »), les valider un par un relançait aussitôt les dépendants alors que leur
 * travail était déjà terminé, et `validerLot` refuse « à faire » pour protéger des erreurs de rang.
 * Ici tous les lots encore ouverts passent « fait » ensemble avec les mêmes preuves et garde-fous,
 * le plan attend le juge sans lancer de lot ni compter de tour, et les lots déjà faits restent
 * intacts. Refusé tant qu'un lot tourne encore.
 */
export function clorePlan(
  plan: PlanDeLots,
  preuve: unknown,
  maintenant: number,
  ecart: unknown
): { ok: true; plan: PlanDeLots; clos: number[] } | { ok: false; erreur: string } {
  if (plan.statut === 'termine' || plan.statut === 'refuse' || plan.statut === 'remplace')
    return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : rien à clore.` }
  const enCours = plan.lots.filter((l) => l.etat === 'en-cours').map((l) => l.rang)
  if (enCours.length)
    return {
      ok: false,
      erreur: `${listeDeLots(enCours)} ${enCours.length > 1 ? 'sont' : 'est'} encore en cours : attends leur fin ou arrête-les avant de clore le plan.`
    }
  const ouverts = plan.lots.filter((l) => l.etat !== 'fait').map((l) => l.rang)
  if (!ouverts.length)
    return {
      ok: false,
      erreur: relectureEnEchec(plan)
        ? 'rien à clore : tous les lots sont faits, seule la relecture finale manque. S’en passer ou la refaire revient à l’utilisateur : dis-lui d’utiliser « Terminer sans relecture » ou « Refaire la relecture » dans le tableau des lots.'
        : 'tous les lots sont déjà faits : rien à clore.'
    }
  const controle = verifierPreuveEtEcart(plan, { du: 'du plan', sujet: 'le plan' }, preuve, ecart)
  if (!controle.ok) return controle
  const lots = plan.lots.map((l) =>
    l.etat === 'fait'
      ? l
      : {
          ...l,
          ...controle.champs,
          fin: maintenant,
          runsAPublier: undefined,
          repriseEnFile: undefined
        }
  )
  return {
    ok: true,
    // Recevoir les lots ne donne pas au chef le droit de lever une pause de l’utilisateur.
    plan: statutApres({
      ...plan,
      statut:
        plan.statut === 'arrete' || plan.statut === 'suspendu-quota' ? plan.statut : 'en-cours',
      lots
    }),
    clos: ouverts
  }
}

/** Un renvoi compte un tour au départ. Un refus sans renvoi garde le résultat et bloque ses dépendants. */
export function refuserLot(
  plan: PlanDeLots,
  rang: number,
  motif: unknown,
  action: 'refuser' | 'bloquer' = 'refuser'
): { ok: true; plan: PlanDeLots; blocage?: string } | { ok: false; erreur: string } {
  const lot = plan.lots.find((l) => l.rang === rang)
  if (!lot)
    return { ok: false, erreur: `lot ${rang} inconnu : le plan a ${plan.lots.length} lots.` }
  if (lot.etat !== 'a-recevoir')
    return {
      ok: false,
      erreur: `le lot ${rang} est ${LIBELLE_ETAT[lot.etat]} : seul un lot à recevoir se refuse${lot.etat === 'echec' && !lot.relanceManuelle ? ' — un lot en échec se relance (action « relancer »)' : ''}.`
    }
  const texte = typeof motif === 'string' ? motif.trim() : ''
  if (texte.length < CRITERE_MIN)
    return {
      ok: false,
      erreur: `« motif » attendu (${CRITERE_MIN} caractères au moins) : ce qui manque au lot, constaté, et ce qu’il doit rendre.`
    }
  if (texte.length > MOTIF_MAX)
    return { ok: false, erreur: `motif de ${texte.length} caractères : ${MOTIF_MAX} au plus.` }
  if (plan.statut === 'suspendu-quota')
    return {
      ok: false,
      erreur: `${planSuspendu(plan)} : le lot ne pourrait pas repartir. Dis à l’utilisateur ce qui manque ; il reprendra le plan (bouton « Reprendre »).`
    }
  // Comme une relance : un plan interrompu ou arrêté ne repart que par le geste de l'utilisateur.
  if (!['en-cours', 'termine', 'bloque'].includes(plan.statut))
    return {
      ok: false,
      erreur: `plan ${LIBELLE_STATUT[plan.statut]} : le lot ne pourrait pas repartir. Dis à l’utilisateur ce qui manque au lot ${rang}.`
    }
  const renvois = nombreRenvois(lot)
  if (action === 'bloquer' || renvois >= RENVOIS_MAX) {
    const limite = renvois >= RENVOIS_MAX ? ` après ${renvois} renvois` : ''
    const blocage = `Lot ${rang} en échec sans relance${limite}. Seul l’utilisateur peut choisir « Relancer » dans le tableau.`
    const echec = avecLot(plan, rang, {
      etat: 'echec',
      refus: texte,
      relanceManuelle: true,
      raison: `Refus sans relance${limite}. ${texte.replace(/\s+/g, ' ')}`.slice(0, RAISON_MAX)
    })
    return { ok: true, plan: statutApres(echec), blocage }
  }
  const refuse = avecLot(plan, rang, {
    etat: 'a-faire',
    refus: texte,
    renvois: renvois + 1,
    raison: `refusé par le chef : ${texte.replace(/\s+/g, ' ')}`.slice(0, RAISON_MAX),
    tour: undefined
  })
  return { ok: true, plan: statutApres({ ...refuse, statut: 'en-cours', raison: undefined }) }
}
