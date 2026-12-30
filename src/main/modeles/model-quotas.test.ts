import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { configureComptesCodex } from '../providers/codex-comptes'
import {
  buildModelQuotaSnapshot,
  configureTemoinQuotaMesure,
  getModelQuotaSnapshot,
  invalidateModelQuotaCache,
  mesureAgyDuCompteActif,
  mesureClaudeDuCompte,
  mesureCodexDuCompte,
  parseLatestCodexRateLimitSample,
  aggregateClaudeLocalUsage,
  parseClaudeModelLimits,
  parseClaudeRateLimitHeaders,
  parseClaudePlanUsageHistory,
  quotaClaudeDuCompte,
  quotaCodexConnecte,
  resetClaudeSessionRenewalForTests,
  resetQuotasParCompteForTests,
  sessionClaudePresente,
  sessionCodexPresente
} from './model-quotas'

const temporaryHomes: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  resetClaudeSessionRenewalForTests()
  resetQuotasParCompteForTests()
  for (const path of temporaryHomes.splice(0)) rmSync(path, { recursive: true, force: true })
})

const models = [
  {
    id: 'claude/opus',
    provider: 'claude',
    model: 'opus',
    label: 'Claude Opus',
    reasoningEfforts: ['high' as const],
    defaultReasoningEffort: 'high' as const
  },
  {
    id: 'claude/haiku',
    provider: 'claude',
    model: 'haiku',
    label: 'Claude Haiku',
    reasoningEfforts: ['medium' as const],
    defaultReasoningEffort: 'medium' as const
  },
  {
    id: 'codex/terra',
    provider: 'codex',
    model: 'terra',
    label: 'GPT Terra',
    reasoningEfforts: ['medium' as const],
    defaultReasoningEffort: 'medium' as const
  },
  {
    id: 'kimi/code',
    provider: 'kimi',
    model: 'code',
    label: 'Kimi Code',
    reasoningEfforts: ['none' as const],
    defaultReasoningEffort: 'none' as const
  }
]

/** Les SONDES (appels /v1/messages). L'appel /api/oauth/usage, lu après, est compté à part. */
const sondes = (fetchFn: ReturnType<typeof vi.fn>): unknown[][] =>
  fetchFn.mock.calls.filter(([url]) => String(url).includes('/v1/messages'))

// La sonde de quota des services directs lirait la vraie clé du poste : on la coupe ici.
beforeEach(() => {
  for (const cle of [
    'GEMINI_API_KEY',
    'MISTRAL_API_KEY',
    'MISTRAL_API_KEY',
    'CEREBRAS_API_KEY',
    'GITHUB_MODELS_TOKEN',
    'NVIDIA_API_KEY'
  ])
    vi.stubEnv(cle, '')
})
afterEach(() => vi.unstubAllEnvs())

