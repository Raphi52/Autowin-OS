/**
 * Auto-démarrage du brain_server local (loopback :8765) quand le preflight le trouve ROUGE.
 *
 * brain_server.py est un service Python EXTERNE (tooling du Brain, cf. README). L'app ne le
 * packageait pas ; ici on tente de le LANCER localement s'il est absent — jamais de le tuer/redémarrer
 * (127.0.0.1 = instance PAR MACHINE ; une instance vivante ne doit pas être touchée, cf. mémoire).
 *
 * Garde anti-doublon : on ping AVANT de spawn (déjà up → no-op) et on ne tente qu'UNE fois par session.
 * Chemin du tooling : config de l'installation locale, avec `AUTOWIN_BRAIN_TOOLING` comme override.
 * Le partage GED n'est utilisé que comme racine de données.
 */
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  sharedBrainPort,
  sharedBrainRoot,
  sharedBrainStateRoot,
  sharedBrainTooling,
  autowinOwnBrainRoot,
  lireReglage,
  racineBrainChoisie
} from './brain-paths'
import { identiteBrain, recopierNomsHistoriques } from '../profil/identite-entreprise'
import { lancerDetacheHorsFil, type OptionsDeLancementDetache } from '../gel/lancement-hors-fil'

// Le chemin du tooling vient de la SOURCE UNIQUE `brain-paths.ts` et reste distinct du corpus partagé.

export interface BrainLaunchResult {
  status: 'already-up' | 'starting' | 'unavailable'
  detail: string
}

