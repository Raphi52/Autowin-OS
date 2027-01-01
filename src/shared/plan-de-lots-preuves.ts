import { BLOCAGE_DECLARE, MARQUEUR_SEUL } from './blocage-declare'
import { SUITE_NOUVEL_ESSAI } from './echec-publication'
import { retirerLignePromptSuivant } from './prompt-suivant'
import { estRefusDeConnexion } from './refus-de-connexion'
import { estMurDeQuota } from './reprise-quota'
import {
  RAISON_MAX,
  type IssueDuTour,
  type PlanDeLots,
  type LotDuPlan
} from './plan-de-lots-contrats'

/** Ce que dit le tableau d'un lot rendu : l'utilisateur voit pourquoi la suite ne part pas encore. */
const RAISON_A_RECEVOIR =
  'preuve automatique absente, le chef vérifie le critère et le but du plan avant que la suite parte.'
/** Les deux voies de preuve (fin du tour ou publication ultérieure) lèvent le refus précédent. */
const SANS_REFUS = {
  refus: undefined,
  renvois: undefined,
  relanceManuelle: undefined,
  reparation: undefined
} as const
const LOT_PROUVE = {
  etat: 'fait',
  raison: 'contrôles automatiques réussis',
  ...SANS_REFUS
} as const
const LOT_A_RECEVOIR = { etat: 'a-recevoir', raison: RAISON_A_RECEVOIR } as const

/**
 * LA RÉPONSE DU FIL TELLE QUE L'UTILISATEUR LA VOIT (lot 1 du plan,
 * 2026-10-26). `issue.texte` vient de `issueDuResultat` (`resultat.text`) : le texte parlé du tour,
 * lignes techniques comprises. Mesure sur `turn-journals/` : 380 tours sur 471 finissent par
 * `AUTOWIN_BESOIN_V1` / `AUTOWIN_FIN_V1`. Les blocs `<cmd>` n'y arrivent pas : le pilote les retire
 * déjà (`agent-pilot.ts`, `parseOrderedPilotTokens`), et aucun des 471 n'en garde. Même retrait que
 * l'affichage (`Markdown.tsx`) : un marqueur cité dans un bloc de code reste.
 * fix-ok: compte rendu coupé par la fin sur un texte brut (lignes AUTOWIN mesurées) et
 * blocage déclaré ignoré par noterFinDeTour (`etat: issue.ok ? 'fait' : …`) ; rouge puis vert.
 */
export function reponseVisible(texte?: string): string {
  return texte ? retirerLignePromptSuivant(texte).trim() : ''
}

/**
 * LE LOT QUI ATTEND LE CHEF (2026-10-29). La consigne du lot (`promptDuLot`) lui fait
 * finir sur MARQUEUR_ATTENTE_CHEF après sa question ; la ligne de blocage qui le porte vaut
 * « attend le chef », pas « échec ». L'apostrophe droite est tolérée : l'agent réécrit le marqueur.
 */
