import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resoudreBash } from '../chat/relance-taches-de-fond'
import { demarrerServeurOutilsNoeudSkill } from '../skills/skill-node-mcp'
import { CLI, cliAuMoins } from './vrai-cli.harness'
import { envDelaisCommandes } from './claude'

/**
 * UN OUTIL RAPIDE DEMANDÉ AVEC UNE COMMANDE LONGUE — essai sur le vrai CLI, contre un faux modèle.
 *
 * Le faux modèle met plusieurs appels dans UN message, le vrai serveur d'outils de l'app note quand
 * chacun lui arrive. « Sans le mod » établit la cause : si ces cas rougissent après une mise à jour du
 * CLI, c'est que le CLI ne fait plus la queue, et `mods/autowin/hooks/outils-courts.js` n'a plus lieu d'être.
 *
 * Commande de 12 s par défaut ; l'essai du cadrage, à 60 s :
 *   AUTOWIN_ESSAI_COMMANDE_S=60 npx vitest run src/main/providers/appels-voisins.vrai-cli.test.ts
 */
const DUREE_S = Number(process.env.AUTOWIN_ESSAI_COMMANDE_S) || 12
const REPONSE_COURTE_MAX_S = 10
const MOD = join(__dirname, '..', '..', '..', 'mods', 'autowin')

type Appel = { name: string; input: Record<string, unknown> }
type Retour = { tool_use_id: string; content: unknown }

const outil = (nom: string): Appel => ({ name: `mcp__autowin__${nom}`, input: {} })
/** `node` et non `sleep` : le CLI reconnaît `sleep` comme une lecture et la laisse passer avec d'autres. */
const commande = (marque: string, code = 0, options: Record<string, unknown> = {}): Appel => ({
  name: 'Bash',
  input: {
    command: `node -e "setTimeout(()=>{console.log('${marque}');process.exit(${code})},${DUREE_S * 1000})"`,
    ...options
  }
})

