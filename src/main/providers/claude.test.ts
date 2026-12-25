import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import * as fichiers from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptEnvelope, SendOptions, StreamChunk } from './types'
import * as masquage from '../runs/masquage-sur-disque'
import { evidenceDeLErreur } from './evidence-portee-par-erreur'
import { configureClaudeActiveAccountId, configureClaudeCompteDuFil } from './claude-accounts'
import { droitFast, releverDroitsFast } from './fast-mode'
import { EXCLUSIONS_COFFRE } from './cles-du-coffre'
import {
  appendClaudeSelectionArgs,
  ClaudeCliAdapter,
  claudeContentArtifacts,
  claudeTransportEnvelope,
  materializeClaudeAttachments
} from './claude'
import { materializeChatArtifact, readConversationArtifact } from '../store/chat-artifact-store'
import { ConversationStore } from '../store/conversations'

// Capture le spawn : args réels + ce qui est écrit sur stdin, pour prouver l'anti-ENAMETOOLONG.
const spawnCapture = vi.hoisted(() => ({
  args: [] as string[],
  panneReglages: false,
  pendantReglages: undefined as (() => void) | undefined,
  settings: undefined as Record<string, unknown> | undefined,
  stdin: '',
  stdoutEvents: [] as Array<Record<string, unknown>>,
  reliquat: '',
  echecLancement: false,
  avantFermeture: undefined as (() => void) | undefined
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    writeFile: (...args: Parameters<typeof fs.writeFile>) => {
      if (basename(String(args[0])) === 'settings.json') spawnCapture.pendantReglages?.()
      if (spawnCapture.panneReglages && basename(String(args[0])) === 'settings.json')
        return Promise.reject(new Error('ENOSPC'))
      return fs.writeFile(...args)
    }
  }
})
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (_bin: string, args: string[]) => {
    spawnCapture.args = args
    // Le fichier disparaît à la fin de l'appel. On lit celui qui est donné au processus.
    const index = args.indexOf('--settings')
    spawnCapture.settings =
      index < 0 ? undefined : JSON.parse(readFileSync(args[index + 1], 'utf8'))
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>
    const stdout = new EventEmitter()
    child.stdout = stdout
    child.stderr = new EventEmitter()
    child.stdin = {
      end: (data: string) => {
        spawnCapture.stdin = data
      }
    }
    child.kill = (): boolean => true
    child.unref = (): void => {} // le vrai ChildProcess en expose un (spawn détaché)
    child.exitCode = null
    // Émet les événements demandés par le test, ou un `result` minimal par défaut.
    setTimeout(() => {
      if (spawnCapture.echecLancement) {
        child.emit('error', new Error('spawn ENOENT'))
        child.emit('close', -4058)
        return
      }
      const events = spawnCapture.stdoutEvents.splice(0)
      if (!events.length && !spawnCapture.reliquat)
        events.push({ type: 'result', result: 'ok', session_id: 's', is_error: false })
      for (const event of events) {
        const emitted =
          event.type === 'result'
            ? {
                subtype: 'success',
                is_error: false,
                usage: {
                  input_tokens: 1,
                  output_tokens: 1,
                  cache_read_input_tokens: 0
                },
                ...event
              }
            : event
        stdout.emit('data', Buffer.from(`${JSON.stringify(emitted)}\n`))
      }
      if (spawnCapture.reliquat) stdout.emit('data', Buffer.from(spawnCapture.reliquat))
      spawnCapture.avantFermeture?.()
      child.emit('close', 0)
    }, 0)
    return child
  }
}))

beforeEach(() => {
  spawnCapture.stdoutEvents = []
  spawnCapture.reliquat = ''
  spawnCapture.echecLancement = false
  spawnCapture.avantFermeture = undefined
})

