import { spawn, spawnSync } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { resoudreBash } from '../chat/relance-taches-de-fond'
import { findClaudeExecutable } from './claude'

/**
 * LE VRAI CLI CLAUDE CONTRE UN FAUX MODÈLE. Un serveur local répond « appelle tel outil » ; le CLI installé
 * tourne avec les réglages donnés, sans appel de modèle ni réseau : déterministe, une à deux secondes.
 * Sert à prouver ce que le CLI fait VRAIMENT de la réponse d'un contrôle (refus, redirection, panne).
 */

export const CLI = process.env.CLAUDE_BIN ?? findClaudeExecutable()

export const VERSION = CLI
  ? /(\d+)\.(\d+)\.(\d+)/.exec(
      spawnSync(CLI, ['--version'], { encoding: 'utf8', timeout: 30_000 }).stdout ?? ''
    )
  : null

/** Le CLI installé est-il au moins en `majeur.mineur.correctif` ? Faux s'il est introuvable. */
export function cliAuMoins(majeur: number, mineur: number, correctif: number): boolean {
  if (!VERSION) return false
  const vue = VERSION.slice(1, 4).map(Number)
  const voulue = [majeur, mineur, correctif]
  const ecart = vue.findIndex((n, k) => n !== voulue[k])
  return ecart < 0 || vue[ecart] > voulue[ecart]
}

export type ResultatOutil = { content: unknown; is_error?: boolean }
export type AppelDuModele = { name: string; input: unknown }

/** Un événement SSE de l'API Messages, au format que le CLI consomme en streaming. */
function messageSse(contenu: AppelDuModele | { text: string }, rang: number): unknown[] {
  const texte = 'text' in contenu
  const bloc = texte
    ? [
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' }
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: contenu.text }
        }
      ]
    : [
        {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: `toolu_banc_${rang}`,
            name: contenu.name,
            input: {}
          }
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(contenu.input) }
        }
      ]
  return [
    {
      type: 'message_start',
      message: {
        id: `msg_banc_${rang}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
    },
    ...bloc,
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: texte ? 'end_turn' : 'tool_use', stop_sequence: null },
      usage: { output_tokens: 1 }
    },
    { type: 'message_stop' }
  ]
}

/**
 * Lance le CLI sur un tour où le « modèle » demande `appels`, l'un après l'autre. Rend le résultat reçu par
 * le modèle pour chacun, dans l'ordre, et la sortie brute du CLI.
 *
 * Spawn ASYNCHRONE obligatoire : un `spawnSync` bloquerait la boucle d'événements, donc le faux serveur ne
 * répondrait plus et le test pendrait sans erreur.
 */
export async function jouerLeVraiCli(entree: {
  /** Dossier de réglages du lancement ; la configuration du CLI y vit aussi. */
  dir: string
  settings: string
  cwd: string
  /** Les appels demandés, choisis parmi les outils que le CLI offre. */
  appels: (outils: string[]) => AppelDuModele[]
  /** Valeur de `--tools` ; absente, le CLI offre les siens. */
  outils?: string
  /** Sous Windows, certains outils n'existent qu'avec Git Bash, que le CLI du banc ne trouve pas seul. */
  gitBash?: boolean
  /** Variables de plus, comme celles qu'Autowin pose à l'environnement de l'agent. */
  envEnPlus?: Record<string, string>
}): Promise<{ resultats: ResultatOutil[]; sortie: string }> {
  const { dir, settings, cwd, appels, outils, gitBash, envEnPlus } = entree
  let resultats: ResultatOutil[] = []
  let requetes = 0
  const serveur = createServer((req: IncomingMessage, res: ServerResponse) => {
    let corps = ''
    req.on('data', (d) => (corps += d))
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      requetes++
      const r = JSON.parse(corps) as {
        tools?: { name: string }[]
        messages: { content: unknown }[]
      }
      const retours = r.messages
        .flatMap((m) => (Array.isArray(m.content) ? (m.content as { type: string }[]) : []))
        .filter((c) => c.type === 'tool_result') as unknown as ResultatOutil[]
      if (retours.length >= resultats.length) resultats = retours
      const offerts = (r.tools ?? []).map((t) => t.name)
      const demandes = appels(offerts)
      const suivant = demandes[retours.length]
      const evenements =
        suivant && offerts.includes(suivant.name) && requetes <= demandes.length + 3
          ? messageSse(suivant, retours.length)
          : messageSse({ text: 'fin' }, retours.length)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const e of evenements)
        res.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
      res.end()
    })
  })
  await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok))
  const port = (serveur.address() as { port: number }).port

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    ANTHROPIC_API_KEY: 'sk-ant-banc-local',
    CLAUDE_CONFIG_DIR: join(dir, 'config-cli'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    ...(gitBash ? { CLAUDE_CODE_GIT_BASH_PATH: resoudreBash().split('\\').join('/') } : {}),
    ...envEnPlus
  }
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  delete env.ANTHROPIC_AUTH_TOKEN

  // Les drapeaux de production qui comptent ici (voir `send`) : -p, `--setting-sources ''`,
  // `--settings`, `--permission-mode bypassPermissions` — la garde est le SEUL frein possible.
  try {
    const sortie = await new Promise<string>((ok, ko) => {
      const p = spawn(
        CLI!,
        [
          '-p',
          'lance la commande',
          '--output-format',
          'stream-json',
          '--verbose',
          '--setting-sources',
          '',
          '--settings',
          settings,
          '--permission-mode',
          'bypassPermissions',
          '--model',
          'claude-sonnet-4-5',
          ...(outils ? ['--tools', outils] : [])
        ],
        { env, cwd }
      )
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (out += d))
      p.stdin.end()
      const coupe = setTimeout(() => {
        p.kill()
        ko(new Error(`CLI pendu > 50 s :\n${out.slice(-2000)}`))
      }, 50_000)
      p.on('error', ko)
      p.on('close', () => {
        clearTimeout(coupe)
        ok(out)
      })
    })
    return { resultats, sortie }
  } finally {
    await new Promise<void>((ok) => serveur.close(() => ok()))
  }
}
