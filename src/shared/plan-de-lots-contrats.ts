/** Contrats communs au fichier des plans, au coordinateur et à l’écran. Aucun import du point d’entrée. */

/**
 * Au-delà, le chef regroupe : 20 comptes rendus restent sous les 30 envois par heure du journal.
 * Au dépôt, c'est le nombre de lots ; à l'ajout, celui des lots encore OUVERTS (`ajouterLots`) : un
 * lot reçu n'envoie plus rien, et le travail qui manque au but doit pouvoir rejoindre le plan.
 */
export const LOTS_MAX = 20
/**
 * PAR DÉFAUT, TOUS LES LOTS PRÊTS PARTENT ENSEMBLE (2026-11-20).
 *
 * Avant : 3 à la fois, au motif que « chaque fil est un tour payé ». Le motif ne tenait pas : des
 * lots lancés en série coûtent les mêmes tours, seulement plus tard.
 * Mesuré sur plan-fa346ed4 : 13 lots n'attendaient que le lot 2 ; à sa validation, 3 sont partis et
 * 10 sont restés en file, alors que rien ne les retenait.
 *
 * Les vraies bornes restent dans `lotsAPartir` : prérequis (« apres ») et, seulement quand les lots
 * écrivent tous dans un même dossier (`copiesSeparees` absent), fichiers annoncés en commun. Le chef baisse `parallele` seulement pour une ressource partagée qu'aucun fichier
 * ne nomme (une base, un serveur). Prix accepté : une limite de quota coupe d'un coup tous les lots en
 * vol ; « Reprendre » les relance chacun dans son fil.
 */
export const PARALLELE_MAX = LOTS_MAX
/** Le défaut d'avant : il reste dans l'empreinte des plans au parallélisme par défaut (`empreintePlan`). */
export const PARALLELE_DEFAUT_AVANT = 3

/**
 * Le parallélisme d'un plan relu du disque. Avant le 2026-11-20, 3 était à la fois le défaut et le
 * MAXIMUM du schéma de l'outil : un plan enregistré à 3 voulait dire « autant que permis », il passe
 * donc au maximum d'aujourd'hui. Une limite plus basse (1, 2) a été choisie par le chef : elle reste.
 */
export function paralleleRelu(parallele: number): number {
  return parallele === PARALLELE_DEFAUT_AVANT ? PARALLELE_MAX : parallele
}
/** Même borne que le texte d'une tâche du découpage en fils (`lancer-en-fils`). */
export const DEMANDE_MAX = 4_000
export const FICHIERS_MAX = 40
/**
 * L'ancien plafond par défaut, en tours par lot : il reste dans l'empreinte des plans
 * (`empreintePlan`), pour qu'un plan déposé avant le retrait du plafond garde sa clé.
 */
export const TOURS_PAR_LOT_AVANT = 2
/**
 * CONTEXTE COMMUN D'UN PLAN (2026-10-29) — repris des « side sessions » de claude.exe
 * (app 4.29.0) : un brief y est REFUSÉ sous 80 caractères de contexte (« the overall goal, decisions
 * and constraints so far, how this piece fits — the new session knows nothing else »). Le fil d'un
 * lot ne sait rien d'autre que ce qu'on lui envoie.
 */
export const CONTEXTE_MIN = 80
export const CONTEXTE_MAX = 3_000
/**
 * DÉCISIONS PRISES EN ROUTE — la mémoire partagée des « Projects » de Claude (chaque
 * thread y écrit et y lit), bornée au plan et visible dans son tableau.
 *
 * 600 et non 300 : les décisions refusées à 300 en faisaient 301 à 341, et une décision refusée est
 * perdue pour les autres lots. Elle tient toujours dans un message entre fils (`COMPTE_RENDU_MAX`).
 */
export const DECISIONS_MAX = 30
export const DECISION_MAX = 600
/** Refus du juge gardés après des lots ajoutés : la relecture reste bornée. */
export const REFUS_RAPPELES_MAX = 3

