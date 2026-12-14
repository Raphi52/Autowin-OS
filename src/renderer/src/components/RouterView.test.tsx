// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appliquerLangue } from '../langue'
import * as selecteur from './OrchestratorModelSelector'
import { RouterView } from './RouterView'

// Les props REÇUES sont observées : le sélecteur de modèle par défaut ignorait les statuts
// providers que cette vue avait déjà chargés, donc rien n'empêchait de choisir un provider expiré.
const renduSelecteur = vi.spyOn(selecteur, 'OrchestratorModelSelector')

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const flush = (): Promise<void> =>
  act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

describe('RouterView — erreurs provider locales', () => {
  it('affiche chaque erreur d’auth dans sa section sans empiéter sur Modèle par défaut', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () =>
          ['claude', 'codex', 'kimi'].map((provider) => ({
            provider,
            status: 'absent',
            testable: true
          })),
        roles: async () => ({}),
        providerTest: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const defaultModel = container.querySelector<HTMLElement>('.router-default')!
    expect(defaultModel.textContent).not.toMatch(/introuvable|authentifier|reconnecter/i)

    for (const provider of ['claude', 'codex', 'kimi']) {
      const section = container.querySelector<HTMLElement>(`[data-provider="${provider}"]`)!
      expect(section.textContent).toMatch(/introuvable|authentifier|reconnecter/i)
    }
    expect(container.querySelector('[data-provider="kimi"]')?.textContent).toContain(
      'installer/authentifier Kimi'
    )
    // Le message Codex dit ce que fait le bouton (installer s'il manque, puis connecter), au lieu
    // d'une commande npm à recopier à la main. La ligne Kimi ci-dessus reste à l'identique : elle
    // attrape une correction élargie aux autres providers.
    expect(container.querySelector('[data-provider="codex"]')?.textContent).toContain(
      '« Se reconnecter » l’installe s’il manque'
    )
  })

  it('garde Kimi visible en standby sans test ni reconnexion automatique', async () => {
    const setProviderMode = vi.fn(async () => ({ mode: 'active' }))
    const providerTest = vi.fn()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [
          {
            id: 'kimi/kimi-code/kimi-for-coding',
            provider: 'kimi',
            model: 'kimi-for-coding',
            label: 'Kimi for Coding',
            reasoningEfforts: []
          }
        ],
        providerStatus: async () => [{ provider: 'kimi', status: 'standby', testable: false }],
        roles: async () => ({}),
        providerTest,
        providerLogin: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setProviderMode,
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const kimi = container.querySelector<HTMLElement>('[data-provider="kimi"]')!
    // Le MODÈLE n'est plus listé, et c'est voulu : depuis le 2026-08-06 les listes de modèles
    // partagent la définition de « Modèles & topologie » (`libraryModels`), qui ne retient que les
    // modèles découverts dynamiquement. Les modèles kimi/gemini sont des constantes statiques, ils
    // n'y entrent pas. Arbitrage explicite de l'utilisateur, pris en connaissance de cette perte.
    expect(kimi.textContent).toContain('Aucun modèle listé')
    expect(kimi.textContent).not.toContain('Kimi for Coding')
    // Ce que ce test protège VRAIMENT et qui n'a pas bougé : la carte du provider et son état
    // d'authentification restent visibles même sans modèle listé — sinon Routage perdrait l'écran
    // qui sert précisément à voir cet état.
    expect(kimi.textContent).toContain('En standby')
    expect(kimi.textContent).not.toContain('Tester')
    expect(kimi.textContent).not.toContain('Se reconnecter')
    expect(providerTest).not.toHaveBeenCalled()

    const reactivate = Array.from(kimi.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Réactiver')
    )
    await act(async () => reactivate?.click())
    expect(setProviderMode).toHaveBeenCalledWith('kimi', 'active')
  })

  it('présente un probe persisté comme un dernier test daté, pas comme un état courant', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [
          {
            provider: 'claude',
            status: 'authenticated',
            testable: true,
            lastCheckedAt: Date.UTC(2026, 6, 23, 12, 0, 0)
          }
        ],
        roles: async () => ({}),
        setRole: vi.fn(),
        providerTest: vi.fn(),
        providerLogin: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setProviderMode: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    expect(container.querySelector('.router-badge')?.textContent).toBe('Dernier test : Authentifié')
    expect(container.querySelector('[data-provider="claude"]')?.textContent).toContain('Tester')
  })

  it('recharge le catalogue quand Agent Studio redevient actif', async () => {
    let models = [
      {
        id: 'claude:sonnet',
        provider: 'claude',
        model: 'claude-sonnet',
        label: 'Claude Sonnet'
      }
    ]
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: vi.fn(async () => models),
        providerStatus: async () => [],
        roles: async () => ({}),
        providerTest: vi.fn(),
        providerLogin: vi.fn(),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()
    expect(container.querySelector('[data-provider="claude"]')).not.toBeNull()

    models = [
      {
        id: 'ollama:qwen',
        provider: 'ollama',
        model: 'qwen',
        label: 'Qwen local'
      }
    ]
    await act(async () => root.render(createElement(RouterView, { active: false })))
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    expect(container.querySelector('[data-provider="claude"]')).toBeNull()
    expect(container.querySelector('[data-provider="ollama"]')).not.toBeNull()
  })

  it('distingue une panne de chargement d’un catalogue vide et offre Réessayer', async () => {
    let fail = true
    const models = vi.fn(async () => {
      if (fail) throw new Error('IPC indisponible')
      return [{ id: 'claude:sonnet', provider: 'claude', model: 'claude-sonnet', label: 'Claude' }]
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models,
        providerStatus: async () => {
          if (fail) throw new Error('IPC indisponible')
          return []
        },
        roles: async () => ({}),
        providerTest: vi.fn(),
        providerLogin: vi.fn(),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    const error = container.querySelector('[data-testid="router-catalog-error"]')
    expect(error).not.toBeNull()
    expect(error?.getAttribute('role')).toBe('alert')
    expect(error?.textContent).toContain('IPC indisponible')
    expect(container.textContent).not.toContain('Aucun provider détecté.')

    fail = false
    const retry = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Réessayer')
    )!
    await act(async () => retry.click())
    await flush()

    expect(container.querySelector('[data-testid="router-catalog-error"]')).toBeNull()
    expect(container.querySelector('[data-provider="claude"]')).not.toBeNull()
  })

  it('affiche l’échec du test de provider sans jamais le dire authentifié', async () => {
    // Défaut : `catch {}` muet — le bouton « Tester » semblait sans effet.
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [{ provider: 'claude', status: 'absent', testable: true }],
        roles: async () => ({}),
        providerTest: vi.fn(async () => {
          throw new Error('probe refusé')
        }),
        providerLogin: vi.fn(),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    const claude = container.querySelector<HTMLElement>('[data-provider="claude"]')!
    const tester = Array.from(claude.querySelectorAll('button')).find(
      (b) => b.textContent === 'Tester'
    )!
    await act(async () => tester.click())
    await flush()

    const alerte = claude.querySelector('[data-testid="router-provider-error-claude"]')
    expect(alerte).not.toBeNull()
    expect(alerte?.getAttribute('role')).toBe('alert')
    expect(alerte?.textContent).toContain('probe refusé')
    expect(claude.getAttribute('data-status')).not.toBe('authenticated')
    expect(claude.textContent).not.toContain('Authentifié')
  })

  it('affiche l’échec du changement de mode au lieu d’un rejet non géré', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [{ provider: 'claude', status: 'absent', testable: true }],
        roles: async () => ({}),
        providerTest: vi.fn(),
        providerLogin: vi.fn(),
        setProviderMode: vi.fn(async () => {
          throw new Error('mode non enregistrable')
        }),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    const claude = container.querySelector<HTMLElement>('[data-provider="claude"]')!
    const standby = claude.querySelector<HTMLButtonElement>('.router-standby')!
    await act(async () => standby.click())
    await flush()

    const alerte = claude.querySelector('[data-testid="router-provider-error-claude"]')
    expect(alerte?.getAttribute('role')).toBe('alert')
    expect(alerte?.textContent).toContain('mode non enregistrable')
    expect(standby.disabled).toBe(false)
  })

  it('affiche l’échec du lancement de reconnexion sans annoncer « login lancé »', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [{ provider: 'claude', status: 'absent', testable: true }],
        roles: async () => ({}),
        providerTest: vi.fn(),
        providerLogin: vi.fn(async () => {
          throw new Error('spawn impossible')
        }),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    const claude = container.querySelector<HTMLElement>('[data-provider="claude"]')!
    await act(async () => claude.querySelector<HTMLButtonElement>('.router-reconnect')!.click())
    await flush()

    const alerte = claude.querySelector('[data-testid="router-provider-error-claude"]')
    expect(alerte?.getAttribute('role')).toBe('alert')
    expect(alerte?.textContent).toContain('spawn impossible')
    expect(claude.textContent).not.toContain('Login lancé')
  })

  it('login lancé sur un provider « Non connecté » : « Tester » apparaît, comme le dit le message', async () => {
    // Défaut : le message disait « clique « Tester » » alors que le statut absent cachait ce bouton,
    // donc la connexion finie n'avait aucun moyen d'être constatée.
    const providerTest = vi.fn(async () => ({ provider: 'agy', status: 'authenticated' }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [{ provider: 'agy', status: 'absent', testable: false }],
        roles: async () => ({}),
        providerTest,
        providerLogin: vi.fn(async () => undefined),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    const gemini = container.querySelector<HTMLElement>('[data-provider="agy"]')!
    const boutonTester = (): HTMLButtonElement | undefined =>
      Array.from(gemini.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent === 'Tester'
      )
    expect(boutonTester()).toBeUndefined()

    await act(async () => gemini.querySelector<HTMLButtonElement>('.router-reconnect')!.click())
    await flush()
    expect(gemini.textContent).toContain('Login lancé')
    await act(async () => boutonTester()!.click())
    await flush()
    expect(providerTest).toHaveBeenCalledWith('agy')
    expect(gemini.getAttribute('data-status')).toBe('authenticated')
  })

  it('annonce le chargement du catalogue au lieu d’un écran blanc', async () => {
    // Défaut : `loaded === false` ne rendait RIEN — indiscernable d'un catalogue vide.
    const attente = deferred<unknown[]>()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: () => attente.promise,
        providerStatus: async () => [],
        roles: async () => ({}),
        providerTest: vi.fn(),
        providerLogin: vi.fn(),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    const chargement = container.querySelector('[data-testid="router-loading"]')
    expect(chargement).not.toBeNull()
    expect(chargement?.getAttribute('aria-busy')).toBe('true')

    await act(async () => attente.resolve([]))
    await flush()
    expect(container.querySelector('[data-testid="router-loading"]')).toBeNull()
    expect(container.textContent).toContain('Aucun provider détecté.')
  })

  it('ignore une ancienne réponse de catalogue qui termine après la plus récente', async () => {
    type Model = { id: string; provider: string; model: string; label: string }
    let appEvent: ((event: { type: string; scope?: string }) => void) | undefined
    const stale = deferred<Model[]>()
    const fresh = deferred<Model[]>()
    const models = vi
      .fn<() => Promise<Model[]>>()
      .mockResolvedValueOnce([
        { id: 'claude:sonnet', provider: 'claude', model: 'claude-sonnet', label: 'Claude' }
      ])
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models,
        providerStatus: async () => [],
        roles: async () => ({}),
        providerTest: vi.fn(),
        providerLogin: vi.fn(),
        setProviderMode: vi.fn(),
        onAppEvent: vi.fn((listener) => {
          appEvent = listener
          return () => undefined
        }),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, { active: true })))
    await flush()

    act(() => appEvent?.({ type: 'refresh', scope: 'roles' }))
    act(() => appEvent?.({ type: 'refresh', scope: 'roles' }))
    await act(async () =>
      fresh.resolve([{ id: 'ollama:qwen', provider: 'ollama', model: 'qwen', label: 'Qwen local' }])
    )
    await act(async () =>
      stale.resolve([
        { id: 'claude:sonnet', provider: 'claude', model: 'claude-sonnet', label: 'Claude' }
      ])
    )
    await flush()

    expect(container.querySelector('[data-provider="claude"]')).toBeNull()
    expect(container.querySelector('[data-provider="ollama"]')).not.toBeNull()
  })
})

