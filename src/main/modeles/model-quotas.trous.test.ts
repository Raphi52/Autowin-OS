import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImportedModel } from './models'

const agy = vi.hoisted(() => ({ executer: vi.fn(), bin: 'agy-de-test' as string | undefined }))
vi.mock('../gel/execution-hors-fil', () => ({ execFileHorsFil: agy.executer }))
vi.mock('../providers/agy', () => ({ resolveAgyBin: () => agy.bin }))
// Sans cela, la sonde des services directs lirait les vraies clés du poste.
vi.mock('../providers/catalogue-services-http', () => ({
  SERVICES_HTTP: [
    {
      id: 'service-a',
      apiKeyEnv: 'CLE_A',
      baseUrl: 'https://service-a.test/v1//',
      modeles: ['petit', 'grand']
    }
  ],
  serviceHttpActif: (_s: unknown, env: NodeJS.ProcessEnv) => Boolean(env.CLE_A)
}))

import {
  aggregateClaudeLocalUsage,
  buildModelQuotaSnapshot,
  configureTemoinQuotaAgyMesure,
  getModelQuotaSnapshot,
  invalidateModelQuotaCache,
  mesureAgyDuCompteActif,
  mesureClaudeDuCompte,
  mesureCodexDuCompte,
  parseAgyUsageJson,
  parseClaudeModelLimits,
  parseClaudePlanUsageHistory,
  parseRateLimitHeadersHttp,
  quotaClaudeDuCompte,
  raisonEchecAgy,
  resetClaudeSessionRenewalForTests,
  resetQuotasParCompteForTests,
  resetQuotasServicesHttpForTests,
  sessionClaudePresente,
  sonderQuotasServicesHttp
} from './model-quotas'

const NOW = Date.parse('2026-11-20T10:00:00Z')
const MIN = 60_000
const JETON = 'jeton-de-test-assez-long'
let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'quotas-trous-'))
  agy.executer.mockReset()
  agy.bin = 'agy-de-test'
  invalidateModelQuotaCache()
})
afterEach(() => {
  vi.restoreAllMocks()
  resetClaudeSessionRenewalForTests()
  resetQuotasParCompteForTests()
  resetQuotasServicesHttpForTests()
  invalidateModelQuotaCache()
  rmSync(home, { recursive: true, force: true })
})

const poser = (chemin: string, texte: string, mtimeMs?: number): string => {
  const cible = join(home, chemin)
  mkdirSync(dirname(cible), { recursive: true })
  writeFileSync(cible, texte)
  if (mtimeMs !== undefined) utimesSync(cible, mtimeMs / 1000, mtimeMs / 1000)
  return cible
}
const connecter = (champs: Record<string, unknown> = {}): string =>
  poser(
    '.claude/.credentials.json',
    JSON.stringify({ claudeAiOauth: { accessToken: JETON, ...champs } })
  )

const enTetes = { 'anthropic-ratelimit-unified-5h-utilization': '0.4' }
const corpsModeles = (percent = 70): string =>
  JSON.stringify({
    limits: [{ group: 'weekly', percent, scope: { model: { display_name: 'Fable' } } }]
  })

type Faux = ReturnType<typeof vi.fn<typeof fetch>>
const service = (
  sonde: () => Response = () => new Response('{}', { headers: enTetes }),
  modeles: () => Response = () => new Response(corpsModeles())
): Faux =>
  vi.fn<typeof fetch>(async (url) => (String(url).includes('/v1/messages') ? sonde() : modeles()))
const appels = (faux: Faux, morceau: string): number =>
  faux.mock.calls.filter(([url]) => String(url).includes(morceau)).length

const modele = (provider: string, model = 'opus'): ImportedModel => ({
  id: `${provider}/${model}`,
  provider: provider as ImportedModel['provider'],
  model,
  label: model,
  reasoningEfforts: ['none'],
  defaultReasoningEffort: 'none'
})
const releve = (
  fetchFn: Faux,
  options: Parameters<typeof getModelQuotaSnapshot>[1] = {},
  modeles = [modele('claude')]
): ReturnType<typeof getModelQuotaSnapshot> =>
  getModelQuotaSnapshot(modeles, { fetchFn, home, now: NOW, ...options })

