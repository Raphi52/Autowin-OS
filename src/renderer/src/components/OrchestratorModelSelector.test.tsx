// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OrchestratorModelSelector } from './OrchestratorModelSelector'

/*
 * OUVRIR LE MENU, puis le chercher DANS LA PAGE.
 *
 * Le menu est passe en fenetre flottante (portail vers `document.body`) et n'est monte qu'APRES
 * l'evenement `toggle`, qui mesure sa position. Poser `details.open = true` ne suffit donc plus :
 * sans l'evenement, rien n'est rendu ; et chercher dans l'hote ne trouve rien, le menu n'y est
 * plus. Ces trois tests interrogeaient l'ancien montage.
 */
async function ouvrirMenu(racine: HTMLElement): Promise<HTMLElement> {
  const details = racine.querySelector('details') as HTMLDetailsElement
  await act(async () => {
    details.open = true
    details.dispatchEvent(new Event('toggle'))
  })
  return document.body
}

describe('OrchestratorModelSelector', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    host?.remove()
    root = null
    host = null
  })

  it('ferme le menu et sa matrice au pointerdown extérieur', async () => {
    host = document.createElement('div')
    const outside = document.createElement('button')
    outside.textContent = 'Chat'
    document.body.append(host, outside)
    root = createRoot(host)

    await act(async () => {
      root?.render(
        createElement(OrchestratorModelSelector, {
          busy: false,
          catalogLoaded: true,
          models: [
            {
              id: 'codex:gpt',
              provider: 'codex',
              model: 'gpt',
              label: 'GPT',
              reasoningEfforts: ['medium', 'high'],
              defaultReasoningEffort: 'medium'
            }
          ],
          binding: { provider: 'codex', model: 'gpt', reasoningEffort: 'medium' },
          pending: false,
          error: null,
          onSelect: vi.fn()
        })
      )
    })

    const details = host.querySelector('details') as HTMLDetailsElement
    const page = await ouvrirMenu(host)
    expect(page.querySelector('.model-select-menu [data-testid="effort-matrix"]')).not.toBeNull()

    await act(async () => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })

    expect(details.open).toBe(false)
    outside.remove()
  })

  /**
   * Choisir un modèle par défaut sur un provider EXPIRÉ produit un échec au premier prompt : le
   * sélecteur ne recevait aucun statut, alors que Routage les avait déjà chargés.
   */
  it('affiche le statut du provider par option et refuse un provider expiré', async () => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const onSelect = vi.fn()

    await act(async () => {
      root?.render(
        createElement(OrchestratorModelSelector, {
          busy: false,
          catalogLoaded: true,
          models: [
            {
              id: 'codex:gpt',
              provider: 'codex',
              model: 'gpt',
              label: 'GPT',
              reasoningEfforts: [],
              defaultReasoningEffort: 'none'
            }
          ],
          statuses: [{ provider: 'codex', status: 'expired' }],
          binding: null,
          pending: false,
          error: null,
          onSelect
        })
      )
    })

    const option = (await ouvrirMenu(host)).querySelector('[role="option"]') as HTMLButtonElement
    expect(option.textContent).toContain('Expiré')
    expect(option.getAttribute('aria-disabled')).toBe('true')
    await act(async () => option.click())
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('un provider authentifié reste sélectionnable', async () => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const onSelect = vi.fn()

    await act(async () => {
      root?.render(
        createElement(OrchestratorModelSelector, {
          busy: false,
          catalogLoaded: true,
          models: [
            {
              id: 'codex:gpt',
              provider: 'codex',
              model: 'gpt',
              label: 'GPT',
              reasoningEfforts: [],
              defaultReasoningEffort: 'none'
            }
          ],
          statuses: [{ provider: 'codex', status: 'authenticated' }],
          binding: null,
          pending: false,
          error: null,
          onSelect
        })
      )
    })

    const option = (await ouvrirMenu(host)).querySelector('[role="option"]') as HTMLButtonElement
    expect(option.getAttribute('aria-disabled')).not.toBe('true')
    await act(async () => option.click())
    expect(onSelect).toHaveBeenCalled()
  })
})

/*
 * LES COMPTES SUIVENT L'ONGLET OUVERT (capture de l'utilisateur, 2026-12-13) : onglet Gemini
 * ouvert, la pop-up montrait ses deux comptes CLAUDE. Entrée qui ferait échouer ces tests si la
 * correction était fausse : modèles Claude ET Gemini, comptes Claude fournis, onglet Gemini cliqué.
 * Le compte Gemini, lui, vaut pour toute l'application : la pop-up le lit et le bascule par le
 * preload, et ne parle pas de « cette conversation ».
 */
