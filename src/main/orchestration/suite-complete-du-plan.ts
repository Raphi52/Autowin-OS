import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, sep } from 'node:path'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import type { AppCommandBus } from '../commands/commands'
import type { MesureVerifiee } from '../commands/publication'
import type { PlafondParSilence } from '../commands/verification'
import {
  decideVerifyCommand,
  echecsDuRapport,
  ECRIT_AVANT_LA_COUPURE,
  lectureBruteDuRapport,
  raisonsDesSuitesEnEchec,
  verdictDifferentiel
} from '../commands/verify-command'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { ouvrirCopieDeBase, type CopieDeBase } from '../git/comparaison-a-la-base'
import { runDuCommit } from '../git/git-apres-fil'
import type { VerificationAvantPublication } from '../runs/run-autoclose'
import { ouvrirNodeDeLApp, type NodeDeLApp } from '../verify/node-de-l-app'
import { declareVitest, projetsImbriques } from '../verify/projet-de-tests'
import { testsCiblesDuProjet } from '../verify/tests-cibles-du-projet'
import { sansSequencesAnsi } from '../../shared/ansi'
import type { SuiteFinale } from '../../shared/plan-de-lots-contrats'

/**
 * LA SUITE DE FIN DE PLAN : jouée une fois sur le travail réuni, avant le juge. Chaque lot n'a joué que
 * les tests de ses propres fichiers ; ce qu'aucun ne couvrait se juge ici.
 *
 * Elle tourne sur une copie propre du dernier commit : le dossier partagé porte le travail en cours
 * d'autres fils, dont un rouge serait imputé au plan.
 *
 * ELLE NE JOUE QUE LES TESTS LIÉS AUX FICHIERS DU PLAN (2026-12-26). La suite entière (2 879 fichiers
 * de test dans ce dépôt) ne finissait plus sous son heure sur un poste chargé : plan-f819c2f8 est resté
 * bloqué sur « coupée au plafond de temps ». Les fichiers du plan sont ceux des commits de ses lots et de
 * son chef : 41 fichiers par 9 commits sur ce plan, quand 637 avaient changé sur main pendant sa durée. Le
 * moindre doute (aucun commit retrouvé, configuration des tests touchée) rend la suite entière : un doute
 * ne réduit jamais la couverture.
 *
 * UN FICHIER QU'AUCUN TEST NE VISE REND AUSSI LA SUITE ENTIÈRE. Il est entré avec son lot sur la promesse
 * que la fin du plan le jugerait. Seule exception : le projet dont la suite de nuit joue tout, si son dernier
 * passage est vert. Une nuit manquée ou interrompue n'a rien jugé : la suite entière se joue ici.
 */

/**
 * LES DEUX BORNES. La durée d'une suite ne suit pas son nombre de fichiers : 27 fichiers liés à un plan ont
 * mis 830 s sur un poste chargé, dont 285 s et 225 s pour deux d'entre eux, et un plafond compté par
 * fichier coupait cette suite verte à 10 min. On ne coupe donc qu'une suite muette, puis, contre celle qui
 * bavarde sans fin, à une borne totale. L'attente d'une place de tests ne compte dans aucune des deux.
 *
 * Le silence : un fichier n'écrit parfois qu'à sa fin, trois fois le plus long mesuré.
 */
export const SILENCE_MAX_MS = REGLAGES_ATTENTES.suiteDeTestsMuetteMs
/** Une sélection, ou un rejeu : les 367 fichiers liés à plan-f819c2f8 coûtaient environ 4 400 s. */
export const PLAFOND_MAX_D_UNE_SELECTION_MS = 2 * 60 * 60_000
/**
 * La suite entière : 11 511 s de tests unitaires sur quatre fils et 3 656 s de tests git lourds un à un,
 * d'après les durées que vitest garde, soit 1 h 49 sans charge ; le double laisse la place à la charge.
 */
export const PLAFOND_SUITE_COMPLETE_MS = 4 * 60 * 60_000

