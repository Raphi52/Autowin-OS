import { appendFile, mkdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { Worker, isMainThread } from 'node:worker_threads'
import {
  classerGel,
  nommerAccumulation,
  nommerOperationDuGel,
  resumerGels,
  cleDeCumul,
  nommerAccesBloquant,
  appelantApplicatif,
  PERIODE_BATTEMENT_MS,
  SEUIL_GEL_MS,
  type AccesCumule,
  type Gel,
  type ResumeGels
} from '../../shared/gel-detector'
import { demarrerProfilPendantGel, lireNomDuGelProfile } from './profil-pendant-gel'
import { installerVerrouDeLancement, sousVerrouDeLancement } from './verrou-de-lancement'

/**
 * BATTEMENT du process main — l'instrument qui attrape « ce programme ne repond pas ».
 *
 * Un minuteur arme a periode fixe. Tant que la boucle d'evenements tourne, il se reveille a
 * l'heure. Des qu'un appel synchrone la tient (lecture disque reseau, `spawnSync git`, scan de
 * dossier), le reveil arrive en retard — et ce retard est, a la milliseconde pres, la duree pendant
 * laquelle la fenetre etait figee. Journalise dans `<appdata>/autowin-os/gels.jsonl`, best-effort,
 * jamais bloquant.
 */

let dossier: string | undefined
let minuteur: NodeJS.Timeout | undefined

/*
 * PILE, et non scalaire. Mesure du 2026-08-28 : la premiere version remettait 'inactif' des la fin
 * de la lecture la plus INTERNE, si bien que les quatre gels reels captes (pire : 33 335 ms) sont
 * tous ressortis sous 'inconnu' / 'inactif' — l'instrument prouvait le gel sans jamais nommer le
 * coupable. Une operation imbriquee doit rendre la main a celle qui l'ENGLOBE, pas au vide.
 */
const pile: string[] = []

/*
 * DERNIERE OPERATION REFERMEE. Mesure du 2026-09-01 sur le journal reel : 35 gels sur 54 sortent
 * en `inconnu` (97,4 s de fenetre figee sur 124 s) et ne portent AUCUN autre champ — l'instrument
 * prouve le gel et n'offre aucune piste. On retient donc le nom ET l'instant de la derniere
 * operation refermee ; seule celle refermee PENDANT la fenetre figee sera reportee.
 */
let dernierFerme: { nom: string; a: number } | undefined

/*
 * CUMUL DES APPELS BLOQUANTS DE LA FENETRE COURANTE — le seul moyen de nommer une mort par mille
 * coupures. `instrumenterAccesBloquants` ne journalisait qu'un appel dont la duree SEULE depasse le
 * seuil ; cent lectures de 100 ms tiennent la boucle 10 s en restant invisibles. La cle est le nom
 * de l'API SEUL (pas le chemin) : la cardinalite reste bornee quoi que fasse l'application.
 */
/**
 * A PARTIR DE QUAND on paie une pile d'appel pour nommer l'appelant.
 *
 * 40 ms : au-dessus, l'appel a deja coute mille fois le prix de la capture ; en dessous, il ne
 * pourrait composer un gel de plusieurs secondes qu'a des centaines d'appels, cas que le cumul
 * par API nomme deja.
 */
const SEUIL_APPELANT_MS = 40

/**
 * MORT PAR MILLE COUPURES — le seuil PAR APPEL ne l'attrape jamais.
 *
 * Mesure du 2026-09-05 (gels.jsonl, gel de 21:05 locales, 1222 ms) : 908 `openSync` de 1,16 ms
 * chacun. Aucun n'atteint `SEUIL_APPELANT_MS`, donc aucune pile n'est prelevee et le gel sort
 * anonyme — alors que c'est la population la PLUS frequente des gels non attribues. Ce qui est
 * anormal ici n'est pas la duree d'UN appel, c'est le CUMUL d'une API dans la fenetre.
 *
 * On preleve donc UNE pile, une seule fois par API et par fenetre, des que son cumul depasse ce
 * seuil : le cout est d'un `new Error().stack` par fenetre figee, pas d'un par appel.
 */
const SEUIL_CUMUL_APPELANT_MS = 200

const cumulFenetre = new Map<
  string,
  { cumulMs: number; appels: number; parAppelant?: Map<string, number> }
>()

/**
 * Ajoute le temps synchrone d'un appel a la fenetre courante, avec l'APPELANT quand on le connait.
 *
 * L'appelant n'est pas une cle de cumul : il est compte a part et seul le plus couteux ressort.
 * Garder toutes les piles ferait exploser la ligne de journal pour une information deja portee par
 * la premiere.
 */
/**
 * Cette API a-t-elle assez COUTE dans la fenetre pour qu'on paie enfin sa pile ?
 *
 * Rend `true` une seule fois par API et par fenetre : des qu'un appelant est connu pour elle, le
 * cumul cesse de reclamer. Sans cette borne, une API tres appelee paierait une pile a chaque appel.
 */
export function cumulReclameUnAppelant(api: string): boolean {
  const courant = cumulFenetre.get(api || 'inconnu')
  if (!courant) return false
  if (courant.parAppelant && courant.parAppelant.size > 0) return false
  return courant.cumulMs >= SEUIL_CUMUL_APPELANT_MS
}

export function cumulerAccesBloquant(api: string, dureeMs: number, appelant?: string): void {
  if (dureeMs <= 0) return
  const cle = api || 'inconnu'
  const courant = cumulFenetre.get(cle) ?? { cumulMs: 0, appels: 0 }
  courant.cumulMs += dureeMs
  courant.appels += 1
  if (appelant) {
    const parAppelant = courant.parAppelant ?? new Map<string, number>()
    parAppelant.set(appelant, (parAppelant.get(appelant) ?? 0) + dureeMs)
    courant.parAppelant = parAppelant
  }
  cumulFenetre.set(cle, courant)
}

/** L'appelant qui porte le plus de temps dans un cumul — `undefined` si aucun n'a ete capture. */
function appelantDominant(parAppelant?: Map<string, number>): string | undefined {
  if (!parAppelant || parAppelant.size === 0) return undefined
  return [...parAppelant].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]
}