describe('résumé de la barre de quota', () => {
  const dispo = (
    id: string,
    remainingPercent: number
  ): NonNullable<Parameters<typeof buildModelQuotaSnapshot>[1]['claude']> => ({
    status: 'available',
    source: 'x',
    windows: [{ id, label: id, usedPercent: 100 - remainingPercent, remainingPercent }]
  })

  it.each([
    [10, 'critical'],
    [11, 'warning'],
    [30, 'warning'],
    [31, 'healthy']
  ])('à %i %% restants, l’état est %s', (reste, etat) => {
    const { summary } = buildModelQuotaSnapshot([modele('claude')], {
      claude: dispo('five-hour', reste)
    })
    expect(summary).toEqual({ remainingPercent: reste, status: etat })
  })

  it('sans fenêtre de 5 h, résume la semaine au lieu de dire « inconnu »', () => {
    const { summary } = buildModelQuotaSnapshot([modele('claude')], {
      claude: dispo('seven-day', 20)
    })
    expect(summary).toEqual({ remainingPercent: 20, status: 'warning' })
  })

  it('aucune mesure : l’état est inconnu, sans pourcentage', () => {
    expect(buildModelQuotaSnapshot([modele('claude')], {}).summary).toEqual({ status: 'unknown' })
  })

  it('dit « partagé » à partir de deux modèles du même fournisseur, pas pour un seul', () => {
    const lus = buildModelQuotaSnapshot(
      [modele('claude'), modele('claude', 'haiku'), modele('kimi')],
      {}
    ).models
    expect(lus.map((m) => m.shared)).toEqual([true, true, false])
  })
})

describe('lecture des en-têtes et des corps', () => {
  it('une limite de zéro ne produit aucune fenêtre ; une limite de un, si', () => {
    const lire = (limite: string): unknown[] =>
      parseRateLimitHeadersHttp(
        new Headers({
          'x-ratelimit-limit-tokens': limite,
          'x-ratelimit-remaining-tokens': '1'
        }),
        NOW
      )
    expect(lire('0')).toEqual([])
    expect(lire('1')).toEqual([
      { id: 'tokens', label: 'Tokens', usedPercent: 0, remainingPercent: 100 }
    ])
  })

  it('une remise à zéro numérique du quota par modèle est lue en millisecondes', () => {
    const [fenetre] = parseClaudeModelLimits({
      limits: [
        {
          group: 'weekly',
          percent: 5,
          resets_at: NOW,
          scope: { model: { display_name: 'Claude Opus' } }
        }
      ]
    })
    expect(fenetre).toMatchObject({ label: 'Opus · 7 j', resetsAt: new Date(NOW).toISOString() })
  })

  it('l’historique Desktop accepte une minute d’avance d’horloge, pas davantage', () => {
    const lire = (t: number): unknown =>
      parseClaudePlanUsageHistory(JSON.stringify({ samples: [{ t, u: { fh: 12 } }] }), NOW)
    expect(lire(NOW + MIN)).toMatchObject({ sampledAt: NOW + MIN })
    expect(lire(NOW + MIN + 1)).toBeUndefined()
  })

  it('un échantillon Desktop sans aucun pourcentage ne vaut pas une mesure', () => {
    const brut = JSON.stringify({ samples: [{ t: NOW, u: {} }] })
    expect(parseClaudePlanUsageHistory(brut, NOW)).toBeUndefined()
  })
})

describe('session du compte Claude', () => {
  it('un jeton de 20 caractères compte comme connecté, un de 19 non', async () => {
    connecter({ accessToken: 'x'.repeat(20) })
    expect(await sessionClaudePresente(undefined, home)).toBe(true)
    connecter({ accessToken: 'x'.repeat(19) })
    expect(await sessionClaudePresente(undefined, home)).toBe(false)
  })

  it('un fichier de session de 256 000 octets est lu, un octet de plus est refusé', async () => {
    const base = JSON.stringify({ claudeAiOauth: { accessToken: JETON } })
    poser('.claude/.credentials.json', base.padEnd(256_000))
    expect(await sessionClaudePresente(undefined, home)).toBe(true)
    poser('.claude/.credentials.json', base.padEnd(256_001))
    expect(await sessionClaudePresente(undefined, home)).toBe(false)
  })

  it('renouvelle un jeton qui expire dans la minute, pas celui qui a une seconde de plus', async () => {
    const renouvelerSession = vi.fn(async () => true)
    connecter({ expiresAt: NOW + MIN + 1 })
    await quotaClaudeDuCompte(undefined, { fetchFn: service(), home, now: NOW, renouvelerSession })
    expect(renouvelerSession).not.toHaveBeenCalled()
    connecter({ expiresAt: NOW + MIN })
    await quotaClaudeDuCompte(undefined, {
      fetchFn: service(),
      home,
      now: NOW,
      renouvelerSession,
      force: true
    })
    expect(renouvelerSession).toHaveBeenCalledTimes(1)
  })

  it('après un renouvellement raté, réessaie à cinq minutes pile et pas avant', async () => {
    connecter({ expiresAt: NOW - 1 })
    const renouvelerSession = vi.fn(async () => {
      throw new Error('CLI absent')
    })
    const sonder = (now: number): Promise<unknown> =>
      quotaClaudeDuCompte(undefined, {
        fetchFn: service(),
        home,
        now,
        renouvelerSession,
        force: true
      })
    await sonder(NOW)
    await sonder(NOW + 5 * MIN - 1)
    expect(renouvelerSession).toHaveBeenCalledTimes(1)
    await sonder(NOW + 5 * MIN)
    expect(renouvelerSession).toHaveBeenCalledTimes(2)
  })
})