export const MARQUEUR_ATTENTE_CHEF = '⛔ Bloqué : j’attends la réponse du chef'
const ATTENTE_DU_CHEF = /\bj['’]attends la réponse du chef\b/iu

const ligneLisible = (ligne: string): string =>
  ligne
    .replace(/\*\*/g, '')
    .replace(/^[\s#>*-]+/u, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Le COMPTE a refusé le lot avant tout travail : limite d'usage, ou connexion expirée. Les lots
 * suivants échoueraient pareil, en quelques secondes, chacun sur un tour du plafond.
 */
export const refusDuCompte = (texte: string | undefined): boolean =>
  estMurDeQuota(texte) || estRefusDeConnexion(texte)

/** La ligne d'une erreur multiligne qui porte ce refus (« • claude (…) : You've hit… »). */
const ligneDuMur = (erreur: string): string | undefined =>
  erreur
    .split('\n')
    .map((l) => l.replace(/^[\s•*-]+/u, '').trim())
    .find(refusDuCompte)

/** La ligne où le fil se déclare bloqué ; un marqueur seul (titre) prend la ligne qui l'explique. */
function blocageDeclare(texte: string): string | undefined {
  const m = BLOCAGE_DECLARE.exec(texte)
  if (!m) return undefined
  const ligne = ligneLisible(m[0])
  if (!MARQUEUR_SEUL.test(ligne)) return ligne
  const pourquoi = texte
    .slice(m.index + m[0].length)
    .split('\n')
    .map(ligneLisible)
    .find(Boolean)
  return pourquoi ? `${ligne} — ${pourquoi}` : ligne
}

/**
 * Le motif écrit par `raisonDeBlocageIntegration` (shared/raison-de-blocage.ts) quand la base porte
 * le travail non commité d'un autre : « blocage d’intégration: base-dirty — cause: … — fichiers en
 * cause: a, b ». Les motifs du contrôle final sont joints par « ; » : la liste s'arrête au suivant.
 * Un conflit de contenu (`merge-failed`) reste un échec à arbitrer.
 */
const BLOCAGE_PAR_LA_BASE = /blocage d[’']intégration:\s*base-dirty\b/u
const ROUGE_A_LA_FUSION = /blocage d[’']intégration:\s*fusion-rouge\b/u

/** Le travail du lot est gardé, et des tests ou erreurs nommés l'ont retenu : son fil peut les corriger. */
export const estRougeALaFusion = (raison: string | undefined): raison is string =>
  raison !== undefined && ROUGE_A_LA_FUSION.test(raison)
/** L'utilisateur, ou le chef en son nom, a coupé ce lot : seul un geste explicite le relance. */
const ARRET_VOULU = /arr[eê]t demand[eé] par l['’]utilisateur|^tour arrêté avant la fin/iu
/** Le tour n'est jamais parti : le relancer dans la seconde rencontrerait la même panne. */
const PANNE_DE_LANCEMENT =
  /^(lancement refusé|réveil par l’ordre du chef non lancé|fil non créé|copie de la branche|lot à branche)/u
export const estUnePanneDeLancement = (raison: string | undefined): boolean =>
  PANNE_DE_LANCEMENT.test(raison ?? '')

/**
 * L'échec que l'app reprend seule : une panne passagère (git trop lent, copie changée, agent perdu) comme
 * un contrôle rouge. Exceptions : un arrêt voulu, un refus sans relance, un compte vide (le plan entier
 * est suspendu) et un fil qui se dit bloqué, à qui il manque une réponse et non un essai.
 */
export const echecQueLAppReprend = (
  lot: Pick<LotDuPlan, 'etat' | 'raison' | 'relanceManuelle'>
): boolean =>
  lot.etat === 'echec' &&
  !lot.relanceManuelle &&
  !ARRET_VOULU.test(lot.raison ?? '') &&
  !refusDuCompte(lot.raison) &&
  !(lot.raison ?? '').startsWith('le fil se déclare bloqué')
/**
 * La base bougeait ou une opération git y était en cours : personne n'a rien à commiter, l'app réessaie
 * d'elle-même (`store/repechage-automatique.ts`). Noté « échec », le chef relançait un travail déjà fini.
 */
const BASE_OCCUPEE = /blocage d[’']intégration:\s*base-in-progress\b/u
const RAISON_BASE_OCCUPEE =
  'travail vérifié, pas encore publié : le dossier partagé était occupé au moment de l’entrée. L’app réessaie d’elle-même.'
/** Le contrôle n'a rien jugé (suite coupée par le temps, disque plein…) : même reprise, sans l'agent. */
const CONTROLE_INACHEVE = /blocage d[’']intégration:\s*controle-indisponible\b/u
const RAISON_CONTROLE_INACHEVE =
  'travail pas encore publié : son contrôle d’entrée n’a pas pu finir, aucun test n’est en échec. L’app réessaie d’elle-même (3 fois au plus) ; toujours pas entré ensuite, le lot échoue avec cette cause.'
/** Même attente pour le travail écrit directement dans le fil, sans run : `ipc/chat-tour.ts` en dit l'issue. */
export const RAISON_ENVOI_A_REPRENDRE =
  'travail fini, pas encore publié : le contrôle d’envoi n’a pas pu juger. L’app le réessaie une fois, dans l’heure.'
/** L'activité qui porte l'issue de cet envoi : aucun run du fil ne peut la donner à sa place. */
export const activiteDeLEnvoi = (fil: string): string => `envoi:${fil}`
/** L'app réessaie d'elle-même : aucun fichier n'attend de commit, donc aucun fil n'est à prier. */
export const attendLaRepriseDeLApp = (raison: string | undefined): boolean =>
  raison === RAISON_BASE_OCCUPEE ||
  raison === RAISON_CONTROLE_INACHEVE ||
  raison === RAISON_ENVOI_A_REPRENDRE
const FICHIERS_EN_CAUSE = /—\s*fichiers en cause:\s*([^;]*)/u

/** Les fichiers d'un refus d'intégration par la base (au plus 5, nommés par le motif), sinon `undefined`. */
export function fichiersBloquesParLaBase(echec: string): string[] | undefined {
  const m = BLOCAGE_PAR_LA_BASE.exec(echec)
  if (!m) return undefined
  const fichiers = FICHIERS_EN_CAUSE.exec(echec.slice(m.index))?.[1] ?? ''
  return fichiers
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
}

/**
 * La raison d'un lot qui attend sa publication. `fils` : les fils à qui l'app a demandé le commit
 * (`[]` : aucun fil connu ne tient ces fichiers) ; absent : la demande n'est pas encore partie.
 */
export function raisonDAttenteDePublication(
  fichiers: readonly string[],
  fils?: readonly string[]
): string {
  const quoi = fichiers.length
    ? `${fichiers.join(', ')} ${fichiers.length > 1 ? 'sont modifiés' : 'est modifié'}`
    : 'des fichiers sont modifiés'
  const suite =
    fils === undefined
      ? ''
      : fils.length
        ? ` Commit demandé à ${fils.join(', ')}.`
        : ' Aucun fil connu ne les tient : au chef de les trier.'
  const tete = `travail vérifié, pas encore publié : ${quoi} sans commit dans le dossier partagé. Il partira seul dès qu’ils seront commités.`
  return `${tete.slice(0, RAISON_MAX - suite.length)}${suite}`
}

/** Le message d'un `orchestrate` raté, rendu seul par le tour (`formatOrchestrationOutcome`). */
const ECHEC_DU_WORKFLOW = /^Échec du workflow\b/u

/**
 * L'issue d'un lot lue dans sa SEULE dernière réponse, pour le fil d'un collègue dont l'Autowin ne
 * dépose pas encore l'état de ses lots. Même lecture que `noterFinDeTour` sur ce que la réponse
 * montre : un `orchestrate` raté, un blocage déclaré, la question au chef. L'erreur du tour et son
 * mur de quota n'y sont pas : le fil recopié ne garde que le texte.
 */
export function issueSelonLaReponse(texte: string): 'a-recevoir' | 'attend-chef' | 'echec' {
  const visible = reponseVisible(texte)
  if (ECHEC_DU_WORKFLOW.test(visible)) return 'echec'
  const blocage = blocageDeclare(visible)
  if (!blocage) return 'a-recevoir'
  return ATTENTE_DU_CHEF.test(blocage) ? 'attend-chef' : 'echec'
}

type ResultatDuLot = Pick<
  LotDuPlan,
  'etat' | 'raison' | 'refus' | 'renvois' | 'relanceManuelle' | 'reparation'
>

const echec = (raison: string): ResultatDuLot => ({
  etat: 'echec',
  raison: raison.slice(0, RAISON_MAX)
})

/** Le refus du compte vient des erreurs du tour. Une citation dans le message ne suspend jamais le plan. */
export function examinerFinDeTour(
  chef: string,
  issue: IssueDuTour
): {
  resultat: ResultatDuLot
  refusCompte?: 'quota' | 'connexion'
} {
  const erreur = (issue.erreur ?? '').trim()
  const echecOrchestration = (issue.echecOrchestration ?? '').trim()
  const mur = [erreur, echecOrchestration].find(refusDuCompte)
  // La ligne du mur en tête : reprendrePlan la relit après la coupe.
  if (mur)
    return {
      resultat: echec(ligneDuMur(mur) ?? mur),
      refusCompte: estMurDeQuota(mur) ? 'quota' : 'connexion'
    }
  return { resultat: resultatHorsQuota(chef, issue, erreur, echecOrchestration) }
}

function resultatHorsQuota(
  chef: string,
  issue: IssueDuTour,
  erreur: string,
  echecOrchestration: string
): ResultatDuLot {
  const visible = reponseVisible(issue.texte)
  if (echecOrchestration || ECHEC_DU_WORKFLOW.test(visible)) {
    const bloquants = fichiersBloquesParLaBase(echecOrchestration)
    if (bloquants)
      return { etat: 'attend-publication', raison: raisonDAttenteDePublication(bloquants) }
    if (BASE_OCCUPEE.test(echecOrchestration))
      return { etat: 'attend-publication', raison: RAISON_BASE_OCCUPEE }
    if (CONTROLE_INACHEVE.test(echecOrchestration))
      return { etat: 'attend-publication', raison: RAISON_CONTROLE_INACHEVE }
    if (echecOrchestration.endsWith(SUITE_NOUVEL_ESSAI))
      return { etat: 'attend-publication', raison: RAISON_ENVOI_A_REPRENDRE }
    return echec(`le travail lancé a échoué : ${echecOrchestration || visible}`)
  }
  const blocage = issue.ok && blocageDeclare(visible)
  if (blocage && ATTENTE_DU_CHEF.test(blocage))
    return {
      etat: 'attend-chef',
      raison: `question posée au chef ${chef} : le lot attend sa réponse.`
    }
  if (blocage) return echec(`le fil se déclare bloqué : ${blocage}`)
  if (issue.annule) return echec('tour arrêté avant la fin')
  if (issue.ok !== true || erreur || issue.perdu || issue.nonDemarre)
    return echec(erreur || 'le tour a échoué sans message')
  // Un texte affirmatif ne vaut jamais preuve.
  return issue.orchestrationReussie === true ? LOT_PROUVE : LOT_A_RECEVOIR
}

export function resultatDePublication(verdict?: string): ResultatDuLot {
  if (verdict === 'green')
    return { ...LOT_PROUVE, raison: `${LOT_PROUVE.raison}, publication confirmée` }
  if (verdict === 'red') return { etat: 'echec', raison: 'échec des contrôles à la publication' }
  return LOT_A_RECEVOIR
}

/**
 * Le but d'ensemble tel que le chef l'a écrit en tête du contexte (sa première ligne), sinon le
 * titre. Le réveil le remet sous les yeux du chef : sans lui, chaque lot était jugé contre sa
 * seule demande (tests verts, écran lisible) et un résultat cumulé en dessous du but passait
 * pour « bon » jusqu'à la note finale.
 */
export function butDuPlan(plan: PlanDeLots): string {
  const premiere = (plan.contexte ?? '').split('\n').find((l) => l.trim()) ?? ''
  const but = premiere.trim().replace(/^but\s*:\s*/i, '') || plan.titre
  return but.length > BUT_MAX ? `${but.slice(0, BUT_MAX - 1)}…` : but
}
const BUT_MAX = 400

const PREUVE_MIN = 20
export const ECART_MAX = 300
/** « aucun » (et ses variantes) : le lot tient le but, rien n'est compté sous le but. */
const SANS_ECART = /^(aucun|aucune|rien|néant|neant|none|no)[.!]?$/i
/**
 * « aucun » suivi d'une ponctuation et d'une précision (« aucun — le compteur passera à 2 au
 * redémarrage ») : le chef voulait dire « aucun », mais le texte compte comme un écart. Mesuré le
 * 2026-12-03 : un lot qui tenait le but a été compté « sous le but » sans un mot, et un lot reçu ne se
 * recorrige pas. Le geste se refuse donc et demande de trancher. « aucune page n'est branchée »
 * (un mot après) reste un écart décrit.
 */
const ECART_AMBIGU = /^(aucun|aucune|rien|néant|neant|none|no)\s*[—–:;,(-]/i

/** Un bloc isolé ne prouve pas qu’un écran complet correspond à la maquette. */
export function planAvecMaquette(plan: PlanDeLots): boolean {
  return /maquette/i.test(plan.titre) || /maquette/i.test(plan.contexte ?? '')
}
const COTE_A_COTE = /c[oô]te[- ]?[aà][- ]?c[oô]te/i
const SANS_ECRAN = /sans [ée]cran/i

function lireEcart(ecart: unknown): string | undefined {
  const texte = typeof ecart === 'string' ? ecart.replace(/\s+/g, ' ').trim() : ''
  if (!texte) return undefined
  if (SANS_ECART.test(texte)) return ''
  return texte.length > ECART_MAX ? `${texte.slice(0, ECART_MAX - 1)}…` : texte
}

/** Le chef atteste du critère du lot et de l’écart au but, aussi bien à la réception qu’à la clôture. */
export function verifierPreuveEtEcart(
  plan: PlanDeLots,
  cible: { du: string; sujet: string; critere?: string },
  preuve: unknown,
  ecart: unknown
):
  | { ok: true; champs: ResultatDuLot & Pick<LotDuPlan, 'sousLeBut'> }
  | { ok: false; erreur: string } {
  const texte = typeof preuve === 'string' ? preuve.replace(/\s+/g, ' ').trim() : ''
  if (texte.length < PREUVE_MIN)
    return {
      ok: false,
      erreur: `« preuve » attendue (${PREUVE_MIN} caractères au moins) : ce que tu as constaté sur le travail ${cible.du}${cible.critere ? `, contre son critère « ${cible.critere} »` : ''} (capture lue, parcours joué, commande et code de sortie).`
    }
  const ecartLu = lireEcart(ecart)
  if (ecartLu === undefined)
    return {
      ok: false,
      erreur: `« ecart » attendu : ce qui reste SOUS LE BUT du plan (« ${butDuPlan(plan)} ») dans le périmètre ${cible.du} — écrans encore en exemple, gestes ou fonctions de l'original absents —, ou « aucun » si ${cible.sujet} le tient. Un écart est compté à part dans l'avancement que voit l'utilisateur.`
    }
  if (ECART_AMBIGU.test(ecartLu))
    return {
      ok: false,
      erreur: `« ecart » ambigu (« ${ecartLu.slice(0, 80)} ») : écris « aucun » seul si ${cible.sujet} tient le but — une précision (redémarrage, mesure à venir) va dans « preuve » —, sinon décris ce qui reste sous le but. Un lot reçu ne se recorrige pas.`
    }
  if (
    ecartLu === '' &&
    planAvecMaquette(plan) &&
    !COTE_A_COTE.test(texte) &&
    !SANS_ECRAN.test(texte)
  )
    return {
      ok: false,
      erreur: `le but du plan cite une maquette : « aucun » écart ne se déclare qu'après avoir posé l'écran ENTIER de l'appli, dans le même état, à côté de chaque image de la maquette (node scripts/maquette-cote-a-cote.mjs --paire <maquette.png> <capture.png>, dépôt Autowin) et lu chaque paire : cite l'image produite (cote-a-cote-N.png) dans « preuve ». Un bloc capturé seul ne prouve pas l'écran. Une différence visible va dans « ecart » ; un lot qui ne change rien à l'écran le dit dans « preuve » (« sans écran »).`
    }
  return {
    ok: true,
    champs: {
      etat: 'fait',
      raison: `validé par le chef : ${texte}`.slice(0, RAISON_MAX),
      ...SANS_REFUS,
      sousLeBut: ecartLu || undefined
    }
  }
}
