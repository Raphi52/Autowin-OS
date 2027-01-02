import { existsSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ConversationFileTrace } from '../activity/conversation-file-trace-spool'
import { appliquerLeTour, ouvrirCopieDeBase, type CopieDeBase } from '../git/comparaison-a-la-base'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { texteReserve } from '../git/controle-de-separation'
import { titreDeCommitAuto } from '../git/titre-de-commit'
import { lireLangueReglee } from '../profil/langue-reglage'
import type { Langue } from '../../shared/langue'
import { SUITE_NOUVEL_ESSAI, type ObstaclesDeLEnvoi } from '../../shared/echec-publication'
import {
  controlerAvantPublication,
  etatDuTravail,
  reprisesDePublication,
  type PreuvesDePublication,
  type TravailEnAttente
} from '../verify/controles-de-publication'
import { etapesDeLEnvoi } from '../verify/passages-de-controle'
import { projetsTouches, type TypageAvantPublication } from '../verify/typage-avant-publication'
import {
  autoCloseBranch,
  autoCloseRun,
  defaultGitRunner,
  parsePorcelainPaths,
  type AutoCloseReport,
  type GitRunner,
  type PrOpener,
  type RetenirUnEnvoi,
  type VerificationAvantPublication
} from '../runs/run-autoclose'
import {
  arbreDeLaCopie,
  garderLeTravailDuFil,
  ligneDePorte,
  type PublicationDUneCopie,
  type ResultatGarder
} from '../orchestration/garder-un-essai'
import { entrerLeTravailDeLaCopie, type ControleDeFusion } from '../copies/copie-de-tache'
import { dossierDeCopieDeTache, racineDesCopiesDeTaches } from '../copies/chemins-de-copies'
import { lireLaBaseDuFil, refDeDemandeFinie } from '../git/photo-du-code'
import { recalerLaBaseSurLaCopie, type RecalageDeLaBase } from '../git/copie-du-fil-a-jour'
import { memeCheminSurDisque } from '../fichiers/meme-chemin'
import { laisseAuSuivant } from './relais-entre-tours'
import {
  NON_COMMITE_DANS_LE_PARTAGE,
  SUITE_QUAND_LA_PORTE_RETENTE_SEULE
} from './reparation-du-refus'

/**
 * ENCHAÎNEMENT AUTO DU CHAT.
 *
 * Choix de l'utilisateur (2026-09-26) : « aussi le travail du chat : à la fin de chaque tour
 * qui a modifié des fichiers, commit de ces fichiers-là puis push ». Avant, l'interrupteur ne se
 * déclenchait qu'à la fin d'une tâche d'agent (`os.ts`, `closeGreenRun`). Mesuré du 24/09 20:13 au
 * 26/09 13:50 : 64 commits sur main, 1 seul publié tout seul, les 63 autres poussés à la main.
 *
 * LE DOSSIER EST PARTAGÉ PAR PLUSIEURS FILS, et le journal des fichiers attribue aussi à un tour ce
 * qu'un autre fil a écrit pendant qu'il tournait (mesuré le 2026-09-26 : `ChatComposer.tsx`, écrit
 * Attribué aussi par la comparaison avant/après). Un fichier n'est
 * donc publié que s'il est PROUVÉ au fil :
 *  1. par ses LIGNES : chaque ligne ajoutée de son diff a été écrite par un outil d'édition du fil ;
 *  2. à défaut, il était propre au début du tour ET le TOUR l'a nommé dans une commande shell
 *     d'écriture (`prettier --write`, `cat >>`, `sed -i`… — trace `nommeParCommande`) ET aucun
 *     autre fil ne l'a nommé ni réclamé par lignes pendant le tour. Qu'un autre fil l'ait seulement
 *     VU changer (sa comparaison avant/après, sans lignes), ou ait un tour en cours, n'y change rien.
 *     Mesuré le 2026-10-13 : d7af3730 (test reformaté par `prettier --write`) et dd0c3d6a
 *     (test complété par `cat >> … <<'EOF'`) ont publié le code sans son test, écarté
 *     parce que, puis, l'avaient vu changer pendant leur propre tour.
 *  3. à défaut (édition en ligne de commande non nommée, suppression, renommage) : il était propre
 *     au début du tour ET aucun autre fil ne l'a touché depuis ET aucun autre fil n'a de tour EN
 *     COURS dans le dépôt. Un tour en cours n'a encore rien écrit au journal : `agent-pilot.ts` n'y
 *     trace les éditions du modèle qu'à la FIN de son appel. Mesuré le 2026-09-30 (5fb0730d,
 *     bb8e6c0c) : un fil écrit ses fichiers pendant les tours, ses traces arrivent à
 *     10:51:52, après les deux publications (10:32:31, 10:49:54) — qui ont donc commité
 *     son travail.
 * Le reste est LAISSÉ en attente et nommé dans le rapport, avec le nombre de lignes que le fil ne
 * réclame pas (les réécrire avec l'outil d'édition suffit à le publier). Un faux négatif laisse un
 * fichier non publié, visible dans le panneau ; un faux positif pousserait le travail d'un autre fil
 * sans lui.
 */

/** Travail propre au chat. `subagent` en est exclu : une tâche d'agent publie elle-même son travail. */
const SOURCES_DU_CHAT: ReadonlySet<ConversationFileTrace['source']> = new Set([
  'chat_tool',
  'edit_file',
  'file_command'
])

/** Au-delà, un fichier non suivi n'est pas relu pour la preuve par lignes (binaire, export…). */
const TAILLE_MAX_PREUVE = 2 * 1024 * 1024

export interface ControlesDuTour {
  /** Pourquoi rien ne part vers le distant, relu avant chaque geste. */
  refusDePublication?: () => string | undefined
  /**
   * Pourquoi rien n'entre dans la branche locale. La porte d'une copie n'envoie rien : seul ce refus la
   * ferme, un « sans push » ne retient pas le travail. Absent = `refusDePublication`.
   */
  refusLocal?: () => string | undefined
  reprise?: TravailEnAttente
  attendre?: (travail: TravailEnAttente) => void
  /** L'état laissé par la dernière demande finie avant ce tour (`noterLaDemandeFinie`), à faire entrer seul s'il est refusé. */
  demandeFinie?: string
  /** Un tour plus récent du même fil va-t-il refaire cette entrée ? Relu quand la copie a changé ; absent = non. */
  tourPlusRecent?: () => boolean
  /**
   * Parmi ces fichiers, ceux qu'un autre fil a écrits pendant ce tour, lus dans les gestes en direct
   * (`SuiviDesGestes.ecritsParUnAutre`). Le journal des fichiers ne le dit pas encore : un fil n'y écrit qu'à la
   * FIN de son appel au modèle. Chemins relatifs au dépôt ; absent = le journal seul décide.
   */
  ecritsParUnAutreFil?: (depot: string, chemins: readonly string[]) => Promise<readonly string[]>
  /** Où noter la durée des contrôles et retrouver un vert déjà obtenu ; absent = ni l'un ni l'autre. */
  journalDesPassages?: string
  /**
   * Rejoue les tests des fichiers que le tour va publier, AVANT le commit, dans `racine` : une copie
   * propre de CE QUI PART (dernier commit + ces seuls fichiers), jamais l'arbre partagé — voir
   * `verifierCeQuiPart`. Mesuré le 2026-10-01 : `b6d2a3fc` a été poussé sans aucun test
   * et a laissé main rouge 20 h. Sans preuve, le travail reste local.
   */
  verifierAvantPublication?: (
    racine: string,
    fichiers: readonly string[]
  ) => Promise<VerificationAvantPublication>
  /** Copie propre du dernier commit où les tests se rejouent (défaut : `ouvrirCopieDeBase`). */
  ouvrirCopie?: (repo: string) => Promise<CopieDeBase>
  /**
   * Type ce qui PART (copie propre du dernier commit + fichiers du tour), AVANT les tests. Vécu le
   * 2026-10-15 (`9d6bb850`) : un fichier publié sans son appelant, écarté, a cassé la
   * compilation de main ; les tests, rejoués dans l'arbre partagé où l'appelant était encore là,
   * étaient verts. Obligatoire pour les projets concernés (voir `typage-avant-publication.ts`).
   */
  typerAvantPublication?: (
    repo: string,
    fichiers: readonly string[],
    ouvrirCopie?: (repo: string) => Promise<CopieDeBase>,
    appliquer?: typeof appliquerLeTour
  ) => Promise<TypageAvantPublication>
}

export interface ChatTurnStart {
  /** Instant de départ du tour : toute trace d'un autre fil ultérieure est du travail concurrent. */
  startedAt: number
  /** Racine du dépôt git du tour ; absente = pas de dépôt lisible, donc rien à publier. */
  repo?: string
  /** Chemins (relatifs au dépôt) déjà modifiés au départ du tour. */
  dirty: string[]
}