describe('OrchestratorModelSelector — comptes de l’onglet ouvert', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    host?.remove()
    root = null
    host = null
    Reflect.deleteProperty(window, 'api')
  })

  const modeles = [
    {
      id: 'claude:opus',
      provider: 'claude',
      model: 'opus',
      label: 'Opus',
      reasoningEfforts: ['medium', 'high'],
      defaultReasoningEffort: 'medium'
    },
    {
      id: 'codex:terra',
      provider: 'codex',
      model: 'terra',
      label: 'GPT Terra',
      reasoningEfforts: ['medium', 'high'],
      defaultReasoningEffort: 'medium'
    },
    { id: 'agy:hydrogen', provider: 'agy', model: 'hydrogen', label: 'Gemini Hydrogen' }
  ]
  const comptesClaude = {
    accounts: [
      { id: 'default', displayName: 'Compte Claude principal', tier: 'max' },
      { id: 'compte-2', displayName: 'Compte Claude 2' }
    ],
    selectedId: undefined,
    activeId: 'default',
    busy: false,
    error: null,
    onSelect: () => {}
  }
  const chargeChatgpt = (actif: string) => ({
    activeId: actif,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@exemple.fr',
        tier: 'plus',
        email: 'perso@exemple.fr',
        active: actif === 'default'
      },
      {
        id: 'compte-2',
        displayName: 'pro@exemple.fr',
        tier: 'pro',
        email: 'pro@exemple.fr',
        active: actif === 'compte-2'
      }
    ]
  })
  const chargeGemini = (actif: string, addPending = false) => ({
    activeId: actif,
    addPending,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@exemple.fr',
        tier: 'gratuit',
        email: 'perso@exemple.fr',
        active: actif === 'default'
      },
      {
        id: 'agy-2',
        displayName: 'pro@exemple.fr',
        tier: 'payant',
        email: 'pro@exemple.fr',
        active: actif === 'agy-2'
      }
    ]
  })

  const poserApi = (surcharges: Record<string, unknown> = {}) => {
    const ecouteurs: Array<(e: { type: string; scope?: string }) => void> = []
    const api = {
      codexAccounts: vi.fn(async () => chargeChatgpt('default')),
      codexAccountSwitch: vi.fn(async (id: string) => chargeChatgpt(id)),
      codexAccountAdd: vi.fn(async () => chargeChatgpt('compte-2')),
      agyAccounts: vi.fn(async () => chargeGemini('default')),
      agyAccountSwitch: vi.fn(async (id: string) => chargeGemini(id)),
      agyAccountAdd: vi.fn(async () => chargeGemini('default', true)),
      onAppEvent: vi.fn((cb: (e: { type: string; scope?: string }) => void) => {
        ecouteurs.push(cb)
        return () => ecouteurs.splice(ecouteurs.indexOf(cb), 1)
      }),
      ...surcharges
    }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    return { api, ecouteurs }
  }

  const monter = async (
    options: { comptesGemini?: boolean; models?: typeof modeles } = {}
  ): Promise<HTMLElement> => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(
        createElement(OrchestratorModelSelector, {
          busy: false,
          catalogLoaded: true,
          models: options.models ?? modeles,
          binding: { provider: 'claude', model: 'opus', reasoningEffort: 'medium' },
          pending: false,
          error: null,
          onSelect: () => {},
          comptes: comptesClaude,
          comptesGemini: options.comptesGemini ?? true
        })
      )
    })
    return ouvrirMenu(host)
  }

  const ouvrirOngletChatgpt = async (page: HTMLElement): Promise<void> => {
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="effort-matrix-onglet-codex"]')?.click()
    })
  }
  const ouvrirOngletGemini = async (page: HTMLElement): Promise<void> => {
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="effort-matrix-onglet-agy"]')?.click()
    })
  }

  it('onglet Claude : les comptes Claude, inchangés, et aucun compte Gemini', async () => {
    const { api } = poserApi()
    const page = await monter()
    expect(
      page
        .querySelector('[data-testid="effort-matrix-onglet-claude"]')
        ?.getAttribute('aria-selected')
    ).toBe('true')
    expect(page.querySelector('[data-testid="conv-claude-accounts"]')).not.toBeNull()
    expect(page.querySelector('[data-testid="conv-claude-account-default"]')?.textContent).toBe(
      'Compte Claude principalmax'
    )
    expect(page.querySelector('[data-testid="conv-gemini-accounts"]')).toBeNull()
    expect(api.agyAccounts).not.toHaveBeenCalled()
  })

  it('onglet Gemini : les comptes Gemini, plus aucun compte Claude', async () => {
    poserApi()
    const page = await monter()
    await ouvrirOngletGemini(page)

    expect(page.querySelector('[data-testid="conv-claude-accounts"]')).toBeNull()
    const bloc = page.querySelector('[data-testid="conv-gemini-accounts"]')
    expect(bloc).not.toBeNull()
    const actif = page.querySelector<HTMLButtonElement>(
      '[data-testid="conv-gemini-account-default"]'
    )
    const autre = page.querySelector<HTMLButtonElement>('[data-testid="conv-gemini-account-agy-2"]')
    expect(actif?.classList.contains('router-account-chip')).toBe(true)
    expect(actif?.classList.contains('is-active')).toBe(true)
    expect(actif?.getAttribute('aria-pressed')).toBe('true')
    expect(autre?.getAttribute('aria-pressed')).toBe('false')
    expect(autre?.querySelector('em.router-account-tier')?.textContent).toBe('payant')
    expect(page.querySelector('[data-testid="conv-gemini-account-add"]')?.textContent).toBe(
      '+ Ajouter un compte'
    )
    // Un seul compte Gemini pour toute l'app : ni le titre ni l'aide ne parlent de « cette conversation ».
    expect(bloc?.textContent).not.toContain('cette conversation')
    expect(bloc?.textContent).toContain('toute l’application')
  })

  it('pendant la lecture des comptes Gemini (agy models, ~2 s), le bloc le dit', async () => {
    let rendre: (valeur: ReturnType<typeof chargeGemini>) => void = () => {}
    poserApi({
      agyAccounts: vi.fn(
        () => new Promise<ReturnType<typeof chargeGemini>>((resolve) => (rendre = resolve))
      )
    })
    const page = await monter()
    await ouvrirOngletGemini(page)

    const lecture = page.querySelector('[data-testid="conv-gemini-accounts-lecture"]')
    expect(lecture?.textContent).toContain('Lecture des comptes Gemini…')
    await act(async () => rendre(chargeGemini('default')))
    expect(page.querySelector('[data-testid="conv-gemini-accounts-lecture"]')).toBeNull()
    expect(page.querySelector('[data-testid="conv-gemini-account-default"]')).not.toBeNull()
  })

  it('bascule : un clic sur un compte Gemini le rend actif et relit les quotas', async () => {
    const { api } = poserApi()
    const quotas = vi.fn()
    window.addEventListener('autowin:quotas-stale', quotas)
    const page = await monter()
    await ouvrirOngletGemini(page)

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="conv-gemini-account-agy-2"]')?.click()
    })
    window.removeEventListener('autowin:quotas-stale', quotas)

    expect(api.agyAccountSwitch).toHaveBeenCalledWith('agy-2')
    expect(
      page.querySelector('[data-testid="conv-gemini-account-agy-2"]')?.getAttribute('aria-pressed')
    ).toBe('true')
    expect(quotas).toHaveBeenCalled()
    expect(page.querySelector('[data-testid="conv-gemini-account-error"]')).toBeNull()
  })

  it('refus pendant un tour Gemini : le message du processus principal s’affiche en clair', async () => {
    const refus =
      'Changement de compte Gemini refusé : Gemini (agy) travaille encore (1 processus : agy acp --stdio). ' +
      'Réessaie quand le tour Gemini en cours est fini.'
    poserApi({
      agyAccountSwitch: vi.fn(async () => {
        throw new Error(`Error invoking remote method 'os:agyAccounts:switch': Error: ${refus}`)
      })
    })
    const page = await monter()
    await ouvrirOngletGemini(page)

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="conv-gemini-account-agy-2"]')?.click()
    })

    const erreur = page.querySelector('[data-testid="conv-gemini-account-error"]')
    expect(erreur?.getAttribute('role')).toBe('alert')
    expect(erreur?.textContent).toBe(refus)
    // Le compte actif n'a pas changé.
    expect(
      page
        .querySelector('[data-testid="conv-gemini-account-default"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
  })

  it('ajout : « + Ajouter un compte » ouvre la connexion, puis dit qu’elle est en cours', async () => {
    const { api } = poserApi()
    const page = await monter()
    await ouvrirOngletGemini(page)

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="conv-gemini-account-add"]')?.click()
    })

    expect(api.agyAccountAdd).toHaveBeenCalledTimes(1)
    expect(page.querySelector('[data-testid="conv-gemini-account-add"]')?.textContent).toBe(
      'Connexion en cours…'
    )
  })

  it('un changement signalé par le processus principal relit la liste des comptes Gemini', async () => {
    const { api, ecouteurs } = poserApi()
    const page = await monter()
    await ouvrirOngletGemini(page)
    api.agyAccounts.mockResolvedValueOnce(chargeGemini('agy-2'))

    await act(async () => {
      for (const ecouteur of [...ecouteurs]) ecouteur({ type: 'refresh', scope: 'agyAccounts' })
    })

    expect(
      page.querySelector('[data-testid="conv-gemini-account-agy-2"]')?.getAttribute('aria-pressed')
    ).toBe('true')
  })

  it('après la bascule, le catalogue rechargé montre les modèles du compte payant sous l’onglet Gemini', async () => {
    poserApi()
    const page = await monter()
    await ouvrirOngletGemini(page)
    const payant = [
      ...modeles,
      { id: 'agy:neon', provider: 'agy', model: 'neon', label: 'Gemini Neon' }
    ]
    await act(async () => {
      root?.render(
        createElement(OrchestratorModelSelector, {
          busy: false,
          catalogLoaded: true,
          models: payant,
          binding: { provider: 'claude', model: 'opus', reasoningEffort: 'medium' },
          pending: false,
          error: null,
          onSelect: () => {},
          comptes: comptesClaude,
          comptesGemini: true
        })
      )
    })

    expect(
      page.querySelector('[data-testid="effort-matrix-onglet-agy"]')?.getAttribute('aria-selected')
    ).toBe('true')
    expect(page.querySelector('[data-row="agy:neon"]')).not.toBeNull()
    expect(page.querySelector('[data-testid="conv-gemini-accounts"]')).not.toBeNull()
  })

  it('rouvrir la pop-up revient à l’onglet du modèle en cours, comme avant', async () => {
    poserApi()
    const page = await monter()
    await ouvrirOngletGemini(page)
    const details = host?.querySelector('details') as HTMLDetailsElement
    await act(async () => {
      details.open = false
      details.dispatchEvent(new Event('toggle'))
    })
    await ouvrirMenu(host as HTMLElement)

    expect(
      page
        .querySelector('[data-testid="effort-matrix-onglet-claude"]')
        ?.getAttribute('aria-selected')
    ).toBe('true')
    expect(page.querySelector('[data-testid="conv-claude-accounts"]')).not.toBeNull()
  })

  it('sans comptesGemini (fil d’un collègue, Routage) : onglet Gemini sans aucun compte', async () => {
    const { api } = poserApi()
    const page = await monter({ comptesGemini: false })
    await ouvrirOngletGemini(page)

    expect(page.querySelector('[data-testid="conv-claude-accounts"]')).toBeNull()
    expect(page.querySelector('[data-testid="conv-gemini-accounts"]')).toBeNull()
    expect(api.agyAccounts).not.toHaveBeenCalled()
  })

  it('onglet ChatGPT : les comptes ChatGPT, bascule active et relecture des quotas', async () => {
    const { api } = poserApi()
    const quotas = vi.fn()
    window.addEventListener('autowin:quotas-stale', quotas)
    const page = await monter()
    await ouvrirOngletChatgpt(page)

    expect(page.querySelector('[data-testid="conv-claude-accounts"]')).toBeNull()
    expect(page.querySelector('[data-testid="conv-gemini-accounts"]')).toBeNull()
    expect(page.querySelector('[data-testid="conv-chatgpt-accounts"]')).not.toBeNull()
    expect(
      page
        .querySelector('[data-testid="conv-chatgpt-account-default"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
    expect(
      page.querySelector('[data-testid="conv-chatgpt-account-compte-2"] em.router-account-tier')
        ?.textContent
    ).toBe('pro')

    await act(async () => {
      page
        .querySelector<HTMLButtonElement>('[data-testid="conv-chatgpt-account-compte-2"]')
        ?.click()
    })
    window.removeEventListener('autowin:quotas-stale', quotas)

    expect(api.codexAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(
      page
        .querySelector('[data-testid="conv-chatgpt-account-compte-2"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
    expect(quotas).toHaveBeenCalled()
  })

  it('sans comptesGemini (fil d’un collègue, Routage) : onglet ChatGPT sans aucun compte', async () => {
    const { api } = poserApi()
    const page = await monter({ comptesGemini: false })
    await ouvrirOngletChatgpt(page)

    expect(page.querySelector('[data-testid="conv-chatgpt-accounts"]')).toBeNull()
    expect(api.codexAccounts).not.toHaveBeenCalled()
  })
})
