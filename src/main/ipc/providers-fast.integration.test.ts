import type {} from '../../preload/index.d'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { act, createElement, type ComponentType } from 'react'
import type { Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { builtinEnvironments, type EnvironmentReturn } from 'vitest/environments'
import { autowinAppDataRoot, configureAutowinAppDataBase } from '../app/app-data'
import type { AutowinOS } from '../app/os'
import {
  discoverImportedModels,
  loadCachedImportedModels,
  type ImportedModel
} from '../modeles/models'
import { ClaudeCliAdapter } from '../providers/claude'
import { configureClaudeActiveAccountId } from '../providers/claude-accounts'
import { EXCLUSIONS_COFFRE } from '../providers/cles-du-coffre'
import { CodexAdapter } from '../providers/codex'
import { listCodexAppServerModels } from '../providers/codex-model-source'
import { quandDroitsFastChangent, releverDroitsFast } from '../providers/fast-mode'
import { compteCodexDeTest } from '../providers/fixtures/compte-codex'
import { ProviderStateStore } from '../providers/provider-state-store'
import { ProviderRegistry } from '../providers/registry'
import type { Message, PromptEnvelope } from '../providers/types'
import { registerModelsIpc } from './models'
import { registerProvidersIpc } from './providers'

// Du bouton aux arguments du processus. Les deux côtés du pont Electron sont réels,
// seuls le transport des messages et les processus externes restent locaux.
const ipc = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => unknown>(),
  exposer: vi.fn(),
  invoquer: vi.fn(),
  lancer: vi.fn(),
  initialiser: vi.fn(),
  exec: vi.fn()
}))
vi.mock('electron', () => ({
  ipcMain: { handle: ipc.canaux.set.bind(ipc.canaux) },
  ipcRenderer: {
    invoke: ipc.invoquer,
    on: (canal, f) => evenements.on(canal, f),
    removeListener: (canal, f) => evenements.off(canal, f)
  },
  contextBridge: { exposeInMainWorld: ipc.exposer }
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../providers/agy-modeles', () => ({ catalogueAgy: async () => [] }))
vi.mock('../providers/grok-modeles', () => ({ catalogueGrok: async () => [] }))
vi.mock('../providers/claude-cli-update', () => ({ versionInstallee: () => '2.1.346' }))
vi.mock('../runs/survivable-spawn', () => ({ spawnSurvivable: ipc.exec }))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: ipc.lancer,
  execFile: ipc.initialiser
}))

const astra = 'gpt-6.3-astra'
const opus = 'claude-opus-5-5'
const effort = 'high'
const choix = { provider: 'codex', model: astra, reasoningEffort: effort }
const local: Message[] = [{ role: 'user', content: 'essai local' }]
const chat = '.chat-head .chat-vitesse'
const menu = '.chat-vitesse-menu'
const routage = '[data-provider="codex"] .router-speed'
const commandes: string[][] = []
const reglages: Array<Record<string, unknown>> = []
const traces: PromptEnvelope[] = []
const evenements = new EventEmitter()
const broadcast = vi.fn((e) => {
  evenements.emit('app:event', {}, structuredClone(e))
})
let dossier: string
let catalogue: ImportedModel[]
let registre: ProviderRegistry
let api: typeof window.api
let refus: string | undefined
let routeur: Root | undefined
interface Fil {
  click(selecteur: string): Promise<void>
  type(texte: string): Promise<void>
  unmount(): Promise<void>
}
let fil: Fil | undefined

