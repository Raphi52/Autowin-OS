import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mesurerArchitecture } from '../../../scripts/mesurer-architecture.mjs'
import type { ImportedModel } from '../modeles/models'
import { ROUTED_PROVIDERS } from './routed-providers'
import { ProviderRegistry } from './registry'
import {
  adaptateursServicesHttp,
  modelesServicesHttp,
  SERVICES_HTTP,
  type ServiceHttp
} from './services-http'
import type { ProviderAdapter } from './types'

describe('services HTTP servis sans CLI (conv-1499)', () => {
  it('chaque service est un moteur routé et s’enregistre au registre', () => {
    const registre = new ProviderRegistry()
    for (const a of adaptateursServicesHttp()) registre.register(a)
    for (const s of SERVICES_HTTP) {
      expect(ROUTED_PROVIDERS).toContain(s.id)
      expect(registre.get(s.id)?.id).toBe(s.id)
    }
    expect(ROUTED_PROVIDERS.slice(0, 2)).toEqual(['claude', 'codex'])
  })

  it('aucun service par clé d’API : abonnements seulement (conv-1522)', () => {
    expect(SERVICES_HTTP).toEqual([])
    const cles = {
      GEMINI_API_KEY: 'k',
      XAI_API_KEY: 'k',
      MISTRAL_API_KEY: 'k',
      NVIDIA_API_KEY: 'k'
    }
    expect(modelesServicesHttp(cles)).toEqual([])
    expect(ROUTED_PROVIDERS.some((p) => p.startsWith('api-'))).toBe(false)
  })
})

it('le catalogue, les quotas et les adaptateurs restent sans cycle', () => {
  const sources = [
    'modeles/model-quotas',
    'modeles/models',
    'providers/catalogue-services-http',
    'providers/openai-compat',
    'providers/outils-agent-direct',
    'providers/provider-status',
    'providers/routed-providers',
    'providers/services-http'
  ].map((nom) => `src/main/${nom}.ts`)
  expect(mesurerArchitecture(sources).cycles).toEqual([])
})

/**
 * Le catalogue livré est vide : la chaîne catalogue → adaptateur → quota → barre ne se joue que sur des
 * services d'essai. Aucun réseau (`fetch` est remplacé), aucun compte du poste lu (dossier vide).
 */