describe('ClaudeCliAdapter — séquences locales sur le flux de send', () => {
  const usage = { input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 6 }
  const assistant = (...content: unknown[]) => ({
    type: 'assistant',
    message: { id: 'm', model: 'modele-local', content }
  })
  const ecriture = assistant({
    type: 'tool_use',
    name: 'Edit',
    id: 'edition',
    input: { file_path: 'local.ts', old_string: 'avant', new_string: 'après' }
  })
  const retour = { type: 'tool_result', tool_use_id: 'edition', content: 'écrit' }
  const jouer = async (evenements: Record<string, unknown>[], options: SendOptions = {}) => {
    spawnCapture.stdoutEvents = evenements
    const flux = new ClaudeCliAdapter({ bin: 'claude-simule' }).send(
      [{ role: 'user', content: 'test local' }],
      options
    )
    const morceaux: StreamChunk[] = []
    let suite = await flux.next()
    while (!suite.done) {
      morceaux.push(suite.value)
      suite = await flux.next()
    }
    return { morceaux, resultat: suite.value }
  }

  beforeEach(() => {
    vi.stubEnv('AUTOWIN_DETACHED_RUNS', '0')
    vi.spyOn(masquage, 'masquerSessionClaude').mockResolvedValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('ne nettoie qu’une fois les réglages quand le processus ne démarre pas', async () => {
    const suppressions = vi.spyOn(fichiers, 'rm')
    spawnCapture.echecLancement = true
    await expect(jouer([])).rejects.toThrow('spawn ENOENT')
    const reglages = spawnCapture.args[spawnCapture.args.indexOf('--settings') + 1]
    const appels = suppressions.mock.calls.filter(
      ([dossier]) => join(String(dossier), 'settings.json') === reglages
    )
    expect(appels).toHaveLength(1)
    expect(existsSync(reglages)).toBe(false)
  })

  it('reprend le cumul de notification sans publier son texte et compte les deux résultats', async () => {
    const session_id = 'session-locale'
    const fin = { type: 'result', session_id, usage }
    const delta = (partie: object) => ({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: partie }
    })
    const { morceaux, resultat } = await jouer(
      [
        { type: 'system', subtype: 'init', session_id },
        { ...fin, origin: { kind: 'task-notification' }, result: 'ancien', total_cost_usd: 10 },
        delta({ type: 'thinking_delta', thinking: 'raison' }),
        delta({ type: 'text_delta', text: 'aperçu' }),
        assistant({ type: 'thinking', thinking: 'raison' }, { type: 'text', text: 'un' }),
        { ...fin, result: 'un', total_cost_usd: 10.25 },
        assistant({ type: 'text', text: 'deux' }),
        { ...fin, result: 'deux', total_cost_usd: 10.75 }
      ],
      { resumeSessionId: session_id, texteEnDirect: true }
    )
    expect(morceaux).toEqual([
      { delta: '', reasoning: 'raison' },
      { delta: '', apercu: 'aperçu' },
      { delta: 'un' },
      { delta: '\n\ndeux' }
    ])
    expect(resultat).toMatchObject({
      sessionId: session_id,
      text: 'un\n\ndeux',
      thinking: 'raison',
      model: 'modele-local',
      usage: { inputTokens: 20, outputTokens: 4, cacheReadTokens: 12, costUsd: 0.75 }
    })
    expect(resultat.usage).not.toHaveProperty('derniereEntree')
  })

  it('apparie dans l’ordre des retours, ignore un doublon et garde la preuve de l’écriture', async () => {
    const { morceaux, resultat } = await jouer([
      ecriture,
      assistant({ type: 'tool_use', name: 'Read', id: 'lecture', input: { file_path: 'a.ts' } }),
      {
        type: 'user',
        message: { content: [{ ...retour, tool_use_id: 'lecture', content: 'lu' }, retour, retour] }
      },
      assistant({ type: 'text', text: 'suite' }),
      { type: 'result', result: 'suite' }
    ])
    expect(morceaux.map((x) => x.status ?? x.delta)).toEqual([
      'Edit · local.ts',
      'Read · a.ts',
      expect.stringMatching(/^Read terminé/),
      expect.stringMatching(/^Edit terminé/),
      'suite'
    ])
    expect(resultat.executionEvidence).toMatchObject([
      { type: 'Read', kind: 'inspection', stdout: 'lu', ok: true },
      { type: 'Edit', kind: 'mutation', stdout: 'écrit', ok: true, paths: ['local.ts'] }
    ])
    expect(resultat.executionEvidence?.[1].writtenLineFingerprints).toHaveLength(1)
  })

  it('garde la raison de l’annulation et les écritures déjà observées', async () => {
    const arret = new AbortController()
    spawnCapture.avantFermeture = () => arret.abort('arrêt demandé localement')
    const erreur = await jouer([ecriture, { type: 'user', message: { content: [retour] } }], {
      signal: arret.signal
    }).catch((e: unknown) => e)
    expect(erreur).toBeInstanceOf(Error)
    expect(String(erreur)).toContain('arrêt demandé localement')
    expect(evidenceDeLErreur(erreur)).toMatchObject([{ kind: 'mutation', ok: true }])
  })

  it('ignore une dernière ligne tronquée et restitue le diagnostic sans inventer de coût', async () => {
    spawnCapture.reliquat = '{"type":"result","total_cost_usd":9'
    const { morceaux, resultat } = await jouer([
      {
        type: 'assistant',
        message: { model: '<synthetic>', content: [{ type: 'text', text: 'coupure' }] }
      }
    ])
    expect(morceaux).toEqual([{ delta: 'coupure' }])
    expect(resultat.text).toBe('coupure')
    expect(resultat.usage).toBeUndefined()
    expect(resultat.model).toBeUndefined()
  })

  it('lit le premier événement après une marque UTF-8 et conserve la session', async () => {
    const fin = { type: 'result', session_id: 'locale', result: 'réponse', usage }
    spawnCapture.reliquat = '\uFEFF' + JSON.stringify(fin) + '\r\n'
    const { resultat } = await jouer([])
    expect(resultat).toMatchObject({ sessionId: 'locale', text: 'réponse' })
    expect(masquage.masquerSessionClaude).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'locale' })
    )
  })

  it('masque aussi la session identifiée par un dernier résultat sans saut de ligne', async () => {
    spawnCapture.reliquat = JSON.stringify({
      type: 'result',
      session_id: 'derniere',
      result: 'fin',
      usage
    })
    const { resultat } = await jouer([assistant({ type: 'text', text: 'fin' })])
    expect(resultat.sessionId).toBe('derniere')
    expect(masquage.masquerSessionClaude).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'derniere' })
    )
  })

  it('ne répare que la commande complète, même avec chaînes échappées et objets imbriqués', async () => {
    const json = JSON.stringify({ name: 'local', args: { liste: [{ texte: '}"\\{' }, '\\'] } })
    const erreur = {
      type: 'result',
      is_error: true,
      subtype: 'error_during_execution',
      terminal_reason: 'malformed_tool_use_exhausted',
      total_cost_usd: 0.5,
      usage
    }
    const tentative = (objet: string) =>
      assistant({ type: 'text', text: '<cmd>' + objet + '</invoke>' })
    const { resultat } = await jouer([tentative(json), erreur])
    expect(resultat.text).toBe('<cmd>' + json + '</cmd>')
    await expect(jouer([tentative(json.slice(0, -1)), erreur])).rejects.toMatchObject({
      code: 'error_during_execution',
      retryable: false,
      usage: { costUsd: 0.5 }
    })
  })
})

