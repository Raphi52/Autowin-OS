import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Les lancements de `codex exec`, rejoués sans processus : on lit les arguments remis au CLI.
type Lancement = { args: string[]; env: NodeJS.ProcessEnv; cwd: string }
const lancements = vi.hoisted((): Lancement[] => [])
const pendantLeTour = vi.hoisted(() =>
  vi.fn<(appel: Lancement, ligne: (texte: string) => void) => void>()
)
const refusDuCli = vi.hoisted(() => vi.fn<() => string | undefined>())
vi.mock('../runs/survivable-spawn', () => ({
  spawnSurvivable: (entree: Lancement) => {
    lancements.push(entree)
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>
    child.pid = 4242
    child.exitCode = null
    child.kill = () => true
    return {
      child,
      pid: child.pid,
      release: () => undefined,
      tail: async (onLine: (line: string) => void) => {
        // Le vrai CLI annonce l'option par DEUX éléments « error » avant le tour (sortie lue le
        // 2026-11-06, Codex 0.166.0) : le faux les rejoue pour qu'un tour normal soit fidèle.
        if (entree.args.includes('--dangerously-bypass-hook-trust')) {
          for (const id of ['item_0', 'item_1']) {
            onLine(
              JSON.stringify({
                type: 'item.completed',
                item: {
                  id,
                  type: 'error',
                  message:
                    '`--dangerously-bypass-hook-trust` is enabled. Enabled hooks may run without review for this invocation.'
                }
              })
            )
          }
        }
        try {
          pendantLeTour(entree, onLine)
        } catch (erreur) {
          queueMicrotask(() => child.emit('close', 1))
          throw erreur
        }
        const refus = refusDuCli()
        onLine(
          JSON.stringify(
            refus
              ? { type: 'turn.failed', error: { message: refus } }
              : { type: 'item.completed', item: { type: 'agent_message', text: 'pong' } }
          )
        )
        queueMicrotask(() => {
          child.exitCode = refus ? 1 : 0
          child.emit('close', child.exitCode)
        })
        return { offset: 1, stopped: false }
      }
    }
  }
}))

import {
  CodexAdapter,
  CodexStructuralFailure,
  compteFastCodex,
  codexExecSpec,
  codexApiEffort,
  codexExecutionEvidenceFromItem,
  codexStructuralFailure,
  structuredEvidenceFields
} from './codex'
import { startDeviceLogin, pollForToken, refreshTokens, CODEX_CLIENT_ID } from './codex-auth'
import {
  FICHIER_CONTROLES_DE_CONFIANCE,
  installerGardeEcritureCodex,
  installerGardeNpmCodex,
  SCRIPT_GARDE_ECRITURE
} from './hooks-des-cli'
import { definirDossierModsAutowin } from './claude'
import { autowinAppDataRoot, configureAutowinAppDataBase } from '../app/app-data'
import { fichiersEditesApresEchec } from '../hooks/default-gate-hooks'
import { detectBlindFixLoop } from '../gates/hooks'
import type { Message, PromptEnvelope } from './types'
import { droitFast, releverDroitsFast } from './fast-mode'
import { EXCLUSIONS_COFFRE } from './cles-du-coffre'

const astra = 'gpt-6.3-astra'
function autoriserAstra(voie: 'codex-exec' | 'codex-responses'): void {
  const compte = compteFastCodex(voie)
  expect(compte).toBeDefined()
  releverDroitsFast(voie, compte, [astra])
}

function compteResponsesLocal(): void {
  const dossier = mkdtempSync(join(tmpdir(), 'codex-responses-'))
  configureAutowinAppDataBase(dossier)
  mkdirSync(autowinAppDataRoot(), { recursive: true })
  writeFileSync(join(autowinAppDataRoot(), 'auth.json'), '{}')
  onTestFinished(() => {
    releverDroitsFast('codex-responses', undefined, [])
    releverDroitsFast('codex-exec', undefined, [])
    configureAutowinAppDataBase(undefined)
    rmSync(dossier, { recursive: true, force: true })
  })
}

describe('codexApiEffort — clamp au set Responses réel (live 2026-07-24)', () => {
  it('valides passés tels quels : low/medium/high/xhigh/max', () => {
    for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) expect(codexApiEffort(e)).toBe(e)
  })
  it('les deux 400 sont remappés : minimal→low, ultra→max', () => {
    expect(codexApiEffort('minimal')).toBe('low')
    expect(codexApiEffort('ultra')).toBe('max')
  })
  it('none/absent → undefined (on omet reasoning)', () => {
    expect(codexApiEffort('none')).toBeUndefined()
    expect(codexApiEffort(undefined)).toBeUndefined()
    expect(codexApiEffort('')).toBeUndefined()
  })
  it('inconnu → high (valide par défaut)', () => {
    expect(codexApiEffort('wat')).toBe('high')
  })
})

/** Fabrique une Response-like minimale pour mocker fetch. */
function jsonRes(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  } as Response
}

/** Response SSE mockée pour l'inférence Codex. */
function sseRes(events: string[]): Response {
  const encoder = new TextEncoder()
  let i = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read: async () => {
            if (i >= events.length) return { done: true, value: undefined }
            return { done: false, value: encoder.encode(events[i++]) }
          }
        }
      }
    }
  } as unknown as Response
}

const conv: Message[] = [{ role: 'user', content: 'salut' }]

describe('CodexAdapter — classification des pannes structurelles', () => {
  it.each([
    ['cache JSON: trailing characters at column 8', 'json-trailing-characters'],
    [
      'schema invalide: supports_reasoning_summaries absent',
      'missing-supports-reasoning-summaries'
    ]
  ])('marque %s sans perdre la cause', (cause, signature) => {
    const error = codexStructuralFailure(new Error(cause))
    expect(error).toBeInstanceOf(CodexStructuralFailure)
    expect(error).toMatchObject({ provider: 'codex', signature, causeText: cause })
  })

  it('ne marque pas une panne transitoire sans signature connue', () => {
    expect(codexStructuralFailure(new Error('timeout temporaire'))).not.toBeInstanceOf(
      CodexStructuralFailure
    )
  })
})

describe('codex-auth — device-code flow (mocké, hors-ligne)', () => {
  it('startDeviceLogin poste le client_id et rend user_code + interval', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      void url
      void init
      return jsonRes(200, { user_code: 'WXYZ-1234', device_auth_id: 'dev1', interval: 5 })
    })
    const login = await startDeviceLogin(fetchFn as unknown as typeof fetch)
    expect(login.userCode).toBe('WXYZ-1234')
    expect(login.intervalMs).toBe(5000)
    const sent = JSON.parse((fetchFn.mock.calls[0][1] as RequestInit).body as string)
    expect(sent.client_id).toBe(CODEX_CLIENT_ID)
  })

  it('pollForToken attend (403) puis échange le code (200) contre des tokens', async () => {
    const calls: number[] = []
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('deviceauth/token')) {
        calls.push(1)
        if (calls.length < 3) return jsonRes(403, {})
        return jsonRes(200, { authorization_code: 'AC', code_verifier: 'VER' })
      }
      // oauth/token exchange
      return jsonRes(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 })
    })
    const tok = await pollForToken(
      { userCode: 'X', deviceAuthId: 'dev1', intervalMs: 1 },
      { fetchFn: fetchFn as unknown as typeof fetch, sleep: async () => {}, maxAttempts: 10 }
    )
    expect(tok.accessToken).toBe('AT')
    expect(tok.refreshToken).toBe('RT')
    expect(calls.length).toBe(3) // 2×403 puis 200
  })

  it('refreshTokens échange le refresh_token', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      void url
      void init
      return jsonRes(200, { access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 })
    })
    const t = await refreshTokens(
      { accessToken: 'old', refreshToken: 'RT', obtainedAt: 0 },
      fetchFn as unknown as typeof fetch
    )
    expect(t.accessToken).toBe('AT2')
    // corps form-urlencoded (contrat live oauth/token), pas JSON
    const sent = new URLSearchParams((fetchFn.mock.calls[0][1] as RequestInit).body as string)
    expect(sent.get('grant_type')).toBe('refresh_token')
    expect(sent.get('refresh_token')).toBe('RT')
  })
})