/** Même borne que `ecrire_a_un_fil` (`TEXTE_MAX_MESSAGE_FIL`). */
export const COMPTE_RENDU_MAX = 2_000
export const RAISON_MAX = 300
export const TITRE_MAX = 80
/**
 * LE CRITÈRE DE RÉCEPTION D'UN LOT (2026-11-13, demande de l'utilisateur : « rends le travail en lot
 * parfait », après un remake noté 8/10 et pourtant plus pauvre que l'original). Ce que l'utilisateur
 * pourra constater quand le lot est fini, et comment le chef le vérifie. Sans lui, un lot se
 * jugeait « fait » sur sa seule demande, tests verts. Assez long pour être vérifiable, assez court
 * pour se lire.
 */
export const CRITERE_MIN = 20
export const CRITERE_MAX = 600
/** Le motif d'un refus du chef : ce qui manque, remis tel quel au fil du lot. */
export const MOTIF_MAX = 1_000
/** Trois résultats refusés sur un même lot suffisent : au-delà, seul l'utilisateur le relance. */
export const RENVOIS_MAX = 2
/** Relances que l'app fait seule pour un même lot en échec, avant de le rendre au chef. */
export const REPARATIONS_DE_LOT_MAX = 2

/**
 * `attend-chef` (2026-10-29) : le lot a posé sa question au chef et s'est arrêté sur
 * MARQUEUR_ATTENTE_CHEF. Seul l'ordre du chef apporte la réponse nécessaire à la reprise.
 */
/**
 * `a-recevoir` : le tour a fini sans blocage et sans preuve automatique. Rien ne le déclare encore
 * « fait ». Mesuré sur les 47 plans du poste : 240 lots « faits » sur 279 l'étaient par la seule fin
 * de leur tour, et leurs dépendants partaient AVANT que le chef ait regardé — le réveil du chef
 * n'arrêtait rien. Le lot attend donc le geste du chef : « valider » (preuve) le fait passer « fait »
 * et libère ses dépendants ; « refuser » (motif) le renvoie dans son fil avec ce qui manque.
 */
/**
 * `attend-publication` (2026-11-06) : le travail du lot est fini et vérifié, mais son intégration a
 * été refusée parce que ses fichiers portent le travail non commité d'un AUTRE fil dans le dossier
 * partagé. Ni fini ni cassé : le travail est gardé de côté et republié seul dès que ces fichiers
 * sont commités (`repechage-automatique.ts`). Le relancer referait tout pour le même mur — mesuré le
 * 06/11 : 27 essais refusés sur 58, dont 9 sur 12 pour un seul lot.
 */
export type EtatDuLot =
  | 'a-faire'
  | 'en-cours'
  | 'a-recevoir'
  | 'fait'
  | 'echec'
  | 'interrompu'
  | 'attend-chef'
  | 'attend-publication'
export type StatutDuPlan =
  | 'attente-accord'
  | 'en-cours'
  | 'termine'
  | 'suspendu-quota'
  /**
   * Échec d’un lot ou jugement final négatif ou indisponible. Le chef peut encore intervenir.
   */
  | 'bloque'
  | 'interrompu'
  | 'arrete'
  | 'refuse'
  | 'remplace'