/** Rend le cumul de la fenetre et la REMET A ZERO — un cumul lu deux fois accuserait deux fois. */
export function preleverAccesCumules(): AccesCumule[] {
  const entrees: AccesCumule[] = [...cumulFenetre].map(
    ([operation, { cumulMs, appels, parAppelant }]) => {
      const appelant = appelantDominant(parAppelant)
      return {
        operation,
        cumulMs: Math.round(cumulMs),
        appels,
        ...(appelant ? { appelant } : {})
      }
    }
  )
  cumulFenetre.clear()
  return entrees
}

/**
 * VRAI une fois la phase de demarrage close — un jalon de demarrage n'a alors plus rien a etiqueter.
 *
 * Mesure du 2026-09-02 : `ready-to-show` est emis APRES `did-finish-load`, donc APRES
 * `cloreDemarrage()`. Son jalon reposait une etiquette que plus rien ne depilait, et 56 gels
 * s'etalant sur pres de 24 h sont ressortis sous 'demarrage:ready-to-show'.
 */
let demarrageClos = false

/*
 * JALONS DU DEMARRAGE SUR DISQUE (2026-10-22). 39 gels pour 103,8 s depuis le 15/10 sous
 * `demarrage:corps du module terminé, whenReady enregistré`, mais les jalons de `jalonDemarrage`
 * (index.ts, window.ts) ne vivaient que dans `console.log` : rien ne disait, lancement par lancement,
 * ou le temps passait ENTRE deux jalons. Ils passent tous par `marquerOperation('demarrage:…')` :
 * on les garde ici, horodates depuis le lancement du PROCESSUS (`performance.now()`), et on les
 * ecrit en UNE ligne a la cloture — y compris ceux poses avant `demarrerDetecteurDeGel`.
 */
const jalonsDemarrage: Array<{ etape: string; ms: number }> = []

/** Ce que le main declare faire ICI et MAINTENANT — joint au gel pour NOMMER le coupable. */
export function marquerOperation(nom: string): void {
  if (demarrageClos && nom.startsWith('demarrage:')) return
  if (nom.startsWith('demarrage:'))
    jalonsDemarrage.push({
      etape: nom.slice('demarrage:'.length),
      ms: Math.round(performance.now())
    })
  pile.length = 0
  if (nom) pile.push(nom)
}

/** Une ligne par lancement dans `demarrages.jsonl` — asynchrone, best-effort, comme les gels. */
function ecrireJalonsDemarrage(): void {
  if (!dossier || jalonsDemarrage.length === 0) return
  const racine = dossier
  const ligne =
    JSON.stringify({
      ts: new Date().toISOString(),
      pid: process.pid,
      jalons: jalonsDemarrage.splice(0)
    }) + '\n'
  void mkdir(racine, { recursive: true })
    .then(() => appendFile(join(racine, 'demarrages.jsonl'), ligne, 'utf8'))
    .catch(() => {
      /* observabilite best-effort : un journal muet ne doit jamais casser l'application */
    })
}

/** Empile une operation et rend la fonction qui la depile — sur d'usage en `finally`. */
export function ouvrirOperation(nom: string): () => void {
  pile.push(nom || 'inconnu')
  let ferme = false
  return () => {
    if (ferme) return
    ferme = true
    const i = pile.lastIndexOf(nom || 'inconnu')
    if (i >= 0) pile.splice(i, 1)
    dernierFerme = { nom: nom || 'inconnu', a: Date.now() }
  }
}

/** Joue `action` en declarant `nom`, quoi qu'il arrive (succes, jet, rejet). */
/*
 * SEUL LE SEGMENT SYNCHRONE COMPTE — meme regle que pour les canaux IPC ci-dessous, appliquee ici
 * le 2026-08-31. La version precedente refermait l'operation au REGLEMENT de la promesse : une
 * action asynchrone restait donc declaree pendant toute son attente, alors qu'une promesse en
 * attente ne tient AUCUNEMENT la boucle d'evenements. Preuve dans gels.jsonl :
 * `timer:balayage:copiesAbandonnees` est arme toutes les HEURES et porte pourtant 28 gels, dont une
 * rafale de cinq entre 10:47:54 et 10:48:14 — il ramassait les gels causes par un AUTRE code. Un
 * alibi, pas un coupable : et pendant ce temps les vrais blocages (34 a 56 s) tombaient en
 * 'inconnu'. On ne declare donc que ce qui s'execute AVANT le premier await.
 */