describe('mesure d’un compte Claude', () => {
  it('la mémoire d’un compte sert avant une minute, et une nouvelle sonde part à la minute', async () => {
    connecter()
    const faux = service()
    const mesurer = (now: number): Promise<unknown> =>
      quotaClaudeDuCompte(undefined, { fetchFn: faux, home, now })
    await mesurer(NOW)
    await mesurer(NOW + MIN - 1)
    expect(appels(faux, '/v1/messages')).toBe(1)
    await mesurer(NOW + MIN)
    expect(appels(faux, '/v1/messages')).toBe(2)
  })

  it('un refus sans en-tête dit son code ; une réponse acceptée sans en-tête le dit aussi', async () => {
    connecter()
    const mesurer = (status: number): Promise<unknown> =>
      mesureClaudeDuCompte(undefined, {
        fetchFn: service(() => new Response('{}', { status })),
        home,
        now: NOW,
        force: true
      })
    await expect(mesurer(500)).rejects.toThrow('Claude /usage HTTP 500')
    await expect(mesurer(200)).rejects.toThrow('Claude ne publie aucune fenêtre')
  })

  it('relit le quota par modèle à dix minutes pile, pas avant', async () => {
    connecter()
    const faux = service()
    const mesurer = (now: number): Promise<unknown> =>
      quotaClaudeDuCompte(undefined, { fetchFn: faux, home, now, force: true })
    await mesurer(NOW)
    await mesurer(NOW + 10 * MIN - 1)
    expect(appels(faux, '/oauth/usage')).toBe(1)
    await mesurer(NOW + 10 * MIN)
    expect(appels(faux, '/oauth/usage')).toBe(2)
  })

  it('garde une mesure par modèle de trente minutes pile et le dit, puis la retire', async () => {
    connecter()
    let refuse = false
    const faux = service(undefined, () =>
      refuse ? new Response('', { status: 429 }) : new Response(corpsModeles())
    )
    await releve(faux, { force: true })
    refuse = true
    const fable = [modele('claude', 'fable')]
    const pile = (await releve(faux, { force: true, now: NOW + 30 * MIN }, fable)).models[0]!
    expect(pile.windows.map((f) => f.id)).toContain('seven-day-fable')
    expect(pile.error).toMatch(/HTTP 429.*Dernière mesure à/)
    const apres = (await releve(faux, { force: true, now: NOW + 30 * MIN + 1 }, fable)).models[0]!
    expect(apres.windows.map((f) => f.id)).toEqual(['five-hour'])
    expect(apres.error).toContain('Aucune mesure récente.')
  })

  it('accepte un corps par modèle de 256 000 caractères, refuse le suivant', async () => {
    connecter()
    const lire = async (taille: number, configDir: string): Promise<string[]> => {
      const dossier = join(home, configDir)
      poser(
        `${configDir}/.credentials.json`,
        JSON.stringify({ claudeAiOauth: { accessToken: JETON } })
      )
      const faux = service(undefined, () => new Response(corpsModeles().padEnd(taille)))
      const lues = await quotaClaudeDuCompte(dossier, { fetchFn: faux, home, now: NOW })
      return (lues ?? []).map((f) => f.id)
    }
    expect(await lire(256_000, 'a')).toEqual(['five-hour', 'seven-day-fable'])
    expect(await lire(256_001, 'b')).toEqual(['five-hour'])
  })
})