export interface LotDuPlan {
  /** 1, 2, 3… dans l'ordre du plan. */
  rang: number
  titre: string
  demande: string
  fichiers: string[]
  /**
   * Ce que l'utilisateur constatera quand le lot est fini, et comment le chef le vérifie
   * (`CRITERE_MIN`). Exigé au dépôt ; absent d'un plan écrit sur disque avant ce champ.
   */
  critere?: string
  /**
   * Le motif du dernier refus du chef (`refuserLot`) : remis au fil du lot quand il repart, montré
   * au chef quand le lot revient à recevoir. Effacé à la validation.
   */
  refus?: string
  /** Renvois en correction depuis le dernier geste de l’utilisateur. Le motif, lui, change à chaque essai. */
  renvois?: number
  /** Refus sans nouveau départ. Seul le bouton du tableau permet de reprendre les essais. */
  relanceManuelle?: true
  /**
   * Ce qui a arrêté l'essai précédent, remis au lot qui repart. `essai` compte les relances faites
   * seules par l'app (`reparerLot`) ; un geste du chef ou du tableau les rend.
   */
  reparation?: { essai: number; raison: string; rouge?: RougeALEntree }
  /** Rappels envoyés au chef pour ce lot qui l'attend (`lotsARappeler`), depuis son dernier départ. */
  rappelsAuChef?: number
  /**
   * Ce que le chef a déclaré SOUS LE BUT du plan en validant ce lot (`validerLot`, `ecart`) : le lot
   * est fait, mais pas fini au regard de la demande. Compté à part dans l'avancement.
   */
  sousLeBut?: string
  /**
   * Rangs des lots qui doivent être FAITS avant que celui-ci parte (lot 2). Facultatif :
   * un plan écrit sur disque avant ce champ n'en porte pas.
   */
  apres?: number[]
  /** Ce que ce lot prend au résultat des lots attendus (`refusDAttenteSansMotif`). */
  motifApres?: string
  /**
   * Modèle du fil de ce lot (comme le choix par thread des « Projects » de Claude) :
   * un lot simple part sur un modèle léger. Absent : le modèle du fil, comme avant.
   */
  modele?: string
  /**
   * La branche que le lot crée depuis `base`, dans SA copie ouverte par l'app (`shared/branche-de-lot.ts`).
   * Absente : le lot travaille dans le dossier du chef, comme avant ce champ.
   */
  branche?: string
  base?: string
  etat: EtatDuLot
  /** Le fil enfant ouvert pour ce lot (gardé à la relance). */
  fil?: string
  /** Le tour lancé dans ce fil : une fin d'un AUTRE tour du même fil n'est pas celle du lot. */
  tour?: string
  raison?: string
  debut?: number
  fin?: number
  /** Départ du passage en cours ; `debut` garde, lui, celui du premier. */
  passage?: number
  /** Durée des passages déjà finis, sans l'attente entre deux : une relance ne l'efface pas. */
  travailAvant?: number
  /** Paliers d'une heure de travail, tous passages réunis, déjà signalés au chef (`lotsQuiTrainent`). */
  alertesDeLenteur?: number
  /** Ordres de livrer déjà envoyés par l'app à une correction trop longue (`correctionsALivrer`). */
  ordresDeLivrer?: number
  /**
   * Lot qui attend sa publication : les runs de son fil vus BLOQUÉS après la note. La
   * publication de l'un d'eux le fait passer « fait », comme celle du dernier run de SON tour — un
   * ancien run déjà publié du même fil ne prouve rien sur ce travail-ci.
   */
  runsAPublier?: string[]
  /**
   * Lot qui attend sa publication : le dernier tour lancé dans son fil par un ordre du chef. Le travail
   * qui en sort et qui entre vaut pour le lot, comme celui de `tour`.
   */
  tourDuChef?: string
  /**
   * Après un redémarrage, la reprise du travail de ce lot attend dans la file des reprises, qui les
   * fait repartir une par une et chacune jusqu'à sa fin : RIEN ne tourne encore. Le lot est montré en
   * cours (« Reprendre » n'y lance pas un second agent), mais il se relance (`relancerLot`).
   * `tour` : celui de la reprise attendue. Le premier geste de cette reprise efface la marque.
   */
  repriseEnFile?: { depuis: number; tour?: string }
  /**
   * Le lot est tenu par un agent qui a survécu à un redémarrage : seule une fin annoncée `repris` le
   * clôt. Sans cette marque, le premier message de l'utilisateur dans ce fil passait pour la fin du
   * lot, et la vraie fin, plus tard, était ignorée.
   */
  agentAdopte?: true
  /**
   * Tours dont la reprise en file a été remplacée par une relance : quand leur tour de file arrive,
   * ils ne repartent pas (`repriseAbandonnee`), sinon deux agents travailleraient dans le même fil.
   */
  reprisesAbandonnees?: string[]
  /**
   * Ce que le dernier contrôle vert du travail de ce lot a joué. `suiteEntiere` faux : ses seuls tests
   * ciblés. `nonCouverts` : ses fichiers sans test, jugés par la suite de fin de plan. Absent : inconnu.
   */
  controle?: { suiteEntiere: boolean; nonCouverts?: string[] }
  /**
   * Son travail est fini, ses tests ciblés sont verts et il attend d'entrer dans la branche : le commit qui le
   * réunit à elle. Un lot qui n'attend plus que lui en part aussitôt.
   */
  avance?: string
  /** Parti avant l'entrée de ce prérequis, depuis ce commit : son propre travail n'entrera qu'après le sien. */
  partiEnAvanceSur?: { rang: number; commit: string }
}