// L'annonce intervient APRÈS la demande account/read, AVANT sa réponse, comme sur
// Codex 0.177.4. Un autre compte peut avoir exactement le même forfait.
async function decouvrir(reason: string | null = 'workspaceRoutingReady', usage = true) {
  const enfant = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
    exitCode: 0
  })
  const modele = {
    id: astra,
    model: astra,
    displayName: 'GPT-6.3 Astra',
    hidden: false,
    isDefault: true,
    defaultReasoningEffort: effort,
    supportedReasoningEfforts: [{ reasoningEffort: effort }],
    serviceTiers: [{ id: 'priority', name: 'Fast' }],
    additionalSpeedTiers: ['fast']
  }
  const autre = {
    ...modele,
    id: 'lent',
    model: 'lent',
    displayName: 'Lent',
    isDefault: false,
    serviceTiers: [],
    additionalSpeedTiers: []
  }
  const reponses = {
    initialize: { userAgent: 'local' },
    'model/list': { data: [modele, autre] },
    'account/read': { account: { type: 'chatgpt', planType: 'pro' } },
    'account/rateLimits/read': { rateLimits: { planType: 'pro' }, ordinaryUsageAllowed: usage }
  }
  const ecrire = (valeur: unknown) => enfant.stdout.write(JSON.stringify(valeur) + '\n')
  enfant.stdin.on('data', (ligne) => {
    const { id, method } = JSON.parse(String(ligne))
    if (method === 'account/read') {
      ecrire({
        method: 'account/updated',
        params: { authMode: 'chatgpt', planType: 'pro', reason }
      })
    }
    if (id !== undefined) ecrire({ id, result: reponses[method] })
  })
  catalogue = await discoverImportedModels(
    async () => Response.json({ data: [{ id: opus }] }),
    join(dossier, 'catalogue.json'),
    () => [],
    (options) => listCodexAppServerModels({ ...options, spawnFn: () => enfant as never })
  )
}

function brancher() {
  registre = new ProviderRegistry()
    .register(new CodexAdapter({ loadTokensFn: () => null, cliConnecteFn: async () => true }))
    .register(new ClaudeCliAdapter({ bin: join(dossier, 'claude-local') }))
  const os = { registry: registre, roles: { getCatalog: () => catalogue } } as unknown as AutowinOS
  const providerStateStore = new ProviderStateStore(join(dossier, 'preferences.json'))
  ipc.canaux.clear()
  registerProvidersIpc({ os, providerStateStore, broadcast })
  registerModelsIpc({
    os,
    lireModeles: () => catalogue,
    isolatedTestInstance: true,
    modelCatalog: { current: () => catalogue, refresh: vi.fn() },
    synchroniserFabric: vi.fn(),
    lireTopologie: vi.fn(),
    compteClaudeDuReleve: vi.fn(),
    compteClaude: vi.fn()
  })
}

// Garder la résolution Node des modules natifs (dont child_process) et monter le DOM
// avant React. Avec la transformation Web, le vrai spawn échappe au double sous Windows.
let dom: EnvironmentReturn
beforeAll(async () => {
  dom = await builtinEnvironments['happy-dom'].setup(globalThis, {})
  const avant = process.contextIsolated
  Object.assign(process, { contextIsolated: true })
  try {
    await import('../../preload/index')
  } finally {
    Object.assign(process, { contextIsolated: avant })
  }
  api = ipc.exposer.mock.calls.find(([nom]) => nom === 'api')![1]
  const origine = {
    senderFrame: { url: pathToFileURL(join(__dirname, '../renderer/index.html')).href }
  }
  ipc.invoquer.mockImplementation(async (canal, ...args) =>
    structuredClone(await ipc.canaux.get(canal)!(origine, ...args))
  )
})

afterAll(async () => dom.teardown(globalThis))

beforeEach(async () => {
  dossier = compteCodexDeTest()
  configureAutowinAppDataBase(dossier)
  mkdirSync(join(dossier, '.git'))
  vi.stubEnv('CODEX_HOME', dossier)
  vi.stubEnv('CODEX_BIN', join(dossier, 'codex-local'))
  vi.stubEnv('CLAUDE_BIN', join(dossier, 'claude-local'))
  vi.stubEnv('AUTOWIN_OS_WORKSPACE', dossier)
  writeFileSync(join(dossier, 'auth.json'), '{}')
  for (const nom of [...EXCLUSIONS_COFFRE.codex, ...EXCLUSIONS_COFFRE.claude])
    vi.stubEnv(nom, undefined)
  for (const nom of Object.keys(process.env)) {
    if (/^CLAUDE_CODE_(USE_|.*FAST_MODE)/.test(nom)) vi.stubEnv(nom, undefined)
  }
  configureClaudeActiveAccountId(() => 'local')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Réseau interdit')
    })
  )
  ipc.initialiser.mockImplementation((_bin, _args, _options, fin) => ({
    stdin: {
      on: vi.fn(),
      end: (ligne: string) =>
        fin(
          null,
          JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: JSON.parse(ligne).request_id,
              response: { fast_mode_state: 'on' }
            }
          })
        )
    }
  }))
  ipc.lancer.mockImplementation((_bin, args: string[]) => {
    const enfant = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: () => true
    })
    const version = args.includes('--version')
    if (!version) {
      expect(args).toContain('--settings')
      reglages.push(JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8')))
    }
    queueMicrotask(() => {
      if (!version)
        enfant.stdout.write(
          JSON.stringify({
            type: 'result',
            subtype: 'success',
            result: 'ok',
            is_error: false,
            usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
          }) + '\n'
        )
      enfant.emit('close', 0)
    })
    return enfant
  })
  ipc.exec.mockImplementation(({ args }) => {
    commandes.push(args)
    const child = Object.assign(new EventEmitter(), { exitCode: null as number | null })
    return {
      child,
      release: vi.fn(),
      tail: async (ligne: (s: string) => void) => {
        ligne(
          JSON.stringify(
            refus
              ? { type: 'turn.failed', error: { message: refus } }
              : { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }
          )
        )
        queueMicrotask(() => {
          child.exitCode = refus ? 1 : 0
          child.emit('close', child.exitCode)
        })
        return { offset: 1, stopped: false }
      }
    }
  })
  await decouvrir()
  expect(ipc.initialiser).toHaveBeenCalledOnce()
  brancher()
})