describe('quotas modèles', () => {
  it('affiche le quota ChatGPT hebdomadaire seul, même sans journal Codex lisible', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-quota-codex-'))
    temporaryHomes.push(home)
    mkdirSync(join(home, '.codex', 'sessions'), { recursive: true })
    const now = Date.parse('2026-07-23T18:00:00Z')
    const codexRateLimitsFn = vi.fn(async () => ({
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1785261742 },
          secondary: null
        }
      },
      rateLimits: { limitId: 'codex_other', primary: { usedPercent: 91, windowDurationMins: 300 } }
    }))
    const options = { home, now, fetchFn: vi.fn(), codexRateLimitsFn }
    const snapshot = await getModelQuotaSnapshot(models, { ...options, force: true })
    expect(snapshot.models.find((m) => m.provider === 'codex')).toMatchObject({
      status: 'available',
      source: 'Compte ChatGPT (Codex)',
      observedAt: '2026-07-23T18:00:00.000Z',
      windows: [
        {
          id: 'seven-day',
          label: '7 j',
          remainingPercent: 100,
          usedPercent: 0,
          resetsAt: '2026-07-28T18:02:22.000Z'
        }
      ]
    })
    await getModelQuotaSnapshot(models, options)
    expect(codexRateLimitsFn).toHaveBeenCalledTimes(1)
    await getModelQuotaSnapshot(models, {
      ...options,
      force: true,
      compteClaude: { configDir: join(home, 'autre') }
    })
    expect(codexRateLimitsFn).toHaveBeenCalledTimes(2)
  })

  it('lit aussi les deux durées de la réponse simple avec un compte Claude de fil', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-quota-codex-fil-'))
    temporaryHomes.push(home)
    const snapshot = await getModelQuotaSnapshot(models, {
      home,
      fetchFn: vi.fn(),
      now: Date.parse('2026-07-25T18:00:00Z'),
      compteClaude: { configDir: join(home, 'autre') },
      codexRateLimitsFn: async () => ({
        rateLimits: {
          primary: { usedPercent: 13, windowDurationMins: 300 },
          secondary: { usedPercent: 55, windowDurationMins: 10080 }
        }
      })
    })
    expect(snapshot.models.find((m) => m.provider === 'codex')?.windows).toMatchObject([
      { id: 'five-hour', remainingPercent: 87 },
      { id: 'seven-day', remainingPercent: 45 }
    ])
  })

  it('ne transforme pas un quota absent ou celui d’un autre service en pourcentage', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-quota-codex-vide-'))
    temporaryHomes.push(home)
    for (const codexRateLimitsFn of [
      async () => ({ rateLimits: { primary: {}, secondary: null } }),
      async () => ({ rateLimits: { limitId: 'codex_other', primary: { usedPercent: 0 } } }),
      async () => {
        throw new Error('diagnostic privé')
      }
    ]) {
      const snap = await getModelQuotaSnapshot(models, {
        home,
        fetchFn: vi.fn(),
        force: true,
        codexRateLimitsFn
      })
      expect(snap.models.find((m) => m.provider === 'codex')).toMatchObject({
        status: 'unavailable',
        windows: []
      })
      expect(JSON.stringify(snap)).not.toContain('diagnostic privé')
    }
  })

  it('prend le dernier événement Codex non nul et classe ses fenêtres', async () => {
    const jsonl = [
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'token_count', rate_limits: null }
      }),
      'ligne invalide',
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 12, window_minutes: 300, resets_at: 1784870000 },
            secondary: { used_percent: 47, window_minutes: 10080, resets_at: 1785261742 }
          }
        }
      }),
      JSON.stringify({ payload: { type: 'token_count', rate_limits: { primary: null } } })
    ].join('\n')

    expect(parseLatestCodexRateLimitSample(jsonl).windows).toEqual([
      expect.objectContaining({ id: 'five-hour', label: '5 h', remainingPercent: 88 }),
      expect.objectContaining({ id: 'seven-day', label: '7 j', remainingPercent: 53 })
    ])
  })

  it('conserve l’horodatage réel du dernier événement Codex', () => {
    expect(
      parseLatestCodexRateLimitSample(
        JSON.stringify({
          timestamp: '2026-07-23T18:00:00Z',
          payload: {
            type: 'token_count',
            rate_limits: {
              primary: { used_percent: 12, window_minutes: 300, resets_at: 1784870000 }
            }
          }
        })
      )
    ).toMatchObject({
      observedAt: '2026-07-23T18:00:00.000Z',
      windows: [expect.objectContaining({ remainingPercent: 88 })]
    })
  })

  it('liste tous les modèles, explicite le partage et conserve les providers sans métrique', () => {
    const snapshot = buildModelQuotaSnapshot(
      models,
      {
        claude: {
          status: 'available',
          source: 'Claude /usage',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 72,
              remainingPercent: 28,
              resetsAt: '2026-07-24T05:00:00.000Z'
            }
          ]
        },
        codex: {
          status: 'available',
          source: 'Codex local',
          windows: [
            {
              id: 'seven-day',
              label: '7 j',
              usedPercent: 47,
              remainingPercent: 53,
              resetsAt: '2026-07-28T00:00:00.000Z'
            }
          ]
        }
      },
      '2026-07-24T01:00:00.000Z'
    )

    expect(snapshot.models).toHaveLength(4)
    expect(snapshot.models.filter((model) => model.provider === 'claude')).toHaveLength(2)
    expect(snapshot.models.find((model) => model.provider === 'kimi')).toMatchObject({
      status: 'unavailable',
      windows: []
    })
    expect(snapshot.summary).toEqual({ remainingPercent: 28, status: 'warning' })
  })

  it('résume la fenêtre courte dans la wheel même si le weekly est plus bas', async () => {
    const snapshot = buildModelQuotaSnapshot(models, {
      claude: {
        status: 'available',
        source: 'Claude /usage',
        windows: [
          {
            id: 'five-hour',
            label: '5 h',
            usedPercent: 36,
            remainingPercent: 64
          },
          {
            id: 'seven-day',
            label: '7 j',
            usedPercent: 82,
            remainingPercent: 18
          }
        ]
      }
    })

    expect(snapshot.summary).toEqual({ remainingPercent: 64, status: 'healthy' })
  })

  it('n’applique une fenêtre Claude spécifique qu’à sa famille de modèle', async () => {
    const snapshot = buildModelQuotaSnapshot(models, {
      claude: {
        status: 'available',
        source: 'fixture',
        windows: [
          {
            id: 'five-hour',
            label: '5 h',
            usedPercent: 10,
            remainingPercent: 90
          },
          {
            id: 'seven-day-haiku',
            label: 'Haiku · 7 j',
            usedPercent: 90,
            remainingPercent: 10,
            modelFamily: 'haiku'
          }
        ]
      }
    })

    expect(snapshot.models.find((model) => model.model === 'haiku')?.windows).toHaveLength(2)
    expect(snapshot.models.find((model) => model.model === 'opus')?.windows).toHaveLength(1)
  })

  it('lit les deux sources côté main sans renvoyer le jeton Claude au renderer', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-'))
    temporaryHomes.push(home)
    mkdirSync(join(home, '.claude'), { recursive: true })
    mkdirSync(join(home, '.codex', 'sessions', '2026', '07', '24'), { recursive: true })
    const token = 'secret-token-that-must-stay-main-only'
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: token } })
    )
    writeFileSync(
      join(home, '.codex', 'sessions', '2026', '07', '24', 'rollout-fixture.jsonl'),
      JSON.stringify({
        timestamp: '2026-07-24T00:59:00Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 20, window_minutes: 300, resets_at: 1784870000 }
          }
        }
      })
    )
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`)
      // Le quota Claude vient des EN-TÊTES d'un appel /v1/messages accepté (fraction, pas un %).
      return new Response('{}', {
        headers: {
          'anthropic-ratelimit-unified-5h-utilization': '0.25',
          'anthropic-ratelimit-unified-5h-reset': String(Date.parse('2026-07-24T05:00:00Z') / 1000)
        }
      })
    })

    const snapshot = await getModelQuotaSnapshot(models, {
      home,
      fetchFn,
      force: true,
      codexRateLimitsFn: async () => {
        throw new Error('Codex hors ligne')
      },
      now: Date.parse('2026-07-24T01:00:00Z')
    })

    expect(sondes(fetchFn)).toHaveLength(1)
    expect(snapshot.models.find((model) => model.provider === 'claude')?.status).toBe('available')
    expect(snapshot.models.find((model) => model.provider === 'codex')?.status).toBe('available')
    expect(JSON.stringify(snapshot)).not.toContain(token)
    expect(JSON.stringify(snapshot)).not.toContain(home)
  })

  it('neutralise les chemins système lorsque les sources locales sont absentes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-missing-'))
    temporaryHomes.push(home)

    const snapshot = await getModelQuotaSnapshot(models, {
      home,
      fetchFn: vi.fn(),
      force: true,
      now: Date.parse('2026-07-24T01:00:00Z')
    })

    expect(JSON.stringify(snapshot)).not.toContain(home)
    expect(snapshot.models.find((model) => model.provider === 'codex')?.error).toBe(
      'Quota Codex indisponible'
    )
  })

  it('marque comme ancienne une mesure Codex dont l’événement date de plus de 15 minutes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-stale-'))
    temporaryHomes.push(home)
    const sessions = join(home, '.codex', 'sessions')
    mkdirSync(sessions, { recursive: true })
    writeFileSync(
      join(sessions, 'rollout-stale.jsonl'),
      JSON.stringify({
        timestamp: '2026-07-23T22:00:00Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 20, window_minutes: 300, resets_at: 1784870000 }
          }
        }
      })
    )

    const snapshot = await getModelQuotaSnapshot(models, {
      home,
      fetchFn: vi.fn(),
      force: true,
      now: Date.parse('2026-07-24T01:00:00Z')
    })

    expect(snapshot.models.find((model) => model.provider === 'codex')).toMatchObject({
      status: 'stale',
      observedAt: '2026-07-23T22:00:00.000Z'
    })
    expect(snapshot.summary).toEqual({ status: 'unknown' })
  })

  it('empêche une collecte ancienne de remplacer une collecte forcée plus récente', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-race-'))
    temporaryHomes.push(home)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'race-token-long-enough-for-the-test' } })
    )
    let resolveOld!: (value: Response) => void
    const oldResponse = new Promise<Response>((resolve) => {
      resolveOld = resolve
    })
    const fetchFn = vi
      .fn()
      .mockReturnValueOnce(oldResponse)
      .mockResolvedValueOnce(
        new Response('{}', {
          headers: {
            'anthropic-ratelimit-unified-5h-utilization': '1',
            'anthropic-ratelimit-unified-5h-reset': String(
              Date.parse('2026-07-28T10:30:00Z') / 1000
            )
          }
        })
      )
    const now = Date.parse('2026-07-28T10:15:00Z')
    const oldCollection = getModelQuotaSnapshot(models, { home, fetchFn, force: true, now })
    /*
     * On ATTEND que la collecte ancienne ait emis sa requete avant de lancer la recente. Depuis que
     * la lecture des identifiants est asynchrone (2026-08-31, suppression des I/O bloquantes du
     * main), l'ordre d'appel de `fetch` n'est plus garanti par l'ordre de DEPART : deux `stat`
     * concurrents peuvent se terminer dans n'importe quel ordre, et la collecte recente recevait
     * alors la reponse laissee en attente. Le scenario teste est inchange — la collecte ancienne est
     * bien encore EN VOL quand la recente demarre — mais l'attribution des reponses redevient sure.
     */
    await attendreQue(() => sondes(fetchFn).length === 1)
    const freshCollection = getModelQuotaSnapshot(models, {
      home,
      fetchFn,
      force: true,
      now: now + 1
    })
    expect((await freshCollection).summary.remainingPercent).toBe(0)

    resolveOld(
      new Response('{}', {
        headers: {
          'anthropic-ratelimit-unified-5h-utilization': '0.11',
          'anthropic-ratelimit-unified-5h-reset': String(Date.parse('2026-07-28T10:30:00Z') / 1000)
        }
      })
    )
    expect((await oldCollection).summary.remainingPercent).toBe(89)

    const cached = await getModelQuotaSnapshot(models, {
      home,
      fetchFn,
      now: now + 2
    })
    expect(cached.summary.remainingPercent).toBe(0)
  })

  it('préfère la session active même si son chemin porte une date plus ancienne', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-order-'))
    temporaryHomes.push(home)
    const sessions = join(home, '.codex', 'sessions')
    const oldNamedActive = join(sessions, '2026', '07', '22', 'rollout-active.jsonl')
    const recentNamedStale = join(sessions, '2026', '07', '27', 'rollout-stale.jsonl')
    mkdirSync(join(sessions, '2026', '07', '22'), { recursive: true })
    mkdirSync(join(sessions, '2026', '07', '27'), { recursive: true })
    writeFileSync(
      oldNamedActive,
      JSON.stringify({
        timestamp: '2026-07-28T10:28:17Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 2, window_minutes: 10080, resets_at: 1785821486 }
          }
        }
      })
    )
    writeFileSync(
      recentNamedStale,
      JSON.stringify({
        timestamp: '2026-07-27T19:34:45Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 11, window_minutes: 10080, resets_at: 1785611902 }
          }
        }
      })
    )
    utimesSync(oldNamedActive, new Date('2026-07-28T10:28:18Z'), new Date('2026-07-28T10:28:18Z'))
    utimesSync(recentNamedStale, new Date('2026-07-27T19:34:46Z'), new Date('2026-07-27T19:34:46Z'))

    const snapshot = await getModelQuotaSnapshot(models, {
      home,
      fetchFn: vi.fn(),
      force: true,
      now: Date.parse('2026-07-28T10:29:00Z')
    })
    expect(snapshot.models.find((model) => model.provider === 'codex')).toMatchObject({
      status: 'available',
      observedAt: '2026-07-28T10:28:17.000Z',
      windows: [expect.objectContaining({ remainingPercent: 98 })]
    })
  })

  it('préfère un événement horodaté à un fichier plus récent sans timestamp', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-timestamp-'))
    temporaryHomes.push(home)
    const sessions = join(home, '.codex', 'sessions')
    const trusted = join(sessions, 'trusted', 'rollout-trusted.jsonl')
    const touched = join(sessions, 'touched', 'rollout-no-timestamp.jsonl')
    mkdirSync(join(sessions, 'trusted'), { recursive: true })
    mkdirSync(join(sessions, 'touched'), { recursive: true })
    writeFileSync(
      trusted,
      JSON.stringify({
        timestamp: '2026-07-28T11:59:00Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 2, window_minutes: 10080, resets_at: 1785821486 }
          }
        }
      })
    )
    writeFileSync(
      touched,
      JSON.stringify({
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 11, window_minutes: 10080, resets_at: 1785821486 }
          }
        }
      })
    )
    utimesSync(trusted, new Date('2026-07-28T11:59:01Z'), new Date('2026-07-28T11:59:01Z'))
    utimesSync(touched, new Date('2026-07-28T12:00:00Z'), new Date('2026-07-28T12:00:00Z'))

    const snapshot = await getModelQuotaSnapshot(models, {
      home,
      fetchFn: vi.fn(),
      force: true,
      now: Date.parse('2026-07-28T12:00:30Z')
    })
    expect(snapshot.models.find((model) => model.provider === 'codex')).toMatchObject({
      status: 'available',
      observedAt: '2026-07-28T11:59:00.000Z',
      windows: [expect.objectContaining({ remainingPercent: 98 })]
    })
  })
})

describe('usage Claude mesuré localement (repli quand /usage est refusé)', () => {
  const now = Date.parse('2026-07-28T12:00:00.000Z')
  const line = (iso: string, tokens: number): string =>
    JSON.stringify({
      timestamp: iso,
      message: { model: 'claude-opus-5', usage: { input_tokens: tokens, output_tokens: 0 } }
    })

  it('somme les tokens par fenêtre et n’invente aucun pourcentage', async () => {
    const entries = [
      {
        mtimeMs: now - 1_000,
        read: async () =>
          [
            line('2026-07-28T11:30:00.000Z', 100), // dans 5 h ET 7 j
            line('2026-07-25T12:00:00.000Z', 40) // hors 5 h, dans 7 j
          ].join('\n')
      }
    ]
    const { windows, truncated } = await aggregateClaudeLocalUsage(entries, now, [
      { id: 'local-5h', label: '5 h', ms: 5 * 3_600_000 },
      { id: 'local-7d', label: '7 j', ms: 7 * 24 * 3_600_000 }
    ])
    expect(truncated).toBe(false)
    expect(windows.map((w) => [w.id, w.usedTokens])).toEqual([
      ['local-5h', 100],
      ['local-7d', 140]
    ])
    // Honnêteté : aucun plafond connu → jamais présenté comme un quota.
    expect(windows.every((w) => w.limitKnown === false)).toBe(true)
  })

  it('ignore une ligne illisible (tail coupé) sans perdre les autres', async () => {
    const entries = [
      {
        mtimeMs: now,
        read: async () => ['{"partial":', line('2026-07-28T11:00:00.000Z', 7)].join('\n')
      }
    ]
    const { windows } = await aggregateClaudeLocalUsage(entries, now, [
      { id: 'local-5h', label: '5 h', ms: 5 * 3_600_000 }
    ])
    expect(windows[0].usedTokens).toBe(7)
  })

  it('un transcript verrouillé ou supprimé pendant la lecture ne fait pas perdre les autres', async () => {
    const entries = [
      {
        mtimeMs: now,
        read: async () => {
          throw new Error('EBUSY')
        }
      },
      { mtimeMs: now, read: async () => line('2026-07-28T11:00:00.000Z', 7) }
    ]
    const { windows } = await aggregateClaudeLocalUsage(entries, now, [
      { id: 'local-5h', label: '5 h', ms: 5 * 3_600_000 }
    ])
    expect(windows[0].usedTokens).toBe(7)
  })

  it('exclut une fenêtre sans plafond du résumé global (pas de faux « 100 % restant »)', async () => {
    const snapshot = buildModelQuotaSnapshot(
      [{ id: 'm1', model: 'claude-opus-5', label: 'Opus', provider: 'claude' } as never],
      {
        claude: {
          status: 'available',
          source: 'Transcripts Claude Code (local)',
          windows: [
            {
              id: 'local-5h',
              label: '5 h',
              usedPercent: 0,
              remainingPercent: 100,
              limitKnown: false,
              usedTokens: 9
            }
          ]
        }
      }
    )
    expect(snapshot.summary.remainingPercent).toBeUndefined()
    expect(snapshot.summary.status).toBe('unknown')
  })
})

describe('quota Claude réel (en-têtes API + repli client Desktop)', () => {
  it('convertit la FRACTION des en-têtes en pourcentage (0.34 → 34 %, pas 0,34 %)', () => {
    const headers = new Headers({
      'anthropic-ratelimit-unified-5h-utilization': '0.34',
      'anthropic-ratelimit-unified-5h-reset': '1785252600',
      'anthropic-ratelimit-unified-7d-utilization': '0.16'
    })
    const windows = parseClaudeRateLimitHeaders(headers)
    expect(windows.map((w) => [w.id, w.usedPercent, w.remainingPercent])).toEqual([
      ['five-hour', 34, 66],
      ['seven-day', 16, 84]
    ])
    expect(windows[0].resetsAt).toBe(new Date(1785252600 * 1000).toISOString())
    // Sans en-tête de reset, ne JAMAIS fabriquer une date (Number(null) = 0 → 1970).
    expect(windows[1].resetsAt).toBeUndefined()
  })

  it('lit le dernier échantillon du client Desktop (u.fh / u.sd en %)', () => {
    const now = Date.parse('2026-07-28T13:55:00Z')
    const raw = JSON.stringify({
      version: 2,
      samples: [
        { t: now - 600_000, u: { fh: 27, sd: 15 } },
        { t: now - 60_000, u: { fh: 33, sd: 16 } }
      ]
    })
    const parsed = parseClaudePlanUsageHistory(raw, now)
    expect(parsed?.windows.map((w) => [w.id, w.usedPercent])).toEqual([
      ['five-hour', 33],
      ['seven-day', 16]
    ])
    expect(parsed?.sampledAt).toBe(now - 60_000)
  })

  it('rejette un historique vide ou daté dans le futur', () => {
    const now = Date.parse('2026-07-28T13:55:00Z')
    expect(parseClaudePlanUsageHistory(JSON.stringify({ samples: [] }), now)).toBeUndefined()
    expect(
      parseClaudePlanUsageHistory(
        JSON.stringify({ samples: [{ t: now + 3_600_000, u: { fh: 5, sd: 5 } }] }),
        now
      )
    ).toBeUndefined()
  })
})

/*
 * BASCULE DE COMPTE : la barre doit parler du compte choisi SANS attendre un message (
 * 2026-10-21). Deux causes mesurees sur le poste : un compte au 7 j epuise repond 429 (en-tetes
 * presents) et un compte laisse de cote plus de 8 h a un jeton expire (401). Dans les deux cas la
 * sonde retombait sur l'historique du client Desktop, UN fichier commun a tous les comptes.
 */
describe('sonde Claude apres une bascule de compte', () => {
  const NOW = Date.parse('2026-10-21T07:15:00Z')

  function homeAvecSession(session: Record<string, unknown>): string {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-bascule-'))
    temporaryHomes.push(home)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: session })
    )
    // L'historique Desktop, commun a tous les comptes : s'il ressort, le defaut est revenu.
    mkdirSync(join(home, 'AppData', 'Roaming', 'Claude'), { recursive: true })
    writeFileSync(
      join(home, 'AppData', 'Roaming', 'Claude', 'plan-usage-history.json'),
      JSON.stringify({ samples: [{ t: NOW - 60_000, u: { fh: 80, sd: 55 } }] })
    )
    return home
  }

  const reponseQuota = (status: number, cinqHeures: string, septJours: string): Response =>
    new Response('{}', {
      status,
      headers: {
        'anthropic-ratelimit-unified-5h-utilization': cinqHeures,
        'anthropic-ratelimit-unified-5h-reset': '1792584600',
        'anthropic-ratelimit-unified-7d-utilization': septJours,
        'anthropic-ratelimit-unified-7d-reset': '1792638000'
      }
    })

  const claudeDe = (snapshot: Awaited<ReturnType<typeof getModelQuotaSnapshot>>) =>
    snapshot.models.find((model) => model.provider === 'claude')

  it('lit les chiffres du compte dans une réponse 429 au lieu de l’historique Desktop', async () => {
    const home = homeAvecSession({ accessToken: 'jeton-du-compte-epuise-assez-long' })
    const fetchFn = vi.fn(async () => reponseQuota(429, '0.0', '1.0'))

    const claude = claudeDe(
      await getModelQuotaSnapshot(models, { home, fetchFn, force: true, now: NOW })
    )

    expect(claude).toMatchObject({ status: 'available', source: 'Quota Claude (en-têtes API)' })
    expect(claude?.windows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'seven-day', remainingPercent: 0 }),
        expect.objectContaining({ id: 'five-hour', remainingPercent: 100 })
      ])
    )
  })

  it('fait renouveler un jeton expiré avant de sonder, puis sonde avec le jeton neuf', async () => {
    const home = homeAvecSession({
      accessToken: 'jeton-perime-depuis-cette-nuit-xx',
      expiresAt: NOW - 3_600_000
    })
    // Le « CLI » simule : il reecrit le fichier avec un jeton neuf, comme le vrai.
    const renouvelerSession = vi.fn(async (configDir: string | undefined) => {
      expect(configDir).toBeUndefined() // compte par defaut : ~/.claude
      writeFileSync(
        join(home, '.claude', '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: 'jeton-neuf-du-cli-assez-long-xx',
            expiresAt: NOW + 8 * 3_600_000
          }
        })
      )
      return true
    })
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      new Headers(init?.headers).get('authorization') === 'Bearer jeton-neuf-du-cli-assez-long-xx'
        ? reponseQuota(200, '0.01', '0.06')
        : new Response('{}', { status: 401 })
    )

    const claude = claudeDe(
      await getModelQuotaSnapshot(models, {
        home,
        fetchFn,
        renouvelerSession,
        force: true,
        now: NOW
      })
    )

    expect(renouvelerSession).toHaveBeenCalledOnce()
    expect(sondes(fetchFn)).toHaveLength(1) // aucun 401 gaspille : le jeton perime n'est pas envoye
    expect(claude).toMatchObject({ status: 'available', source: 'Quota Claude (en-têtes API)' })
    expect(claude?.windows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'five-hour', remainingPercent: 99 })])
    )
  })

  it('sur un 401 sans date d’expiration lisible : renouvelle une fois et resonde', async () => {
    const home = homeAvecSession({ accessToken: 'jeton-revoque-sans-date-assez-long' })
    const renouvelerSession = vi.fn(async () => {
      writeFileSync(
        join(home, '.claude', '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-neuf-apres-401-assez-long' } })
      )
      return true
    })
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      new Headers(init?.headers).get('authorization') === 'Bearer jeton-neuf-apres-401-assez-long'
        ? reponseQuota(200, '0.2', '0.3')
        : new Response('{}', { status: 401 })
    )

    const claude = claudeDe(
      await getModelQuotaSnapshot(models, {
        home,
        fetchFn,
        renouvelerSession,
        force: true,
        now: NOW
      })
    )

    expect(renouvelerSession).toHaveBeenCalledOnce()
    expect(sondes(fetchFn)).toHaveLength(2)
    expect(claude).toMatchObject({ status: 'available' })
  })

  it('ne relance pas le CLI à chaque relecture quand le renouvellement échoue', async () => {
    const home = homeAvecSession({
      accessToken: 'jeton-perime-et-revoque-assez-long',
      expiresAt: NOW - 1
    })
    const renouvelerSession = vi.fn(async () => false)
    const fetchFn = vi.fn(async () => new Response('{}', { status: 401 }))

    for (const decalage of [0, 60_000, 120_000]) {
      await getModelQuotaSnapshot(models, {
        home,
        fetchFn,
        renouvelerSession,
        force: true,
        now: NOW + decalage
      })
    }

    expect(renouvelerSession).toHaveBeenCalledOnce()
  })

  it('ne touche pas au CLI quand le jeton est encore valide', async () => {
    const home = homeAvecSession({
      accessToken: 'jeton-valide-encore-sept-heures-xx',
      expiresAt: NOW + 7 * 3_600_000
    })
    const renouvelerSession = vi.fn(async () => true)
    const fetchFn = vi.fn(async () => reponseQuota(200, '0.5', '0.5'))

    await getModelQuotaSnapshot(models, { home, fetchFn, renouvelerSession, force: true, now: NOW })

    expect(renouvelerSession).not.toHaveBeenCalled()
    expect(sondes(fetchFn)).toHaveLength(1)
  })
})

/**
 * Le quota d'un compte NOMMÉ, pas du compte actif (2026-10-22) : la bascule avant
 * lancement doit savoir si l'AUTRE compte a de la marge avant d'y partir.
 */
describe('quota d’un compte nommé', () => {
  const NOW = Date.parse('2026-10-22T09:00:00Z')

  function dossierDeCompte(accessToken: string | undefined): { home: string; dir: string } {
    const home = mkdtempSync(join(tmpdir(), 'autowin-quota-compte-'))
    temporaryHomes.push(home)
    const dir = join(home, 'comptes', 'compte-2')
    mkdirSync(dir, { recursive: true })
    if (accessToken) {
      writeFileSync(
        join(dir, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken } })
      )
    }
    // L'historique Desktop est COMMUN à tous les comptes : il ne doit jamais servir de mesure ici.
    mkdirSync(join(home, 'AppData', 'Roaming', 'Claude'), { recursive: true })
    writeFileSync(
      join(home, 'AppData', 'Roaming', 'Claude', 'plan-usage-history.json'),
      JSON.stringify({ samples: [{ t: NOW - 60_000, u: { fh: 10, sd: 10 } }] })
    )
    return { home, dir }
  }

  const enTetes = (cinqHeures: string, septJours: string): Response =>
    new Response('{}', {
      status: 200,
      headers: {
        'anthropic-ratelimit-unified-5h-utilization': cinqHeures,
        'anthropic-ratelimit-unified-7d-utilization': septJours
      }
    })

  it('sonde avec la session du dossier du compte, pas celle du compte actif', async () => {
    const { home, dir } = dossierDeCompte('jeton-du-compte-deux-assez-long')
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      void _url
      expect(new Headers(init?.headers).get('authorization')).toBe(
        'Bearer jeton-du-compte-deux-assez-long'
      )
      return enTetes('0.92', '0.40')
    })
    const fenetres = await quotaClaudeDuCompte(dir, { home, fetchFn, now: NOW })
    expect(fenetres).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'five-hour', usedPercent: 92 }),
        expect.objectContaining({ id: 'seven-day', usedPercent: 40 })
      ])
    )
  })

  /*
   * Le constat : la puce disait le compte pro, la barre montrait gmail. La barre
   * d'un fil au compte choisi décrit CE compte, sans toucher au relevé du compte actif.
   */
  it('relevé vu d’un fil au compte choisi : CE compte, sans remplacer le relevé du compte actif', async () => {
    const { home, dir } = dossierDeCompte('jeton-du-compte-choisi-assez-long')
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-du-compte-actif-assez-long' } })
    )
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      new Headers(init?.headers).get('authorization')?.includes('choisi')
        ? enTetes('0.0', '1.0')
        : enTetes('0.2', '0.3')
    )
    const claudeDe = (snapshot: Awaited<ReturnType<typeof getModelQuotaSnapshot>>) =>
      snapshot.models.find((model) => model.provider === 'claude')

    const vu = await getModelQuotaSnapshot(models, {
      home,
      fetchFn,
      force: true,
      now: NOW,
      compteClaude: { configDir: dir }
    })
    expect(claudeDe(vu)?.windows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'seven-day', usedPercent: 100 })])
    )

    const actif = await getModelQuotaSnapshot(models, { home, fetchFn, now: NOW })
    expect(claudeDe(actif)?.windows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'seven-day', usedPercent: 30 })])
    )
  })

  it('compte choisi illisible : la barre le dit, jamais les chiffres d’un autre compte', async () => {
    const { home, dir } = dossierDeCompte(undefined)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-du-compte-actif-assez-long' } })
    )
    const fetchFn = vi.fn(async () => enTetes('0.2', '0.3'))

    const vu = await getModelQuotaSnapshot(models, {
      home,
      fetchFn,
      force: true,
      now: NOW,
      compteClaude: { configDir: dir }
    })

    const claude = vu.models.find((model) => model.provider === 'claude')
    expect(claude?.status).toBe('unavailable')
    expect(claude?.windows).toEqual([])
  })

  it('compte non connecté : aucune mesure, jamais l’historique Desktop partagé', async () => {
    const { home, dir } = dossierDeCompte(undefined)
    const fetchFn = vi.fn(async () => enTetes('0.1', '0.1'))
    expect(await quotaClaudeDuCompte(dir, { home, fetchFn, now: NOW })).toBeUndefined()
    expect(fetchFn).not.toHaveBeenCalled()
  })

  /*
   * Le témoin est ce qui fait tomber le mur de quota du registre quand la jauge se remplit : sans
   * lui, un quota remis à zéro gardait les tours refusés jusqu'à l'heure de l'ancien refus.
   */
  it('chaque mesure du compte est transmise au témoin, avec SON dossier ; un échec ne l’est pas', async () => {
    const { home, dir } = dossierDeCompte('jeton-du-compte-deux-assez-long')
    const vus: Array<{
      configDir: string | undefined
      septJours: number | undefined
      mesureLe: number
    }> = []
    configureTemoinQuotaMesure((configDir, fenetres, mesureLe) => {
      vus.push({
        configDir,
        septJours: fenetres.find((f) => f.id === 'seven-day')?.usedPercent,
        mesureLe
      })
    })
    await quotaClaudeDuCompte(dir, {
      home,
      fetchFn: vi.fn(async () => enTetes('0.0', '0.02')),
      now: NOW
    })
    expect(vus).toEqual([{ configDir: dir, septJours: 2, mesureLe: NOW }])

    const muet = dossierDeCompte(undefined)
    await quotaClaudeDuCompte(muet.dir, { home: muet.home, fetchFn: vi.fn(), now: NOW })
    expect(vus).toHaveLength(1)
  })

  it('un témoin en panne ne casse pas la jauge', async () => {
    const { home, dir } = dossierDeCompte('jeton-du-compte-deux-assez-long')
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    configureTemoinQuotaMesure(() => {
      throw new Error('registre indisponible')
    })
    const fenetres = await quotaClaudeDuCompte(dir, {
      home,
      fetchFn: vi.fn(async () => enTetes('0.1', '0.2')),
      now: NOW
    })
    expect(fenetres).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'seven-day', usedPercent: 20 })])
    )
    expect(console.warn).toHaveBeenCalled()
  })

  it('deux lancements dans la minute ne paient qu’une sonde', async () => {
    const { home, dir } = dossierDeCompte('jeton-du-compte-deux-assez-long')
    const fetchFn = vi.fn(async () => enTetes('0.5', '0.5'))
    await Promise.all([
      quotaClaudeDuCompte(dir, { home, fetchFn, now: NOW }),
      quotaClaudeDuCompte(dir, { home, fetchFn, now: NOW })
    ])
    await quotaClaudeDuCompte(dir, { home, fetchFn, now: NOW + 30_000 })
    expect(sondes(fetchFn)).toHaveLength(1)
    await quotaClaudeDuCompte(dir, { home, fetchFn, now: NOW + 61_000 })
    expect(sondes(fetchFn)).toHaveLength(2)
  })
})

describe('quota par modèle (limits[] de /api/oauth/usage)', () => {
  // Corps sondé le 2026-11-10 (valeurs arrondies). Le 7 j Fable n'est PAS une clé de premier niveau :
  // c'est une entrée de `limits`, désignée par son `scope.model.display_name`.
  const CORPS_USAGE = {
    five_hour: { utilization: 9, resets_at: '2026-11-10T14:59:59.563488+00:00' },
    seven_day: { utilization: 12, resets_at: '2026-11-16T23:59:59.563514+00:00' },
    limits: [
      {
        kind: 'session',
        group: 'session',
        percent: 10,
        resets_at: '2026-11-10T14:59:59.563488+00:00',
        scope: null,
        is_active: false
      },
      {
        kind: 'weekly_all',
        group: 'weekly',
        percent: 12,
        resets_at: '2026-11-16T23:59:59.563514+00:00',
        scope: null,
        is_active: false
      },
      {
        kind: 'weekly_scoped',
        group: 'weekly',
        percent: 20,
        resets_at: '2026-11-16T23:59:59.563785+00:00',
        scope: { model: { id: null, display_name: 'Fable' }, surface: null },
        is_active: true
      }
    ]
  }
  const modeleFable = {
    id: 'claude/fable',
    provider: 'claude',
    model: 'fable',
    label: 'Claude Fable',
    reasoningEfforts: ['high' as const],
    defaultReasoningEffort: 'high' as const
  }

  it('lit la fenêtre hebdomadaire Fable dans limits[], avec son pourcentage et son reset', () => {
    expect(parseClaudeModelLimits(CORPS_USAGE)).toEqual([
      {
        id: 'seven-day-fable',
        label: 'Fable · 7 j',
        usedPercent: 20,
        remainingPercent: 80,
        modelFamily: 'fable',
        resetsAt: '2026-11-16T23:59:59.563Z'
      }
    ])
  })

  it('n’invente rien : modèle inconnu, pourcentage illisible ou corps sans limits', () => {
    expect(
      parseClaudeModelLimits({
        limits: [
          { group: 'weekly', percent: 5, scope: { model: { display_name: 'Mythos 5' } } },
          { group: 'weekly', percent: 'x', scope: { model: { display_name: 'Fable' } } }
        ]
      })
    ).toEqual([])
    expect(parseClaudeModelLimits({ five_hour: { utilization: 9 } })).toEqual([])
    expect(parseClaudeModelLimits(null)).toEqual([])
  })

  it('affiche le 7 j Fable sur les modèles Fable seulement, sans toucher au 5 h', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-fable-'))
    temporaryHomes.push(home)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-du-compte-fable-assez-long' } })
    )
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('/api/oauth/usage')
        ? Response.json(CORPS_USAGE)
        : new Response('{}', {
            headers: {
              'anthropic-ratelimit-unified-5h-utilization': '0.09',
              'anthropic-ratelimit-unified-5h-reset': String(
                Date.parse('2026-11-10T15:00:00Z') / 1000
              )
            }
          })
    )

    const snapshot = await getModelQuotaSnapshot([...models, modeleFable], {
      home,
      fetchFn,
      force: true,
      now: Date.parse('2026-11-10T10:00:00Z')
    })

    expect(
      snapshot.models.find((model) => model.model === 'fable')?.windows.map((w) => w.id)
    ).toEqual(['five-hour', 'seven-day-fable'])
    expect(
      snapshot.models.find((model) => model.model === 'opus')?.windows.map((w) => w.id)
    ).toEqual(['five-hour'])
  })

  // L'endpoint répond 429 (rate_limit_error) quand on le relit trop souvent : ces tests tiennent la
  // cadence (une lecture par intervalle, recul après refus, mesure gardée au plus 30 min).
  const compteAvecFable = (
    reponseUsage: () => Response
  ): { home: string; fetchFn: ReturnType<typeof vi.fn> } => {
    const home = mkdtempSync(join(tmpdir(), 'autowin-model-quotas-limite-'))
    temporaryHomes.push(home)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'jeton-du-compte-limite-assez-long' } })
    )
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('/api/oauth/usage')
        ? reponseUsage()
        : new Response('{}', {
            headers: {
              'anthropic-ratelimit-unified-5h-utilization': '0.09',
              'anthropic-ratelimit-unified-5h-reset': String(
                Date.parse('2026-11-10T15:00:00Z') / 1000
              )
            }
          })
    )
    return { home, fetchFn }
  }
  const lectionsUsage = (fetchFn: ReturnType<typeof vi.fn>): unknown[][] =>
    fetchFn.mock.calls.filter(([url]) => String(url).includes('/api/oauth/usage'))
  const modeleFableDuRelevé = async (
    home: string,
    fetchFn: ReturnType<typeof vi.fn>,
    now: number
  ) => {
    const snapshot = await getModelQuotaSnapshot([...models, modeleFable], {
      home,
      fetchFn,
      force: true,
      now
    })
    return snapshot.models.find((model) => model.model === 'fable')
  }

  it('relit l’endpoint au plus une fois toutes les 10 min par compte, même en actualisation forcée', async () => {
    const { home, fetchFn } = compteAvecFable(() => Response.json(CORPS_USAGE))
    const t0 = Date.parse('2026-11-10T10:00:00Z')
    await modeleFableDuRelevé(home, fetchFn, t0)
    await modeleFableDuRelevé(home, fetchFn, t0 + 60_000)
    await modeleFableDuRelevé(home, fetchFn, t0 + 2 * 60_000)
    expect(lectionsUsage(fetchFn)).toHaveLength(1)
    await modeleFableDuRelevé(home, fetchFn, t0 + 11 * 60_000)
    expect(lectionsUsage(fetchFn)).toHaveLength(2)
  })

  it('après un refus 429 : garde la dernière mesure, n’insiste pas avant 5 min, et le dit', async () => {
    let reponse = (): Response => Response.json(CORPS_USAGE)
    const { home, fetchFn } = compteAvecFable(() => reponse())
    const t0 = Date.parse('2026-11-10T10:00:00Z')
    const avant = await modeleFableDuRelevé(home, fetchFn, t0)
    expect(avant?.windows.map((w) => w.id)).toEqual(['five-hour', 'seven-day-fable'])

    reponse = () => new Response('{"error":{"type":"rate_limit_error"}}', { status: 429 })
    const refus = await modeleFableDuRelevé(home, fetchFn, t0 + 11 * 60_000)
    expect(lectionsUsage(fetchFn)).toHaveLength(2)
    expect(refus?.windows.map((w) => w.id)).toEqual(['five-hour', 'seven-day-fable'])
    expect(refus?.error).toMatch(/HTTP 429\). Dernière mesure à \d{2}:\d{2}\./)

    await modeleFableDuRelevé(home, fetchFn, t0 + 13 * 60_000)
    expect(lectionsUsage(fetchFn)).toHaveLength(2)

    reponse = () => Response.json(CORPS_USAGE)
    const retour = await modeleFableDuRelevé(home, fetchFn, t0 + 17 * 60_000)
    expect(lectionsUsage(fetchFn)).toHaveLength(3)
    expect(retour?.error).toBeUndefined()
  })

  it('ne sert plus le 7 j Fable quand aucune mesure n’a réussi depuis 30 min', async () => {
    let reponse = (): Response => Response.json(CORPS_USAGE)
    const { home, fetchFn } = compteAvecFable(() => reponse())
    const t0 = Date.parse('2026-11-10T10:00:00Z')
    await modeleFableDuRelevé(home, fetchFn, t0)

    reponse = () => new Response('{}', { status: 429 })
    const tardif = await modeleFableDuRelevé(home, fetchFn, t0 + 45 * 60_000)
    expect(lectionsUsage(fetchFn)).toHaveLength(2)
    expect(tardif?.windows.map((w) => w.id)).toEqual(['five-hour'])
    expect(tardif?.error).toContain('Aucune mesure récente')
  })
})

describe('mesure datée d’un compte, actif ou non', () => {
  const NOW = Date.parse('2026-12-16T12:00:00Z')
  const JETON = 'jeton-de-test-assez-long'

  afterEach(() => {
    invalidateModelQuotaCache()
    configureComptesCodex({ actif: () => undefined, nom: () => undefined })
  })

  function dossier(): string {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-mesure-compte-'))
    temporaryHomes.push(racine)
    return racine
  }

  function connecterClaude(configDir: string, accessToken: string): void {
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      join(configDir, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken } })
    )
  }

  /** Un journal de tour Codex dans le `CODEX_HOME` donné, comme le CLI l'écrit. */
  function journalCodex(codexHome: string, usedPercent: number, ageMs: number): void {
    const sessions = join(codexHome, 'sessions', '2026')
    mkdirSync(sessions, { recursive: true })
    writeFileSync(
      join(sessions, 'rollout-test.jsonl'),
      JSON.stringify({
        timestamp: new Date(NOW - ageMs).toISOString(),
        payload: {
          type: 'token_count',
          rate_limits: { primary: { used_percent: usedPercent, window_minutes: 300 } }
        }
      })
    )
  }

  const reponseCodex = (usedPercent: number) => async () => ({
    rateLimits: { primary: { usedPercent, windowDurationMins: 300 } }
  })

  const usageAgy = (reste: number) => async () =>
    JSON.stringify({
      command: {
        data: {
          groups: [
            { name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: reste }] }
          ]
        }
      }
    })

  it('Claude : une mesure servie de mémoire garde l’heure de sa sonde', async () => {
    const configDir = dossier()
    connecterClaude(configDir, JETON)
    const fetchFn = vi.fn(
      async () =>
        new Response('{}', { headers: { 'anthropic-ratelimit-unified-5h-utilization': '0.5' } })
    )
    const premiere = await mesureClaudeDuCompte(configDir, { fetchFn, now: NOW })
    const appels = fetchFn.mock.calls.length
    expect(premiere).toMatchObject({ fenetres: [{ usedPercent: 50 }], mesureLe: NOW })
    expect(await mesureClaudeDuCompte(configDir, { fetchFn, now: NOW + 30_000 })).toEqual(premiere)
    expect(fetchFn).toHaveBeenCalledTimes(appels)
  })

  it('Claude : une panne dit sa raison, sans recopier un fichier de session abîmé', async () => {
    const refuse = dossier()
    connecterClaude(refuse, JETON)
    const fetchFn = vi.fn(async () => new Response('{}', { status: 500 }))
    await expect(mesureClaudeDuCompte(refuse, { fetchFn, now: NOW })).rejects.toThrow(
      'Claude /usage HTTP 500'
    )
    const abime = dossier()
    writeFileSync(join(abime, '.credentials.json'), `{${JETON}`)
    await expect(mesureClaudeDuCompte(abime, { fetchFn, now: NOW })).rejects.toThrow(
      /^Quota Claude indisponible$/
    )
  })

  it('ChatGPT : lit le dossier du compte demandé, jamais celui du compte actif', async () => {
    const home = dossier()
    const ajoute = join(home, 'comptes', 'compte-2')
    journalCodex(join(home, '.codex'), 10, 5_000)
    journalCodex(ajoute, 80, 3_600_000)
    configureComptesCodex({
      actif: () => ({ id: 'compte-2', env: { CODEX_HOME: ajoute } }),
      nom: () => undefined
    })
    expect(await mesureCodexDuCompte(undefined, { home, now: NOW })).toMatchObject({
      fenetres: [{ id: 'five-hour', usedPercent: 10 }],
      mesureLe: NOW - 5_000
    })
    // Un journal ancien reste une mesure, à son âge réel.
    expect(await mesureCodexDuCompte(ajoute, { home, now: NOW })).toMatchObject({
      fenetres: [{ usedPercent: 80 }],
      mesureLe: NOW - 3_600_000
    })
    expect(
      await mesureCodexDuCompte(ajoute, { home, now: NOW, codexRateLimitsFn: reponseCodex(30) })
    ).toMatchObject({ fenetres: [{ usedPercent: 30 }], mesureLe: NOW })
    await expect(mesureCodexDuCompte(join(home, 'vide'), { home, now: NOW })).rejects.toThrow(
      'Quota Codex indisponible'
    )
  })

  it('Gemini : mesure le compte actif, et dit pourquoi quand agy refuse', async () => {
    expect(await mesureAgyDuCompteActif({ now: NOW, agyUsageFn: usageAgy(0.25) })).toMatchObject({
      fenetres: [{ id: 'five-hour', usedPercent: 75 }],
      mesureLe: NOW
    })
    const refus = async (): Promise<string> => {
      throw new Error('Error: not eligible')
    }
    await expect(mesureAgyDuCompteActif({ now: NOW, agyUsageFn: refus })).rejects.toThrow(
      /Google refuse ce compte/
    )
    await expect(mesureAgyDuCompteActif({ now: NOW, agyUsageFn: async () => '' })).rejects.toThrow(
      'Quota non exposé'
    )
  })

  it('réemploie le dernier sondage de la barre, pour les comptes qu’il décrit seulement', async () => {
    const home = dossier()
    const agy = { ...models[2], id: 'agy/gemini', provider: 'agy', model: 'gemini' }
    const sonderLaBarre = (pendant?: () => void): Promise<unknown> =>
      getModelQuotaSnapshot([...models, agy], {
        force: true,
        home,
        now: NOW,
        fetchFn: vi.fn(),
        codexRateLimitsFn: reponseCodex(40),
        agyUsageFn: async () => {
          pendant?.()
          return usageAgy(0.6)()
        }
      })
    const codexRateLimitsFn = vi.fn(reponseCodex(90))
    const agyUsageFn = vi.fn(usageAgy(0.1))
    const mesurer = async (now: number, codexHome?: string): Promise<number[]> => {
      const mesures = [
        await mesureCodexDuCompte(codexHome, { home, now, codexRateLimitsFn }),
        await mesureAgyDuCompteActif({ now, agyUsageFn })
      ]
      return mesures.map((m) => m.fenetres[0].usedPercent)
    }

    await sonderLaBarre()
    expect(await mesurer(NOW + 59_999)).toEqual([40, 40])
    expect(codexRateLimitsFn).not.toHaveBeenCalled()
    expect(agyUsageFn).not.toHaveBeenCalled()
    // Un autre compte ChatGPT, puis un sondage trop vieux : chacun se mesure vraiment.
    expect(await mesurer(NOW, join(home, 'compte-2'))).toEqual([90, 40])
    expect(await mesurer(NOW + 60_000)).toEqual([90, 90])

    // Compte changé pendant le sondage : ses chiffres sont ceux du compte quitté.
    await sonderLaBarre(invalidateModelQuotaCache)
    expect(await mesurer(NOW)).toEqual([90, 90])
  })

  it('dit si un compte est connecté : un jeton vidé par la déconnexion ne compte pas', async () => {
    const home = dossier()
    const compte = join(home, 'compte-2')
    expect(await sessionClaudePresente(undefined, home)).toBe(false)
    connecterClaude(join(home, '.claude'), JETON)
    connecterClaude(compte, '')
    expect(await sessionClaudePresente(undefined, home)).toBe(true)
    expect(await sessionClaudePresente(compte, home)).toBe(false)

    expect(await sessionCodexPresente(compte, home)).toBe(false)
    writeFileSync(join(compte, 'auth.json'), '{}')
    expect(await sessionCodexPresente(compte, home)).toBe(true)
  })

  it('le compte ChatGPT par défaut suit le CODEX_HOME du poste, sinon ~/.codex', async () => {
    const home = dossier()
    const dossierDuPoste = join(home, 'ailleurs')
    mkdirSync(dossierDuPoste)
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'auth.json'), '{}')
    try {
      vi.stubEnv('CODEX_HOME', '')
      expect(await sessionCodexPresente(undefined, home)).toBe(true)
      vi.stubEnv('CODEX_HOME', dossierDuPoste)
      expect(await sessionCodexPresente(undefined, home)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('sonde Codex en vol par compte : basculer pendant un relevé lance la sonde du nouveau compte', async () => {
    let rendrePremier!: (
      valeur: ReturnType<typeof reponseCodex> extends () => infer R ? Awaited<R> : never
    ) => void
    const premier = new Promise<Awaited<ReturnType<ReturnType<typeof reponseCodex>>>>((resolve) => {
      rendrePremier = resolve
    })
    const lire = vi.fn(({ env }: { env: NodeJS.ProcessEnv }) =>
      env.CODEX_HOME === '/comptes/compte-2' ? reponseCodex(14)() : premier
    )

    const a1 = quotaCodexConnecte(undefined, lire)
    const a2 = quotaCodexConnecte(undefined, lire)
    const b = quotaCodexConnecte('/comptes/compte-2', lire)

    // Même compte : une seule sonde ; autre compte : sa propre sonde, sans attendre le premier.
    expect(a1).toBe(a2)
    expect(lire).toHaveBeenCalledTimes(2)
    expect((await b).rateLimits?.primary).toMatchObject({ usedPercent: 14 })

    rendrePremier(await reponseCodex(98)())
    expect((await a1).rateLimits?.primary).toMatchObject({ usedPercent: 98 })
  })
})
