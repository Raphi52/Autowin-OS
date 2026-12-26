/**
 * CARTE DU FIL (2026-10-22) — le socle PUR de la ligne de métro qui REMPLACE le carnet.
 *
 * Pourquoi : le carnet recopiait les rubriques de la dernière clôture, déjà affichée en
 * bas du fil. La carte montre ce que le défilement ne montre pas : le CHEMIN entier du fil, une
 * étape par demande, et ce que chacune a PROUVÉ.
 *
 * La couleur suit la PREUVE, jamais l'impression : vert seulement si une vérification (`verify`), un
 * test joué par l'agent dans son terminal (code de sortie gardé par le tour, `testsDuTerminal`) ou
 * une orchestration a passé ; un tour fini sans aucune vérification reste « sans preuve »
 * (auto-déclaré). Les issues sont lues par `verifyOutcomeSummary`/`orchestrateOutcomeSummary`, les
 * mêmes que les pastilles du fil : la carte ne peut pas dire autre chose que le message.
 *
 * Rien n'est inventé : les données sont celles que relisait déjà le carnet (`carnet-du-fil.ts` :
 * compactage, question ouverte ; `chat-auto-mode.ts` : rubriques de clôture, lecture des demandes ;
 * traces de fichiers du fil).
 */
import type { Msg, AsstMsg } from './chat-view-types'
import { lectureDeLaDemande, lignesDeRubrique } from './chat-auto-mode'
import {
  orchestrateOutcomeSummary,
  verifyOutcomeSummary,
  type OutcomeSummary
} from './action-outcome-summary'
import { compactageDuFil, questionOuverte, estFini, texteDe } from './carnet-du-fil'
import { COMPACT_REQUEST } from '../../../shared/context-gauge'
import { BLOCAGE_DECLARE } from '../../../shared/blocage-declare'
import { commandeJouee } from '../../../shared/chat-turn'
import { constatsRetenus } from '../../../shared/preuve-du-tour'
import {
  constatTourArrete,
  interruptionSansDefaut,
  motifArretDuTour,
  type InterruptionSansDefaut,
  type MotifArretDuTour
} from '../../../shared/arret-par-stop'
import {
  attendSeulementSaPublication,
  type OrchestrationOutcome
} from '../../../shared/orchestration-outcome'

export type StatutEtape = 'prouve' | 'refuse' | 'en-cours' | 'sans-preuve' | 'a-venir'

// Textes laissés en français (traduction anglaise) : ce module tourne dans le processus
// principal (`src/main/board/carte-des-besoins.ts`), qui garde la carte en cache, et
// `carte-des-besoins-branches.ts` compare le constat « une question t’attend » mot pour mot. Le
// Board traduit constats, titres de repli et états à l'AFFICHAGE (`RiviereDuProjet.tsx`).

export const LIBELLES_STATUT: Record<StatutEtape, string> = {
  prouve: 'prouvé',
  refuse: 'refusé',
  'en-cours': 'en cours',
  'sans-preuve': 'sans preuve',
  'a-venir': 'à venir'
}

export interface EtapeCarte {
  /** Stable d'un rendu à l'autre (rang du message), `a-venir` pour l'étape proposée. */
  cle: string
  /** Rang du message de l'utilisateur dans le fil ENTIER ; `null` pour l'étape à venir. */
  rang: number | null
  /** Le message où le clic ramène : la demande, ou la réponse qui propose l'étape à venir. */
  cible: number
  messageId?: string
  titre: string
  /**
   * Le titre ENTIER pour la fiche (« Tout ensemble », La fiche promet le titre entier) ;
   * `titre`, coupé à 120 caractères (`MAX_TITRE`), reste celui des quais. Borné quand même : une première
   * ligne collée de plusieurs pages ne doit pas noyer la fiche.
   */
  titreEntier: string
  /**
   * Le message ENTIER de la demande, sauts de ligne gardés, pour la fiche du Board (« je
   * veux pouvoir voir les messages en entier quand j'ouvre le détail »). Borné à `MAX_TEXTE` : un
   * journal collé de plusieurs pages ne doit pas peser sur le Board partagé. Absent quand il ne dit
   * rien de plus que `titre`.
   */
  texte?: string
  statut: StatutEtape
  /** Le constat qui justifie la couleur : « npm test → exit 0 », « tour arrêté avant la fin (bouton Stop) »… */
  constat: string
  /** Motif réel d'arrêt quand le tour s'est interrompu ou a échoué avant la fin. */
  motifArret?: MotifArretDuTour
  debut?: number
  /** Somme des coûts CONNUS (reçus en direct) ; absent si aucun n'est connu. */
  coutUsd?: number
  fichiers: string[]
  compactage: boolean
  /** Avant le dernier compactage : l'agent ne relit plus cette étape. */
  horsMemoire: boolean
  /** Quelque chose s'y est passé après ton dernier passage. */
  nouvelle: boolean
  /** Le fil attend ta réponse à une question à choix posée dans cette étape. */
  question: boolean
}

