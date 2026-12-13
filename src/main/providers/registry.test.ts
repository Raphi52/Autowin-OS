import { describe, it, expect, vi } from 'vitest'
import { ProviderRegistry } from './registry'
import type { Message, ProviderAdapter, SendOptions, SendResult, StreamChunk } from './types'

class MockProvider implements ProviderAdapter {
  readonly id: string

  constructor(id = 'mock') {
    this.id = id
  }

  async auth(): Promise<boolean> {
    return true
  }

  async *send(
    messages: Message[],
    opts: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const systemInjected = typeof opts.system === 'string' && opts.system.length > 0
    const lastUser =
      [...messages].reverse().find((message) => message.role === 'user')?.content ?? ''
    const firstSystemLine = systemInjected ? opts.system!.split('\n')[0].trim() : ''
    const replyPieces = [
      `echo(${this.id}): ${lastUser}`,
      systemInjected ? ` [system-applied: ${firstSystemLine}]` : ''
    ]

    let text = ''
    for (const piece of replyPieces) {
      if (!piece) continue
      for (const word of piece.split(/(\s+)/)) {
        text += word
        if (word.trim()) yield { delta: word }
      }
    }

    return {
      text,
      provider: this.id,
      sessionId: opts.resumeSessionId ?? `${this.id}-session-1`,
      systemInjected
    }
  }
}

const conv: Message[] = [{ role: 'user', content: 'bonjour' }]

/** Registre de chat direct : le provider demandé répond LUI-MÊME (plus d'intermédiaire de transport). */
function directRegistry(system?: string): ProviderRegistry {
  return new ProviderRegistry(system)
    .register(new MockProvider('claude'))
    .register(new MockProvider('codex'))
}

describe('ProviderRegistry — contrat d’adaptateur', () => {
  it('route une conversation DIRECTEMENT vers le provider demandé', async () => {
    const reg = directRegistry()
    expect(reg.ids().sort()).toEqual(['claude', 'codex'])
    const r = await reg.send('codex', conv)
    expect(r.provider).toBe('codex')
    expect(r.text).toContain('echo(codex): bonjour')
  })

  it('jette sur provider inconnu (contrat explicite)', async () => {
    const reg = new ProviderRegistry()
    expect(() => reg.get('inconnu')).toThrow(/Provider inconnu/)
    await expect(reg.send('inconnu', conv)).rejects.toThrow(/Provider inconnu/)
  })

  it('streame des chunks PUIS retourne un résultat consolidé', async () => {
    const reg = directRegistry()
    const chunks: StreamChunk[] = []
    const r = await reg.send('claude', conv, {}, (c) => chunks.push(c))
    expect(chunks.length).toBeGreaterThan(0)
    expect(r.text).toContain('echo(claude): bonjour')
    expect(
      r.text.startsWith(
        chunks
          .map((c) => c.delta)
          .join('')
          .slice(0, 5)
      )
    ).toBe(true)
  })

  it('INJECTE le bloc système du registre sur chaque tour (preuve d’injection)', async () => {
    const soul = 'REGLE 2: exiger un artefact vérifié avant « done ».\n(reste du kit…)'
    const reg = directRegistry(soul)
    const r = await reg.send('claude', conv)
    expect(r.systemInjected).toBe(true)
    expect(r.text).toContain('REGLE 2')
  })

  it('sans bloc système → pas d’injection (contrôle négatif)', async () => {
    const reg = directRegistry()
    const r = await reg.send('claude', conv)
    expect(r.systemInjected).toBe(false)
    expect(r.text).not.toContain('system-applied')
  })

  it('refuse explicitement un mode exécution sur un provider de chat', async () => {
    const reg = new ProviderRegistry().register(new MockProvider('claude'))
    await expect(
      reg.send('claude', conv, {
        execution: { cwd: 'C:\\workspace', sandbox: 'workspace-write' }
      })
    ).rejects.toThrow(/sans exécuteur local outillé/)
  })

  it('opts.system surcharge le bloc par défaut du registre', async () => {
    const reg = directRegistry('DEFAUT')
    const r = await reg.send('claude', conv, { system: 'OVERRIDE-KIT' })
    expect(r.text).toContain('OVERRIDE-KIT')
    expect(r.text).not.toContain('DEFAUT')
  })

  it('décrit sans troncature l’enveloppe réellement remise à l’adaptateur (provider demandé)', () => {
    const system = `SOUL + SKILL\n${'instruction '.repeat(2_000)}`
    const reg = directRegistry(system)
    const envelope = reg.describePrompt('claude', conv, { model: 'claude-sonnet' })
    expect(envelope.system).toBe(system)
    expect(envelope.messages).toEqual(conv)
    expect(envelope.provider).toBe('claude')
    expect(envelope.model).toBe('claude-sonnet')
    expect(envelope.limitation).toMatch(/provider/i)
  })

  it('le provider demandé répond lui-même — aucune redirection silencieuse', async () => {
    const claude = new MockProvider('claude')
    const claudeSend = vi.spyOn(claude, 'send')
    const codex = new MockProvider('codex')
    const codexSend = vi.spyOn(codex, 'send')
    const reg = new ProviderRegistry().register(claude).register(codex)
    const result = await reg.send('claude', conv, { model: 'claude-opus' })
    expect(result.provider).toBe('claude')
    expect(claudeSend).toHaveBeenCalled()
    expect(codexSend).not.toHaveBeenCalled()
  })

  it('conserve l’exécution locale outillée (fallback codex) pour un provider non-exécuteur', async () => {
    const codex = Object.assign(new MockProvider('codex'), { supportsExecution: true as const })
    const chat = new MockProvider('kimi')
    const reg = new ProviderRegistry().register(chat).register(codex)
    const r = await reg.send('kimi', conv, {
      execution: { cwd: 'C:\\workspace', sandbox: 'read-only' }
    })
    expect(r.provider).toBe('codex')
  })

  it('refuse toute substitution d’exécuteur pour une route Fabric', async () => {
    const fabricId = 'fabric:node-gpu-01:qwen3-32b'
    const fabric = new MockProvider(fabricId)
    const fabricSend = vi.spyOn(fabric, 'send')
    const codex = Object.assign(new MockProvider('codex'), { supportsExecution: true as const })
    const codexSend = vi.spyOn(codex, 'send')
    const reg = new ProviderRegistry().register(fabric).register(codex)

    await expect(
      reg.send(fabricId, conv, {
        execution: { cwd: 'C:\\workspace', sandbox: 'workspace-write' }
      })
    ).rejects.toThrow(/local-tools/i)
    expect(fabricSend).not.toHaveBeenCalled()
    expect(codexSend).not.toHaveBeenCalled()
  })
})