export interface ContexteDuPlan {
  /** Les fils chefs : leurs commits sont du travail du plan, mais ne prouvent rien de celui des lots. */
  chefs?: readonly string[]
  /** La suite de nuit joue ce projet en entier, et son dernier passage est vert (`laNuitTient`). */
  laNuitRattrape?: boolean
  /**
   * Le `node` qui joue les tests : celui de l'app, que ses tests visent. Celui du poste peut être plus
   * ancien (v20 sans `node:sqlite`) et rendre rouges, avant et après le plan, des tests jamais vraiment joués.
   */
  nodeDeLApp?: () => NodeDeLApp | undefined
}

export interface SuiteEntiereDemandee {
  /** Dit pourquoi tout se joue, à la place des doutes sur les fichiers d'un plan. */
  motif: string
}

/** La suite entière demandée pour elle-même, chaque nuit (`task-manager/suite-de-nuit.ts`). */
export const SUITE_DE_NUIT: SuiteEntiereDemandee = { motif: 'contrôle de chaque nuit' }

const bornes = (totalMs: number): PlafondParSilence => ({ silenceMs: SILENCE_MAX_MS, totalMs })

export type IssueDeSuiteComplete = SuiteFinale | { etat: 'rouge' | 'indisponible'; detail: string }

type Rate = Extract<IssueDeSuiteComplete, { etat: 'rouge' | 'indisponible' }>
/** Ce qu'un projet vert laisse à dire au juge ; `aucunTest` : rien ne s'y est joué. */
type Projet = { ok: true; detail: string; aucunTest?: true } | { ok: false; issue: Rate }

const messageDe = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const indisponible = (detail: string): Rate => ({ etat: 'indisponible', detail })

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileHorsFil('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    windowsHide: true,
    timeout: 120_000,
    // Les lignes d'import de tous les fichiers de test d'un gros dépôt : plusieurs mégaoctets.
    maxBuffer: 64 * 1024 * 1024
  })
  return stdout.trim()
}

/** `git grep` rend 1 quand rien ne correspond : ce n'est pas une panne. */
async function gitGrep(cwd: string, ...args: string[]): Promise<string> {
  try {
    return await git(cwd, 'grep', ...args)
  } catch (e) {
    if ((e as { code?: unknown }).code === 1) return ''
    throw e
  }
}

/** Le dernier commit de la branche jugée d'avant le départ du plan, ou rien s'il n'y en a pas. */
const commitDAvantLePlan = (copie: string, creeLe: number, commit: string): Promise<string> =>
  git(
    copie,
    'rev-list',
    '-1',
    '--first-parent',
    `--before=${new Date(creeLe).toISOString()}`,
    commit
  )

/** Tous, jamais « et 4 autres » : un fichier sans test que rien ne nomme, personne ne le regarde. */
const nommer = (fichiers: readonly string[]): string => fichiers.join(', ')
const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000))

/** Une suite vitest à la racine joue déjà les sous-projets ; toute autre ne connaît que le sien. */
function projetsAJouer(racine: string): string[] {
  const declare = (dossier: string): boolean => decideVerifyCommand(join(racine, dossier)).allowed
  if (declareVitest(racine)) return ['']
  return ['', ...projetsImbriques(racine)].filter(declare)
}