export interface Carte {
  etapes: EtapeCarte[]
  /** Clé de la dernière étape partie avant ton passage — seulement s'il y a du neuf depuis. */
  tuEtaisLa: string | null
  prouvees: number
  /** Étapes réelles, hors étape à venir. */
  total: number
  /**
   * LE BILAN de l'en-tête (« Tout ensemble », 2026-10-22) : le compte de chaque
   * couleur et le coût CONNU du fil. Le coût est la somme des seuls coûts reçus en direct : absent
   * si aucun n'est connu, jamais un zéro qui ferait croire à un fil gratuit.
   */
  refusees: number
  sansPreuve: number
  enCours: number
  coutConnuUsd?: number
}

const MAX_TITRE = 120
const MAX_TITRE_ENTIER = 600
/** Mesuré le 2026-10-29 sur 1 026 messages : 4 000 caractères en montrent 98 % en entier. */
export const MAX_TEXTE = 4000

function nettoyer(ligne: string, max = MAX_TITRE): string {
  const nue = ligne
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/^\s*(?:[-*•–—]|\d+[.)])\s+/u, '')
    .replace(/^\s*#{1,6}\s+/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return nue.length > max ? `${nue.slice(0, max - 1)}…` : nue
}

function premiereLigne(texte: string, max = MAX_TITRE): string {
  return nettoyer(texte.split(/\r?\n/u).find((ligne) => ligne.trim() !== '') ?? '', max)
}

function instantDe(message: Msg): number | undefined {
  const brut = message as { ts?: unknown; debutDuTour?: unknown }
  const instant = message.role === 'assistant' ? (brut.debutDuTour ?? brut.ts) : brut.ts
  return typeof instant === 'number' && Number.isFinite(instant) ? instant : undefined
}

function estCompactage(message: Msg): boolean {
  const contenu = (message as { content?: unknown }).content
  return (
    message.role === 'user' && typeof contenu === 'string' && contenu.trim() === COMPACT_REQUEST
  )
}

/** La première ligne de « Recommandé » de la dernière réponse FINIE avant `rang`. */
function recommandeAvant(fil: readonly Msg[], rang: number, max = MAX_TITRE): string | null {
  for (let i = rang - 1; i >= 0; i -= 1) {
    const message = fil[i]
    if (message.role !== 'assistant' || !estFini(message as AsstMsg)) continue
    const ligne = lignesDeRubrique(texteDe(message as AsstMsg), 'Recommandé', 'exacte')
      .map((ligne) => nettoyer(ligne, max))
      .find((texte) => texte !== '' && texte !== '---')
    return ligne ?? null
  }
  return null
}

export interface Constat {
  cle: string
  issue: OutcomeSummary
  /** État de l'issue, sous le nom que lit `constatsRetenus`. */
  etat: string
  /** La commande jouée, entière : c'est elle qui dit ce qu'un vert couvre (`preuve-du-tour.ts`). */
  commande?: string
  at?: number
}

/** Longueur de commande montrée dans un constat : la commande entière reste gardée par le tour. */
const MAX_COMMANDE_AFFICHEE = 300

/** Le code de sortie reste lisible : c'est la commande qu'on coupe, pas la fin du constat. */
const libelleDUnTest = (commande: string, codeDeSortie: number): string =>
  `${commande.length > MAX_COMMANDE_AFFICHEE ? `${commande.slice(0, MAX_COMMANDE_AFFICHEE - 1)}…` : commande} → exit ${codeDeSortie}`

/**
 * Les vérifications d'UNE réponse, dans l'ordre où elles ont eu lieu : ses actions `verify` et
 * `orchestrate`, puis les tests joués dans son terminal, rangés ensemble par heure.
 * Une commande a la MÊME clé d'où qu'elle vienne : `npm test` rouge par `verify` puis vert au
 * terminal est la même boucle.
 */
