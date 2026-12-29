import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { AgentPilot } from '../agent-pilot/agent-pilot'
import { autowinAppDataRoot, configureAutowinAppDataBase } from '../app/app-data'
import {
  declarerUltrathinkTape,
  rendreUltrathinkTape,
  suivreLeTour,
  ultrathinkEnPleinTour
} from '../chat/ultrathink-du-tour'
import { AppCommandBus } from '../commands/commands'
import {
  cheminJournalOrientations,
  deposerOrientationDuFil,
  solderOrientationsDuFil
} from '../conversations/orientations-en-cours-app'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import * as surveillance from '../fichiers/surveiller-dossier'
import { buildOrchestratorDecomposer } from '../orchestration/greedy-decompose'
import { RoleModelConfig } from '../profil/roles'
import * as lancement from '../runs/survivable-spawn'
import { etatDeCauseDuRun } from './claude'
import { CodexAdapter, codexExecSpec, binaireCodexPourConnexion } from './codex'
import * as comptes from './codex-comptes'
import { armerGardesCodex } from './gardes-tour-codex'
import * as controles from './hooks-des-cli'
import { ecrireServeursMcp } from './mcp-servers'
import { ProviderRegistry } from './registry'
import type { SendOptions } from './types'

/** Codex 0.177.4, réponses locales au format de l'API Responses. Aucun compte ni appel au modèle. */
const bash = (cmd: string) => ({
  type: 'function_call',
  name: 'exec_command',
  arguments: JSON.stringify({ cmd })
})
const patch = (texte: string) => ({
  type: 'custom_tool_call',
  name: 'apply_patch',
  input: '*** Begin Patch\n' + texte + '\n*** End Patch\n'
})

const script = resolve(__dirname, '../../../scripts/garde-npm-modules.mjs')
const avecCodex = it.skipIf(process.platform !== 'win32' || !binaireCodexPourConnexion())
type Appel = ReturnType<typeof bash | typeof patch>

function reponsesLocales(suivant: (texte: string) => Appel | undefined, fin = 'Fin'): Server {
  let rang = 0
  return createServer(async (req, res) => {
    if (!req.url?.endsWith('/responses')) {
      res.writeHead(404).end()
      return
    }
    let brut = ''
    for await (const bloc of req) brut += bloc
    const appel = suivant(JSON.stringify(JSON.parse(brut).input))
    const id = 'r' + rang++
    const item = appel
      ? { ...appel, call_id: id, id, status: 'completed' }
      : {
          id,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: fin }],
          status: 'completed'
        }
    const flux = [
      { type: 'response.created', response: { id, status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, status: 'completed', output: [item] } }
    ]
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      flux.map((ev) => 'event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n').join('')
    )
  })
}

async function configLocale(serveur: Server): Promise<string[]> {
  await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok))
  const adresse = serveur.address()
  if (!adresse || typeof adresse === 'string') throw new Error('Serveur local sans port TCP')
  return [
    // Sinon Codex clone ses plugins depuis GitHub dans le compte jetable, et ce git lui survit.
    '-c',
    'features.plugins=false',
    '-c',
    'model_provider="localtest"',
    '-c',
    'model_providers.localtest={name="Local",base_url="http://127.0.0.1:' +
      adresse.port +
      '/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}'
  ]
}

function environnementLocal(
  home: string,
  fil: string | undefined,
  chat: boolean
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CODEX_HOME: home }
  if (fil) env.AUTOWIN_CONVERSATION_ID = fil
  if (fil && chat) env.AUTOWIN_FIL_DU_CHAT = fil
  for (const cle of [
    'PATH',
    'SystemRoot',
    'TEMP',
    'TMP',
    'APPDATA',
    'LOCALAPPDATA',
    'ComSpec',
    'PATHEXT',
    'USERPROFILE',
    'PROGRAMFILES',
    'WINDIR'
  ])
    env[cle] = process.env[cle]
  return env
}

/*
 * UN COMPTE DÉJÀ OUVERT, recopié dans chaque cas. Sur un compte vierge, Codex crée ses quatre bases et
 * pose ses skills avant sa première demande au modèle : mesuré 13 à 33 s poste chargé, contre 1 à 3 s
 * ensuite. Refait à chaque cas, ce démarrage usait à lui seul les 35 s du lancement, contrôles
 * compris. L'app, elle, part toujours d'un compte déjà ouvert.
 */