export function pendantOperation<T>(nom: string, action: () => T): T {
  const fermer = ouvrirOperation(nom)
  try {
    return action()
  } finally {
    fermer()
  }
}

/**
 * CLOT la phase de demarrage. Mesure du 2026-08-30 : `marquerOperation('demarrage:...')` EMPILE un
 * jalon que rien ne depilait — la pile gardait donc 'demarrage:interface chargee' indefiniment, et
 * 49 des 173 gels du journal ont ete attribues au demarrage alors qu'ils survenaient des HEURES
 * plus tard (rafales de 6 a 10 s a 10h41 sur une app demarree a 7h). L'instrument prouvait le gel
 * sans jamais nommer le coupable. Une phase qui se termine rend la pile au vide.
 */
export function cloreDemarrage(): void {
  pile.length = 0
  const premiereCloture = !demarrageClos
  demarrageClos = true
  if (premiereCloture) ecrireJalonsDemarrage()
}

/** Rend l'operation la plus INTERNE encore ouverte (utile aux tests et au diagnostic). */
export function operationDeclaree(): string {
  return pile.length > 0 ? (pile[pile.length - 1] as string) : 'inconnu'
}

/*
 * UN SEUL PUITS D'ECRITURE. Le battement et les mesures DIRECTES doivent aboutir au meme endroit :
 * deux chemins d'ecriture, c'est un test qui observe l'un pendant que le produit alimente l'autre.
 */
let puits: (gel: Gel) => void = journaliser

/*
 * TOURS DE CHAT EN COURS — la seule identite que le detecteur ne peut pas deviner.
 *
 * Le journal des gels prouvait le blocage sans jamais dire PENDANT QUOI : aucune ligne reelle ne
 * portait de conversation ni de tour. Le controleur de chat, lui, le sait ; il ouvre son tour au
 * debut et le referme dans son `finally`.
 *
 * REGISTRE, et non scalaire — meme lecon que la pile d'operations ci-dessus : plusieurs tours
 * peuvent tourner en parallele (tour de fond, seconde conversation). Un scalaire aurait fait porter
 * le gel par le DERNIER arrive, et son `finally` aurait efface l'identite d'un tour encore vivant.
 * On n'impute donc que lorsqu'UN SEUL tour tourne ; a deux, l'attribution serait une accusation en
 * l'air (meme regle d'alibi que pour `indice`) et la ligne reste muette.
 */
const toursDeChat = new Map<string, { conversationId?: string; turnId?: string }>()

/** Declare un tour de chat et rend la fonction qui le referme — sur d'usage en `finally`. */
export function ouvrirTourDeChat(tour: { conversationId?: string; turnId?: string }): () => void {
  const cle = `${tour.conversationId ?? ''}#${tour.turnId ?? ''}`
  toursDeChat.set(cle, tour)
  let ferme = false
  return () => {
    if (ferme) return
    ferme = true
    toursDeChat.delete(cle)
  }
}

/** Le tour a qui imputer un gel : AUCUN des deux quand deux tours tournent en meme temps. */
function tourImputable(): { conversationId?: string; turnId?: string } | undefined {
  if (toursDeChat.size !== 1) return undefined
  return [...toursDeChat.values()][0]
}

/** Depose un gel dans le journal — expose pour les mesures DIRECTES (segments synchrones). */
export function journaliserGel(gel: Gel): void {
  // UN SEUL point d'enrichissement, celui par lequel passent battement et mesures directes.
  const tour = tourImputable()
  puits({
    ...gel,
    ...(tour?.conversationId ? { conversationId: tour.conversationId } : {}),
    ...(tour?.turnId ? { turnId: tour.turnId } : {})
  })
}

function journaliser(gel: Gel): void {
  if (!dossier) return
  const racine = dossier
  void mkdir(racine, { recursive: true })
    .then(() => appendFile(join(racine, 'gels.jsonl'), JSON.stringify(gel) + '\n', 'utf8'))
    .catch(() => {
      /* observabilite best-effort : un journal muet ne doit jamais casser l'application */
    })
}

/**
 * Demarre le battement. Sans dossier, le detecteur reste INERTE (aucun minuteur arme) — un test ou
 * un demarrage sans espace de donnees ne doit pas payer un timer.
 */
