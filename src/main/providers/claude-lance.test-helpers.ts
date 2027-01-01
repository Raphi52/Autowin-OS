import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { AUTOWIN_WORKSPACE_ENV } from '../../shared/app-identity'
import type { Attachment, SendOptions } from './types'

/**
 * LANCER LE VRAI `send` DE CLAUDE SANS LANCER LE CLI, et regarder ce qu'il aurait reçu.
 *
 * Le fichier de test double `spawn` ainsi :
 *   vi.mock('node:child_process', async (original) =>
 *     (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
 *   )
 * Le dossier de réglages est photographié AU MOMENT du lancement : `send` l'efface à la fin.
 */
export interface Lancement {
  bin: string
  args: string[]
  cwd?: string
  env: Record<string, string | undefined>
  options: Record<string, unknown>
  /** Dossier passé par `--settings` ; absent sous le relais, qui emballe les arguments. */
  dossierReglages?: string
  /** Nom → contenu des fichiers de ce dossier, à l'instant du lancement. */
  fichiers: Record<string, string>
}

// Lecture par `require` : un `vi.mock('node:fs')` du test ne compte pas les lectures de cette aide.
const disque = createRequire(import.meta.url)('node:fs') as typeof import('node:fs')

const REPONSE = `${JSON.stringify({
  type: 'result',
  subtype: 'success',
  result: 'ok',
  session_id: 's',
  is_error: false,
  usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
})}\n`

export const lancements: Lancement[] = []
let observateur: ((lancement: Lancement) => void) | undefined

function photographier(dossier: string | undefined): Record<string, string> {
  if (!dossier) return {}
  return Object.fromEntries(
    disque
      .readdirSync(dossier)
      .map((nom): [string, string] => [nom, disque.readFileSync(join(dossier, nom), 'utf8')])
  )
}

/** Sous le relais, la réponse se lit dans le journal que `send` vient d'ouvrir, pas sur le tuyau. */
function repondreDansLeJournal(): void {
  const racine = process.env.AUTOWIN_RUN_JOURNAL_ROOT
  if (!racine) return
  for (const nom of disque.readdirSync(racine))
    if (nom.endsWith('.stdout.jsonl')) disque.appendFileSync(join(racine, nom), REPONSE)
}

export function doublerLeLancement<T extends object>(reel: T): T {
  return {
    ...reel,
    spawn: (bin: string, args: string[], options: Record<string, unknown> = {}) => {
      const reglages = optionDe(args, '--settings')
      const dossierReglages = reglages ? dirname(reglages) : undefined
      const lancement: Lancement = {
        bin,
        args,
        options,
        cwd: options.cwd as string | undefined,
        env: (options.env ?? {}) as Lancement['env'],
        dossierReglages,
        fichiers: photographier(dossierReglages)
      }
      lancements.push(lancement)
      observateur?.(lancement)
      // AUCUN pid : l'arrêt d'un tour ne doit jamais viser un vrai processus du poste.
      const enfant = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: { end: () => undefined, on: () => undefined },
        kill: () => true,
        unref: () => undefined,
        exitCode: null
      })
      setTimeout(() => {
        repondreDansLeJournal()
        enfant.stdout.emit('data', Buffer.from(REPONSE))
        enfant.emit('close', 0)
      }, 0)
      return enfant
    }
  }
}

export interface Contexte {
  /** Dossier de travail de l'app ; sans lui, le tour n'a aucun dossier. */
  dossierDeLApp?: string
  /** Dossier des journaux ; avec lui, le CLI part sous le relais qui survit à l'app. */
  journaux?: string
  contenu?: string
  piecesJointes?: Attachment[]
  /** Appelé au moment exact du lancement, avant toute réponse. */
  auLancement?: (lancement: Lancement) => void
}