describe('ClaudeCliAdapter — Fast en mode non interactif', () => {
  const autoriser = () =>
    releverDroitsFast('claude-print', 'local', [
      'claude-opus-5',
      'claude-opus-5-5',
      'claude-fable-5-2'
    ])
  beforeEach(() => {
    configureClaudeActiveAccountId(() => 'local')
    for (const nom of EXCLUSIONS_COFFRE.claude) vi.stubEnv(nom, undefined)
    autoriser()
    vi.stubEnv('AUTOWIN_OS_WORKSPACE', process.cwd())
    vi.stubEnv('CLAUDE_CODE_DISABLE_FAST_MODE', '')
    vi.stubEnv('CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK', '')
    vi.stubEnv('CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS', '')
    for (const voie of [
      'BEDROCK',
      'FOUNDRY',
      'ANTHROPIC_AWS',
      'ANTHROPIC_GOOGLE_CLOUD',
      'MANTLE',
      'VERTEX'
    ])
      vi.stubEnv(`CLAUDE_CODE_USE_${voie}`, '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    spawnCapture.pendantReglages = undefined
    configureClaudeActiveAccountId(() => undefined)
    configureClaudeCompteDuFil(() => undefined)
    releverDroitsFast('claude-print', undefined, [])
  })

  it.each(['claude-opus-5', 'claude-opus-5-5', 'claude-fable-5-2'])(
    'fusionne Fast dans les réglages de %s, puis revient en Standard sur la même session',
    async (model) => {
      const adapter = new ClaudeCliAdapter({ bin: 'claude' })
      const traces: PromptEnvelope[] = []
      const fichiers = new Set<string>()
      const messages = [{ role: 'user' as const, content: 'suite' }]
      for (const fastMode of [true, false, undefined]) {
        const opts = {
          model,
          fastMode,
          reasoningEffort: 'xhigh',
          resumeSessionId: 'session-locale',
          observePrompt: (trace: PromptEnvelope) => traces.push(trace)
        }
        const gen = adapter.send(messages, opts)
        let step = await gen.next()
        while (!step.done) step = await gen.next()
        const { args, settings } = spawnCapture
        expect(args.filter((arg) => arg === '--settings')).toHaveLength(1)
        fichiers.add(args[args.indexOf('--settings') + 1])
        expect(args).toContain('-p')
        expect(args[args.indexOf('--model') + 1]).toBe(model)
        expect(args[args.indexOf('--effort') + 1]).toBe('xhigh')
        expect(args[args.indexOf('--resume') + 1]).toBe('session-locale')
        expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
        expect(args).toContain('--strict-mcp-config')
        expect(args).toContain('--disable-slash-commands')
        expect(spawnCapture.stdin).toBe('suite')
        expect(settings).toMatchObject({
          crossSessionInbound: 'refuse',
          autoMemoryDirectory: '',
          hooks: {
            PreToolUse: expect.arrayContaining([
              expect.objectContaining({ matcher: expect.stringContaining('Bash') })
            ])
          }
        })
        if (fastMode) expect(settings?.fastMode).toBe(true)
        else expect(settings).not.toHaveProperty('fastMode')
        expect(adapter.describePrompt(messages, opts).options.fastModeRequested).toBe(
          fastMode === true
        )
        expect(traces.at(-1)?.options).toMatchObject({
          argv: args,
          fastModeRequested: fastMode === true
        })
        if (fastMode && model === 'claude-fable-5-2')
          expect(traces.at(-1)?.limitation).toContain('/fast')
      }
      expect(fichiers.size).toBe(3)
    }
  )

  it.each(['opus', 'claude-opus-4-8', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-opus-5'])(
    'ne force rien sur %s si le modèle ou le poste exclut Fast',
    async (model) => {
      if (model === 'claude-opus-5') vi.stubEnv('CLAUDE_CODE_DISABLE_FAST_MODE', '1')
      const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
        model,
        fastMode: true
      })
      let step = await gen.next()
      while (!step.done) step = await gen.next()
      const { args, settings } = spawnCapture
      expect(args[args.indexOf('--model') + 1]).toBe(model)
      expect(settings).toBeDefined()
      expect(settings).not.toHaveProperty('fastMode')
    }
  )

  it('signale un refus Fast même si Claude a répondu en Standard, sans perdre la réponse', async () => {
    const onFastModeDenied = vi.fn()
    spawnCapture.stdoutEvents = [
      {
        type: 'result',
        result: 'réponse conservée',
        fast_mode_state: 'off',
        fast_mode_disabled_reason: 'preference'
      }
    ]
    const flux = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
      model: 'claude-opus-5',
      reasoningEffort: 'xhigh',
      fastMode: true,
      onFastModeDenied
    })
    let pas = await flux.next()
    while (!pas.done) pas = await flux.next()
    expect(pas.value.text).toBe('réponse conservée')
    expect(onFastModeDenied).toHaveBeenCalledWith({
      model: 'claude-opus-5',
      transport: 'claude-print',
      reason: 'preference'
    })
    // « preference » désigne l'organisation, donc aussi ses autres modèles.
    expect(droitFast('claude-print', 'local', 'claude-opus-5-5')).toBeUndefined()
    const appel = async () => {
      const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
        model: 'claude-opus-5',
        fastMode: true,
        reasoningEffort: 'xhigh',
        conversationId: 'local'
      })
      let etape = await gen.next()
      while (!etape.done) etape = await gen.next()
      expect(spawnCapture.args[spawnCapture.args.indexOf('--effort') + 1]).toBe('xhigh')
      return spawnCapture.settings?.fastMode
    }
    expect(await appel()).toBeUndefined()
    autoriser()
    expect(await appel()).toBe(true)
    configureClaudeCompteDuFil(() => ({ id: 'autre', nom: 'Autre', env: {} }))
    expect(await appel()).toBeUndefined()
  })

  it.each([
    ['preference', undefined, true],
    ['model_not_allowed', 'off', true],
    ['pending', 'on', false]
  ] as const)(
    'traite le signal %s dès l’initialisation, même si le résultat omet le motif',
    async (motif, etatFinal, refus) => {
      const onFastModeDenied = vi.fn()
      const model = 'claude-opus-5'
      spawnCapture.stdoutEvents = [
        {
          type: 'system',
          subtype: 'init',
          fast_mode_state: 'off',
          fast_mode_disabled_reason: motif
        },
        { type: 'result', result: 'ok', fast_mode_state: etatFinal }
      ]
      const flux = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
        model,
        fastMode: true,
        onFastModeDenied
      })
      let pas = await flux.next()
      while (!pas.done) pas = await flux.next()
      expect(pas.value.text).toBe('ok')
      expect(onFastModeDenied).toHaveBeenCalledTimes(refus ? 1 : 0)
      if (refus)
        expect(onFastModeDenied).toHaveBeenCalledWith({
          transport: 'claude-print',
          model,
          reason: motif
        })
      expect(Boolean(droitFast('claude-print', 'local', model))).toBe(!refus)
      expect(Boolean(droitFast('claude-print', 'local', 'claude-fable-5-2'))).toBe(
        motif !== 'preference'
      )
    }
  )

  it('revérifie le compte au lancement si le fil a changé pendant les écritures', async () => {
    spawnCapture.pendantReglages = () => configureClaudeActiveAccountId(() => 'autre')
    const traces: PromptEnvelope[] = []
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
      model: 'claude-opus-5',
      reasoningEffort: 'xhigh',
      fastMode: true,
      observePrompt: (t) => traces.push(t)
    })
    let pas = await gen.next()
    while (!pas.done) pas = await gen.next()
    expect(spawnCapture.settings).not.toHaveProperty('fastMode')
    expect(spawnCapture.settings).toHaveProperty('hooks.PreToolUse')
    expect(traces.at(-1)?.options.fastModeRequested).toBe(false)
  })

  it('un ralentissement temporaire ne retire pas le droit du compte', async () => {
    const onFastModeDenied = vi.fn()
    spawnCapture.stdoutEvents = [{ type: 'result', result: 'ok', fast_mode_state: 'cooldown' }]
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
      model: 'claude-opus-5',
      fastMode: true,
      onFastModeDenied
    })
    let pas = await gen.next()
    while (!pas.done) pas = await gen.next()
    expect(onFastModeDenied).not.toHaveBeenCalled()
    expect(droitFast('claude-print', 'local', 'claude-opus-5')).toBeDefined()
  })

  it('ne lance pas un appel Fast sans les réglages demandés si leur écriture échoue', async () => {
    spawnCapture.panneReglages = true
    try {
      spawnCapture.args = []
      const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
        model: 'claude-opus-5',
        fastMode: true
      })
      await expect(gen.next()).rejects.toThrow('ENOSPC')
      expect(spawnCapture.args).toEqual([])
    } finally {
      spawnCapture.panneReglages = false
    }
  })

  it.each([
    ['Fast mode has been disabled by your organization.', undefined],
    ['Permission denied', 403]
  ] as const)('ne rejoue pas un refus de compte (%s)', async (result, statut) => {
    const onFastModeDenied = vi.fn()
    spawnCapture.stdoutEvents = [
      {
        type: 'result',
        is_error: true,
        subtype: 'error_during_execution',
        api_error_status: statut,
        result,
        usage: {}
      }
    ]
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], {
      model: 'claude-opus-5',
      onFastModeDenied,
      fastMode: true
    })
    await expect(gen.next()).rejects.toMatchObject({
      message: expect.stringContaining(result),
      retryable: false
    })
    // Un simple 403 ne dit pas quel droit est en cause.
    expect(onFastModeDenied).toHaveBeenCalledTimes(statut ? 0 : 1)
  })
})