/**
 * Ce qui a coupé une orchestration en erreur quand rien n'est défectueux : la limite d'usage du
 * compte, ou un arrêt voulu (bouton Stop, `arreter_un_fil`). L'erreur est lue là où
 * `orchestrateOutcomeSummary` la lit ; un contrôle final qui refuse reste un refus.
 */
function interruptionDeLOrchestration(part: {
  name?: string
  ok?: boolean
  data?: unknown
}): InterruptionSansDefaut | undefined {
  if (part.name !== 'orchestrate') return undefined
  if (typeof part.data === 'string')
    return part.ok === false ? interruptionSansDefaut(part.data) : undefined
  const data = part.data as { error?: unknown; gateBlocked?: unknown } | undefined
  if (!data || data.gateBlocked === true || typeof data.error !== 'string') return undefined
  return interruptionSansDefaut(data.error)
}

/** L'état sous lequel `constatsRetenus` garde une interruption : ni vert, ni rouge, jamais couvert. */
const INTERROMPU = 'interrompu'

const CONSTAT_D_INTERRUPTION: Record<InterruptionSansDefaut, string> = {
  'limite-d-usage': 'interrompu par la limite d’usage du modèle — pas un refus',
  'arret-voulu': 'arrêté volontairement — pas un refus'
}

/** Motif ajouté par la garde « commit demandé » sur un travail vert qui n'attend que sa publication. */
export const RAISON_COMMIT_NON_PUBLIE = 'Commit demande sans identite Git publiee verifiable'

/**
 * Un travail vert bloqué seulement par la base (`base-dirty` / `base-in-progress`) peut aussi porter
 * la conséquence de la garde « commit demandé » : c'est toujours une attente de publication, jamais
 * un refus de contenu. Un conflit (`merge-failed`) ou un autre motif de contrôle reste un refus.
 */
export function attendPublicationMalgreGardeCommit(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false
  const outcome = data as OrchestrationOutcome
  if (attendSeulementSaPublication(outcome)) return true
  if (outcome.gateBlocked !== true || !Array.isArray(outcome.gateReasons)) return false
  const sansGardeCommit = outcome.gateReasons.filter(
    (raison) => raison !== RAISON_COMMIT_NON_PUBLIE
  )
  if (sansGardeCommit.length === outcome.gateReasons.length) return false
  return attendSeulementSaPublication({ ...outcome, gateReasons: sansGardeCommit })
}

export function constatsDeLaReponse(reponse: AsstMsg): Constat[] {
  const constats: Constat[] = []
  for (const part of reponse.parts ?? []) {
    if (part.kind !== 'action') continue
    const issue = verifyOutcomeSummary(part) ?? orchestrateOutcomeSummary(part)
    // `refused` : rien n'a été vérifié (vérification impossible, run réutilisé) — ni preuve ni échec.
    if (!issue || issue.state === 'refused') continue
    const commande = (part.data as { command?: unknown } | undefined)?.command
    const cle = part.name === 'verify' ? `commande:${String(commande ?? '')}` : part.name
    if (
      part.name === 'orchestrate' &&
      issue.state === 'failed' &&
      attendPublicationMalgreGardeCommit(part.data)
    ) {
      constats.push({
        cle,
        issue: {
          label: 'en attente de publication',
          state: 'ok',
          ...(issue.why ? { why: issue.why } : {})
        },
        etat: 'ok',
        ...(part.at === undefined ? {} : { at: part.at })
      })
      continue
    }
    // Une orchestration coupée par la limite d'usage ou par un arrêt voulu n'a rien refusé (relevé
    // du 05 au 07/11/2026 : dix demandes « refusé », aucune panne). Elle garde sa place de dernière
    // orchestration : relancée jusqu'au vert, elle est rachetée ; laissée là, l'étape reste sans preuve.
    const interruption = issue.state === 'failed' ? interruptionDeLOrchestration(part) : undefined
    constats.push({
      cle,
      issue: interruption
        ? { label: CONSTAT_D_INTERRUPTION[interruption], state: 'refused' }
        : issue,
      etat: interruption ? INTERROMPU : issue.state,
      ...(part.name === 'verify' && typeof commande === 'string' ? { commande } : {}),
      ...(part.at === undefined ? {} : { at: part.at })
    })
  }
  for (const test of reponse.testsDuTerminal ?? []) {
    // Le dossier fait partie de la commande : `npm test` ici et `cd ../autre && npm test` sont deux
    // vérifications, et le Board dit où chacune a tourné.
    // fix-ok: la clé et la règle lisaient `test.commande`, qui a perdu son `cd` dans le lecteur.
    const commande = commandeJouee(test)
    constats.push({
      cle: `commande:${commande}`,
      issue: {
        label: libelleDUnTest(commande, test.codeDeSortie),
        state: test.codeDeSortie === 0 ? 'ok' : 'failed'
      },
      etat: test.codeDeSortie === 0 ? 'ok' : 'failed',
      commande,
      ...(test.at === undefined ? {} : { at: test.at })
    })
  }
  // Tri STABLE : sans heure (tours anciens), l'ordre d'écriture est gardé.
  return constats.sort(
    (a, b) => (a.at ?? Number.NEGATIVE_INFINITY) - (b.at ?? Number.NEGATIVE_INFINITY)
  )
}

