import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { AgyAdapter, enregistrerTransportsAgy } from '../providers/agy'
import type { AgyAcpEntree } from '../providers/agy-acp'
import { ClaudeCliAdapter, claudeTransportEnvelope } from '../providers/claude'
import { ProviderRegistry } from '../providers/registry'
import { ProviderCallError, type PromptEnvelope, type SendResult } from '../providers/types'
import { appelerCouncil, modeleCouncilSansOutil, versionDuConseil } from './council-appel'
import { membresCouncilDistincts } from './council'

function banc() {
  const membre = { provider: 'claude', model: 'claude-opus-5' }
  const demande: PromptEnvelope = {
    ...membre,
    transport: 'claude CLI · -p + --system-prompt[-file]',
    options: { toolsDisabled: true, strictMcpConfig: true, resumed: false },
    messages: [],
    limitation: ''
  }
  const reponse: SendResult = {
    ...membre,
    text: 'réponse',
    systemInjected: true,
    usage: { inputTokens: 50, outputTokens: 3, cacheReadTokens: 10, costUsd: 0.1 }
  }
  const send = vi.fn<ProviderRegistry['send']>(async () => reponse)
  const registry = { describePrompt: vi.fn(() => demande), send }
  const cost = { add: vi.fn() }
  const appeler = () =>
    appelerCouncil({
      membre,
      registry,
      cost,
      signal: new AbortController().signal,
      etape: 'avis',
      systeme: 'Consigne',
      donnees: '{}'
    })
  return { demande, membre, reponse, registry, send, cost, appeler }
}