export function demarrerDetecteurDeGel(
  dir: string,
  periodeMs = PERIODE_BATTEMENT_MS,
  ecrire: (gel: Gel) => void = journaliser,
  seuilMs = SEUIL_GEL_MS,
  /**
   * TEMOIN D'ORDONNANCEMENT INJECTABLE — pour rendre un test DETERMINISTE, jamais pour changer
   * le comportement en production (defaut : le vrai temoin, un worker separe).
   *
   * Le temoin repond a « la machine nous a-t-elle desordonnances ? ». Sous forte charge il prend
   * lui-meme du retard, et le detecteur classe alors, a juste titre, `process-prive-de-cpu`. Un
   * test de bout en bout qui exige `entree-sortie-bloquante` depend donc de la charge de la
   * machine : mesure du 2026-09-06, rouge en suite complete, vert isole trois fois de suite. Ce
   * n'est pas le detecteur qui est instable, c'est l'HYPOTHESE d'environnement du test. On l'injecte
   * donc, au lieu de desserrer l'assertion ou d'accepter un test qu'on finirait par ignorer.
   */
  temoinInjecte?: { retardMaxDepuisLaDerniereLecture: () => number; arreter: () => void },
  /**
   * CPU CONSOMME PAR NOTRE PROCESS, INJECTABLE — meme raison, meme usage que le temoin ci-dessus :
   * rendre un test deterministe, jamais changer la production (defaut : `process.cpuUsage`).
   *
   * Elucide le 2026-09-06. Les fichiers de test tournent dans des THREADS DU MEME PROCESS. Un
   * voisin gourmand — ce jour-la, un mock sans condition d'arret qui montait a 4 Go — brule donc du
   * CPU DANS NOTRE PROCESS pendant la fenetre mesuree. `process.cpuUsage()` le compte, a juste
   * titre, et le detecteur classe alors `boucle-tenue` : il a RAISON, notre process brulait bien du
   * CPU. C'est l'hypothese du test — « ce blocage ne brule pas de CPU » — qu'un voisin invalidait.
   *
   * L'injecter pose l'hypothese au lieu de l'esperer. L'assertion, elle, ne bouge pas.
   */
  cpuMsInjecte?: () => number,
  /**
   * NOM DE LA FONCTION QUI TENAIT LE GEL, lu à chaque réveil — injectable comme les deux témoins
   * ci-dessus (défaut : le profileur réel, muet hors processus principal).
   *
   * Le profileur publie ce nom PENDANT le gel ; le détecteur ne le lit qu'après. Un gel déjà nommé
   * par son opération déclarée garde ce nom : le profil ne nomme que « inconnu ».
   */
  lireNomProfil: () => string | undefined = lireNomDuGelProfile
): () => void {
  dossier = dir
  puits = ecrire
  /*
   * POINT D'ANCRAGE GLOBAL — pour que les attentes qui ne passent par AUCUNE API instrumentee
   * puissent quand meme se DECLARER. `instrumenterEntreesSortiesDuMain` ne patche que `node:fs` et
   * `node:child_process` ; une attente `Atomics.wait` (verrou de sequence de trace) leur est
   * invisible, et ressortait donc en `operation:'inconnu'` — le cas des sept plus gros gels du
   * 2026-08-31. Un module bas niveau ne doit pas importer le detecteur (cycle, et la trace ne doit
   * jamais dependre de l'observabilite) : il lit ce point d'ancrage s'il existe, sinon il n'y a
   * simplement pas de nom.
   */
  ;(
    globalThis as { __autowinGel__?: { ouvrirOperation: (nom: string) => () => void } }
  ).__autowinGel__ = { ouvrirOperation }
  /*
   * LA PREMIERE LIGNE EST UN TEMOIN DE VIE, ecrite AVANT tout gel.
   *
   * Sans elle, un journal muet est indecidable (defaut vecu le 2026-09-05) : on ne sait
   * pas si l'application ne gele plus ou si la mesure est morte. Elle est ecrite par le MEME puits
   * que les gels, donc son absence prouve la panne du chemin d'ecriture lui-meme, pas seulement
   * celle du battement.
   */
  ecrire({
    ts: new Date().toISOString(),
    blocageMs: 0,
    operation: 'detecteur:demarre',
    temoin: 'demarrage'
  })
  let precedent = Date.now()
  /*
   * PREUVE PAR LE CPU. Un reveil tardif dit que le temps a passe, pas OU il a passe. On releve donc
   * le CPU consomme par NOTRE process pendant l'intervalle : brule chez nous => la boucle etait
   * tenue par notre code ; pas brule => nous etions desordonnances (machine saturee, veille) et
   * l'operation declaree a cet instant n'est qu'une coincidence.
   */
  let cpuPrecedent = process.cpuUsage()
  const temoin = temoinInjecte ?? demarrerTemoin(periodeMs)
  /*
   * PROFIL CPU PENDANT LES GELS LONGS (`profil-pendant-gel.ts`) : ce qui nomme les gels de pur
   * calcul, que ce battement classe `inconnu`. Seulement sur le thread PRINCIPAL : le profileur
   * observe toujours le principal du processus (`connectToMainThread`). Lancé depuis un worker
   * — les tests Vitest tournent dans des workers —, il profilerait un autre thread que celui dont ce
   * détecteur mesure le battement.
   */
  const arreterProfil = isMainThread ? demarrerProfilPendantGel(dir) : undefined
  minuteur = setInterval(() => {
    const maintenant = Date.now()
    const delta = process.cpuUsage(cpuPrecedent)
    cpuPrecedent = process.cpuUsage()
    const cpuMs = cpuMsInjecte ? cpuMsInjecte() : (delta.user + delta.system) / 1000
    const { blocageMs, cause } = classerGel(
      maintenant - precedent,
      cpuMs,
      periodeMs,
      seuilMs,
      temoin?.retardMaxDepuisLaDerniereLecture()
    )
    const debutFenetre = precedent
    precedent = maintenant
    // PRELEVE A CHAQUE REVEIL, gel ou pas : un cumul qui traine d'une fenetre a l'autre attribuerait
    // a un gel des appels qui l'ont precede — l'erreur d'alibi, deja payee sur `indice`.
    const cumules = preleverAccesCumules()
    // LU A CHAQUE REVEIL, comme les cumuls : un nom publié pendant un gel ne sert qu'à CE gel.
    const nomDuProfil = lireNomProfil()
    if (blocageMs > 0) {
      const operationBrute = operationDeclaree()
      /*
       * L'indice n'est servi QUE faute de mieux, et QUE si l'operation s'est refermee dans la
       * fenetre figee : hors de cette fenetre, c'est un alibi, pas un suspect.
       */
      const indice =
        operationBrute === 'inconnu' && dernierFerme && dernierFerme.a >= debutFenetre
          ? dernierFerme.nom
          : undefined
      const accumulation = nommerAccumulation(cumules, blocageMs)
      /*
       * ET LE NOM DE L'OPERATION AVEC LUI — meme raison, meme source, meme prudence.
       *
       * Mesure du 2026-09-12 : depuis le 2026-09-09, 61 gels sortent en `operation:'inconnu'` pour
       * 275 s de fenetre figee, pic a 53 594 ms — la plus grosse famille et la seule anonyme, alors
       * que `accumulation[0].operation` porte deja « execFileSync git config », « appendFileSync »
       * ou « openSync ». `PerfLagPanel` groupant par `operation`, le poste le plus cher etait le
       * seul illisible de la vue. Le champ `indice` et l'appelant continuent de se lire sur
       * l'operation DECLAREE (`operationBrute`) : eux disent « faute de mieux », pas « au lieu de ».
       */
      const operationSansProfil = nommerOperationDuGel(operationBrute, accumulation)
      /*
       * LE PROFIL NOMME LE GEL FAUTE DE MIEUX — seulement quand rien n'est déclaré ni mesuré.
       * Même prudence que pour l'indice : un gel déjà nommé par une mesure ne reçoit pas un second
       * nom venu d'une pile.
       * fix-ok: cause mesurée — nommerOperationDuGel ne lisait jamais le profil, donc les 10 gels
       * profilés du 06/11 sortaient « inconnu » dans gels.jsonl (10:57:00.222Z et suivants).
       */
      const operation =
        operationSansProfil === 'inconnu' && nomDuProfil
          ? `profil: ${nomDuProfil}`
          : operationSansProfil
      /*
       * L'APPELANT REMONTE AU PREMIER PLAN QUAND RIEN N'EST DECLARE.
       *
       * Mesure du 2026-09-05 (gels.jsonl, 1036 lignes) : 363 gels sortent en `operation:'inconnu'`
       * pour 1392 s de fenetre figee, et AUCUN ne porte de champ `appelant` — alors que 134
       * d'entre eux en transportent deja un, enfoui dans `accumulation[].appelant`. Le detecteur
       * connaissait donc l'origine et ne la disait pas : chaque diagnostic repartait en fouille du
       * depot. On promeut l'appelant du contributeur le PLUS COUTEUX (accumulation est deja triee
       * par cumul decroissant) au premier plan, et SEULEMENT faute d'operation declaree — sur un
       * gel deja nomme, ce serait une seconde accusation sans preuve.
       */
      const appelant =
        operationBrute === 'inconnu'
          ? accumulation?.find((contributeur) => contributeur.appelant)?.appelant
          : undefined
      ecrire({
        ts: new Date(maintenant).toISOString(),
        blocageMs,
        operation,
        cause,
        ...(indice ? { indice } : {}),
        ...(appelant ? { appelant } : {}),
        ...(accumulation ? { accumulation } : {})
      })
    }
  }, periodeMs)
  minuteur.unref?.()
  return () => {
    if (minuteur) clearInterval(minuteur)
    minuteur = undefined
    temoin?.arreter()
    arreterProfil?.()
    puits = journaliser
  }
}