type Exclusion = NonNullable<AutoCloseReport['exclus']>[number]

/** Au-delà, le panneau n'en nommerait pas plus utilement : le rapport donne le total. */
const ERREURS_DE_TYPAGE_NOMMEES = 10

function cle(path: string): string {
  const normalized = resolve(path).replaceAll('\\', '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function absoluDeTrace(racine: string, path: string): string {
  return resolve(
    racine,
    path
      .trim()
      .replaceAll('\\', '/')
      .replace(/^\.\/+/, '')
  )
}

/**
 * Chemin RÉEL d'un dossier : git rend la forme longue (`prenom.nom`), un dossier temporaire
 * Windows peut arriver en nom court (`PRENOM~1.NOM`). Sans cette résolution, le même fichier aurait
 * deux clés et le tour ne reconnaîtrait pas le sien.
 */
async function cheminsReels(dossiers: Iterable<string>): Promise<Map<string, string>> {
  const reels = new Map<string, string>()
  for (const dossier of new Set(dossiers))
    reels.set(dossier, await realpath(dossier).catch(() => dossier))
  return reels
}

function dansLeDepot(repo: string, absolu: string): boolean {
  const rel = relative(repo, absolu)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

function contient(parent: string, enfant: string): boolean {
  const rel = relative(parent, enfant)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * Le dossier d'un tour peut écrire dans le dépôt : il est le dépôt, en est un sous-dossier, ou le
 * contient. OU il n'est dans AUCUN dépôt git : un fil rangé dans le dossier personnel n'a pas de
 * projet à lui, ni de copie, et écrit par le terminal là où sa demande le mène. Ses écritures ne sont
 * au journal d'aucun fil ; non compté, un fil voisin qui les a vues changer les publiait en son nom.
 * SAUF s'il appartient à un AUTRE arbre de travail rangé sous le dépôt : la copie d'un fil
 * vit sous `.autowin-data`, ignoré par git, mais git et le tour y travaillent dans la copie, dont le
 * travail n'entre dans le dépôt que par la porte. Comptée comme le dépôt, la copie dont un tour
 * tourne faisait mettre de côté (`autre-fil-en-cours`) le travail des fils restés dans le dépôt.
 * fix-ok: cause mesurée — `relative(dépôt, <dépôt>/.autowin-data/…/essai__…)` ne sort pas du dépôt, donc
 * `partageLeDepot` rendait vrai pour une copie liée (rouge : `partage.ts` exclu `autre-fil-en-cours`).
 */
export function partageLeDepot(repo: string, dossier: string): boolean {
  if (contient(dossier, repo)) return true
  if (!contient(repo, dossier)) return !dansUnDepotGit(dossier)
  // Un `.git` entre le dossier et le dépôt (fichier d'une copie liée, dossier d'un dépôt imbriqué)
  // est l'endroit où git s'arrête de remonter : en dessous, ce n'est plus l'arbre du dépôt.
  for (
    let courant = resolve(dossier);
    relative(repo, courant) && dirname(courant) !== courant;
    courant = dirname(courant)
  )
    if (existsSync(join(courant, '.git'))) return false
  return true
}

/**
 * La photo est ATTENDUE avant que le tour parte (~65 ms mesurées sur D:\AutoWinOS). Un git bloqué
 * (dossier réseau, verrou) ne doit jamais retenir la réponse : passé ce délai, le tour part sans
 * photo, donc sans publication.
 */
const DELAI_MAX_PHOTO_MS = 5_000

/** Photo prise AVANT le tour : ce qui était déjà modifié n'appartient pas au tour. */
export async function photographierDebutDeTour(
  workspaceRoot: string,
  runGit?: GitRunner,
  now: number = Date.now(),
  delaiMaxMs: number = DELAI_MAX_PHOTO_MS
): Promise<ChatTurnStart> {
  const sansPhoto: ChatTurnStart = { startedAt: now, dirty: [] }
  // Un dossier vide ferait tourner git dans le dossier courant du processus : jamais celui du tour.
  if (!workspaceRoot.trim()) return sansPhoto
  const photo = async (): Promise<ChatTurnStart> => {
    const git = runGit ?? (await defaultGitRunner())
    const repo = (await git(['rev-parse', '--show-toplevel'], workspaceRoot)).trim()
    if (!repo) return sansPhoto
    const dirty = parsePorcelainPaths(await git(['status', '--porcelain=v1', '-z', '-uall'], repo))
    return { startedAt: now, repo, dirty }
  }
  let minuteur: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      photo(),
      new Promise<ChatTurnStart>((resolveDelai) => {
        minuteur = setTimeout(() => resolveDelai(sansPhoto), delaiMaxMs)
      })
    ])
  } catch {
    // Sans photo fiable, on ne saurait pas ce qui préexistait : aucun dépôt, donc aucune publication.
    return sansPhoto
  } finally {
    if (minuteur) clearTimeout(minuteur)
  }
}

/** Lignes non vides ajoutées par rapport à HEAD (fichier suivi) ou contenu entier (non suivi). */
async function lignesAjoutees(repo: string, gitPath: string, runGit: GitRunner): Promise<string[]> {
  const diff = await runGit(
    ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', 'HEAD', '--', gitPath],
    repo
  )
  if (!diff.trim()) {
    const absolu = resolve(repo, gitPath)
    const info = await stat(absolu).catch(() => undefined)
    if (!info?.isFile() || info.size > TAILLE_MAX_PREUVE) return []
    return (await readFile(absolu, 'utf8')).split(/\r?\n/).filter((line) => line.trim())
  }
  const ajoutees: string[] = []
  let dansUnBloc = false
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) dansUnBloc = false
    else if (line.startsWith('@@')) dansUnBloc = true
    else if (dansUnBloc && line.startsWith('+') && line.slice(1).trim())
      ajoutees.push(line.slice(1))
  }
  return ajoutees
}

/**
 * Lignes ajoutées que le fil ne réclame pas. `0` : fichier PROUVÉ par ses lignes. `undefined` :
 * aucune preuve possible (aucune ligne ajoutée, diff illisible) — la règle de repli décide.
 * Le compte est rendu au rapport : mesuré le 2026-09-29, un fichier est resté écarté tour après
 * tour pour 2 lignes sur 146 écrites hors outil d'édition, sans que rien dise ce qui manquait.
 */
async function lignesNonReclamees(
  repo: string,
  gitPath: string,
  revendiquees: ReadonlySet<string> | undefined,
  runGit: GitRunner
): Promise<number | undefined> {
  try {
    const ajoutees = await lignesAjoutees(repo, gitPath, runGit)
    if (ajoutees.length === 0) return undefined
    return ajoutees.filter((line) => !revendiquees?.has(exactLineFingerprint(line))).length
  } catch {
    return undefined
  }
}

const FICHIER_DE_CODE = /\.[cm]?[jt]sx?$/i
const IMPORT_RELATIF =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/gm

/** Fichiers du dépôt qu'un fichier de code importe par un chemin relatif, résolus comme Node/Vite. */
async function importsLocaux(repo: string, gitPath: string): Promise<string[]> {
  if (!FICHIER_DE_CODE.test(gitPath)) return []
  const absolu = resolve(repo, gitPath)
  const source = await readFile(absolu, 'utf8').catch(() => '')
  const cibles = new Set<string>()
  for (const [, , specificateur] of source.matchAll(IMPORT_RELATIF)) {
    const base = resolve(dirname(absolu), specificateur)
    const sansJs = base.replace(/\.[cm]?js$/i, '')
    const candidats = [
      base,
      ...['.ts', '.tsx'].map((ext) => sansJs + ext),
      ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'].map((ext) => base + ext),
      ...['index.ts', 'index.tsx', 'index.js'].map((nom) => join(base, nom))
    ]
    for (const candidat of candidats) {
      if (!(await stat(candidat).catch(() => undefined))?.isFile()) continue
      cibles.add(relative(repo, candidat).split(sep).join('/'))
      break
    }
  }
  return [...cibles]
}

/**
 * Ce qu'un fichier de code atteint par ses imports relatifs : ses imports DIRECTS, puis, en
 * profondeur, ceux des fichiers qu'il importe (`indirects`). Chaque fichier n'est lu qu'une fois par
 * publication (`dejaLus`) ; un chemin qui sort du dépôt n'est pas suivi.
 */
async function importsAtteints(
  repo: string,
  gitPath: string,
  dejaLus: Map<string, string[]>
): Promise<{ directs: string[]; indirects: string[] }> {
  const lire = async (chemin: string): Promise<string[]> => {
    const connus = dejaLus.get(chemin)
    if (connus) return connus
    const cibles = (await importsLocaux(repo, chemin)).filter((cible) => !cible.startsWith('../'))
    dejaLus.set(chemin, cibles)
    return cibles
  }
  const directs = await lire(gitPath)
  const vus = new Set([gitPath, ...directs])
  const indirects: string[] = []
  const aSuivre = [...directs]
  for (let k = 0; k < aSuivre.length; k++) {
    for (const cible of await lire(aSuivre[k])) {
      if (vus.has(cible)) continue
      vus.add(cible)
      indirects.push(cible)
      aSuivre.push(cible)
    }
  }
  return { directs, indirects }
}