/**
 * La DERNIÈRE issue de chaque vérification DISTINCTE (une commande = une clé, toutes les
 * orchestrations = une clé). Une même commande rouge puis verte est la boucle normale : verte. Un
 * rouge rejoué vert dans une commande plus large aussi. Deux commandes qui ne se couvrent
 * pas ne se rachètent pas (`typecheck exit 1` puis `npm test exit 0` ne prouvent PAS
 * l'étape) : la règle est `vertCouvreRouge`, la même que celle de la relance de fin de tour.
 */
function issuesDuSegment(reponses: readonly AsstMsg[]): Constat[] {
  return constatsRetenus(reponses.flatMap(constatsDeLaReponse))
}

function erreursDesActions(reponse: AsstMsg): string[] {
  const erreurs: string[] = []
  for (const part of reponse.parts ?? []) {
    if (part.kind !== 'action') continue
    if (part.ok === false && typeof part.data === 'string' && part.data.trim()) {
      erreurs.push(part.data)
      continue
    }
    if (typeof part.data === 'object' && part.data !== null) {
      const erreur = (part.data as { error?: unknown }).error
      if (typeof erreur === 'string' && erreur.trim()) erreurs.push(erreur)
    }
  }
  return erreurs
}

function statutDuSegment(
  reponses: readonly AsstMsg[],
  auBoutDuFil: boolean,
  questionEnAttente: boolean,
  fichiers: readonly string[] = []
): { statut: StatutEtape; constat: string; motifArret?: MotifArretDuTour } {
  if (reponses.some((reponse) => !estFini(reponse)))
    return { statut: 'en-cours', constat: 'l’agent travaille' }
  const derniere = reponses.at(-1)
  if (!derniere)
    return auBoutDuFil
      ? { statut: 'en-cours', constat: 'en attente de la réponse' }
      : { statut: 'sans-preuve', constat: 'aucune réponse' }
  if (derniere.status === 'cancelled' || derniere.status === 'interrupted') {
    const motifArret =
      motifArretDuTour({
        status: derniere.status,
        error: derniere.error,
        texte: texteDe(derniere),
        erreursActions: erreursDesActions(derniere)
      }) ?? (derniere.status === 'cancelled' ? 'bouton-stop' : 'fermeture-app')
    return { statut: 'refuse', constat: constatTourArrete(motifArret), motifArret }
  }
  if (derniere.status === 'failed' || derniere.error) {
    const motifArret = motifArretDuTour({
      status: derniere.status ?? 'failed',
      error: derniere.error,
      texte: texteDe(derniere),
      erreursActions: erreursDesActions(derniere)
    })
    return {
      statut: 'refuse',
      constat: derniere.error ? `tour en échec : ${nettoyer(derniere.error)}` : 'tour en échec',
      ...(motifArret ? { motifArret } : {})
    }
  }
  const retenus = issuesDuSegment(reponses)
  const issues = retenus.map(({ issue }) => issue)
  const echec = issues.find((issue) => issue.state === 'failed')
  if (echec) return { statut: 'refuse', constat: echec.label }
  // Les deux emoji d'abord : l'expression essaie chaque ligne de chaque réponse, ~95 ms
  // mesurés à la première ouverture du Board (1 083 fils) pour des textes qui n'en ont presque jamais.
  const texte = texteDe(derniere)
  const blocage =
    texte.includes('⛔') || texte.includes('⚠') ? BLOCAGE_DECLARE.exec(texte)?.[0] : undefined
  if (blocage) return { statut: 'refuse', constat: nettoyer(blocage) }
  // La DERNIÈRE vérification décide : une orchestration interrompue après un test vert laisse le
  // travail demandé non fait, donc l'étape sans preuve.
  const derniereIssue = retenus.at(-1)
  if (derniereIssue?.etat === INTERROMPU)
    return { statut: 'sans-preuve', constat: derniereIssue.issue.label }
  const preuve = issues.at(-1)
  if (preuve) return { statut: 'prouve', constat: preuve.label }
  // Une question encore posée à l'utilisateur attend sa réponse : elle n'est pas « rien à vérifier ».
  // Une écriture constatée (photo git ou trace disque) ou une action de modification garde la
  // demande dans « sans preuve », même si la photo git est vide.
  if (!questionEnAttente && !aModificationDansReponses(reponses, fichiers)) {
    if (rienEcrit(reponses)) return { statut: 'prouve', constat: CONSTAT_RIEN_A_VERIFIER }
    if (estSuiviLectureSeule(reponses))
      return { statut: 'prouve', constat: CONSTAT_DISCUSSION_OU_SUIVI }
  }
  return { statut: 'sans-preuve', constat: 'fini sans vérification' }
}