describe('ClaudeCliAdapter — plafond de depense provider', () => {
  it('transmet la borne dure au CLI Claude en mode print', () => {
    const args: string[] = []

    appendClaudeSelectionArgs(args, { model: 'haiku', maxBudgetUsd: 0.0625 })

    // `--autocompact` vaut 85 % de la fenetre declaree, plafonne a FENETRE_COMPACTION_CLI : haiku
    // (Haiku 5.5) porte 1 M dans CONTEXT_WINDOWS depuis le 2026-11-05, donc 300 k.
    expect(args).toEqual([
      '--model',
      'haiku',
      '--max-budget-usd',
      '0.0625',
      '--autocompact',
      '300000'
    ])
  })

  it('conserve le cout reel et interdit le retry quand Claude coupe sur la borne', async () => {
    const previousWorkspace = process.env.AUTOWIN_OS_WORKSPACE
    process.env.AUTOWIN_OS_WORKSPACE = process.cwd()
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: { model: 'claude-haiku-real', content: [] }
      },
      {
        type: 'result',
        subtype: 'error_max_budget_usd',
        result: '',
        session_id: 'budget-session',
        is_error: true,
        total_cost_usd: 0.065648,
        usage: {
          input_tokens: 26,
          output_tokens: 1043,
          cache_read_input_tokens: 12
        }
      }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send(
      [{ role: 'user', content: 'Diagnostic borne' }],
      { maxBudgetUsd: 0.0625, toolProfile: 'watchdog-read-only' }
    )

    await expect(async () => {
      let step = await gen.next()
      while (!step.done) step = await gen.next()
    }).rejects.toMatchObject({
      retryable: false,
      code: 'error_max_budget_usd',
      resolvedModel: 'claude-haiku-real',
      usage: { inputTokens: 38, outputTokens: 1043, cacheReadTokens: 12, costUsd: 0.065648 }
    })
    // Cette assertion cherchait l'element EXACT `'Read,Grep,Glob'`. Elle a rougi le 2026-08-13 quand
    // le web est devenu une capacite de base : la liste passee vaut desormais
    // `'Read,Grep,Glob,WebFetch,WebSearch'` en UNE chaine. Le litteral epinglait une composition, pas
    // une garantie — donc il interdisait toute capacite supplementaire, meme voulue.
    //
    // Ce qui compte reellement dans ce profil (fond autonome, contexte d'evenement NON FIABLE) : la
    // lecture est permise et le SHELL est interdit. Le prompt systeme n'est qu'une consigne ; cette
    // liste est la capacite reelle. On verifie donc l'invariant, pas sa forme du jour.
    //
    // FUSION de deux formulations concurrentes (2026-08-13) : l'invariant vient de la version d'une
    // autre session, qui a raison de generaliser ; les deux dernieres assertions viennent de la mienne
    // et couvrent une propriete que l'invariant ne dit pas — `--allowedTools` recoit les outils web en
    // arguments SEPARES. Mesure A/B sur le CLI reel : en une chaine a virgules, toute recuperation de
    // page PEND jusqu'au delai maximum (code 124). Garder les deux, c'est garder les deux intentions.
    const outils = spawnCapture.args[spawnCapture.args.indexOf('--tools') + 1]
    expect(outils).toMatch(/(^|,)Read(,|$)/)
    expect(outils).toMatch(/(^|,)Grep(,|$)/)
    expect(outils).toMatch(/(^|,)Glob(,|$)/)
    expect(outils).not.toMatch(/(^|,)Bash/)
    expect(spawnCapture.args).not.toContain('Bash')
    expect(spawnCapture.args).toContain('WebFetch')
    expect(spawnCapture.args).toContain('WebSearch')
    expect(spawnCapture.args.join(' ')).not.toContain('Bash')
    if (previousWorkspace === undefined) delete process.env.AUTOWIN_OS_WORKSPACE
    else process.env.AUTOWIN_OS_WORKSPACE = previousWorkspace
  })
})