/**
 * `type(zone): phrase (conv-N)` depuis ce que le tour a FAIT (`titre-de-commit.ts`). `dossier` donne les
 * profils d'entreprise du poste : un « ✅ Fait » qui cite un fichier d'`entreprise/` ne devient pas le titre,
 * sinon le contrôle de séparation refuse le commit et le travail du tour n'entre pas.
 */
export function messageDeCommit(
  conversationId: string,
  request: string,
  compteRendu: string | undefined,
  fichiers: readonly string[],
  langueDuCompteRendu: Langue,
  dossier?: string
): string {
  return titreDeCommitAuto({
    id: conversationId,
    demande: request,
    compteRendu,
    langueDuCompteRendu,
    fichiers,
    repli: 'travail du chat',
    ...(dossier ? { estReserve: texteReserve(dossier) } : {})
  })
}

/**
 * Le titre d'une entrée que la passe horaire refait seule : ni demande ni compte rendu, le titre se tire des fichiers
 * entrés, et la ligne de porte est celle de la porte de fin de tour.
 */
export function titreDeLaReprise(tache: string, fichiers: readonly string[]): string {
  return `${messageDeCommit(tache, '', undefined, fichiers, lireLangueReglee()).trim()}\n\n${ligneDePorte(tache)}`
}

/**
 * LA COPIE QUE LE FIL A QUITTÉE PASSE AUSSI LA PORTE. Un fil passé de sa copie à un autre dossier (bascule par
 * chemin cité, autre projet) garde sa copie notée, et sa session connaît encore son chemin : il peut continuer d'y
 * écrire. `publierTourDeChat` ne publie que le dossier DU TOUR ; sans ce passage, ce travail restait hors du dépôt,
 * car le ménage horaire ne refait que les entrées déjà refusées (`menageDesCopiesDeTaches`).
 * Vécu le 20/11/2026 : conv-2020, sorti de sa copie d'un dépôt de l'utilisateur pour corriger Autowin, y a écrit
 * une fonctionnalité entière ; la fin de tour n'a commité qu'Autowin (85e47c405), et une mise en ligne faite
 * depuis la copie d'un autre fil l'a fait disparaître de la version publiée.
 *
 * Même porte que celle d'un tour fait dans la copie (`passerLaPorte`) : rien sans écart depuis la base du fil, un
 * refus garde la copie et le dit. Un tour qui travaillait DANS sa copie n'est pas repassé ici.
 */
export async function publierLaCopieQuitteeDuFil(
  input: ControlesDuTour & {
    conversationId: string
    turnId: string
    request: string
    compteRendu?: string
    langueDuCompteRendu?: Langue
    debut: ChatTurnStart
    /** La copie notée sur le fil (`copieDuFil.chemin`) ; absente = rien à faire. */
    copie: string | undefined
    runGit?: GitRunner
    porte: { depot: string; publication: PublicationDUneCopie; dossierDeDonnees?: string }
  }
): Promise<AutoCloseReport | undefined> {
  const { copie, debut, porte } = input
  const local = pourLaPorte(input)
  const refus = local.refusDePublication?.()
  if (refus) return rapportDeRefus(input, refus)
  if (!copie || !existsSync(copie)) return undefined
  if (input.reprise && input.reprise.copie !== copie) return undefined
  if (debut.repo) {
    const reels = await cheminsReels([copie, debut.repo])
    if (memeCheminSurDisque(reels.get(copie) ?? copie, reels.get(debut.repo) ?? debut.repo))
      return undefined
  }
  const runGit = input.runGit ?? (await defaultGitRunner())
  if (!(await estUneCopieDetacheeDuDepot(copie, porte.depot, runGit))) return undefined
  const recalage = await recalerLaBaseSurLaCopie({
    copie,
    conversationId: input.conversationId,
    depot: porte.depot,
    runGit
  })
  return avecLaRaisonDuRecalage(await passerLaPorte(local, copie, porte, runGit), recalage)
}

/** Les mêmes contrôles, jugés par le refus de l'entrée locale : celui de la porte, qui n'envoie rien. */
function pourLaPorte<T extends ControlesDuTour>(input: T): T {
  return input.refusLocal ? { ...input, refusDePublication: input.refusLocal } : input
}

/** Les fichiers que la copie d'un fil porte depuis sa base ; `undefined` si cette base est inconnue. */
async function ecartDeLaCopieDuFil(
  copie: string,
  conversationId: string,
  runGit: GitRunner
): Promise<{ arbre: string; fichiers: string[] } | undefined> {
  const base = await lireLaBaseDuFil({ dossier: copie, conversationId, runGit })
  if (!base) return undefined
  const arbre = await arbreDeLaCopie(copie, runGit)
  return { arbre, fichiers: await fichiersDifferents(base, arbre, copie, runGit) }
}

async function fichiersDifferents(
  de: string,
  vers: string,
  dossier: string,
  runGit: GitRunner
): Promise<string[]> {
  return (await runGit(['diff', '--name-only', '--no-renames', '-z', de, vers], dossier))
    .split('\0')
    .filter(Boolean)
}

/**
 * Le travail de cette copie est-il encore à faire entrer ? La base du fil n'avance qu'au passage de la porte :
 * un agent qui commite et pousse lui-même laisse un écart avec elle alors que tout est arrivé. Un fichier que
 * main, ou son distant, porte déjà à l'identique n'attend donc plus rien.
 */
async function laCopieRetientDuTravail(
  copie: string,
  depot: string | undefined,
  conversationId: string,
  runGit: GitRunner
): Promise<boolean> {
  const ecart = await ecartDeLaCopieDuFil(copie, conversationId, runGit)
  if (!ecart) return true
  let restants = ecart.fichiers
  for (const arrivee of depot ? ['HEAD', '@{upstream}'] : []) {
    if (!restants.length) return false
    // Sans distant suivi, `@{upstream}` n'existe pas : main seul répond.
    const commit = await runGit(['rev-parse', '--verify', '-q', arrivee], depot!).catch(() => '')
    if (!commit.trim()) continue
    const differents = new Set(await fichiersDifferents(commit.trim(), ecart.arbre, copie, runGit))
    restants = restants.filter((chemin) => differents.has(chemin))
  }
  return restants.length > 0
}

/**
 * Un `.git` (dossier, ou fichier d'une copie liée) dans le dossier du chemin ou au-dessus : sans lui, git ne
 * peut ni commiter ni envoyer ce fichier. Lu sur le disque, sans appeler git.
 */
function dansUnDepotGit(chemin: string): boolean {
  for (let courant = resolve(chemin); ; courant = dirname(courant)) {
    if (existsSync(join(courant, '.git'))) return true
    if (dirname(courant) === courant) return false
  }
}

/**
 * Ce tour laisse-t-il quelque chose à publier : un écart dans la copie du fil, ou un de ses fichiers non
 * commité dans `repo` ? Lecture seule. Dans le doute (git muet, base inconnue), la réponse est oui : un
 * refus de trop se lit, un travail retenu sans un mot se perd. Un fichier hors de tout dépôt git n'est pas
 * un doute : rien ne peut le publier.
 */
export async function leTourLaisseDuTravail(input: {
  conversationId: string
  /** Absent : tous les tours du fil comptent. */
  turnId?: string
  repo?: string
  copie?: string
  /** Le dépôt d'où la copie du fil est tirée : ce que sa branche porte déjà n'est plus à publier. */
  depot?: string
  traces: readonly ConversationFileTrace[]
  runGit?: GitRunner
}): Promise<boolean> {
  const { copie, repo } = input
  try {
    const runGit = input.runGit ?? (await defaultGitRunner())
    if (
      copie &&
      existsSync(copie) &&
      (await laCopieRetientDuTravail(copie, input.depot, input.conversationId, runGit))
    )
      return true
    const duTour = input.traces.filter(
      (trace) =>
        trace.conversationId === input.conversationId &&
        (input.turnId === undefined || trace.turnId === input.turnId) &&
        SOURCES_DU_CHAT.has(trace.source) &&
        trace.workspaceRoot?.trim()
    )
    if (duTour.length === 0) return false
    // fix-ok: cause mesurée (conv-254, 21/12/2026) — dans un dossier sans dépôt, `git status` échouait, le
    // « dans le doute, oui » ci-dessous répondait oui, et chaque tour annonçait « ⛔ Envoi refusé ».
    const versionnes = duTour.filter((trace) =>
      trace.paths.some((chemin) => dansUnDepotGit(absoluDeTrace(trace.workspaceRoot, chemin)))
    )
    if (versionnes.length === 0) return false
    const dossier = repo ?? versionnes[0].workspaceRoot
    const reels = await cheminsReels([dossier, ...duTour.map((trace) => trace.workspaceRoot)])
    const reel = (chemin: string): string => reels.get(chemin) ?? chemin
    const sales = new Set(
      parsePorcelainPaths(await runGit(['status', '--porcelain=v1', '-z', '-uall'], dossier)).map(
        (chemin) => cle(resolve(reel(dossier), chemin))
      )
    )
    return duTour.some((trace) =>
      trace.paths.some((chemin) => sales.has(cle(absoluDeTrace(reel(trace.workspaceRoot), chemin))))
    )
  } catch {
    return true
  }
}