describe('ProviderRegistry — demande Fast', () => {
  it('ne laisse jamais une option entrante activer Fast sans accord du registre', async () => {
    const codex = new MockProvider('codex')
    const envoi = vi.spyOn(codex, 'send')
    const reg = new ProviderRegistry().register(codex)
    const options = Object.freeze({ fastMode: true, model: 'gpt-6.3-astra' })
    await reg.send('codex', conv, options)
    expect(envoi.mock.calls[0][1]?.fastMode).toBeUndefined()
    expect(reg.describePrompt('codex', conv, options).options?.fastModeRequested).toBe(false)
  })

  it('réévalue l’accord entre description et envoi et respecte un appel forcé en Standard', async () => {
    const codex = new MockProvider('codex')
    const envoi = vi.spyOn(codex, 'send')
    const reg = new ProviderRegistry().register(codex)
    let accord = true
    reg.configurerFast(
      (id, opts) =>
        id === 'codex' && opts.model === 'a' ? { model: opts.model, fastMode: accord } : undefined,
      vi.fn()
    )
    const options = Object.freeze({
      model: 'a',
      reasoningEffort: 'high',
      resumeSessionId: 'session'
    })
    expect(reg.describePrompt('codex', conv, options, 'b').options?.fastModeRequested).toBe(true)
    expect(reg.describePrompt('codex', conv, {}, 'a').options?.fastModeRequested).toBe(true)
    accord = false
    await reg.send('codex', conv, options)
    accord = true
    await reg.send('codex', conv, { ...options, fastMode: false })
    await reg.send('codex', conv, options)
    expect(envoi.mock.calls.map(([, opts]) => opts?.fastMode)).toEqual([undefined, undefined, true])
    for (const [messages, opts] of envoi.mock.calls) {
      expect(messages).toBe(conv)
      expect(opts).toMatchObject(options)
    }
  })

  it('ne reporte ni Fast ni le modèle annoncé sur un autre exécuteur, même autorisé', async () => {
    const codex = Object.assign(new MockProvider('codex'), { supportsExecution: true as const })
    const envoi = vi.spyOn(codex, 'send')
    const reg = new ProviderRegistry().register(new MockProvider('agy')).register(codex)
    const autorise = vi.fn(() => ({ model: 'autre', fastMode: true }))
    reg.configurerFast(autorise, vi.fn())
    const options: SendOptions = {
      model: 'modele-initial',
      fastMode: true,
      execution: { cwd: '.', sandbox: 'read-only' }
    }
    const description = reg.describePrompt('agy', conv, options, options.model)
    expect(description.provider).toBe('codex')
    expect(description.model).toBeUndefined()
    expect(description.options?.fastModeRequested).toBe(false)
    await reg.send('agy', conv, options)
    expect(envoi.mock.calls[0][1]?.fastMode).toBeUndefined()
    expect(autorise).not.toHaveBeenCalled()
  })
})

describe('ProviderRegistry — témoin d’appel réussi (conv-1240)', () => {
  it('signale le provider qui a VRAIMENT répondu, une fois l’appel terminé', async () => {
    const reg = directRegistry()
    const temoin = vi.fn()
    reg.quandAppelReussi(temoin)

    await reg.send('claude', conv)

    expect(temoin).toHaveBeenCalledTimes(1)
    expect(temoin).toHaveBeenCalledWith('claude')
  })

  it('ne signale rien quand l’appel échoue (contrôle négatif)', async () => {
    const enPanne = new MockProvider('claude')
    // eslint-disable-next-line require-yield
    enPanne.send = async function* (): AsyncGenerator<StreamChunk, SendResult, void> {
      throw new Error('Invalid API key · Please run /login')
    }
    const reg = new ProviderRegistry().register(enPanne)
    const temoin = vi.fn()
    reg.quandAppelReussi(temoin)

    await expect(reg.send('claude', conv)).rejects.toThrow(/login/)
    expect(temoin).not.toHaveBeenCalled()
  })

  it('un témoin qui jette ne fait pas échouer le tour de l’utilisateur', async () => {
    const reg = directRegistry()
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    reg.quandAppelReussi(() => {
      throw new Error('disque plein')
    })

    await expect(reg.send('claude', conv)).resolves.toMatchObject({ provider: 'claude' })
    expect(avertir).toHaveBeenCalledWith(
      expect.stringContaining('statut'),
      expect.stringContaining('disque plein')
    )
    avertir.mockRestore()
  })
})
