import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { attendreFichier, deposerFichier, relireFichier } from '../gel/ecriture-hors-fil'
import { autowinAppDataRoot } from '../app/app-data'
import {
  ajouterLots,
  creerPlan,
  decisionDeDepot,
  empreintePlan,
  lirePlanDeLots,
  noterDecision
} from '../../shared/plan-de-lots'
import {
  estPlanLisible,
  LIBELLE_STATUT,
  libelleDuStatut,
  paralleleRelu,
  planSansPlafond,
  REPARATIONS_DE_LOT_MAX,
  type ActiviteDeRun,
  type IssueDuTour,
  type JugementFinal,
  type LotDuPlan,
  type PlanDeLots,
  type StatutDuPlan,
  type VuePlanDeLots
} from '../../shared/plan-de-lots-contrats'
import {
  annonceDAccord,
  correctionDuJuge,
  correctionsALivrer,
  noterOrdreDeLivrer,
  ordreDeLivrer
} from '../../shared/plan-de-lots-correction'
import { refusDAttenteSansMotif } from '../../shared/plan-de-lots-enchainement'
import {
  attendLaRepriseDeLApp,
  fichiersBloquesParLaBase,
  RAISON_ENVOI_A_REPRENDRE
} from '../../shared/plan-de-lots-preuves'
import { estMurDeQuota } from '../../shared/reprise-quota'
import {
  adopterLotRepris,
  clorePlan,
  jugementFinalAttendu,
  lotsAPartir,
  marquerEchec,
  avanceUtile,
  departDuLotEnAvance,
  lotsQuiTrainent,
  marquerLance,
  noterAvance,
  noterDemandeDeCommit,
  lotRattrapable,
  noterFinDeTour,
  noterLenteur,
  noterRepriseEnFile,
  noterTourDuLot,
  refuserLot,
  relancerLot,
  reparerLot,
  relireAuDemarrage,
  refaireLaRelecture,
  renoncerALaRelecture,
  reglerParallele,
  reprendreApresRedemarrage,
  reprendrePlan,
  repriseAbandonnee as repriseAbandonneeDuPlan,
  repriseParOrdre,
  statutApresLancements,
  noterTourDuChef,
  suivreLesPublications,
  validerLot
} from '../../shared/plan-de-lots-transitions'
import {
  LOT_SANS_AGENT_MS,
  lotsARappeler,
  lotsMuets,
  noterRappels,
  relectureARefaire,
  REPRISE_EN_FILE_MAX_MS,
  reveillerLesLots
} from '../../shared/plan-de-lots-veille'
import { composerPromptDeControle } from '../chat/reparation-du-refus'
import type { LotFini } from '../fichiers/reservation-fichiers-app'
import type { TravailGarde } from '../../shared/plan-de-lots-travail-garde'
import type { ControleDUnLot } from './controle-d-un-lot'
import type { IssueDeSuiteComplete } from './suite-complete-du-plan'
import {
  bilanDuPlan,
  compteRenduDuLot,
  detailDeCloture,
  detailDeDecision,
  detailDeValidation,
  detailDesAjouts,
  detailDuLancement,
  detailDuRefus,
  etatPourOutil,
  messageDeDecision,
  messageDeDemandeDeCommit,
  promptDeLenteur,
  promptDeReveil,
  promptDuLot,
  reponseOutil,
  suiteDeLOrdreAuLot
} from '../../shared/plan-de-lots-messages'
export { tableauTexte } from '../../shared/plan-de-lots-messages'

/**
 * SUPER CONVERSATION, CÔTÉ APP (2026-10-26) — le coordinateur des plans de lots.
 *
 * Le fil chef dépose un plan (`plan_de_lots`), qui part aussitôt (plus de clic
 * d'accord ; « Lancer le plan » ne reste que pour un plan déposé avant ce changement). Ensuite
 * l'app, et non l'agent :
 *  - ouvre un fil par lot dans le projet du plan et y lance la demande (tous les lots prêts ensemble) ;
 *  - à la fin du tour d'un fil enfant (`surFinDeTour`, branché dans index.ts AUTOUR du tour compté
 *    par `trackPreparation`, sinon le chef passerait pour occupé), note le lot, écrit au chef un
 *    compte rendu dans le journal des messages entre fils (expéditeur : le fil enfant), lance le
 *    lot suivant ;
 *  - réveille le chef en cas d'anomalie seulement. Chef occupé : le réveil attend la fin de son tour.
 *  - réserve sur disque le jugement unique de l'ensemble, une fois tous les lots faits ;
 *  - refus du juge : ajoute et lance elle-même le lot qui corrige, puis fait rejuger
 *    (`shared/plan-de-lots-correction.ts`). Le chef n'est réveillé qu'après les essais permis.
 *
 * Pourquoi l'app et pas une consigne : un réveil Watchdog vers un fil occupé est ANNULÉ
 * (`task-manager/chat-dispatch.ts`), et un plan tenu dans la tête de l'agent n'a pas de tableau.
 * Pourquoi pas `aw-fils` ni la nature « ordre » : ces pièces n'étaient pas publiées au moment de
 * cette construction ; le coordinateur ne dépend que de `lancerDansConversation`, `tourDeChatActif`
 * et `ecrire_a_un_fil`, déjà en place.
 */

export const NOM_FICHIER_PLANS = 'plans-de-lots.json'
const PLANS_GARDES = 50
/** Un juge qui répond aussitôt a son verdict dans la réponse de l'outil ; au-delà, elle part sans lui. */
const PATIENCE_JUGE_MS = 2_000
/** Les noms d'abord : un rouge très bavard ne doit pas noyer la consigne. */
const ROUGES_NOMMES_MAX = 40
const DETAIL_DU_ROUGE_MAX = 4_000

export interface DepsPlans {
  /** Seul cet avis peut terminer le plan. Sans juge, le chef est prévenu. */
  jugerPlan?: (plan: PlanDeLots) => Promise<{ ok: boolean; detail: string; objections?: string[] }>
  /**
   * Écrit dans le fil du chef ce que le juge a relevé et ce que l'app en fait. Absent : la correction
   * part quand même, sans un mot dans le fil.
   */
  annoncer?: (fil: string, texte: string) => void
  /**
   * La suite complète du projet sur le travail réuni, avant le juge (`suite-complete-du-plan.ts`).
   * Son branchement dans l'app est tenu par `tests-cibles-du-projet.test.ts`.
   */
  jouerSuiteComplete?: (plan: PlanDeLots, dossier?: string) => Promise<IssueDeSuiteComplete>
  /**
   * Crée un fil enfant dans `dossier`, le projet du plan (absent : le dossier du chef) ; rend son
   * identifiant. Lève en cas d'échec.
   */
  creerFil: (chef: string, titre: string, dossier?: string) => string
  /** Le dépôt où un fil est rangé, jamais sa copie de travail. */
  dossierDuFil?: (fil: string) => string | undefined
  /**
   * Un fil ouvert dans ce projet écrit-il dans sa propre copie ? Oui : les lots aux fichiers communs
   * partent ensemble. Absent ou faux : ils écrivent au même endroit, donc l'un après l'autre.
   */
  copiesSeparees?: (dossier: string) => boolean
  /**
   * Lots à branche (`shared/branche-de-lot.ts`) : le dossier de leur copie, son ouverture (qui y range
   * le fil du lot) et son retrait à la validation. Absents : un lot à branche échoue à son lancement.
   */
  dossierDeBranche?: (plan: PlanDeLots, lot: LotDuPlan) => string
  ouvrirBranche?: (
    plan: PlanDeLots,
    lot: LotDuPlan,
    fil: string,
    dossier: string
  ) => Promise<{ ok: true } | { ok: false; erreur: string }>
  /** Rend la phrase dite au chef (copie retirée, ou gardée et pourquoi). */
  retirerBranche?: (plan: PlanDeLots, lot: LotDuPlan, dossier: string) => Promise<string>
  /**
   * Lance un tour dans le fil ; rend la main au démarrage du tour (`lancerDansConversation`).
   * `modele` : celui du lot ; absent, le tour suit le modèle du fil.
   */
  lancer: (
    fil: string,
    prompt: string,
    modele?: string
  ) => Promise<{ ok: boolean; turnId?: string; error?: string }>
  tourActif: (fil: string) => boolean
  existe: (fil: string) => boolean
  /** Écrit au fil `a` comme le fil `de` (journal des messages entre fils). Lève sur refus. */
  ecrire: (de: string, a: string, texte: string) => void
  /**
   * Les fils qui ont écrit ces fichiers et ne les ont pas commités, dans `dossier`, le projet du plan
   * (absent : le dossier du chef ; traces de fichiers des fils). Absent : aucune demande de commit ne part.
   */
  proprietaires?: (chef: string, fichiers: readonly string[], dossier?: string) => readonly string[]
  /**
   * Envoie un ORDRE au fil `a` comme le fil `de` — même voie que `ecrire_a_un_fil` nature
   * « ordre » : un fil inactif reçoit un tour, un fil occupé le lit à son prochain outil. Lève sur refus.
   */
  ordonner?: (de: string, a: string, texte: string) => Promise<unknown>
  /**
   * Le travail qu'un essai précédent de ce fil a laissé hors du projet (`travailGardeDuFil`). Absent, ou
   * rien de gardé : la demande du lot part telle quelle.
   */
  travailGarde?: (fil: string) => TravailGarde | undefined
  /**
   * L'activité des runs à l'instant (`os.getWorktreeActivity`), lue quand un lot se met à attendre sa
   * publication : faite avant la fin du tour, elle ne produira plus d'événement. Absent : seul le
   * prochain changement d'activité la révèle.
   */
  activiteDesRuns?: () => readonly ActiviteDeRun[]
  /**
   * Un lot de plus tient-il sur le poste (`limite-du-materiel.ts`) ? Non : il attend une fin de lot ou la
   * veille. Sans effet quand aucun lot du plan ne tourne : un plan avance toujours.
   */
  prendrePlace?: () => boolean
  /** Une sortie déjà engagée interdit tout nouveau lancement automatique. */
  fermetureEngagee?: () => boolean
  /** L'app se ferme pour de bon : un tour qui échoue maintenant a été coupé par elle. */
  appSeFerme?: () => boolean
  /** Un run repris après un redémarrage travaille dans ce fil, sans tour de chat (`travailReprisSurLeFil`). */
  travailRepris?: (fil: string) => boolean
  /**
   * Les fils dont le travail fini attend d'entrer dans son projet (`EntreesDuProjet.filsEnEntree`). Le chef
   * n'y peut rien : il l'apprend une fois, puis n'est plus réveillé pour la même attente.
   */
  filsEnEntree?: () => ReadonlySet<string>
  /**
   * Combien de comptes répondraient maintenant (`ProviderRegistry.comptesLibres`). Absent : un lot coupé
   * par le quota suspend le plan.
   */
  comptesLibres?: () => Promise<number>
  /**
   * Les lots finis cèdent leurs fichiers réservés aux autres fils du plan (`cederReservationsDuPlan`).
   * Absent : ils restent réservés à un fil qui ne travaille plus, jusqu'au commit ou 30 min.
   */
  cederReservations?: (finis: readonly LotFini[], fils: readonly string[]) => void
  /** Prévient l'écran (tableau d'avancement). */
  signaler?: () => void
  stockage?: {
    lire: () => string
    ecrire: (contenu: string) => void
    /** Absent pour les stockages synchrones. */
    attendre?: () => Promise<boolean>
  }
  maintenant?: () => number
  nouvelId?: () => string
  journaliser?: (message: string, detail?: unknown) => void
}