/** On conserve les refus historiques de chemins ambigus sur Windows, même sans shell. */
export const CMD_UNSAFE: RegExp = /[&|^<>()"%!\r\n]/

/** Le script est absolu, sans dépendance au répertoire courant sur un partage. */
function isUncPath(path: string): boolean {
  return /^[\\/]{2}[^\\/]/.test(path)
}

export interface BrainLaunchCommand {
  bin: string
  args: string[]
  /** `undefined` = on n'impose aucun cwd (voir isUncPath) ; le script est passé en ABSOLU. */
  cwd?: string
}

/** Interpréteur sans fenêtre pour le lanceur lui-même. Ses enfants sont traités séparément. */
export function windowlessPython(python: string, exists: (p: string) => boolean = existsSync): string {
  const gui = python.replace(/python\.exe$/i, 'pythonw.exe')
  return gui !== python && exists(gui) ? gui : python
}

/** L'interpréteur à lancer, et ce qu'il faut lui donner pour retrouver les paquets du venv. */
export interface WindowlessInterpreter {
  bin: string
  /** site-packages du venv — à passer en PYTHONPATH quand on court-circuite le relais uv. */
  venvSitePackages?: string
}

const cfgDuVenv = (python: string): string => join(dirname(dirname(python)), 'pyvenv.cfg')

/** `pyvenv.cfg` déjà lus hors du fil de la fenêtre (`lireLeVenvDAvance`), par chemin. */
const venvsLusDAvance = new Map<string, string>()

/**
 * Lit `pyvenv.cfg` SANS tenir la fenêtre, pour que `resolveWindowlessInterpreter` n'ait plus à le faire :
 * à attendre avant chaque lancement du Brain. Relu à chaque fois : un venv recréé change de Python.
 */
export async function lireLeVenvDAvance(python: string): Promise<void> {
  const cfg = cfgDuVenv(python)
  const contenu = await readFile(cfg, 'utf8').catch(() => undefined)
  if (contenu === undefined) venvsLusDAvance.delete(cfg)
  else venvsLusDAvance.set(cfg, contenu)
}

/**
 * UV NE RESPECTE PAS LE CONTRAT DE `pythonw.exe` — mesure du 2026-09-14, console constatée à l'écran.
 *
 * Dans un venv créé par uv, `Scripts/python.exe` et `Scripts/pythonw.exe` sont deux copies OCTET POUR
 * OCTET du même relais, compilé en sous-système CONSOLE ; ce relais lance ensuite le `python.exe`
 * (console lui aussi) de l'interpréteur de base. Windows alloue donc une fenêtre, malgré `pythonw`,
 * `windowsHide` et `start /b`. Défaut public : https://github.com/astral-sh/uv/issues/19226 —
 * observé ici en direct : pythonw.exe du venv (PID parent) avec un python.exe enfant portant le même
 * script.
 *
 * On court-circuite donc le relais : on lit `pyvenv.cfg`, et si le venv est marqué `uv = …` on vise
 * le VRAI `pythonw.exe` de l'interpréteur de base (`home`). Cet interpréteur n'active pas le venv
 * tout seul, d'où le site-packages rendu à côté : c'est la seule façon de garder les paquets.
 *
 * Hors venv uv, rien ne change : on garde `windowlessPython`, qui suffit à un venv standard.
 */
export function resolveWindowlessInterpreter(
  python: string,
  deps: { exists?: (p: string) => boolean; read?: (p: string) => string } = {}
): WindowlessInterpreter {
  const exists = deps.exists ?? existsSync
  const read =
    deps.read ?? ((p: string): string => venvsLusDAvance.get(p) ?? readFileSync(p, 'utf8'))
  const gui = windowlessPython(python, exists)
  const cfg = cfgDuVenv(python)
  const venv = dirname(cfg)
  if (!exists(cfg)) return { bin: gui }
  let contenu: string
  try {
    contenu = read(cfg)
  } catch {
    return { bin: gui }
  }
  // Marqueur écrit par uv lui-même dans pyvenv.cfg : c'est LUI qui signe des relais console.
  if (!/^[ \t]*uv[ \t]*=/m.test(contenu)) return { bin: gui }
  const home = /^[ \t]*home[ \t]*=[ \t]*(.+?)[ \t]*$/m.exec(contenu)?.[1]
  if (!home) return { bin: gui }
  const baseGui = join(home, 'pythonw.exe')
  if (!exists(baseGui)) return { bin: gui }
  return { bin: baseGui, venvSitePackages: join(venv, 'Lib', 'site-packages') }
}

/**
 * Sous pythonw, le serveur n'a aucune console à transmettre. Chaque whoami / icacls de
 * brain_auth peut alors ouvrir sa propre fenêtre (six appels par serveur).
 * Avec CREATE_NO_WINDOW, python.exe partage une console invisible avec ses enfants.
 * Ne pas ajouter DETACHED_PROCESS qui annulerait ce drapeau. Le relais isolé ferme les handles
 * hérités d'Electron, notamment son port DevTools, et attend uniquement la curation.
 * https://learn.microsoft.com/windows/win32/procthread/process-creation-flags
 * https://docs.python.org/3/library/subprocess.html#subprocess.Popen
 */
const LANCEUR_WINDOWS = `import subprocess, sys
enfant = subprocess.Popen(
    sys.argv[2:], close_fds=True, creationflags=subprocess.CREATE_NO_WINDOW,
    stdin=subprocess.DEVNULL, stdout=sys.stdout or subprocess.DEVNULL, stderr=subprocess.STDOUT
)
if sys.argv[1] == "attendre":
    sys.exit(enfant.wait())`

/** Le programme est fixe. Tous les chemins restent des arguments séparés, même avec des espaces. */
export function buildBrainLaunchCommand(
  tooling: string,
  python: string,
  script: string,
  platform: string = process.platform,
  attendre = false
): BrainLaunchCommand | null {
  const cwd = isUncPath(tooling) ? undefined : tooling
  if (platform !== 'win32') return { bin: python, args: [script], cwd }
  if (CMD_UNSAFE.test(python) || CMD_UNSAFE.test(script)) return null
  const consolePython = python.replace(/pythonw\.exe$/i, 'python.exe')
  return {
    bin: python,
    args: [
      '-I',
      '-S',
      '-c',
      LANCEUR_WINDOWS,
      attendre ? 'attendre' : 'serveur',
      consolePython,
      script
    ],
    cwd
  }
}

/**
 * Tentatives BORNÉES par session, pas une seule.
 *
 * Défaut mesuré le 2026-09-03 : une tentative unique avait été posée pour ne pas spammer de spawns
 * pendant le backoff de re-probe. Conséquence observée dans `dev-app-stdout.log` — l'app tente à
 * 08:43 (« starting »), le service meurt pendant son warm-up, et les 7 re-sondes suivantes rendent
 * « démarrage déjà tenté cette session » : le Brain est resté INJOIGNABLE pendant toute la session,
 * sans autre issue qu'un démarrage à la main. Un seul essai n'est pas une garde anti-spam, c'est un
 * verrou d'échec définitif.
 *
 * Le vrai anti-spam est un DÉLAI entre deux essais (le warm-up fastembed dure ~30-40 s : re-spawner
 * avant lui créerait un doublon inutile) plus un PLAFOND d'essais (si trois spawns meurent, le
 * problème n'est pas le timing et re-spawner en boucle ne le résoudra pas).
 */
/*
 * UN COMPTEUR PAR SERVEUR, rangé par PORT (2026-10-28) : le Brain perso tourne sur son
 * propre port à côté de celui de l'équipe. Un compteur unique aurait fait payer à l'un les essais
 * ratés de l'autre.
 */
const tentatives = new Map<string, { attempts: number; lastAttemptAt: number }>()

function cleTentative(env: NodeJS.ProcessEnv): string {
  try {
    return sharedBrainPort(env)
  } catch {
    return 'origine-invalide'
  }
}

/** Plafond d'essais par session : au-delà, le défaut n'est pas un problème de timing. */
export const MAX_BRAIN_LAUNCH_ATTEMPTS = 3
/** Délai minimal entre deux essais : couvre le warm-up fastembed (~30-40 s) avec une marge. */
export const BRAIN_LAUNCH_COOLDOWN_MS = 90_000

export interface BrainRuntimePaths {
  tooling: string
  python: string
  brainRoot: string
}

interface InstalledBrainConfig {
  brain_root?: unknown
  code_root?: unknown
  python?: unknown
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * Resout le code et Python depuis l'installation locale de confiance. La racine GED ne sert que
 * de corpus : elle ne doit jamais redevenir une source de code executable.
 */
export function resolveBrainRuntime(env: NodeJS.ProcessEnv = process.env): BrainRuntimePaths {
  const stateRoot = sharedBrainStateRoot(env)
  let config: InstalledBrainConfig = {}
  if (stateRoot) {
    try {
      config = JSON.parse(readFileSync(join(stateRoot, 'config.json'), 'utf8')) as InstalledBrainConfig
    } catch {
      // Installation inachevee ou configuration absente : les chemins locaux par defaut restent
      // valides et ensureBrainServerStarted verifiera l'existence des fichiers avant tout spawn.
    }
  }

  const explicitLegacyTooling = nonEmptyString(env.AUTOWIN_BRAIN_TOOLING)
  const tooling = explicitLegacyTooling
    ?? lireReglage(env, 'AUTOWIN_BRAIN_CODE_ROOT')
    ?? nonEmptyString(config.code_root)
    ?? sharedBrainTooling(env)
  const python = lireReglage(env, 'AUTOWIN_BRAIN_PYTHON')
    ?? nonEmptyString(config.python)
    ?? (explicitLegacyTooling
      ? join(explicitLegacyTooling, '.venv', 'Scripts', 'python.exe')
      : stateRoot
        ? join(stateRoot, '.venv', 'Scripts', 'python.exe')
        : '')
  // Le Brain PROPRE a Autowin prime sur l'ancien nom de `AUTOWIN_BRAIN_ROOT` herite d'un autre Brain du poste
  // (constate le 2026-09-25) : voir `autowinOwnBrainRoot`.
  // Le dossier choisi dans les Réglages passe devant : c'est CE serveur qui écrit les notes déposées,
  // il doit servir le même dossier que celui que l'app lit (`racineBrainChoisie`).
  const brainRoot = racineBrainChoisie(env)
    ?? autowinOwnBrainRoot(env)
    ?? lireReglage(env, 'AUTOWIN_BRAIN_ROOT')
    ?? nonEmptyString(config.brain_root)
    ?? sharedBrainRoot(env)
  return { tooling, python, brainRoot }
}

/**
 * Réarme les tentatives (ex. brain repassé up puis re-tombé, ou déclenchement manuel explicite).
 * Sans `env` : tous les serveurs ; avec : seulement celui de ce port.
 */
export function resetBrainLaunchAttempt(env?: NodeJS.ProcessEnv): void {
  if (env) tentatives.delete(cleTentative(env))
  else tentatives.clear()
}

/** Crée le processus détaché. Par défaut hors du fil principal : voir `lancement-hors-fil.ts`. */
export type LanceurDetache = (
  bin: string,
  args: string[],
  options: OptionsDeLancementDetache
) => unknown

/**
 * S'assure que le brain_server tourne : si `isUp()` répond, no-op ; sinon tente un spawn détaché.
 * `lancer` injectable pour test. Ne throw jamais.
 */
export async function ensureBrainServerStarted(
  isUp: () => Promise<boolean>,
  env: NodeJS.ProcessEnv = process.env,
  lancer: LanceurDetache = lancerDetacheHorsFil,
  now: () => number = Date.now
): Promise<BrainLaunchResult> {
  try {
    if (await isUp()) {
      resetBrainLaunchAttempt(env) // il tourne → réarme pour une éventuelle chute future
      return { status: 'already-up', detail: 'brain_server déjà joignable' }
    }
  } catch {
    /* ping en erreur = traité comme down */
  }
  const cle = cleTentative(env)
  const etat = tentatives.get(cle) ?? { attempts: 0, lastAttemptAt: 0 }
  const { attempts, lastAttemptAt } = etat
  if (attempts >= MAX_BRAIN_LAUNCH_ATTEMPTS) {
    return {
      status: 'unavailable',
      detail: `${attempts} démarrages tentés sans succès cette session — le service ne tient pas, voir %LOCALAPPDATA%\\${identiteBrain(env).dossierLocal}\\server-err.log`
    }
  }
  const sinceLast = now() - lastAttemptAt
  if (attempts > 0 && sinceLast < BRAIN_LAUNCH_COOLDOWN_MS) {
    const reste = Math.ceil((BRAIN_LAUNCH_COOLDOWN_MS - sinceLast) / 1000)
    return {
      status: 'unavailable',
      detail: `démarrage n°${attempts} en cours de warm-up — nouvel essai dans ${reste} s`
    }
  }
  const runtime = resolveBrainRuntime(env)
  const { tooling, python } = runtime
  const script = join(tooling, 'brain_server.py')
  if (!tooling || !python) {
    return {
      status: 'unavailable',
      detail: 'runtime Brain local non configure — relancer install.ps1 depuis le clone Hermes-Brain de confiance'
    }
  }
  if (!existsSync(python)) {
    return { status: 'unavailable', detail: `venv Python introuvable (${python}) — venv par machine à créer (uv venv)` }
  }
  if (!existsSync(script)) {
    return { status: 'unavailable', detail: `brain_server.py introuvable (${script})` }
  }
  // ⚠️ PYTHONPATH retiré : sinon un PYTHONPATH hérité (Hermes) shadow les deps du venv isolé (cf. README).
  await lireLeVenvDAvance(python)
  const interpreter = resolveWindowlessInterpreter(python)
  const childEnv: NodeJS.ProcessEnv = { ...env }
  delete childEnv.PYTHONPATH
  // Seule exception au retrait ci-dessus, et elle est MAÎTRISÉE (pas un héritage) : quand on
  // court-circuite le relais uv, l'interpréteur de base ignore le venv — sans ce chemin, aucune
  // dépendance du Brain ne serait trouvée.
  if (interpreter.venvSitePackages) childEnv.PYTHONPATH = interpreter.venvSitePackages
  // Contrat de brain_server.py : il lit ces noms NEUTRES. Un serveur deja installe sur le poste ne
  // lit que leurs ANCIENS noms : `recopierNomsHistoriques`, plus bas, les pose aussi.
  childEnv.AUTOWIN_BRAIN_ROOT = runtime.brainRoot
  childEnv.AUTOWIN_BRAIN_CODE_ROOT = runtime.tooling
  childEnv.AUTOWIN_BRAIN_PYTHON = runtime.python
  /*
   * LE PORT DU SERVEUR VIENT DE LA MEME SOURCE QUE CELUI DU CLIENT.
   *
   * MESURE DU 2026-09-03 : `brain_server.py` prend son port dans une variable, avec
   * 8765 par defaut. L'environnement herite ne la portait pas, donc l'app a demarre un serveur sur
   * 8765 pendant que le service a jour ecoutait 8766 — deux serveurs, et le client qui interrogeait
   * celui que personne n'avait mis a jour. Deriver le port de `sharedBrainOrigin()` rend cette
   * divergence STRUCTURELLEMENT impossible : une seule valeur decide des deux cotes.
   */
  childEnv.AUTOWIN_BRAIN_PORT = sharedBrainPort(env)
  recopierNomsHistoriques(childEnv, env)
  // Le serveur survit à l'app, sans conserver son port de débogage (voir LANCEUR_WINDOWS).
  const command = buildBrainLaunchCommand(tooling, interpreter.bin, script)
  if (!command) {
    return {
      status: 'unavailable',
      detail: `chemin du tooling refusé (caractère réservé dans « ${tooling} ») — renommer le dossier ou pointer AUTOWIN_BRAIN_TOOLING ailleurs`
    }
  }
  const essai = attempts + 1
  tentatives.set(cle, { attempts: essai, lastAttemptAt: now() })
  try {
    const child = (await lancer(command.bin, command.args, {
      cwd: command.cwd,
      env: childEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })) as { unref?: () => void } | undefined
    child?.unref?.()
  } catch (erreur) {
    return {
      status: 'unavailable',
      detail: `lancement du brain_server impossible (essai ${essai}/${MAX_BRAIN_LAUNCH_ATTEMPTS}) : ${erreur instanceof Error ? erreur.message : String(erreur)}`
    }
  }
  return {
    status: 'starting',
    detail: `brain_server lancé (essai ${essai}/${MAX_BRAIN_LAUNCH_ATTEMPTS}) — warm-up fastembed ~30-40 s (le preflight re-sonde avec backoff)`
  }
}
