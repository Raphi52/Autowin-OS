// MISE A JOUR AUTOMATIQUE DU CLI CLAUDE — la source du catalogue de modeles.
//
// POURQUOI (mesure du 2026-09-09) : la liste de choix de modeles n'affichait pas Fable 5.1. La cause
// n'etait NI le catalogue NI le scan : le binaire du CLI installe (2.1.251, 31/08) ne contenait
// simplement pas `claude-fable-5-1`. Apres `claude update` (2.1.266), le scan du meme binaire rend
// bien `claude-fable-5-1`. La liste ne pouvait donc pas etre a jour tant que le CLI ne l'etait pas.
//
// Ce module lance `claude update` AU PLUS UNE FOIS par fenetre (12 h par defaut), en tache de fond,
// et n'echoue jamais bruyamment : une mise a jour impossible (hors ligne, installation geree par un
// paquet systeme) laisse l'app fonctionner avec le CLI en place. Le scan du binaire est memoise sur sa
// TAILLE et sa DATE (`claude-cli-catalog.ts`), qui changent toutes deux a la mise a jour ; c'est
// `index.ts` qui relit alors le catalogue (`refresh(true)` sur `updated`). Aucune minuterie ne le
// relit : une mise a jour faite HORS de l'app n'y parait qu'au redemarrage ou par
// `scripts/cli-claude-modeles.mts --maj` (mesure du 2026-12-21, Opus 5.6).
//
// UNE PUBLICATION NOUVELLE PASSE LA FENETRE. Un nouveau modele arrive avec une nouvelle version du
// CLI : attendre 12 h la retardait d'autant. Quand la version installee et la version publiee sur npm
// sont lisibles, une version publiee jamais tentee declenche la mise a jour tout de suite ; une
// version deja a jour ne lance rien. Une publication deja tentee (canal « stable », installation qui
// n'avance pas) retombe sous la fenetre, pour ne pas relancer `claude update` en boucle.
//
// UN BINAIRE OCCUPE NE BLOQUE PLUS LA MISE A JOUR (2026-12-25). `claude update` refuse quand un
// claude.exe tourne, et sur un poste ou les agents du chat tournent en permanence, la mise a jour
// etait reportee a chaque demarrage : Claude Code est reste en 2.1.314 du 30/10 au 25/12, sans
// Opus 5.6 ni Sonnet 5.6 (2.1.358). Dans ce cas, `basculerClaudeCli` installe la version publiee
// dans un dossier voisin, verifie qu'elle repond, puis echange les deux dossiers par renommage :
// Windows renomme le dossier d'un exe en marche (mesure le meme jour sur une copie de claude.exe),
// et les processus deja lances continuent sur l'ancien paquet, garde un jour a cote.

import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { execFileHorsFil, type ErreurHorsFil } from '../gel/execution-hors-fil'
import { resolveClaudeBin, signalerMiseAJourClaudeCli } from './claude'

/** Fenetre entre deux tentatives : assez courte pour suivre les publications, assez large pour ne pas payer un spawn a chaque demarrage. */
export const CLAUDE_CLI_UPDATE_WINDOW_MS = 12 * 60 * 60 * 1000
/** Plafond dur : une mise a jour qui traine ne doit pas retenir un process. */
const UPDATE_TIMEOUT_MS = 180_000

interface UpdateStamp {
  attemptedAt: number
  /** Version publiee visee par cette tentative, quand elle etait lisible. */
  publiee?: string
}

export function readStamp(stampPath: string): UpdateStamp | undefined {
  try {
    const parsed = JSON.parse(readFileSync(stampPath, 'utf8')) as UpdateStamp
    if (!Number.isFinite(parsed.attemptedAt)) return undefined
    return {
      attemptedAt: parsed.attemptedAt,
      ...(typeof parsed.publiee === 'string' ? { publiee: parsed.publiee } : {})
    }
  } catch {
    return undefined
  }
}

export function writeStamp(stampPath: string, attemptedAt: number, publiee?: string): void {
  try {
    mkdirSync(dirname(stampPath), { recursive: true })
    writeFileSync(
      stampPath,
      JSON.stringify({ attemptedAt, ...(publiee ? { publiee } : {}) }),
      'utf8'
    )
  } catch {
    // Marqueur = confort : son echec d'ecriture ne doit pas empecher la mise a jour elle-meme.
  }
}

/** Le paquet npm du CLI : `claude update` suit son etiquette `latest` par defaut. */
const PAQUET_CLI = '@anthropic-ai/claude-code'

/** Versions lues ; un champ absent = illisible, et la fenetre de 12 h decide seule. */
export interface VersionsCli {
  installee?: string
  publiee?: string
}

/**
 * Version du paquet npm qui porte le binaire (`…/@anthropic-ai/claude-code/bin/claude.exe`). Tout
 * autre emplacement (installateur natif, `CLAUDE_BIN`) rend `undefined` : on ne devine pas.
 */