afterEach(async () => {
  await act(async () => routeur?.unmount())
  await fil?.unmount()
  routeur = fil = refus = undefined
  document.body.replaceChildren()
  localStorage.clear()
  evenements.removeAllListeners()
  quandDroitsFastChangent(undefined)
  releverDroitsFast('codex-exec', undefined, [])
  releverDroitsFast('codex-responses', undefined, [])
  releverDroitsFast('claude-print', undefined, [])
  configureClaudeActiveAccountId(() => undefined)
  configureAutowinAppDataBase(undefined)
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  commandes.length = traces.length = reglages.length = 0
})

function envoyer(model = astra, agent = false, messages = local) {
  return registre.send(model === opus ? 'claude' : 'codex', messages, {
    model,
    reasoningEffort: effort,
    workspaceCwd: dossier,
    execution: agent ? { cwd: dossier, sandbox: 'read-only' } : undefined,
    observePrompt: (trace) => traces.push(trace)
  })
}

// https://learn.chatgpt.com/docs/config-file/config-reference
// https://learn.chatgpt.com/docs/agent-configuration/speed
function verifierCommande(fast: boolean, model = astra) {
  const args = commandes.at(-1)!
  expect(args.filter((arg) => arg.startsWith('hooks.PreToolUse='))).toHaveLength(1)
  expect(args[args.indexOf('--model') + 1]).toBe(model)
  expect(args).toContain('model_reasoning_effort="high"')
  expect(args.filter((arg) => arg.includes('service_tier'))).toEqual(
    fast ? ['service_tier="fast"'] : []
  )
  if (fast) expect(args[args.indexOf('service_tier="fast"') - 1]).toBe('-c')
  expect(traces.at(-1)?.options).toMatchObject({ argv: args, fastModeRequested: fast })
}

it('Astra conserve le même effort en Standard → Fast → Standard, chat et agents après relecture', async () => {
  expect((await api.models()).find((m) => m.model === astra)?.supportsFast).toBe(true)
  for (const fast of [undefined, true, false]) {
    if (fast !== undefined) {
      expect((await api.setProviderFastMode('codex', fast)).fastMode).toBe(fast)
      brancher()
    }
    const etat = (await api.providerStatus()).find((s) => s.provider === 'codex')
    expect(etat).toBeDefined()
    expect(etat?.fastMode ?? false).toBe(fast === true)
    for (const agent of [false, true]) {
      await envoyer(astra, agent)
      verifierCommande(fast === true)
    }
  }
  expect(commandes).toHaveLength(6)
})