describe('replis de la barre Claude', () => {
  const historique = (t: number): string => JSON.stringify({ samples: [{ t, u: { fh: 25 } }] })
  const CHEMIN = 'AppData/Roaming/Claude/plan-usage-history.json'

  it('l’historique Desktop est à jour jusqu’à quinze minutes pile, ancien ensuite', async () => {
    poser(CHEMIN, historique(NOW - 15 * MIN))
    const pile = (await releve(service(), { force: true })).models[0]!
    expect(pile).toMatchObject({
      status: 'available',
      source: 'Client Claude Desktop (local)',
      error: 'Session Claude indisponible — repli sur le client Desktop'
    })
    poser(CHEMIN, historique(NOW - 15 * MIN - 1))
    expect((await releve(service(), { force: true })).models[0]!.status).toBe('stale')
  })

  it('un historique Desktop au plafond de taille est lu, au-delà il est écarté', async () => {
    poser(CHEMIN, historique(NOW).padEnd(1_024_000))
    expect((await releve(service(), { force: true })).models[0]!.status).toBe('available')
    poser(CHEMIN, historique(NOW).padEnd(1_024_001))
    expect((await releve(service(), { force: true })).models[0]).toMatchObject({
      status: 'unavailable',
      error: 'Session Claude indisponible'
    })
  })

  it('sans historique, sert la mesure locale ; des transcripts sans tokens ne valent rien', async () => {
    const transcript = (tokens: number): string =>
      `${JSON.stringify({
        timestamp: new Date(NOW - MIN).toISOString(),
        message: { usage: { input_tokens: tokens } }
      })}\n`
    poser('.claude/projects/p/a.jsonl', transcript(0), NOW)
    expect((await releve(service(), { force: true })).models[0]!.status).toBe('unavailable')
    poser('.claude/projects/p/a.jsonl', transcript(42), NOW)
    const lu = (await releve(service(), { force: true })).models[0]!
    expect(lu).toMatchObject({
      status: 'available',
      source: 'Transcripts Claude Code (local)',
      error: 'Session Claude indisponible — repli sur la mesure locale'
    })
    expect(lu.windows.map((f) => f.usedTokens)).toEqual([42, 42])
  })
})

describe('mesure locale des transcripts', () => {
  const fenetre = [{ id: 'f', label: 'f', ms: 1_000 }]
  const ligne = (at: number, tokens = 1): string =>
    JSON.stringify({
      timestamp: new Date(at).toISOString(),
      usage: { output_tokens: tokens }
    })
  const total = async (
    entrees: Parameters<typeof aggregateClaudeLocalUsage>[0]
  ): Promise<number | undefined> =>
    (await aggregateClaudeLocalUsage(entrees, NOW, fenetre)).windows[0]!.usedTokens

  it('compte un fichier et un message au bord exact de la fenêtre, pas au-delà', async () => {
    expect(await total([{ mtimeMs: NOW - 1_000, read: async () => ligne(NOW - 1_000) }])).toBe(1)
    expect(await total([{ mtimeMs: NOW - 1_001, read: async () => ligne(NOW) }])).toBe(0)
    expect(await total([{ mtimeMs: NOW, read: async () => ligne(NOW - 1_001) }])).toBe(0)
  })

  it('une ligne coupée ou sans date n’efface pas les suivantes', async () => {
    const contenu = ['{"usage": coupé', '{"usage":{"output_tokens":9}}', ligne(NOW, 4)].join('\n')
    expect(await total([{ mtimeMs: NOW, read: async () => contenu }])).toBe(4)
  })

  it('800 fichiers sont lus en entier ; le 801e rend la mesure partielle', async () => {
    const lire = async (nombre: number): Promise<unknown[]> => {
      const entrees = Array.from({ length: nombre }, () => ({
        mtimeMs: NOW,
        read: async () => ligne(NOW)
      }))
      const lu = await aggregateClaudeLocalUsage(entrees, NOW, fenetre)
      return [lu.truncated, lu.windows[0]!.usedTokens]
    }
    expect(await lire(800)).toEqual([false, 800])
    expect(await lire(801)).toEqual([true, 800])
  })
})