export function versionInstallee(bin: string): string | undefined {
  try {
    const paquet = JSON.parse(
      readFileSync(join(dirname(dirname(bin)), 'package.json'), 'utf8')
    ) as {
      name?: unknown
      version?: unknown
    }
    return paquet.name === PAQUET_CLI && typeof paquet.version === 'string'
      ? paquet.version
      : undefined
  } catch {
    return undefined
  }
}

/** Derniere version publiee sur npm (~3,5 Ko lus) ; hors ligne ou refus = `undefined`. */
export async function versionPubliee(fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const reponse = await fetchFn(`https://registry.npmjs.org/${PAQUET_CLI}/latest`, {
      signal: AbortSignal.timeout(5_000)
    })
    if (!reponse.ok) return undefined
    const manifeste = (await reponse.json()) as { version?: unknown }
    return typeof manifeste.version === 'string' ? manifeste.version : undefined
  } catch {
    return undefined
  }
}

export async function versionsDuCliClaude(bin: string): Promise<VersionsCli> {
  return { installee: versionInstallee(bin), publiee: await versionPubliee() }
}

export interface ClaudeCliUpdateResult {
  /**
   * 'updated' : le CLI a repondu OK · 'skipped' : fenetre non ecoulee · 'failed' : tentative KO ·
   * 'postponed' : binaire en cours d'utilisation, rien lance ni marque (a retenter plus tard).
   */
  outcome: 'updated' | 'skipped' | 'failed' | 'postponed'
  /** Sortie utile du CLI (derniere ligne significative), pour la tracer sans dumper. */
  detail?: string
}

/**
 * Tente `claude update` si la fenetre est ecoulee. `now` et `run` sont injectables pour les tests :
 * aucun test ne doit spawner le vrai CLI.
 */
export async function maybeUpdateClaudeCli(
  stampPath: string,
  options: {
    now?: number
    windowMs?: number
    run?: (bin: string) => Promise<{ code: number | null; output: string }>
    bin?: string
    /**
     * Le binaire tourne-t-il deja (agent survivant, autre session Claude Code) ? Vecu le 2026-10-01 :
     * « Update failed because claude.exe is in use », et le marqueur bloquait ensuite 12 h. Absent =
     * jamais en usage (comportement d'avant) ; le demarrage branche `claudeExeEnCours`.
     */
    binaireEnUsage?: (bin: string) => Promise<boolean>
    /** Versions installee et publiee ; absent = seule la fenetre decide (comportement d'avant). */
    versions?: (bin: string) => Promise<VersionsCli>
    /** Mise a jour d'un binaire occupe ; injectable pour que les tests ne lancent pas npm. */
    basculer?: (bin: string, publiee: string) => Promise<ClaudeCliUpdateResult>
  } = {}
): Promise<ClaudeCliUpdateResult> {
  const now = options.now ?? Date.now()
  const windowMs = options.windowMs ?? CLAUDE_CLI_UPDATE_WINDOW_MS
  const stamp = readStamp(stampPath)
  const dansLaFenetre = Boolean(stamp && now - stamp.attemptedAt < windowMs)
  if (dansLaFenetre && !options.versions) return { outcome: 'skipped' }
  const bin = options.bin ?? resolveClaudeBin()
  const versions = options.versions ? await options.versions(bin).catch(() => undefined) : undefined
  const installee = versions?.installee
  const publiee = versions?.publiee
  if (installee && publiee && installee === publiee) return { outcome: 'skipped' }
  const publicationJamaisTentee = Boolean(installee && publiee && stamp?.publiee !== publiee)
  if (dansLaFenetre && !publicationJamaisTentee) return { outcome: 'skipped' }
  // Binaire occupe : `claude update` echouerait a coup sur. Version publiee connue et paquet npm :
  // bascule a cote, sans attendre que les claude.exe se taisent. Sinon on ne lance rien et on ne
  // MARQUE rien, pour que la tentative suivante n'attende pas la fenetre entiere.
  if (await (options.binaireEnUsage?.(bin) ?? Promise.resolve(false)).catch(() => false)) {
    if (publiee && emplacementNpm(bin)) {
      writeStamp(stampPath, now, publiee)
      return (options.basculer ?? basculerClaudeCli)(bin, publiee)
    }
    return {
      outcome: 'postponed',
      detail: 'binaire du CLI en cours d’utilisation (agents ou sessions ouvertes)'
    }
  }
  // Marqueur ECRIT AVANT la tentative : un echec repete (hors ligne) ne doit pas relancer un spawn
  // a chaque demarrage.
  writeStamp(stampPath, now, publiee)
  const run = options.run ?? runClaudeUpdate
  try {
    const enCours = run(bin)
    // Les tours Claude lances pendant la mise a jour l'attendent (le paquet npm est recree).
    signalerMiseAJourClaudeCli(enCours)
    const { code, output } = await enCours
    const detail =
      output
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .pop() ?? undefined
    return { outcome: code === 0 ? 'updated' : 'failed', detail }
  } catch (erreur) {
    return { outcome: 'failed', detail: erreur instanceof Error ? erreur.message : String(erreur) }
  }
}