/**
 * Publie les fichiers PROUVÉS d'un tour de chat terminé : commit de ces seuls fichiers, puis push
 * sur la branche courante ; si le dépôt refuse, branche dédiée + PR (même règle que les tâches
 * d'agent). Rend `undefined` quand le tour n'a laissé aucun fichier en attente : le dernier rapport
 * affiché reste alors celui d'avant, au lieu d'un « aucun changement » à chaque question.
 */
export async function publierTourDeChat(
  input: ControlesDuTour & {
    conversationId: string
    turnId: string
    /** Demande de l'utilisateur : repli du message de commit quand le tour n'a pas dit ce qu'il a fait. */
    request: string
    /** Texte final du tour : son bloc « ✅ Fait » donne le titre du commit. */
    compteRendu?: string
    /**
     * Langue de `compteRendu` ; absent = celle réglée dans Settings · Interface, qui est celle de la
     * réponse. Une réponse en anglais n'est pas recopiée dans le titre.
     */
    langueDuCompteRendu?: Langue
    debut: ChatTurnStart
    traces: readonly ConversationFileTrace[]
    /**
     * Dossiers de travail des tours d'AUTRES fils encore en cours, relevés AVANT de lire `traces` :
     * un tour fini avant ce relevé a déjà tout écrit au journal, un tour encore en cours n'y a peut-être
     * rien écrit. Absent = aucun.
     */
    autresToursEnCours?: readonly string[]
    runGit?: GitRunner
    openPr?: PrOpener
    /**
     * LA PORTE VERS MAIN d'un fil qui travaille dans SA copie (`garderLeTravailDuFil`) : `depot` est le
     * dépôt DU FIL (celui où sa copie a été ouverte, noté sur le fil), que `publication` fait avancer. Un tour
     * dont le dossier est une copie détachée de ce dépôt passe par elle, et par elle seule. Absent = publication
     * d'avant pour tous les dossiers.
     */
    porte?: { depot: string; publication: PublicationDUneCopie; dossierDeDonnees?: string }
    /** Un commit local d'un autre fil, interdit d'envoi, que ce travail emporterait en partant. */
    retenir?: RetenirUnEnvoi
  }
): Promise<AutoCloseReport | undefined> {
  const { conversationId, turnId, debut } = input
  const local = pourLaPorte(input)
  const ferme = local.refusDePublication?.()
  if (ferme) return rapportDeRefus(input, ferme)
  if (!debut.repo) return undefined
  if (input.reprise?.copie && input.reprise.copie !== debut.repo) return undefined
  const runGit = input.runGit ?? (await defaultGitRunner())
  if (input.porte) {
    // Le dépôt de la porte est celui DU FIL (sa copie notée, `porte.depot`), jamais le premier `worktree` lu dans la
    // copie : une copie liée nomme le dépôt principal, pas le projet qui l'a ouverte.
    // fix-ok: lu dans la copie, le premier worktree est le dépôt principal : le travail d'un projet lié partirait sur sa branche.
    if (await estUneCopieDetacheeDuDepot(debut.repo, input.porte.depot, runGit)) {
      // Une copie que l'agent a posée sur main (réparation d'un refus) : la base la suit avant la porte.
      const recalage = await recalerLaBaseSurLaCopie({
        copie: debut.repo,
        conversationId,
        depot: input.porte.depot,
        runGit
      })
      return avecLaRaisonDuRecalage(
        await passerLaPorte(local, debut.repo, input.porte, runGit),
        recalage
      )
    }
  }
  // Dans le dossier partagé, commiter et envoyer ne font qu'un : l'interdiction d'envoyer retient tout.
  const refus = input.refusDePublication?.()
  if (refus)
    return (await leTourLaisseDuTravail({ ...input, repo: debut.repo, copie: undefined, runGit }))
      ? rapportDeRefus(input, refus)
      : undefined
  const autresToursEnCours = (input.autresToursEnCours ?? []).filter((dossier) => dossier.trim())
  const racines = await cheminsReels([
    debut.repo,
    ...autresToursEnCours,
    ...input.traces
      .map((trace) => trace.workspaceRoot)
      .filter((root): root is string => typeof root === 'string' && Boolean(root.trim()))
  ])
  const repo = racines.get(debut.repo) ?? debut.repo
  const autreFilEnCours = autresToursEnCours.some((dossier) =>
    partageLeDepot(repo, racines.get(dossier) ?? dossier)
  )

  const duTour = new Set<string>()
  /** Tracés par CE fil, à ce tour ou à un précédent : son travail, publié ou encore en attente. */
  const duFil = new Set<string>()
  const revendiquees = new Map<string, Set<string>>()
  const concurrents = new Set<string>()
  /** Pour chaque fichier touché par un autre fil pendant le tour : QUELS fils. */
  const filsConcurrents = new Map<string, Set<string>>()
  /** Nommés par une commande shell d'écriture de CE tour. */
  const nommesParLeTour = new Set<string>()
  /**
   * Écrits par un autre fil pendant le tour : nommés par sa commande, réclamés par ses lignes, ou
   * tracés par une autre source que le chat. Le reste de ses traces (sa comparaison avant/après,
   * sans lignes) dit seulement qu'il a VU le fichier changer.
   */
  const ecritsParUnAutreFil = new Set<string>()
  /** Écrits par CE tour : commande nommée, lignes réclamées, ou source autre que la comparaison. */
  const ecritsParLeTour = new Set<string>()
  /** Tracés par ce fil à un AUTRE tour : son travail peut y attendre encore, sous l'écriture d'un voisin. */
  const vusHorsDuTour = new Set<string>()
  /** Passages (empreinte avant → après) que CE tour a seulement VUS, par sa comparaison avant/après. */
  const vusParLeTour = new Map<string, Array<[string | null | undefined, string | undefined]>>()
  /** Passages (empreinte avant → après) tracés par les AUTRES fils pendant le tour, avec leur fil. */
  const passagesDesAutres = new Map<
    string,
    Array<{ fil: string; avant: string | null; apres: string }>
  >()
  /** Pour chaque fichier, les autres fils qui l'ont ÉCRIT pendant le tour. */
  const auteursAutres = new Map<string, Set<string>>()
  for (const trace of input.traces) {
    if (typeof trace.workspaceRoot !== 'string' || !trace.workspaceRoot.trim()) continue
    const racine = racines.get(trace.workspaceRoot) ?? trace.workspaceRoot
    const autreFil = trace.conversationId !== conversationId
    const pendantLeTour = Date.parse(trace.timestamp) >= debut.startedAt
    // Ni la trace d'un autre fil d'avant le tour, ni celle de ce fil hors chat ne comptent ici.
    if (autreFil ? !pendantLeTour : !SOURCES_DU_CHAT.has(trace.source)) continue
    /*
     * Valeurs par chemin rangées UNE fois par trace, la première d'une clé gagnant comme le
     * `Object.entries(...).find(...)` d'avant. Chercher chaque chemin parmi tous ceux de la trace
     * coûtait chemins² : six gels de 31 à 58 s de la fenêtre le 06/11/2026, à chaque fin de tour,
     * sur un lot de 2 344 chemins. Garde : `chat-turn-publication.sans-gel.test.ts`.
     */
    const parChemin = <T>(valeurs: Record<string, T> | undefined): Map<string, T> => {
      const index = new Map<string, T>()
      for (const [candidate, valeur] of Object.entries(valeurs ?? {})) {
        const key = cle(absoluDeTrace(racine, candidate))
        if (!index.has(key)) index.set(key, valeur)
      }
      return index
    }
    const lignesParChemin = parChemin(trace.pathLineFingerprints)
    const avantParChemin = parChemin(trace.pathBaseFingerprints)
    const apresParChemin = parChemin(trace.pathFingerprints)
    for (const path of trace.paths) {
      const absolu = absoluDeTrace(racine, path)
      if (!dansLeDepot(repo, absolu)) continue
      const key = cle(absolu)
      const lignes = lignesParChemin.get(key)
      const ecrit = Boolean(
        trace.nommeParCommande || lignes?.length || trace.source !== 'chat_tool'
      )
      const avant = avantParChemin.get(key)
      const apres = apresParChemin.get(key)
      if (autreFil) {
        concurrents.add(key)
        filsConcurrents.set(key, (filsConcurrents.get(key) ?? new Set()).add(trace.conversationId))
        if (ecrit) {
          ecritsParUnAutreFil.add(key)
          auteursAutres.set(key, (auteursAutres.get(key) ?? new Set()).add(trace.conversationId))
        }
        if (avant !== undefined && apres !== undefined)
          passagesDesAutres.set(key, [
            ...(passagesDesAutres.get(key) ?? []),
            { fil: trace.conversationId, avant, apres }
          ])
        continue
      }
      duFil.add(key)
      if (trace.turnId === turnId) {
        duTour.add(key)
        if (trace.nommeParCommande) nommesParLeTour.add(key)
        if (ecrit) ecritsParLeTour.add(key)
        else vusParLeTour.set(key, [...(vusParLeTour.get(key) ?? []), [avant, apres]])
      } else vusHorsDuTour.add(key)
      if (lignes?.length) {
        const set = revendiquees.get(key) ?? new Set<string>()
        for (const line of lignes) set.add(line)
        revendiquees.set(key, set)
      }
    }
  }
  if (duTour.size === 0) return undefined

  /**
   * Les fils qui ont ÉCRIT ce fichier pendant le tour ont-ils tracé, marche après marche, tout le
   * chemin de `avant` à `apres` ? Un fil qui l'a seulement vu changer n'explique rien : le passage
   * vu peut être celui de ce tour.
   */
  const expliqueParLesAutres = (
    key: string,
    avant: string | null | undefined,
    apres: string | undefined
  ): boolean => {
    const auteurs = auteursAutres.get(key)
    if (!auteurs || avant === undefined || apres === undefined) return false
    const passages = new Map<string | null, Set<string>>()
    for (const passage of passagesDesAutres.get(key) ?? []) {
      if (!auteurs.has(passage.fil)) continue
      passages.set(passage.avant, (passages.get(passage.avant) ?? new Set()).add(passage.apres))
    }
    const vus = new Set<string | null>([avant])
    const aVisiter: Array<string | null> = [avant]
    while (aVisiter.length > 0) {
      for (const suivant of passages.get(aVisiter.pop() ?? null) ?? []) {
        if (suivant === apres) return true
        if (!vus.has(suivant)) {
          vus.add(suivant)
          aVisiter.push(suivant)
        }
      }
    }
    return false
  }
  /*
   * L'AUTEUR EST ENCORE EN COURS (25/12/2026) : il n'a rien au journal. Cinq fichiers écrits par un fil, vus
   * changer par un autre, ont mis en échec le lot de ce dernier, pourtant déjà publié.
   */
  const ecritsEnDirect = new Set<string>()
  /*
   * SEULEMENT VU CHANGER, ET L'AUTEUR EST CONNU (2026-11-05). Le fil n'avait fait que
   * lire ; pendant son appel, un fil a publié sa part de `git-apres-fil.ts` (commande nommée,
   * empreinte du diff 83a7a601 → bcb7dcce). La comparaison avant/après a vu ce même
   * passage, le fichier est entré dans SES « laissés en attente », et un `/git` est parti dans un fil
   * qui n'avait rien écrit. Un fichier que le tour n'a pas écrit, qu'un autre fil a ÉCRIT pendant le
   * tour, et dont chaque passage vu est tracé de bout en bout par les autres fils n'est donc pas à ce
   * tour : ni publié, ni laissé en attente à son nom. Un passage que personne d'autre n'explique, ou
   * une comparaison sans empreinte, garde la règle d'avant (en attente, l'auteur reste à trouver).
   */
  const seulementVuChangerParUnAutreFil = (key: string): boolean => {
    if (ecritsParLeTour.has(key)) return false
    if (ecritsEnDirect.has(key)) return true
    if (!ecritsParUnAutreFil.has(key)) return false
    const vus = vusParLeTour.get(key) ?? []
    return vus.length > 0 && vus.every(([avant, apres]) => expliqueParLesAutres(key, avant, apres))
  }

  let enAttente: string[]
  let changesDuDepot: string[] = []
  try {
    changesDuDepot = parsePorcelainPaths(
      await runGit(['status', '--porcelain=v1', '-z', '-uall'], repo)
    )
    const seulementVus = changesDuDepot.filter((gitPath) => {
      const key = cle(resolve(repo, gitPath))
      return duTour.has(key) && !ecritsParLeTour.has(key) && !vusHorsDuTour.has(key)
    })
    if (seulementVus.length)
      for (const chemin of (await input.ecritsParUnAutreFil?.(repo, seulementVus)) ?? [])
        ecritsEnDirect.add(cle(resolve(repo, chemin)))
    enAttente = changesDuDepot.filter((gitPath) => {
      const key = cle(resolve(repo, gitPath))
      return duTour.has(key) && !seulementVuChangerParUnAutreFil(key)
    })
  } catch (error) {
    return rapport(input, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error)
    })
  }
  // Tout est déjà commité (le tour l'a fait lui-même) : rien à publier au nom du tour.
  if (enAttente.length === 0) return undefined

  const salesAuDepart = new Set(debut.dirty.map((gitPath) => cle(resolve(repo, gitPath))))
  const publier: string[] = []
  const exclus: Exclusion[] = []
  for (const gitPath of enAttente) {
    const key = cle(resolve(repo, gitPath))
    const nonReclamees = await lignesNonReclamees(repo, gitPath, revendiquees.get(key), runGit)
    const detail = nonReclamees ? { lignesNonReclamees: nonReclamees } : {}
    if (nonReclamees === 0) publier.push(gitPath)
    else if (salesAuDepart.has(key))
      exclus.push({ path: gitPath, motif: 'modifie-avant-le-tour', ...detail })
    else if (nommesParLeTour.has(key) && !ecritsParUnAutreFil.has(key)) publier.push(gitPath)
    else if (concurrents.has(key))
      exclus.push({
        path: gitPath,
        motif: 'touche-par-un-autre-fil',
        // Le fil qui tient le fichier, nommé : c'est lui qu'il faut finir ou commiter.
        fils: [...(filsConcurrents.get(key) ?? [])].sort(),
        ...detail
      })
    else if (autreFilEnCours) exclus.push({ path: gitPath, motif: 'autre-fil-en-cours', ...detail })
    else publier.push(gitPath)
  }
  /*
   * UN FICHIER PUBLIÉ N'IMPORTE AUCUN FICHIER LOCAL RESTÉ HORS DU COMMIT. Vécu le 2026-10-01
   * (a7602f5c) : `commands.ts` partait, `src/shared/heredocs.ts` qu'il importe restait non suivi —
   * main ne compilait plus. Point fixe : écarter un fichier peut laisser dehors ce qu'un autre importe.
   *
   * NI, PAR UN INTERMÉDIAIRE, LE TRAVAIL DU FIL RESTÉ EN ATTENTE. Vécu le 2026-10-19 (
   * ba71a03e) : `ChatView.cadrage-hypotheses.test.tsx` est parti seul ; `ChatView.tsx`, qu'il
   * vérifie, était le travail du même fil, écarté (« modifie-avant-le-tour »), et le test ne
   * l'atteint que par `ChatView.harness.tsx`, propre. main a reçu un test rouge sans son code.
   * Au-delà des imports directs, seul le travail DU FIL retient : un fichier sale d'un AUTRE fil,
   * quelque part sous une grande vue, retiendrait presque tout test de cette vue, et ferait revenir
   * le code publié sans son test (d7af3730, dd0c3d6a).
   */
  const dehors = new Set(changesDuDepot.map((gitPath) => cle(resolve(repo, gitPath))))
  const importsDejaLus = new Map<string, string[]>()
  for (let ecarte = true; ecarte;) {
    ecarte = false
    const partants = new Set(publier.map((gitPath) => cle(resolve(repo, gitPath))))
    const resteDehors = (cible: string): boolean => {
      const key = cle(resolve(repo, cible))
      return dehors.has(key) && !partants.has(key)
    }
    // Aucun travail du fil en attente : les imports directs suffisent, rien à lire en profondeur.
    const filEnAttente = [...duFil].some((key) => dehors.has(key) && !partants.has(key))
    for (const gitPath of [...publier]) {
      const { directs, indirects } = filEnAttente
        ? await importsAtteints(repo, gitPath, importsDejaLus)
        : { directs: await importsLocaux(repo, gitPath), indirects: [] }
      const manquants = [
        ...directs.filter(resteDehors),
        ...indirects.filter((cible) => resteDehors(cible) && duFil.has(cle(resolve(repo, cible))))
      ]
      if (!manquants.length) continue
      publier.splice(publier.indexOf(gitPath), 1)
      exclus.push({ path: gitPath, motif: 'import-hors-commit', importsHorsCommit: manquants })
      ecarte = true
    }
  }
  // GARDE-FOU : `autoCloseRun` sans chemins publierait TOUT l'arbre (`add -A`).
  if (publier.length === 0)
    return rapport(input, { status: 'skipped', reason: 'unattributed' }, exclus)
  try {
    return await publierFichiersAttribues(input, repo, publier, exclus, runGit)
  } catch (error) {
    return rapport(input, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

async function publierFichiersAttribues(
  input: Parameters<typeof publierTourDeChat>[0],
  repo: string,
  publier: string[],
  exclus: Exclusion[],
  runGit: GitRunner
): Promise<AutoCloseReport> {
  const { conversationId, turnId } = input
  let juge = await etatDuTravail(repo, publier, runGit)
  let controle = await verifierLeTravail(input, repo, publier, juge.contenu, runGit, exclus)
  if (controle.blocage) return controle.blocage
  let actuel = await etatDuTravail(repo, publier, runGit)
  // Les contrôles durent des minutes : un autre fil a pu commiter. Le même travail est rejugé sur la
  // nouvelle tête, une fois.
  if (actuel.contenu === juge.contenu && actuel.tete !== juge.tete) {
    juge = actuel
    controle = await verifierLeTravail(input, repo, publier, juge.contenu, runGit, exclus)
    if (controle.blocage) return controle.blocage
    actuel = await etatDuTravail(repo, publier, runGit)
  }
  if (actuel.contenu !== juge.contenu || actuel.tete !== juge.tete)
    return rapportDeRefus(input, TRAVAIL_MODIFIE)
  const retrait = input.refusDePublication?.()
  if (retrait) return rapportDeRefus(input, retrait)
  const { typage, verification } = controle
  const project = await autoCloseRun({
    repo,
    branch: brancheDuTour(conversationId, turnId),
    message: messageDeCommit(
      conversationId,
      input.request,
      input.compteRendu,
      publier,
      input.langueDuCompteRendu ?? lireLangueReglee(),
      repo
    ),
    paths: publier,
    runGit,
    direct: true,
    retenir: input.retenir,
    refusDePublication: input.refusDePublication,
    ...(input.openPr ? { openPr: input.openPr } : {})
  })
  return rapport(input, project, exclus, verification, typage)
}

/**
 * LES TESTS JUGENT CE QUI PART, COMME LE TYPAGE : une copie propre du dernier commit, avec les seuls
 * fichiers publiés posés dessus (mêmes `ouvrirCopieDeBase` et `appliquerLeTour` que
 * `typerCeQuiPart`).
 *
 * Vécu le 2026-10-22 : `973b70e2` a publié un test de style sans le
 * CSS qu'il lit, et `b86a144e` du code sans son test. Les fichiers restés dehors avaient
 * aussi été modifiés par d'autres fils. Rejoués dans l'arbre partagé, où ces fichiers étaient encore
 * là, les tests étaient verts. Même défaut déjà vu le 2026-10-15 (`b0c4c099`).
 *
 * Sans copie propre, le travail reste local jusqu'à une nouvelle vérification.
 */
export async function verifierCeQuiPart(
  repo: string,
  fichiers: readonly string[],
  verifier: (racine: string, fichiers: readonly string[]) => Promise<VerificationAvantPublication>,
  ouvrirCopie: (repo: string) => Promise<CopieDeBase> = ouvrirCopieDeBase,
  /** Pose les fichiers sur la copie ; rien à poser quand `ouvrirCopie` les y a déjà mis. */
  appliquer: (repo: string, copie: string, fichiers: readonly string[]) => void = appliquerLeTour
): Promise<VerificationAvantPublication> {
  const message = (erreur: unknown): string =>
    erreur instanceof Error ? erreur.message : String(erreur)
  let copie: CopieDeBase
  try {
    copie = await ouvrirCopie(repo)
    reprisesDePublication.disponible(repo, 'copie')
  } catch (erreur) {
    return {
      statut: 'non-verifie',
      copieIndisponible: true,
      raison: `copie propre du dernier commit impossible : ${message(erreur)}`
    }
  }
  try {
    try {
      appliquer(repo, copie.chemin, fichiers)
    } catch (erreur) {
      return {
        statut: 'non-verifie',
        raison: `fichiers du tour non posés sur la copie propre : ${message(erreur)}`
      }
    }
    return await verifier(copie.chemin, fichiers)
  } finally {
    await copie.fermer()
  }
}

/** Les deux modes d'entrée de copie contrôlent le même arbre que celui destiné à la branche.
 * La copie temporaire garde HEAD comme référence pour la comparaison des erreurs. */
export function controleDeLaFusion(
  input: TourAControler,
  copie: string,
  depot: string,
  git: GitRunner
): {
  controler: ControleDeFusion
  readonly blocage?: AutoCloseReport
} {
  let blocage: AutoCloseReport | undefined
  const controler: ControleDeFusion = async (arbre, fichiers, source, dejaVert) => {
    const ouvrir = async (): Promise<CopieDeBase> => {
      const temporaire = await (input.ouvrirCopie ?? ouvrirCopieDeBase)(depot)
      try {
        await git(['read-tree', '-m', '-u', 'HEAD', arbre], temporaire.chemin)
        return temporaire
      } catch (e) {
        await temporaire.fermer()
        throw e
      }
    }
    // `source` est le contenu de la copie ; `arbre`, sa fusion, change dès qu'un autre fil entre.
    const empreinte = JSON.stringify([copie, source])
    blocage = dejaVert
      ? refusAvantControle(input, depot, empreinte)
      : (
          await verifierLeTravail(
            input,
            depot,
            fichiers,
            empreinte,
            git,
            [],
            ouvrir,
            () => undefined,
            copie,
            async () => arbre
          )
        ).blocage
    const refus = input.refusDePublication?.()
    if (refus) blocage = rapportDeRefus(input, refus)
    if (!blocage) return undefined
    return blocage.project.status === 'skipped'
      ? (blocage.project.detail ?? blocage.project.reason)
      : 'Contrôle impossible.'
  }
  return {
    controler,
    get blocage() {
      return blocage
    }
  }
}

const TRAVAIL_MODIFIE = 'le contenu ou la base a changé depuis le contrôle'

type TourAControler = ControlesDuTour & { conversationId: string; turnId: string }

/** Ce qui refuse un travail avant tout contrôle : une interdiction, ou une reprise dont le contenu a changé. */
function refusAvantControle(
  input: TourAControler,
  repo: string,
  empreinte: string
): AutoCloseReport | undefined {
  const refus = input.refusDePublication?.()
  if (refus) return rapportDeRefus(input, refus)
  if (input.reprise && (input.reprise.repo !== repo || input.reprise.empreinte !== empreinte))
    return rapportDeRefus(input, TRAVAIL_MODIFIE)
  return undefined
}

async function verifierLeTravail(
  input: TourAControler,
  repo: string,
  fichiers: string[],
  empreinte: string,
  git: GitRunner,
  exclus: Exclusion[] = [],
  ouvrirCopie = input.ouvrirCopie,
  appliquer?: typeof appliquerLeTour,
  copie?: string,
  /** Identifie exactement ce qui part ; défaut : les fichiers du tour tels qu'ils sont dans `repo`. */
  contenu?: () => Promise<string>
): Promise<Partial<PreuvesDePublication> & { blocage?: AutoCloseReport }> {
  const blocage = refusAvantControle(input, repo, empreinte)
  if (blocage) return { blocage }
  const preuves = await controlerAvantPublication(
    repo,
    fichiers,
    async () =>
      input.typerAvantPublication
        ? input.typerAvantPublication(repo, fichiers, ouvrirCopie, appliquer)
        : projetsTouches(fichiers).length
          ? undefined
          : { statut: 'sans-objet' },
    async () =>
      input.verifierAvantPublication
        ? verifierCeQuiPart(repo, fichiers, input.verifierAvantPublication, ouvrirCopie, appliquer)
        : undefined,
    input.journalDesPassages
      ? etapesDeLEnvoi({
          journal: input.journalDesPassages,
          fil: input.conversationId,
          depot: repo,
          contenu: contenu ?? (async () => (await etatDuTravail(repo, fichiers, git)).contenu),
          fichiers,
          git
        })
      : undefined
  )
  if (!preuves.refus) return preuves
  const { typage, verification, manque } = preuves
  const attendre = manque && !input.reprise ? input.attendre : undefined
  if (manque) attendre?.({ repo, empreinte, controle: manque, copie })
  const reason =
    typage.statut === 'echec'
      ? 'typage-rouge'
      : verification?.statut === 'echec'
        ? 'tests-rouges'
        : 'controle-indisponible'
  const rouges = fichiers.flatMap<Exclusion>((path) => {
    if (typage.statut === 'echec')
      return [
        {
          path,
          motif: 'typage-rouge',
          erreursDeTypage: typage.erreurs.slice(0, ERREURS_DE_TYPAGE_NOMMEES)
        }
      ]
    if (verification?.statut === 'echec')
      return [{ path, motif: 'tests-rouges', testsEnEchec: verification.testsEnEchec }]
    return []
  })
  const detail =
    typage.statut === 'echec'
      ? (typage.erreurs.length === 1
          ? '1 erreur de typage nouvelle'
          : typage.erreurs.length + ' erreurs de typage nouvelles') +
        ' (' +
        typage.commande +
        ')'
      : verification?.statut === 'echec'
        ? verification.detail
        : preuves.refus + (attendre ? SUITE_NOUVEL_ESSAI : '')
  const obstacles: ObstaclesDeLEnvoi | undefined =
    typage.statut === 'echec'
      ? { erreursDeTypage: typage.erreurs.slice(0, ERREURS_DE_TYPAGE_NOMMEES) }
      : verification?.statut === 'echec' && verification.testsEnEchec.length
        ? { testsEnEchec: verification.testsEnEchec }
        : undefined
  return {
    blocage: rapport(
      input,
      { status: 'skipped', reason, detail, ...(obstacles ? { obstacles } : {}) },
      [...exclus, ...rouges],
      verification,
      typage
    )
  }
}

function brancheDuTour(conversationId: string, turnId: string): string {
  return autoCloseBranch(`${conversationId}-${turnId.slice(0, 8)}`)
}

export function rapportDeRefus(
  input: { conversationId: string; turnId: string },
  detail: string
): AutoCloseReport {
  return rapport(input, { status: 'skipped', reason: 'publication-interdite', detail })
}

function rapport(
  input: { conversationId: string; turnId: string },
  project: AutoCloseReport['project'],
  exclus: Exclusion[] = [],
  verification?: VerificationAvantPublication,
  typage?: TypageAvantPublication
): AutoCloseReport {
  return {
    runId: `${input.conversationId} · tour ${input.turnId.slice(0, 8)}`,
    branch: brancheDuTour(input.conversationId, input.turnId),
    project,
    at: new Date().toISOString(),
    source: 'chat',
    ...(exclus.length ? { exclus } : {}),
    ...(verification ? { verification } : {}),
    // `sans-objet` (aucun fichier TypeScript) ne dit rien d'utile : il n'encombre pas le rapport.
    ...(typage && typage.statut !== 'sans-objet' ? { typage } : {})
  }
}

/**
 * Le dossier du tour est-il une COPIE DÉTACHÉE de `depot` : copie git liée (`worktree`), sans
 * branche courante, qui partage les objets du dépôt ? C'est la copie d'un fil : sans branche, la
 * publication d'avant poussait une branche du tour vers le distant. Le dépôt lui-même, une copie qui
 * a sa branche ou la copie d'un autre dépôt gardent la publication d'avant. Un git illisible vaut
 * « non » : la publication d'avant relit le dépôt elle-même, et refuse seule ce qu'elle ne lit pas.
 */
async function estUneCopieDetacheeDuDepot(
  dossier: string,
  depot: string,
  runGit: GitRunner
): Promise<boolean> {
  try {
    const [gitDir, commun, tete] = (
      await runGit(
        [
          'rev-parse',
          '--path-format=absolute',
          '--git-dir',
          '--git-common-dir',
          '--abbrev-ref',
          'HEAD'
        ],
        dossier
      )
    )
      .split(/\r?\n/u)
      .map((ligne) => ligne.trim())
    if (!gitDir || !commun || tete !== 'HEAD') return false
    const communDuDepot = (
      await runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], depot)
    ).trim()
    const reels = await cheminsReels([gitDir, commun, communDuDepot])
    const reel = (chemin: string): string => cle(reels.get(chemin) ?? chemin)
    return reel(gitDir) !== reel(commun) && reel(commun) === reel(communDuDepot)
  } catch {
    return false
  }
}