describe('CodexAdapter — inférence + injection (mocké, hors-ligne)', () => {
  const tokens = {
    accessToken: 'AT',
    refreshToken: 'RT',
    obtainedAt: Date.now(),
    expiresInSec: 3600
  }

  it('streame les deltas SSE et assemble le texte final', async () => {
    const fetchFn = vi.fn(async () =>
      sseRes([
        'data: {"type":"response.output_text.delta","delta":"SA"}\n',
        'data: {"type":"response.output_text.delta","delta":"LUT"}\n',
        'data: {"type":"response.completed","response":{"id":"resp_1"}}\n'
      ])
    )
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const chunks: string[] = []
    const gen = adapter.send(conv, { system: 'SOUL' })
    let step = await gen.next()
    while (!step.done) {
      chunks.push(step.value.delta)
      step = await gen.next()
    }
    expect(chunks.join('')).toBe('SALUT')
    expect(step.value.text).toBe('SALUT')
    expect(step.value.provider).toBe('codex')
    // `response.id` is not resumable until the adapter sends it back as `previous_response_id`.
    // Advertising it as a session would make AgentPilot drop the history on the next turn.
    expect(step.value.sessionId).toBeUndefined()
    expect(step.value.systemInjected).toBe(true)
  })

  it('demande et relaie le résumé du chat Responses sans le doubler ni le mêler à la réponse', async () => {
    let demande: Record<string, unknown> = {}
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      demande = JSON.parse(String(init?.body))
      return sseRes([
        'data: {"type":"response.reasoning_summary_text.delta","item_id":"rs1","summary_index":0,"delta":"Deux "}\n',
        'data: {"type":"response.reasoning_summary_text.delta","item_id":"rs1","summary_index":0,"delta":"cas."}\n',
        'data: {"type":"response.reasoning_summary_text.done","item_id":"rs1","summary_index":0,"text":"Deux cas."}\n',
        'data: {"type":"response.output_item.done","item":{"type":"reasoning","id":"rs1","summary":[{"type":"summary_text","text":"Deux cas."},{"type":"summary_text","text":"Un seul convient."}]}}\n',
        'data: {"type":"response.output_text.delta","delta":"Résultat"}\n',
        'data: {"type":"response.completed","response":{"id":"r"}}'
      ])
    })
    const flux = new CodexAdapter({ fetchFn, loadTokensFn: () => tokens }).send(conv, {
      conversationId: 'conv-9',
      reasoningEffort: 'high'
    })
    const direct: string[] = []
    let pas = await flux.next()
    for (; !pas.done; pas = await flux.next()) {
      if (pas.value.reasoning) direct.push(pas.value.reasoning)
    }
    expect(demande.reasoning).toEqual({ effort: 'high', summary: 'auto' })
    expect(direct).toEqual(['Deux ', 'cas.', '\n\nUn seul convient.'])
    expect(pas.value.thinking).toBe(direct.join(''))
    expect(pas.value.text).toBe('Résultat')
  })

  it('normalise une image générée du flux Responses en artefact', async () => {
    const fetchFn = vi.fn(async () =>
      sseRes([
        'data: {"type":"response.output_item.done","item":{"id":"img_1","type":"image_generation_call","result":"YWJj"}}\n',
        'data: {"type":"response.completed","response":{"id":"resp_image"}}\n'
      ])
    )
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const gen = adapter.send(conv, { model: 'gpt-image-test' })
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toEqual([
      expect.objectContaining({
        id: 'img_1',
        kind: 'image',
        mimeType: 'image/png',
        content: 'YWJj',
        source: { provider: 'codex', model: 'gpt-image-test' }
      })
    ])
  })

  it('normalise un output_file complet du flux Responses en artefact', async () => {
    const fetchFn = vi.fn(async () =>
      sseRes([
        'data: {"type":"response.output_item.done","item":{"id":"file_1","type":"message","content":[{"type":"output_file","filename":"rapport.md","mime_type":"text/markdown","file_data":"data:text/markdown;base64,IyBSYXBwb3J0"}]}}\n',
        'data: {"type":"response.completed","response":{"id":"resp_file"}}\n'
      ])
    )
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const gen = adapter.send(conv, { model: 'gpt-file-test' })
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toEqual([
      expect.objectContaining({
        name: 'rapport.md',
        kind: 'markdown',
        mimeType: 'text/markdown',
        content: 'IyBSYXBwb3J0',
        source: { provider: 'codex', model: 'gpt-file-test' }
      })
    ])
  })

  it('INJECTE le système dans le champ natif `instructions` (preuve)', async () => {
    let captured: Record<string, unknown> = {}
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      captured = JSON.parse(init.body as string)
      return sseRes(['data: {"type":"response.completed","response":{"id":"r"}}\n'])
    })
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const gen = adapter.send(conv, { system: 'REGLE SOUL INJECTEE' })
    let s = await gen.next()
    while (!s.done) s = await gen.next()
    expect(captured.instructions).toBe('REGLE SOUL INJECTEE') // champ natif, pas un message system
    expect((captured.input as unknown[]).length).toBe(1) // le user seul (role=system filtré)
  })

  it('transmet le modèle et l’effort choisis dans Agents', async () => {
    let captured: Record<string, unknown> = {}
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      captured = JSON.parse(init.body as string)
      return sseRes(['data: {"type":"response.completed","response":{"id":"r"}}\n'])
    })
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const gen = adapter.send(conv, {
      model: 'gpt-5.6-terra',
      reasoningEffort: 'high'
    })
    let step = await gen.next()
    while (!step.done) step = await gen.next()
    expect(captured.model).toBe('gpt-5.6-terra')
    expect(captured.reasoning).toEqual({ effort: 'high' })
  })

  it('Fast puis Standard dans le corps Responses, sans toucher à l’effort ni au modèle', async () => {
    compteResponsesLocal()
    autoriserAstra('codex-responses')
    const onFastModeDenied = vi.fn()
    const corps: Record<string, unknown>[] = []
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      corps.push(JSON.parse(String(init?.body)))
      return sseRes(['data: {"type":"response.completed","response":{"service_tier":"default"}}\n'])
    })
    const adapter = new CodexAdapter({ fetchFn, loadTokensFn: () => tokens })
    const traces: PromptEnvelope[] = []
    for (const fastMode of [true, false, undefined]) {
      const opts = {
        model: 'gpt-6.3-astra',
        reasoningEffort: 'xhigh',
        fastMode,
        onFastModeDenied,
        observePrompt: (trace: PromptEnvelope) => traces.push(trace)
      }
      const gen = adapter.send(conv, opts)
      let step = await gen.next()
      while (!step.done) step = await gen.next()
      expect(adapter.describePrompt(conv, opts).options.fastModeRequested).toBe(fastMode === true)
      expect(traces.at(-1)?.options).toMatchObject({
        body: corps.at(-1),
        fastModeRequested: fastMode === true
      })
    }
    expect(corps[1]).toMatchObject({
      model: 'gpt-6.3-astra',
      reasoning: { effort: 'xhigh' },
      store: false,
      stream: true
    })
    expect(corps[1]).not.toHaveProperty('service_tier')
    expect(corps[0]).toEqual({ ...corps[1], service_tier: 'priority' })
    expect(corps[2]).toEqual(corps[1])
    expect(onFastModeDenied).not.toHaveBeenCalled()
    expect(droitFast('codex-responses', compteFastCodex('codex-responses'), astra)).toBeDefined()
  })

  it.each([403, 200])(
    'Fast refusé par Responses (HTTP %i) remonte sans second envoi',
    async (status) => {
      compteResponsesLocal()
      autoriserAstra('codex-responses')
      const onFastModeDenied = vi.fn()
      const message = 'Fast mode disabled by organization'
      const fetchFn = vi.fn(async () =>
        status === 403
          ? new Response(message, { status })
          : sseRes([
              `data: ${JSON.stringify({ type: 'response.failed', response: { error: { message } } })}\n`
            ])
      )
      const adapter = new CodexAdapter({ fetchFn, loadTokensFn: () => tokens })
      await expect(
        adapter.send(conv, { fastMode: true, model: 'gpt-6.3-astra', onFastModeDenied }).next()
      ).rejects.toMatchObject({
        message: expect.stringContaining(message),
        retryable: false
      })
      expect(fetchFn).toHaveBeenCalledTimes(1)
      expect(onFastModeDenied).toHaveBeenCalledWith({
        transport: 'codex-responses',
        model: astra,
        reason: 'service_tier_denied'
      })
      expect(
        droitFast('codex-responses', compteFastCodex('codex-responses'), astra)
      ).toBeUndefined()
    }
  )

  it('une réponse Fast commencée avant un refus ne réautorise pas le modèle', async () => {
    compteResponsesLocal()
    autoriserAstra('codex-responses')
    const corps: Record<string, unknown>[] = []
    let finir!: (response: Response) => void
    const attente = new Promise<Response>((resolve) => {
      finir = resolve
    })
    const succes = (service_tier: string) =>
      sseRes([
        'data: ' +
          JSON.stringify({ type: 'response.completed', response: { model: astra, service_tier } }) +
          '\n'
      ])
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      corps.push(JSON.parse(String(init?.body)))
      if (corps.length === 1) return attente
      if (corps.length === 2) return new Response('Fast mode disabled', { status: 403 })
      return succes('default')
    })
    const adapter = new CodexAdapter({ fetchFn, loadTokensFn: () => tokens })
    const envoyer = async () => {
      const flux = adapter.send(conv, { fastMode: true, model: astra })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
    }
    const enCours = envoyer()
    await expect(envoyer()).rejects.toMatchObject({ retryable: false })
    finir(succes('priority'))
    await enCours
    await envoyer()
    expect(corps.map((c) => c.service_tier)).toEqual(['priority', 'priority', undefined])
  })

  it('Responses exige son propre accord actuel et ne reprend jamais celui de codex exec', async () => {
    compteResponsesLocal()
    releverDroitsFast('codex-exec', compteFastCodex('codex-responses'), [astra])
    const corps: Record<string, unknown>[] = []
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      corps.push(JSON.parse(String(init?.body)))
      const response = { model: astra, service_tier: corps.length === 2 ? 'priority' : 'default' }
      return sseRes(['data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n'])
    })
    const adapter = new CodexAdapter({ fetchFn, loadTokensFn: () => tokens })
    for (const model of [astra, astra, astra, 'autre-modele', astra]) {
      if (corps.length === 4)
        writeFileSync(join(autowinAppDataRoot(), 'auth.json'), '{"autre":true}')
      const flux = adapter.send(conv, { fastMode: true, model, reasoningEffort: 'xhigh' })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
    }
    expect(corps.map((c) => c.service_tier)).toEqual([
      undefined,
      undefined,
      'priority',
      undefined,
      undefined
    ])
    expect(corps.every((c) => (c.reasoning as { effort: string }).effort === 'xhigh')).toBe(true)
  })

  it('sérialise réellement le texte, les images et les fichiers joints', async () => {
    let captured: Record<string, unknown> = {}
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      captured = JSON.parse(init.body as string)
      return sseRes(['data: {"type":"response.completed","response":{"id":"r"}}\n'])
    })
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const messages: Message[] = [
      {
        role: 'user',
        content: 'Analyse ces fichiers',
        attachments: [
          {
            name: 'notes.md',
            mimeType: 'text/markdown',
            size: 7,
            kind: 'text',
            content: '# Notes'
          },
          {
            name: 'capture.png',
            mimeType: 'image/png',
            size: 3,
            kind: 'image',
            content: 'YWJj'
          },
          {
            name: 'document.pdf',
            mimeType: 'application/pdf',
            size: 3,
            kind: 'file',
            content: 'ZGVm'
          }
        ]
      }
    ]

    let observed: unknown
    const gen = adapter.send(messages, {
      observePrompt: (prompt) => {
        observed = prompt
      }
    })
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    const input = captured.input as Array<{ content: Array<Record<string, string>> }>
    expect(input[0].content).toEqual([
      { type: 'input_text', text: 'Analyse ces fichiers' },
      { type: 'input_text', text: '<fichier nom="notes.md">\n# Notes\n</fichier>' },
      { type: 'input_image', image_url: 'data:image/png;base64,YWJj' },
      {
        type: 'input_file',
        filename: 'document.pdf',
        file_data: 'data:application/pdf;base64,ZGVm'
      }
    ])
    expect((observed as { options: { body: unknown } }).options.body).toEqual(captured)
  })

  it('sans système → instructions absent (contrôle négatif)', async () => {
    let captured: Record<string, unknown> = {}
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      captured = JSON.parse(init.body as string)
      return sseRes(['data: {"type":"response.completed","response":{"id":"r"}}\n'])
    })
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => tokens
    })
    const gen = adapter.send(conv)
    let s = await gen.next()
    while (!s.done) s = await gen.next()
    expect(captured.instructions).toBeUndefined()
  })

  it('auth() suit le jeton Autowin, sinon la session du CLI', async () => {
    const fetchFn = (async () => jsonRes(200, {})) as unknown as typeof fetch
    const sansRien = new CodexAdapter({
      fetchFn,
      loadTokensFn: () => null,
      cliConnecteFn: async () => false
    })
    expect(await sansRien.auth()).toBe(false)
    const parLeCli = new CodexAdapter({
      fetchFn,
      loadTokensFn: () => null,
      cliConnecteFn: async () => true
    })
    expect(await parLeCli.auth()).toBe(true)
  })
})