describe('isolation des appels du conseil', () => {
  it.each([
    ['claude-haiku-4-5', '20251001', '20251002'],
    ['claude-sonnet-4-5', '20250929', '20250930'],
    ['claude-opus-4-5', '20251101', '20251102']
  ])('refuse dès le premier avis une date non publiée pour %s', async (alias, date, autre) => {
    const b = banc()
    b.demande.model = b.membre.model = alias
    const inconnue = alias + '-' + autre
    b.reponse.model = inconnue
    expect(await b.appeler()).toMatchObject({
      ok: false,
      motif: expect.stringContaining('changement')
    })
    expect(versionDuConseil({ provider: 'claude', model: inconnue })).toBe(inconnue)
    const version = alias + '-' + date
    b.reponse.model = version
    expect(await b.appeler()).toMatchObject({ ok: true, modele: version })
    expect(versionDuConseil({ provider: 'claude', model: version })).toBe(alias)
    expect(versionDuConseil({ provider: 'autre', model: version })).toBe(version)
  })

  it('refuse une date inconnue dans le flux même si la réponse omet son modèle', async () => {
    const b = banc()
    b.demande.model = b.membre.model = 'claude-haiku-4-5'
    b.send.mockImplementationOnce(async (_p, _m, _opts, transmettre) => {
      transmettre?.({ delta: '', occupation: { model: 'claude-haiku-4-5-20251002' } })
      return { ...b.reponse, model: undefined }
    })
    expect(await b.appeler()).toMatchObject({ ok: false })
  })

  it('reconnaît la version datée de Haiku 4.5 puis exige la même date', async () => {
    const b = banc()
    b.demande.model = b.membre.model = 'claude-haiku-4-5'
    const version = 'claude-haiku-4-5-20251001'
    b.reponse.model = version
    expect(await b.appeler()).toMatchObject({ ok: true, modele: version })
    for (const autre of [
      'claude-haiku-4-6-20251001',
      'claude-sonnet-4-5-20250929',
      version + '-test'
    ]) {
      b.reponse.model = autre
      expect(await b.appeler()).toMatchObject({ ok: false })
    }
    b.demande.model = b.membre.model = version
    b.reponse.model = version
    expect(await b.appeler()).toMatchObject({ ok: true, modele: version })
    for (const autre of ['claude-haiku-4-5-20251002', 'claude-haiku-4-5']) {
      b.reponse.model = autre
      expect(await b.appeler()).toMatchObject({ ok: false })
    }
  })

  it('contrôle le lancement Claude avec le registre et les enveloppes réels, sans lancer de programme', async () => {
    const b = banc()
    const cli = new ClaudeCliAdapter({ bin: 'claude-test' })
    const args = ['--strict-mcp-config', '--tools', '']
    const lancer = vi.fn()
    vi.spyOn(cli, 'send').mockImplementation(async function* (messages, opts = {}) {
      opts.observePrompt?.(claudeTransportEnvelope(messages, opts, undefined, args))
      lancer()
      yield { delta: b.reponse.text }
      return b.reponse
    })
    const registry = new ProviderRegistry().register(cli)
    const p = {
      registry,
      cost: b.cost,
      membre: b.membre,
      signal: new AbortController().signal,
      etape: 'avis' as const,
      systeme: 'Conseil',
      donnees: '{}'
    }
    expect(await appelerCouncil(p)).toMatchObject({ ok: true })
    args.push('--resume', 'interdit')
    expect(await appelerCouncil(p)).toMatchObject({ ok: false })
    expect(lancer).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'exige la variante exacte du conseil jusqu’au relais Gemini, refus = %s',
    async (refus) => {
      const model = 'gemini-test-choix'
      const variante = model + '-high'
      enregistrerTransportsAgy([
        { model, transportByEffort: { high: variante, low: model + '-low' } }
      ])
      const entrees: AgyAcpEntree[] = []
      const spawnFn = vi.fn(() => {
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        const enfant = Object.assign(new EventEmitter(), {
          stdin,
          stdout,
          stderr: new PassThrough(),
          kill: vi.fn()
        })
        stdin.on('finish', () =>
          setImmediate(() => {
            entrees.push(JSON.parse(stdin.read().toString()))
            const result = refus
              ? { status: 'ERROR', error: 'Sélection du modèle refusée', code: 'modele-refuse' }
              : { status: 'SUCCESS', modeleConfirme: variante, response: 'Avis' }
            stdout.end(JSON.stringify({ event: 'result', result }) + '\n')
            setImmediate(() => enfant.emit('close', refus ? 1 : 0))
          })
        )
        return enfant
      }) as unknown as typeof import('node:child_process').spawn
      const registry = new ProviderRegistry().register(
        new AgyAdapter({
          bin: () => 'agy.exe',
          acpRelais: () => 'relais.js',
          spawnFn
        })
      )
      const membre = { provider: 'agy', model }
      const cost = { add: vi.fn() }
      expect(modeleCouncilSansOutil(registry, membre)).toBe(true)
      const appel = await appelerCouncil({
        membre,
        registry,
        cost,
        signal: new AbortController().signal,
        etape: 'avis',
        systeme: 'Consigne',
        donnees: 'Question'
      })
      expect(entrees).toEqual([
        expect.objectContaining({
          model: variante,
          exigerModele: true,
          refuserTousOutils: true,
          outille: false
        })
      ])
      if (refus) {
        expect(appel).toMatchObject({ ok: false, motif: expect.stringMatching(/modèle.*refus/i) })
        expect(cost.add).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ model: undefined })
        )
      } else {
        expect(appel).toEqual({ ok: true, texte: 'Avis', modele: variante })
      }
    }
  )

  it('reconnaît la seule variante Gemini retenue au catalogue, sans accepter un autre effort', async () => {
    const b = banc()
    const model = 'gemini-council-test'
    const variante = model + '-high'
    enregistrerTransportsAgy([
      { model, transportByEffort: { high: variante, low: model + '-low' } }
    ])
    Object.assign(b.membre, { provider: 'agy', model })
    Object.assign(b.demande, {
      ...b.membre,
      transport: 'agy acp --stdio',
      options: { toolProfile: 'sans-outil' }
    })
    Object.assign(b.reponse, { provider: 'agy', model: variante })
    expect(versionDuConseil(b.membre)).toBe(variante)
    expect(
      membresCouncilDistincts([
        b.membre,
        { provider: 'agy', model: variante },
        { provider: 'claude', model: 'claude-opus-5' }
      ])
    ).toBe(false)
    expect(await b.appeler()).toMatchObject({ ok: true, modele: variante })
    for (const nom of [model + '-low', model, undefined]) {
      b.reponse.model = nom
      expect(await b.appeler()).toMatchObject({ ok: false })
    }
  })

  it('épingle la variante Gemini demandée même si elle diffère du défaut', async () => {
    const b = banc()
    const model = 'gemini-effort-council'
    enregistrerTransportsAgy([
      { model, transportByEffort: { high: model + '-high', low: model + '-low' } }
    ])
    Object.assign(b.membre, { provider: 'agy', model, reasoningEffort: 'low' })
    Object.assign(b.demande, {
      provider: 'agy',
      model,
      transport: 'agy acp --stdio',
      options: { toolProfile: 'sans-outil' }
    })
    Object.assign(b.reponse, { provider: 'agy', model: model + '-low' })
    expect(await b.appeler()).toMatchObject({ ok: true, modele: model + '-low' })
    b.reponse.model = model + '-high'
    expect(await b.appeler()).toMatchObject({ ok: false })
  })

  it('écarte un changement dans le flux même si le résultat final ne nomme aucun modèle', async () => {
    const b = banc()
    b.send.mockImplementationOnce(async (_p, _m, _opts, transmettre) => {
      transmettre?.({ delta: '', occupation: { model: 'autre' } })
      return { ...b.reponse, model: undefined }
    })
    expect(await b.appeler()).toMatchObject({
      ok: false,
      motif: expect.stringContaining('changement')
    })
  })

  it('une coupure du fournisseur prime sur la présence d’un objet final lisible', async () => {
    const b = banc()
    b.send.mockImplementationOnce(async (_p, _m, _opts, transmettre) => {
      transmettre?.({ delta: '', coupureFiltre: {} })
      return b.reponse
    })
    expect(await b.appeler()).toMatchObject({ ok: false, motif: expect.stringContaining('coupée') })
  })

  it('le catalogue ne dépense rien, le véritable appel est neuf, sans outil et son coût est attribué', async () => {
    const { appeler, registry, membre, send, cost, reponse } = banc()
    expect(modeleCouncilSansOutil(registry, membre)).toBe(true)
    expect(send).not.toHaveBeenCalled()
    expect(await appeler()).toMatchObject({ ok: true, texte: reponse.text })
    expect(send).toHaveBeenCalledTimes(1)
    const [provider, messages, opts] = send.mock.calls[0]
    expect(provider).toBe(membre.provider)
    expect(messages).toEqual([{ role: 'user', content: '{}' }])
    expect(opts).toMatchObject({
      system: 'Consigne',
      model: membre.model,
      toolProfile: 'sans-outil'
    })
    expect(opts?.signal).toBeInstanceOf(AbortSignal)
    expect(cost.add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ...membre, ...reponse.usage, appel: 'council' })
    )
  })

  it.each([
    ['codex', 'Codex CLI exec · système + fil', {}],
    ['grok', 'ProviderAdapter.send', {}],
    ['agy', 'agy CLI · --input-format stream-json', { toolProfile: 'sans-outil' }],
    ['claude', 'claude CLI', { toolsDisabled: true, strictMcpConfig: true, resumed: true }],
    ['autre', 'http local/chat/completions', { outils: ['run'] }]
  ] as const)(
    'refuse %s avant tout envoi si l’isolation manque',
    async (provider, transport, options) => {
      const b = banc()
      b.membre.provider = provider
      Object.assign(b.demande, { provider, transport, options })
      expect(modeleCouncilSansOutil(b.registry, b.membre)).toBe(false)
      expect(await b.appeler()).toMatchObject({ ok: false })
      expect(b.send).not.toHaveBeenCalled()
      expect(b.cost.add).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['codex', 'Codex Responses API · instructions + input', {}],
    [
      'agy',
      'agy acp --stdio · _meta.antigravity.systemPrompt.append',
      { toolProfile: 'sans-outil' }
    ],
    ['autre', 'http local/chat/completions', { outils: [] }]
  ] as const)('autorise %s sur une voie sans outil', (provider, transport, options) => {
    const b = banc()
    b.membre.provider = provider
    Object.assign(b.demande, { provider, transport, options })
    expect(modeleCouncilSansOutil(b.registry, b.membre)).toBe(true)
  })

  it('bloque un changement à la dernière seconde avant le lancement', async () => {
    const b = banc()
    const lancer = vi.fn()
    b.send.mockImplementationOnce(async (_p, _m, opts) => {
      opts?.observePrompt?.({ ...b.demande, model: 'autre' })
      lancer()
      return b.reponse
    })
    expect(await b.appeler()).toMatchObject({ ok: false })
    expect(lancer).not.toHaveBeenCalled()
  })

  it('ne laisse pas un changement annoncé par le registre passer en silence', async () => {
    const b = banc()
    b.send.mockImplementationOnce(async (_p, _m, opts) => {
      const de = { fournisseur: 'claude', modele: b.membre.model, compte: 'a', raison: 'quota' }
      opts?.onBascule?.({ de, vers: { ...de, modele: 'voisin' }, raison: 'quota', phrase: '' })
      return b.reponse
    })
    expect(await b.appeler()).toMatchObject({ ok: false })
    expect(b.send.mock.calls[0][2]?.signal?.aborted).toBe(true)
  })

  it.each([
    { provider: 'autre' },
    { model: 'claude-opus-4' },
    { systemInjected: false },
    {
      executionEvidence: [{ type: 'shell', kind: 'mutation', status: 'ok', ok: true, summary: '' }]
    }
  ])('refuse la réponse incompatible %# et impute le coût réel', async (changement) => {
    const b = banc()
    Object.assign(b.reponse, changement)
    expect(await b.appeler()).toMatchObject({ ok: false })
    expect(b.cost.add).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: b.reponse.provider,
        model: b.reponse.model,
        costUsd: 0.1
      })
    )
  })

  it('une panne payante est comptée une seule fois sans recopier son message', async () => {
    const b = banc()
    b.send.mockRejectedValueOnce(
      new ProviderCallError('privé', {
        usage: b.reponse.usage,
        resolvedModel: 'autre'
      })
    )
    expect(await b.appeler()).toMatchObject({ ok: false })
    expect(b.cost.add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ model: 'autre', costUsd: 0.1 })
    )
    expect(JSON.stringify(b.cost.add.mock.calls)).not.toContain('privé')
  })
})