/** La copie d'un fil est-elle celle de la racine unique (`copies-de-taches\<fil>`) ? */
// fix-ok: comparaison de chemins réels (nom court tmpdir contre nom long git).
export async function estLaCopieDeLaRacineUnique(
  copie: string,
  tache: string,
  dossierDeDonnees: string
): Promise<boolean> {
  const attendue = dossierDeCopieDeTache(racineDesCopiesDeTaches(dossierDeDonnees), tache)
  if (attendue === null) return false
  // Chemins réels : un nom court de Windows (tmpdir) et le nom long que git rend désignent le même dossier.
  const reels = await cheminsReels([copie, attendue])
  return memeCheminSurDisque(reels.get(copie) ?? copie, reels.get(attendue) ?? attendue)
}

interface RefusDeLaPorte {
  motif: string
  raison: string
  fichiers?: readonly string[]
  nonCommites?: readonly string[]
}

// textes de conflit et de base absente : phrases que l'utilisateur lit, mot pour mot.
/**
 * Le texte d'un refus de la passe, dit à l'utilisateur tel quel. Les autres refus gardent le texte de la
 * primitive, qui nomme la cause.
 */
/**
 * Un refus de la porte dit aussi pourquoi la base n'a pas suivi une copie posée sur main : sans cette
 * phrase, le tour de réparation ne saurait pas que sa tête a bougé sans ses fichiers. Elle passe DEVANT
 * le détail, dont la fin est relue par la réparation automatique (« Autowin retentera tout seul. »).
 */