/** Le constat d'une demande dont aucun tour n'a touché un fichier : elle sort de « À vérifier ». */
export const CONSTAT_RIEN_A_VERIFIER = 'rien à vérifier — aucun fichier écrit'

/** Le constat d'un tour de simple discussion ou suivi (aucune écriture ni action de modification). */
export const CONSTAT_DISCUSSION_OU_SUIVI = 'discussion ou suivi — aucune modification'

/**
 * Actions de pure lecture, consultation ou coordination de suivi : elles ne modifient ni le code
 * ni l'état du poste. Toute autre action (édition, exécution, redémarrage, geste sur une app) est
 * traitée comme une modification qui exige une preuve.
 */
const ACTIONS_DE_LECTURE_OU_SUIVI: ReadonlySet<string> = new Set([
  'read_file',
  'list_files',
  'find_in_files',
  'conversation_read',
  'conversation_search',
  'lire_mes_messages',
  'brain_query',
  'brain_read',
  'brain_graph',
  'sql_query',
  'proprietaire_fichier',
  'run_status',
  'get_state',
  'task_list',
  'ticket_get',
  'ticket_search',
  'plan_de_lots',
  'retrospective',
  'skill_charger',
  'terminal_lire',
  'desktop_observe',
  'bureau_cache_observer',
  'navigateur_lire',
  'navigateur_capture',
  'navigateur_console',
  'montrer_bloc',
  'show_video',
  'composer_reponse',
  'ask',
  'remember',
  'navigate',
  'attach_run',
  'load_graph',
  'marquer_travail_trie',
  'marquer_travaux_tries'
])

/** Vrai si le segment a écrit un fichier ou lancé au moins une action hors lecture/suivi. */
export function aModificationDansReponses(
  reponses: readonly AsstMsg[],
  fichiers: readonly string[] = []
): boolean {
  if (fichiers.length > 0) return true
  return reponses.some((reponse) => {
    if (reponse.fichiersEcrits && reponse.fichiersEcrits.length > 0) return true
    return (reponse.parts ?? []).some(
      (part) => part.kind === 'action' && !ACTIONS_DE_LECTURE_OU_SUIVI.has(part.name)
    )
  })
}

/**
 * AUCUN tour de la demande n'a écrit de fichier. Mesuré du 1er au 11/11/2026 : 316 demandes
 * « finies sans vérification » sur 420 besoins étaient dans ce cas, et noyaient dans « À vérifier »
 * les 84 qui avaient écrit du code sans test. Il n'y a rien à faire vérifier d'un tour qui n'a rien
 * changé ; le constat le dit, pour que ce vert ne passe pas pour un test passé.
 *
 * Seule une liste VIDE le prouve (`fichiersEcrits`, photo du dossier avant et après chaque appel).
 * Une réponse de tour sans liste — tour ancien, photo impossible — laisse la demande à vérifier ;
 * un message sans tour est un avis de l'app, qui n'écrit rien.
 */