// Un chargement au moment du test réutilise le montage du renderer sans inclure toute
// l'interface dans le projet TypeScript du processus principal.
async function monter() {
  const { createRoot } = await import('react-dom/client')
  const { chatApi, conversation, mountChat, installRafShim } = await vi.importActual<{
    chatApi(opts: Record<string, unknown>): Record<string, unknown>
    conversation(id: string): Record<string, unknown>
    mountChat(opts: Record<string, unknown>): Promise<Fil>
    installRafShim(): void
  }>('../../renderer/src/components/ChatView.harness')
  const { RouterView } = await vi.importActual<{ RouterView: ComponentType }>(
    '../../renderer/src/components/RouterView'
  )
  installRafShim()
  const conversations = [astra, 'lent'].map((model) => ({
    ...conversation(model),
    id: model,
    modeleChoisi: { ...choix, model }
  }))
  // Le pilote local ne fait que sélectionner le modèle du fil et transmettre le texte.
  // Il ne connaît ni le choix Fast ni les droits du compte.
  let tour: Promise<unknown> | undefined
  ipc.canaux.set('os:pilotChat', async (_origine, messages, id) => {
    const cible = conversations.find((c) => c.id === id)!
    tour = envoyer(cible.modeleChoisi.model, false, messages as Message[])
    await tour
    return { ok: true, cancelled: false, turnId: 'local' }
  })
  fil = await mountChat(
    chatApi({
      conversations: async () => conversations,
      models: api.models,
      providerStatus: api.providerStatus,
      setProviderFastMode: api.setProviderFastMode,
      pilotChat: api.pilotChat,
      roles: async () => ({ orchestrator: choix }),
      onAppEvent: api.onAppEvent
    })
  )
  routeur = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => routeur!.render(createElement(RouterView)))
  await fil.click('[data-conversation-id="' + astra + '"] .conv-pick')
  return async (fast: boolean, model = astra) => {
    const avant = commandes.length
    tour = undefined
    await fil!.type('essai local')
    await fil!.click('.composer-send')
    expect(tour).toBeDefined()
    await act(async () => {
      await tour
    })
    expect(commandes).toHaveLength(avant + 1)
    verifierCommande(fast, model)
  }
}

function bouton(zone: string, nom: string) {
  const cible = [...document.querySelectorAll<HTMLButtonElement>(zone + ' button')].find(
    (b) => b.textContent === nom
  )
  expect(cible, zone + ' · ' + nom).toBeDefined()
  return cible!
}
async function cliquer(zone: string, nom: string) {
  if (zone === menu) await fil!.click(chat)
  const cible = bouton(zone, nom)
  expect(cible.disabled).toBe(false)
  const aide = document.getElementById(cible.getAttribute('aria-describedby')!)?.textContent
  expect(aide).toMatch(bouton(zone, 'Fast').disabled ? /restent en Standard/ : /quota/)
  await act(async () => cible.click())
}

function verifierEcrans(fast: boolean, autorise = true) {
  const vitesse = document.querySelector<HTMLButtonElement>(chat)!
  expect(vitesse.textContent).toBe(fast ? 'Fast' : 'Standard')
  expect(vitesse.disabled).toBe(!autorise)
  expect(bouton(routage, 'Fast').disabled).toBe(!autorise)
  expect(bouton(routage, 'Fast').getAttribute('aria-pressed')).toBe(String(fast))
  expect(bouton(routage, 'Standard').getAttribute('aria-pressed')).toBe(String(!fast))
}

it('relie les deux écrans dans les deux sens et applique le choix au prochain message du fil', async () => {
  const soumettre = await monter()
  verifierEcrans(false)
  await soumettre(false)
  await cliquer(menu, 'Fast')
  verifierEcrans(true)
  await soumettre(true)
  await cliquer(routage, 'Standard')
  verifierEcrans(false)
  await soumettre(false)
  await cliquer(routage, 'Fast')
  verifierEcrans(true)
  await fil!.click('[data-conversation-id="lent"] .conv-pick')
  expect(document.querySelector<HTMLButtonElement>(chat)?.disabled).toBe(true)
  expect(document.querySelector(chat)?.textContent).toBe('Standard')
  await soumettre(false, 'lent')
  await envoyer('lent', true)
  verifierCommande(false, 'lent')
  await fil!.click('[data-conversation-id="' + astra + '"] .conv-pick')
  await cliquer(menu, 'Standard')
  verifierEcrans(false)
  await soumettre(false)
})