/*
 * TEMOIN ORDONNANCE — ce qui permet enfin de distinguer « la machine ne nous donne pas de CPU » de
 * « NOTRE thread principal est coince dans un appel bloquant ».
 *
 * Mesure (2026-08-30) : cinq gels de 11,7 a 14,9 s, espaces d'environ une minute, tous
 * classes `process-prive-de-cpu` — donc « pas notre code ». Or une lecture SYNCHRONE sur le partage
 * reseau //serveur produit exactement cette signature : la boucle est tenue par nous, sans bruler un
 * cycle. Le CPU seul ne peut pas trancher. Un second thread, lui, le peut : s'il bat A L'HEURE
 * pendant que le main est en retard, l'ordonnanceur nous servait bien — le main etait bloque.
 *
 * La mesure transite par un SharedArrayBuffer et non par `postMessage` : un message devrait passer
 * par la boucle d'evenements du main, precisement celle qui est figee. La memoire partagee se lit
 * sans elle.
 */
const CASE_RETARD_MAX = 0

function demarrerTemoin(
  periodeMs: number
): { retardMaxDepuisLaDerniereLecture: () => number; arreter: () => void } | undefined {
  try {
    const tampon = new SharedArrayBuffer(4)
    const vue = new Int32Array(tampon)
    const worker = new Worker(
      `const { workerData } = require('worker_threads')
const vue = new Int32Array(workerData.tampon)
let precedent = Date.now()
setInterval(() => {
  const maintenant = Date.now()
  const retard = maintenant - precedent - workerData.periodeMs
  precedent = maintenant
  if (retard > 0 && retard > Atomics.load(vue, 0)) Atomics.store(vue, 0, retard)
}, workerData.periodeMs)`,
      { eval: true, workerData: { tampon, periodeMs } }
    )
    // Un instrument d'observabilite ne doit JAMAIS retenir l'application ouverte.
    worker.unref()
    worker.on('error', () => {
      /* best-effort : sans temoin, le classement retombe sur l'heuristique CPU seule */
    })
    return {
      retardMaxDepuisLaDerniereLecture: () => Atomics.exchange(vue, CASE_RETARD_MAX, 0),
      arreter: () => void worker.terminate()
    }
  } catch {
    /* SharedArrayBuffer ou worker indisponible : on garde le classement historique. */
    return undefined
  }
}