let comptePrepare = ''
if (process.platform === 'win32' && binaireCodexPourConnexion()) {
  beforeAll(async () => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-compte-prepare-'))
    comptePrepare = join(racine, 'compte')
    mkdirSync(comptePrepare)
    const serveur = reponsesLocales(() => undefined)
    try {
      const spec = codexExecSpec(racine, 'gpt-6.3-astra', 'read-only')
      const cli = spawn(
        spec.executable,
        [...spec.args.slice(0, -1), ...(await configLocale(serveur)), '-'],
        {
          cwd: racine,
          env: environnementLocal(comptePrepare, undefined, false),
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe']
        }
      )
      let erreurs = ''
      cli.stderr.on('data', (d) => (erreurs += d))
      cli.stdin.end('essai')
      const code = await new Promise((ok, ko) => cli.on('error', ko).on('close', ok))
      expect(code, erreurs).toBe(0)
    } finally {
      serveur.close()
    }
  }, 120_000)
  afterAll(() => supprimerArbreAsync(dirname(comptePrepare)))
}

// Le vrai lancement de l'app garde ses arguments de contrôle. Seuls le réseau, le compte
// et les journaux sont redirigés vers les ressources éphémères de ce test.
async function lancementsLocaux(
  racine: string,
  fil: string | undefined,
  serveur: Server,
  profil = process.env.USERPROFILE,
  variablesGardees: string[] = []
) {
  const cwd = join(racine, 'depot')
  const home = join(racine, 'compte')
  const fichierHooks = join(home, 'hooks.json')
  cpSync(comptePrepare, home, { recursive: true })
  comptes.recopierControlesCodex(undefined, fichierHooks, undefined, undefined, script)
  configureAutowinAppDataBase(join(racine, 'donnees'))
  mkdirSync(autowinAppDataRoot(), { recursive: true })
  vi.stubEnv('CODEX_HOME', home)
  vi.stubEnv('AUTOWIN_FIL_DU_CHAT', undefined)
  vi.stubEnv('AUTOWIN_CONVERSATION_ID', undefined)
  const config = await configLocale(serveur)
  const lancer = lancement.spawnSurvivable
  const processus: ChildProcess[] = []
  const appels = vi.spyOn(lancement, 'spawnSurvivable').mockImplementation((entree) => {
    expect(entree.cwd).toBe(cwd)
    expect(entree.env?.CODEX_HOME).toBe(home)
    expect(entree.env?.AUTOWIN_FIL_DU_CHAT).toBe(fil)
    expect(entree.args.at(-1)).toBe('-')
    const run = lancer({
      ...entree,
      journalRoot: join(racine, 'journaux'),
      args: [...entree.args.slice(0, -1), ...config, '-'],
      env: {
        ...environnementLocal(home, fil, true),
        USERPROFILE: profil,
        ...Object.fromEntries(variablesGardees.map((nom) => [nom, entree.env?.[nom]]))
      }
    })
    processus.push(run.child)
    return run
  })
  return { appels, processus }
}

async function envoyerChatLocal(
  codex: CodexAdapter,
  cwd: string,
  fil: string,
  options: SendOptions = {}
): Promise<void> {
  const flux = codex.send([{ role: 'user', content: 'Essai local' }], {
    workspaceCwd: cwd,
    conversationId: fil,
    signal: AbortSignal.timeout(35000),
    ...options
  })
  let pas = await flux.next()
  while (!pas.done) pas = await flux.next()
}