/** Une ligne CSV de `tasklist` commence par le nom de l'image entre guillemets. */
export function imageEnCours(sortieTasklist: string, image: string): boolean {
  const attendu = `"${image.toLowerCase()}"`
  return sortieTasklist
    .split(/\r?\n/)
    .some((ligne) => ligne.trim().toLowerCase().startsWith(attendu))
}

/**
 * Sous Windows, un exe en cours d'execution ne peut pas etre remplace : `claude update` echoue.
 * Lecture seule (`tasklist`), bornee a 10 s ; ailleurs ou en cas de doute : pas en usage.
 */
export function claudeExeEnCours(bin: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false)
  const image = /\.exe$/i.test(basename(bin)) ? basename(bin) : 'claude.exe'
  // Hors du fil principal : retenté toutes les 15 min tant que le CLI tourne, ce `tasklist` a tenu la
  // fenêtre 20,8 s d'un seul appel (`gels.jsonl`, 2026-10-31).
  return execFileHorsFil('tasklist', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${image}`], {
    windowsHide: true,
    timeout: 10_000
  }).then(
    ({ stdout }) => imageEnCours(stdout, image),
    () => false
  )
}

/**
 * Hors du fil principal, comme `tasklist` : le `cmd.exe` de `claude update` a tenu la fenêtre 16,2 s
 * (`gels.jsonl`, 2026-10-31). La sortie rend stdout puis stderr : l'erreur éventuelle
 * reste la dernière ligne, celle que `detail` retient.
 */
async function runClaudeUpdate(bin: string): Promise<{ code: number | null; output: string }> {
  try {
    const { stdout, stderr } = await execFileHorsFil(bin, ['update'], {
      windowsHide: true,
      shell: process.platform === 'win32',
      timeout: UPDATE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024
    })
    return { code: 0, output: stdout + stderr }
  } catch (erreur) {
    const e = erreur as ErreurHorsFil
    if (e.killed) throw new Error(`\`claude update\` depasse ${UPDATE_TIMEOUT_MS} ms`)
    if (typeof e.code === 'number')
      return { code: e.code, output: (e.stdout ?? '') + (e.stderr ?? '') }
    throw erreur
  }
}

/** Dossiers d'une installation npm globale de Claude Code. */
export interface EmplacementNpm {
  /** Le préfixe npm (`%APPDATA%\npm`), qui porte aussi les lanceurs `claude.cmd`. */
  prefixe: string
  /** `<prefixe>\node_modules\@anthropic-ai`, où vivent le paquet et ses anciennes versions. */
  scope: string
  /** `<scope>\claude-code`, le dossier que les lanceurs désignent. */
  paquet: string
}

/**
 * `<prefixe>/node_modules/@anthropic-ai/claude-code/bin/claude.exe` → ses dossiers. Tout autre
 * emplacement (installateur natif, `CLAUDE_BIN`) rend `undefined` : on ne bascule que ce qu'on sait
 * reconstruire à l'identique.
 */
export function emplacementNpm(bin: string): EmplacementNpm | undefined {
  const dossierBin = dirname(bin)
  const paquet = dirname(dossierBin)
  const scope = dirname(paquet)
  const nodeModules = dirname(scope)
  const attendus: Array<[string, string]> = [
    [dossierBin, 'bin'],
    [paquet, 'claude-code'],
    [scope, '@anthropic-ai'],
    [nodeModules, 'node_modules']
  ]
  if (attendus.some(([dossier, nom]) => basename(dossier).toLowerCase() !== nom)) return undefined
  return { prefixe: dirname(nodeModules), scope, paquet }
}

/** Ancien paquet gardé après une bascule, suivi de l'heure de la bascule (ms). */
const PREFIXE_ANCIEN = '.claude-code-ancien-'
/** Installation à côté, dans le préfixe npm : même disque, donc un renommage et non une copie. */
const PREFIXE_PREPARATION = '.autowin-maj-claude-'
/** Un ancien paquet n'est retiré qu'après ce délai : les claude.exe lancés avant ont fini leur tour. */
const GARDE_ANCIEN_MS = 24 * 60 * 60 * 1000
/** Le paquet Windows pèse ~300 Mo : son téléchargement dépasse le plafond de `claude update`. */
const INSTALLATION_TIMEOUT_MS = 600_000