it('retire Fast des deux écrans et de la commande sur perte du droit, puis le rétablit après accord', async () => {
  await api.setProviderFastMode('codex', true)
  await monter()
  verifierEcrans(true)
  // Même nom de modèle et même forfait, profil distinct. Aucun redémarrage de l'app.
  writeFileSync(join(dossier, 'auth.json'), '{"profil":2}')
  await act(async () => broadcast({ type: 'refresh', scope: 'roles' }))
  verifierEcrans(false, false)
  await envoyer()
  verifierCommande(false)
  await act(async () => decouvrir())
  verifierEcrans(true)
  await act(async () => decouvrir(null))
  verifierEcrans(false, false)
  await expect(api.setProviderFastMode('codex', true)).rejects.toThrow(/indisponible/)
  await envoyer(astra, true)
  verifierCommande(false)
  await act(async () => decouvrir())
  verifierEcrans(true)
  refus = 'service_tier priority is not available for this account'
  const avant = commandes.length
  broadcast.mockClear()
  await act(async () => {
    await expect(envoyer()).rejects.toMatchObject({ retryable: false })
  })
  expect(commandes).toHaveLength(avant + 1)
  verifierCommande(true)
  expect(broadcast).toHaveBeenCalledWith({
    type: 'toast',
    text: expect.stringContaining('Fast refusé')
  })
  expect(broadcast).toHaveBeenCalledWith({ type: 'refresh', scope: 'roles' })
  verifierEcrans(false, false)
  refus = undefined
  await envoyer()
  verifierCommande(false)
  await act(async () => decouvrir('workspaceRoutingReady', false))
  verifierEcrans(false, false)
  await envoyer(astra, true)
  verifierCommande(false)
  await act(async () => decouvrir())
  verifierEcrans(true)
  await envoyer()
  verifierCommande(true)
})

it('ne transforme pas un cache compatible en droit après redémarrage', async () => {
  await api.setProviderFastMode('codex', true)
  releverDroitsFast('codex-exec', undefined, [])
  catalogue = loadCachedImportedModels(join(dossier, 'catalogue.json'))
  brancher()
  expect((await api.models()).find((m) => m.model === astra)?.fastCompatible).toBe(true)
  await monter()
  verifierEcrans(false, false)
  await envoyer()
  verifierCommande(false)
  await envoyer(astra, true)
  verifierCommande(false)
  await cliquer(routage, 'Standard')
  expect((await api.providerStatus()).find((s) => s.provider === 'codex')?.fastMode).toBe(false)
})

// https://code.claude.com/docs/en/fast-mode
it('Claude lit sa propre préférence dans le fichier --settings réellement transmis', async () => {
  await api.setProviderFastMode('codex', true)
  await envoyer(opus)
  expect(reglages.at(-1)).not.toHaveProperty('fastMode')
  await api.setProviderFastMode('claude', true)
  await api.setProviderFastMode('codex', false)
  await envoyer()
  verifierCommande(false)
  await envoyer(opus)
  expect(reglages.at(-1)?.fastMode).toBe(true)
  expect(traces.at(-1)?.options.fastModeRequested).toBe(true)
  configureClaudeActiveAccountId(() => 'autre')
  await envoyer(opus)
  expect(reglages.at(-1)).not.toHaveProperty('fastMode')
  expect(traces.at(-1)?.options.fastModeRequested).toBe(false)
  configureClaudeActiveAccountId(() => 'local')
  await api.setProviderFastMode('claude', false)
  await envoyer(opus)
  expect(reglages.at(-1)).not.toHaveProperty('fastMode')
  expect(reglages).toHaveLength(4)
})

// https://developers.openai.com/api/docs/guides/fast-mode
it('ne transpose pas le droit des agents au chat Responses et attend son propre accord', async () => {
  await api.setProviderFastMode('codex', true)
  mkdirSync(autowinAppDataRoot(), { recursive: true })
  writeFileSync(join(autowinAppDataRoot(), 'auth.json'), '{}')
  const corps: Array<Record<string, unknown>> = []
  registre.register(
    new CodexAdapter({
      loadTokensFn: () => ({
        accessToken: 'local',
        refreshToken: 'local',
        obtainedAt: Date.now(),
        expiresInSec: 3600
      }),
      fetchFn: async (_url, init) => {
        corps.push(JSON.parse(String(init?.body)))
        const response = { model: astra, service_tier: corps.length === 1 ? 'priority' : 'default' }
        return new Response(
          'data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n'
        )
      }
    })
  )
  const disponible = async () => (await api.models()).find((m) => m.model === astra)?.supportsFast
  expect(await disponible()).toBe(false)
  await envoyer(astra, true)
  verifierCommande(true)
  await envoyer()
  expect(await disponible()).toBe(true)
  await envoyer()
  await api.setProviderFastMode('codex', false)
  await envoyer()
  expect(corps).toHaveLength(3)
  expect(corps[0]).toMatchObject({ model: astra, reasoning: { effort } })
  expect(corps[0]).not.toHaveProperty('service_tier')
  expect(corps[1]).toEqual({ ...corps[0], service_tier: 'priority' })
  expect(corps[2]).toEqual(corps[0])
})