describe('CodexAdapter — exécution agentique locale', () => {
  it('borne codex exec au workspace-write et au cwd demandé', () => {
    const spec = codexExecSpec(
      'C:\\repo',
      'gpt-5.6-sol',
      'workspace-write',
      'high',
      'C:\\AppData',
      () => true
    )
    expect(spec.cwd).toBe('C:\\repo')
    expect(spec.args).toContain('workspace-write')
    expect(spec.args).toContain('C:\\repo')
    expect(spec.args).toContain('gpt-5.6-sol')
    expect(spec.args).not.toContain('danger-full-access')
    expect(spec.args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
  })

  it('supprime l’auto-load AGENTS.md par défaut (souveraineté contexte), désactivable', () => {
    const on = codexExecSpec('C:\\repo', 'm', 'read-only', undefined, 'C:\\AppData', () => true)
    expect(on.args).toContain('project_doc_max_bytes=0')
    const off = codexExecSpec(
      'C:\\repo',
      'm',
      'read-only',
      undefined,
      'C:\\AppData',
      () => true,
      false
    )
    expect(off.args).not.toContain('project_doc_max_bytes=0')
  })

  it('échoue explicitement quand le CLI local est absent', () => {
    expect(() =>
      codexExecSpec('C:\\repo', 'gpt-5.6-sol', 'workspace-write', 'low', 'C:\\Missing', () => false)
    ).toThrow(/Codex CLI introuvable/)
  })
})

describe('CodexAdapter — attribution des fichiers', () => {
  // fix-ok: trois correctifs sur deux fichiers déclenchaient aussi un refus pour leur libellé commun.
  it('compte seulement les deux fichiers du correctif et exige une cause pour chacun', () => {
    const a = 'src/a, bis.ts'
    const b = 'src/b.ts'
    const correction = codexExecutionEvidenceFromItem({
      type: 'file_change',
      status: 'completed',
      changes: [a, b].map((path) => ({ path, kind: 'update' }))
    })
    expect(correction[0].paths).toEqual([a, b])
    expect(correction[0].path).toBeUndefined()
    const editions = fichiersEditesApresEchec(
      [...correction, ...correction, ...correction],
      undefined,
      true
    )
    expect(editions).toEqual({ [a]: 3, [b]: 3 })
    // À la reprise, les trois anciennes traces peuvent encore porter le même libellé groupé.
    const ancienne = { ...correction[0], path: `${a}, ${b}` }
    expect(fichiersEditesApresEchec([ancienne, ancienne, ancienne], undefined, true)).toEqual(
      editions
    )
    expect(detectBlindFixLoop(editions, { [a]: true })).toEqual([
      expect.objectContaining({ detail: expect.stringContaining(`3 édits de ${b} sans cause`) })
    ])
    expect(detectBlindFixLoop(editions, { [a]: true, [b]: true })).toEqual([])
    const autre = 'src/autre, fichier.ts'
    expect(fichiersEditesApresEchec([{ ...correction[0], path: autre }], undefined, true)).toEqual({
      [a]: 1,
      [b]: 1,
      [autre]: 1
    })
  })

  it('normalise les chemins absolus du worktree avant attribution', () => {
    expect(
      structuredEvidenceFields(
        {
          type: 'file_change',
          changes: {
            'C:\\repo\\.claude\\worktrees\\run-1\\src\\feature.ts': { type: 'update' }
          }
        },
        'C:\\repo\\.claude\\worktrees\\run-1'
      ).paths
    ).toEqual(['src/feature.ts'])
  })
})

describe('codexExecSpec — recherche web vive', () => {
  /*
   * La consigne injectee dans CHAQUE phase promet WebSearch/WebFetch « sur toutes les branches ».
   * Sans cette cle, une branche Codex devinait la ou une branche Claude lisait. `--search` est
   * REFUSE par `codex exec` (mesure du 2026-09-09, codex-cli 0.151.0) : seule la cle passe.
   */
  it('active tools.web_search par cle de configuration, jamais par --search', () => {
    const args = codexExecSpec('C:\\repo', 'gpt-5.6-sol', 'workspace-write', 'low', 'C:\\AppData', () => true).args
    const i = args.indexOf('tools.web_search=true')
    expect(i).toBeGreaterThan(0)
    expect(args[i - 1]).toBe('-c')
    expect(args).not.toContain('--search')
  })
})

/*
 * LES GARDES DE CODEX. Codex lit `$CODEX_HOME/hooks.json` malgré `--ignore-user-config`, mais pas
 * la validation des contrôles, rangée dans `config.toml` : sans `--dangerously-bypass-hook-trust`,
 * la garde ne tourne pas (mesuré le 2026-11-06, Codex 0.166.0). L'option fait tourner TOUS les
 * contrôles activés sans relecture : l'app ne la passe qu'après avoir vérifié qu'il n'y a que les siens.
 */
describe('Codex — la relecture des contrôles levée seulement pour des contrôles connus', () => {
  const GARDE = resolve(__dirname, '..', '..', '..', 'scripts', 'garde-npm-modules.mjs')
  // fix-ok: le nom de l'entreprise était recopié dans la commande du contrôle tiers ; rouge mesuré : separation-entreprise.test.ts listait ce fichier. Nom fictif désormais, la confiance vient de la liste du poste.
  const COMMANDE_DU_POSTE =
    'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\Outils\\CerveauFictif\\cerveau-fictif-hook.ps1"'
  const DU_POSTE = {
    matcher: '',
    hooks: [{ type: 'command', command: COMMANDE_DU_POSTE, timeout: 15 }]
  }
  const GARDE_NPM = {
    matcher: 'Bash',
    hooks: [{ type: 'command', command: `node "${GARDE}"`, timeout: 10, onFailure: 'block' }]
  }
  const GARDE_ECRITURE = {
    matcher: 'Bash|apply_patch',
    hooks: [
      {
        type: 'command',
        command: `node "${join(dirname(GARDE), SCRIPT_GARDE_ECRITURE)}"`,
        timeout: 10,
        onFailure: 'block'
      }
    ]
  }
  const GARDES = [GARDE_NPM, GARDE_ECRITURE]
  const avant = { home: process.env.CODEX_HOME, bin: process.env.CODEX_BIN }
  let dossier: string

  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'codex-controles-'))
    for (const nom of EXCLUSIONS_COFFRE.codex) vi.stubEnv(nom, undefined)
    mkdirSync(join(dossier, 'depot', '.git'), { recursive: true })
    // Le chemin du fichier des contrôles vient de CODEX_HOME, comme pour Codex : jamais le vrai.
    process.env.CODEX_HOME = join(dossier, 'maison')
    process.env.CODEX_BIN = 'codex-test'
    mkdirSync(process.env.CODEX_HOME)
    writeFileSync(join(process.env.CODEX_HOME, 'auth.json'), '{}')
    autoriserAstra('codex-exec')
    // La liste de confiance du poste vit dans le dossier de données de l'app : celui du test.
    configureAutowinAppDataBase(join(dossier, 'donnees'))
    mkdirSync(autowinAppDataRoot(), { recursive: true })
    lancements.length = 0
  })
  afterEach(() => {
    pendantLeTour.mockReset()
    definirDossierModsAutowin(undefined)
    vi.unstubAllEnvs()
    releverDroitsFast('codex-exec', undefined, [])
    for (const [cle, valeur] of [
      ['CODEX_HOME', avant.home],
      ['CODEX_BIN', avant.bin]
    ] as const) {
      if (valeur === undefined) delete process.env[cle]
      else process.env[cle] = valeur
    }
    configureAutowinAppDataBase(undefined)
    rmSync(dossier, { recursive: true, force: true })
  })

  const controles = (hooks: Record<string, unknown>): void =>
    writeFileSync(join(process.env.CODEX_HOME!, 'hooks.json'), JSON.stringify({ hooks }))
  const listeDuPoste = (commandes: string[] = [COMMANDE_DU_POSTE]): void =>
    writeFileSync(
      join(autowinAppDataRoot(), FICHIER_CONTROLES_DE_CONFIANCE),
      JSON.stringify({
        controles: commandes.map((command) => ({ evenement: 'UserPromptSubmit', command }))
      })
    )

  async function tourDeChat(): Promise<{
    args: string[]
    fil: string[]
    preuves: Array<{ type: string }>
  }> {
    const adapter = new CodexAdapter({ loadTokensFn: () => null })
    const flux = adapter.send([{ role: 'user', content: 'ping' }], {
      conversationId: 'conv-1',
      workspaceCwd: join(dossier, 'depot')
    })
    const fil: string[] = []
    let pas = await flux.next()
    for (; !pas.done; pas = await flux.next()) {
      if (pas.value.reasoning) fil.push(pas.value.reasoning)
    }
    return {
      args: lancements.at(-1)!.args,
      fil,
      preuves: (pas.value.executionEvidence ?? []) as Array<{ type: string }>
    }
  }

  it.each([
    'service_tier priority is not available for this account',
    'Fast mode is unavailable for this account',
    'service_tier_not_allowed'
  ])('un refus Fast de codex exec est terminal pour cet appel (%s)', async (refus) => {
    controles({ PreToolUse: [GARDE_NPM] })
    const adapter = new CodexAdapter({ loadTokensFn: () => null })
    const compte = compteFastCodex('codex-exec')
    releverDroitsFast('codex-exec', compte, [astra, 'autre-modele'])
    const onFastModeDenied = vi.fn()
    refusDuCli.mockReturnValueOnce(refus)
    await expect(
      adapter.send(conv, { fastMode: true, model: 'gpt-6.3-astra', onFastModeDenied }).next()
    ).rejects.toMatchObject({
      message: expect.stringContaining(refus),
      retryable: false
    })
    expect(lancements).toHaveLength(1)
    expect(onFastModeDenied).toHaveBeenCalledOnce()
    expect(Boolean(droitFast('codex-exec', compte, 'autre-modele'))).toBe(
      !refus.includes('account')
    )
    const rejouer = async () => {
      const flux = adapter.send(conv, { model: astra, fastMode: true, reasoningEffort: 'xhigh' })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
      const args = lancements.at(-1)!.args
      expect(args).toContain('model_reasoning_effort="xhigh"')
      return args.includes('service_tier="fast"')
    }
    expect(await rejouer()).toBe(false)
    autoriserAstra('codex-exec')
    expect(await rejouer()).toBe(true)
    process.env.CODEX_HOME = join(dossier, 'inconnu')
    mkdirSync(process.env.CODEX_HOME)
    controles({ PreToolUse: [GARDE_NPM] })
    expect(await rejouer()).toBe(false)
  })

  it('un agent qui change de connexion ne reçoit pas le droit de la session CLI', async () => {
    controles({ PreToolUse: [GARDE_NPM] })
    const adapter = new CodexAdapter({ loadTokensFn: () => null })
    const flux = adapter.send(conv, {
      model: astra,
      fastMode: true,
      reasoningEffort: 'xhigh',
      execution: {
        cwd: join(dossier, 'depot'),
        sandbox: 'read-only',
        agentEnv: { CODEX_API_KEY: 'factice' }
      }
    })
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
    expect(lancements[0].args).not.toContain('service_tier="fast"')
    expect(lancements[0].args).toContain('model_reasoning_effort="xhigh"')
  })

  it.each(['chat', 'agent'])(
    'Fast puis Standard sur codex exec (%s), même à la relance',
    async (voie) => {
      controles({ PreToolUse: [GARDE_NPM] })
      const adapter = new CodexAdapter({ loadTokensFn: () => null })
      const traces: PromptEnvelope[] = []
      const cwd = join(dossier, 'depot')
      for (const fastMode of [true, true, false, undefined]) {
        const flux = adapter.send(conv, {
          model: 'gpt-6.3-astra',
          reasoningEffort: 'xhigh',
          fastMode,
          workspaceCwd: cwd,
          execution: voie === 'agent' ? { cwd, sandbox: 'read-only' } : undefined,
          resumeSessionId: lancements.length ? 'session-precedente' : undefined,
          observePrompt: (trace) => traces.push(trace)
        })
        let pas = await flux.next()
        while (!pas.done) pas = await flux.next()
        const args = lancements.at(-1)!.args
        expect(traces.at(-1)?.options).toMatchObject({
          argv: args,
          fastModeRequested: fastMode === true
        })
        const index = args.indexOf('service_tier="fast"')
        if (fastMode)
          expect(args.slice(index - 1, index + 1)).toEqual(['-c', 'service_tier="fast"'])
        else expect(args.some((arg) => arg.includes('service_tier'))).toBe(false)
      }
      // fix-ok: même sans fil, le contrôle Bash crée un dossier temporaire différent à chaque appel.
      const argumentsStables = lancements.map((appel) => {
        const dossierDuTour = JSON.stringify(dirname(scriptDuControle(appel))).slice(1, -1)
        return appel.args.map((arg) => arg.replace(dossierDuTour, '<tour>'))
      })
      const standard = argumentsStables[2]
      expect(standard).toEqual(
        expect.arrayContaining([
          '--ignore-user-config',
          '--ephemeral',
          '--model',
          'gpt-6.3-astra',
          'model_reasoning_effort="xhigh"',
          'tools.web_search=true',
          'read-only'
        ])
      )
      expect(argumentsStables[3]).toEqual(standard)
      for (const args of argumentsStables.slice(0, 2)) {
        const index = args.indexOf('service_tier="fast"')
        expect([...args.slice(0, index - 1), ...args.slice(index + 1)]).toEqual(standard)
      }
    }
  )

  it('les deux gardes et un contrôle listé par le poste permettent le chat avec --ignore-user-config', async () => {
    listeDuPoste()
    controles({ UserPromptSubmit: [DU_POSTE], PreToolUse: GARDES })
    const { args, fil } = await tourDeChat()
    expect(args).toContain('--dangerously-bypass-hook-trust')
    expect(args).toContain('--ignore-user-config')
    expect(fil.join('\n')).not.toMatch(/Garde npm/)
  })

  it('la garde npm et un contrôle de confiance ne remplacent pas la garde d’écriture du chat', async () => {
    listeDuPoste()
    controles({ UserPromptSubmit: [DU_POSTE], PreToolUse: [GARDE_NPM] })
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringContaining('garde d’écriture'),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
  })

  it.each([
    ['workspace-write', 'conv-2'],
    ['danger-full-access', undefined]
  ] as const)('%s, fil %s : la garde npm seule ne suffit pas', async (sandbox, fil) => {
    const lancer = async () => {
      const flux = new CodexAdapter().send(conv, {
        execution: {
          cwd: join(dossier, 'depot'),
          sandbox,
          agentEnv: fil ? { AUTOWIN_CONVERSATION_ID: fil } : undefined
        }
      })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
    }
    controles({ PreToolUse: [GARDE_NPM] })
    await expect(lancer()).rejects.toMatchObject({
      message: expect.stringContaining('garde d’écriture'),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
    controles({ PreToolUse: GARDES })
    await lancer()
    expect(lancements).toHaveLength(1)
    expect(lancements[0].args).toContain('--dangerously-bypass-hook-trust')
  })

  it('le chat refuse de démarrer tant que le script npm déclaré est absent', async () => {
    const npm = join(dossier, 'garde-npm-modules.mjs')
    const ecriture = join(dossier, SCRIPT_GARDE_ECRITURE)
    const fichier = join(process.env.CODEX_HOME!, 'hooks.json')
    const compte = vi.spyOn(await import('./codex-comptes'), 'gardeNpmCodex').mockReturnValue(npm)
    onTestFinished(() => compte.mockRestore())
    writeFileSync(ecriture, readFileSync(join(dirname(GARDE), SCRIPT_GARDE_ECRITURE)))
    installerGardeNpmCodex(fichier, npm)
    installerGardeEcritureCodex(fichier, ecriture)
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringContaining(npm),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
    writeFileSync(npm, readFileSync(GARDE))
    await tourDeChat()
    expect(lancements).toHaveLength(1)
  })

  it('une garde d’écriture sans blocage en cas de panne ne protège pas le chat', async () => {
    const ancienne = {
      ...GARDE_ECRITURE,
      hooks: [{ ...GARDE_ECRITURE.hooks[0], onFailure: undefined }]
    }
    controles({ PreToolUse: [GARDE_NPM, ancienne] })
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringContaining('garde d’écriture'),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
  })

  it('un contrôle absent de la liste du poste est nommé dans le refus avant lancement', async () => {
    // Sans liste, puis avec une liste qui en nomme un autre : jamais de confiance par défaut.
    for (const liste of [undefined, ['powershell.exe -File "C:\\Outils\\autre-hook.ps1"']]) {
      if (liste) listeDuPoste(liste)
      controles({ UserPromptSubmit: [DU_POSTE], PreToolUse: GARDES })
      await expect(tourDeChat()).rejects.toMatchObject({
        message: expect.stringContaining(`UserPromptSubmit : ${COMMANDE_DU_POSTE}`),
        retryable: false
      })
      expect(lancements).toHaveLength(0)
    }
  })

  it('l’avis que Codex émet pour l’option n’apparaît ni comme « error — terminé » ni comme preuve', async () => {
    listeDuPoste()
    controles({ UserPromptSubmit: [DU_POSTE], PreToolUse: GARDES })
    const { args, fil, preuves } = await tourDeChat()
    expect(args).toContain('--dangerously-bypass-hook-trust')
    expect(fil.join('\n')).not.toMatch(/error — terminé/)
    expect(fil).toEqual([])
    expect(preuves.filter((preuve) => preuve.type === 'error')).toEqual([])
  })

  it('jumeau : un autre élément « error » reste une preuve, la reprise après plantage comprise', () => {
    const avis = {
      type: 'error',
      message:
        '`--dangerously-bypass-hook-trust` is enabled. Enabled hooks may run without review for this invocation.'
    }
    expect(codexExecutionEvidenceFromItem(avis)).toEqual([])
    const autre = { type: 'error', message: 'stream disconnected before completion' }
    expect(codexExecutionEvidenceFromItem(autre)).toHaveLength(1)
  })

  // fix-ok: la présence d'une garde bloquante masquait une deuxième déclaration de la même garde.
  it.each([
    ['npm', [...GARDES, GARDE_NPM]],
    [
      'écriture',
      [GARDE_NPM, { ...GARDE_ECRITURE, hooks: [...GARDE_ECRITURE.hooks, ...GARDE_ECRITURE.hooks] }]
    ],
    ['npm', [{ ...GARDE_NPM, hooks: [{ ...GARDE_NPM.hooks[0], onFailure: undefined }] }, ...GARDES]]
  ] as const)('refuse la garde %s en double avant lancement (%#)', async (nom, groupes) => {
    controles({ PreToolUse: groupes })
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringMatching(new RegExp(nom + '.*plusieurs fois')),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
    controles({ PreToolUse: GARDES })
    await tourDeChat()
    expect(lancements).toHaveLength(1)
  })

  it('un contrôle inconnu bloque le chat avant lancement, même si les autres sont reconnus', async () => {
    listeDuPoste()
    controles({
      UserPromptSubmit: [DU_POSTE],
      PreToolUse: [...GARDES, { hooks: [{ type: 'command', command: 'node C:\\inconnu.mjs' }] }]
    })
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringMatching(/Lancement de Codex refusé.*node C:\\inconnu\.mjs/),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
  })

  it.each([
    [
      'ajout d’un contrôle inconnu',
      { PreToolUse: GARDES, UserPromptSubmit: [DU_POSTE] },
      COMMANDE_DU_POSTE
    ],
    ['retrait de la garde d’écriture', { PreToolUse: [GARDE_NPM] }, 'garde d’écriture'],
    [
      'retour à la garde npm sans blocage en cas de panne',
      {
        PreToolUse: [
          { ...GARDE_NPM, hooks: [{ ...GARDE_NPM.hooks[0], onFailure: undefined }] },
          GARDE_ECRITURE
        ]
      },
      'garde npm'
    ]
  ] as const)('%s pendant la préparation : lancement refusé', async (_, apres, raison) => {
    controles({ PreToolUse: GARDES })
    const module = await import('./gardes-tour-codex')
    const preparer = module.armerGardesCodex
    const preparation = vi.spyOn(module, 'armerGardesCodex')
    onTestFinished(() => preparation.mockRestore())
    let temporaire = ''
    preparation.mockImplementationOnce(async (opts, npm) => {
      const gardes = await preparer(opts, npm)
      temporaire = gardes.dossier
      controles(apres)
      return gardes
    })
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringContaining(raison),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
    expect(temporaire).not.toBe('')
    expect(existsSync(temporaire)).toBe(false)
  })

  it.each([
    ['workspace-write', 'conv-2'],
    ['read-only', 'conv-2'],
    ['read-only', undefined],
    ['workspace-write', undefined]
  ] as const)('sans garde npm, refus avant lancement (%s, fil %s)', async (sandbox, fil) => {
    controles({ PreToolUse: [] })
    const flux = new CodexAdapter().send(conv, {
      execution: {
        cwd: join(dossier, 'depot'),
        sandbox,
        agentEnv: fil ? { AUTOWIN_CONVERSATION_ID: fil } : undefined
      }
    })
    await expect(flux.next()).rejects.toMatchObject({
      message: expect.stringContaining('la garde npm manque'),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
  })

  function scriptDuControle(appel: Lancement, outilApres?: string): string {
    const evenement = outilApres ? 'PostToolUse' : 'PreToolUse'
    const config = appel.args.filter((a) => a.startsWith('hooks.' + evenement + '='))
    expect(config).toHaveLength(1)
    if (!outilApres) expect(config[0]).toContain('onFailure="block"')
    const groupes = config[0].split('{matcher=').slice(1)
    const filtre = outilApres ? '^' + outilApres + '$' : '.*'
    const groupe = groupes.filter((g) => g.startsWith(JSON.stringify(filtre) + ','))
    expect(groupe).toHaveLength(1)
    const commande: unknown = JSON.parse(/command=("(?:\\.|[^"\\])*")/.exec(groupe[0])![1])
    if (typeof commande !== 'string') throw new Error('Commande du contrôle Codex invalide')
    return /^node "(.+)"$/.exec(commande)![1]
  }

  function outil(
    appel: Lancement,
    nom: string,
    command: unknown,
    apres: boolean | 'echec' = false,
    id = 'appel'
  ) {
    const evenement = apres ? 'PostToolUse' : 'PreToolUse'
    const script = scriptDuControle(appel, apres ? nom : undefined)
    const r = spawnSync(process.execPath, [script], {
      cwd: appel.cwd,
      env: appel.env,
      encoding: 'utf8',
      input: JSON.stringify({
        hook_event_name: evenement,
        session_id: 'session',
        tool_use_id: id,
        cwd: appel.cwd,
        tool_name: nom,
        tool_input: { command },
        ...(apres
          ? {
              tool_response: nom === 'Bash' ? 'sortie' : `Exit code: ${apres === 'echec' ? 1 : 0}\n`
            }
          : {})
      })
    })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : undefined
  }

  it('Bash et apply_patch exigent une commande exploitable, les autres outils en sont dispensés', async () => {
    controles({ PreToolUse: GARDES })
    pendantLeTour.mockImplementationOnce((appel) => {
      for (const nom of ['Bash', 'apply_patch']) {
        for (const entree of [undefined, '', '  ', 42, ['git status']]) {
          expect(outil(appel, nom, entree)).toMatchObject({
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringMatching(/commande|correctif/i)
          })
        }
      }
      for (const texte of ['*** Begin Patch\n*** End Patch', '*** Add File:   ', 'texte']) {
        expect(outil(appel, 'apply_patch', texte)?.permissionDecision).toBe('deny')
      }
      expect(
        outil(
          appel,
          'apply_patch',
          '*** Begin Patch\n*** Add File: a.ts\n+git reset --hard\n*** End Patch'
        )
      ).toBeUndefined()
      expect(outil(appel, 'mcp__autowin__lire', undefined)).toBeUndefined()
      expect(outil(appel, 'Bash', 'git status')).toBeUndefined()
    })
    await tourDeChat()
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('Bash rend les mêmes décisions que Claude pour Git, SQL et les réglages de production', async () => {
    controles({ PreToolUse: GARDES })
    pendantLeTour.mockImplementationOnce((appel) => {
      const commun = join(dirname(scriptDuControle(appel)), 'garde-git-destructeur.mjs')
      for (const [command, interdit] of [
        ['git reset --hard', true],
        ['git status', false],
        ['sqlcmd -S srv-prod -d Ventes -Q "DELETE FROM clients"', true],
        ['npm run sqlcmd-docs', false],
        ['Set-Content prod-niveau.json non', true],
        ['Set-Content local.json oui', false]
      ] as const) {
        const claude = spawnSync(process.execPath, [commun], {
          cwd: appel.cwd,
          env: appel.env,
          encoding: 'utf8',
          input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } })
        })
        expect(claude.status, claude.stderr).toBe(0)
        const decision = outil(appel, 'Bash', command)
        expect(decision?.permissionDecision).toBe(interdit ? 'deny' : undefined)
        expect(decision).toEqual(
          claude.stdout ? JSON.parse(claude.stdout).hookSpecificOutput : undefined
        )
      }
    })
    await tourDeChat()
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('le compte fourni à la commande est celui qui doit être vérifié', async () => {
    const compte = join(dossier, 'autre-compte')
    mkdirSync(compte)
    controles({ PreToolUse: GARDES })
    const lancer = async () => {
      const flux = new CodexAdapter().send(conv, {
        execution: {
          cwd: join(dossier, 'depot'),
          sandbox: 'workspace-write',
          agentEnv: { CODEX_HOME: compte }
        }
      })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
    }
    writeFileSync(join(compte, 'hooks.json'), '{')
    await expect(lancer()).rejects.toMatchObject({ retryable: false })
    expect(lancements).toHaveLength(0)
    writeFileSync(join(compte, 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: GARDES } }))
    controles({ PreToolUse: [] })
    await lancer()
    expect(lancements).toHaveLength(1)
    expect(lancements[0].env.CODEX_HOME).toBe(compte)
  })

  it('chat : refus, rappels et messages une seule fois, avertissement après le terminal', async () => {
    controles({ PreToolUse: GARDES })
    definirDossierModsAutowin(resolve(__dirname, '../../../mods/autowin'))
    let temporaire = ''
    pendantLeTour.mockImplementationOnce((appel) => {
      temporaire = dirname(scriptDuControle(appel))
      expect(existsSync(join(temporaire, 'tests-non-comptes.mjs'))).toBe(true)
      expect(existsSync(join(temporaire, 'cause-en-cours.mjs'))).toBe(false)
      const journal = join(autowinAppDataRoot(), 'orientations-en-cours.jsonl')
      writeFileSync(
        journal,
        JSON.stringify({
          type: 'orientation',
          fil: 'conv-1',
          at: Date.now(),
          texte: 'priorité du fil',
          id: '1'
        }) + '\n'
      )
      writeFileSync(
        join(autowinAppDataRoot(), 'messages-entre-fils.jsonl'),
        JSON.stringify({
          type: 'message',
          de: { fil: 'conv-2' },
          a: 'conv-1',
          nature: 'info',
          at: Date.now(),
          texte: 'message voisin',
          id: '2'
        }) + '\n'
      )
      expect(outil(appel, 'Bash', 'git reset --hard').permissionDecision).toBe('deny')
      const correctif =
        '*** Begin Patch\n*** Add File: ok.ts\n+test\n*** Update File: a.ts\n*** Move to: '
      expect(
        outil(appel, 'apply_patch', correctif + 'prod-niveau.json\n*** End Patch')
          .permissionDecision
      ).toBe('deny')
      expect(readFileSync(journal, 'utf8')).not.toContain('solde')
      const lecture = 'cat .autowin-data/autowin-os/conversations.json'
      const texte = outil(appel, 'Bash', lecture).additionalContext
      expect(texte).toContain('priorité du fil')
      expect(texte).toContain('message voisin')
      expect(texte).toContain('Rappel [conversations-json-direct]')
      expect(outil(appel, 'Bash', lecture)).toBeUndefined()
      expect(outil(appel, 'apply_patch', correctif + 'autre.json\n*** End Patch')).toBeUndefined()
      expect(outil(appel, 'Bash', 'npm test | head', true).additionalContext).toContain(
        'ne comptera PAS'
      )
      expect(outil(appel, 'Bash', 'npm test', true)).toBeUndefined()
      expect(outil(appel, 'Bash', 'git status')).toBeUndefined()
      expect(outil(appel, 'mcp__autowin__lire', 'a')).toBeUndefined()
      expect(outil(appel, 'mcp__autowin__lire', 'a')).toBeUndefined()
      expect(outil(appel, 'mcp__autowin__lire', 'a').permissionDecisionReason).toMatch(/3e fois/)
    })
    await tourDeChat()
    expect(pendantLeTour).toHaveBeenCalledOnce()
    expect(existsSync(temporaire)).toBe(false)
  })

  it('agent : seul un test en échec arme les trois tentatives, y compris sans retour de Codex', async () => {
    controles({ PreToolUse: GARDES })
    const cwd = join(dossier, 'depot')
    pendantLeTour.mockImplementationOnce((appel, ligne) => {
      const temporaire = dirname(scriptDuControle(appel))
      expect(existsSync(join(temporaire, 'cause-en-cours.mjs'))).toBe(true)
      expect(existsSync(join(temporaire, 'tests-non-comptes.mjs'))).toBe(false)
      const terminer = (commande: string, code: number) =>
        ligne(
          JSON.stringify({
            type: 'item.completed',
            item: {
              type: 'command_execution',
              command: '"C:\\Windows\\powershell.exe" -Command \'' + commande + "'",
              exit_code: code,
              status: code ? 'failed' : 'completed'
            }
          })
        )
      const modifier = (n: number, apres = false) =>
        outil(
          appel,
          'apply_patch',
          '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+' + n + '\n*** End Patch',
          apres,
          String(n)
        )
      terminer('npm test', 0)
      terminer('git status', 1)
      for (const n of [1, 2, 3]) expect(modifier(n)).toBeUndefined()
      terminer('npm test', 1)
      expect(modifier(4)).toBeUndefined()
      expect(modifier(4, true)).toBeUndefined()
      expect(modifier(5)).toBeUndefined()
      expect(modifier(6).additionalContext).toContain('3 édits de a.ts')
      expect(modifier(6, true)).toBeUndefined()
      expect(modifier(7)).toBeUndefined()
      for (const n of [1, 2, 3]) {
        const texte = '// fix-ok: cause mesurée ' + n
        const patch =
          '*** Begin Patch\n*** Update File: b.ts\n@@\n-a\n+' + texte + '\n*** End Patch'
        expect(outil(appel, 'apply_patch', patch)).toBeUndefined()
        writeFileSync(join(cwd, 'b.ts'), texte)
        expect(outil(appel, 'apply_patch', patch, true)).toBeUndefined()
      }
    })
    const flux = new CodexAdapter({ loadTokensFn: () => null }).send(conv, {
      execution: {
        cwd,
        sandbox: 'workspace-write',
        agentEnv: { AUTOWIN_CONVERSATION_ID: 'conv-2' }
      }
    })
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  const testEchoue = JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command: 'npm test', exit_code: 1 }
  })

  it('un seul appel de correctif compte une seule tentative par fichier, même mentionné deux fois', async () => {
    controles({ PreToolUse: GARDES })
    pendantLeTour.mockImplementationOnce((appel, ligne) => {
      ligne(testEchoue)
      // fix-ok: la suppression et la création du même chemin déclenchaient l'alerte au deuxième appel.
      const tentative = (n: number) =>
        outil(
          appel,
          'apply_patch',
          '*** Begin Patch\n*** Delete File: a.ts\n*** Add File: ./a.ts\n+' + n + '\n*** End Patch'
        )
      expect(tentative(1)).toBeUndefined()
      expect(tentative(2)).toBeUndefined()
      expect(tentative(3)?.additionalContext).toContain('3 édits de a.ts')
    })
    await lancerAgent('run-correctif')
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('agent : une cause proposée dans un troisième correctif rejeté ne masque pas l’alerte', async () => {
    controles({ PreToolUse: GARDES })
    pendantLeTour.mockImplementationOnce((appel, ligne) => {
      ligne(testEchoue)
      const tentative = (contenu: string) =>
        outil(
          appel,
          'apply_patch',
          `*** Begin Patch\n*** Update File: a.ts\n@@\n-absent\n+${contenu}\n*** End Patch`
        )
      expect(tentative('b')).toBeUndefined()
      expect(tentative('c')).toBeUndefined()
      // Aucun PostToolUse ne suit le rejet de ce correctif par Codex.
      expect(tentative('// fix-ok: ligne absente')?.additionalContext).toContain('3 édits de a.ts')
      expect(tentative('d')).toBeUndefined()
    })
    await lancerAgent('run-cause')
  })

  async function lancerAgent(id: string): Promise<void> {
    const flux = new CodexAdapter().send(conv, {
      execution: {
        cwd: join(dossier, 'depot'),
        sandbox: 'workspace-write',
        agentEnv: { AUTOWIN_CONVERSATION_ID: 'conv-2', AUTOWIN_HDESK_ID: id }
      }
    })
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
  }

  it('agent : un échec seul survit au nettoyage pour la même tâche et elle seule', async () => {
    controles({ PreToolUse: GARDES })
    let temporaire = ''
    pendantLeTour.mockImplementationOnce((appel, ligne) => {
      temporaire = dirname(scriptDuControle(appel))
      ligne(testEchoue)
    })
    await lancerAgent('run-a')
    expect(existsSync(temporaire)).toBe(false)
    for (const id of ['run-b', 'run-a']) {
      pendantLeTour.mockImplementationOnce((appel) => {
        const messages = [1, 2, 3].map((n) => {
          const patch = `*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+${n}\n*** End Patch`
          return outil(appel, 'apply_patch', patch)?.additionalContext
        })
        expect(messages.slice(0, 2)).toEqual([undefined, undefined])
        if (id === 'run-a') expect(messages[2]).toContain('3 édits de a.ts')
        else expect(messages[2]).toBeUndefined()
      })
      await lancerAgent(id)
    }
    expect(pendantLeTour).toHaveBeenCalledTimes(3)
  })

  it.each(['conv-2', undefined])('lecture seule, fil %s, Bash contrôlé', async (fil) => {
    // fix-ok: ne retirer que la déclaration laissait le script sur disque et masquait l’échec de copie.
    const npm = join(dossier, 'garde-npm-modules.mjs')
    const compte = vi.spyOn(await import('./codex-comptes'), 'gardeNpmCodex').mockReturnValue(npm)
    onTestFinished(() => compte.mockRestore())
    writeFileSync(npm, readFileSync(GARDE))
    installerGardeNpmCodex(join(process.env.CODEX_HOME!, 'hooks.json'), npm)
    expect(existsSync(join(dossier, SCRIPT_GARDE_ECRITURE))).toBe(false)
    pendantLeTour.mockImplementationOnce((appel) => {
      expect(appel.args).toContain('read-only')
      expect(appel.args).toContain('--dangerously-bypass-hook-trust')
      expect(appel.args.some((arg) => arg.startsWith('hooks.PostToolUse='))).toBe(false)
      expect(outil(appel, 'Bash', 'git reset --hard').permissionDecision).toBe('deny')
      expect(outil(appel, 'Bash', 'git status')).toBeUndefined()
      const patch = '*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch'
      expect(outil(appel, 'apply_patch', patch).permissionDecision).toBe('deny')
    })
    const flux = new CodexAdapter({ loadTokensFn: () => null }).send(conv, {
      execution: {
        cwd: join(dossier, 'depot'),
        sandbox: 'read-only',
        ...(fil ? { agentEnv: { AUTOWIN_CONVERSATION_ID: fil } } : {})
      }
    })
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('lecture seule : un contrôle Bash déclaré doit exister avant le lancement', async () => {
    const npm = join(dossier, 'garde-npm-modules.mjs')
    const ecriture = join(dossier, SCRIPT_GARDE_ECRITURE)
    const fichier = join(process.env.CODEX_HOME!, 'hooks.json')
    const compte = vi.spyOn(await import('./codex-comptes'), 'gardeNpmCodex').mockReturnValue(npm)
    onTestFinished(() => compte.mockRestore())
    writeFileSync(npm, readFileSync(GARDE))
    installerGardeNpmCodex(fichier, npm)
    installerGardeEcritureCodex(fichier, ecriture)
    const lancer = async () => {
      const flux = new CodexAdapter().send(conv, {
        execution: {
          cwd: join(dossier, 'depot'),
          sandbox: 'read-only',
          agentEnv: { AUTOWIN_CONVERSATION_ID: 'conv-2' }
        }
      })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
    }
    await expect(lancer()).rejects.toMatchObject({
      message: expect.stringContaining(ecriture),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
    writeFileSync(ecriture, readFileSync(join(dirname(GARDE), SCRIPT_GARDE_ECRITURE)))
    await lancer()
    expect(lancements).toHaveLength(1)
  })

  it('un agent peut modifier sa copie du mod mais pas déplacer un fichier dans le mod chargé', async () => {
    controles({ PreToolUse: GARDES })
    const mod = join(dossier, 'mods', 'autowin')
    definirDossierModsAutowin(mod)
    pendantLeTour.mockImplementationOnce((appel) => {
      const deplacer = (destination: string) =>
        outil(
          appel,
          'apply_patch',
          '*** Begin Patch\n*** Update File: a.ts\n*** Move to: ' +
            destination +
            '\n@@\n-a\n+b\n*** End Patch'
        )
      expect(deplacer(join(mod, 'b.ts'))?.permissionDecisionReason).toMatch(/mod Autowin/)
      expect(deplacer('mods/autowin/b.ts')).toBeUndefined()
    })
    await lancerAgent('run-mod')
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('un registre illisible et impossible à remplacer conserve la décision historique de Claude', async () => {
    controles({ PreToolUse: GARDES })
    pendantLeTour.mockImplementationOnce((appel) => {
      const commun = join(dirname(scriptDuControle(appel)), 'garde-git-destructeur.mjs')
      // Un dossier à la place du registre empêche à la fois la lecture et le renommage.
      mkdirSync(join(autowinAppDataRoot(), 'reservations-fichiers.json'))
      const claude = spawnSync(process.execPath, [commun], {
        cwd: appel.cwd,
        env: appel.env,
        encoding: 'utf8',
        input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'a.ts' } })
      })
      expect(claude.status, claude.stderr).toBe(0)
      expect(claude.stdout).toBe('')
      const patch = '*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch'
      expect(outil(appel, 'apply_patch', patch)).toBeUndefined()
    })
    await tourDeChat()
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('deux lancements actifs ne peuvent pas obtenir le même fichier avant la confirmation', async () => {
    const { armerGardesCodex } = await import('./gardes-tour-codex')
    const { refusReservationEdition } = await import('../fichiers/reservation-fichiers-app')
    const cwd = join(dossier, 'depot')
    const registre = join(autowinAppDataRoot(), 'reservations-fichiers.json')
    const lancer = async (conversationId: string) => {
      const gardes = await armerGardesCodex(
        { conversationId, execution: { cwd, sandbox: 'workspace-write' } },
        GARDE
      )
      onTestFinished(gardes.nettoyer)
      return { args: gardes.config, cwd, env: process.env }
    }
    const a = await lancer('conv-A')
    const b = await lancer('conv-B')
    const ajout = (nom: string) => '*** Begin Patch\n*** Add File: ' + nom + '\n+x\n*** End Patch'
    const x = ajout('x.ts')
    // fix-ok: avant la première confirmation, les deux contrôles rendaient un accord
    // car la vérification ne laissait aucune trace visible par le deuxième processus.
    expect(outil(a, 'apply_patch', x)).toBeUndefined()
    expect(outil(b, 'apply_patch', x)).toMatchObject({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringContaining('conv-A')
    })
    expect(refusReservationEdition('conv-B', join(cwd, 'x.ts'))).toContain('conv-A')
    expect(outil(b, 'apply_patch', ajout('y.ts'))).toBeUndefined()
    expect(existsSync(registre)).toBe(false)
    outil(a, 'apply_patch', x, true, 'autre-appel')
    expect(existsSync(registre)).toBe(false)
    outil(a, 'apply_patch', x, true)
    outil(b, 'apply_patch', ajout('y.ts'), true)
    const avant = readFileSync(registre, 'utf8')
    outil(b, 'apply_patch', x, true)
    expect(readFileSync(registre, 'utf8')).toBe(avant)
    const cle = (nom: string) => {
      const chemin = join(cwd, nom).replace(/\\/g, '/')
      return process.platform === 'win32' ? chemin.toLowerCase() : chemin
    }
    expect(JSON.parse(avant)).toMatchObject({
      [cle('x.ts')]: { fil: 'conv-A' },
      [cle('y.ts')]: { fil: 'conv-B' }
    })
    const z = ajout('z.ts')
    expect(outil(a, 'apply_patch', z)).toBeUndefined()
    expect(outil(a, 'apply_patch', z, 'echec')).toBeUndefined()
    expect(readFileSync(registre, 'utf8')).toBe(avant)
    expect(refusReservationEdition('conv-B', join(cwd, 'z.ts'))).toBeUndefined()
  })

  it('un autre processus qui tient le registre empêche un accord sur une lecture périmée', async () => {
    const { verrouillerReservations } = await import('../../shared/reservation-fichiers')
    controles({ PreToolUse: GARDES })
    pendantLeTour.mockImplementationOnce((appel) => {
      const registre = join(autowinAppDataRoot(), 'reservations-fichiers.json')
      const ajout = '*** Begin Patch\n*** Add File: x.ts\n+x\n*** End Patch'
      const liberer = verrouillerReservations(registre)
      try {
        expect(outil(appel, 'apply_patch', ajout)).toMatchObject({
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining('Impossible de réserver')
        })
      } finally {
        liberer()
      }
      expect(outil(appel, 'apply_patch', ajout)).toBeUndefined()
      expect(outil(appel, 'apply_patch', ajout, true)).toBeUndefined()
      expect(Object.values(JSON.parse(readFileSync(registre, 'utf8')))).toMatchObject([
        { fil: 'conv-1' }
      ])
    })
    await tourDeChat()
    expect(pendantLeTour).toHaveBeenCalledOnce()
  })

  it('deux fils : un déplacement refusé ne réserve rien, un déplacement accepté réserve les deux chemins', async () => {
    controles({ PreToolUse: GARDES })
    const registre = join(autowinAppDataRoot(), 'reservations-fichiers.json')
    const patch = (nom: string) =>
      '*** Begin Patch\n*** Update File: source.ts\n*** Move to: ' + nom + '\n*** End Patch'
    pendantLeTour.mockImplementationOnce((appel) => {
      const ajout = '*** Begin Patch\n*** Add File: reserve.ts\n+git reset --hard\n*** End Patch'
      expect(outil(appel, 'apply_patch', ajout)).toBeUndefined()
      expect(existsSync(registre)).toBe(false)
      expect(outil(appel, 'apply_patch', ajout, true)).toBeUndefined()
      // Un refus d'un autre contrôle ne produit aucune confirmation pour ce déplacement.
      const avant = readFileSync(registre, 'utf8')
      expect(outil(appel, 'apply_patch', patch('libre.ts'))).toBeUndefined()
      expect(readFileSync(registre, 'utf8')).toBe(avant)
    })
    await tourDeChat()
    pendantLeTour.mockImplementationOnce((appel) => {
      const avant = readFileSync(registre, 'utf8')
      expect(outil(appel, 'apply_patch', patch('reserve.ts')).permissionDecisionReason).toContain(
        'conv-1'
      )
      expect(readFileSync(registre, 'utf8')).toBe(avant)
      expect(outil(appel, 'apply_patch', patch('libre.ts'))).toBeUndefined()
      expect(readFileSync(registre, 'utf8')).toBe(avant)
      expect(outil(appel, 'apply_patch', patch('libre.ts'), true)).toBeUndefined()
    })
    const flux = new CodexAdapter({ loadTokensFn: () => null }).send(conv, {
      conversationId: 'conv-2',
      workspaceCwd: join(dossier, 'depot')
    })
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
    expect(pendantLeTour).toHaveBeenCalledTimes(2)
    pendantLeTour.mockImplementationOnce((appel) => {
      for (const nom of ['source.ts', 'libre.ts']) {
        const modification =
          '*** Begin Patch\n*** Update File: ' + nom + '\n@@\n-x\n+y\n*** End Patch'
        const refus = outil(appel, 'apply_patch', modification)
        expect(refus.permissionDecisionReason).toContain('conv-2')
      }
    })
    await tourDeChat()
    expect(pendantLeTour).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['"matcher":""', '"matcher":42'],
    ['"description":null', '"description":42'],
    ['"description":null', '"version":1'],
    ['"timeout":15', '"timeout":3,"timeout":15'],
    ['"timeout":15', '"time\\u006fut":3,"timeout":15'],
    ['"hooks":{', '"hooks":{},"hooks":{']
  ])('aucun lancement si Codex écarte le fichier (%s → %s)', async (champ, invalide) => {
    listeDuPoste()
    const fichier = join(process.env.CODEX_HOME!, 'hooks.json')
    const valide = JSON.stringify({
      description: null,
      hooks: { PreToolUse: GARDES, UserPromptSubmit: [DU_POSTE] }
    })
    expect(valide).toContain(champ)
    const brut = valide.replace(champ, invalide)
    writeFileSync(fichier, brut)
    await expect(tourDeChat()).rejects.toMatchObject({ retryable: false })
    expect(lancements).toHaveLength(0)
    expect(() => installerGardeNpmCodex(fichier, GARDE)).toThrow()
    expect(readFileSync(fichier, 'utf8')).toBe(brut)
    writeFileSync(fichier, valide)
    await tourDeChat()
    expect(lancements).toHaveLength(1)
  })

  it.each([-1, 'dix'])('contrôle de confiance, délai invalide (%s)', async (timeout) => {
    listeDuPoste()
    const tiers = { ...DU_POSTE, hooks: [{ ...DU_POSTE.hooks[0], timeout }] }
    controles({ PreToolUse: GARDES, UserPromptSubmit: [tiers] })
    await expect(tourDeChat()).rejects.toMatchObject({
      message: expect.stringContaining('timeout'),
      retryable: false
    })
    expect(lancements).toHaveLength(0)
    controles({ PreToolUse: GARDES, UserPromptSubmit: [DU_POSTE] })
    await tourDeChat()
    expect(lancements).toHaveLength(1)
  })

  it('« Tester » reste en lecture seule et vérifie aussi les contrôles du compte', async () => {
    const adapter = new CodexAdapter({ loadTokensFn: () => null })
    const tester = () =>
      adapter.send([{ role: 'user', content: 'ping' }], { workspaceCwd: join(dossier, 'depot') })
    controles({ PreToolUse: [GARDE_NPM], UserPromptSubmit: [DU_POSTE] })
    await expect(tester().next()).rejects.toMatchObject({ retryable: false })
    expect(lancements).toHaveLength(0)
    controles({ PreToolUse: [GARDE_NPM] })
    pendantLeTour.mockImplementationOnce((appel) => {
      expect(outil(appel, 'Bash', 'git reset --hard').permissionDecision).toBe('deny')
      expect(outil(appel, 'Bash', 'git status')).toBeUndefined()
    })
    const flux = tester()
    const fil: string[] = []
    for (let pas = await flux.next(); !pas.done; pas = await flux.next()) {
      if (pas.value.reasoning) fil.push(pas.value.reasoning)
    }
    expect(lancements.at(-1)!.args).toContain('read-only')
    expect(lancements.at(-1)!.args).toContain('--dangerously-bypass-hook-trust')
    expect(pendantLeTour).toHaveBeenCalledOnce()
    expect(fil).toEqual([])
  })
})