export interface DependancesBascule {
  /** Installe `@anthropic-ai/claude-code@<version>` en global sous le préfixe donné. */
  installer: (prefixe: string, version: string) => Promise<void>
  /** Sortie de `<bin> --version`, ex. « 2.1.358 (Claude Code) ». */
  versionLancee: (bin: string) => Promise<string>
  renommer: (de: string, vers: string) => void
  supprimer: (chemin: string) => Promise<void>
  maintenant: () => number
}

/** Sous Windows, `npm` est un `.cmd` : il passe par le shell, et un chemin s'y cite. */
async function installerAvecNpm(prefixe: string, version: string): Promise<void> {
  const windows = process.platform === 'win32'
  await execFileHorsFil(
    'npm',
    [
      'install',
      '--global',
      '--prefix',
      windows ? `"${prefixe}"` : prefixe,
      '--no-audit',
      '--no-fund',
      `${PAQUET_CLI}@${version}`
    ],
    {
      windowsHide: true,
      shell: windows,
      timeout: INSTALLATION_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024
    }
  )
}

async function versionDuBinaire(bin: string): Promise<string> {
  const { stdout } = await execFileHorsFil(bin, ['--version'], {
    windowsHide: true,
    timeout: 60_000
  })
  return stdout.trim()
}

const BASCULE_REELLE: DependancesBascule = {
  installer: installerAvecNpm,
  versionLancee: versionDuBinaire,
  renommer: renameSync,
  supprimer: (chemin) => supprimerArbreAsync(chemin),
  maintenant: Date.now
}

/** Les anciens paquets de plus d'un jour ; un échec (fichier tenu) les laisse pour la fois suivante. */
async function purgerAnciens(
  lieu: EmplacementNpm,
  d: DependancesBascule,
  maintenant: number
): Promise<void> {
  let noms: string[]
  try {
    noms = readdirSync(lieu.scope)
  } catch {
    return
  }
  for (const nom of noms) {
    if (!nom.startsWith(PREFIXE_ANCIEN)) continue
    const horodatage = Number(nom.slice(PREFIXE_ANCIEN.length))
    if (!Number.isFinite(horodatage) || maintenant - horodatage < GARDE_ANCIEN_MS) continue
    await d.supprimer(join(lieu.scope, nom)).catch(() => undefined)
  }
}

/**
 * Met Claude Code à la version publiée SANS attendre que ses claude.exe se taisent : installation
 * complète dans un dossier voisin, contrôle que le binaire neuf répond la version attendue, puis
 * échange des dossiers par deux renommages. Rien n'est remplacé tant que la version neuve n'a pas
 * répondu ; un échange interrompu remet l'ancien paquet en place. Les lanceurs (`claude.cmd`)
 * désignent le même chemin avant et après : ils ne changent pas.
 */
export async function basculerClaudeCli(
  bin: string,
  publiee: string,
  dependances: Partial<DependancesBascule> = {}
): Promise<ClaudeCliUpdateResult> {
  const d: DependancesBascule = { ...BASCULE_REELLE, ...dependances }
  const lieu = emplacementNpm(bin)
  if (!lieu) {
    return {
      outcome: 'failed',
      detail: `bascule impossible : ${bin} n'est pas une installation npm`
    }
  }
  const maintenant = d.maintenant()
  await purgerAnciens(lieu, d, maintenant)
  const preparation = join(lieu.prefixe, `${PREFIXE_PREPARATION}${maintenant}`)
  try {
    await d.installer(preparation, publiee)
    const neuf = join(preparation, 'node_modules', '@anthropic-ai', 'claude-code')
    const repond = (await d.versionLancee(join(neuf, 'bin', 'claude.exe'))).trim()
    if (repond.split(/\s+/)[0] !== publiee) {
      return {
        outcome: 'failed',
        detail: `la version installée à côté répond « ${repond} », pas ${publiee} : rien n'est remplacé`
      }
    }
    const ancien = join(lieu.scope, `${PREFIXE_ANCIEN}${maintenant}`)
    d.renommer(lieu.paquet, ancien)
    try {
      d.renommer(neuf, lieu.paquet)
    } catch (erreur) {
      d.renommer(ancien, lieu.paquet)
      throw erreur
    }
    return {
      outcome: 'updated',
      detail: `Claude Code ${publiee} en place sans attendre les claude.exe en cours ; ancien paquet gardé un jour dans ${ancien}`
    }
  } catch (erreur) {
    const e = erreur as Partial<ErreurHorsFil>
    const sortie = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
      .split(/[\r\n]+/)
      .map((ligne) => ligne.trim())
      .filter(Boolean)
      .pop()
    return {
      outcome: 'failed',
      detail: `bascule vers ${publiee} : ${sortie ?? (erreur instanceof Error ? erreur.message : String(erreur))}`
    }
  } finally {
    await d.supprimer(preparation).catch(() => undefined)
  }
}