export async function jouerLaSuiteComplete(
  bus: AppCommandBus,
  repo: string | undefined,
  /** Départ du plan : un test déjà rouge à ce moment-là ne vient pas de lui. */
  creeLe: number,
  /** Les fils des lots : leurs commits disent quels fichiers le plan a changés. Aucun : suite entière. */
  fils: readonly string[] = [],
  /** Hors de tout plan : tout jouer. */
  entiere?: SuiteEntiereDemandee,
  /** Le fil d'un run : l'app commite un lot sous `agent <run>`, sans nommer son fil. */
  filDuRun: (run: string) => string | undefined = () => undefined,
  { chefs = [], laNuitRattrape = false, nodeDeLApp = () => ouvrirNodeDeLApp() }: ContexteDuPlan = {}
): Promise<IssueDeSuiteComplete> {
  if (!repo) return { etat: 'sans-objet', detail: 'Le plan n’est rangé dans aucun projet.' }
  if (projetsAJouer(repo).length === 0)
    return { etat: 'sans-objet', detail: 'Le projet ne déclare aucune suite de tests.' }
  const debut = Date.now()
  let copie: CopieDeBase
  try {
    copie = await ouvrirCopieDeBase(repo)
  } catch (e) {
    return indisponible(`copie propre de la branche réunie impossible : ${messageDe(e)}`)
  }
  let node: NodeDeLApp | undefined
  try {
    node = nodeDeLApp()
    const commit = await git(copie.chemin, 'rev-parse', 'HEAD')
    const projets = projetsAJouer(copie.chemin)
    if (projets.length === 0) return indisponible('la branche réunie ne déclare plus aucune suite')
    const portee: Portee = entiere
      ? { suiteEntiere: entiere.motif }
      : await porteeDuPlan(copie.chemin, commit, creeLe, fils, filDuRun, chefs)
    const details: string[] = 'fichiers' in portee ? [portee.resume] : []
    let joues = 0
    for (const projet of projets) {
      const duProjet: Portee =
        'fichiers' in portee
          ? { ...portee, fichiers: fichiersDuProjet(portee.fichiers, projet, projets) }
          : portee
      const vu = await jouerUnProjet(
        bus,
        copie.chemin,
        repo,
        projet,
        creeLe,
        commit,
        duProjet,
        laNuitRattrape,
        node
      )
      const duree = `Durée : ${minutes(Date.now() - debut)} min environ.`
      if (!vu.ok) return { ...vu.issue, detail: `${vu.issue.detail} ${duree}` }
      details.push(vu.detail)
      if (!vu.aucunTest) joues++
    }
    // Zéro test joué n'est jamais un vert : le juge sait qu'aucun test n'a regardé ces fichiers.
    if (!joues) return { etat: 'sans-objet', detail: details.join(' ') }
    const duree = minutes(Date.now() - debut)
    return { etat: 'verte', commit, detail: `${details.join(' ')} Durée : ${duree} min environ.` }
  } catch (e) {
    return indisponible(messageDe(e))
  } finally {
    node?.fermer()
    await copie.fermer()
  }
}

/** Les fichiers du plan, ou la suite entière et pourquoi. */
type Portee = { fichiers: string[]; resume: string } | { suiteEntiere: string }

/**
 * Les fichiers des commits des lots et du chef, entre le commit d'avant le plan et celui jugé, supprimés
 * compris : sujet qui finit par le fil de l'un d'eux, `(conv-NNN)`, ou commit posé par l'app pour un run de ce fil. Un
 * run que plus rien n'attribue est gardé : trop couvrir coûte des minutes, l'oublier rend un faux vert.
 * Pas tout le diff depuis le départ : main reçoit pendant ce temps le travail d'autres fils, que le plan
 * n'a pas à rejouer.
 */
async function porteeDuPlan(
  copie: string,
  commit: string,
  creeLe: number,
  fils: readonly string[],
  filDuRun: (run: string) => string | undefined,
  chefs: readonly string[]
): Promise<Portee> {
  if (!fils.length) return { suiteEntiere: 'aucun lot du plan n’a de fil' }
  const avant = await commitDAvantLePlan(copie, creeLe, commit)
  // `--grep` trie déjà dans git ; le sujet est relu ici, car le fil peut aussi être cité dans un corps.
  const journal = await git(
    copie,
    'log',
    '--no-merges',
    '--no-renames',
    '--name-only',
    '--format=%x00%s',
    '-F',
    ...[...fils, ...chefs, 'agent '].map((motif) => `--grep=${motif}`),
    avant ? `${avant}..${commit}` : commit
  )
  const fichiers = new Set<string>()
  const retrouves = new Set<string>()
  let commits = 0
  let duChef = 0
  let sansFil = 0
  for (const bloc of journal.split('\0').slice(1)) {
    const [sujet = '', ...noms] = bloc.split(/\r?\n/)
    const run = runDuCommit(sujet)
    const filDuCommit = run && filDuRun(run)
    const marque = run
      ? filDuCommit
        ? [filDuCommit]
        : []
      : (/\(([^()]*)\)\s*$/.exec(sujet)?.[1].split(/[\s,;]+/) ?? [])
    const siens = marque.filter((m) => fils.includes(m))
    if (run && !filDuCommit) sansFil++
    else if (siens.length) commits++
    else if (marque.some((m) => chefs.includes(m))) duChef++
    else continue
    for (const fil of siens) retrouves.add(fil)
    for (const nom of noms) if (nom.trim()) fichiers.add(nom.trim())
  }
  if (!commits || !fichiers.size)
    return {
      suiteEntiere: `aucun commit des lots (${nommer(fils)}) retrouvé depuis le départ du plan`
    }
  const absents = fils.filter((fil) => !retrouves.has(fil))
  return {
    fichiers: [...fichiers].sort(),
    resume:
      `Fichiers du plan : ${fichiers.size}, changés par ${commits + duChef} commits de ses lots${duChef ? ' et du chef' : ''}.` +
      (sansFil ? ` Compris ${sansFil} commits d’agents dont le fil est inconnu.` : '') +
      (absents.length ? ` Aucun commit retrouvé pour ${nommer(absents)}.` : '')
  }
}