export interface RapportGels extends ResumeGels {
  /** FAUX quand aucun journal n'existe : la vue le DIT au lieu d'afficher un zero rassurant. */
  disponible: boolean
  source: string
}

/**
 * Lecture SEULE du journal, bornee aux derniers gels : un gel d'il y a trois semaines ne decrit rien.
 * `lignes` absent = aucun journal, a ne pas confondre avec un journal vide.
 */
export function lireDerniersGels(
  dir: string,
  derniers = 200
): { source: string; lignes?: string[] } {
  const source = join(dir, 'gels.jsonl')
  if (!existsSync(source)) return { source }
  const lignes = readFileSync(source, 'utf8').split(/\r?\n/).filter(Boolean)
  return { source, lignes: derniers > 0 ? lignes.slice(-derniers) : lignes }
}

export function lireGels(dir: string, derniers = 200): RapportGels {
  const { source, lignes } = lireDerniersGels(dir, derniers)
  return { ...resumerGels(lignes ?? []), disponible: lignes !== undefined, source }
}

/**
 * Fait DECLARER son canal a chaque handler IPC, en une seule couture.
 *
 * Les 149 \`ipcMain.handle\` du main sont la porte d'entree de tout ce que le renderer demande. Les
 * instrumenter un par un serait 149 occasions d'en oublier un ; on enrobe donc l'enregistrement
 * lui-meme. Le handler d'origine est appele tel quel : aucune valeur, aucun rejet n'est modifie.
 */
export function instrumenterCanauxIpc(ipc: {
  handle: (canal: string, ecouteur: (...a: never[]) => unknown) => void
}): void {
  const original = ipc.handle.bind(ipc)
  ipc.handle = (canal: string, ecouteur: (...a: never[]) => unknown): void =>
    original(canal, (...args: never[]) => {
      /*
       * SEUL LE SEGMENT SYNCHRONE COMPTE — mesure du 2026-08-28.
       *
       * Un gel est, par definition, la boucle d'evenements TENUE : une promesse en attente ne tient
       * rien. La premiere version refermait l'operation au REGLEMENT de la promesse ; un handler
       * async lent (`os:models:quotas`, qui attend un `fetch` reseau) restait donc declare pendant
       * toute son attente et ramassait le nom de blocages causes par un AUTRE code. Il est ressorti
       * treize fois en tete du journal — un alibi, pas un coupable ; la lecture disque qu'on lui
       * imputait a ete chronometree a 30 ms.
       *
       * On ne declare donc que ce qui s'execute AVANT le premier await : le seul segment qui puisse
       * reellement figer la fenetre.
       */
      const fermer = ouvrirOperation(`ipc:${canal}`)
      const depart = Date.now()
      try {
        return ecouteur(...args)
      } finally {
        fermer()
        /*
         * MESURE DIRECTE, plutot qu'attribution par coincidence.
         *
         * Le battement dit QUE la boucle a ete tenue ; il designe l'operation ouverte a cet
         * instant, ce qui reste une CORRELATION. Ici on chronometre le segment synchrone lui-meme :
         * s'il depasse le seuil, c'est une PREUVE que ce canal a tenu la boucle pendant ce temps —
         * le suffixe `(sync)` distingue cette mesure directe de l'attribution du battement.
         */
        const dureeMs = Date.now() - depart
        if (dureeMs >= SEUIL_GEL_MS) {
          journaliserGel({
            ts: new Date().toISOString(),
            blocageMs: dureeMs,
            operation: `ipc:${canal} (sync)`,
            // Chronometrage DIRECT du segment synchrone : imputable par construction, sans
            // dependre de l'heuristique CPU (un blocage d'entree-sortie ne brule pas de CPU).
            cause: 'boucle-tenue'
          })
        }
      }
    })
}