function rienEcrit(reponses: readonly AsstMsg[]): boolean {
  const tours = reponses.filter((reponse) => reponse.turnId)
  return tours.length > 0 && tours.every((reponse) => reponse.fichiersEcrits?.length === 0)
}

/**
 * Un tour de suivi sans photo git (`fichiersEcrits` absent, par exemple sur un dossier hors dépôt
 * ou lors d'un réveil de plan) qui n'a joué que des actions de lecture ou de coordination ne doit
 * pas gonfler « sans preuve ». Un tour sans photo ET sans aucune action reste prudent (à vérifier)
 * car un outil natif non tracé peut avoir écrit.
 */
function estSuiviLectureSeule(reponses: readonly AsstMsg[]): boolean {
  const tours = reponses.filter((reponse) => reponse.turnId)
  if (tours.length === 0) return false
  return tours.every((reponse) => {
    if (reponse.fichiersEcrits?.length === 0) return true
    if (reponse.fichiersEcrits && reponse.fichiersEcrits.length > 0) return false
    const actions = (reponse.parts ?? []).filter((part) => part.kind === 'action')
    return (
      actions.length > 0 && actions.every((action) => ACTIONS_DE_LECTURE_OU_SUIVI.has(action.name))
    )
  })
}

export type Quai = 'haut' | 'bas'

/**
 * LES QUAIS ALTERNÉS (« Tout ensemble », 2026-10-22) : le titre d'une station se
 * pose AU-DESSUS de la ligne, celui de la suivante EN DESSOUS, et ainsi de suite. Chaque titre
 * s'étale ainsi sur sa voisine, dont le quai est de l'autre côté : presque deux fois plus de place,
 * contre « 5 titres sur 6 coupés » mesurés sur la carte d'origine.
 *
 * Les étapes d'avant le compactage n'ont pas de quai (`null`) : tassées, l'agent ne les relit plus.
 * La station du repère ▼ prend toujours son quai EN BAS : la flèche se pose au-dessus de son point.
 */
export function quaisDe(etapes: readonly EtapeCarte[], repere: string | null): (Quai | null)[] {
  const titrees = etapes.flatMap((etape, rang) => (etape.horsMemoire ? [] : [rang]))
  const rangDuRepere = titrees.findIndex((rang) => etapes[rang].cle === repere)
  const decalage = rangDuRepere >= 0 ? (rangDuRepere + 1) % 2 : 0
  const quais: (Quai | null)[] = etapes.map(() => null)
  titrees.forEach((rang, k) => {
    quais[rang] = (k + decalage) % 2 === 0 ? 'haut' : 'bas'
  })
  return quais
}