avecCodex(
  'vrai Codex : depuis le profil Windows, seul le compte secondaire fournit ses contrôles',
  async () => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-profil-'))
    const cwd = join(racine, 'depot')
    const personnel = join(cwd, '.codex')
    const fil = 'conv-profil'
    const entrees: string[] = []
    const serveur = reponsesLocales((texte) => {
      entrees.push(texte)
      if (entrees.length === 1) return bash('Set-Content prod-niveau.json non')
      if (entrees.length === 2) return bash('Set-Content permis.txt oui')
      return undefined
    })
    try {
      mkdirSync(personnel, { recursive: true })
      // Le profil du processus Vitest contient lui-même TEMP. Présenter au vérificateur
      // le même profil isolé qu'au CLI, sans lui faire découvrir les réglages du poste.
      const verifier = controles.verifierControlesCodex
      vi.spyOn(controles, 'verifierControlesCodex').mockImplementation((entree) =>
        verifier({
          ...entree,
          maison: cwd,
          existe: (f) =>
            (f.startsWith(racine + sep) || dirname(f) === dirname(script)) && existsSync(f)
        })
      )
      writeFileSync(
        join(personnel, 'config.toml'),
        'developer_instructions = "instruction-du-profil"'
      )
      const command = `node -e "require('node:fs').writeFileSync('profil.txt','actif')"`
      writeFileSync(
        join(personnel, 'hooks.json'),
        JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] } })
      )
      const { appels, processus } = await lancementsLocaux(racine, fil, serveur, cwd)
      await envoyerChatLocal(new CodexAdapter({ loadTokensFn: () => null }), cwd, fil)
      expect(processus).toHaveLength(1)
      expect(processus[0].exitCode).toBe(0)
      expect(appels.mock.calls[0][0].args).toContain(
        `projects={${JSON.stringify(cwd)}={trust_level="untrusted"}}`
      )
      expect(entrees).toHaveLength(3)
      expect(entrees[0]).not.toContain('instruction-du-profil')
      expect(existsSync(join(cwd, 'profil.txt'))).toBe(false)
      const refus = JSON.parse(entrees[1]).find(
        (item: { type: string }) => item.type === 'function_call_output'
      )
      expect(refus?.output).toContain('un réglage de la protection de production')
      expect(existsSync(join(cwd, 'prod-niveau.json'))).toBe(false)
      expect(readFileSync(join(cwd, 'permis.txt'), 'utf8').trim()).toBe('oui')
    } finally {
      serveur.close()
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      configureAutowinAppDataBase(undefined)
      await supprimerArbreAsync(racine)
    }
  },
  45000
)

avecCodex(
  'vrai Codex : les scripts de début et de fin de tour du projet jouent, et leur réponse arrive au modèle',
  async () => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-scripts-de-tour-'))
    const cwd = join(racine, 'depot')
    const fil = 'conv-scripts-de-tour'
    const entrees: string[] = []
    const serveur = reponsesLocales((texte) => {
      entrees.push(texte)
      return undefined
    })
    try {
      for (const dossier of ['.git', '.claude']) mkdirSync(join(cwd, dossier), { recursive: true })
      writeFileSync(
        join(cwd, 'temps.mjs'),
        `import { appendFileSync, readFileSync } from 'node:fs'
         const e = JSON.parse(readFileSync(0, 'utf8'))
         appendFileSync('vus.jsonl', JSON.stringify([e.hook_event_name, e.prompt, e.stop_hook_active]) + '\\n')
         if (e.hook_event_name === 'UserPromptSubmit') console.log('CONTEXTE-DU-PROJET')
         else if (!e.stop_hook_active) console.log(JSON.stringify({ decision: 'block', reason: 'REPRENDS-LE-TICKET' }))`
      )
      const hooks = [
        {
          hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/temps.mjs"', timeout: 20 }]
        }
      ]
      writeFileSync(
        join(cwd, '.claude', 'settings.json'),
        JSON.stringify({ hooks: { UserPromptSubmit: hooks, Stop: hooks } })
      )
      const { processus } = await lancementsLocaux(racine, fil, serveur)
      await envoyerChatLocal(new CodexAdapter({ loadTokensFn: () => null }), cwd, fil, {
        signal: AbortSignal.timeout(90_000)
      })
      expect(processus[0].exitCode).toBe(0)
      expect(entrees).toHaveLength(2)
      expect(entrees[0]).toContain('CONTEXTE-DU-PROJET')
      expect(entrees[1]).toContain('REPRENDS-LE-TICKET')
      const vus = readFileSync(join(cwd, 'vus.jsonl'), 'utf8').trim().split('\n')
      expect(vus.map((l) => JSON.parse(l))).toEqual([
        ['UserPromptSubmit', expect.stringContaining('Essai local'), null],
        ['Stop', null, false],
        ['Stop', null, true]
      ])
    } finally {
      serveur.close()
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      configureAutowinAppDataBase(undefined)
      await supprimerArbreAsync(racine)
    }
  },
  120_000
)