describe('ClaudeCliAdapter — prompt systeme a la reprise', () => {
  const drain = async (gen: AsyncGenerator<unknown>): Promise<void> => {
    try {
      let step = await gen.next()
      while (!step.done) step = await gen.next()
    } catch {
      // seul l'argv compte ici
    }
  }
  const resultat = [{ type: 'result', subtype: 'success', result: 'ok', session_id: 's1', total_cost_usd: 0, usage: {} }]

  it('desactive le figeage du prompt systeme quand une session est reprise', async () => {
    spawnCapture.stdoutEvents = [...resultat]
    const { ClaudeCliAdapter } = await import('./claude')
    await drain(
      new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'suite' }], {
        system: 'REGLE A JOUR',
        resumeSessionId: 's1'
      }) as AsyncGenerator<unknown>
    )
    const i = spawnCapture.args.indexOf('--system-prompt-snapshot')
    expect(i).toBeGreaterThan(-1)
    expect(spawnCapture.args[i + 1]).toBe('off')
  })

  it("ne touche pas au figeage au premier tour d'une conversation", async () => {
    spawnCapture.stdoutEvents = [...resultat]
    const { ClaudeCliAdapter } = await import('./claude')
    await drain(
      new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'debut' }], {
        system: 'REGLE'
      }) as AsyncGenerator<unknown>
    )
    expect(spawnCapture.args).not.toContain('--system-prompt-snapshot')
  })
})