/** La suite complète jouée sur le travail réuni, avant le juge, qui en reçoit la preuve. */
export type SuiteFinale =
  | { etat: 'verte'; detail: string; commit?: string }
  /** Aucune suite à jouer : dit au juge, jamais présenté comme un vert. */
  | { etat: 'sans-objet'; detail: string }

/** La réservation survit à un arrêt brutal. Une reprise ne doit jamais repayer le même jugement. */
export type JugementFinal =
  | { etat: 'en-cours' }
  | { etat: 'accepte'; detail: string }
  | {
      etat: 'refuse' | 'indisponible'
      detail: string
      chefPrevenu?: boolean
      /** Les défauts du juge, un par un : ce que le lot de correction doit lever. */
      objections?: string[]
      /** Arrêt par la suite complète de fin de plan : aucun juge n'a été appelé. */
      avantLeJuge?: true
    }
  /** L'utilisateur se passe de la relecture : le plan finit SANS avis favorable, et cela se lit. */
  | { etat: 'renonce'; detail: string; le: number; avisEcarte: string }

export interface PlanDeLots {
  id: string
  /** Le fil chef : celui qui a déposé le plan, et le seul que l'utilisateur suit. */
  chef: string
  /**
   * Le projet du chef au dépôt du plan : chaque lot s'ouvre LÀ. Le fil chef, lui, change de dossier dès
   * qu'un message cite un autre dépôt ; un lot ouvert dans ce dossier-là rendait son code au mauvais
   * projet. Absent : plan déposé avant cette règle, ou chef rangé dans aucun dossier.
   */
  dossier?: string
  /**
   * Chaque lot écrit dans SA copie du projet, et git réunit : un fichier annoncé en commun ne retient
   * alors plus personne (`lotsAPartir`). Posé par l'app au dépôt, d'après le projet et le réglage « une
   * copie par fil » ; retiré si ce réglage s'éteint en route. Absent ou faux : tous les lots écrivent
   * dans le même dossier, ou le plan date d'avant ce champ.
   */
  copiesSeparees?: boolean
  /** Empreinte du contenu : un même plan déposé deux fois rend le plan existant. */
  cle: string
  titre: string
  parallele: number
  /** Tours lancés dans les fils enfants (lancements et relances) : un compte, sans plafond. */
  toursLances: number
  statut: StatutDuPlan
  /** Un plan `suspendu-quota` l'est par une connexion refusée, pas par la limite d'abonnement. */
  suspension?: 'connexion'
  jugementFinal?: JugementFinal
  /** Écrite avec la réservation du juge : elle ne vaut que pour l'ensemble qu'il relit. */
  suiteFinale?: SuiteFinale
  /** Avis défavorables d'avant les lots ajoutés, du plus ancien au plus récent, rappelés au juge suivant. */
  refusPrecedents?: string[]
  /** Lots de correction ajoutés par l'app depuis le dernier accord du juge (`plan-de-lots-correction.ts`). */
  correctionsDuJuge?: number
  /** Contrôles finaux sans avis que l'app a refaits seule (`relectureARefaire`). */
  relecturesRefaites?: number
  /** L'utilisateur a coupé le dernier tour du chef (Stop) : la veille ne le réveille plus. */
  chefArrete?: true
  raison?: string
  avertissements: string[]
  creeLe: number
  lots: LotDuPlan[]
  /** Le but d'ensemble, les décisions et contraintes : envoyé à CHAQUE lot. */
  contexte?: string
  /** Décisions notées en route par le chef ou un lot ; les lots lancés ensuite les reçoivent. */
  decisions?: DecisionDuPlan[]
}

export interface DecisionDuPlan {
  texte: string
  /** « chef » ou « lot N ». */
  de: string
  le: number
}