/**
 * INSTRUMENTE des appels SYNCHRONES d'entree-sortie sur un hote (module `fs`, `child_process`…).
 *
 * Le temoin ordonnance a prouve (gel de 22 652 ms) que nos gels sont des
 * `entree-sortie-bloquante` : la boucle est tenue par NOTRE code sans bruler de CPU. L'heuristique
 * ne peut pas aller plus loin ; seule une mesure DIRECTE du segment synchrone peut nommer l'appel.
 * On enrobe donc chaque fonction visee : au-dela du seuil, on journalise `io:<reseau|disque>:<api>
 * <chemin condense>` avec la cause prouvee par construction. La valeur et les jets d'origine
 * passent intacts, et `defaire()` restaure les fonctions d'origine (aucune fuite entre tests).
 */
export function instrumenterAccesBloquants<H extends Record<string, unknown>>(
  hote: H,
  fonctions: readonly (keyof H & string)[],
  seuilMs = SEUIL_GEL_MS,
  ecrire: (gel: Gel) => void = journaliserGel
): () => void {
  const originales = new Map<string, unknown>()
  for (const nom of fonctions) {
    const originale = hote[nom]
    if (typeof originale !== 'function') continue
    originales.set(nom, originale)
    const fn = originale as (...a: unknown[]) => unknown
    const instrumentee = function instrumentee(this: unknown, ...args: unknown[]): unknown {
      const depart = Date.now()
      try {
        return fn.apply(this, args)
      } finally {
        const dureeMs = Date.now() - depart
        /*
         * LA PILE NE SE PAIE QUE SUR UN APPEL DEJA LENT.
         *
         * `new Error().stack` coute quelques dizaines de microsecondes : impensable sur les
         * centaines de milliers d'acces d'une session, negligeable sur un appel qui vient de tenir
         * la boucle plus de `SEUIL_APPELANT_MS`. C'est exactement la population qui compose les
         * gels par mille coupures — la seule qui restait anonyme.
         */
        const cle = cleDeCumul(nom, args)
        const appelantDeCetAppel =
          dureeMs >= SEUIL_APPELANT_MS || cumulReclameUnAppelant(cle)
            ? appelantApplicatif(new Error('acces').stack)
            : undefined
        cumulerAccesBloquant(cle, dureeMs, appelantDeCetAppel)
        if (dureeMs >= seuilMs) {
          /*
           * QUI a lance cet appel — capture SEULEMENT ici, jamais sur le chemin normal.
           * Sans elle, un gel dit `execFileSync git rev-parse` x60 sans dire d'ou il part, et
           * chaque diagnostic recommence par une fouille du depot (mesure du 2026-09-03).
           */
          const appelant = appelantDeCetAppel ?? appelantApplicatif(new Error('gel').stack)
          ecrire({
            ts: new Date().toISOString(),
            blocageMs: dureeMs,
            operation: nommerAccesBloquant(nom, args[0]),
            cause: 'entree-sortie-bloquante',
            ...(appelant ? { appelant } : {})
          })
        }
      }
    }
    /*
     * L'ENROBAGE REND LA MEME SURFACE D'API — mesure du 2026-08-31.
     *
     * `fs.realpathSync` porte une SOUS-FONCTION `realpathSync.native`. Un enrobage nu ne la
     * transporte pas : des l'appel de `instrumenterEntreesSortiesDuMain` au demarrage, les dix
     * sites `realpathSync.native(...)` du main tombaient sur « node_fs.realpathSync.native is not a
     * function » — `os:semanticTimeline` mort, telemetrie annoncee indisponible a l'utilisateur.
     * OBSERVER UN APPEL NE DOIT JAMAIS AMPUTER SA SURFACE : on recopie ses proprietes propres, hors
     * identite de fonction (`length`, `name`, `prototype`, que l'enrobage porte deja).
     *
     * La sous-fonction ainsi transportee reste l'ORIGINALE : elle n'est pas chronometree, donc un
     * blocage sur `realpathSync.native` reste invisible au journal. Limite assumee ici — mieux vaut
     * un angle mort d'observabilite qu'une API cassee.
     */
    for (const cle of Object.getOwnPropertyNames(fn)) {
      if (cle === 'length' || cle === 'name' || cle === 'prototype') continue
      const descripteur = Object.getOwnPropertyDescriptor(fn, cle)
      if (descripteur) Object.defineProperty(instrumentee, cle, descripteur)
    }
    ;(hote as Record<string, unknown>)[nom] = instrumentee
  }
  return () => {
    for (const [nom, originale] of originales) (hote as Record<string, unknown>)[nom] = originale
  }
}

/** Tient le verrou de lancement pendant chaque commande synchrone (voir `verrou-de-lancement.ts`). */
function protegerLancementsSynchrones(hote: Record<string, unknown>): () => void {
  installerVerrouDeLancement()
  const originales = ['execSync', 'execFileSync', 'spawnSync'].map(
    (nom) => [nom, hote[nom] as (...a: unknown[]) => unknown] as const
  )
  for (const [nom, originale] of originales) {
    hote[nom] = (...args: unknown[]) => sousVerrouDeLancement(() => originale(...args))
  }
  return () => {
    for (const [nom, originale] of originales) hote[nom] = originale
  }
}