describe('ClaudeCliAdapter — pièces jointes', () => {
  it('convertit les blocs image/document Claude en artefacts supplier-agnostic', () => {
    expect(
      claudeContentArtifacts(
        [
          {
            type: 'image',
            name: 'capture.png',
            source: { type: 'base64', media_type: 'image/png', data: 'YWJj' }
          }
        ],
        'Screenshot'
      )
    ).toEqual([
      {
        name: 'capture.png',
        mimeType: 'image/png',
        encoding: 'base64',
        content: 'YWJj',
        tool: 'Screenshot'
      }
    ])
  })

  it('matérialise uniquement les fichiers déposés puis les nettoie', async () => {
    const materialized = materializeClaudeAttachments([
      {
        name: '../capture.png',
        mimeType: 'image/png',
        size: 3,
        kind: 'image',
        content: 'YWJj'
      }
    ])

    expect(materialized.paths).toHaveLength(1)
    expect(materialized.paths[0]).not.toContain('..')
    expect(readFileSync(materialized.paths[0]).toString('utf8')).toBe('abc')
    expect(materialized.promptSuffix).toContain(materialized.paths[0])
    // `cleanup` est ASYNCHRONE depuis le 2026-09-04 : la suppression synchrone tenait le fil
    // principal 1,6 s en fin de chaque appel (gels.jsonl). Il faut donc l'attendre ici.
    await materialized.cleanup()
    expect(existsSync(materialized.dir)).toBe(false)
  })
  it('retire tous les caractères de contrôle Windows des noms matérialisés', () => {
    const materialized = materializeClaudeAttachments([
      {
        name: 'evil\ncarriage\rnull\u0000.txt',
        mimeType: 'text/plain',
        size: 3,
        kind: 'text',
        content: 'YWJj'
      }
    ])

    expect(basename(materialized.paths[0])).toBe('1-evil_carriage_null_.txt')
    materialized.cleanup()
  })
  it('decrit le prompt materialise et les vrais arguments transport', () => {
    const materialized = materializeClaudeAttachments([
      { name: 'preuve.txt', mimeType: 'text/plain', size: 3, kind: 'text', content: 'abc' }
    ])
    const envelope = claudeTransportEnvelope(
      [
        {
          role: 'user',
          content: 'Lis',
          attachments: [
            { name: 'preuve.txt', mimeType: 'text/plain', size: 3, kind: 'text', content: 'abc' }
          ]
        }
      ],
      { system: 'REGLE', model: 'claude-sonnet' },
      materialized,
      ['-p', `Lis${materialized.promptSuffix}`, '--tools', 'Read']
    )
    expect(envelope.messages[0].content).toBe(`Lis${materialized.promptSuffix}`)
    expect(envelope.messages[0].attachments?.[0].content).toBe('abc')
    expect(envelope.options.argv).toEqual([
      '-p',
      `Lis${materialized.promptSuffix}`,
      '--tools',
      'Read'
    ])
    materialized.cleanup()
  })
})