/** Ceux du projet, relatifs à son dossier ; la racine garde ce qu'aucun autre projet joué ne contient. */
function fichiersDuProjet(fichiers: string[], projet: string, projets: string[]): string[] {
  if (projet)
    return fichiers.filter((f) => f.startsWith(`${projet}/`)).map((f) => f.slice(projet.length + 1))
  return fichiers.filter((f) => !projets.some((p) => p && f.startsWith(`${p}/`)))
}

async function jouerUnProjet(
  bus: AppCommandBus,
  copie: string,
  repo: string,
  projet: string,
  creeLe: number,
  commit: string,
  portee: Portee,
  laNuitRattrape: boolean,
  node: NodeDeLApp | undefined
): Promise<Projet> {
  const dossier = join(copie, projet)
  const binDuDepot = join(repo, projet, 'node_modules', '.bin')
  // Le même `node` joue le plan et le commit d'avant lui (`dejaRougesAvant`) : un rouge qui ne vient que
  // du Node n'est jamais mis sur le compte du plan.
  const totalPour = (suites: readonly string[]): number =>
    suites.length ? PLAFOND_MAX_D_UNE_SELECTION_MS : PLAFOND_SUITE_COMPLETE_MS
  const mesurer = (suites: readonly string[]): Promise<MesureVerifiee> =>
    bus.mesurerAvecRapport(
      dossier,
      suites,
      node ? [node.dossier, binDuDepot] : binDuDepot,
      undefined,
      bornes(totalPour(suites))
    )
  const choix =
    'fichiers' in portee ? await choisir(bus, dossier, portee.fichiers, laNuitRattrape) : portee
  const prefixe = (detail: string): string => (projet ? `${projet}/ — ${detail}` : detail)
  if ('fini' in choix)
    return choix.fini.ok
      ? { ...choix.fini, detail: prefixe(choix.fini.detail) }
      : { ok: false, issue: { ...choix.fini.issue, detail: prefixe(choix.fini.issue.detail) } }
  const selection = 'tests' in choix ? choix : undefined
  const aJouer = selection?.tests ?? []
  const limites = `Coupée seulement après ${minutes(SILENCE_MAX_MS)} min de silence ou ${minutes(totalPour(aJouer))} min en tout.`
  // Ce que le juge doit savoir de ce qui a été joué : la sélection et ce qu'elle laisse, ou pourquoi tout,
  // et sous quel Node.
  const etendue =
    ('tests' in choix
      ? `${choix.tests.length} fichiers de test liés aux ${choix.fichiers} fichiers du plan ` +
        '(les siens et ceux qui en importent un directement, pas ceux qui ne l’atteignent que de proche en proche), ' +
        `pas la suite entière (${choix.total} fichiers de test). ${limites}` +
        (choix.sansTest.length ? ` Sans test lié : ${nommer(choix.sansTest)}${A_LA_NUIT}.` : '')
      : `Suite entière : ${choix.suiteEntiere}. ${limites}`) +
    ` Joué sous ${node ? node.libelle : 'le node du poste'}.`
  const avecEtendue = (detail: string): string =>
    /[.!?]$/.test(detail) ? `${detail} ${etendue}` : `${detail}. ${etendue}`
  const rate = (etat: Rate['etat'], detail: string): Projet => ({
    ok: false,
    issue: { etat, detail: prefixe(avecEtendue(detail)) }
  })
  const vert = (detail: string): Projet => ({ ok: true, detail: avecEtendue(detail) })
  const mesure = await mesurer(aJouer)
  const nom = projet ? `${mesure.command} (${projet}/)` : mesure.command
  if (!mesure.allowed) return rate('indisponible', mesure.reason ?? 'suite non lancée')
  if (mesure.exitCode === null) return rate('indisponible', `${nom} : ${sansVerdict(mesure)}.`)
  if (!declareVitest(dossier))
    return mesure.ok
      ? vert(`${nom} : code 0.`)
      : rate('rouge', `${nom} : code ${mesure.exitCode}. ${finDeSortie(mesure.output)}`)

  const rapport = echecsDuRapport(mesure.rapport)
  if (mesure.ok)
    return rapport.concluant && rapport.testsJoues > 0
      ? vert(`${nom} : ${rapport.testsJoues} tests verts.`)
      : rate('indisponible', `${nom} : code 0 sans aucun test joué`)
  if (!mesure.rapport)
    return rate(
      'indisponible',
      `${nom} : code ${mesure.exitCode}, aucun rapport. ${finDeSortie(mesure.output)}`
    )

  const versRelatif = (f: string): string =>
    (isAbsolute(f) ? relative(dossier, f) : f).split(sep).join('/')
  const suitesRouges = (m: MesureVerifiee): string[] => [
    ...new Set((lectureBruteDuRapport(m.rapport)?.suitesEnEchec ?? []).map(versRelatif))
  ]
  const joues = lectureBruteDuRapport(mesure.rapport)?.testsJoues ?? 0
  const rouges = suitesRouges(mesure)
  if (!rouges.length) return rate('rouge', `${nom} : code ${mesure.exitCode} sans test nommé`)

  // La copie et son rapport partent avec elle : sans ce message, la cause d'un instable est perdue.
  const raisons = new Map(
    [...raisonsDesSuitesEnEchec(mesure.rapport)].map(([f, raison]) => [versRelatif(f), raison])
  )
  const avecRaison = (f: string): string => (raisons.has(f) ? `${f} (${raisons.get(f)})` : f)

  // Même règle qu'à l'envoi (`verifierLaPortee`) : rouge sous charge, vert seul, donc nommé sans bloquer.
  const seules = await mesurer(rouges)
  if (!seules.allowed || seules.exitCode === null)
    return rate(
      'rouge',
      `${nom} : ${rouges.join(', ')} (rejeu isolé impossible : ${sansVerdict(seules)})`
    )
  if (seules.ok) {
    const lu = echecsDuRapport(seules.rapport)
    return lu.concluant && lu.testsJoues > 0
      ? vert(
          `${nom} : ${joues} tests. Rouges sous charge, verts rejoués seuls : ${rouges.map(avecRaison).join(', ')}.`
        )
      : rate('rouge', `${nom} : ${rouges.join(', ')} (rejeu isolé sans test joué)`)
  }
  const encore = suitesRouges(seules)
  if (!encore.length) return rate('rouge', `${nom} : ${rouges.join(', ')}`)

  const instables = rouges.filter((s) => !encore.includes(s))
  const anciens = await dejaRougesAvant(copie, dossier, encore, seules, mesurer, creeLe, commit)
  const nouveaux = encore.filter((s) => !anciens.includes(s))
  if (nouveaux.length) return rate('rouge', `${nom} : ${nouveaux.join(', ')}`)
  return vert(
    `${nom} : ${joues} tests. Déjà rouges avant le plan : ${anciens.join(', ')}.` +
      (instables.length ? ` Verts rejoués seuls : ${instables.map(avecRaison).join(', ')}.` : '')
  )
}