describe('quota ChatGPT', () => {
  const evenement = (utilise: number, at?: number): string =>
    JSON.stringify({
      ...(at === undefined ? {} : { timestamp: new Date(at).toISOString() }),
      payload: {
        type: 'token_count',
        rate_limits: { primary: { used_percent: utilise, window_minutes: 300 } }
      }
    })
  const barre = async (): Promise<Awaited<ReturnType<typeof releve>>['models'][number]> =>
    (await releve(service(), { force: true }, [modele('codex')])).models[0]!

  it('une fenêtre sans durée est affichée avec « ? min »', async () => {
    const mesure = await mesureCodexDuCompte(undefined, {
      home,
      now: NOW,
      codexRateLimitsFn: async () => ({ rateLimits: { primary: { usedPercent: 5 } } }) as never
    })
    expect(mesure.fenetres[0]).toMatchObject({ label: '? min', usedPercent: 5 })
  })

  it('distingue un service injoignable d’un compte qui ne publie rien', async () => {
    const mesurer = (lire: () => Promise<never>): Promise<unknown> =>
      mesureCodexDuCompte(undefined, { home, now: NOW, codexRateLimitsFn: lire })
    await expect(
      mesurer(async () => {
        throw new Error('C:/secret')
      })
    ).rejects.toThrow('Impossible de lire le quota du compte ChatGPT auprès de Codex')
    await expect(mesurer(async () => ({}) as never)).rejects.toThrow(
      'Ce compte ne communique pas son quota Codex'
    )
  })

  it('journal de quinze minutes pile à jour, une milliseconde de plus ancien', async () => {
    poser('.codex/sessions/rollout-a.jsonl', evenement(5, NOW - 15 * MIN))
    expect((await barre()).status).toBe('available')
    poser('.codex/sessions/rollout-a.jsonl', evenement(5, NOW - 15 * MIN - 1))
    expect((await barre()).status).toBe('stale')
  })

  it('un journal récent sans quota ne cache pas le précédent', async () => {
    poser('.codex/sessions/rollout-a.jsonl', evenement(33), NOW - MIN)
    poser('.codex/sessions/rollout-b.jsonl', '{}', NOW)
    expect(await barre()).toMatchObject({ status: 'stale', windows: [{ usedPercent: 33 }] })
  })

  it('deux journaux de même date d’événement : le fichier le plus récent l’emporte', async () => {
    poser('.codex/sessions/rollout-a.jsonl', evenement(11, NOW), NOW - MIN)
    poser('.codex/sessions/rollout-b.jsonl', evenement(22, NOW), NOW)
    expect((await barre()).windows[0]!.usedPercent).toBe(22)
  })

  it('des journaux sans quota le disent, un dossier absent dit « indisponible »', async () => {
    expect((await barre()).error).toBe('Quota Codex indisponible')
    poser('.codex/sessions/rollout-a.jsonl', '{}')
    expect((await barre()).error).toBe('Aucun événement rate_limits récent')
  })
})

describe('mémoire de la barre', () => {
  it('sert le dernier relevé avant une minute et sonde de nouveau à la minute', async () => {
    connecter()
    const faux = service()
    await releve(faux)
    await releve(faux, { now: NOW + MIN - 1 })
    expect(appels(faux, '/v1/messages')).toBe(1)
    await releve(faux, { now: NOW + MIN })
    expect(appels(faux, '/v1/messages')).toBe(2)
  })

  it('au compte choisi, la partie ChatGPT vient de la mémoire avant une minute seulement', async () => {
    const codexRateLimitsFn = vi.fn(
      async () => ({ rateLimits: { primary: { usedPercent: 5 } } }) as never
    )
    const compteClaude = { configDir: join(home, 'autre') }
    await releve(service(), { codexRateLimitsFn })
    await releve(service(), { codexRateLimitsFn, compteClaude, now: NOW + MIN - 1 })
    expect(codexRateLimitsFn).toHaveBeenCalledTimes(1)
    await releve(service(), { codexRateLimitsFn, compteClaude, now: NOW + MIN })
    expect(codexRateLimitsFn).toHaveBeenCalledTimes(2)
  })
})