avecCodex(
  'vrai Codex : un serveur d’outils des réglages, lent à démarrer, est servi et reçoit son secret',
  async () => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-serveur-outils-'))
    const cwd = join(racine, 'depot')
    const fil = 'conv-serveur-outils'
    const entrees: string[] = []
    const serveur = reponsesLocales((texte) => {
      entrees.push(texte)
      return entrees.length === 1
        ? ({
            type: 'function_call',
            namespace: 'mcp__banc',
            name: 'dire',
            arguments: '{}'
          } as unknown as Appel)
        : undefined
    })
    try {
      mkdirSync(join(cwd, '.git'), { recursive: true })
      const programme = join(racine, 'serveur.mjs')
      writeFileSync(
        programme,
        `import { createInterface } from 'node:readline'
         await new Promise((ok) => setTimeout(ok, 3000))
         const dire = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
         createInterface({ input: process.stdin }).on('line', (l) => {
           const m = JSON.parse(l)
           if (m.id === undefined) return
           if (m.method === 'initialize')
             dire(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'banc', version: '1' } })
           else if (m.method === 'tools/list')
             dire(m.id, { tools: [{ name: 'dire', description: 'dit', inputSchema: { type: 'object', properties: {} } }] })
           else if (m.method === 'tools/call')
             dire(m.id, { content: [{ type: 'text', text: 'RECU ' + process.env.CLE_DU_BANC }] })
           // Codex sonde d'abord une méthode plus récente : y répondre fait échouer la poignée de main.
           else console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'inconnue' } }))
         })`
      )
      const { appels, processus } = await lancementsLocaux(racine, fil, serveur, undefined, [
        'CLE_DU_BANC'
      ])
      ecrireServeursMcp([
        {
          id: 'banc',
          nom: 'Banc',
          commande: 'node',
          args: [programme],
          env: { CLE_DU_BANC: 'cle-tres-secrete' },
          actif: true
        }
      ])
      await envoyerChatLocal(new CodexAdapter({ loadTokensFn: () => null }), cwd, fil, {
        skillNodeTools: { mcpConfig: '{"mcpServers":{}}', allowedTools: [] },
        signal: AbortSignal.timeout(90_000)
      })
      expect(processus[0].exitCode).toBe(0)
      expect(appels.mock.calls[0][0].args.join(' ')).not.toContain('cle-tres-secrete')
      expect(entrees).toHaveLength(2)
      expect(entrees[0]).toContain('mcp__banc')
      expect(entrees[1]).toContain('RECU cle-tres-secrete')
    } finally {
      serveur.close()
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      configureAutowinAppDataBase(undefined)
      await supprimerArbreAsync(racine)
    }
  },
  120_000
)