function avecLaRaisonDuRecalage(
  rapportDeLaPorte: AutoCloseReport | undefined,
  recalage: RecalageDeLaBase
): AutoCloseReport | undefined {
  const projet = rapportDeLaPorte?.project
  if (
    recalage.fait !== 'laissee' ||
    !rapportDeLaPorte ||
    projet?.status !== 'skipped' ||
    projet.reason !== 'porte-refusee'
  )
    return rapportDeLaPorte
  const detail = [recalage.raison, projet.detail].filter(Boolean).join(' ')
  return { ...rapportDeLaPorte, project: { ...projet, detail } }
}

function texteDuRefusDeLaPorte(refus: RefusDeLaPorte): string {
  if (refus.motif === 'conflit') {
    const liste = refus.fichiers?.length ? refus.fichiers.join(', ') : 'fichiers non nommés'
    const ensuite = refus.nonCommites?.length
      ? ` Le conflit réglé, la porte refusera encore : ${NON_COMMITE_DANS_LE_PARTAGE} : ${refus.nonCommites.join(', ')}.`
      : ''
    return `Ce fil change les mêmes lignes que main depuis son dernier passage : ${liste}. Rien n’est entré dans main ; le travail reste dans la copie du fil.${ensuite}`
  }
  if (refus.motif === 'base-absente')
    return 'La base de ce fil n’existe plus : la porte ne peut pas dire ce que le fil a changé depuis son dernier passage. Rien n’est entré dans main, et jamais toute la copie à la place.'
  // la passe horaire refait cette entrée seule (menage-des-copies-de-fil.ts) : « Autowin retentera » dit vrai.
  // la même phrase est relue par la réparation automatique, qui donne alors au tour le geste du dossier partagé.
  if (refus.motif === 'modifie-non-commite')
    return `${refus.raison} ${SUITE_QUAND_LA_PORTE_RETENTE_SEULE}`
  return refus.raison
}

