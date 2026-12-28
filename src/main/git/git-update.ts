import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  strategiesFor,
  type IncomingCommit,
  type UpdateStrategy
} from '../../shared/update-contract'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { rejouerFetchConcurrent } from './fetch-concurrent'
import { fusionnerLeTravailLocal, lireStatutZ } from './fusion-locale-maj'
import { leverVerrouIndexOrphelin } from './verrou-index-orphelin'

export { strategiesFor, type IncomingCommit, type UpdateStrategy }

/**
 * Auto-update GIT au démarrage (distribution clone-and-run) : vérifie si le clone local est en retard
 * sur l'ÉTAT DE RÉFÉRENCE DE L'ÉQUIPE (`origin/main`) et applique la mise à jour sur demande.
 *
 * POURQUOI `origin/main` et non `@{u}` : la comparaison se faisait contre l'upstream de la branche
 * SORTIE. Sur `main` c'était juste par coïncidence ; sur une branche de feature la bannière annonçait
 * « à jour » alors que `main` avait avancé, et sans upstream elle se taisait complètement. Depuis
 * qu'on impose branche + PR, c'est l'état de `main` qui intéresse tout le monde.
 *
 * Runner injectable → testable sans repo. Hors repo git (build packagé) → « indisponible » silencieux.
 */
export type GitRunner = (
  args: string[],
  cwd: string,
  /** `env` s'ajoute à celui du processus : un index à part (`GIT_INDEX_FILE`) pour la copie de secours. */
  options?: { env?: NodeJS.ProcessEnv }
) => Promise<{ stdout: string }>

/**
 * Les `git` partent du fil d'exécution dédié, pas du fil principal : leur CRÉATION tenait la fenêtre
 * (`gels.jsonl`, 2026-10-31 : `git diff` 67 s sur 8 appels, `git fetch` 19,6 s).
 */
const defaultRunner: GitRunner = async (args, cwd, options) => {
  const env = options?.env ? { ...process.env, ...options.env } : undefined
  const { stdout } = await execFileHorsFil('git', args, {
    cwd,
    windowsHide: true,
    timeout: 30_000,
    ...(env ? { env } : {})
  })
  return { stdout }
}

export interface UpdateStatus {
  available: boolean
  behind: number
  /** Arbre de travail modifié. La mise à jour est tentée telle quelle ; git refuse si elle entre en conflit (aucun stash). */
  dirty?: boolean
  /** Une opération Git contient déjà des fichiers non fusionnés. */
  conflicted?: boolean
  conflictOperation?: 'merge' | 'unknown'
  /** Stratégies applicables ici, la première étant la recommandée. */
  strategies?: UpdateStrategy[]
  /**
   * Fichiers sur lesquels intégrer la référence entrerait en conflit avec les commits locaux,
   * calculés sans toucher l'arbre. Présent = aucune voie automatique ne peut passer : l'interface
   * propose la réparation au lieu d'un bouton qui échouerait à chaque clic.
   */
  conflitsPrevus?: string[]
  /** Branche SORTIE (≠ la référence comparée) — à afficher pour lever toute ambiguïté. */
  branch?: string
  /** Référence de comparaison réellement utilisée (`origin/main`, ou l'upstream en repli). */
  reference?: string
  /**
   * Les commits qui arriveront, du plus récent au plus ancien, bornés à `INCOMING_MAX`. Absent si
   * leur lecture a échoué : le compte `behind` reste alors la seule information, jamais un blocage.
   */
  incoming?: IncomingCommit[]
  error?: string
}

/** État de référence de l'équipe. Repli sur l'upstream de la branche si ce ref n'existe pas. */
const TEAM_REFERENCE = 'origin/main'

/**
 * Bornes de la liste des commits entrants. La sonde tourne toutes les 3 minutes : lire un historique
 * entier après des semaines d'absence n'apporterait rien de lisible dans un rail de 216 px.
 */
export const INCOMING_MAX = 20
export const INCOMING_FILES_MAX = 8

/** Séparateurs de `git log --format` : ni un auteur, ni un sujet, ni un chemin ne les contiennent. */
const RECORD_SEP = '\x1e'
const FIELD_SEP = '\x1f'

/**
 * Découpe la sortie de `git log --format=%x1e%H%x1f%an%x1f%aI%x1f%s --name-only`.
 * Fonction PURE, pour être testée sans dépôt.
 */
export function parseIncomingCommits(stdout: string): IncomingCommit[] {
  return stdout
    .split(RECORD_SEP)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [header, ...lines] = record.split(/\r?\n/)
      const [hash = '', author = '', date = '', ...subject] = header.split(FIELD_SEP)
      const files = lines.map((line) => line.trim()).filter(Boolean)
      return {
        hash: hash.trim(),
        author: author.trim(),
        date: date.trim(),
        // Le sujet est le DERNIER champ : s'il contenait le séparateur, on le recolle entier.
        subject: subject.join(FIELD_SEP).trim(),
        files: files.slice(0, INCOMING_FILES_MAX),
        fileCount: files.length
      }
    })
    .filter((commit) => commit.hash.length > 0)
}