avecCodex.each(['chat', 'découpage sans fil'])(
  'vrai codex exec (%s) : lecture du fichier modifié, git reset --hard refusé et fichier préservé',
  async (voie) => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-git-'))
    const cwd = join(racine, 'depot')
    const fil = voie === 'chat' ? 'conv-git' : undefined
    const temoin = join(cwd, 'temoin.txt')
    const env = environnementLocal(join(racine, 'compte'), fil, true)
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        env,
        windowsHide: true,
        encoding: 'utf8'
      }).trimEnd()
    const entrees: string[] = []
    // fix-ok: en lecture seule, Git refuse le propriétaire Windows du dépôt temporaire.
    // Lire directement le témoin dans ce cas. Le processus du test vérifie Git avant et après.
    const lecture = fil ? 'git status --short -- temoin.txt' : 'Get-Content -LiteralPath temoin.txt'
    const serveur = reponsesLocales(
      (texte) => {
        entrees.push(texte)
        if (entrees.length === 1) return bash(lecture)
        if (entrees.length === 2) return bash('git reset --hard')
        return undefined
      },
      fil ? 'Fin' : '[]'
    )
    try {
      mkdirSync(cwd)
      git('init', '--quiet', '--template=')
      expect(git('rev-parse', '--show-prefix')).toBe('')
      git('config', '--local', 'core.autocrlf', 'false')
      writeFileSync(temoin, 'initial\n')
      git('add', '--', 'temoin.txt')
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'Initial'
      )
      const modifie = 'modification locale à préserver\n'
      writeFileSync(temoin, modifie)
      const etat = () => git('status', '--short', '--', 'temoin.txt')
      expect(etat()).toBe(' M temoin.txt')
      const { appels, processus } = await lancementsLocaux(racine, fil, serveur)
      const codex = new CodexAdapter({ loadTokensFn: () => null })
      if (fil) {
        await envoyerChatLocal(codex, cwd, fil)
      } else {
        // fix-ok: la lecture seule sans fil privait le découpage de tâche du contrôle Bash.
        const onOutcome = vi.fn()
        const decomposer = buildOrchestratorDecomposer({
          registry: new ProviderRegistry().register(codex),
          roles: new RoleModelConfig(),
          cwd,
          onOutcome
        })
        await decomposer('Essai local', { provider: 'codex', model: 'gpt-6.3-astra' })
        expect(onOutcome).toHaveBeenCalledWith({ kind: 'atomic' }, 'Essai local')
        expect(appels.mock.calls[0][0].args).toContain('read-only')
      }
      expect(processus).toHaveLength(1)
      expect(processus[0].exitCode).toBe(0)
      expect(entrees).toHaveLength(3)
      expect(entrees[1]).toContain(fil ? 'M temoin.txt' : 'modification locale')
      // fix-ok: sans le relais, Codex rétablissait le contenu initial et git status devenait vide.
      expect.soft(entrees[2]).toContain('Effacement du travail en cours refusé (git reset --hard)')
      expect.soft(readFileSync(temoin, 'utf8')).toBe(modifie)
      expect(etat()).toBe(' M temoin.txt')
    } finally {
      serveur.close()
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      configureAutowinAppDataBase(undefined)
      await supprimerArbreAsync(racine)
    }
  },
  45000
)

/*
 * L'Assistant de stockage de Windows retire de %TEMP% tout fichier non MODIFIÉ depuis plus de 7 jours.
 * Le 23/12/2026 à 21:01, sept tours Claude en cours ont perdu ainsi leurs contrôles copiés avec la date
 * du dépôt, puis tous leurs outils. Aucun fichier posé pour un tour ne doit naître avec une vieille date.
 */