/** Ce qui se joue dans un projet : une sélection, la suite entière, ou une issue déjà rendue. */
type Choix =
  | { tests: string[]; sansTest: string[]; total: number; fichiers: number }
  | { suiteEntiere: string }
  | { fini: Projet }

/** Dit au juge qui regardera ce que la sélection laisse. */
const A_LA_NUIT = ' : la suite de nuit en jugera'

const suiteEntierePour = (sansTest: readonly string[]): Choix => ({
  suiteEntiere: `aucun test ne vise ${nommer(sansTest)}`
})

async function choisir(
  bus: AppCommandBus,
  dossier: string,
  fichiers: string[],
  laNuitRattrape: boolean
): Promise<Choix> {
  if (!fichiers.length)
    return { fini: { ok: true, aucunTest: true, detail: 'aucun fichier du plan dans ce projet.' } }
  const configuration = await configurationTouchee(dossier, fichiers)
  if (configuration)
    return {
      suiteEntiere: `${configuration} touché, il change la façon dont tous les tests tournent`
    }
  if (!declareVitest(dossier)) {
    const cibles = await testsCiblesDuProjet(
      bus,
      dossier,
      fichiers,
      bornes(PLAFOND_MAX_D_UNE_SELECTION_MS)
    )
    if (!cibles) return { suiteEntiere: 'le projet ne déclare ni vitest ni test:cibles' }
    if (!laNuitRattrape && 'sansTest' in cibles && cibles.sansTest?.length)
      return suiteEntierePour(cibles.sansTest)
    return { fini: issueDesTestsCibles(cibles, fichiers) }
  }
  const lies = await testsLies(dossier, fichiers)
  if (!laNuitRattrape && lies.sansTest.length) return suiteEntierePour(lies.sansTest)
  if (!lies.tests.length)
    return {
      fini: {
        ok: true,
        aucunTest: true,
        detail: `Aucun test lié aux ${fichiers.length} fichiers du plan : ${nommer(fichiers)}. La suite entière n’a pas été jouée ici${A_LA_NUIT}.`
      }
    }
  return { ...lies, fichiers: fichiers.length }
}