/** Lit les commits entrants ; `undefined` si git refuse — la liste n'est qu'une aide à la décision. */
async function readIncoming(
  run: GitRunner,
  cwd: string,
  reference: string
): Promise<IncomingCommit[] | undefined> {
  try {
    const { stdout } = await run(
      [
        '-c',
        // Sans cela git échappe les chemins accentués en octal (« \303\251 ») : illisible à l'écran.
        'core.quotePath=false',
        'log',
        `--max-count=${INCOMING_MAX}`,
        '--format=%x1e%H%x1f%an%x1f%aI%x1f%s',
        '--name-only',
        `HEAD..${reference}`
      ],
      cwd
    )
    return parseIncomingCommits(stdout)
  } catch {
    return undefined
  }
}

/**
 * Chemins en conflit dans la sortie de `git merge-tree --write-tree` : après la ligne de l'arbre,
 * une ligne `<mode> <objet> <étape>\t<chemin>` par version en conflit, jusqu'à la première ligne vide.
 * Fonction PURE, pour être testée sans dépôt.
 */
export function fichiersEnConflitDeMergeTree(sortie: string): string[] {
  const chemins = new Set<string>()
  for (const ligne of sortie.split(/\r?\n/).slice(1)) {
    if (ligne.trim() === '') break
    const entree = /^\d{6} [0-9a-f]{7,64} [1-3]\t(.+)$/.exec(ligne)
    if (entree) chemins.add(entree[1].replace(/^"|"$/g, ''))
  }
  return [...chemins]
}

/**
 * Fusion de `reference` dans HEAD calculée EN MÉMOIRE par `merge-tree`, sans toucher l'arbre.
 *
 * `identique` : la fusion ne changerait AUCUN fichier. Cas réel (2026-11-05) : `main` comptait
 * 3 commits « à récupérer » qui étaient notre propre travail, publié par une copie isolée sous
 * d'autres hashes. Le compte disait « +3 », le contenu disait « rien » — et le bouton restait affiché.
 *
 * `conflits` : la fusion buterait sur ces fichiers. Cas réel (2026-11-12) : un commit local modifiait
 * un paragraphe réécrit en amont ; le bouton tentait un rebase voué à l'échec, à chaque clic. Git sort
 * alors en code 1 mais écrit quand même l'arbre et la liste des conflits sur sa sortie standard.
 *
 * Le moindre doute (git trop ancien, sortie vide ou illisible) rend « pas identique, aucun conflit » :
 * on ne cache jamais une vraie mise à jour, et on n'invente jamais un conflit.
 */
async function simulerFusion(
  run: GitRunner,
  cwd: string,
  reference: string
): Promise<{ identique: boolean; conflits: string[] }> {
  let sortie: string
  try {
    sortie = (await run(['merge-tree', '--write-tree', 'HEAD', reference], cwd)).stdout
  } catch (erreur) {
    const { code, stdout } = erreur as { code?: unknown; stdout?: unknown }
    const conflits =
      code === 1 && typeof stdout === 'string' ? fichiersEnConflitDeMergeTree(stdout) : []
    return { identique: false, conflits }
  }
  try {
    const fusion = sortie.split(/\r?\n/)[0].trim()
    const actuel = (await run(['rev-parse', 'HEAD^{tree}'], cwd)).stdout.trim()
    return { identique: fusion.length > 0 && fusion === actuel, conflits: [] }
  } catch {
    return { identique: false, conflits: [] }
  }
}