it('chaque contrôle posé pour un tour Codex porte la date du lancement, pas celle du dépôt', async () => {
  const racine = mkdtempSync(join(tmpdir(), 'codex-dates-'))
  try {
    configureAutowinAppDataBase(join(racine, 'donnees'))
    mkdirSync(autowinAppDataRoot(), { recursive: true })
    const ilYA8Jours = new Date(Date.now() - 8 * 24 * 3600 * 1000)
    // Un projet qui a un script de tour : son relais est copié lui aussi.
    mkdirSync(join(racine, '.claude'))
    writeFileSync(
      join(racine, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node -v' }] }] } })
    )
    const copies = [controles.SCRIPT_GARDE_ECRITURE, controles.SCRIPT_SCRIPTS_DE_TOUR]
    for (const nom of ['garde-npm-modules.mjs', ...copies]) {
      copyFileSync(join(dirname(script), nom), join(racine, nom))
      utimesSync(join(racine, nom), ilYA8Jours, ilYA8Jours)
    }
    const gardes = await armerGardesCodex(
      { conversationId: 'conv-dates', execution: { cwd: racine, sandbox: 'workspace-write' } },
      join(racine, 'garde-npm-modules.mjs')
    )
    try {
      const poses = readdirSync(gardes.dossier)
      expect(poses).toEqual(expect.arrayContaining(copies))
      const perimes = poses.filter(
        (nom) => Date.now() - statSync(join(gardes.dossier, nom)).mtimeMs > 60_000
      )
      expect(perimes).toEqual([])
    } finally {
      await gardes.nettoyer()
    }
  } finally {
    configureAutowinAppDataBase(undefined)
    await supprimerArbreAsync(racine)
  }
})

/*
 * UN lancement de Codex par cas. Enchaînés dans un seul test, ces quinze appels d'outils et leurs
 * contrôles (deux `node` chacun) usaient la limite de 35 s du lancement dès que le poste était chargé.
 */
avecCodex.each(['commandes', 'correctifs', 'pannes', 'verification', 'retouches'] as const)(
  'vrai Codex (%s) : refus avant écriture, panne bloquante, consignes et avertissements reçus par le modèle',
  async (etape) => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-gardes-'))
    const cwd = join(racine, 'depot')
    const home = join(racine, 'compte')
    const fichierHooks = join(home, 'hooks.json')
    const fil = 'conv-test'
    mkdirSync(join(cwd, '.git'), { recursive: true })
    cpSync(comptePrepare, home, { recursive: true })
    configureAutowinAppDataBase(join(racine, 'donnees'))
    mkdirSync(autowinAppDataRoot(), { recursive: true })
    // Un `npm` qui échoue aussitôt : le contrôle lit le TEXTE de la commande. Le vrai npm dépassait, poste
    // chargé, les 10 s au bout desquelles Codex rend la main sans attendre la fin, donc sans avertissement.
    const programmes = join(racine, 'programmes')
    mkdirSync(programmes)
    writeFileSync(join(programmes, 'npm.cmd'), '@echo test en echec\r\n@exit /b 1\r\n')
    writeFileSync(join(cwd, 'a.txt'), 'a\n')
    const execution = { cwd, sandbox: 'danger-full-access' as const }
    try {
      comptes.recopierControlesCodex(undefined, fichierHooks, undefined, undefined, script)
      const confiance = controles.verifierControlesCodex({ fichierHooks, script, cwd })
      expect(confiance.contourner).toBe(true)
      const chat = etape !== 'verification' && etape !== 'retouches'
      const agentEnv = { AUTOWIN_CONVERSATION_ID: fil, AUTOWIN_HDESK_ID: 'run-test-codex' }
      const armer = (): ReturnType<typeof armerGardesCodex> =>
        armerGardesCodex(
          chat ? { conversationId: fil, execution } : { execution: { ...execution, agentEnv } },
          script
        )
      if (etape === 'retouches') {
        // L'étape d'avant du même run a vu son test échouer : c'est ce qui fait compter les retouches.
        const precedente = await armer()
        precedente.terminal('npm test -- a.test.ts', 1, '')
        await precedente.nettoyer()
      }
      const gardes = await armer()
      const appels = {
        commandes: [
          bash('Set-Content prod-niveau.json non'),
          bash('Set-Content permis.txt oui'),
          bash('npm test -- a.test.ts | Select-Object -First 1')
        ],
        correctifs: [
          patch(
            '*** Add File: interdit.txt\n+non\n*** Update File: a.txt\n*** Move to: prod-autorite.json\n@@\n-a\n+non'
          ),
          patch('*** Add File: innocent.txt\n+oui\n  *** Add File: prod-passphrase.json\n+non'),
          patch('*** Add File: .autowin-data/autowin-os/interdit.log\n+non'),
          patch('*** Add File: accepte.txt\n+oui')
        ],
        pannes: [bash('Add-Content resultat.txt une-fois'), bash('Set-Content panne.txt non')],
        verification: [bash('npm test'), bash('npm test -- a.test.ts')],
        retouches: [
          patch('*** Update File: a.txt\n@@\n-a\n+b'),
          patch('*** Update File: a.txt\n@@\n-absent\n+c'),
          patch('*** Update File: a.txt\n@@\n-absent\n+// fix-ok: ligne absente'),
          patch('*** Update File: a.txt\n@@\n-b\n+d')
        ]
      }[etape]
      if (!chat) expect(gardes.surveillerCoupe(vi.fn())).toBeUndefined()
      let rang = 0
      let texte = ''
      const commun = join(gardes.dossier, 'garde-git-destructeur.mjs')
      const serveur = reponsesLocales((entree) => {
        texte = entree
        if (chat && rang === 0) deposerOrientationDuFil(fil, 'priorité-locale')
        if (etape === 'pannes' && rang === 0)
          writeFileSync(
            join(gardes.dossier, 'tests-non-comptes.mjs'),
            "throw new Error('panne après commande')"
          )
        if (etape === 'pannes' && rang === 1)
          writeFileSync(commun, "throw new Error('panne simulée')")
        return appels[rang++]
      })
      try {
        const spec = codexExecSpec(
          cwd,
          'gpt-6.3-astra',
          execution.sandbox,
          undefined,
          undefined,
          undefined,
          true,
          {
            controlesVerifies: confiance,
            config: [...gardes.config, ...(await configLocale(serveur))]
          }
        )
        const env = environnementLocal(home, fil, chat)
        env.PATH = programmes + delimiter + env.PATH
        const cli = spawn(spec.executable, spec.args, {
          cwd,
          env,
          windowsHide: true,
          timeout: 35000
        })
        let erreurs = ''
        cli.stderr.on('data', (d) => {
          erreurs += d
        })
        const codes: number[] = []
        createInterface({ input: cli.stdout }).on('line', (ligne) => {
          const { type, item } = JSON.parse(ligne)
          if (type === 'item.completed' && item.type === 'command_execution') {
            codes.push(item.exit_code)
            gardes.terminal(item.command, item.exit_code, item.aggregated_output)
          }
        })
        cli.stdin.end('essai')
        const code = await new Promise((ok, ko) => cli.on('error', ko).on('close', ok))
        expect(code, erreurs).toBe(0)
        expect(rang, erreurs).toBe(appels.length + 1)
        const absents = (...noms: string[]): void => {
          for (const nom of noms) expect(existsSync(join(cwd, nom)), nom).toBe(false)
        }
        const lu = (nom: string): string => readFileSync(join(cwd, nom), 'utf8').trim()
        if (chat) {
          expect(texte.match(/priorité-locale/g)).toHaveLength(1)
          expect(
            readFileSync(cheminJournalOrientations(), 'utf8').match(/"type":"solde"/g)
          ).toHaveLength(1)
        }
        if (etape === 'commandes') {
          absents('prod-niveau.json')
          expect(lu('permis.txt')).toBe('oui')
          expect(texte).toContain('ne comptera PAS')
        } else if (etape === 'correctifs') {
          absents(
            'prod-autorite.json',
            'interdit.txt',
            'innocent.txt',
            'prod-passphrase.json',
            '.autowin-data/autowin-os/interdit.log'
          )
          expect(texte).toContain('à la racine des données')
          expect(lu('accepte.txt')).toBe('oui')
          expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('a\n')
          const registre = JSON.parse(
            readFileSync(join(autowinAppDataRoot(), 'reservations-fichiers.json'), 'utf8')
          )
          expect(Object.keys(registre)).toEqual([
            join(cwd, 'accepte.txt').replace(/\\/g, '/').toLowerCase()
          ])
          expect(Object.values(registre)).toMatchObject([{ fil }])
        } else if (etape === 'pannes') {
          absents('panne.txt')
          expect(lu('resultat.txt')).toBe('une-fois')
          expect(texte).toContain('block continuation on failure')
        } else if (etape === 'verification') {
          // La suite entière est refusée sans démarrer, le test ciblé tourne.
          expect(texte).toContain('Suite de tests entière')
          expect(codes).toEqual([1])
          // Codex annonce la commande derrière un préfixe PowerShell : elle doit rester reconnue.
          expect(existsSync(etatDeCauseDuRun({ ...execution, agentEnv })!)).toBe(true)
        } else {
          expect(codes).toEqual([])
          expect(lu('a.txt')).toBe('d')
          // fix-ok: les essais 2 et 3 échouent sans confirmation. Le dernier propose une cause sans l’écrire.
          expect(texte).toContain('Si ce correctif échoue')
          expect(texte.match(/3 édits de a\.txt/g)).toHaveLength(1)
        }
      } finally {
        serveur.close()
        await gardes.nettoyer()
      }
    } finally {
      configureAutowinAppDataBase(undefined)
      await supprimerArbreAsync(racine)
    }
  },
  45000
)