describe('RouterView — vitesse par fournisseur, de l’écran au pont Electron', () => {
  const invoke = vi.fn<(canal: string, ...args: unknown[]) => Promise<unknown>>()
  let api: typeof window.api

  beforeAll(async () => {
    // On ne remplace que les réponses du processus principal. Le vrai pont doit transmettre
    // le fournisseur et le booléen dans cet ordre, y compris au retour à Standard.
    vi.doMock('electron', () => ({
      contextBridge: {
        exposeInMainWorld: (nom: string, valeur: typeof window.api) => {
          if (nom === 'api') api = valeur
        }
      },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() }
    }))
    const electron = process as { contextIsolated?: boolean }
    const avant = electron.contextIsolated
    electron.contextIsolated = true
    try {
      await import('../../../preload/index')
    } finally {
      electron.contextIsolated = avant
    }
  })

  afterAll(() => vi.doUnmock('electron'))
  afterEach(() => act(() => appliquerLangue('fr')))

  const carte = (id: string): HTMLElement => container.querySelector(`[data-provider="${id}"]`)!
  const vitesse = (id: string): HTMLElement | null => carte(id).querySelector('.router-speed')
  const choix = (id: string, nom: string): HTMLButtonElement => {
    const bouton = Array.from(carte(id).querySelectorAll('button')).find(
      (b) => b.textContent === nom
    )
    expect(bouton, `${id} · ${nom}`).toBeDefined()
    return bouton!
  }
  const clic = (id: string, nom: string): Promise<void> => act(async () => choix(id, nom).click())
  const ouvrir = async (): Promise<void> => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView)))
  }

  async function monter({ compatible = true, fastMode = false, sansStatut = false } = {}) {
    const cible = { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'high' }
    const modeles = [
      { ...cible, label: 'GPT-6.3 Astra', supportsFast: compatible, reasoningEfforts: ['high'] },
      { provider: 'codex', model: 'autre', label: 'Autre', supportsFast: false },
      { provider: 'claude', model: 'opus', label: 'Claude Opus 5.5', supportsFast: true },
      { provider: 'agy', model: 'gemini', supportsFast: false },
      { provider: 'grok', model: 'grok' },
      { provider: 'agy', model: 'inconnu', supportsFast: 'true' }
    ].map((m) => ({ ...m, id: m.provider + ':' + m.model, dynamicallyLoaded: m.model !== 'opus' }))
    const etats = [
      { provider: 'codex', status: 'authenticated', testable: true, fastMode },
      { provider: 'claude', status: 'standby', testable: true, fastMode: false }
    ]
    const lire = vi.fn(async () => structuredClone(etats))
    if (sansStatut) lire.mockResolvedValueOnce([etats[1]])
    const ecrire = vi.fn(async (provider: string, fast: boolean) => {
      const etat = etats.find((e) => e.provider === provider)!
      etat.fastMode = fast
      return { mode: etat.status === 'standby' ? 'standby' : 'active', fastMode: fast || undefined }
    })
    invoke.mockReset().mockImplementation(async (canal, provider, valeur) => {
      switch (canal) {
        case 'os:models:list':
          return modeles
        case 'os:providerStatus':
          return lire()
        case 'os:roles':
          return { orchestrator: cible }
        case 'os:petitesTaches':
          return { reglage: null, effectif: cible }
        case 'os:claudeAccounts:list':
          return { accounts: [] }
        case 'os:codexAccounts:list':
          return { activeId: 'default', accounts: [] }
        case 'os:providerFastMode:set':
          return ecrire(provider as string, valeur as boolean)
        case 'os:providerTest':
          return { provider, status: 'authenticated' }
        case 'os:providerMode:set':
          etats.find((e) => e.provider === provider)!.status =
            valeur === 'standby' ? 'standby' : 'authenticated'
          return { mode: valeur }
        default:
          throw new Error('Canal inattendu ' + canal)
      }
    })
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    await ouvrir()
    return { lire, ecrire, etats }
  }

  it('annonce avant le clic la portée, la disponibilité, les modèles et le coût propre à chacun', async () => {
    const { ecrire } = await monter()
    const groupe = vitesse('codex')
    expect(groupe?.getAttribute('role')).toBe('group')
    expect(groupe?.getAttribute('aria-label')).toContain('ChatGPT')
    const aide = document.getElementById(choix('codex', 'Fast').getAttribute('aria-describedby')!)!
    expect(aide.textContent).toContain('tous les fils et agents')
    expect(aide.textContent).toContain('prochain appel')
    expect(aide.textContent).toContain('GPT-6.3 Astra')
    expect(aide.textContent).not.toContain('Autre')
    expect(aide.textContent).toContain('quota')
    expect(aide.textContent).toContain('disponibilité')
    expect(vitesse('claude')?.textContent).toContain('crédits payants hors abonnement')
    expect(vitesse('claude')?.textContent).toContain('Opus 5.5')
    expect(vitesse('agy')).toBeNull()
    expect(vitesse('grok')).toBeNull()
    expect(choix('codex', 'Standard').getAttribute('aria-pressed')).toBe('true')
    expect(ecrire).not.toHaveBeenCalled()
    act(() => appliquerLangue('en'))
    expect(vitesse('codex')?.textContent).toContain('all threads and agents')
    expect(vitesse('codex')?.textContent).toContain('allowance')
    expect(vitesse('claude')?.textContent).toContain('paid credits')
  })

  it('relit et retrouve le choix après réouverture, sans changer l’effort, le modèle ou la veille', async () => {
    const { lire, ecrire } = await monter()
    const modele = (): string | null =>
      container.querySelector('#chat-orchestrator-model summary')!.textContent
    const avant = modele()
    expect(avant).toContain('Astra')
    expect(avant).toContain('Élevé')
    await clic('codex', 'Fast')
    expect(invoke).toHaveBeenCalledWith('os:providerFastMode:set', 'codex', true)
    expect(lire).toHaveBeenCalledTimes(2)
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('true')
    expect(choix('claude', 'Standard').getAttribute('aria-pressed')).toBe('true')
    expect(modele()).toBe(avant)
    act(() => root.unmount())
    container.remove()
    await ouvrir()
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('true')
    await clic('claude', 'Fast')
    expect(carte('claude').dataset.status).toBe('standby')
    expect(choix('claude', 'Fast').getAttribute('aria-pressed')).toBe('true')
    await clic('codex', 'Standard')
    expect(invoke).toHaveBeenCalledWith('os:providerFastMode:set', 'codex', false)
    expect(choix('codex', 'Standard').getAttribute('aria-pressed')).toBe('true')
    expect(carte('codex').querySelector('[role="alert"]')).toBeNull()
    expect(invoke.mock.calls.map(([canal]) => canal)).not.toContain('os:providerMode:set')
    expect(invoke.mock.calls.map(([canal]) => canal)).not.toContain('os:setRole')
    await clic('claude', 'Réactiver')
    await clic('claude', 'Tester')
    expect(invoke).toHaveBeenCalledWith('os:providerMode:set', 'claude', 'active')
    expect(invoke).toHaveBeenCalledWith('os:providerTest', 'claude')
    expect(choix('claude', 'Fast').getAttribute('aria-pressed')).toBe('true')
    expect(ecrire).toHaveBeenCalledTimes(3)
  })

  it('adopte le statut relu si seul le catalogue connaissait ce fournisseur à l’ouverture', async () => {
    await monter({ sansStatut: true })
    expect(carte('codex').dataset.status).toBe('unknown')
    expect(choix('codex', 'Standard').getAttribute('aria-pressed')).toBe('true')
    await clic('codex', 'Fast')
    expect(carte('codex').dataset.status).toBe('authenticated')
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('true')
  })

  it('conserve aussi le résultat de Tester pour un fournisseur visible sans statut initial', async () => {
    const { ecrire } = await monter({ sansStatut: true })
    await clic('codex', 'Tester')
    expect(carte('codex').dataset.status).toBe('authenticated')
    expect(choix('codex', 'Standard').getAttribute('aria-pressed')).toBe('true')
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('sans modèle compatible, ne permet que le retour à Standard si Fast était mémorisé', async () => {
    const { ecrire } = await monter({ compatible: false, fastMode: true })
    expect(vitesse('codex')?.textContent).toContain('Aucun modèle compatible')
    expect(choix('codex', 'Fast').disabled).toBe(true)
    await clic('codex', 'Fast')
    expect(ecrire).not.toHaveBeenCalled()
    await clic('codex', 'Standard')
    expect(ecrire).toHaveBeenCalledWith('codex', false)
    expect(vitesse('codex')).toBeNull()
  })

  it('attend la fin de l’écriture, refuse un double clic et montre le rejet sur le bon fournisseur', async () => {
    const { ecrire } = await monter()
    const attente = deferred<void>()
    ecrire.mockImplementationOnce(async () => {
      await attente.promise
      throw new Error('écriture refusée')
    })
    await clic('codex', 'Fast')
    expect(vitesse('codex')?.getAttribute('aria-busy')).toBe('true')
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('false')
    await clic('codex', 'Fast')
    expect(ecrire).toHaveBeenCalledTimes(1)
    await act(async () => attente.resolve())
    expect(carte('codex').querySelector('[role="alert"]')?.textContent).toContain(
      'écriture refusée'
    )
    expect(carte('claude').querySelector('[role="alert"]')).toBeNull()
    expect(choix('codex', 'Standard').getAttribute('aria-pressed')).toBe('true')
    await clic('codex', 'Fast')
    expect(carte('codex').querySelector('[role="alert"]')).toBeNull()
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('true')
  })

  it('ne confirme pas Fast si la réponse ou la relecture le contredit ou échoue', async () => {
    const { ecrire, lire, etats } = await monter()
    ecrire.mockResolvedValueOnce({ mode: 'active', fastMode: undefined })
    await clic('codex', 'Fast')
    expect(carte('codex').querySelector('[role="alert"]')?.textContent).toContain('non confirmée')
    lire.mockResolvedValueOnce([{ ...etats[0], fastMode: false }, etats[1]])
    await clic('codex', 'Fast')
    expect(carte('codex').querySelector('[role="alert"]')?.textContent).toContain('non confirmée')
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('false')
    lire.mockRejectedValueOnce(new Error('statut inaccessible'))
    await clic('codex', 'Fast')
    expect(carte('codex').querySelector('[role="alert"]')?.textContent).toContain(
      'statut inaccessible'
    )
    expect(choix('codex', 'Fast').getAttribute('aria-pressed')).toBe('false')
  })
})