/** Les fichiers à nommer à l'utilisateur ; les autres refus gardent leur phrase générale. */
function obstaclesDuRefus(refus: RefusDeLaPorte): { obstacles?: ObstaclesDeLEnvoi } {
  if (refus.motif === 'conflit')
    return { obstacles: { conflits: refus.fichiers ?? [], nonCommites: refus.nonCommites ?? [] } }
  if (refus.motif === 'modifie-non-commite')
    return { obstacles: { nonCommites: refus.fichiers ?? [] } }
  return {}
}

/**
 * LA PORTE D'UNE COPIE DE LA RACINE UNIQUE, par la primitive (`entrerLeTravailDeLaCopie`) : le travail de la
 * copie entre dans la branche du dépôt, sans file de publication. Le titre du commit se tire des fichiers du
 * passage, lus d'avance ; un passage sans écart rend `undefined`, comme pour une copie d'avant. Une base absente est
 * laissée à la primitive, qui la refuse et le dit.
 *
 * Un fichier visé modifié et non commité dans le dossier partagé est refusé par la primitive : rien n'y est écrit,
 * la copie reste, et la passe horaire du ménage le refait seule dès que ce fichier est commité (sans nouveau tour).
 */
async function passerLaPorteParLaPrimitive(
  input: TourAControler & {
    request: string
    compteRendu?: string
    langueDuCompteRendu?: Langue
  },
  copie: string,
  depot: string,
  dossierDeDonnees: string,
  runGit: GitRunner
): Promise<AutoCloseReport | undefined> {
  const controle = controleDeLaFusion(input, copie, depot, runGit)
  let issue: Awaited<ReturnType<typeof entrerLeTravailDeLaCopie>>
  try {
    const ecart = await ecartDeLaCopieDuFil(copie, input.conversationId, runGit)
    if (ecart?.fichiers.length === 0) return undefined
    const fichiers = ecart?.fichiers ?? []
    const titre = messageDeCommit(
      input.conversationId,
      input.request,
      input.compteRendu,
      fichiers,
      input.langueDuCompteRendu ?? lireLangueReglee(),
      copie
    )
    const messageDuCommit = `${titre.trim()}\n\n${ligneDePorte(input.conversationId)}`
    issue = await entrerLeTravailDeLaCopie({
      controler: controle.controler,
      dossierDeDonnees,
      depot,
      tache: input.conversationId,
      sansDistant: true,
      runGit,
      messageDuCommit
    })
  } catch (error) {
    return rapport(input, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error)
    })
  }
  if (controle.blocage) {
    const refus = await avecLaDemandeFinie(
      input,
      controle.blocage,
      copie,
      depot,
      dossierDeDonnees,
      runGit
    )
    // Ce rouge juge une copie que le tour plus récent continue de changer : son envoi la rejugera entière. Dit
    // tout de suite, il renvoyait à l'utilisateur un refus déjà en réparation (conv-603, 31/12/2026).
    const rouge = refus.project.status === 'skipped' && REFUS_ROUGES.has(refus.project.reason)
    return rouge && input.tourPlusRecent?.()
      ? {
          ...refus,
          project: laisseAuSuivant(
            'Un tour plus récent de ce fil travaille encore : son envoi rejouera ces contrôles.'
          )
        }
      : refus
  }
  if (!issue.ok && issue.motif === 'copie-changee' && input.tourPlusRecent?.())
    return rapport(
      input,
      laisseAuSuivant(
        'Un tour plus récent de ce fil a changé la copie : son envoi fera entrer tout le travail.'
      )
    )
  if (!issue.ok)
    return rapport(input, {
      status: 'skipped',
      reason: 'porte-refusee',
      detail: texteDuRefusDeLaPorte(issue),
      ...obstaclesDuRefus(issue)
    })
  if (issue.etat === 'rien-a-entrer') return undefined
  return rapport(input, {
    status: 'committed',
    files: issue.fichiers.length,
    chemins: issue.fichiers,
    ...(issue.avertissement ? { detail: issue.avertissement } : {})
  })
}