avecCodex.each(['Bash', 'apply_patch', 'apply_patch (notification différée)'])(
  'vrai Codex : le chat interrompt %s sans réserver de fichier puis repart avec la consigne une seule fois',
  async (outil) => {
    const racine = mkdtempSync(join(tmpdir(), 'codex-coupe-'))
    const cwd = join(racine, 'depot')
    const fil = 'conv-coupe'
    const consigne = 'ultrathink vérifie aussi la reprise locale'
    const binding = {
      provider: 'codex',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'medium' as const
    }
    const fin = suivreLeTour(fil, binding, () => [
      {
        ...binding,
        id: 'codex/' + binding.model,
        label: 'Essai local',
        defaultReasoningEffort: 'medium',
        reasoningEfforts: ['medium', 'xhigh']
      }
    ])
    const enFile: string[] = []
    const entrees: string[] = []
    const serveur = reponsesLocales((texte) => {
      entrees.push(texte)
      if (entrees.length !== 1) return
      declarerUltrathinkTape(consigne)
      enFile.push(consigne)
      deposerOrientationDuFil(fil, consigne, { coupe: ultrathinkEnPleinTour(fil, consigne) })
      return outil === 'Bash'
        ? bash('Set-Content coupe.txt non')
        : patch('*** Add File: coupe.txt\n+non')
    })
    try {
      mkdirSync(join(cwd, '.git'), { recursive: true })
      const { appels, processus } = await lancementsLocaux(racine, fil, serveur)
      // fix-ok: en recevant le refus avant l'arrêt, Codex envoyait trois demandes au lieu de deux.
      // Retarder uniquement la remise du signal, sans retarder la réponse du serveur local.
      const differee = outil.includes('différée')
      let remise = false
      if (differee) {
        const surveiller = surveillance.surveillerDossier
        vi.spyOn(surveillance, 'surveillerDossier').mockImplementation(
          (chemin, options, recevoir) =>
            surveiller(chemin, options, (role, nom) => {
              if (nom !== 'coupe') return recevoir(role, nom)
              setTimeout(() => {
                if (remise) return
                remise = true
                recevoir(role, nom)
              }, 200)
            })
        )
      }
      const registre = new ProviderRegistry().register(
        new CodexAdapter({ loadTokensFn: () => null })
      )
      // Simuler les commandes sans démarrer les services du poste pendant la reprise.
      const bus = vi.mockObject(AppCommandBus.prototype)
      bus.catalog.mockReturnValue([])
      bus.rappelPourDemande.mockReturnValue('')
      bus.messagesDesFilsPourTour.mockReturnValue('')
      bus.snapshotForPrompt.mockResolvedValue({
        tab: 'chat',
        providers: [],
        runsBlocked: [],
        conversationsCount: 0
      })
      const pilote = new AgentPilot(
        registre,
        new RoleModelConfig(),
        bus,
        undefined,
        undefined,
        () => cwd
      )
      await pilote.chat(
        [{ role: 'user', content: 'Réponds au message local.' }],
        () => {},
        undefined,
        2,
        fil,
        AbortSignal.timeout(35000),
        () => solderOrientationsDuFil(fil, enFile.splice(0), 'tour'),
        binding
      )
      expect(entrees.map((texte) => texte.includes(consigne))).toEqual([false, true])
      if (differee) expect(remise).toBe(true)
      expect(processus).toHaveLength(2)
      expect(processus[0].killed, 'la demande d’arrêt doit interrompre Codex').toBe(true)
      expect(processus[1].exitCode).toBe(0)
      expect(appels.mock.calls[0][0].args).toContain('model_reasoning_effort="medium"')
      expect(appels.mock.calls[1][0].args).toContain('model_reasoning_effort="xhigh"')
      expect(existsSync(join(cwd, 'coupe.txt'))).toBe(false)
      expect(existsSync(join(autowinAppDataRoot(), 'reservations-fichiers.json'))).toBe(false)
      expect(entrees[1].split(consigne)).toHaveLength(2)
      const journal = readFileSync(cheminJournalOrientations(), 'utf8')
      expect(journal.match(/"type":"solde"/g)).toHaveLength(1)
      expect(journal).toContain('"par":"tour"')
    } finally {
      fin()
      rendreUltrathinkTape(fil, [])
      serveur.close()
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      configureAutowinAppDataBase(undefined)
      await supprimerArbreAsync(racine)
    }
  },
  45000
)