/**
 * Cable l'instrumentation sur les entrees-sorties SYNCHRONES reellement utilisees par le main.
 *
 * On patche les OBJETS de module (`node:fs`, `node:child_process`) : c'est par eux que passent les
 * appels du bundle, et cela evite d'instrumenter 149 sites d'appel un par un — la meme couture
 * unique que pour les canaux IPC. `defaire()` restaure tout.
 */
export function instrumenterEntreesSortiesDuMain(
  seuilMs = SEUIL_GEL_MS,
  ecrire: (gel: Gel) => void = journaliserGel
): () => void {
  /*
   * APPLIQUER LES CARTES DE SOURCES AUX PILES CAPTUREES.
   *
   * Le build emet les `.map` (cible `main` de electron.vite.config.ts). CET APPEL NE TRADUIT PAS
   * LES PILES DU BUNDLE, contrairement a ce que ce commentaire affirmait depuis le 2026-09-12 : la
   * doc Node le dit, « Only source maps in JavaScript files that are loaded after source maps has
   * been enabled will be parsed and loaded », et `index.js` comme ses morceaux statiques sont deja
   * charges quand on arrive ici. Mesure du 2026-10-22 : aucune des 11 887 lignes de
   * `gels.jsonl` ne porte un chemin `src/`. La traduction se fait donc APRES coup, par
   * `scripts/gels-classement.mjs`, avec les cartes que chaque build archive
   * (`scripts/gels-cartes-archive.mjs`). L'appel reste pour un code charge plus tard.
   */
  process.setSourceMapsEnabled?.(true)
  const requiert = createRequire(import.meta.url)
  const defaires: Array<() => void> = []
  const cibles: Array<[string, readonly string[]]> = [
    [
      'node:fs',
      [
        'readFileSync',
        'writeFileSync',
        'appendFileSync',
        'readdirSync',
        'statSync',
        'lstatSync',
        'existsSync',
        'copyFileSync',
        'renameSync',
        'rmSync',
        'mkdirSync',
        'realpathSync',
        /*
         * ANGLE MORT COMBLE le 2026-08-31. Les deux plus gros gels du journal (32 751 ms et
         * 33 137 ms, 09:55 et 09:57 locales) sont sortis en 'inconnu' AVEC la cause
         * 'entree-sortie-bloquante' — donc le temoin n'etait PAS en retard : la machine allait
         * bien, c'est NOTRE boucle qui etait tenue par une entree-sortie. Aucun des appels
         * instrumentes ne les a signales, la liste ne couvrait donc pas le chemin coupable.
         * Les descripteurs bruts et les operations d'entree ci-dessous ferment ce trou.
         */
        'openSync',
        'fstatSync',
        'readSync',
        'writeSync',
        'closeSync',
        'writevSync',
        'accessSync',
        'unlinkSync',
        'rmdirSync',
        'readlinkSync',
        'opendirSync',
        'cpSync',
        'utimesSync',
        'truncateSync'
      ]
    ],
    ['node:child_process', ['execSync', 'execFileSync', 'spawnSync']]
  ]
  // Posé AVANT la mesure, donc enrobé par elle : l'attente du verrou compte dans le gel relevé.
  defaires.push(
    protegerLancementsSynchrones(requiert('node:child_process') as Record<string, unknown>)
  )
  for (const [module, fonctions] of cibles) {
    try {
      const hote = requiert(module) as Record<string, unknown>
      defaires.push(instrumenterAccesBloquants(hote, fonctions, seuilMs, ecrire))
    } catch {
      /* observabilite best-effort : un module absent ne doit jamais casser le demarrage */
    }
  }
  /*
   * LA CREATION DE PROCESSUS — angle mort comble le 2026-10-10.
   *
   * 982 gels sur 1 234 sortis en `inconnu` en un jour : 264 processus `git` crees par photo du
   * depot tenaient la boucle 4,6 s, et aucun appel ci-dessus ne les voyait — `execFile` est
   * asynchrone, la CREATION du processus ne l'est pas. Toutes les creations (spawn, execFile, exec)
   * passent par `ChildProcess.prototype.spawn` : une seule couture, sur le PROTOTYPE, ce qui ne
   * touche ni `execFile` ni son `util.promisify.custom`. Chaque appel reste sous le seuil ; c'est
   * leur CUMUL (`spawn git diff` x264) qui nomme le gel.
   */
  try {
    const { ChildProcess } = requiert('node:child_process') as typeof import('node:child_process')
    defaires.push(
      instrumenterAccesBloquants(
        ChildProcess.prototype as unknown as Record<string, unknown>,
        ['spawn'],
        seuilMs,
        ecrire
      )
    )
  } catch {
    /* observabilite best-effort, comme ci-dessus */
  }
  return () => {
    for (const defaire of defaires.reverse()) defaire()
  }
}