export function carteDuFil(entree: {
  fil: readonly Msg[]
  /** Repère « non lu » lu AVANT d'ouvrir le fil (`conversation-seen.ts`) ; absent = fil déjà vu. */
  vueA?: number
  traces?: readonly { timestamp: string; paths: readonly string[] }[]
}): Carte {
  const { fil, vueA } = entree
  const rangs: number[] = []
  for (let rang = 0; rang < fil.length; rang += 1) {
    const message = fil[rang]
    if (message.role !== 'user' || (message as { orientation?: boolean }).orientation) continue
    if (estCompactage(message) || lectureDeLaDemande(fil, rang)) rangs.push(rang)
  }

  const compactage = compactageDuFil(fil)
  const coupure = compactage?.etat === 'fait' ? compactage.laisses : -1
  const ouverte = questionOuverte(fil) !== null

  const segments = rangs.map((rang, k) => {
    const fin = rangs[k + 1] ?? fil.length
    const segment = fil.slice(rang + 1, fin)
    const instants = [fil[rang], ...segment]
      .map(instantDe)
      .filter((instant): instant is number => instant !== undefined)
    return { rang, segment, instants, debut: instants[0], fichiers: [] as string[] }
  })

  // Chaque fichier rejoint la dernière étape partie avant son écriture, AVANT le calcul du statut :
  // une trace disque sur l'étape empêche de la classer « rien à vérifier ».
  for (const trace of entree.traces ?? []) {
    const instant = Date.parse(trace.timestamp)
    if (!Number.isFinite(instant)) continue
    const cible = segments.filter((s) => s.debut !== undefined && s.debut <= instant).at(-1)
    if (!cible) continue
    for (const chemin of trace.paths)
      if (!cible.fichiers.includes(chemin)) cible.fichiers.push(chemin)
  }

  const etapes: EtapeCarte[] = segments.map(({ rang, segment, instants, debut, fichiers }, k) => {
    const reponses = segment.filter((m): m is AsstMsg => m.role === 'assistant') as AsstMsg[]
    const auBoutDuFil = k === rangs.length - 1
    const message = fil[rang]
    const lecture = lectureDeLaDemande(fil, rang)
    const titreDe = (max: number): string =>
      estCompactage(message)
        ? 'Compactage du fil'
        : lecture?.genre === 'accord'
          ? (() => {
              const suite = recommandeAvant(fil, rang, max)
              return suite ? `Suite : ${suite}` : 'Suite acceptée'
            })()
          : premiereLigne(lecture?.texte ?? '', max)
    const titre = titreDe(MAX_TITRE)
    const titreEntier = titreDe(MAX_TITRE_ENTIER)
    // « go » n'a rien à montrer de plus que la suite qu'il accepte : son texte est ce titre-là.
    const entiere = estCompactage(message) ? null : lectureDeLaDemande(fil, rang, MAX_TEXTE)
    const texte = !entiere ? undefined : entiere.genre === 'accord' ? titreEntier : entiere.texte
    const question = auBoutDuFil && ouverte
    const lu = statutDuSegment(reponses, auBoutDuFil, question, fichiers)
    const statut = lu.statut
    let constat = lu.constat
    if (estCompactage(message) && statut === 'sans-preuve') constat = 'l’agent repart de ce résumé'
    if (question && statut !== 'refuse') constat = 'une question t’attend'
    const couts = reponses
      .map((reponse) => reponse.coutUsd)
      .filter((cout): cout is number => typeof cout === 'number' && Number.isFinite(cout))
    return {
      cle: `etape:${rang}`,
      rang,
      cible: rang,
      ...(message.messageId ? { messageId: message.messageId } : {}),
      titre: titre || 'Demande',
      titreEntier: titreEntier || 'Demande',
      ...(texte && texte !== titre ? { texte } : {}),
      statut,
      constat,
      ...(lu.motifArret ? { motifArret: lu.motifArret } : {}),
      ...(debut !== undefined ? { debut } : {}),
      ...(couts.length > 0
        ? { coutUsd: Math.round(couts.reduce((a, b) => a + b, 0) * 10_000) / 10_000 }
        : {}),
      fichiers,
      compactage: estCompactage(message),
      horsMemoire: rang < coupure,
      nouvelle: vueA !== undefined && instants.some((instant) => instant > vueA),
      question
    }
  })

  const derniere = etapes.at(-1)
  const dernierMessage = fil.at(-1)
  if (
    derniere &&
    derniere.statut !== 'en-cours' &&
    !derniere.question &&
    dernierMessage?.role === 'assistant'
  ) {
    const suite = recommandeAvant(fil, fil.length)
    const suiteEntiere = recommandeAvant(fil, fil.length, MAX_TITRE_ENTIER)
    if (suite && !/aucune suite/iu.test(suite))
      etapes.push({
        cle: 'a-venir',
        rang: null,
        cible: fil.length - 1,
        titre: suite,
        titreEntier: suiteEntiere ?? suite,
        statut: 'a-venir',
        constat: 'proposé par l’agent — rien n’est lancé',
        fichiers: [],
        compactage: false,
        horsMemoire: false,
        nouvelle: false,
        question: false
      })
  }

  const reelles = etapes.filter((etape) => etape.statut !== 'a-venir')
  const vues = reelles.filter((etape) => etape.debut !== undefined && etape.debut <= (vueA ?? -1))
  const tuEtaisLa =
    vueA !== undefined && reelles.some((etape) => etape.nouvelle)
      ? (vues.at(-1)?.cle ?? null)
      : null

  const compter = (statut: StatutEtape): number =>
    reelles.filter((etape) => etape.statut === statut).length
  const couts = reelles
    .map((etape) => etape.coutUsd)
    .filter((cout): cout is number => cout !== undefined)
  return {
    etapes,
    tuEtaisLa,
    prouvees: compter('prouve'),
    total: reelles.length,
    refusees: compter('refuse'),
    sansPreuve: compter('sans-preuve'),
    enCours: compter('en-cours'),
    ...(couts.length > 0
      ? { coutConnuUsd: Math.round(couts.reduce((a, b) => a + b, 0) * 10_000) / 10_000 }
      : {})
  }
}