function sse(appels: Appel[], tour: number): string {
  const blocs = appels.length
    ? appels.map((a, i) => ({
        debut: { type: 'tool_use', id: `toolu_${tour}_${i}`, name: a.name, input: {} },
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(a.input) }
      }))
    : [{ debut: { type: 'text', text: '' }, delta: { type: 'text_delta', text: 'fin' } }]
  const evenements: Array<{ type: string } & Record<string, unknown>> = [
    {
      type: 'message_start',
      message: {
        id: `msg_${tour}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
    },
    ...blocs.flatMap((b, index) => [
      { type: 'content_block_start', index, content_block: b.debut },
      { type: 'content_block_delta', index, delta: b.delta },
      { type: 'content_block_stop', index }
    ]),
    {
      type: 'message_delta',
      delta: { stop_reason: appels.length ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 }
    },
    { type: 'message_stop' }
  ]
  return evenements.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
}

/** Secondes écoulées depuis que le modèle a rendu son message, pour chaque outil court et pour la suite. */
interface Essai {
  arrivees: Record<string, number>
  suiteApres: number
  /** Ce que le modèle a reçu à l'appel suivant, par identifiant d'appel. */
  recus: Record<string, string>
}

async function jouer(appels: Appel[], avecMod: boolean): Promise<Essai> {
  const dir = mkdtempSync(join(tmpdir(), 'appels-voisins-'))
  const essai: Essai = { arrivees: {}, suiteApres: 0, recus: {} }
  let depart = 0
  let tour = 0
  const ecoule = (): number => (Date.now() - depart) / 1000

  const outils = ['remember', 'conversation_read', 'proprietaire_fichier']
  const mcp = await demarrerServeurOutilsNoeudSkill(
    {
      catalogue: () =>
        outils.map((name) => ({
          name,
          description: name,
          args: {},
          annotations: { readOnlyHint: name !== 'remember' }
        })),
      exec: async (nom) => {
        essai.arrivees[nom] = ecoule()
        return { ok: true, data: `ok ${nom}` }
      }
    },
    { perimetre: { outils, refus: (nom) => nom, lecturesSimultanees: true } }
  )
  const api: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let corps = ''
    req.on('data', (d) => (corps += d))
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
        return
      }
      tour++
      if (tour === 2) {
        essai.suiteApres = ecoule()
        const { messages } = JSON.parse(corps) as { messages: { content: unknown }[] }
        for (const bloc of messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])))
          if ((bloc as { type?: string }).type === 'tool_result') {
            const r = bloc as Retour
            essai.recus[r.tool_use_id] = JSON.stringify(r.content)
          }
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse(tour === 1 ? appels : [], tour))
      if (tour === 1) depart = Date.now()
    })
  })
  await new Promise<void>((ok) => api.listen(0, '127.0.0.1', ok))

  const config = join(dir, 'mcp.json')
  writeFileSync(config, mcp.configMcp())
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...envDelaisCommandes({}),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    ANTHROPIC_API_KEY: 'sk-ant-banc-local',
    CLAUDE_CONFIG_DIR: join(dir, 'config-cli'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    AUTOWIN_APP_DATA_ROOT: dir,
    CLAUDE_CODE_GIT_BASH_PATH: resoudreBash().split('\\').join('/')
  }
  // Un réglage administrateur du poste peut charger le mod même sans `--plugin-dir` : seule l'absence
  // de cette variable, héritée d'Autowin comprise, le laisse inactif.
  if (!avecMod) delete env.AUTOWIN_APP_DATA_ROOT
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  delete env.ANTHROPIC_AUTH_TOKEN
  try {
    await new Promise<void>((ok, ko) => {
      const p = spawn(
        CLI!,
        [
          ...['-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', ''],
          ...['--permission-mode', 'bypassPermissions', '--model', 'claude-sonnet-4-5'],
          ...['--strict-mcp-config', '--mcp-config', config],
          ...(avecMod ? ['--plugin-dir', MOD] : [])
        ],
        { env, cwd: dir, windowsHide: true }
      )
      let sortie = ''
      p.stdout.on('data', (d) => (sortie += String(d)))
      p.stderr.on('data', (d) => (sortie += String(d)))
      p.stdin.end('lance')
      const garde = setTimeout(
        () => {
          p.kill()
          ko(new Error(`CLI pendu :\n${sortie.slice(-2000)}`))
        },
        (DUREE_S * 2 + 60) * 1000
      )
      p.on('error', ko)
      p.on('close', () => {
        clearTimeout(garde)
        ok()
      })
    })
    if (process.env.AUTOWIN_ESSAI_COMMANDE_S)
      console.log(
        `${avecMod ? 'avec' : 'sans'} mod · ${appels.map((a) => a.name).join(' + ')} · ` +
          `${JSON.stringify(essai.arrivees)} · suite à ${essai.suiteApres} s`
      )
    return essai
  } finally {
    await mcp.arreter()
    await new Promise<void>((ok) => api.close(() => ok()))
    // Un antivirus peut encore tenir un fichier : le dossier temporaire reste, l'essai est fini.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* voir ci-dessus */
    }
  }
}

describe.skipIf(!cliAuMoins(2, 1, 358))(
  'un outil rapide et une commande longue dans le même message',
  { timeout: (DUREE_S * 2 + 90) * 1000 },
  () => {
    it('SANS le mod, tout ce qui suit la commande attend sa fin, lecture seule comprise', async () => {
      const r = await jouer(
        [commande('LONG'), outil('remember'), outil('conversation_read')],
        false
      )
      expect(r.arrivees.remember).toBeGreaterThan(DUREE_S)
      expect(r.arrivees.conversation_read).toBeGreaterThan(DUREE_S)
    })

    it('commande puis outil : l’outil répond tout de suite, la commande rend son résultat', async () => {
      const r = await jouer([commande('LONG'), outil('remember'), outil('conversation_read')], true)
      expect(r.arrivees.remember).toBeLessThan(REPONSE_COURTE_MAX_S)
      expect(r.arrivees.conversation_read).toBeLessThan(REPONSE_COURTE_MAX_S)
      // La suite du tour attend la commande : son résultat ne peut pas manquer à l'agent.
      expect(r.suiteApres).toBeGreaterThan(DUREE_S)
      expect(r.recus.toolu_1_0).toContain('LONG')
      expect(r.recus.toolu_1_1).toContain('ok remember')
      expect(r.recus.toolu_1_2).toContain('ok conversation_read')
    })

    it('outil puis commande : inchangé, l’outil répond tout de suite', async () => {
      const r = await jouer([outil('remember'), commande('LONG')], true)
      expect(r.arrivees.remember).toBeLessThan(REPONSE_COURTE_MAX_S)
      expect(r.recus.toolu_1_1).toContain('LONG')
    })

    it('un outil qui lit le dépôt garde sa place, et l’échec de la commande revient', async () => {
      const r = await jouer(
        [commande('LONG', 3), outil('proprietaire_fichier'), outil('remember')],
        true
      )
      expect(r.arrivees.proprietaire_fichier).toBeGreaterThan(DUREE_S)
      expect(r.arrivees.remember).toBeLessThan(REPONSE_COURTE_MAX_S)
      expect(r.recus.toolu_1_0).toContain('Exit code 3')
      expect(r.recus.toolu_1_0).toContain('LONG')
    })
  }
)