/** Détecte d'abord les conflits locaux, puis fetch et compte les commits de retard. */
export async function checkForUpdate(
  cwd: string,
  run: GitRunner = defaultRunner
): Promise<UpdateStatus> {
  // L'annulation d'une fusion est purement LOCALE : elle doit rester disponible même si le réseau
  // ou le remote est indisponible. Ne jamais remettre cette sonde après le fetch.
  try {
    const unmerged = (await run(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout.trim()
    if (unmerged) {
      const mergeHead = (
        await run(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], cwd)
      ).stdout.trim()
      let branch: string | undefined
      try {
        branch = (await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).stdout.trim() || undefined
      } catch {
        /* le bouton d'annulation ne dépend pas du nom de branche */
      }
      return {
        available: true,
        behind: 0,
        ...(branch ? { branch, strategies: strategiesFor(branch, false, true) } : {}),
        dirty: true,
        conflicted: true,
        conflictOperation: mergeHead ? 'merge' : 'unknown'
      }
    }
  } catch {
    /* hors dépôt ou état local illisible : le fetch produira l'erreur utile */
  }

  try {
    await rejouerFetchConcurrent(() => run(['fetch', '--quiet'], cwd))
    const branch = (await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).stdout.trim()
    // On mesure le retard sur `origin/main`. Repli sur `@{u}` si ce ref est absent (fork, autre
    // nom de branche par défaut) → jamais de régression silencieuse vers « rien à signaler ».
    let reference = TEAM_REFERENCE
    let raw: string
    try {
      raw = (await run(['rev-list', '--count', `HEAD..${TEAM_REFERENCE}`], cwd)).stdout.trim()
    } catch {
      reference = '@{u}'
      raw = (await run(['rev-list', '--count', 'HEAD..@{u}'], cwd)).stdout.trim()
    }
    const behind = Number.parseInt(raw, 10)
    if (!Number.isFinite(behind)) return { available: false, behind: 0 }
    // Des commits en retard qui n'apportent aucun fichier : rien à récupérer, donc pas de bouton.
    // Des commits qui butent sur les nôtres : on le sait AVANT le clic, l'interface le dit.
    let conflitsPrevus: string[] = []
    if (behind > 0) {
      const simulation = await simulerFusion(run, cwd, reference)
      if (simulation.identique) return { available: false, behind, branch, reference }
      conflitsPrevus = simulation.conflits
    }
    // L'état de l'arbre est REMONTÉ, plus utilisé pour interdire : l'interface peut annoncer « ton
    // travail en cours sera mis de côté puis remis » au lieu de refuser après le clic.
    let dirty = false
    try {
      dirty = (await run(['status', '--porcelain'], cwd)).stdout.trim().length > 0
    } catch {
      /* état inconnu : on n'en fait pas un blocage */
    }
    // L'AVANCE locale décide si « avancer » est encore possible. Sans elle, `main` porteuse de commits
    // non poussés ne recevait que `fast-forward` — donc un bouton qui ne pouvait QUE échouer.
    let ahead = 0
    try {
      const rawAhead = (await run(['rev-list', '--count', `${reference}..HEAD`], cwd)).stdout.trim()
      const parsed = Number.parseInt(rawAhead, 10)
      if (Number.isFinite(parsed)) ahead = parsed
    } catch {
      /* avance illisible : on reste sur le comportement d'avant (avancer) */
    }
    const incoming = behind > 0 ? await readIncoming(run, cwd, reference) : undefined
    return {
      available: behind > 0,
      behind,
      branch,
      reference,
      dirty,
      conflicted: false,
      strategies: strategiesFor(branch, ahead > 0, dirty),
      ...(conflitsPrevus.length > 0 ? { conflitsPrevus } : {}),
      ...(incoming ? { incoming } : {})
    }
  } catch (error) {
    return {
      available: false,
      behind: 0,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * Ce qu'il faut faire de l'application une fois le code tiré.
 *
 * `reload` : recharger la FENÊTRE seulement — le process principal reste vivant, les runs en cours
 * aussi. `relaunch` : redémarrer, seule option quand le main ou le preload a changé (Electron ne
 * sait pas remplacer à chaud des modules déjà chargés dans le process principal).
 * `none` : rien n'a bougé, on ne dérange pas l'utilisateur.
 */
export type UpdateEffect = 'none' | 'reload' | 'relaunch'

/** Chemins dont un changement N'IMPACTE QUE la fenêtre. Tout le reste impose un redémarrage. */
const RENDERER_ONLY = /^src\/renderer\//

/**
 * Décide de l'effet à partir des fichiers réellement changés par la mise à jour.
 *
 * La règle est volontairement ASYMÉTRIQUE : on ne recharge que si l'on est sûr, on redémarre dans
 * tous les autres cas — y compris quand la liste est inconnue. Un renderer neuf qui parle à un main
 * périmé produit les bugs les plus coûteux à diagnostiquer : une IPC qui « n'existe pas » alors
 * qu'elle est bien dans le code source qu'on vient de tirer. Ce défaut exact s'est produit sur ce
 * dépôt le 2026-08-06 (`window.api.claudeAccounts` absent d'un preload plus ancien que le renderer).
 *
 * `src/shared/**` compte donc comme un redémarrage : ces fichiers sont importés des DEUX côtés.
 */
export function updateEffectFor(changedPaths: readonly string[]): UpdateEffect {
  const paths = changedPaths.map((path) => path.trim()).filter(Boolean)
  if (paths.length === 0) return 'none'
  return paths.every((path) => RENDERER_ONLY.test(path)) ? 'reload' : 'relaunch'
}

export interface ApplyResult {
  ok: boolean
  relaunch?: boolean
  /** Recharger la fenêtre suffit : le changement ne touche que le renderer. */
  reload?: boolean
  /** L'effet décidé, pour que l'interface puisse le DIRE au lieu de le subir. */
  effect?: UpdateEffect
  /** Les fichiers changés, pour expliquer POURQUOI un redémarrage est nécessaire. */
  changedPaths?: string[]
  npmInstalled?: boolean
  error?: string
  /** Stratégie réellement appliquée — à afficher, pour que l'utilisateur sache ce qui a été fait. */
  strategy?: UpdateStrategy
  /**
   * Vrai quand rien n'a été touché faute d'intention explicite : l'interface doit proposer
   * `strategies`. Distinct d'une ERREUR — c'est une question, pas un échec.
   */
  needsChoice?: boolean
  strategies?: UpdateStrategy[]
  /**
   * Fichiers qui entreraient en conflit, lus par une fusion SIMULÉE (`conflitsPrevus`) : la mise à
   * jour a été refusée AVANT d'écrire quoi que ce soit dans le dossier de travail.
   */
  conflits?: string[]
  /**
   * Fichiers modifiés localement ET touchés par la mise à jour, fusionnés sans conflit : leur version
   * d'avant reste sur la branche `sauvegarde`. `nonReecrits` = réécrits par un autre entre-temps,
   * laissés tels quels.
   */
  fusionLocale?: { fichiers: string[]; sauvegarde: string; nonReecrits: string[] }
}

/**
 * Les fichiers en conflit si l'on fusionnait `reference` dans HEAD — calculés par `git merge-tree`,
 * qui fusionne dans la base d'objets SANS toucher au dossier de travail ni à l'index (git ≥ 2.38).
 *
 * POURQUOI AVANT D'ÉCRIRE (vécu le 2026-10-25, conv-178) : `git merge` réécrivait des centaines de
 * fichiers dans le dossier d'où tourne l'interface, puis butait sur 4 conflits et était annulé. Le
 * serveur de développement rechargeait la page 27 à 40 fois pendant ce temps : la page qui attendait
 * la réponse n'existait plus, l'échec et « Faire réparer » ne s'affichaient jamais. Une fusion
 * vouée à l'échec ne doit donc RIEN écrire.
 *
 * `[]` = fusion propre. `undefined` = impossible de savoir (git trop ancien, erreur inattendue) : on
 * retombe alors sur le comportement d'avant, la vraie fusion, que git annule proprement s'il bute.
 */
export async function conflitsPrevus(
  run: GitRunner,
  cwd: string,
  reference: string
): Promise<string[] | undefined> {
  const args = [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '--no-messages',
    '-z',
    'HEAD',
    reference
  ]
  // Sortie `-z` : l'arbre fusionné, puis UN nom par fichier en conflit, séparés par NUL.
  const fichiers = (sortie: string): string[] => sortie.split('\0').slice(1).filter(Boolean)
  try {
    await run(args, cwd)
    return []
  } catch (error) {
    // Code 1 = la fusion a des conflits, et git les a listés sur la sortie standard.
    const { code, stdout } = (error ?? {}) as { code?: unknown; stdout?: unknown }
    if (code !== 1 || typeof stdout !== 'string') return undefined
    const liste = fichiers(stdout)
    return liste.length ? liste : undefined
  }
}

/**
 * Ce que décrit un échec : la tête locale et la référence de l'équipe. Si l'une bouge (commit,
 * fusion à la main, nouvelle version poussée), l'échec retenu par `suivi-maj.ts` ne décrit plus le
 * dépôt et s'efface. Vide si git ne répond pas : l'échec reste alors jusqu'au prochain essai.
 */
export async function lireSignatureMaj(
  cwd: string,
  run: GitRunner = defaultRunner
): Promise<string> {
  try {
    const { stdout } = await run(['rev-parse', 'HEAD', TEAM_REFERENCE], cwd)
    return stdout.trim().split(/\s+/).join(' ')
  } catch {
    return ''
  }
}

/** Au plus 6 noms dans la phrase : le reste est dans `conflits`, pour l'agent qui réparera. */
function messageConflitsPrevus(conflits: readonly string[], reference: string): string {
  const montres = conflits.slice(0, 6).join(', ')
  const reste = conflits.length > 6 ? ` et ${conflits.length - 6} autre(s)` : ''
  return (
    `La mise à jour entrerait en conflit avec ton travail sur ${conflits.length} fichier(s) : ` +
    `${montres}${reste}. Rien n'a été modifié : la fusion avec ${reference} a été simulée sans ` +
    `toucher aux fichiers, et ton travail est INTACT. Il faut choisir, fichier par fichier, quoi ` +
    `garder de chaque côté.`
  )
}

export interface ApplyOptions {
  strategy?: UpdateStrategy
}

/** Annule uniquement une fusion réellement ouverte; jamais un reset implicite. */
export async function abortUpdateConflict(
  cwd: string,
  run: GitRunner = defaultRunner
): Promise<ApplyResult> {
  try {
    const unmerged = (await run(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout.trim()
    const mergeHead = (
      await run(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], cwd)
    ).stdout.trim()
    if (!unmerged || !mergeHead) {
      return { ok: false, error: "Aucune fusion Git conflictuelle n'est actuellement ouverte." }
    }
    await run(['merge', '--abort'], cwd)
    const remaining = (await run(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout.trim()
    if (remaining) {
      return {
        ok: false,
        error: `La fusion n'a pas pu être annulée complètement (${remaining.split(/\r?\n/).length} fichier(s) encore en conflit).`
      }
    }
    return { ok: true, effect: 'none', reload: false, relaunch: false }
  } catch (error) {
    return {
      ok: false,
      error: `Impossible d'annuler la fusion en cours. ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

function packageSignature(cwd: string): string {
  const read = (f: string): string => {
    const p = join(cwd, f)
    return existsSync(p) ? readFileSync(p, 'utf8') : ''
  }
  return `${read('package.json')}::${read('package-lock.json')}`
}

/**
 * Applique la mise à jour selon la stratégie demandée.
 *
 * Un arbre SALE n'est ni stashé ni refusé d'emblée : la mise à jour est tentée telle quelle. Un fichier
 * modifié localement que les commits entrants touchent aussi est fusionné à trois versions, après une
 * copie sur une branche `sauvegarde/` ; s'il est en conflit, rien n'est lancé et le refus le dit.
 * Un REBASE, lui, refuse dès qu'un fichier est modifié — il n'est donc pas proposé.
 * Plus AUCUN stash — la mécanique `stash push`/`pop` a déjà effacé du travail non
 * committé (un `pop` en conflit laissait le stash orphelin). Le travail local reste EN PLACE.
 *
 * La SEULE garde conservée : hors de `main`, aucune stratégie n'est choisie à la place de l'utilisateur
 * → `needsChoice`. C'est une question posée, pas un échec, et c'est ce qui empêche de fabriquer une
 * fusion que personne n'a demandée sur la branche de quelqu'un.
 *
 * `npm install` n'est relancé que si `package.json`/lock a changé. Un relaunch est signalé à l'appelant.
 */
/**
 * Fichiers modifiés ou non suivis localement que les commits entrants touchent aussi : exactement ceux
 * sur lesquels git refuserait la mise à jour. `HEAD...origin/main` = ce qu'origin/main a changé depuis
 * la base commune, donc sans les commits locaux. Illisible → liste vide : git reste le dernier rempart.
 * Listes lues en `-z` : sans lui, git écrit « é.txt » `"\303\251.txt"` et le fichier n'était jamais
 * reconnu. `--no-renames` : un fichier renommé par l'amont disparaît aussi sous son ancien nom.
 */
async function fichiersLocauxTouchesParLaMaj(run: GitRunner, cwd: string): Promise<string[]> {
  try {
    const locaux = lireStatutZ((await run(['status', '--porcelain', '-z'], cwd)).stdout)
    const entrants = new Set(
      (
        await run(['diff', '--name-only', '--no-renames', '-z', `HEAD...${TEAM_REFERENCE}`], cwd)
      ).stdout
        .split('\0')
        .filter(Boolean)
    )
    return [...locaux.keys()].filter((chemin) => entrants.has(chemin))
  } catch {
    return []
  }
}

/**
 * Ce qui reste d'une fusion ou d'un rebase après sa tentative d'annulation : des fichiers encore en
 * conflit, ou un HEAD qui n'est pas revenu sur son commit de départ. `undefined` = rien d'ouvert.
 * Sonde illisible → `undefined` : on ne fabrique pas une alarme sur un doute.
 */
async function operationEncoreOuverte(
  run: GitRunner,
  cwd: string,
  headAvant: string
): Promise<string | undefined> {
  try {
    const restants = (await run(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout.trim()
    if (restants) return `${restants.split(/\r?\n/).length} fichier(s) encore en conflit`
    const head = (await run(['rev-parse', 'HEAD'], cwd)).stdout.trim()
    if (headAvant && head && head !== headAvant) {
      return `HEAD sur ${head.slice(0, 8)} au lieu de ${headAvant.slice(0, 8)}`
    }
    return undefined
  } catch {
    return undefined
  }
}

export async function applyUpdate(
  cwd: string,
  options: ApplyOptions = {},
  run: GitRunner = defaultRunner,
  npmInstall: (cwd: string) => Promise<void> = defaultNpmInstall
): Promise<ApplyResult> {
  try {
    const before = packageSignature(cwd)
    // Le SHA d'avant : c'est lui qui permettra de lister ce que la mise à jour a réellement changé,
    // donc de décider entre recharger la fenêtre et redémarrer. `HEAD@{1}` ne conviendrait pas :
    // une fusion ou un rebase peut ajouter plusieurs entrées au reflog.
    const headBefore = (await run(['rev-parse', 'HEAD'], cwd)).stdout.trim()
    const currentBranch = (await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).stdout.trim()
    // Divergence de `main` : des commits locaux que `origin/main` n'a pas. `--ff-only` est alors
    // structurellement impossible — le choix (rebaser / fusionner) doit être POSÉ, pas subi sous
    // forme d'échec répété.
    let diverged = false
    if (currentBranch === 'main') {
      try {
        const rawAhead = (
          await run(['rev-list', '--count', `${TEAM_REFERENCE}..HEAD`], cwd)
        ).stdout.trim()
        diverged = Number.parseInt(rawAhead, 10) > 0
      } catch {
        /* avance illisible : on tente l'avance simple, git refusera proprement */
      }
    }
    // Calculé AVANT le choix des stratégies : un arbre sale rend le rebase impossible (git le refuse
    // d'office, qu'importe ce que touchent les commits entrants).
    const dirty = (await run(['status', '--porcelain'], cwd)).stdout.trim().length > 0
    const available = strategiesFor(currentBranch, diverged, dirty)
    // Sur main, avancer est sans ambiguïté → défaut. Ailleurs, l'appelant DOIT nommer sa stratégie :
    // c'est la seule garde conservée, et elle empêche exactement une chose — fabriquer un merge que
    // personne n'a demandé sur la branche de quelqu'un.
    const strategy =
      options.strategy ?? (currentBranch === 'main' && !diverged ? 'fast-forward' : undefined)
    if (!strategy) {
      return {
        ok: false,
        needsChoice: true,
        strategies: available,
        error: diverged
          ? `Ta branche « main » porte des commits que origin/main n'a pas : avancer simplement est impossible. Ton travail est INTACT. Choisis comment intégrer origin/main (rebaser tes commits par-dessus, ou fusionner).`
          : `Tu es sur « ${currentBranch} » : choisis comment intégrer origin/main (fusionner, rebaser, ou basculer sur main).`
      }
    }
    if (!available.includes(strategy)) {
      return {
        ok: false,
        strategies: available,
        error: `La stratégie « ${strategy} » ne s'applique pas depuis « ${currentBranch} ».`
      }
    }

    const unmerged = (await run(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout.trim()
    if (unmerged) {
      return {
        ok: false,
        strategy,
        error: `Le dépôt est déjà en conflit (${unmerged.split(/\r?\n/).length} fichier(s)). Résous les conflits ou annule l'opération Git en cours avant de mettre à jour.`
      }
    }

    // Un `index.lock` laissé vide par une commande git coupée fait échouer chaque tentative, et
    // « Another git process seems to be running » ne passe jamais tout seul : on le lève ici plutôt
    // que de renvoyer l'utilisateur supprimer le fichier à la main. Avant la fusion des fichiers
    // modifiés, qui écrit elle aussi dans l'index.
    const verrouLeve = leverVerrouIndexOrphelin(join(cwd, '.git'))
    if (verrouLeve) {
      console.warn(
        `[mise à jour] verrou git orphelin retiré : ${verrouLeve.chemin} (laissé le ${verrouLeve.date.toISOString()})`
      )
    }

    // Un arbre SALE n'est PLUS mis de côté par un stash. Cette mécanique a déjà EFFACÉ du travail : un
    // `stash pop` en conflit laissait le stash orphelin, et des dizaines s'étaient accumulés, chacun
    // pouvant contenir du non-committé jamais remis. On tente désormais la mise à jour TELLE QUELLE ;
    // git refuse proprement (sans rien déplacer) si les commits entrants toucheraient un fichier
    // modifié localement. Le travail non committé reste EN PLACE, visible, jamais rangé ailleurs.

    // REFUS AVANT GIT (2026-10-30) : cliquer « Mettre à jour » ne faisait RIEN de visible.
    // Un `git merge` qui échoue sur un arbre sale met les fichiers modifiés de côté puis les RÉÉCRIT
    // (mesuré : 15 fichiers datés de la seconde du clic, contenu identique). Le serveur de dev voit des
    // fichiers d'interface changer et recharge la page : le refus revient dans une page disparue, et le
    // bandeau repart de zéro, sans erreur ni « Faire réparer ». On compare donc AVANT git les fichiers
    // modifiés localement à ceux que touchent les commits entrants. Ceux en commun passent par la
    // fusion fichier par fichier (`fusion-locale-maj.ts`), qui calcule tout avant d'écrire ; si elle
    // ne passe pas, on refuse sans rien lancer.
    if (dirty && (strategy === 'fast-forward' || strategy === 'merge')) {
      await rejouerFetchConcurrent(() => run(['fetch', '--quiet'], cwd))
      const enCommun = await fichiersLocauxTouchesParLaMaj(run, cwd)
      if (enCommun.length > 0) {
        // Les deux côtés changent souvent des lignes différentes : la fusion fichier par fichier est
        // tentée d'abord, copie de secours comprise. Le refus ne reste que si elle ne passe pas.
        const fusion = await fusionnerLeTravailLocal(run, cwd, TEAM_REFERENCE, strategy)
        if (fusion.etat === 'echouee') return { ok: false, strategy, error: fusion.message }
        if (fusion.etat === 'refusee') {
          return {
            ok: false,
            strategy,
            error: `La mise à jour toucherait des fichiers que tu as modifiés sans les committer — ils restent INTACTS, rien n'a été lancé. Committe-les ou mets-les de côté, puis relance. Fichiers en cause : ${enCommun.join(', ')}. Fusion automatique impossible : ${fusion.raison}.`
          }
        }
        return await terminerLaMiseAJour(cwd, run, npmInstall, before, headBefore, strategy, {
          fichiers: fusion.fichiers,
          sauvegarde: fusion.sauvegarde,
          nonReecrits: fusion.nonReecrits
        })
      }
    }

    let switchedToMain = false
    try {
      // On AVANCE sur une référence NOMMÉE (`origin/main`), jamais via `pull --ff-only`. `pull` relit
      // `FETCH_HEAD` : un `git fetch` lancé en parallèle (agents, copies de travail) y écrit plusieurs
      // branches « à fusionner » et git refuse alors avec « Cannot fast-forward to multiple branches »
      // — une mise à jour bloquée sans qu'aucun conflit réel n'existe. `merge --ff-only <ref>` ne
      // dépend d'aucun état partagé. On rafraîchit d'abord la référence, ce que `pull` faisait seul.
      await rejouerFetchConcurrent(() => run(['fetch', '--quiet'], cwd))
      // Fusion et rebase peuvent buter sur un conflit APRÈS avoir écrit dans le dossier de travail :
      // on simule d'abord. L'avance simple (`--ff-only`) ne crée jamais de conflit.
      if (strategy === 'merge' || strategy === 'rebase') {
        const conflits = await conflitsPrevus(run, cwd, TEAM_REFERENCE)
        if (conflits?.length) {
          return {
            ok: false,
            strategy,
            conflits,
            error: messageConflitsPrevus(conflits, TEAM_REFERENCE)
          }
        }
      }
      if (strategy === 'fast-forward') await run(['merge', '--ff-only', TEAM_REFERENCE], cwd)
      else if (strategy === 'merge') await run(['merge', TEAM_REFERENCE], cwd)
      else if (strategy === 'rebase') await run(['rebase', TEAM_REFERENCE], cwd)
      else {
        await run(['switch', 'main'], cwd)
        switchedToMain = true
        await run(['merge', '--ff-only', TEAM_REFERENCE], cwd)
        await run(['switch', currentBranch], cwd)
        switchedToMain = false
      }
    } catch (updateError) {
      // Les fichiers en conflit se lisent AVANT l'annulation, qui les efface : c'est la seule
      // information qui dise à l'utilisateur pourquoi recliquer ne servirait à rien.
      let conflits: string[] = []
      if (strategy === 'merge' || strategy === 'rebase') {
        try {
          conflits = (await run(['diff', '--name-only', '--diff-filter=U'], cwd)).stdout
            .split(/\r?\n/)
            .map((chemin) => chemin.trim())
            .filter(Boolean)
        } catch {
          /* liste illisible : le diagnostic retombe sur la raison brute de git */
        }
      }
      // Une fusion/rebase en conflit doit être ANNULÉE : sans stash à remettre, il s'agit seulement de
      // rendre l'arbre propre. Le travail local n'a jamais bougé.
      if (strategy === 'merge' || strategy === 'rebase') {
        let echecAnnulation: unknown
        try {
          await run([strategy, '--abort'], cwd)
        } catch (erreurAnnulation) {
          // Normal si l'opération a échoué avant de commencer : seul l'état vérifié ci-dessous tranche.
          echecAnnulation = erreurAnnulation
        }
        // « Annulée » et « INTACT » sont des garanties AFFICHÉES : on les vérifie au lieu de les
        // supposer. Constaté le 2026-11-12 sur une copie : Windows a refusé d'effacer des fichiers au
        // départ du rebase, l'annulation a refusé de les écraser, et le dépôt est resté au milieu du
        // rebase sous un message qui le disait annulé.
        const resteOuverte = await operationEncoreOuverte(run, cwd, headBefore)
        if (resteOuverte) {
          const raison = echecAnnulation ?? updateError
          return {
            ok: false,
            strategy,
            error: `La mise à jour a échoué, et son annulation aussi : le dépôt est resté au milieu ${strategy === 'rebase' ? 'du rebase' : 'de la fusion'} (${resteOuverte}). Rien n'est perdu, tes commits restent dans l'historique git, mais ne relance pas la mise à jour : « Faire réparer » termine l'annulation. Raison rapportée par git : ${raison instanceof Error ? raison.message : String(raison)}`
          }
        }
      }

      if (switchedToMain) {
        try {
          await run(['switch', currentBranch], cwd)
          switchedToMain = false
        } catch (restoreBranchError) {
          return {
            ok: false,
            strategy,
            error: `La mise à jour de main a échoué et la branche d'origine « ${currentBranch} » n'a pas pu être restaurée. Ton travail local est INTACT (aucun stash). Mise à jour : ${updateError instanceof Error ? updateError.message : String(updateError)}. Retour : ${restoreBranchError instanceof Error ? restoreBranchError.message : String(restoreBranchError)}`
          }
        }
      }

      // Rien n'a été déplacé : on DIT pourquoi, en lisant la raison de git plutôt qu'en la devinant.
      return {
        ok: false,
        strategy,
        error: diagnostiquerEchecMaj(updateError, dirty, currentBranch, conflits)
      }
    }
    return await terminerLaMiseAJour(cwd, run, npmInstall, before, headBefore, strategy)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Après l'avance, quelle qu'en soit la voie : dépendances réinstallées si `package.json`/lock a changé,
 * puis choix entre ne rien faire, recharger la fenêtre ou redémarrer, d'après les fichiers changés.
 */
async function terminerLaMiseAJour(
  cwd: string,
  run: GitRunner,
  npmInstall: (cwd: string) => Promise<void>,
  before: string,
  headBefore: string,
  strategy: UpdateStrategy,
  fusionLocale?: ApplyResult['fusionLocale']
): Promise<ApplyResult> {
  const npmInstalled = packageSignature(cwd) !== before
  if (npmInstalled) await npmInstall(cwd)

  let changedPaths: string[] = []
  let effect: UpdateEffect = 'relaunch'
  try {
    const headAfter = (await run(['rev-parse', 'HEAD'], cwd)).stdout.trim()
    // Un SHA VIDE n'est pas « inchangé », c'est « inconnu » — et les deux se ressemblent
    // dangereusement : `'' === ''` concluait « rien n'a bougé », donc aucun redémarrage, donc une
    // mise à jour réellement tirée mais jamais appliquée, sous une interface qui annonce le
    // succès. Le pire des faux verts. Inconnu ⇒ redémarrage.
    if (!headBefore || !headAfter) {
      effect = 'relaunch'
    } else if (headAfter === headBefore) {
      // Rien n'a bougé (déjà à jour) : ni rechargement ni redémarrage.
      changedPaths = []
      effect = 'none'
    } else {
      const diff = await run(['diff', '--name-only', `${headBefore}..${headAfter}`], cwd)
      changedPaths = diff.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      effect = updateEffectFor(changedPaths)
    }
  } catch {
    // Liste indisponible → on ne PARIE pas : redémarrage, l'option toujours correcte.
    effect = 'relaunch'
  }
  // Une dépendance installée invalide le process en cours quoi qu'ait changé le renderer.
  if (npmInstalled && effect !== 'relaunch') effect = 'relaunch'

  return {
    ok: true,
    relaunch: effect === 'relaunch',
    reload: effect === 'reload',
    effect,
    changedPaths,
    npmInstalled,
    strategy,
    ...(fusionLocale ? { fusionLocale } : {})
  }
}

const defaultNpmInstall = (cwd: string): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(
      'npm',
      ['install'],
      { cwd, windowsHide: true, shell: true, timeout: 300_000 },
      (err) => (err ? reject(err) : resolve())
    )
  })

/**
 * POURQUOI la mise à jour a échoué — la raison de GIT, pas une corrélation.
 *
 * Vécu par l'utilisateur le 2026-08-14 (conversation « Réparer la mise à jour ») : l'app annonçait
 * « n'a pas pu s'appliquer par-dessus ton travail non committé — committe-le ou mets-le de côté »,
 * alors que git disait tout autre chose : « Diverging branches can't be fast-forwarded ». Son arbre
 * était posé sur `autowin/recovery/run-e9bba61b1111-1`, une branche de récupération portant un commit
 * propre. Committer ou stasher ne pouvait donc RIEN réparer, et il a tourné en rond.
 *
 * La faute était de choisir le message sur `dirty` : un arbre sale au moment d'un échec n'en est pas
 * la cause. On lit désormais la sortie de git, et l'arbre sale n'est retenu que si git le nomme.
 */
export function diagnostiquerEchecMaj(
  erreur: unknown,
  arbreSale: boolean,
  brancheCourante: string,
  conflits: readonly string[] = []
): string {
  const brut = erreur instanceof Error ? erreur.message : String(erreur)
  // Un CONFLIT de contenu : git le prouve par ses fichiers non fusionnés. Ses conseils (« git rebase
  // --continue ») ne sont PAS recopiés : la tentative est déjà annulée quand l'utilisateur les lit.
  if (conflits.length > 0) {
    const commit = /could not apply ([0-9a-f]{7,64})\.\.\.\s*([^\n]*)/i.exec(brut)
    const auteurLocal = commit
      ? `ton commit local « ${commit[2].trim()} » (${commit[1]})`
      : 'tes commits locaux'
    return `Conflit : origin/main et ${auteurLocal} modifient tous les deux ${conflits.join(', ')}. La tentative a été annulée et ton travail local est INTACT (aucun stash). Recliquer ne changera rien : « Faire réparer » confie ce conflit à un agent, qui le tranche en lisant les deux versions.`
  }
  const texte = brut.toLowerCase()
  const divergence =
    texte.includes('diverging branches') ||
    texte.includes('not possible to fast-forward') ||
    texte.includes('non-fast-forward')
  if (divergence) {
    const surMain = brancheCourante === 'main'
    return surMain
      ? `Ta branche « main » a divergé d'origin/main : elle porte des commits que le distant n'a pas, donc l'avance simple est impossible. Ton travail est INTACT. Pousse tes commits, ou fusionne/rebase origin/main. ${brut}`
      : `Tu n'es pas sur « main » mais sur « ${brancheCourante} », qui a divergé d'origin/main — c'est ce qui bloque, PAS ton travail non committé. Ton travail est INTACT. Bascule sur main (git checkout main), ou choisis fusionner/rebaser. ${brut}`
  }
  // L'arbre sale n'est retenu que si git l'invoque LUI-MÊME : sinon c'est une coïncidence, et
  // l'accuser envoie l'utilisateur committer pour rien — exactement le défaut corrigé ici.
  const gitBlameLArbre =
    texte.includes('local changes') ||
    texte.includes('would be overwritten') ||
    texte.includes('unstaged') ||
    texte.includes('cannot pull with rebase')
  if (arbreSale && gitBlameLArbre) {
    return `La mise à jour n'a pas pu s'appliquer par-dessus ton travail non committé — il reste INTACT. Committe-le ou mets-le de côté toi-même (git stash), puis relance. ${brut}`
  }
  // « INTACT » est une GARANTIE, pas une formule de politesse : rien n'a été stashé ni déplacé, et
  // l'utilisateur doit le lire quel que soit le motif. Un test existant l'exigeait — il a rattrapé sa
  // disparition dans ce repli, où je l'avais laissée tomber.
  return `La mise à jour a échoué; la tentative a été annulée et ton travail local est INTACT (aucun stash). Raison rapportée par git : ${brut}`
}