const REFUS_ROUGES: ReadonlySet<string> = new Set(['tests-rouges', 'typage-rouge'])

/**
 * LA DEMANDE FINIE N'ATTEND PAS LA SUIVANTE. La porte juge toute la copie d'un bloc : une demande verte, retenue une
 * fois, restait dehors tant que la suivante était rouge (conv-444, 25/12/2026). Au refus, l'état qu'elle avait laissé
 * est rejugé seul, avec les mêmes contrôles, une seule fois. Le rapport reste le refus du tour, qui se répare.
 */
async function avecLaDemandeFinie(
  input: Parameters<typeof passerLaPorteParLaPrimitive>[0],
  refus: AutoCloseReport,
  copie: string,
  depot: string,
  dossierDeDonnees: string,
  runGit: GitRunner
): Promise<AutoCloseReport> {
  const { demandeFinie, conversationId } = input
  if (
    !demandeFinie ||
    refus.project.status !== 'skipped' ||
    !REFUS_ROUGES.has(refus.project.reason)
  )
    return refus
  try {
    const [base = '', arbre = '', ...message] = (
      await runGit(['log', '-1', '--format=%P%n%T%n%B', demandeFinie], copie)
    ).split(/\r?\n/u)
    const entiere = await ecartDeLaCopieDuFil(copie, conversationId, runGit)
    if (!entiere || entiere.arbre === arbre) return refus
    // Un fichier que la suite a remis comme avant : la personne n'en veut plus.
    const gardes = new Set(entiere.fichiers)
    const siens = await fichiersDifferents(base, arbre, copie, runGit)
    if (siens.some((fichier) => !gardes.has(fichier))) return refus
    const titre = message.join('\n').trim()
    const controle = controleDeLaFusion(
      { ...input, reprise: undefined, attendre: undefined },
      copie,
      depot,
      runGit
    )
    const issue = await entrerLeTravailDeLaCopie({
      controler: controle.controler,
      travail: { arbre, base },
      dossierDeDonnees,
      depot,
      tache: conversationId,
      sansDistant: true,
      runGit,
      messageDuCommit: `${titre}\n\n${ligneDePorte(conversationId)}`
    })
    const rouge =
      controle.blocage?.project.status === 'skipped' &&
      REFUS_ROUGES.has(controle.blocage.project.reason)
    // Jugée rouge, elle ne sera pas rejugée à chaque réparation ; entrée, elle n'attend plus.
    if (issue.ok || rouge) await oublierLaDemandeFinie(copie, conversationId, demandeFinie, runGit)
    if (!issue.ok) {
      console.warn('[enchainement chat] demande finie non entrée seule :', issue.raison)
      return refus
    }
    return issue.etat === 'entree'
      ? { ...refus, demandeEntree: { titre: titre.split('\n')[0]!, fichiers: issue.fichiers } }
      : refus
  } catch (erreur) {
    console.warn('[enchainement chat] demande finie non entrée seule :', erreur)
    return refus
  }
}

/** Un tour plus récent a pu noter la sienne entre-temps : elle reste. */
async function oublierLaDemandeFinie(
  copie: string,
  conversationId: string,
  notee: string,
  runGit: GitRunner
): Promise<void> {
  const ref = refDeDemandeFinie(conversationId)
  if (ref) await runGit(['update-ref', '-d', ref, notee], copie).catch(() => undefined)
}

/**
 * FIN DE TOUR D'UN FIL EN COPIE. Tout ce que sa copie porte est à lui : aucune preuve fichier par
 * fichier, aucun fichier mis de côté pour un autre fil. Son travail entre dans main LOCAL par la
 * porte (« Garder », fusion à trois voies depuis la base du fil). Rien n'est poussé : l'envoi vers le
 * distant reste celui de la publication après le fil. Un passage sans changement rend `undefined`,
 * comme un tour qui n'a rien laissé en attente.
 * fix-ok: cause mesurée — la copie détachée allait à `autoCloseRun`, qui faute de branche courante
 * poussait `auto/<fil>-<tour>` (rouge : `push origin <sha>:refs/heads/auto/conv-A-tour-A-0`), et
 * l'attribution du dossier partagé mettait de côté son travail (trois motifs, même rouge).
 */
async function passerLaPorte(
  input: TourAControler & {
    request: string
    compteRendu?: string
    langueDuCompteRendu?: Langue
  },
  copie: string,
  porte: NonNullable<Parameters<typeof publierTourDeChat>[0]['porte']>,
  runGit: GitRunner
): Promise<AutoCloseReport | undefined> {
  const { publication } = porte
  // La racine unique passe par la primitive ; une copie d'avant, encore là, garde son chemin jusqu'à son retrait.
  // un fichier visé modifié dans le dossier partagé est un refus de la primitive (« la copie reste »), pas une file d'attente.
  if (
    porte.dossierDeDonnees &&
    (await estLaCopieDeLaRacineUnique(copie, input.conversationId, porte.dossierDeDonnees))
  ) {
    return passerLaPorteParLaPrimitive(input, copie, porte.depot, porte.dossierDeDonnees, runGit)
  }
  const controle = controleDeLaFusion(input, copie, porte.depot, runGit)
  let issue: ResultatGarder
  try {
    issue = await garderLeTravailDuFil({
      controler: controle.controler,
      copie,
      conversationId: input.conversationId,
      titre: (fichiers) =>
        messageDeCommit(
          input.conversationId,
          input.request,
          input.compteRendu,
          fichiers,
          input.langueDuCompteRendu ?? lireLangueReglee(),
          copie
        ),
      publication,
      runGit
    })
  } catch (error) {
    return rapport(input, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error)
    })
  }
  if (controle.blocage) return controle.blocage
  if (!issue.ok)
    return issue.motif === 'rien-a-garder'
      ? undefined
      : rapport(input, { status: 'skipped', reason: 'porte-refusee', detail: issue.raison })
  if (issue.etat !== 'publie')
    return rapport(input, { status: 'skipped', reason: 'porte-en-attente', detail: issue.detail })
  // Ce que la porte dit de plus : le contrôle des noms n'a pas pu tourner, ou la base n'a pas avancé.
  const dePlus = [
    issue.avertissement,
    issue.base && !issue.base.ok ? issue.base.raison : undefined
  ].filter((texte): texte is string => Boolean(texte))
  return rapport(input, {
    status: 'committed',
    files: issue.fichiers.length,
    chemins: issue.fichiers,
    ...(dePlus.length ? { detail: dePlus.join(' ') } : {})
  })
}