/** Le verdict de `test:cibles` (`tests-cibles-du-projet.ts`), dit au juge comme une sélection. */
function issueDesTestsCibles(v: VerificationAvantPublication, fichiers: string[]): Projet {
  const sansTest =
    'sansTest' in v && v.sansTest?.length
      ? ` Sans test ciblé : ${nommer(v.sansTest)}${A_LA_NUIT}.`
      : ''
  switch (v.statut) {
    case 'vert':
      return {
        ok: true,
        detail: `${v.commande} : ${v.testsJoues} fichiers de test ciblés verts pour les ${fichiers.length} fichiers du plan, pas la suite entière.${sansTest}`
      }
    case 'sans-objet':
      return {
        ok: true,
        aucunTest: true,
        detail: `Aucun test ciblé du projet ne couvre les ${fichiers.length} fichiers du plan : ${nommer(fichiers)}${A_LA_NUIT}.`
      }
    case 'echec':
      return { ok: false, issue: { etat: 'rouge', detail: `${v.commande} : ${v.detail}` } }
    case 'non-verifie':
      return { ok: false, issue: indisponible(v.raison) }
  }
}

/** Fichiers de test (motif par défaut de vitest) et fichiers de code, que des imports relient. */
const FICHIER_DE_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
/** `from '…'`, `import '…'`, `import('…')`, `require('…')` relatifs, comme `garde-commit-module-supprime.mjs`. */
const IMPORT_RELATIF = /\b(?:from|import|require)\s*\(?\s*['"](\.{1,2}\/[^'"]*)['"]/g

/** Les fichiers qu'un chemin relatif peut désigner, depuis `depuis` (relatif au projet). */
function candidats(depuis: string, specificateur: string): string[] {
  const base = posix.normalize(posix.join(posix.dirname(depuis), specificateur))
  const sansExtension = base.replace(/\.[cm]?jsx?$/, '')
  return [
    base,
    ...EXTENSIONS.flatMap((e) => [base + e, sansExtension + e]),
    ...EXTENSIONS.map((e) => `${base}/index${e}`)
  ]
}

/**
 * LES TESTS LIÉS : ceux du plan, et ceux qui importent DIRECTEMENT un de ses fichiers. Pas la fermeture
 * des imports que suit `vitest related` : mesuré le 2026-12-26 sur plan-f819c2f8, elle retient 1 561
 * des 2 879 fichiers de test, parce que `os.ts`, `commands.ts`, `index.ts` et `worktree-manager.ts` sont
 * importés presque partout, et elle a tourné 100 min sans finir ; la règle directe en retient 367.
 *
 * Un fichier qui n'est pas du code (`.css`, `.md`…) n'est importé par aucun test : ceux qui le LISENT le
 * nomment, et c'est par son nom qu'ils sont retenus.
 */
async function testsLies(
  dossier: string,
  fichiers: readonly string[]
): Promise<{ tests: string[]; sansTest: string[]; total: number }> {
  const plan = new Set(fichiers)
  const motifs = ['*.test.*', '*.spec.*']
  const tous = (await git(dossier, 'ls-files', '--', ...motifs))
    .split('\n')
    .filter((f) => FICHIER_DE_TEST.test(f))
  const retenus = new Set(tous.filter((t) => plan.has(t)))
  const couverts = new Set<string>(retenus)
  const retenir = (test: string, fichier: string): void => {
    if (!FICHIER_DE_TEST.test(test)) return
    retenus.add(test)
    couverts.add(fichier)
  }
  // Toutes les lignes d'import relatif des tests, en un passage : `-z` sépare le chemin de la ligne.
  const imports = await gitGrep(dossier, '-z', '-I', '-E', '-e', `['"]\\.\\.?/`, '--', ...motifs)
  for (const ligne of imports.split('\n')) {
    const [test = '', texte = ''] = ligne.split('\0')
    for (const s of texte.matchAll(IMPORT_RELATIF)) {
      const vise = candidats(test, s[1]).find((c) => plan.has(c))
      if (vise) retenir(test, vise)
    }
  }
  const autres = fichiers.filter((f) => !CODE.test(f))
  for (let i = 0; i < autres.length; i += 200) {
    const parNom = new Map<string, string[]>()
    for (const f of autres.slice(i, i + 200))
      parNom.set(posix.basename(f), [...(parNom.get(posix.basename(f)) ?? []), f])
    const args = [...parNom.keys()].flatMap((nom) => ['-e', nom])
    const nommes = await gitGrep(dossier, '-z', '-I', '-o', '-F', ...args, '--', ...motifs)
    for (const ligne of nommes.split('\n')) {
      const [test = '', nom = ''] = ligne.split('\0')
      for (const f of parNom.get(nom) ?? []) retenir(test, f)
    }
  }
  return {
    tests: [...retenus].sort(),
    sansTest: fichiers.filter((f) => !couverts.has(f) && !FICHIER_DE_TEST.test(f)),
    total: tous.length
  }
}

/**
 * Ce qui change la façon dont TOUS les tests tournent : dépendances, configuration de TypeScript ou de
 * vitest, et la préparation des tests que cette configuration nomme (`setupFiles`, `globalSetup`, son
 * séquenceur), avec ce qu'elle importe.
 */
const CONFIGURATION_DES_TESTS =
  /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|[jt]sconfig[^/]*\.json|(?:vitest|vite)\.[^/]*\.[cm]?[jt]s)$/