describe('quota Gemini lu par agy', () => {
  const usage = (...buckets: unknown[]): string =>
    JSON.stringify({ command: { data: { groups: [{ name: 'Gemini', buckets }] } } })

  it('un texte illisible ne rend aucune fenêtre', () => {
    expect(parseAgyUsageJson('pas du json')).toEqual([])
  })

  it('nomme une fenêtre inconnue par ce qu’agy en dit, « quota » en dernier recours', () => {
    const lues = parseAgyUsageJson(
      usage(
        { remaining_fraction: 0.5 },
        { window: 'monthly', remaining_fraction: 0.5 },
        { id: 'x', remaining_fraction: 0.5 },
        { id: 'gemini-weekly', remaining_fraction: 0.5 },
        { window: '5h', remaining_fraction: 0.5 }
      )
    )
    expect(lues.map((f) => [f.id, f.label])).toEqual([
      ['five-hour', '5 h'],
      ['seven-day', '7 j'],
      ['quota', 'quota'],
      ['monthly', 'monthly'],
      ['x', 'x']
    ])
  })

  it('écarte une remise à zéro à l’époque nulle, garde une vraie date', () => {
    const lire = (reset_time: string): string | undefined =>
      parseAgyUsageJson(usage({ window: '5h', remaining_fraction: 1, reset_time }))[0]!.resetsAt
    expect(lire('1970-01-01T00:00:00Z')).toBeUndefined()
    expect(lire('2026-11-20T12:00:00Z')).toBe('2026-11-20T12:00:00.000Z')
  })

  it('lance agy et lit sa réponse', async () => {
    agy.executer.mockResolvedValue({ stdout: usage({ window: '5h', remaining_fraction: 0.25 }) })
    const mesure = await mesureAgyDuCompteActif({ now: NOW })
    expect(agy.executer.mock.calls[0]!.slice(0, 2)).toEqual(['agy-de-test', ['usage', '--json']])
    expect(mesure).toMatchObject({ mesureLe: NOW, fenetres: [{ remainingPercent: 25 }] })
  })

  it('un refus d’agy montre la raison écrite par agy, sinon celle du lancement', async () => {
    agy.executer.mockRejectedValueOnce(
      Object.assign(new Error('Command failed'), { stderr: ' error: jeton expiré \n' })
    )
    await expect(mesureAgyDuCompteActif({ now: NOW })).rejects.toThrow(
      'Sonde quota agy indisponible : jeton expiré'
    )
    agy.executer.mockRejectedValueOnce(new Error('délai dépassé'))
    await expect(mesureAgyDuCompteActif({ now: NOW })).rejects.toThrow(
      'Sonde quota agy indisponible : délai dépassé'
    )
  })

  it('agy absent du poste : quota non exposé, rien n’est lancé', async () => {
    agy.bin = undefined
    await expect(mesureAgyDuCompteActif({ now: NOW })).rejects.toThrow('Quota non exposé')
    expect(agy.executer).not.toHaveBeenCalled()
  })

  it('la raison saute les lignes vides, et reste générale quand il n’y en a pas', () => {
    expect(raisonEchecAgy(new Error('\n  \nréseau coupé\nsuite'))).toBe(
      'Sonde quota agy indisponible : réseau coupé'
    )
    expect(raisonEchecAgy(undefined)).toBe('Sonde quota agy indisponible')
    expect(raisonEchecAgy('')).toBe('Sonde quota agy indisponible')
  })

  it('un témoin en panne est signalé sans perdre la mesure', async () => {
    const avis = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    configureTemoinQuotaAgyMesure(() => {
      throw new Error('registre fermé')
    })
    const mesure = await mesureAgyDuCompteActif({
      now: NOW,
      agyUsageFn: async () => usage({ window: '5h', remaining_fraction: 1 })
    })
    expect(mesure.fenetres).toHaveLength(1)
    expect(avis).toHaveBeenCalledWith(expect.stringContaining('agy'), 'registre fermé')
  })
})

describe('sonde des services directs', () => {
  const env = { CLE_A: 'cle-de-test' } as unknown as NodeJS.ProcessEnv

  it('demande un seul jeton au premier modèle, puis attend trente minutes', async () => {
    const faux = vi.fn<typeof fetch>(async () => new Response('{}'))
    await sonderQuotasServicesHttp(faux, NOW, env)
    const [url, init] = faux.mock.calls[0]!
    expect(url).toBe('https://service-a.test/v1/chat/completions')
    expect(JSON.parse(String(init!.body))).toMatchObject({ model: 'petit', max_tokens: 1 })
    await sonderQuotasServicesHttp(faux, NOW + 30 * MIN - 1, env)
    expect(faux).toHaveBeenCalledTimes(1)
    await sonderQuotasServicesHttp(faux, NOW + 30 * MIN, env)
    expect(faux).toHaveBeenCalledTimes(2)
  })

  it('un réseau coupé ne fait pas échouer la barre', async () => {
    const faux = vi.fn<typeof fetch>(async () => {
      throw new Error('réseau')
    })
    await expect(sonderQuotasServicesHttp(faux, NOW, env)).resolves.toBeUndefined()
  })

  it('sans clé, aucun appel ne part', async () => {
    const faux = vi.fn<typeof fetch>(async () => new Response('{}'))
    await sonderQuotasServicesHttp(faux, NOW, {} as unknown as NodeJS.ProcessEnv)
    expect(faux).not.toHaveBeenCalled()
  })
})