/** Joue un appel entier et rend son lancement ; l'environnement du poste n'y entre pas. */
export async function lancerClaude(
  opts: SendOptions = {},
  contexte: Contexte = {}
): Promise<Lancement> {
  const { ClaudeCliAdapter } = await import('./claude')
  const imposees = {
    [AUTOWIN_WORKSPACE_ENV]: contexte.dossierDeLApp,
    AUTOWIN_RUN_JOURNAL_ROOT: contexte.journaux,
    AUTOWIN_DETACHED_RUNS: undefined
  }
  const avant = Object.keys(imposees).map((nom) => [nom, process.env[nom]] as const)
  const poser = (nom: string, valeur: string | undefined): void => {
    if (valeur === undefined) delete process.env[nom]
    else process.env[nom] = valeur
  }
  for (const [nom, valeur] of Object.entries(imposees)) poser(nom, valeur)
  const deja = lancements.length
  observateur = contexte.auLancement
  try {
    const flux = new ClaudeCliAdapter({ bin: 'C:/outils/claude.exe' }).send(
      [
        {
          role: 'user',
          content: contexte.contenu ?? 'bonjour',
          ...(contexte.piecesJointes ? { attachments: contexte.piecesJointes } : {})
        }
      ],
      opts
    )
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
  } finally {
    observateur = undefined
    for (const [nom, valeur] of avant) poser(nom, valeur)
  }
  const nouveaux = lancements.slice(deja)
  if (nouveaux.length !== 1) throw new Error(`${nouveaux.length} lancement(s), un seul attendu`)
  return nouveaux[0]!
}

/** La valeur qui suit un drapeau ; `undefined` si le drapeau est absent. */
export function optionDe(args: readonly string[], drapeau: string): string | undefined {
  const rang = args.indexOf(drapeau)
  return rang < 0 ? undefined : args[rang + 1]
}

/** Toutes les valeurs d'un drapeau répété, dans l'ordre. */
export function optionsDe(args: readonly string[], drapeau: string): string[] {
  return args.flatMap((arg, rang) => (arg === drapeau ? [args[rang + 1]!] : []))
}

/** Ce que le CLI CHARGE (`--tools`) et ce qu'il AUTORISE (`--allowedTools`) : deux listes distinctes. */
export function outilsDe(args: readonly string[]): { charges: string[]; autorises: string[] } {
  const rang = args.indexOf('--allowedTools')
  const suite = rang < 0 ? [] : args.slice(rang + 1)
  const fin = suite.findIndex((arg) => arg.startsWith('--'))
  return {
    charges: (optionDe(args, '--tools') ?? '').split(',').filter(Boolean),
    autorises: fin < 0 ? suite : suite.slice(0, fin)
  }
}

/** Les commandes de contrôle posées pour un évènement, dans l'ordre où le CLI les joue. */
export function controlesPoses(lancement: Lancement, evenement: string, outil: string): string[] {
  const reglages = JSON.parse(lancement.fichiers['settings.json'] ?? '{}') as {
    hooks?: Record<string, { matcher: string; hooks: { command: string }[] }[]>
  }
  return (reglages.hooks?.[evenement] ?? [])
    .filter(({ matcher }) => matcher.split('|').includes(outil))
    .flatMap(({ hooks }) => hooks.map(({ command }) => command))
}

export const PIECE_JOINTE: Attachment = {
  name: 'note.txt',
  mimeType: 'text/plain',
  size: 5,
  kind: 'text',
  content: 'texte'
}

/** Les lancements qui se distinguent par leurs outils : une branche oubliée ici serait sans garde. */
export const lancerPar = {
  executeur: () =>
    lancerClaude({ execution: { cwd: import.meta.dirname, sandbox: 'workspace-write' } }),
  'exécuteur en lecture seule': () =>
    lancerClaude({ execution: { cwd: import.meta.dirname, sandbox: 'read-only' } }),
  'fond autonome': () =>
    lancerClaude({ workspaceCwd: import.meta.dirname, toolProfile: 'watchdog-read-only' }),
  'tour de chat': () => lancerClaude({ workspaceCwd: import.meta.dirname }),
  'sans dossier': () => lancerClaude(),
  'sans dossier, avec pièce jointe': () => lancerClaude({}, { piecesJointes: [PIECE_JOINTE] })
}