const CHEMIN_RELATIF_CITE = /['"](\.{1,2}\/[^'"\s]+)['"]/g

async function configurationTouchee(
  dossier: string,
  fichiers: string[]
): Promise<string | undefined> {
  const directe = fichiers.find((f) => CONFIGURATION_DES_TESTS.test(posix.basename(f)))
  if (directe) return directe
  const estUnFichier = (f: string): Promise<boolean> =>
    stat(join(dossier, f)).then(
      (s) => s.isFile(),
      () => false
    )
  const vus = new Set<string>()
  const aLire = (await readdir(dossier)).filter(
    (f) => CONFIGURATION_DES_TESTS.test(f) && CODE.test(f)
  )
  while (aLire.length) {
    const f = aLire.pop()!
    if (vus.has(f)) continue
    // Une préparation qui atteint des milliers de fichiers : impossible d'en exclure un, donc tout.
    if (vus.size >= 2_000) return 'la préparation des tests (plus de 2 000 fichiers)'
    vus.add(f)
    // Un import de types ne s'exécute pas : il ne prépare rien.
    const texte = (await readFile(join(dossier, f), 'utf8').catch(() => '')).replace(
      /\b(?:import|export)\s+type\b[^;]*?from\s*['"][^'"]*['"]/g,
      ''
    )
    for (const s of texte.matchAll(CHEMIN_RELATIF_CITE))
      for (const c of candidats(f, s[1]))
        if (await estUnFichier(c)) {
          aLire.push(c)
          break
        }
  }
  return fichiers.find((f) => vus.has(f))
}