describe('RouterView — le modèle par défaut connaît l’état des providers', () => {
  it('passe les statuts chargés au sélecteur de modèle par défaut', async () => {
    renduSelecteur.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [{ provider: 'codex', status: 'expired', testable: true }],
        roles: async () => ({}),
        providerTest: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn()
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const dernier = renduSelecteur.mock.lastCall![0]
    expect(dernier.statuses).toEqual([{ provider: 'codex', status: 'expired', testable: true }])
  })
})

describe('RouterView — modèle des petites tâches', () => {
  const effectif = { provider: 'claude', model: 'haiku', reasoningEffort: 'low' }

  async function monter(api: Record<string, unknown>): Promise<void> {
    renduSelecteur.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        models: async () => [],
        providerStatus: async () => [],
        roles: async () => ({}),
        providerTest: vi.fn(),
        onAppEvent: vi.fn(() => () => undefined),
        setRole: vi.fn(),
        ...api
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()
  }

  const selecteurDesPetitesTaches = (): Record<string, unknown> | undefined =>
    renduSelecteur.mock.calls.findLast(([props]) => props.binding === effectif)?.[0]

  it('non réglé : affiche la section, le modèle effectif et « Par défaut » (Haiku)', async () => {
    await monter({ petitesTaches: async () => ({ reglage: null, effectif }) })

    const section = container.querySelector('[data-testid="router-petites-taches"]')
    expect(section?.querySelector('h3')?.textContent).toBe('Modèle des petites tâches')
    const props = selecteurDesPetitesTaches()
    expect(props?.libelle).toBe('Par défaut')
    expect(props?.aide).toBe(
      'S’applique au prochain choix de workflow, aux deux lectures, au rangement du premier message et à l’arbitrage d’une dérive.'
    )
    expect(
      container.querySelector('[data-testid="router-petites-taches-defaut"]')?.textContent
    ).toBe('Non réglé : Opus par défaut, en effort low.')
    // Identifiants propres : le sélecteur du chat est sur la même page.
    expect(props?.idBase).toBe('router-petites-taches-modele')
    expect(container.querySelector('.router-petites-taches-reset')).toBeNull()
  })

  it('choisir un modèle l’enregistre avec son effort', async () => {
    const setPetitesTaches = vi.fn(async () => ({
      reglage: { provider: 'claude', model: 'claude-haiku-4-5', reasoningEffort: 'low' },
      effectif: { provider: 'claude', model: 'claude-haiku-4-5', reasoningEffort: 'low' }
    }))
    await monter({ petitesTaches: async () => ({ reglage: null, effectif }), setPetitesTaches })

    const onSelect = selecteurDesPetitesTaches()?.onSelect as (option: unknown) => void
    await act(async () =>
      onSelect({ provider: 'claude', model: 'claude-haiku-4-5', reasoningEffort: 'low' })
    )
    await flush()

    expect(setPetitesTaches).toHaveBeenCalledWith('claude', 'claude-haiku-4-5', 'low')
    expect(container.querySelector('.router-petites-taches-reset')).not.toBeNull()
    expect(renduSelecteur.mock.lastCall![0].libelle).toBe('Réglé')
  })

  it('« Revenir au défaut (Opus) » efface le réglage', async () => {
    const setPetitesTaches = vi.fn(async () => ({ reglage: null, effectif }))
    await monter({
      petitesTaches: async () => ({
        reglage: { provider: 'claude', model: 'claude-haiku-4-5' },
        effectif: { provider: 'claude', model: 'claude-haiku-4-5' }
      }),
      setPetitesTaches
    })

    const bouton = container.querySelector<HTMLButtonElement>('.router-petites-taches-reset')
    expect(bouton?.textContent).toBe('Revenir au défaut (Opus)')
    await act(async () => bouton?.click())
    await flush()

    expect(setPetitesTaches).toHaveBeenCalledWith(null)
  })

  it('preload sans ce canal (app plus ancienne) : section absente, aucun rejet', async () => {
    await monter({})
    expect(container.querySelector('[data-testid="router-petites-taches"]')).toBeNull()
  })
})