/** Un lot tel que lu, avant d'entrer dans le plan. */
export interface LotLu {
  titre: string
  demande: string
  fichiers: string[]
  critere: string
  apres: number[]
  motifApres?: string
  modele?: string
  branche?: string
  base?: string
}

export interface PlanLu {
  titre: string
  parallele: number
  contexte?: string
  /** `apres` : rangs triés, sans doublon, déjà vérifiés (existants, pas soi-même, sans cycle). */
  lots: LotLu[]
}

export type LecturePlan =
  { ok: true; plan: PlanLu; avertissements: string[] } | { ok: false; erreur: string }

export const LIBELLE_ETAT: Record<EtatDuLot, string> = {
  'a-faire': 'à faire',
  'en-cours': 'en cours',
  'a-recevoir': 'à recevoir par le chef',
  fait: 'fait',
  echec: 'échec',
  interrompu: 'interrompu',
  'attend-chef': 'attend le chef',
  'attend-publication': 'attend sa publication'
}

export const LIBELLE_STATUT: Record<StatutDuPlan, string> = {
  'attente-accord': 'en attente de ton accord',
  'en-cours': 'en cours',
  termine: 'terminé',
  'suspendu-quota': 'suspendu : limite de quota',
  bloque: 'bloqué',
  interrompu: 'interrompu par un redémarrage',
  arrete: 'arrêté',
  refuse: 'refusé',
  remplace: 'remplacé par un plan corrigé'
}

export const LIBELLE_SUSPENDU_CONNEXION = 'suspendu : connexion à rétablir'
export const LIBELLE_TERMINE_SANS_RELECTURE = 'terminé sans relecture finale'

export const termineSansRelecture = (plan: Pick<PlanDeLots, 'statut' | 'jugementFinal'>): boolean =>
  plan.statut === 'termine' && plan.jugementFinal?.etat === 'renonce'

/** Le statut tel qu'il se lit : une suspension dit sa vraie cause, une fin sans relecture aussi. */
export const libelleDuStatut = (
  plan: Pick<PlanDeLots, 'statut' | 'suspension' | 'jugementFinal'>
): string => {
  if (termineSansRelecture(plan)) return LIBELLE_TERMINE_SANS_RELECTURE
  return plan.statut === 'suspendu-quota' && plan.suspension === 'connexion'
    ? LIBELLE_SUSPENDU_CONNEXION
    : LIBELLE_STATUT[plan.statut]
}

/** Le début du refus d'un geste sur un plan suspendu. */
export const planSuspendu = (plan: PlanDeLots): string =>
  plan.suspension === 'connexion'
    ? 'plan suspendu, la connexion du modèle est à rétablir'
    : 'plan suspendu par la limite de quota'

export const libelleEtat = (etat: EtatDuLot): string => LIBELLE_ETAT[etat]

/** Les prérequis d'un lot ; un plan écrit sur disque avant « apres » n'en a pas. */
export const prerequisDe = (lot: LotDuPlan): readonly number[] =>
  Array.isArray(lot.apres) ? lot.apres : []

/** Deux écritures d'un même chemin (casse, `\`, `./`) désignent le même fichier sous Windows. */
export function normaliserChemin(chemin: string): string {
  return chemin
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/+/g, '/')
    .toLowerCase()
}

// Les anciens plans ne conservent que le dernier motif, preuve d’au moins un renvoi.
export const nombreRenvois = (lot: LotDuPlan): number => lot.renvois ?? (lot.refus ? 1 : 0)

/** Un contrôle d'entrée rouge : ce qu'il a nommé, rien s'il n'a rendu que son code de sortie. */
export interface RougeALEntree {
  controle: 'tests-rouges' | 'typage-rouge'
  noms: readonly string[]
  detail: string
}