/**
 * Les suites dont AUCUN échec n'est nouveau depuis le départ du plan. La même copie est posée sur l'ancien
 * commit puis rendue : l'identité d'un échec contient son chemin. Le moindre doute (pas de commit d'avant,
 * mesure coupée, comparaison non concluante) ne blanchit personne.
 */
async function dejaRougesAvant(
  copie: string,
  dossier: string,
  suites: readonly string[],
  apres: MesureVerifiee,
  mesurer: (suites: readonly string[]) => Promise<MesureVerifiee>,
  creeLe: number,
  commit: string
): Promise<string[]> {
  const avant = await commitDAvantLePlan(copie, creeLe, commit)
  if (!avant || avant === commit) return []
  await git(copie, 'checkout', '-q', '--detach', avant)
  try {
    const communes = suites.filter((s) => existsSync(join(dossier, s)))
    if (communes.length !== suites.length) return []
    const mesure = await mesurer(communes)
    if (!mesure.allowed || mesure.exitCode === null || mesure.ok) return []
    const fichierDe = (identite: string): string => {
      const f = identite.split(' > ')[0]
      return (isAbsolute(f) ? relative(dossier, f) : f).split(sep).join('/')
    }
    // Le rejeu portait aussi les instables, verts depuis : la base ne les rejoue pas, et un périmètre
    // différent rendait la comparaison impossible, donc un rouge ancien imputé au plan.
    const rejeu = echecsDuRapport(apres.rapport)
    const fichiers = new Set([...rejeu.fichiers].filter((f) => suites.includes(fichierDe(f))))
    const verdict = verdictDifferentiel(
      false,
      { ...rejeu, fichiers },
      echecsDuRapport(mesure.rapport)
    )
    if (!verdict.concluant) return []
    const nouvelles = new Set(verdict.nouvelles.map(fichierDe))
    const connus = new Set(verdict.preexistants.map(fichierDe))
    return suites.filter((s) => connus.has(s) && !nouvelles.has(s))
  } finally {
    await git(copie, 'checkout', '-q', '--detach', commit)
  }
}

/** Pourquoi une mesure n'a pas de code de sortie, et où la suite en était. Jamais relu comme un résultat. */
function sansVerdict(m: MesureVerifiee): string {
  if (!m.coupure)
    return m.reason ?? `aucun code de sortie, ${finDeSortie(m.output) || 'aucune sortie'}`
  const enCours = m.enCoursALaCoupure ?? []
  // Sans le préambule du plafond, qui parle de la coupure et non de la suite. Absent : rien n'était écrit.
  const debut = m.output.indexOf(ECRIT_AVANT_LA_COUPURE)
  const ecrit = debut < 0 ? '' : finDeSortie(m.output.slice(debut + ECRIT_AVANT_LA_COUPURE.length))
  return (
    m.coupure +
    (enCours.length ? `. Commencés et jamais finis : ${nommer(enCours)}` : '') +
    (ecrit ? `. Dernières lignes avant la coupure : ${ecrit}` : '')
  )
}

/** Les dernières lignes : c'est là qu'une suite nomme ses tests en échec. */
function finDeSortie(sortie: string): string {
  return sansSequencesAnsi(sortie)
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-12)
    .join(' | ')
    .slice(-1_000)
}