describe('ClaudeCliAdapter — sorties artefact stream-json', () => {
  it('ne republie pas une image utilisateur identique comme artefact généré', async () => {
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'YWJj' }
            }
          ]
        }
      },
      { type: 'result', result: 'Image lue', session_id: 'artifact-session', is_error: false }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([
      {
        role: 'user',
        content: 'Lis cette image',
        attachments: [
          {
            name: 'preuve.png',
            mimeType: 'image/png',
            size: 3,
            kind: 'image',
            content: 'YWJj'
          }
        ]
      }
    ])
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toBeUndefined()
  })

  it('diffuse une image lue par un outil AVANT le texte qui suit, pas apres la fin du tour', async () => {
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [
            { type: 'tool_use', id: 'lecture-1', name: 'Read', input: { file_path: 'capture.png' } }
          ]
        }
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'lecture-1',
              content: [
                {
                  type: 'image',
                  source: { type: 'base64', media_type: 'image/png', data: 'ZGVm' }
                }
              ]
            }
          ]
        }
      },
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [{ type: 'text', text: '✅ Fait — capture lue.' }]
        }
      },
      {
        type: 'result',
        result: '✅ Fait — capture lue.',
        session_id: 'artifact-session',
        is_error: false
      }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([
      { role: 'user', content: 'Regarde capture.png' }
    ])
    const ordre: string[] = []
    let step = await gen.next()
    while (!step.done) {
      if (step.value.artifacts?.length) ordre.push('artefact')
      if (step.value.delta) ordre.push(`texte:${step.value.delta}`)
      step = await gen.next()
    }

    expect(ordre).toEqual(['artefact', 'texte:✅ Fait — capture lue.'])
    // Le resultat final porte toujours l'artefact : le consommateur dedoublonne sur l'identifiant.
    expect(step.value.artifacts).toEqual([
      expect.objectContaining({ kind: 'image', content: 'ZGVm' })
    ])
  })

  it('ne recopie pas dans le fil une capture de bureau caché ouverte par Read', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { noterCapture } = await import('../../../scripts/bureau-cache-registre.mjs')
    const appData = mkdtempSync(join(tmpdir(), 'claude-capture-hdesk-'))
    const avant = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = appData
    try {
      const capture = join(appData, 'studio-sombre.png')
      noterCapture(capture, { id: 'ui-capture-9' })
      spawnCapture.stdoutEvents = [
        {
          type: 'assistant',
          message: {
            model: 'claude-opus-test',
            content: [
              { type: 'tool_use', id: 'lecture-2', name: 'Read', input: { file_path: capture } }
            ]
          }
        },
        {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'lecture-2',
                content: [
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/png', data: 'ZGVm' }
                  }
                ]
              }
            ]
          }
        },
        { type: 'result', result: 'vu', session_id: 'artifact-session', is_error: false }
      ]
      const { ClaudeCliAdapter } = await import('./claude')
      const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([
        { role: 'user', content: 'Regarde la capture' }
      ])
      let diffusees = 0
      let step = await gen.next()
      while (!step.done) {
        diffusees += step.value.artifacts?.length ?? 0
        step = await gen.next()
      }
      expect(diffusees).toBe(0)
      expect(step.value.artifacts ?? []).toEqual([])
    } finally {
      if (avant === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = avant
      rmSync(appData, { recursive: true, force: true })
    }
  })

  it('conserve une image Claude différente même si le tour contient une image utilisateur', async () => {
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [
            {
              type: 'image',
              name: 'résultat.png',
              source: { type: 'base64', media_type: 'image/png', data: 'ZGVm' }
            }
          ]
        }
      },
      { type: 'result', result: 'Image créée', session_id: 'artifact-session', is_error: false }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([
      {
        role: 'user',
        content: 'Transforme cette image',
        attachments: [
          {
            name: 'preuve.png',
            mimeType: 'image/png',
            size: 3,
            kind: 'image',
            content: 'YWJj'
          }
        ]
      }
    ])
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toEqual([
      expect.objectContaining({ name: 'résultat.png', content: 'ZGVm', kind: 'image' })
    ])
  })

  it('déduplique deux encodages base64 équivalents de la même image utilisateur', async () => {
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'Y W J j\n' }
            }
          ]
        }
      },
      { type: 'result', result: 'Image lue', session_id: 'artifact-session', is_error: false }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([
      {
        role: 'user',
        content: 'Lis cette image',
        attachments: [
          {
            name: 'preuve.png',
            mimeType: 'image/png',
            size: 3,
            kind: 'image',
            content: 'YWJj'
          }
        ]
      }
    ])
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toBeUndefined()
  })

  it('ne supprime pas un document ayant les mêmes octets qu’une image utilisateur', async () => {
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [
            {
              type: 'document',
              name: 'preuve.pdf',
              source: { type: 'base64', media_type: 'application/pdf', data: 'YWJj' }
            }
          ]
        }
      },
      { type: 'result', result: 'Document prêt', session_id: 'artifact-session', is_error: false }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([
      {
        role: 'user',
        content: 'Lis cette image',
        attachments: [
          {
            name: 'preuve.png',
            mimeType: 'image/png',
            size: 3,
            kind: 'image',
            content: 'YWJj'
          }
        ]
      }
    ])
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toEqual([
      expect.objectContaining({ name: 'preuve.pdf', mimeType: 'application/pdf', content: 'YWJj' })
    ])
  })

  it('transporte un bloc image assistant complet jusqu’au résultat supplier-agnostic', async () => {
    spawnCapture.stdoutEvents = [
      {
        type: 'assistant',
        message: {
          model: 'claude-opus-test',
          content: [
            {
              type: 'image',
              name: 'capture.png',
              source: { type: 'base64', media_type: 'image/png', data: 'YWJj' }
            }
          ]
        }
      },
      { type: 'result', result: 'Image prête', session_id: 'artifact-session', is_error: false }
    ]
    const { ClaudeCliAdapter } = await import('./claude')
    const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'Image' }])
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    expect(step.value.artifacts).toEqual([
      expect.objectContaining({
        name: 'capture.png',
        kind: 'image',
        mimeType: 'image/png',
        content: 'YWJj',
        source: { provider: 'claude', model: 'claude-opus-test' }
      })
    ])

    const base = mkdtempSync(join(tmpdir(), 'autowin-claude-artifact-'))
    const store = new ConversationStore(() => 1)
    const conversation = store.create({ title: 'Claude', provider: 'claude' })
    store.beginTurn(conversation.id, { content: 'Image' }, { turnId: 'turn-claude' })
    const stored = materializeChatArtifact(
      step.value.artifacts![0],
      conversation.id,
      'turn-claude',
      base
    )
    store.applyTurnEvent(conversation.id, 'turn-claude', { kind: 'artifact', artifact: stored })
    store.applyTurnEvent(conversation.id, 'turn-claude', { kind: 'done' })
    const reloaded = new ConversationStore(() => 2)
    reloaded.hydrate(JSON.parse(JSON.stringify(store.list())))
    expect(
      await readConversationArtifact(reloaded.get(conversation.id), 'turn-claude', stored.id, base)
    ).toMatchObject({ ok: true, encoding: 'base64', content: 'YWJj' })
  })
})