export interface IssueDuTour {
  ok: boolean
  tour?: string
  annule?: boolean
  erreur?: string
  /** Texte final du tour : la matière du compte rendu au chef. */
  texte?: string
  /** Tour REPRIS après un redémarrage (`reprendreAppelChat`, index.ts) : son agent a survécu. */
  repris?: boolean
  /** Clos SANS résultat : l'agent est mort avec l'app (reprise « sans signe de vie »). */
  perdu?: boolean
  /**
   * L'erreur de l'`orchestrate` du tour quand il a échoué (`outcome.status === 'failed'`). Le tour
   * de chat, lui, finit `ok` : il a bien répondu « Échec du workflow : … » (2026-10-28).
   */
  echecOrchestration?: string
  /** Cet échec est un contrôle d'entrée rouge : le même fil le corrige, sans refaire le lot. */
  rougeALEntree?: RougeALEntree
  /**
   * Les contrôles du travail lancé ont réussi (`outcome.status === 'succeeded'`).
   * Cette preuve vaut pour le lot. Seul le juge du plan donne un avis sur l’ensemble.
   * Seul signe qu'un tour dans le fil d'un lot en échec a rattrapé son travail : une simple réponse
   * dans ce fil finit `ok` elle aussi.
   */
  orchestrationReussie?: boolean
  /**
   * Le tour n'a JAMAIS démarré : son lancement a été refusé ou a levé (`#lancerUnLot`,
   * `lancerParOrdre`). Le tour compté au lancement (`marquerLance`) est rendu.
   */
  nonDemarre?: boolean
}

/** Ce que le plan lit de l'activité des runs (`WorktreeAgentActivity`, sans en dépendre). */
export interface ActiviteDeRun {
  agentId: string
  conversationId?: string
  /** Le tour de chat qui a lancé ce run. */
  turnId?: string
  startedAtMs?: number
  publication?: string
  verdict?: string
  detail?: string
  /** Plus aucune reprise automatique : un lot qui l'attendait est en échec. */
  plusDeReprise?: boolean
}

/** Ce que l'écran reçoit du canal `os:plansDeLots` (preload). */
export interface VuePlanDeLots {
  plan: PlanDeLots
  role: 'chef' | 'enfant'
  rang?: number
}
/**
 * « relancer » porte aussi le numéro du lot (4e argument du canal os:plansDeLots) : lot 3.
 * « phrases » : ce que dit chaque lot, lecture seule, lots jamais ouverts compris.
 */
export type GestePlanDeLots =
  | 'voir'
  | 'anciens'
  | 'phrases'
  | 'accepter'
  | 'refuser'
  | 'arreter'
  | 'reprendre'
  | 'relancer'
  | 'terminer-sans-relecture'
  | 'refaire-relecture'

/**
 * La sélection de candidats scout que le bouton du workflow intelligent confie au plan (geste
 * « lancer-selection »). Lue aussi strictement qu'un plan d'agent (`lirePlanDeLots`).
 */
export interface SelectionAPlanifier {
  /** Seul le clic du panneau déclenché par le mode auto porte cette origine. */
  origine?: 'mode-auto'
  titre: string
  contexte: string
  lots: Array<{ titre: string; demande: string; fichiers: string[]; critere: string }>
}

export type ReponsePlansDeLots =
  | {
      ok: true
      vue?: VuePlanDeLots | null
      plan?: PlanDeLots
      detail?: string
      deja?: boolean
      /** Réponse du geste « tous ». */
      plans?: PlanDansLaListe[]
      /** Réponse du geste « anciens » : voir `anciensPlansDuChef`. */
      anciens?: PlanDeLots[]
      /** Réponse du geste « phrases » : rang du lot → ce que dit son fil. */
      phrases?: Record<number, string>
    }
  /** `repli` : ce fil ne mène pas de plan, l'écran enchaîne les lots dans le fil. */
  | { ok: false; erreur: string; repli?: boolean }

/**
 * Un plan tel que la liste des conversations le range (geste « tous » du canal os:plansDeLots,
 * 2026-10-26) : son chef et le fil de chaque lot déjà ouvert, avec son rang et le nombre
 * total de lots. Sans les demandes ni les titres des lots : jusqu'à 50 plans gardés de 20 lots, dont chaque
 * demande pèse jusqu'à 4 000 caractères, n'ont pas à traverser le canal pour un rangement.
 */