export type ResultatPlan =
  | { ok: true; plan: PlanDeLots; detail: string; deja?: boolean }
  /** `repli` : ce fil ne peut pas mener de plan, l'écran garde l'enchaînement dans le fil. */
  | { ok: false; erreur: string; repli?: boolean }

export function cheminFichierPlans(racine = autowinAppDataRoot()): string {
  return join(racine, NOM_FICHIER_PLANS)
}

export function stockageFichier(chemin = cheminFichierPlans()): NonNullable<DepsPlans['stockage']> {
  return {
    lire: () => relireFichier(chemin) ?? '',
    // Par fichier temporaire : un arrêt brutal ne laisse pas un JSON coupé. Hors du fil principal
    // `renameSync` ici a figé la fenêtre 1,2 s en 7 jours.
    ecrire: (contenu) => deposerFichier(chemin, contenu),
    attendre: () => attendreFichier(chemin)
  }
}

/** Un plan dont les lots peuvent encore tourner : son fil de lot n'en lance pas un autre. */
const PLAN_VIVANT: ReadonlySet<StatutDuPlan> = new Set([
  'attente-accord',
  'en-cours',
  'suspendu-quota',
  'interrompu',
  'bloque'
])

/**
 * Un lot validé, rattrapé automatiquement ou renvoyé en correction ne réclame plus de réveil.
 * Le motif de refus reste sur le lot jusqu'à sa validation : seul un lot qui
 * attend de repartir (à faire) ou qui tourne (en cours) est « déjà reçu ». Un lot refusé qui a refini
 * — à recevoir, en échec, en attente de publication — doit réveiller le chef.
 * fix-ok: cause mesurée — plan-d1422f81 (10/12/2026) : le lot 4, refusé puis fini en échec, était
 * compté « déjà reçu » (`etat !== 'a-recevoir' && refus`) ; aucun réveil, le lot 5 bloqué sans un mot.
 */
function dejaRecuParLeChef(lot: LotDuPlan | undefined): boolean {
  if (!lot) return false
  if (lot.etat === 'fait' || lot.relanceManuelle) return true
  return lot.refus !== undefined && (lot.etat === 'a-faire' || lot.etat === 'en-cours')
}

function jugementAAnnoncer(plan: PlanDeLots): boolean {
  const avis = plan.jugementFinal
  return (
    plan.statut === 'bloque' &&
    (avis?.etat === 'refuse' || avis?.etat === 'indisponible') &&
    !avis.chefPrevenu
  )
}

/** Qui cède à qui dans ce plan ; rien quand chaque lot écrit dans sa copie. */
function cessionDuPlan(plan: PlanDeLots | undefined): { finis: LotFini[]; fils: string[] } {
  if (!plan || plan.copiesSeparees) return { finis: [], fils: [] }
  return {
    finis: plan.lots.flatMap(({ fil, fin, etat }) =>
      fil && fin !== undefined && (etat === 'fait' || etat === 'a-recevoir') ? [{ fil, fin }] : []
    ),
    fils: [plan.chef, ...plan.lots.flatMap((l) => (l.fil ? [l.fil] : []))]
  }
}

type ArgumentsOutil = Record<string, unknown>
type ReponseOutil = Record<string, unknown>

function numeroDeLot(valeur: unknown, action: 'refuser' | 'valider' | 'relancer'): number {
  const rang = Number(valeur)
  if (!Number.isInteger(rang) || rang < 1)
    throw new Error(`plan_de_lots : « lot » — numéro du lot à ${action} attendu (1, 2…).`)
  return rang
}

function exigerSucces(r: { ok: true } | { ok: false; erreur: string }): asserts r is { ok: true } {
  if (!r.ok) throw new Error(`plan_de_lots : ${r.erreur}`)
}

/** Refuse avant tout départ une file de lots que seuls des fichiers communs justifient. */
function exigerMotifs(...lus: Parameters<typeof refusDAttenteSansMotif>): void {
  const erreur = refusDAttenteSansMotif(...lus)
  if (erreur) throw new Error(`plan_de_lots : ${erreur}`)
}

type Lancement = ReturnType<DepsPlans['lancer']>

/** Une exception et un refus de démarrer laissent tous deux le fil sans tour à attendre. */
async function tenterLancement(lancer: () => Lancement): Lancement {
  try {
    return await lancer()
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) }
  }
}

export class CoordinateurDesPlans {
  readonly #deps: DepsPlans
  // Les calculs du plan reçoivent une fonction. Le registre peut fournir une méthode qui utilise « this ».
  readonly #tourActif = (fil: string): boolean => this.#deps.tourActif(fil)
  readonly #stockage: NonNullable<DepsPlans['stockage']>
  #plans: PlanDeLots[] = []
  /** Chef → lots finis dont le compte rendu attend un réveil (chef occupé, ou réveil en cours). */
  readonly #enAttente = new Map<string, { planId: string; rangs: Set<number> }>()
  /** Chefs dont un tour de réveil est lancé et pas encore fini. */
  readonly #reveilEnCours = new Set<string>()
  /** Fils dont l'attente d'entrée a déjà été dite au chef ; oubliés dès qu'ils sortent de la file. */
  readonly #entreesSignalees = new Set<string>()
  /** Les lots annoncés par le réveil en cours de chaque chef (`#rappelerLaReception`). */
  readonly #rangsDuReveil = new Map<string, { planId: string; rangs: number[] }>()
  /** Réceptions déjà rappelées une fois : « plan:rang:fin ». */
  readonly #rappels = new Set<string>()
  /**
   * « plan:rang » → relances encore permises à ce lot après un compte vide : le nombre de comptes libres
   * à sa première coupure. Un compte qui se dit libre et refuse quand même ne fait pas tourner le lot.
   */
  readonly #relancesSurUnCompte = new Map<string, number>()
  /**
   * Plans dont la suite complète tourne. En mémoire seulement : rien n'en est écrit avant son verdict,
   * donc un redémarrage au milieu la rejoue.
   */
  readonly #suitesEnCours = new Set<string>()
  /** « plan:rang:passage » → depuis quand ce lot en cours n'a plus d'agent visible. */
  readonly #muetsDepuis = new Map<string, number>()
  /** Les agents survivants sont reconnus : avant, relancer un lot en mettrait un second dans son fil. */
  #survivantsReconnus = false

  constructor(deps: DepsPlans) {
    this.#deps = deps
    this.#stockage = deps.stockage ?? stockageFichier()
    this.#charger()
  }