describe('la chaîne des services HTTP, sur un catalogue d’essai', () => {
  const NOW = Date.parse('2026-11-04T10:00:00Z')
  const DISTANT: ServiceHttp = {
    id: 'api-essai',
    libelle: 'Essai',
    baseUrl: 'https://essai.invalid/v1/',
    apiKeyEnv: 'CLE_ESSAI',
    modeles: ['petit', 'grand']
  }
  const LOCAL: ServiceHttp = {
    id: 'api-local',
    libelle: 'Local',
    baseUrl: 'http://local.invalid/v1',
    activeEnv: 'LOCAL_ACTIF',
    modeles: ['maison']
  }
  const VITRINE: ServiceHttp = {
    id: 'api-vitrine',
    libelle: 'Vitrine',
    baseUrl: 'https://vitrine.invalid/v1',
    apiKeyEnv: 'CLE_VITRINE',
    modeles: ['montre'],
    toujoursVisible: true
  }
  const MODELES = ['petit', 'grand'].map((model) => ({
    id: `api-essai/${model}`,
    provider: 'api-essai',
    model,
    label: model
  })) as unknown as ImportedModel[]
  const dossiers: string[] = []

  beforeEach(() => vi.stubEnv('CLE_ESSAI', 'cle-d-essai'))
  afterEach(() => {
    vi.resetModules()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  /** Les vrais modules, rechargés sur une liste remplie : le catalogue livré n'est pas touché. */
  async function charger() {
    vi.resetModules()
    const catalogue = await import('./catalogue-services-http')
    ;(catalogue.SERVICES_HTTP as ServiceHttp[]).push(DISTANT, LOCAL, VITRINE)
    return {
      services: await import('./services-http'),
      quotas: await import('../modeles/model-quotas'),
      routes: await import('./routed-providers')
    }
  }

  function reponse(statut: number, quota?: { limite: number; reste: number }): Response {
    const corps = `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`
    return new Response(corps, {
      status: statut,
      headers: quota && {
        'x-ratelimit-limit-requests': String(quota.limite),
        'x-ratelimit-remaining-requests': String(quota.reste)
      }
    })
  }

  function releveOptions(fetchFn: typeof fetch) {
    const home = mkdtempSync(join(tmpdir(), 'services-http-'))
    dossiers.push(home)
    return { home, fetchFn, now: NOW, force: true }
  }

  async function envoyer(adaptateur: ProviderAdapter): Promise<string> {
    const envoi = adaptateur.send([{ role: 'user', content: 'salut' }], {})
    for (;;) {
      const pas = await envoi.next()
      if (pas.done) return pas.value.text
    }
  }

  it('moteurs routés, adaptateurs et modèles naissent de la même liste', async () => {
    const { services, routes } = await charger()
    const ids = ['api-essai', 'api-local', 'api-vitrine']
    expect(services.adaptateursServicesHttp().map((a) => a.id)).toEqual(ids)
    expect(routes.ROUTED_PROVIDERS.slice(-3)).toEqual(ids)
    // Sans sa clé ou sa variable, un service se tait, sauf celui qu'on montre toujours.
    const proposes = (env: NodeJS.ProcessEnv): string[] =>
      services.modelesServicesHttp(env).map((m) => m.id)
    expect(proposes({})).toEqual(['api-vitrine/montre'])
    expect(proposes({ CLE_ESSAI: 'k', LOCAL_ACTIF: '1' })).toEqual([
      'api-essai/petit',
      'api-essai/grand',
      'api-local/maison',
      'api-vitrine/montre'
    ])
    // Le catalogue livré, lui, reste vide.
    expect(SERVICES_HTTP).toEqual([])
  })

  it('la réponse d’un service remplit la barre, sans sonde de plus', async () => {
    const { services, quotas } = await charger()
    vi.stubGlobal('fetch', async () => reponse(200, { limite: 100, reste: 40 }))
    expect(await envoyer(services.adaptateursServicesHttp()[0])).toBe('ok')
    const sonde = vi.fn<typeof fetch>()
    const releve = await quotas.getModelQuotaSnapshot(MODELES, releveOptions(sonde))
    expect(releve.models.map((m) => [m.status, m.windows[0]?.remainingPercent])).toEqual([
      ['available', 40],
      ['available', 40]
    ])
    expect(sonde).not.toHaveBeenCalled()
  })

  it('un refus du service est levé, et son quota épuisé se voit quand même', async () => {
    const { services, quotas } = await charger()
    vi.stubGlobal('fetch', async () => reponse(429, { limite: 100, reste: 0 }))
    await expect(envoyer(services.adaptateursServicesHttp()[0])).rejects.toThrow(/HTTP 429/)
    const releve = await quotas.getModelQuotaSnapshot(MODELES, releveOptions(vi.fn<typeof fetch>()))
    expect(releve.models[0].windows[0]?.remainingPercent).toBe(0)
  })

  it('sans mesure, seul le service actif à clé est sondé : un jeton, une fois par demi-heure', async () => {
    const { quotas } = await charger()
    const sonde = vi.fn<typeof fetch>(async () => reponse(200))
    await quotas.getModelQuotaSnapshot(MODELES, releveOptions(sonde))
    expect(sonde).toHaveBeenCalledTimes(1)
    const [url, envoi] = sonde.mock.calls[0]
    expect(url).toBe('https://essai.invalid/v1/chat/completions')
    expect(new Headers(envoi?.headers).get('authorization')).toBe('Bearer cle-d-essai')
    expect(JSON.parse(String(envoi?.body))).toMatchObject({ model: 'petit', max_tokens: 1 })

    await quotas.sonderQuotasServicesHttp(sonde, NOW + 30 * 60_000 - 1)
    expect(sonde).toHaveBeenCalledTimes(1)
    await quotas.sonderQuotasServicesHttp(sonde, NOW + 30 * 60_000)
    expect(sonde).toHaveBeenCalledTimes(2)
  })

  it('une sonde en échec n’invente rien et laisse le relevé se faire', async () => {
    const { quotas } = await charger()
    const sonde = vi.fn<typeof fetch>(async () => {
      throw new Error('réseau absent')
    })
    const releve = await quotas.getModelQuotaSnapshot(MODELES, releveOptions(sonde))
    expect(sonde).toHaveBeenCalledTimes(1)
    expect(releve.models[0]).toMatchObject({
      status: 'unavailable',
      source: 'Quota non exposé',
      windows: []
    })
  })
})