export interface PlanDansLaListe {
  id: string
  chef: string
  /** Celui du plan : le gros panda de la ville le porte (`ville/lots-de-ville.ts`). */
  titre: string
  /** Le « M » de « lot N/M » : tous les lots du plan, ouverts ou non. */
  total: number
  /**
   * Vrai si c'est le plan que montre son chef (`planDuFil`). Il décidait du masquage des lots dans
   * la liste ; les lots de TOUS les plans d'un chef présent sont
   * masqués, et ceux des autres plans se rejoignent par le bloc du chef (geste « anciens »).
   */
  actuel: boolean
  /**
   * `fait` : le lot est validé dans le plan. La jauge de la liste le compte fini quoi que dise son
   * fil : une reprise relancée après coup et refusée (copie de travail déjà retirée) laissait le fil
   * « en échec » et peignait en rouge un lot que la vue du chef montre fait (plan-c10e0cd5, lot 5).
   */
  lots: Array<{ rang: number; fil: string; fait?: true }>
  /**
   * Rangs des lots validés ou clos dans le plan actuel qui n'ont jamais ouvert de fil : sans ce
   * champ, un lot clos directement resterait peint « à faire » dans la jauge de la liste.
   */
  faitsSansFil?: number[]
}

// Le format historique tolère des lots sans critère et sans prérequis.
const ETATS = new Set(Object.keys(LIBELLE_ETAT))
const STATUTS = new Set(Object.keys(LIBELLE_STATUT))

/** Ce que dit un plan que l'ancien plafond de tours avait arrêté (`planSansPlafond`). */
export const RAISON_ANCIEN_PLAFOND =
  'arrêté par l’ancien plafond de tours, qui n’existe plus : « Reprendre » relance ses lots.'

/**
 * PLUS DE PLAFOND DE TOURS (2026-12-19, demande de l'utilisateur : « 7/12 tours, enlève cette
 * limite pour les lots »). Un plan écrit avant porte encore `plafondTours`, peut-être
 * `toursAccordes` et le statut « plafond atteint », que `estPlanLisible` ne connaît plus : sans ce
 * passage, il serait sauté en silence. Un plan arrêté par le plafond passe « arrêté » : comme
 * avant, rien ne le relance seul, son chef peut déposer un autre plan, et « Reprendre » le relance.
 * Appelé avant `estPlanLisible`, sur le disque comme à l'import d'un paquet venu d'un poste pas
 * encore à jour.
 */
export function planSansPlafond(x: unknown): unknown {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return x
  const { plafondTours: _plafond, toursAccordes: _accordes, ...plan } = x as Record<string, unknown>
  return plan.statut === 'plafond-atteint'
    ? { ...plan, statut: 'arrete', raison: RAISON_ANCIEN_PLAFOND }
    : plan
}

/** Un plan relu du disque est vérifié champ par champ : une entrée abîmée est sautée. */
export function estPlanLisible(x: unknown): x is PlanDeLots {
  if (!x || typeof x !== 'object') return false
  const p = x as Record<string, unknown>
  return (
    typeof p.id === 'string' &&
    typeof p.chef === 'string' &&
    typeof p.cle === 'string' &&
    typeof p.titre === 'string' &&
    typeof p.parallele === 'number' &&
    typeof p.toursLances === 'number' &&
    STATUTS.has(String(p.statut)) &&
    (p.decisions === undefined || Array.isArray(p.decisions)) &&
    Array.isArray(p.lots) &&
    p.lots.every(lotLisible)
  )
}

function lotLisible(valeur: unknown): boolean {
  if (!valeur || typeof valeur !== 'object') return false
  const lot = valeur as Record<string, unknown>
  return (
    typeof lot.rang === 'number' &&
    typeof lot.demande === 'string' &&
    Array.isArray(lot.fichiers) &&
    ETATS.has(String(lot.etat))
  )
}

export const pluriel = (n: number, mot: string, motPluriel = `${mot}s`): string =>
  `${n} ${n > 1 ? motPluriel : mot}`

/** « le lot 2 », « les lots 2 et 3 », « les lots 2, 3 et 5 ». */
export const listeDeLots = (rangs: readonly number[]): string =>
  rangs.length === 1
    ? `le lot ${rangs[0]}`
    : `les lots ${rangs.slice(0, -1).join(', ')} et ${rangs[rangs.length - 1]}`
