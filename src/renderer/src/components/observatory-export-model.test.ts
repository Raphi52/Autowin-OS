import { describe, expect, it } from 'vitest'
import { buildObservatoryExport } from './observatory-export-model'

describe('observatory export model', () => {
  it('exports every observability plane under a versioned schema', () => {
    const result = buildObservatoryExport({
      scope: 'full',
      exportedAt: '2026-07-20T02:00:00.000Z',
      conversationId: 'conv-1',
      filters: { query: 'brain', type: 'injection', provider: 'native' },
      view: { mode: 'timeline', quickFilter: 'all', causalScope: 'all' },
      limitations: ['Native global non rattaché'],
      timeline: { turns: [{ id: 'turn-1' }], anomalies: [] },
      causalNodes: [],
      evenements: [],
      promptCalls: [{ id: 'call-1', provider: 'codex', limitation: 'usage estimé' }],
      nativeTraces: [
        {
          apiRequestId: 'api-1',
          timestamp: '2026-07-20T01:59:00.000Z',
          provider: 'openai-codex',
          model: 'gpt',
          boundary: 'native.pre_api_request',
          source: 'plugin-hook',
          fidelity: 'exact-redacted',
          request: {
            headers: { authorization: 'Bearer raw-secret' },
            body: {
              messages: [
                {
                  content:
                    'Question\n\n[ACME BRAIN REFERENCE DATA]\n### Source 1 - knowledge/a.md\nProvenance: domain | global | codex | 2026-07-20'
                }
              ]
            }
          }
        }
      ]
    })

    expect(result).toMatchObject({
      schema: 'autowin.observatory-export/v1',
      scope: 'full',
      conversationId: 'conv-1',
      filters: { query: 'brain', type: 'injection', provider: 'native' },
      view: { mode: 'timeline', quickFilter: 'all', causalScope: 'all' },
      limitations: ['Native global non rattaché'],
      timeline: { turns: [{ id: 'turn-1' }] },
      promptCalls: [{ id: 'call-1' }],
      nativeRag: [
        {
          apiRequestId: 'api-1',
          fidelity: 'exact-redacted',
          rag: { status: 'injected', sources: [{ path: 'knowledge/a.md' }] }
        }
      ]
    })
    expect(JSON.stringify(result)).not.toContain('raw-secret')
    expect(result.nativeRag[0].request).toMatchObject({
      headers: { authorization: '[REDACTED]' }
    })
  })

  it('rejects a Native payload whose fidelity is not exact-redacted', () => {
    expect(() =>
      buildObservatoryExport({
        scope: 'full',
        exportedAt: '2026-07-20T02:00:00.000Z',
        conversationId: 'conv-1',
        filters: { query: '', type: 'all', provider: 'all' },
        view: { mode: 'timeline', quickFilter: 'all', causalScope: 'all' },
        limitations: [],
        timeline: { turns: [] },
        causalNodes: [],
        evenements: [],
        promptCalls: [],
        nativeTraces: [
          {
            apiRequestId: 'unsafe',
            timestamp: '2026-07-20T01:59:00.000Z',
            provider: 'custom',
            model: 'model',
            boundary: 'native.pre_api_request',
            source: 'request-dump',
            fidelity: 'raw' as 'exact-redacted',
            request: {}
          }
        ]
      })
    ).toThrow(/exact-redacted/)
  })

  it('masque dans l’export les mêmes secrets que les traces du processus principal', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N'
    const cleGoogle = 'AIzaSyA1234567890abcdefghijklmnopqrstu'
    const result = buildObservatoryExport({
      scope: 'full',
      exportedAt: '2026-07-20T02:00:00.000Z',
      conversationId: 'conv-1',
      filters: { query: '', type: 'all', provider: 'all' },
      view: { mode: 'timeline', quickFilter: 'all', causalScope: 'all' },
      limitations: [],
      timeline: { turns: [] },
      causalNodes: [],
      evenements: [],
      promptCalls: [],
      nativeTraces: [
        {
          apiRequestId: 'req-secrets',
          timestamp: '2026-07-20T01:59:00.000Z',
          provider: 'claude',
          model: 'model',
          boundary: 'native.pre_api_request',
          source: 'request-dump',
          fidelity: 'exact-redacted',
          request: {
            messages: [
              { role: 'user', content: `mon compte : jean.dupont@exemple.fr Motdepasse42!` },
              { role: 'user', content: `jeton ${jwt} et clé ${cleGoogle}` }
            ]
          }
        }
      ]
    })

    const exporte = JSON.stringify(result.nativeRag[0]!.request)
    expect(exporte).not.toContain('Motdepasse42!')
    expect(exporte).not.toContain(jwt)
    expect(exporte).not.toContain(cleGoogle)
    expect(exporte).toContain('[REDACTED]')
  })
})

describe('totaux exportés', () => {
  it('embarque les agrégats de la même liste d’appels que promptCalls', () => {
    const exported = buildObservatoryExport({
      scope: 'view',
      exportedAt: '2026-09-12T10:00:00.000Z',
      conversationId: 'conv-1',
      filters: { query: '', type: 'all', provider: 'all' },
      view: { mode: 'timeline', quickFilter: 'all', causalScope: 'all' },
      limitations: [],
      timeline: {},
      causalNodes: [],
      evenements: [
        {
          id: 'e1',
          sequence: 1,
          kind: 'gate',
          status: 'failed',
          actor: '',
          label: '',
          content: '',
          detail: '',
          payloads: []
        }
      ],
      promptCalls: [
        {
          usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 2, costUsd: 0.25 },
          durationMs: 1500,
          status: 'completed'
        },
        { usage: { inputTokens: 1, outputTokens: 1 }, durationMs: 500, status: 'failed' }
      ],
      nativeTraces: []
    })
    expect(exported.totaux).toEqual({
      calls: 2,
      input: 11,
      output: 5,
      cache: 2,
      cost: 0.25,
      durationMs: 2000,
      errors: 1
    })
  })
})