describe('B — Claude exécuteur', () => {
  it('déclare supportsExecution', async () => {
    const { ClaudeCliAdapter } = await import('./claude')
    expect(new ClaudeCliAdapter().supportsExecution).toBe(true)
  })
  it('claudeToolEvidenceKind classe mutation / vérification / inspection', async () => {
    const { claudeToolEvidenceKind } = await import('./claude')
    expect(claudeToolEvidenceKind('Edit', 'src/x.ts')).toBe('mutation')
    expect(claudeToolEvidenceKind('Write', 'f')).toBe('mutation')
    expect(claudeToolEvidenceKind('Bash', 'npm test')).toBe('verification')
    expect(claudeToolEvidenceKind('Bash', 'ls -la')).toBe('inspection')
    expect(claudeToolEvidenceKind('Read', 'x')).toBe('inspection')
    expect(claudeToolEvidenceKind('Grep', 'foo')).toBe('inspection')
  })

  it('normalise un fichier absolu du worktree en chemin relatif attribuable', async () => {
    const { claudeEvidencePath } = await import('./claude')
    expect(
      claudeEvidencePath(
        'C:\\repo\\.claude\\worktrees\\run-1\\src\\feature.ts',
        'C:\\repo\\.claude\\worktrees\\run-1'
      )
    ).toBe('src/feature.ts')
    expect(claudeEvidencePath('src/relative.ts', 'C:\\repo')).toBe('src/relative.ts')
  })
})

describe('ClaudeCliAdapter — prompt sur stdin (anti spawn ENAMETOOLONG)', () => {
  it('n’insère PAS le prompt en argv et l’écrit sur stdin (même très long)', async () => {
    const { ClaudeCliAdapter } = await import('./claude')
    const longPrompt = 'x'.repeat(50_000) // dépasserait la limite de ligne de commande Windows
    const adapter = new ClaudeCliAdapter({ bin: 'claude' })
    const gen = adapter.send([{ role: 'user', content: longPrompt }], {})
    let step = await gen.next()
    while (!step.done) step = await gen.next()

    // `-p` présent en flag, mais AUCUN argument ne contient le prompt géant.
    expect(spawnCapture.args).toContain('-p')
    expect(spawnCapture.args.some((arg) => arg.length > 40_000)).toBe(false)
    // Le prompt est passé par stdin → aucune limite d’argv.
    expect(spawnCapture.stdin).toBe(longPrompt)
  })
})

describe('claudeContentArtifacts — un artefact d’outil n’est pas « généré »', () => {
  const imageBlock = [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }
  ]

  it('nomme « capture-écran » une image issue d’une observation d’écran', () => {
    expect(claudeContentArtifacts(imageBlock, 'desktop_observe')[0].name).toBe('capture-écran')
  })

  it('nomme l’outil réel pour une image publiée par un autre outil', () => {
    expect(claudeContentArtifacts(imageBlock, 'read_file')[0].name).toBe('image-read_file')
  })

  it('ne dit « générée » que pour une sortie directe du modèle', () => {
    expect(claudeContentArtifacts(imageBlock)[0].name).toBe('image-générée')
  })

  it('nomme une image lue par Read d’après le fichier lu, pas « image-Read » (conv-195)', () => {
    expect(
      claudeContentArtifacts(imageBlock, 'Read', 'C:\\Users\\User\\Temp\\1-image.png')[0].name
    ).toBe('1-image.png')
    expect(claudeContentArtifacts(imageBlock, 'Read', '/tmp/capture.png')[0].name).toBe(
      'capture.png'
    )
    // Un outil sans fichier garde le repli par nom d'outil.
    expect(claudeContentArtifacts(imageBlock, 'Read', '')[0].name).toBe('image-Read')
  })
})