  #maintenant(): number {
    return this.#deps.maintenant?.() ?? Date.now()
  }

  #journal(message: string, detail?: unknown): void {
    if (this.#deps.journaliser) this.#deps.journaliser(message, detail)
    else console.warn(`[plans de lots] ${message}`, detail ?? '')
  }

  #charger(): void {
    let brut = ''
    try {
      brut = this.#stockage.lire()
    } catch (e) {
      this.#journal('fichier des plans illisible : aucun plan chargé', e)
      return
    }
    if (!brut.trim()) return
    let lu: unknown
    try {
      lu = JSON.parse(brut)
    } catch (e) {
      this.#journal('fichier des plans en JSON illisible : aucun plan chargé', e)
      return
    }
    const plans = (lu as { plans?: unknown })?.plans
    if (!Array.isArray(plans)) return
    this.#plans = plans
      .map(planSansPlafond)
      .filter(estPlanLisible)
      .map((p) => relireAuDemarrage(p, this.#tourActif))
    // Un lot rendu avant le redémarrage attend toujours le chef, et la file des réveils est morte avec
    // l'app : `reprendreApresRedemarrage` le réveille pour lui.
    for (const p of this.#plans) {
      if (jugementAAnnoncer(p)) this.#noterAttente(p.chef, p.id)
      if (['en-cours', 'interrompu', 'bloque'].includes(p.statut))
        for (const l of p.lots)
          if (l.etat === 'a-recevoir') this.#noterAttente(p.chef, p.id, l.rang)
    }
    if (this.#plans.length) this.#enregistrer()
  }

  #enregistrer(): boolean {
    if (this.#plans.length > PLANS_GARDES) this.#plans = this.#plans.slice(-PLANS_GARDES)
    try {
      this.#stockage.ecrire(JSON.stringify({ version: 1, plans: this.#plans }, null, 2))
      return true
    } catch (e) {
      this.#journal('plans non enregistrés sur disque', e)
      return false
    }
  }

  /** Remplace le plan (même id), enregistre, prévient l'écran. */
  #poser(plan: PlanDeLots, exigerEcriture = false): PlanDeLots {
    const i = this.#plans.findIndex((p) => p.id === plan.id)
    const avant = this.#plans[i]
    if (i >= 0) this.#plans[i] = plan
    else this.#plans.push(plan)
    this.#cederLesReservations(avant, plan)
    if (!this.#enregistrer() && exigerEcriture) throw new Error('Écriture du plan impossible.')
    this.#deps.signaler?.()
    return plan
  }

  /** À chaque fin, renvoi ou départ de lot, AVANT que l'agent suivant n'écrive. Jamais bloquant. */
  #cederLesReservations(avant: PlanDeLots | undefined, plan: PlanDeLots): void {
    const ancienne = cessionDuPlan(avant)
    const cession = cessionDuPlan(plan)
    if (!ancienne.finis.length && !cession.finis.length) return
    if (JSON.stringify(ancienne) === JSON.stringify(cession)) return
    try {
      this.#deps.cederReservations?.(cession.finis, cession.fils)
    } catch (e) {
      this.#journal(`fichiers des lots finis du plan ${plan.id} non cédés`, e)
    }
  }

  #plan(id: string): PlanDeLots | undefined {
    return this.#plans.find((p) => p.id === id)
  }

  plans(): readonly PlanDeLots[] {
    return this.#plans
  }

  /** Un id de plan libre sur ce poste : `id` lui-même s'il n'est pas pris. */
  idDePlanLibre(id: string): string {
    if (!this.#plan(id)) return id
    let neuf: string
    do neuf = `plan-${this.#deps.nouvelId?.() ?? randomUUID().slice(0, 8)}`
    while (this.#plan(neuf))
    return neuf
  }

  /**
   * Un plan venu d'un AUTRE poste (paquet d'export, `conversations/paquet-de-fil.ts`), ses fils déjà
   * importés. Il est posé TEL QUEL — interrompu par la préparation : rien ne part avant « Reprendre ».
   * Ses lots rendus attendent le chef, comme au démarrage (`#charger`) : son prochain tour fini le
   * réveille pour eux. Lève si le plan est illisible, son chef inconnu ou son id déjà pris.
   */
  importer(recu: PlanDeLots): PlanDeLots {
    // Un paquet venu d'un poste pas encore à jour porte encore l'ancien plafond de tours.
    const plan = planSansPlafond(recu)
    if (!estPlanLisible(plan)) throw new Error('plan du paquet illisible : import refusé.')
    if (!this.#deps.existe(plan.chef))
      throw new Error(`fil chef ${plan.chef} absent : plan non importé.`)
    if (this.#plan(plan.id)) throw new Error(`le plan ${plan.id} existe déjà sur ce poste.`)
    // Le projet noté est un chemin de l'autre poste : ici, c'est celui où le chef vient d'être rangé.
    const pose = this.#poser({
      ...plan,
      parallele: paralleleRelu(plan.parallele),
      dossier: this.#deps.dossierDuFil?.(plan.chef)
    })
    for (const lot of pose.lots)
      if (lot.etat === 'a-recevoir') this.#noterAttente(pose.chef, pose.id, lot.rang)
    return pose
  }

  /** Ce qu'un contrôle vert du travail de ces fils a joué (`bus.verifierAvantPublication`). */
  noterControleDesLots(fils: readonly string[], controle: ControleDUnLot): void {
    for (const plan of [...this.#plans]) {
      const concerne = (l: LotDuPlan): boolean =>
        l.fil !== undefined && fils.includes(l.fil) && l.etat !== 'fait'
      if (!plan.lots.some(concerne)) continue
      this.#poser({
        ...plan,
        lots: plan.lots.map((l) => {
          if (!concerne(l)) return l
          // Une suite entière a jugé aussi ce que les entrées précédentes avaient laissé.
          if (controle.suiteEntiere) return { ...l, controle: { suiteEntiere: true } }
          const nonCouverts = [
            ...new Set([...(l.controle?.nonCouverts ?? []), ...(controle.nonCouverts ?? [])])
          ]
          return {
            ...l,
            controle: { suiteEntiere: false, ...(nonCouverts.length ? { nonCouverts } : {}) }
          }
        })
      })
    }
  }

  /** Le plan que montre un fil : celui qu'il mène (chef), sinon celui dont il fait un lot. */
  planDuFil(fil: string): VuePlanDeLots | undefined {
    for (let i = this.#plans.length - 1; i >= 0; i--) {
      const p = this.#plans[i]
      if (p.chef === fil && p.statut !== 'remplace') return { plan: p, role: 'chef' }
    }
    for (let i = this.#plans.length - 1; i >= 0; i--) {
      const lot = this.#plans[i].lots.find((l) => l.fil === fil)
      if (lot) return { plan: this.#plans[i], role: 'enfant', rang: lot.rang }
    }
    return undefined
  }

  /** Un lot n'attend-il plus que le travail de ce fil pour partir ? */
  avanceAttendue(fil: string): boolean {
    const vu = this.planDuFil(fil)
    return vu?.rang !== undefined && avanceUtile(vu.plan, vu.rang)
  }

  /** Le travail de ce fil est vérifié et attend son entrée : les lots qui n'attendaient que lui partent. */
  avancePrete(fil: string, commit: string): void {
    const vu = this.planDuFil(fil)
    if (vu?.rang === undefined) return
    const avance = noterAvance(vu.plan, vu.rang, commit)
    if (avance === vu.plan) return
    this.#poser(avance)
    void this.#lancerLesSuivants(avance.id).catch((e) =>
      this.#journal(`départ en avance du plan ${avance.id}`, e)
    )
  }

  /** Le commit d'où ce fil est parti, tant que son prérequis n'est pas entré. Un plan clos ne retient personne. */
  departEnAvance(fil: string): string | undefined {
    const vu = this.planDuFil(fil)
    if (vu?.role !== 'enfant' || !PLAN_VIVANT.has(vu.plan.statut)) return undefined
    const lot = vu.plan.lots.find((l) => l.rang === vu.rang)
    return lot && departDuLotEnAvance(vu.plan, lot)
  }

  deposer(chef: string, brut: unknown): ResultatPlan {
    if (!chef.trim() || !this.#deps.existe(chef))
      return { ok: false, erreur: `fil chef « ${chef} » inconnu.` }
    // PAS DE PLAN DANS UN LOT — claude.exe refuse qu'une session lancée par une autre
    // en démarre une à son tour : sans borne, un lot qui juge sa part « longue » ouvrait ses
    // propres fils, hors du tableau du chef.
    const vu = this.planDuFil(chef)
    if (vu?.role === 'enfant' && PLAN_VIVANT.has(vu.plan.statut))
      return {
        ok: false,
        erreur: `ce fil fait le lot ${vu.rang} du plan ${vu.plan.id} (chef ${vu.plan.chef}) : un lot ne lance pas de plan à lui. Fais ta part ici ; s’il manque du travail au chantier, écris-le au chef (ecrire_a_un_fil vers ${vu.plan.chef}) — lui peut ajouter des lots.`
      }
    const dossier = this.#deps.dossierDuFil?.(chef)
    const copiesSeparees = this.#ecritEnCopies(dossier)
    const lecture = lirePlanDeLots(brut, copiesSeparees)
    if (!lecture.ok) return { ok: false, erreur: lecture.erreur }
    const decision = decisionDeDepot(this.#plans, chef, empreintePlan(lecture.plan))
    if (decision.type === 'refus') return { ok: false, erreur: decision.raison }
    if (decision.type === 'existant')
      return {
        ok: true,
        plan: decision.plan,
        deja: true,
        detail: `Ce plan est déjà déposé (${decision.plan.id}, ${libelleDuStatut(decision.plan)}) : rien de nouveau.`
      }
    if (decision.remplace) {
      const ancien = this.#plan(decision.remplace)
      if (ancien) this.#poser({ ...ancien, statut: 'remplace' })
    }
    const plan = this.#poser(
      creerPlan(lecture.plan, {
        id: `plan-${this.#deps.nouvelId?.() ?? randomUUID().slice(0, 8)}`,
        chef,
        maintenant: this.#maintenant(),
        avertissements: lecture.avertissements,
        dossier,
        copiesSeparees
      })
    )
    return {
      ok: true,
      plan,
      detail:
        `Plan ${plan.id} déposé : ${plan.lots.length} lots, ${plan.parallele} fils en parallèle.` +
        (lecture.avertissements.length
          ? ` Avertissements : ${lecture.avertissements.join(' ')}`
          : '')
    }
  }

  #planDuChef(chef: string, planId: string): PlanDeLots | { erreur: string } {
    const plan = this.#plan(planId)
    if (!plan || plan.chef !== chef)
      return { erreur: `plan ${planId} inconnu pour le fil ${chef}.` }
    return plan
  }

  /**
   * LE BOUTON DU WORKFLOW INTELLIGENT (2026-10-30). Une sélection de candidats en plusieurs
   * lots vivait dans la file en mémoire de la vue : depuis le 22/10, sur 4 sélections et 12 lots
   * prévus, 4 sont partis et aucun lot 2 n'a jamais quitté cette file (Stop, redémarrage, ou verrou
   * d'envoi), sans une trace. Puis, : « tu aurais dû tout paralléliser avec
   * une super conv ». Le clic dépose donc un plan et le lance : durable, tous les fils prêts ensemble, repris
   * après un redémarrage, suspendu par le quota, et les lots aux fichiers communs passent l'un après
   * l'autre.
   *
   * Le clic EST le geste de l'utilisateur. Même sélection recliquée : rien ne repart. Autre sélection
   * pendant un plan qui tourne : ses lots rejoignent ce plan, un chef n'en mène qu'un. Plan suspendu
   * ou interrompu : refus lisible, l'utilisateur le reprend d'abord. Fil d'un lot : `repli`, l'écran
   * enchaîne dans ce fil (claude.exe refuse qu'une session lancée par une autre en démarre une).
   */
  async lancerSelection(chef: string, brut: unknown): Promise<ResultatPlan> {
    const vu = this.planDuFil(chef)
    if (vu?.role === 'enfant' && PLAN_VIVANT.has(vu.plan.statut)) {
      const refus = this.deposer(chef, brut)
      return refus.ok ? refus : { ...refus, repli: true }
    }
    if (vu?.role === 'chef' && vu.plan.statut === 'en-cours') {
      const lecture = lirePlanDeLots(brut)
      if (!lecture.ok) return { ok: false, erreur: lecture.erreur }
      if (empreintePlan(lecture.plan) === vu.plan.cle)
        return { ok: true, plan: vu.plan, deja: true, detail: 'cette sélection est déjà lancée.' }
      const ajout = ajouterLots(vu.plan, lecture.plan.lots)
      if (!ajout.ok) return { ok: false, erreur: ajout.erreur }
      const { apres } = await this.#appliquer(ajout.plan)
      return { ok: true, plan: apres, detail: bilanDuPlan(apres).texte }
    }
    // Déjà menée à son terme : le panneau a pu remonter sans son état, recliquer ne repaie pas ces runs.
    const lue = lirePlanDeLots(brut)
    const finie = lue.ok
      ? this.#plans.find(
          (p) => p.chef === chef && p.statut === 'termine' && p.cle === empreintePlan(lue.plan)
        )
      : undefined
    if (finie)
      return { ok: true, plan: finie, deja: true, detail: 'cette sélection est déjà traitée.' }
    const depot = this.deposer(chef, brut)
    if (!depot.ok || depot.plan.statut !== 'attente-accord') return depot
    return this.accepter(chef, depot.plan.id)
  }

  /** LE clic de l'utilisateur. Un second clic sur un plan déjà lancé ne relance rien. */
  async accepter(chef: string, planId: string): Promise<ResultatPlan> {
    const plan = this.#planDuChef(chef, planId)
    if ('erreur' in plan) return { ok: false, erreur: plan.erreur }
    if (plan.statut === 'en-cours')
      return { ok: true, plan, deja: true, detail: 'plan déjà lancé.' }
    if (plan.statut !== 'attente-accord')
      return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : rien à lancer.` }
    // Statut posé AVANT tout `await` : un double clic voit le plan déjà lancé.
    this.#poser({ ...plan, statut: 'en-cours' })
    await this.#lancerLesSuivants(planId)
    const apres = this.#plan(planId) ?? plan
    return { ok: true, plan: apres, detail: bilanDuPlan(apres).texte }
  }

  refuser(chef: string, planId: string): ResultatPlan {
    const plan = this.#planDuChef(chef, planId)
    if ('erreur' in plan) return { ok: false, erreur: plan.erreur }
    if (plan.statut !== 'attente-accord')
      return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : rien à refuser.` }
    return { ok: true, plan: this.#poser({ ...plan, statut: 'refuse' }), detail: 'plan refusé.' }
  }

  /** Arrêt par l'utilisateur : aucun nouveau lot ne part ; les tours en cours finissent. */
  arreter(chef: string, planId: string): ResultatPlan {
    const plan = this.#planDuChef(chef, planId)
    if ('erreur' in plan) return { ok: false, erreur: plan.erreur }
    if (!['en-cours', 'suspendu-quota', 'interrompu', 'bloque'].includes(plan.statut))
      return { ok: false, erreur: `plan ${LIBELLE_STATUT[plan.statut]} : rien à arrêter.` }
    return {
      ok: true,
      plan: this.#poser({
        ...plan,
        statut: 'arrete',
        raison: 'arrêté par l’utilisateur : aucun nouveau lot ne part, les lots en cours finissent.'
      }),
      detail: 'plan arrêté.'
    }
  }

  /**
   * Un travail continue dans ce fil après un redémarrage : tour de chat repris, ou run rattaché ou
   * relancé. Son lot redevient en cours et sa fin, annoncée par `surFinDeTour`, enchaîne
   * la suite. Aucun tour n'est lancé ici : le travail existe déjà.
   */
  agentRepris(fil: string, tour?: string): void {
    for (const plan of [...this.#plans]) {
      const adopte = adopterLotRepris(plan, fil, tour)
      if (adopte !== plan) this.#poser(adopte)
    }
  }

  /**
   * Au redémarrage, le travail de ce fil est mis dans la file des reprises : il ne tourne pas encore.
   * Son lot est montré en cours mais reste relançable ; son départ effectif passe par `agentRepris`.
   */
  repriseEnFile(fil: string, tour?: string): void {
    for (const plan of [...this.#plans]) {
      const note = noterRepriseEnFile(plan, fil, tour, this.#maintenant())
      if (note !== plan) this.#poser(note)
    }
  }

  /** La reprise de ce tour, quand son tour de file arrive : vrai si son lot a été relancé entre-temps. */
  repriseAbandonnee(fil: string, tour?: string): boolean {
    return this.#plans.some((plan) => repriseAbandonneeDuPlan(plan, fil, tour))
  }

  /** Le bouton « Reprendre » : le seul chemin d'un plan arrêté par l'utilisateur. */
  async reprendre(chef: string, planId: string): Promise<ResultatPlan> {
    const plan = this.#planDuChef(chef, planId)
    if ('erreur' in plan) return { ok: false, erreur: plan.erreur }
    const r = reprendrePlan(plan, this.#tourActif)
    if (!r.ok) return { ok: false, erreur: r.erreur }
    for (const { rang } of plan.lots) this.#relancesSurUnCompte.delete(`${plan.id}:${rang}`)
    const { apres } = await this.#appliquer(r.plan)
    return { ok: true, plan: apres, detail: bilanDuPlan(apres).texte }
  }

  /** L'utilisateur se passe de la relecture finale (tableau) : l'outil de l'agent n'y donne pas accès. */
  terminerSansRelecture(chef: string, planId: string): ResultatPlan {
    const plan = this.#planDuChef(chef, planId)
    if ('erreur' in plan) return { ok: false, erreur: plan.erreur }
    const r = renoncerALaRelecture(plan, this.#maintenant())
    if (!r.ok) return r
    return { ok: true, plan: this.#poser(r.plan), detail: 'plan terminé sans relecture finale.' }
  }

  /** L'utilisateur fait rejouer la relecture finale seule (tableau), sans lot factice. */
  async refaireRelecture(chef: string, planId: string): Promise<ResultatPlan> {
    const plan = this.#planDuChef(chef, planId)
    if ('erreur' in plan) return { ok: false, erreur: plan.erreur }
    const r = refaireLaRelecture(plan)
    if (!r.ok) return r
    const { apres } = await this.#appliquer(r.plan)
    return { ok: true, plan: apres, detail: 'relecture finale relancée.' }
  }

  /**
   * Relance d'un lot en échec : par l'agent du chef (`plan_de_lots`), ou par l'utilisateur au
   * bouton « Relancer » du tableau (lot 3), qui nomme alors le plan qu'il VOIT — un
   * tableau périmé ne relance pas un lot d'un autre plan. Même règle et même tour compté.
   */
  async relancer(chef: string, rang: number, planId?: string): Promise<ResultatPlan> {
    let plan: PlanDeLots
    if (planId === undefined) {
      const vu = this.planDuFil(chef)
      if (!vu || vu.role !== 'chef') return { ok: false, erreur: 'aucun plan mené par ce fil.' }
      plan = vu.plan
    } else {
      const lu = this.#planDuChef(chef, planId)
      if ('erreur' in lu) return { ok: false, erreur: lu.erreur }
      plan = lu
    }
    const r = relancerLot(plan, rang, planId === undefined ? 'chef' : 'tableau')
    if (!r.ok) return { ok: false, erreur: r.erreur }
    const { apres } = await this.#appliquer(r.plan)
    return {
      ok: true,
      plan: apres,
      detail: `lot ${rang} remis en file. ${bilanDuPlan(apres).texte}`
    }
  }

  /** L'outil `plan_de_lots` de l'agent du chat. Un refus lève une erreur lisible. */
  async outil(chef: string, args: ArgumentsOutil): Promise<ReponseOutil> {
    if (!chef?.trim())
      throw new Error(
        "plan_de_lots : aucun fil connu — l'outil ne sert qu'à l'agent d'un fil de conversation."
      )
    const explicite = typeof args.action === 'string' ? args.action.trim() : ''
    const action = explicite || (args.plan !== undefined ? 'deposer' : 'etat')
    switch (action) {
      case 'deposer':
        return this.#deposerEtLancer(chef, args.plan)
      case 'etat':
        return etatPourOutil(this.planDuFil(chef))
      case 'noter':
        return this.#noter(chef, args)
      case 'relancer':
        return this.#relancerParOutil(chef, numeroDeLot(args.lot, action))
      case 'ajouter':
        return this.#ajouter(this.#exigerChef(chef, 'ajoute des lots à son plan'), args)
      case 'valider':
        return this.#valider(this.#exigerChef(chef, 'valide un lot de son plan'), args)
      case 'bloquer':
      case 'refuser':
        return this.#refuserLot(this.#exigerChef(chef, 'refuse un lot de son plan'), args, action)
      case 'paralleliser':
        return this.#paralleliser(
          this.#exigerChef(chef, 'change le nombre de lots de son plan'),
          args
        )
      case 'clore':
        return this.#clore(this.#exigerChef(chef, 'clôt son plan'), args)
      default:
        throw new Error(
          `plan_de_lots : action « ${action} » inconnue. Actions : deposer, etat, relancer, valider, clore, refuser, bloquer, noter, ajouter, paralleliser.`
        )
    }
  }

  // Un lot peut noter une décision, mais ne peut pas se recevoir ni modifier ses limites.
  #exigerChef(fil: string, geste: string): PlanDeLots {
    const vu = this.planDuFil(fil)
    if (vu?.role !== 'chef') throw new Error(`plan_de_lots : seul le fil chef ${geste}.`)
    return vu.plan
  }

  async #deposerEtLancer(chef: string, brut: unknown): Promise<ReponseOutil> {
    const lecture = lirePlanDeLots(brut)
    if (lecture.ok && this.#ecritEnCopies(this.#deps.dossierDuFil?.(chef)))
      exigerMotifs(lecture.plan.lots.map((l, i) => ({ ...l, rang: i + 1 })))
    const r = this.deposer(chef, brut)
    exigerSucces(r)
    // Un dépôt identique ne relance rien.
    if (r.plan.statut !== 'attente-accord') return reponseOutil(r.plan, r.detail)
    const lance = await this.accepter(chef, r.plan.id)
    if (!lance.ok)
      throw new Error(`plan_de_lots : plan ${r.plan.id} déposé mais non lancé — ${lance.erreur}`)
    return reponseOutil(lance.plan, detailDuLancement(r.detail, lance.detail))
  }

  #noter(fil: string, args: ArgumentsOutil): ReponseOutil {
    const vu = this.planDuFil(fil)
    if (!vu) throw new Error('plan_de_lots : aucun plan dans ce fil — rien où noter.')
    const de = vu.role === 'chef' ? 'chef' : `lot ${vu.rang}`
    const r = noterDecision(vu.plan, args.decision, de, this.#maintenant(), args.remplace)
    exigerSucces(r)
    if (r.deja) return reponseOutil(r.plan, 'décision déjà notée : rien de nouveau.')
    this.#poser(r.plan)
    const decision = (r.plan.decisions ?? []).at(-1)
    const prevenus = decision ? this.#prevenirLesLotsEnCours(r.plan, fil, decision) : []
    return reponseOutil(r.plan, detailDeDecision(de, prevenus, r.remplacee))
  }

  async #relancerParOutil(chef: string, rang: number): Promise<ReponseOutil> {
    // Le chef relançait chaque lot refusé par la base : tout était refait pour le même refus.
    // L'utilisateur garde sa relance (bouton du tableau), sa sortie si personne ne commite.
    const vise = this.planDuFil(chef)?.plan.lots.find((l) => l.rang === rang)
    if (vise?.etat === 'attend-publication')
      throw new Error(
        `plan_de_lots : le lot ${rang} attend sa publication — son travail est fini et vérifié, il entrera seul dans le dossier dès que ce qui le retient sera levé. Ne le relance pas : il referait tout pour le même refus.${vise.raison ? ` (${vise.raison})` : ''}`
      )
    // Seul le tableau fournit un identifiant à relancer, jamais les arguments de l’outil.
    const r = await this.relancer(chef, rang)
    exigerSucces(r)
    return reponseOutil(r.plan, r.detail)
  }

  async #ajouter(plan: PlanDeLots, args: ArgumentsOutil): Promise<ReponseOutil> {
    const r = ajouterLots(plan, args.plan ?? args.lots)
    exigerSucces(r)
    if (plan.copiesSeparees) exigerMotifs(r.plan.lots, plan.lots.length)
    const { apres } = await this.#appliquer(r.plan)
    return reponseOutil(apres, detailDesAjouts(apres, plan.lots.length, r.avertissements))
  }

  async #paralleliser(plan: PlanDeLots, args: ArgumentsOutil): Promise<ReponseOutil> {
    const r = reglerParallele(plan, args.parallele, this.#ecritEnCopies(this.#dossierDuPlan(plan)))
    exigerSucces(r)
    const { apres } = await this.#appliquer(r.plan)
    const enCours = apres.lots.filter((l) => l.etat === 'en-cours').length
    return reponseOutil(
      apres,
      `jusqu’à ${apres.parallele} lot(s) ensemble, ${enCours} en cours. ${bilanDuPlan(apres).texte}`
    )
  }

  async #valider(plan: PlanDeLots, args: ArgumentsOutil): Promise<ReponseOutil> {
    const rang = numeroDeLot(args.lot, 'valider')
    const r = validerLot(plan, rang, args.preuve, this.#maintenant(), args.ecart)
    exigerSucces(r)
    const { apres, retrait } = await this.#appliquer(r.plan, [rang])
    return reponseOutil(apres, detailDeValidation(apres, rang, retrait))
  }

  async #refuserLot(
    plan: PlanDeLots,
    args: ArgumentsOutil,
    action: 'refuser' | 'bloquer'
  ): Promise<ReponseOutil> {
    const rang = numeroDeLot(args.lot, 'refuser')
    const r = refuserLot(plan, rang, args.motif, action)
    exigerSucces(r)
    if (r.blocage) return reponseOutil(this.#poser(r.plan), r.blocage)
    const { apres } = await this.#appliquer(r.plan)
    return reponseOutil(apres, detailDuRefus(apres, rang))
  }

  async #clore(plan: PlanDeLots, args: ArgumentsOutil): Promise<ReponseOutil> {
    const r = clorePlan(plan, args.preuve, this.#maintenant(), args.ecart)
    exigerSucces(r)
    const { apres, retrait } = await this.#appliquer(r.plan, r.clos)
    const ecart = r.plan.lots.find((l) => r.clos.includes(l.rang))?.sousLeBut
    return reponseOutil(apres, detailDeCloture(apres, r.clos, ecart, retrait), r.clos)
  }

  /** La réservation est synchrone. Les lancements et le jugement peuvent encore modifier le plan. */
  async #appliquer(
    plan: PlanDeLots,
    recus?: readonly number[]
  ): Promise<{ apres: PlanDeLots; retrait: string }> {
    this.#poser(plan)
    const retrait = recus ? await this.#retirerLesBranches(plan, recus) : ''
    await this.#jusquAuJuge(plan.id, this.#lancerLesSuivants(plan.id))
    return { apres: this.#plan(plan.id) ?? plan, retrait }
  }

  /**
   * Attend la suite d'un geste du chef, sauf la suite complète et la relecture finale : elles durent des
   * minutes, plus que le délai d'un outil, et le chef lisait « timed out » sur un lot pourtant validé. Le verdict suit son
   * chemin habituel (réveil du chef).
   */
  async #jusquAuJuge(planId: string, suite: Promise<void>): Promise<void> {
    let finie = false
    const terme = suite.finally(() => {
      finie = true
    })
    terme.catch((e) => this.#journal(`suite du plan ${planId}`, e))
    while (!finie) {
      await Promise.race([
        terme,
        new Promise<void>((resoudre) => setTimeout(resoudre, PATIENCE_JUGE_MS).unref())
      ])
      if (this.#suitesEnCours.has(planId)) return
      if (this.#plan(planId)?.jugementFinal?.etat === 'en-cours') return
    }
  }

  /**
   * Fin d'un tour de chat, dans n'importe quel fil. Ne lève jamais : un défaut ici ne doit pas
   * remonter dans le tour qui vient de finir.
   */
  async surFinDeTour(fil: string, issue: IssueDuTour): Promise<void> {
    try {
      // Coupé par la fermeture : le lot reste en cours sur disque, et repart au démarrage.
      if ((!issue.ok || issue.annule) && this.#deps.appSeFerme?.()) return
      this.#noterArretDuChef(fil, issue.annule === true)
      // 1. Le fil est un chef : son tour vient de finir, les comptes rendus en attente partent.
      const finDeReveil = this.#reveilEnCours.delete(fil)
      if (finDeReveil) this.#rappelerLaReception(fil)
      if (finDeReveil || this.#enAttente.has(fil)) await this.#reveiller(fil)
      // 2. Le fil fait un lot : en cours, interrompu dont l'agent a survécu au redémarrage, ou en
      //    échec ou remis en file, et rattrapé par un travail validé dans son fil (`noterFinDeTour`).
      const plan = this.#plans.find((p) =>
        p.lots.some(
          (l) =>
            l.fil === fil &&
            (l.etat === 'en-cours' ||
              (l.etat === 'interrompu' && issue.repris) ||
              (l.etat === 'attend-publication' && l.raison === RAISON_ENVOI_A_REPRENDRE) ||
              (lotRattrapable(l) && issue.orchestrationReussie === true))
        )
      )
      if (!plan) {
        // 3. Un lot attendait que son fil se libère (`lotsAPartir`, fil occupé) : il part maintenant.
        const enAttente = this.#plans.find(
          (p) =>
            p.statut === 'en-cours' && p.lots.some((l) => l.fil === fil && l.etat === 'a-faire')
        )
        if (enAttente) await this.#lancerLesSuivants(enAttente.id)
        return
      }
      const note = noterFinDeTour(plan, fil, issue, this.#maintenant())
      if (note.effet !== 'note' || !note.lot) {
        // Succès sans preuve suffisante : le lot remis en file attendait quand même que son fil se libère.
        if (note.lot?.etat === 'a-faire') await this.#lancerLesSuivants(plan.id)
        return
      }
      if (!this.#deps.existe(plan.chef)) {
        this.#poser(this.#arretChefSupprime(note.plan))
        return
      }
      // Consigner AVANT l’ordre. Une publication ou la fin d’un autre lot peut arriver pendant l’envoi.
      this.#poser(note.plan)
      if (await this.#relancerSurUnAutreCompte(note.plan, note.lot)) return
      const repare = reparerLot(note.plan, note.lot.rang, issue.rougeALEntree)
      if (repare) {
        this.#journal(
          `lot ${note.lot.rang} du plan ${plan.id} relancé seul : ${note.lot.raison ?? ''}`
        )
        if (issue.rougeALEntree && repare.statut === 'en-cours')
          await this.#rappelerPourLeRouge(repare, note.lot.rang, fil)
        else await this.#appliquer(repare)
        return
      }
      if (note.lot.etat === 'attend-publication') {
        this.#lirePublicationDejaFaite()
        // Déjà entré : le lot vient d'être rendu, il n'y a ni commit à demander ni chef à réveiller.
        const relu = this.#plan(plan.id)?.lots.find((l) => l.rang === note.lot?.rang)
        if (relu?.etat !== 'attend-publication') return
        await this.#demanderLeCommit(
          note.plan,
          note.lot,
          fichiersBloquesParLaBase(issue.echecOrchestration ?? '') ?? []
        )
      }
      const actuel = this.#plan(plan.id)
      const lot = actuel?.lots.find((l) => l.rang === note.lot?.rang)
      if (actuel && lot && lot.etat === note.lot.etat && lot.fin === note.lot.fin)
        await this.#rendreLots(actuel, [lot.rang], issue.texte)
    } catch (e) {
      this.#journal(`fin de tour de ${fil} non traitée`, e)
    }
  }

  /**
   * UN LOT COUPÉ PAR LE QUOTA REPART TANT QU'UN COMPTE RÉPOND. Le plan s'arrêtait au premier compte vide
   * et attendait « Reprendre », alors qu'un relancement part seul sur la cible suivante (`registry.ts`).
   * Rend vrai quand la coupure est réglée : il n'y a alors rien à rendre au chef. Plus aucun compte, ou
   * relances épuisées : le plan reste suspendu, comme avant.
   */
  async #relancerSurUnAutreCompte(plan: PlanDeLots, lot: LotDuPlan): Promise<boolean> {
    const cle = `${plan.id}:${lot.rang}`
    if (lot.etat !== 'echec' || !estMurDeQuota(lot.raison)) {
      this.#relancesSurUnCompte.delete(cle)
      return false
    }
    if (plan.statut !== 'suspendu-quota' || plan.suspension || !this.#deps.comptesLibres)
      return false
    let libres = 0
    try {
      libres = await this.#deps.comptesLibres()
    } catch (e) {
      this.#journal(`comptes illisibles : le plan ${plan.id} reste suspendu`, e)
    }
    // Deux lots coupés au même moment : la reprise demandée pour l'un a pu relancer l'autre.
    const actuel = this.#plan(plan.id)
    const encore = actuel?.lots.find((l) => l.rang === lot.rang)
    if (!actuel || encore?.etat !== lot.etat || encore.fin !== lot.fin) return true
    const permises = this.#relancesSurUnCompte.get(cle) ?? libres
    if (actuel.statut !== 'suspendu-quota' || !libres || !permises) return false
    const r = reprendrePlan(actuel, this.#tourActif)
    if (!r.ok) return false
    this.#relancesSurUnCompte.set(cle, permises - 1)
    this.#journal(
      `lot ${lot.rang} du plan ${plan.id} relancé : son compte est vide, un autre répond`
    )
    await this.#appliquer(r.plan)
    return true
  }

  /**
   * Une décision notée va aussi, par message, aux lots EN COURS (demande de
   * l'utilisateur) : sans cela un lot déjà parti travaillait jusqu'au bout sur une consigne
   * périmée. L'expéditeur est le fil qui a noté ; ni lui ni un lot fini ne la reçoivent. Un envoi
   * refusé (plafond horaire, fil disparu) ne bloque ni la note ni les autres envois. Rend les fils
   * prévenus.
   */
  #prevenirLesLotsEnCours(
    plan: PlanDeLots,
    auteur: string,
    decision: { texte: string; de: string }
  ): string[] {
    const prevenus: string[] = []
    for (const lot of plan.lots) {
      if (lot.etat !== 'en-cours' || !lot.fil || lot.fil === auteur || !this.#deps.existe(lot.fil))
        continue
      try {
        this.#deps.ecrire(auteur, lot.fil, messageDeDecision(plan, decision))
        prevenus.push(lot.fil)
      } catch (e) {
        this.#journal(`décision non envoyée au lot ${lot.rang} (${lot.fil})`, e)
      }
    }
    return prevenus
  }

  /**
   * LE LOT BLOQUÉ RÉVEILLÉ PAR L'ORDRE DU CHEF (2026-10-29, demande de l'utilisateur :
   * « réveiller directement un lot bloqué par la réponse du chef » au lieu de répondre puis relancer).
   * `ecrire_a_un_fil` (commands.ts) fait passer par ici le lancement du tour d'un ordre : si
   * l'expéditeur est le CHEF d'un plan et le destinataire le fil d'un de ses lots qui ATTEND sa
   * réponse (« attend le chef »), en ÉCHEC ou À RECEVOIR (l'ordre vaut alors refus, `refuserLot`),
   * ce tour vaut relance — mêmes règles que `relancerLot` (quota, plan à l’arrêt), un tour compté,
   * le lot marqué en cours AVANT le lancement (aucun second agent par `#lancerLesSuivants`), et sa
   * fin notée comme celle d'un lot. Tout autre ordre part tel quel. Un refus ne lance rien :
   * l'ordre reste en attente et la raison remonte au chef par le détail de son envoi. Le tour part
   * avec le MODÈLE du lot : sans lui, le lot 1 du test réel (en sonnet) avait repris en opus.
   */
  async lancerParOrdre(
    de: string,
    fil: string,
    prompt: string,
    lancer: DepsPlans['lancer']
  ): Lancement {
    // Un lot « à faire » déjà parti une fois dans ce fil (`fin` posée) attend une place après une
    // relance : l'ordre le prend. Sans ce cas, l'ordre partait hors du plan, et le lot repartait de
    // zéro dans le même fil à la place suivante.
    const reprenable = (l: LotDuPlan): boolean =>
      l.fil === fil &&
      (l.etat === 'attend-chef' ||
        l.etat === 'echec' ||
        l.etat === 'a-recevoir' ||
        (l.etat === 'a-faire' && l.fin !== undefined))
    const plan = this.#plans.find((p) => p.chef === de && p.lots.some(reprenable))
    const lot = plan?.lots.find(reprenable)
    if (!plan || !lot) {
      const r = await lancer(fil, prompt)
      if (r.ok && r.turnId) this.#noterLaLivraisonOrdonnee(de, fil, r.turnId)
      return r
    }
    const relance = repriseParOrdre(plan, lot, prompt)
    if (!relance.ok)
      return { ok: false, error: `lot ${lot.rang} du plan ${plan.id} : ${relance.erreur}` }
    if (relance.blocage) {
      this.#poser(relance.plan)
      return { ok: false, error: relance.blocage }
    }
    const lance = this.#poser(marquerLance(relance.plan, lot.rang, fil, this.#maintenant()))
    const lotLance = lance.lots.find((l) => l.rang === lot.rang) ?? lot
    // Lu avant le départ : le tour qui commence n'est pas « l'essai d'avant ».
    const garde = this.#travailGarde(fil)
    return this.#suivreLancement(
      plan.id,
      lot.rang,
      fil,
      'réveil par l’ordre du chef non lancé',
      () => {
        const suite = prompt + suiteDeLOrdreAuLot(lance, lotLance, lot.etat, garde)
        return lotLance.modele ? lancer(fil, suite, lotLance.modele) : lancer(fil, suite)
      }
    )
  }

  /**
   * Un lot qui attend sa publication ne se relance pas, mais son chef peut le faire livrer autrement
   * (sans le fichier bloquant). Sans cette note, ce travail entrait et le plan l'attendait toujours.
   */
  #noterLaLivraisonOrdonnee(chef: string, fil: string, tour: string): void {
    for (const plan of this.#plans.filter((p) => p.chef === chef)) {
      const lot = plan.lots.find((l) => l.fil === fil && l.etat === 'attend-publication')
      if (lot) this.#poser(noterTourDuChef(plan, lot.rang, tour))
    }
  }

  /**
   * LE COMMIT DEMANDÉ AU FIL QUI BLOQUE (2026-11-06, accord de l'utilisateur). Un ordre par fil
   * qui tient les fichiers refusés, au nom du lot ; jamais au fil du lot lui-même. Un envoi refusé
   * (plafond horaire, fil disparu) n'empêche ni la note du lot ni le réveil du chef.
   */
  async #demanderLeCommit(
    plan: PlanDeLots,
    lot: LotDuPlan,
    fichiers: readonly string[]
  ): Promise<void> {
    if (attendLaRepriseDeLApp(lot.raison)) return
    if (!this.#deps.proprietaires || !this.#deps.ordonner || !lot.fil) return
    let fils: string[]
    try {
      const dossier = this.#dossierDuPlan(plan)
      fils = [...new Set(this.#deps.proprietaires(plan.chef, fichiers, dossier))].filter(
        (f) => f !== lot.fil && this.#deps.existe(f)
      )
    } catch (e) {
      this.#journal(`propriétaires des fichiers du lot ${lot.rang} illisibles`, e)
      return
    }
    const demandes: string[] = []
    for (const a of fils) {
      try {
        await this.#deps.ordonner(lot.fil, a, messageDeDemandeDeCommit(plan, lot, fichiers))
        demandes.push(a)
      } catch (e) {
        this.#journal(`commit non demandé à ${a} pour le lot ${lot.rang}`, e)
      }
    }
    // Personne de connu, ou aucun envoi parti : la raison le dit, le chef le relaie.
    const actuel = this.#plan(plan.id)
    if (!actuel || actuel.lots.find((l) => l.rang === lot.rang)?.fin !== lot.fin) return
    const note = noterDemandeDeCommit(actuel, lot.rang, fichiers, demandes)
    if (note !== actuel) this.#poser(note)
  }

  /** Le compte rendu reste consultable, même quand les contrôles dispensent le chef d’intervenir. */
  async #rendreLots(plan: PlanDeLots, rangs: number[], texte?: string): Promise<void> {
    let anomalie = false
    for (const lot of plan.lots) {
      if (!rangs.includes(lot.rang) || !lot.fil) continue
      if (lot.etat !== 'fait') {
        anomalie = true
        this.#noterAttente(plan.chef, plan.id, lot.rang)
      }
      try {
        this.#deps.ecrire(lot.fil, plan.chef, compteRenduDuLot(plan, lot, texte))
      } catch (e) {
        this.#journal(`compte rendu du lot ${lot.rang} non écrit au chef ${plan.chef}`, e)
      }
    }
    const branches = plan.lots.filter(
      (l) => rangs.includes(l.rang) && l.branche && l.etat === 'fait'
    )
    if (branches.length) {
      const retrait = await this.#retirerLesBranches(
        plan,
        branches.map((l) => l.rang)
      )
      if (retrait) this.#journal(retrait)
    }
    await this.#lancerLesSuivants(plan.id)
    if (anomalie) await this.#reveiller(plan.chef)
  }

  /** Une activité illisible laisse le lot attendre l'événement suivant, comme avant. */
  #lirePublicationDejaFaite(): void {
    try {
      this.surActiviteDesRuns(this.#deps.activiteDesRuns?.() ?? [])
    } catch (e) {
      this.#journal('activité des runs illisible à la fin du tour', e)
    }
  }

  /**
   * L'ACTIVITÉ DES RUNS, à chaque changement (`os.onWorktreeActivity`, `ipc/chat.ts`). Un lot qui
   * attend sa publication retient les runs bloqués de son fil, puis passe « fait » quand l'un d'eux,
   * ou le dernier run de son tour, est publié — par la republication automatique, une fois les fichiers commités. Ne lève jamais :
   * appelé sur le chemin de l'affichage. Sans lot en attente, rien n'est lu.
   */
  surActiviteDesRuns(activites: readonly ActiviteDeRun[]): void {
    try {
      for (const plan of [...this.#plans]) {
        if (!plan.lots.some((l) => l.etat === 'attend-publication')) continue
        const r = suivreLesPublications(plan, activites, this.#maintenant())
        if (r.plan === plan) continue
        this.#poser(r.plan)
        for (const [rangs, texte] of [
          [r.publies, 'Le travail du lot est entré dans le dossier partagé après publication.'],
          [r.arretes, 'Le travail du lot n’est pas entré : l’app a fini ses reprises automatiques.']
        ] as const) {
          if (!rangs.length) continue
          void this.#rendreLots(r.plan, [...rangs], texte).catch((e) =>
            this.#journal(`suite du plan ${plan.id} après publication`, e)
          )
        }
      }
    } catch (e) {
      this.#journal('activité des runs non suivie', e)
    }
  }

  #arretChefSupprime(plan: PlanDeLots): PlanDeLots {
    const actif: StatutDuPlan[] = ['en-cours', 'suspendu-quota', 'interrompu', 'attente-accord']
    return actif.includes(plan.statut)
      ? { ...plan, statut: 'arrete', raison: 'fil chef supprimé : aucun lot ne repart.' }
      : plan
  }

  /**
   * UN RAPPEL, UN SEUL, PAR RÉCEPTION OUBLIÉE (2026-11-13). Un réveil du chef qui finit sans avoir
   * validé ni refusé un lot rendu laisse ses dépendants à l'arrêt, et rien ne relancerait le chef :
   * le plan s'endormait sans bruit. Ses lots encore « à recevoir » repartent une fois dans un
   * nouveau réveil ; une seconde omission reste visible dans le tableau (« attend la réception du
   * chef »), sans boucle de réveils. Clé : le lot ET sa fin — un lot refusé puis rendu de nouveau
   * a droit à son propre rappel.
   */
  #rappelerLaReception(chef: string): void {
    const reveil = this.#rangsDuReveil.get(chef)
    this.#rangsDuReveil.delete(chef)
    const plan = reveil && this.#plan(reveil.planId)
    if (!reveil || !plan) return
    for (const rang of reveil.rangs) {
      const lot = plan.lots.find((l) => l.rang === rang)
      if (lot?.etat !== 'a-recevoir') continue
      const cle = `${plan.id}:${rang}:${lot.fin ?? ''}`
      if (this.#rappels.has(cle)) continue
      this.#rappels.add(cle)
      this.#noterAttente(chef, plan.id, rang)
    }
  }

  #noterAttente(chef: string, planId: string, rang?: number): void {
    const attente = this.#enAttente.get(chef)
    const rangs = attente?.planId === planId ? attente.rangs : new Set<number>()
    if (rang !== undefined) rangs.add(rang)
    this.#enAttente.set(chef, { planId, rangs })
  }

  /** Réveille le chef s'il a des comptes rendus en attente et qu'aucun tour n'y tourne. */
  async #reveiller(chef: string): Promise<void> {
    const attente = this.#enAttente.get(chef)
    if (!attente || this.#reveilEnCours.has(chef)) return
    const plan = this.#plan(attente.planId)
    if (!plan) {
      this.#enAttente.delete(chef)
      return
    }
    if (!this.#deps.existe(chef)) {
      this.#enAttente.delete(chef)
      this.#poser(this.#arretChefSupprime(plan))
      return
    }
    // Chef occupé : il lira le compte rendu à son prochain outil ; le réveil part à la fin du tour.
    if (this.#tourActif(chef)) return
    // Un lot fini pendant le tour du chef, et que le chef a déjà reçu dans ce tour (validé ou
    // refusé), ne vaut pas un réveil de plus : sans ce tri, le chef payait un tour pour répondre
    // « déjà reçu ».
    const rangs = [...attente.rangs].filter(
      (rang) => !dejaRecuParLeChef(plan.lots.find((l) => l.rang === rang))
    )
    const annoncerJugement = jugementAAnnoncer(plan)
    this.#enAttente.delete(chef)
    if (!rangs.length && !annoncerJugement) return
    this.#reveilEnCours.add(chef)
    this.#rangsDuReveil.set(chef, { planId: plan.id, rangs })
    const r = await tenterLancement(() => this.#deps.lancer(chef, promptDeReveil(plan, rangs)))
    if (!r.ok) {
      // Pas de tour lancé : la fin de tour attendue ne viendra pas. Les rangs restent en attente
      // pour le prochain tour du chef, quel qu'il soit.
      this.#reveilEnCours.delete(chef)
      this.#rangsDuReveil.delete(chef)
      if (annoncerJugement) this.#noterAttente(chef, plan.id)
      for (const rang of rangs) this.#noterAttente(chef, plan.id, rang)
      this.#journal(`réveil du chef ${chef} non lancé`, r.error)
    } else if (annoncerJugement) this.#confirmerAnnonce(plan)
  }

  #tousLesPlans(): PlanDeLots[] {
    return [...this.#plans].flatMap((p) => this.#plan(p.id) ?? [])
  }

  /**
   * Passe périodique (`ipc/chat-plans-et-taches.ts`) : réveille le chef d'un lot qui traîne. Chef
   * occupé, ou tour refusé : rien n'est noté, la passe suivante réessaie. Ne lève jamais.
   */
  async signalerLesLotsQuiTrainent(): Promise<void> {
    const enEntree = this.#deps.filsEnEntree?.() ?? new Set<string>()
    for (const fil of this.#entreesSignalees) {
      if (!enEntree.has(fil)) this.#entreesSignalees.delete(fil)
    }
    for (const { id } of [...this.#plans]) {
      await this.#faireLivrerLesCorrections(id)
      try {
        const plan = this.#plan(id)
        const maintenant = this.#maintenant()
        const lots = (plan ? lotsQuiTrainent(plan, maintenant) : []).filter(
          ({ fil }) => !fil || !this.#entreesSignalees.has(fil)
        )
        if (!plan || !lots.length || !this.#deps.existe(plan.chef)) continue
        if (this.#deps.fermetureEngagee?.()) return
        if (this.#reveilEnCours.has(plan.chef) || this.#tourActif(plan.chef)) continue
        this.#reveilEnCours.add(plan.chef)
        const r = await tenterLancement(() =>
          this.#deps.lancer(
            plan.chef,
            promptDeLenteur(plan, lots, maintenant, this.#tousLesPlans())
          )
        )
        if (!r.ok) {
          this.#reveilEnCours.delete(plan.chef)
          this.#journal(`lot qui traîne non signalé au chef ${plan.chef}`, r.error)
          continue
        }
        for (const { fil } of lots) if (fil && enEntree.has(fil)) this.#entreesSignalees.add(fil)
        // Le plan a pu bouger pendant le lancement : la note se pose sur sa version actuelle.
        const actuel = this.#plan(id)
        if (actuel)
          this.#poser(lots.reduce((p, lot) => noterLenteur(p, lot.rang, maintenant), actuel))
      } catch (e) {
        this.#journal(`lots qui traînent du plan ${id} non examinés`, e)
      }
    }
  }

  /** L'ordre part au nom du chef, même occupé : son tour dure parfois des heures à surveiller ce lot. */
  async #faireLivrerLesCorrections(id: string): Promise<void> {
    const ordonner = this.#deps.ordonner
    const plan = this.#plan(id)
    if (!plan || !ordonner || this.#deps.fermetureEngagee?.()) return
    const maintenant = this.#maintenant()
    for (const lot of correctionsALivrer(plan, maintenant)) {
      // Un fil au repos recevrait un tour neuf au lieu d'un message dans le tour qui travaille.
      if (!lot.fil || !this.#tourActif(lot.fil)) continue
      try {
        await ordonner(plan.chef, lot.fil, ordreDeLivrer(lot, maintenant))
        const actuel = this.#plan(id)
        if (actuel) this.#poser(noterOrdreDeLivrer(actuel, lot.rang, maintenant))
      } catch (e) {
        this.#journal(`ordre de livrer non remis à ${lot.fil}`, e)
      }
    }
  }

  /** Le Stop de l'utilisateur sur le chef tait la veille ; tout autre tour du chef la rétablit. */
  #noterArretDuChef(chef: string, arrete: boolean): void {
    for (const plan of [...this.#plans]) {
      if (plan.chef !== chef || !PLAN_VIVANT.has(plan.statut)) continue
      if (Boolean(plan.chefArrete) === arrete) continue
      this.#poser({ ...plan, chefArrete: arrete || undefined })
    }
  }

  /**
   * LA VEILLE (`shared/plan-de-lots-veille.ts`) : passe périodique qui relance tout plan à l'arrêt sans
   * raison voulue. Muette tant que les agents survivants d'un redémarrage ne sont pas reconnus. Ne lève
   * jamais ; un plan illisible n'empêche pas les autres.
   */
  async veiller(): Promise<void> {
    if (!this.#survivantsReconnus) return
    await Promise.all(
      [...this.#plans].map(async ({ id }) => {
        if (this.#deps.fermetureEngagee?.()) return
        try {
          await this.#veillerSurLePlan(id)
        } catch (e) {
          this.#journal(`veille du plan ${id} interrompue`, e)
        }
      })
    )
  }

  async #veillerSurLePlan(id: string): Promise<void> {
    const lu = this.#plan(id)
    if (!lu || !PLAN_VIVANT.has(lu.statut) || !this.#deps.existe(lu.chef)) return
    if (lu.statut === 'suspendu-quota') return this.#reprendreApresQuota(lu)
    const plan = reprendreApresRedemarrage(lu)
    const maintenant = this.#maintenant()
    const { plan: reveille, relances } = reveillerLesLots(
      plan,
      maintenant,
      this.#lotsSansAgent(plan, maintenant)
    )
    if (relances.length)
      this.#journal(`veille : lots ${relances.join(', ')} du plan ${id} relancés seuls`)
    const suite = relectureARefaire(reveille, maintenant) ?? reveille
    if (suite !== lu) this.#poser(suite)
    if (suite.statut === 'en-cours') await this.#jusquAuJuge(id, this.#lancerLesSuivants(id))
    await this.#rappelerLeChef(id)
  }

  /** Suspendu par la limite d'usage : repart dès qu'un compte répond. Une connexion refusée attend l'utilisateur. */
  async #reprendreApresQuota(plan: PlanDeLots): Promise<void> {
    if (plan.suspension || !this.#deps.comptesLibres) return
    if (!(await this.#deps.comptesLibres())) return
    const actuel = this.#plan(plan.id)
    if (actuel?.statut !== 'suspendu-quota' || actuel.suspension) return
    const r = reprendrePlan(actuel, this.#tourActif)
    if (!r.ok) return
    this.#journal(`veille : un compte répond de nouveau, le plan ${plan.id} repart`)
    await this.#appliquer(r.plan)
  }

  /** Les lots « en cours » muets depuis assez longtemps : agent mort, fin manquée, ou reprise jamais partie. */
  #lotsSansAgent(plan: PlanDeLots, maintenant: number): Set<number> {
    const perdus = new Set<number>()
    const vus = new Set<string>()
    const occupe = (fil: string): boolean =>
      this.#tourActif(fil) || this.#deps.travailRepris?.(fil) === true
    for (const lot of lotsMuets(plan, occupe)) {
      const cle = `${plan.id}:${lot.rang}:${lot.passage ?? ''}`
      vus.add(cle)
      const depuis = lot.repriseEnFile?.depuis ?? this.#muetsDepuis.get(cle) ?? maintenant
      this.#muetsDepuis.set(cle, depuis)
      const delai = lot.repriseEnFile ? REPRISE_EN_FILE_MAX_MS : LOT_SANS_AGENT_MS
      if (maintenant - depuis >= delai) perdus.add(lot.rang)
    }
    for (const cle of [...this.#muetsDepuis.keys()])
      if (cle.startsWith(`${plan.id}:`) && !vus.has(cle)) this.#muetsDepuis.delete(cle)
    return perdus
  }

  /** Un réveil refusé ou perdu repart, et un lot qui attend le chef depuis trop longtemps lui est rappelé. */
  async #rappelerLeChef(id: string): Promise<void> {
    const plan = this.#plan(id)
    if (!plan || plan.chefArrete) return
    if (this.#reveilEnCours.has(plan.chef) || this.#tourActif(plan.chef)) return
    const rangs = lotsARappeler(plan, this.#maintenant())
    if (rangs.length) this.#poser(noterRappels(plan, rangs))
    for (const rang of rangs) this.#noterAttente(plan.chef, id, rang)
    if (this.#enAttente.get(plan.chef)?.planId === id) await this.#reveiller(plan.chef)
  }

  #confirmerAnnonce(plan: PlanDeLots): void {
    const actuel = this.#plan(plan.id)
    const avis = actuel?.jugementFinal
    if (
      actuel &&
      avis === plan.jugementFinal &&
      (avis?.etat === 'refuse' || avis?.etat === 'indisponible')
    )
      this.#poser({ ...actuel, jugementFinal: { ...avis, chefPrevenu: true } })
  }

  /**
   * Au démarrage, une fois les reprises de l'app en file : un plan resté en cours, où rien ne
   * tournait (lot fini pendant la fermeture), lance ce qui peut partir. Un plan interrompu passe par
   * `reprendreApresRedemarrage`.
   */
  async lancerApresDemarrage(): Promise<void> {
    // Ensemble : la suite complète d'un plan fini dure des minutes, les lots des autres ne l'attendent pas.
    await Promise.all(
      this.#plans.map(async (plan) => {
        if (plan.statut === 'en-cours') await this.#lancerLesSuivants(plan.id)
        else if (jugementAAnnoncer(plan)) await this.#suivreLeRefus(plan)
      })
    )
  }

  /**
   * Les plans coupés par le redémarrage repartent seuls. À n'appeler qu'une fois TOUS les agents
   * survivants reconnus (`agentRepris`, `repriseEnFile`) : un lot encore « interrompu » reçoit un
   * nouvel agent. Un plan arrêté, suspendu ou importé ne bouge pas.
   */
  async reprendreApresRedemarrage(): Promise<void> {
    await Promise.all(
      this.#plans.map(async (plan) => {
        const repris = reprendreApresRedemarrage(plan)
        if (repris !== plan) await this.#appliquer(repris)
      })
    )
    // Un échec noté juste avant la fermeture, un compte rendu jamais lu : sans attendre la prochaine passe.
    this.#survivantsReconnus = true
    await this.veiller()
  }

  /** Les chefs dont le plan joue sa suite finale : un redémarrage la ferait repartir de zéro. */
  filsEnControleFinal(): string[] {
    return this.#plans.filter((p) => this.#suitesEnCours.has(p.id)).map((p) => p.chef)
  }

  /**
   * La suite complète sur le travail réuni, avant le juge. Rend le plan à juger, ou `undefined` : verdict
   * écrit (rouge ou indisponible), plan changé entre-temps, ou suite déjà en cours pour ce plan.
   */
  async #passerLaSuiteComplete(plan: PlanDeLots): Promise<PlanDeLots | undefined> {
    const jouer = this.#deps.jouerSuiteComplete
    if (!jouer) return plan
    if (this.#suitesEnCours.has(plan.id)) return undefined
    this.#suitesEnCours.add(plan.id)
    try {
      for (let vise = plan; ;) {
        if (vise.lots.every((l) => l.controle?.suiteEntiere))
          return {
            ...vise,
            suiteFinale: {
              etat: 'verte',
              detail: 'Chaque lot a déjà joué la suite entière du projet à son entrée.'
            }
          }
        const depuis = new Date(this.#maintenant()).toTimeString().slice(0, 5)
        this.#poser({
          ...vise,
          raison: `Tous les lots sont faits. Suite complète sur le travail réuni en cours depuis ${depuis}, puis le juge final.`
        })
        const issue = await jouer(vise, this.#dossierDuPlan(vise)).catch(
          (e: unknown): IssueDeSuiteComplete => ({
            etat: 'indisponible',
            detail: (e as Error)?.message ?? String(e)
          })
        )
        // L'app se ferme : ses processus sont tués, ce rouge ne dit rien du travail. La suite se rejoue.
        // Un vert, lui, est acquis : le jeter ferait rejouer une suite que le redémarrage a attendue.
        const vert = issue.etat === 'verte' || issue.etat === 'sans-objet'
        if (!vert && this.#deps.fermetureEngagee?.()) return undefined
        const actuel = this.#plan(plan.id)
        if (!actuel || !jugementFinalAttendu(actuel)) return undefined
        // Des lots ajoutés et finis pendant la suite : elle n'a pas vu leur travail.
        if (actuel.lots.length !== vise.lots.length) {
          vise = actuel
          continue
        }
        if (vert) return { ...actuel, suiteFinale: issue }
        this.#poser(
          statutApresLancements({
            ...actuel,
            jugementFinal: {
              etat: issue.etat === 'rouge' ? 'refuse' : 'indisponible',
              detail: issue.detail,
              avantLeJuge: true
            }
          })
        )
        return undefined
      }
    } finally {
      this.#suitesEnCours.delete(plan.id)
    }
  }

  async #inscrireJugement(plan: PlanDeLots, jugementFinal: JugementFinal): Promise<void> {
    this.#poser(statutApresLancements({ ...plan, jugementFinal }), true)
    if (this.#stockage.attendre && !(await this.#stockage.attendre()))
      throw new Error('Enregistrement du jugement sur disque impossible.')
  }

  /** Réservation synchrone contre deux fins simultanées, durable avant tout appel payant. */
  async #juger(plan: PlanDeLots): Promise<void> {
    const reservation: JugementFinal = { etat: 'en-cours' }
    let decision: JugementFinal
    try {
      await this.#inscrireJugement(plan, reservation)
      const actuel = this.#plan(plan.id)
      if (actuel?.jugementFinal !== reservation) return
      if (actuel.statut !== 'en-cours') {
        this.#poser({ ...actuel, jugementFinal: undefined })
        return
      }
      if (!this.#deps.jugerPlan) throw new Error('Aucun juge configuré.')
      const resultat = await this.#deps.jugerPlan(actuel)
      if (typeof resultat?.ok !== 'boolean' || !resultat.detail?.trim())
        throw new Error('Le juge n’a pas rendu de réponse exploitable.')
      const detail = resultat.detail.trim()
      decision = resultat.ok
        ? { etat: 'accepte', detail }
        : { etat: 'refuse', detail, objections: resultat.objections }
    } catch (e) {
      decision = { etat: 'indisponible', detail: (e as Error)?.message ?? String(e) }
    }
    // Une décision notée pendant la relecture reste acquise. Un ajout de lots, lui, change l’ensemble.
    const actuel = this.#plan(plan.id)
    if (actuel?.jugementFinal !== reservation) return
    try {
      await this.#inscrireJugement(actuel, decision)
      const accord = annonceDAccord({ ...actuel, jugementFinal: decision })
      if (accord) this.#annoncer(actuel.chef, accord)
    } catch (e) {
      const dernier = this.#plan(plan.id)
      if (dernier?.jugementFinal !== decision) return
      this.#poser(
        statutApresLancements({
          ...dernier,
          statut: dernier.statut === 'termine' ? 'en-cours' : dernier.statut,
          jugementFinal: { etat: 'indisponible', detail: (e as Error)?.message ?? String(e) }
        })
      )
    }
  }

  /** Chaque lot est réservé avant le moindre `await`, comme le jugement de l’ensemble. */
  async #lancerLesSuivants(planId: string): Promise<void> {
    const lancements: Array<Promise<void>> = []
    for (;;) {
      const plan = this.#avecSesCopies(planId)
      if (!plan) break
      if (plan.statut === 'en-cours' && !this.#deps.existe(plan.chef)) {
        this.#poser(this.#arretChefSupprime(plan))
        break
      }
      // À la fermeture, un fil pourrait être créé sans que le plan ait le temps de le mémoriser.
      if (this.#deps.fermetureEngagee?.()) break
      // Jamais un second agent dans un fil où un tour tourne encore (agent repris, saisie manuelle).
      const [rang] = lotsAPartir(plan, this.#tourActif)
      if (rang === undefined) {
        await this.#jugerSiPret(plan)
        break
      }
      const lot = plan.lots.find((l) => l.rang === rang)
      if (!lot) break
      // Demandée même au premier lot : sa place se compte, et les suivants en tiennent compte.
      const tient = this.#deps.prendrePlace?.() ?? true
      if (!tient && plan.lots.some((l) => l.etat === 'en-cours')) break
      lancements.push(this.#reserverEtLancer(plan, lot))
    }
    await Promise.all(lancements)
  }

  async #jugerSiPret(plan: PlanDeLots): Promise<void> {
    const recalcule = statutApresLancements(plan)
    if (recalcule !== plan) this.#poser(recalcule)
    if (jugementFinalAttendu(recalcule)) {
      const aJuger = await this.#passerLaSuiteComplete(recalcule)
      if (aJuger) await this.#juger(aJuger)
    }
    // Le résultat a pu arriver pendant un arrêt. Sa remise attend alors « Reprendre ».
    const apres = this.#plan(plan.id)
    if (apres && jugementAAnnoncer(apres)) await this.#suivreLeRefus(apres)
  }

  /** Un refus du juge se corrige tout de suite ; le chef n'est réveillé que si l'app ne le peut pas. */
  async #suivreLeRefus(plan: PlanDeLots): Promise<void> {
    // Un juge muet se rappelle une fois tout de suite ; ensuite, au rythme de la veille.
    const refaite = plan.relecturesRefaites
      ? undefined
      : relectureARefaire(plan, this.#maintenant())
    if (refaite) {
      this.#poser(refaite)
      return this.#lancerLesSuivants(plan.id)
    }
    const correction = this.#deps.existe(plan.chef) ? correctionDuJuge(plan) : undefined
    if (!correction) {
      this.#noterAttente(plan.chef, plan.id)
      return this.#reveiller(plan.chef)
    }
    this.#poser(correction.plan)
    this.#annoncer(plan.chef, correction.annonce)
    await this.#lancerLesSuivants(plan.id)
  }

  /** Un fil illisible ne retient jamais la correction : l'annonce manquée est seulement journalisée. */
  #annoncer(fil: string, texte: string): void {
    try {
      this.#deps.annoncer?.(fil, texte)
    } catch (e) {
      this.#journal(`annonce non écrite dans ${fil}`, e)
    }
  }

  #ecritEnCopies(dossier: string | undefined): boolean {
    return dossier !== undefined && this.#deps.copiesSeparees?.(dossier) === true
  }

  /**
   * Le réglage « une copie par fil » éteint en route remet les lots en file. L'inverse n'arrive jamais seul
   * (le chef le demande par « paralleliser ») :
   * le chef d'un plan déjà lancé a compté sur cette file, y compris pour ménager la mémoire du poste.
   */
  #avecSesCopies(planId: string): PlanDeLots | undefined {
    const plan = this.#plan(planId)
    if (!plan?.copiesSeparees || this.#ecritEnCopies(this.#dossierDuPlan(plan))) return plan
    return this.#poser({ ...plan, copiesSeparees: false })
  }

  /** Le projet du plan ; un plan d'avant cette note suit celui de son premier lot ouvert sans branche. */
  #dossierDuPlan(plan: PlanDeLots): string | undefined {
    if (plan.dossier) return plan.dossier
    const premier = plan.lots.find((l) => l.fil && !l.branche && this.#deps.existe(l.fil))
    return premier?.fil ? this.#deps.dossierDuFil?.(premier.fil) : undefined
  }

  /** Une adresse illisible ne retient jamais un lancement : le lot part comme avant. */
  #travailGarde(fil: string): TravailGarde | undefined {
    try {
      return this.#deps.travailGarde?.(fil)
    } catch (e) {
      this.#journal(`travail gardé de ${fil} illisible`, e)
      return undefined
    }
  }

  /**
   * Le lot garde sa place : il ne repasse pas derrière ceux qui attendent. Un tour déjà parti dans son fil
   * tient lieu de correction, sa fin conclura le lot.
   */
  async #rappelerPourLeRouge(plan: PlanDeLots, rang: number, fil: string): Promise<void> {
    const lot = plan.lots.find((l) => l.rang === rang)
    // À la fermeture, le lot reste à lancer et garde son rouge : il repart à la réouverture.
    if (!lot || this.#deps.fermetureEngagee?.()) return
    if (this.#tourActif(fil)) this.#poser(marquerLance(plan, rang, fil, this.#maintenant()))
    else await this.#reserverEtLancer(plan, lot)
    await this.#lancerLesSuivants(plan.id)
  }

  /** Un rouge à l'entrée se corrige là où le lot a été écrit : la demande entière ferait tout refaire. */
  #promptDuDepart(
    plan: PlanDeLots,
    lot: LotDuPlan,
    fil: string,
    dossierDeBranche?: string
  ): string {
    const { rouge, essai } = lot.reparation ?? {}
    return rouge
      ? composerPromptDeControle(
          rouge.controle,
          rouge.noms.slice(0, ROUGES_NOMMES_MAX),
          rouge.detail.slice(0, DETAIL_DU_ROUGE_MAX),
          undefined,
          essai,
          REPARATIONS_DE_LOT_MAX
        )
      : promptDuLot(plan, lot, dossierDeBranche, this.#travailGarde(fil), this.#tousLesPlans())
  }

  #reserverEtLancer(plan: PlanDeLots, lot: LotDuPlan): Promise<void> {
    const { rang } = lot
    let fil = lot.fil && this.#deps.existe(lot.fil) ? lot.fil : undefined
    if (!fil) {
      try {
        fil = this.#deps.creerFil(
          plan.chef,
          `Lot ${rang}/${plan.lots.length} — ${lot.titre}`,
          this.#dossierDuPlan(plan)
        )
      } catch (e) {
        this.#poser(
          marquerEchec(
            plan,
            rang,
            `fil non créé : ${(e as Error)?.message ?? e}`,
            this.#maintenant()
          )
        )
        this.#noterAttente(plan.chef, plan.id, rang)
        return this.#reveiller(plan.chef)
      }
    }
    const lance = this.#poser(marquerLance(plan, rang, fil, this.#maintenant()))
    const lotLance = lance.lots.find((l) => l.rang === rang) ?? lot
    const dossierDeBranche = lotLance.branche
      ? this.#deps.dossierDeBranche?.(lance, lotLance)
      : undefined
    return this.#lancerUnLot(
      plan.id,
      rang,
      fil,
      fil === lot.fil
        ? this.#promptDuDepart(lance, lotLance, fil, dossierDeBranche)
        : promptDuLot(
            lance,
            lotLance,
            dossierDeBranche,
            this.#travailGarde(fil),
            this.#tousLesPlans()
          ),
      lotLance.modele,
      dossierDeBranche
    )
  }

  /** La copie d'un lot à branche, ouverte avant son tour ; un lot sans branche passe sans rien. */
  async #ouvrirLaBranche(
    planId: string,
    rang: number,
    fil: string,
    dossier: string | undefined
  ): Promise<{ ok: true } | { ok: false; erreur: string }> {
    const plan = this.#plan(planId)
    const lot = plan?.lots.find((l) => l.rang === rang)
    if (!plan || !lot?.branche) return { ok: true }
    if (!dossier || !this.#deps.ouvrirBranche)
      return { ok: false, erreur: 'lot à branche : l’ouverture de sa copie n’est pas câblée ici.' }
    try {
      const r = await this.#deps.ouvrirBranche(plan, lot, fil, dossier)
      return r.ok
        ? r
        : { ok: false, erreur: `copie de la branche ${lot.branche} non ouverte : ${r.erreur}` }
    } catch (e) {
      return {
        ok: false,
        erreur: `copie de la branche ${lot.branche} non ouverte : ${(e as Error)?.message ?? e}`
      }
    }
  }

  /** Retire les copies des lots à branche reçus ; rend ce qui est à dire au chef (vide sans branche). */
  async #retirerLesBranches(plan: PlanDeLots, rangs: readonly number[]): Promise<string> {
    const phrases: string[] = []
    for (const lot of plan.lots) {
      if (!rangs.includes(lot.rang) || !lot.branche) continue
      const dossier = this.#deps.dossierDeBranche?.(plan, lot)
      if (!dossier || !this.#deps.retirerBranche) continue
      const phrase = await this.#deps
        .retirerBranche(plan, lot, dossier)
        .catch((e: unknown) => `copie du lot ${lot.rang} gardée : ${(e as Error)?.message ?? e}`)
      if (phrase.trim()) phrases.push(phrase.trim())
    }
    return phrases.length ? `${phrases.join(' ')} ` : ''
  }

  async #lancerUnLot(
    planId: string,
    rang: number,
    fil: string,
    prompt: string,
    modele?: string,
    dossierDeBranche?: string
  ): Promise<void> {
    const ouverture = await this.#ouvrirLaBranche(planId, rang, fil, dossierDeBranche)
    if (!ouverture.ok) {
      await this.surFinDeTour(fil, { ok: false, erreur: ouverture.erreur, nonDemarre: true })
      return
    }
    await this.#suivreLancement(planId, rang, fil, 'lancement refusé', () =>
      modele ? this.#deps.lancer(fil, prompt, modele) : this.#deps.lancer(fil, prompt)
    )
  }

  /** Que le tour parte sur ordre ou sur une place libre, seul un vrai démarrage consomme un tour. */
  async #suivreLancement(
    planId: string,
    rang: number,
    fil: string,
    motif: string,
    lancer: () => Lancement
  ): Lancement {
    const r = await tenterLancement(lancer)
    if (r.ok) {
      const plan = this.#plan(planId)
      if (plan && r.turnId) {
        const avecTour = noterTourDuLot(plan, rang, r.turnId)
        if (avecTour !== plan) this.#poser(avecTour)
      }
    } else {
      await this.surFinDeTour(fil, {
        ok: false,
        erreur: `${motif} : ${r.error ?? 'raison inconnue'}`,
        nonDemarre: true
      })
    }
    return r
  }
}
