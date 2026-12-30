// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MargeDuCompte } from '../../../shared/model-quotas'
import { traduireChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { traduireSettings } from '../textes-ecrans/settings'
import { ModelQuotaIndicator } from './ModelQuotaIndicator'

describe('indicateur de quotas modèles', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(() => {
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  it('affiche la marge agrégée puis les fournisseurs dans le popover', async () => {
    const modelQuotas = vi.fn(async () => ({
      observedAt: '2026-07-24T01:00:00.000Z',
      summary: { remainingPercent: 28, status: 'warning' },
      models: [
        {
          modelId: 'claude/opus',
          model: 'opus',
          label: 'Claude Opus',
          provider: 'claude',
          shared: true,
          status: 'stale',
          source: 'Claude /usage',
          observedAt: '2026-07-23T22:00:00.000Z',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 72,
              remainingPercent: 28,
              resetsAt: '2026-07-24T05:00:00.000Z'
            },
            {
              id: 'seven-day',
              label: '7 j',
              usedPercent: 31,
              remainingPercent: 69
            }
          ]
        },
        {
          modelId: 'codex/terra',
          model: 'terra',
          label: 'GPT Terra',
          provider: 'codex',
          shared: false,
          status: 'unavailable',
          source: 'Codex local',
          windows: []
        }
      ]
    }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
      await Promise.resolve()
    })

    const trigger = document.body.querySelector(
      '[data-testid="model-quota-trigger"]'
    ) as HTMLButtonElement
    expect(trigger.textContent).toContain('28')
    // Piste B : le declencheur est la BARRE (plus aucune roue SVG), et le remplissage suit le restant.
    expect(trigger.querySelector('svg')).toBeNull()
    const barre = trigger.querySelector('.model-quota-bar-fill') as HTMLElement
    expect(barre).not.toBeNull()
    expect(trigger.style.getPropertyValue('--quota-fill')).toBe('28%')
    // Le même restant, sans unité : la pastille du chiffre s'en sert pour ne pas déborder à 100 %.
    expect(trigger.style.getPropertyValue('--quota-ratio')).toBe('0.28')
    // Et c'est bien un clic sur cette barre qui ouvre la popup.
    expect(document.body.querySelector('[data-testid="model-quota-popover"]')).toBeNull()
    await act(async () => barre.click())

    const popover = document.body.querySelector('[data-testid="model-quota-popover"]')
    // Posée dans <body>, hors du bouton : là, aucun ancêtre ne la coupe ni ne la recouvre.
    expect(popover?.parentElement).toBe(document.body)
    expect([...popover!.classList]).toEqual(['model-quota-popover', 'is-flottant'])
    expect(popover?.textContent).toContain('Quotas fournisseurs')
    expect(popover?.textContent).toContain('Claude')
    expect(popover?.textContent).toContain('ChatGPT')
    expect(popover?.textContent).not.toContain('Claude Opus')
    expect(popover?.textContent).not.toContain('GPT Terra')
    expect(popover?.textContent).toContain('Quota partagé')
    // Onglet Claude ouvert : seules ses barres ; « Non exposé » est une ligne ChatGPT.
    expect(popover?.textContent).not.toContain('Non exposé')
    expect(popover?.textContent).toContain('72 % utilisé')
    expect(popover?.textContent).toContain('28 % restant')
    expect(popover?.textContent).toContain('Mesure ancienne')
    expect(popover?.textContent).toContain('reset non exposé')
    await act(async () =>
      (
        document.body.querySelector('[data-testid="model-quota-provider-codex"]') as HTMLElement
      ).click()
    )
    expect(popover?.textContent).toContain('Non exposé')
    expect(popover?.textContent).not.toContain('72 % utilisé')
    await act(async () =>
      (
        document.body.querySelector('[data-testid="model-quota-provider-claude"]') as HTMLElement
      )?.click()
    )
    expect(
      popover
        ?.querySelector('button[aria-label="Actualiser les quotas"]')
        ?.getAttribute('aria-busy')
    ).toBe('false')
    expect(modelQuotas).toHaveBeenCalledTimes(2)
    expect(modelQuotas).toHaveBeenLastCalledWith(true)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(document.body.querySelector('[data-testid="model-quota-popover"]')).toBeNull()
    await act(async () => root.unmount())
  })

  it("dit dans l'infobulle QUAND le quota se recharge, et le signale sinon", async () => {
    const fenetre = (resetsAt?: string): Record<string, unknown> => ({
      observedAt: '2026-07-24T01:00:00.000Z',
      models: [
        {
          modelId: 'claude/opus',
          model: 'opus',
          label: 'Claude Opus',
          provider: 'claude',
          shared: true,
          status: 'fresh',
          source: 'Claude /usage',
          observedAt: '2026-07-24T01:00:00.000Z',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 37,
              remainingPercent: 63,
              ...(resetsAt ? { resetsAt } : {})
            }
          ]
        }
      ]
    })
    const rendre = async (resetsAt?: string): Promise<string> => {
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { modelQuotas: vi.fn(async () => fenetre(resetsAt)) }
      })
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      await act(async () => {
        root.render(createElement(ModelQuotaIndicator))
        await Promise.resolve()
      })
      const texte =
        document.body.querySelector('.model-quota-tip-hint')?.textContent ?? '(aucune ligne)'
      await act(async () => root.unmount())
      return texte
    }

    /*
     * L'HORLOGE EST FIXÉE, pas prise sur la machine. Ce test lisait `Date.now()` et posait le reset
     * 90 minutes plus tard : joué après 22h30, ces 90 minutes franchissent MINUIT, le libellé passe
     * à « Recharge le 12/09 à 00:09 » et le test échoue — sans qu'aucun code ait changé. Un test qui
     * rougit selon l'heure à laquelle on le lance n'accuse plus rien. Midi local : les deux côtés de
     * minuit sont désormais choisis, pas subis.
     */
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 6, 24, 12, 0, 0))
      const heure = new Date(Date.now() + 90 * 60 * 1000)
      const attendue = heure.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      expect(await rendre(heure.toISOString())).toBe(`Recharge à ${attendue}`)

      // L'AUTRE CÔTÉ DE MINUIT — le cas qui faisait rougir ce test au hasard n'était couvert par
      // aucune assertion : un reset du lendemain doit porter sa DATE, sinon « Recharge à 00:09 »
      // laisse croire à une attente de quelques minutes.
      const demain = new Date(Date.now() + 13 * 60 * 60 * 1000)
      const heureDemain = demain.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      expect(await rendre(demain.toISOString())).toBe(`Recharge le 25/07 à ${heureDemain}`)

      // Sans date exposée, on ne fabrique rien : on le DIT.
      expect(await rendre()).toBe('Heure de reset non exposée')
    } finally {
      vi.useRealTimers()
    }
  })

  it('affiche une seule ligne par fournisseur lorsque plusieurs modèles partagent le quota', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const modelQuotas = vi.fn(async () => ({
      observedAt: '2026-07-28T12:00:00.000Z',
      summary: { remainingPercent: 98, status: 'healthy' as const },
      models: [
        {
          modelId: 'codex/terra',
          model: 'terra',
          label: 'GPT Terra',
          provider: 'codex',
          shared: true,
          status: 'available' as const,
          source: 'Codex local',
          windows: [
            {
              id: 'seven-day',
              label: '7 j',
              usedPercent: 2,
              remainingPercent: 98,
              modelFamily: 'terra'
            }
          ]
        },
        {
          modelId: 'codex/sol',
          model: 'sol',
          label: 'GPT Sol',
          provider: 'codex',
          shared: true,
          status: 'available' as const,
          source: 'Codex local',
          windows: [
            {
              id: 'seven-day',
              label: '7 j',
              usedPercent: 3,
              remainingPercent: 97,
              modelFamily: 'sol'
            }
          ]
        }
      ]
    }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
      await Promise.resolve()
    })

    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="model-quota-trigger"]') as HTMLButtonElement
      ).click()
    })

    await act(async () =>
      (
        document.body.querySelector('[data-testid="model-quota-provider-codex"]') as HTMLElement
      ).click()
    )
    const popover = document.body.querySelector('[data-testid="model-quota-popover"]')
    expect(popover?.querySelectorAll('.model-quota-row')).toHaveLength(1)
    expect(popover?.querySelectorAll('.model-quota-window')).toHaveLength(2)
    expect(popover?.textContent).toContain('ChatGPT')
    expect(popover?.textContent).not.toContain('GPT Terra')
    expect(popover?.textContent).not.toContain('GPT Sol')
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain(
      'Encountered two children with the same key'
    )
    await act(async () => root.unmount())
  })

  it('affiche l’avertissement d’un quota par modèle refusé, à côté des fenêtres déjà lues', async () => {
    const modelQuotas = vi.fn(async () => ({
      observedAt: '2026-11-10T17:45:00.000Z',
      summary: { remainingPercent: 34, status: 'warning' as const },
      models: [
        {
          modelId: 'claude/fable',
          model: 'fable',
          label: 'Claude Fable',
          provider: 'claude',
          shared: true,
          status: 'available' as const,
          source: 'Quota Claude (en-têtes API)',
          windows: [{ id: 'five-hour', label: '5 h', usedPercent: 66, remainingPercent: 34 }],
          error: 'Quota par modèle non relu (HTTP 429). Dernière mesure à 17:31.'
        }
      ]
    }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
      await Promise.resolve()
    })

    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="model-quota-trigger"]') as HTMLButtonElement
      ).click()
    })

    const popover = document.body.querySelector('[data-testid="model-quota-popover"]')
    expect(popover?.querySelectorAll('.model-quota-window')).toHaveLength(1)
    expect(popover?.textContent).toContain('Quota par modèle non relu (HTTP 429)')
    await act(async () => root.unmount())
  })

  it('actualise automatiquement le rond chaque minute', async () => {
    vi.useFakeTimers()
    const modelQuotas = vi.fn(async () => ({
      observedAt: '2026-07-28T10:00:00.000Z',
      summary: { remainingPercent: 0, status: 'critical' as const },
      models: []
    }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
      await Promise.resolve()
    })
    expect(modelQuotas).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(60_000)
      await Promise.resolve()
    })
    expect(modelQuotas).toHaveBeenCalledTimes(2)
    expect(
      document.body.querySelector('[data-testid="model-quota-trigger"]')?.textContent
    ).toContain('0')
    await act(async () => root.unmount())
    vi.useRealTimers()
  })

  it('ne reste pas en lecture lorsque le preload chargé ne fournit pas les quotas', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {}
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
    })

    const trigger = document.body.querySelector(
      '[data-testid="model-quota-trigger"]'
    ) as HTMLButtonElement
    await act(async () => trigger.click())

    const popover = document.body.querySelector('[data-testid="model-quota-popover"]')
    expect(popover?.textContent).toContain('Redémarrage requis')
    expect(popover?.textContent).not.toContain('Lecture en cours')
    await act(async () => root.unmount())
  })

  it('sort de l’erreur lorsque le provider répond au rafraîchissement suivant', async () => {
    const snapshot = {
      observedAt: '2026-07-28T10:00:00.000Z',
      summary: { remainingPercent: 64, status: 'healthy' as const },
      models: [
        {
          modelId: 'codex/terra',
          model: 'terra',
          label: 'GPT Terra',
          provider: 'codex',
          shared: false,
          status: 'available' as const,
          source: 'Codex local',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 36,
              remainingPercent: 64
            }
          ]
        }
      ]
    }
    const modelQuotas = vi
      .fn()
      .mockRejectedValueOnce(new Error('Provider temporairement indisponible'))
      .mockRejectedValueOnce(new Error('Provider temporairement indisponible'))
      .mockResolvedValue(snapshot)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
      await Promise.resolve()
    })

    const trigger = document.body.querySelector(
      '[data-testid="model-quota-trigger"]'
    ) as HTMLButtonElement
    await act(async () => trigger.click())

    const popover = document.body.querySelector('[data-testid="model-quota-popover"]')
    expect(popover?.textContent).toContain('Indisponible')
    expect(popover?.textContent).toContain('Provider temporairement indisponible')
    expect(popover?.textContent).not.toContain('Lecture en cours')
    const refresh = popover?.querySelector(
      'button[aria-label="Actualiser les quotas"]'
    ) as HTMLButtonElement
    expect(refresh.getAttribute('aria-busy')).toBe('false')

    await act(async () => refresh.click())
    expect(popover?.textContent).toContain('Actualisé')
    expect(popover?.textContent).toContain('ChatGPT')
    expect(popover?.querySelector('.model-quota-error')).toBeNull()
    expect(modelQuotas).toHaveBeenCalledTimes(3)
    await act(async () => root.unmount())
  })

  it('ignore une ancienne réponse arrivée après un rafraîchissement plus récent', async () => {
    let resolveInitial!: (value: unknown) => void
    let resolveRefresh!: (value: unknown) => void
    const initial = new Promise((resolve) => {
      resolveInitial = resolve
    })
    const refresh = new Promise((resolve) => {
      resolveRefresh = resolve
    })
    const modelQuotas = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(refresh)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator))
    })
    const trigger = document.body.querySelector(
      '[data-testid="model-quota-trigger"]'
    ) as HTMLButtonElement
    await act(async () => trigger.click())

    await act(async () => {
      resolveRefresh({
        observedAt: '2026-07-28T10:02:00.000Z',
        summary: { remainingPercent: 0, status: 'critical' },
        models: []
      })
      await Promise.resolve()
    })
    expect(trigger.textContent).toContain('0')

    await act(async () => {
      resolveInitial({
        observedAt: '2026-07-28T10:01:00.000Z',
        summary: { remainingPercent: 89, status: 'healthy' },
        models: []
      })
      await Promise.resolve()
    })
    expect(trigger.textContent).toContain('0')
    expect(trigger.textContent).not.toContain('89')
    await act(async () => root.unmount())
  })

  it('suit le fournisseur du modèle du fil, puis celui choisi dans la popup', async () => {
    const modelQuotas = vi.fn(async () => ({
      observedAt: '2026-07-29T08:00:00.000Z',
      summary: { remainingPercent: 25, status: 'warning' as const },
      models: [
        {
          modelId: 'claude/opus',
          model: 'opus',
          label: 'Claude Opus',
          provider: 'claude',
          shared: false,
          status: 'available' as const,
          source: 'Claude /usage',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 75,
              remainingPercent: 25
            }
          ]
        },
        {
          modelId: 'codex/terra',
          model: 'terra',
          label: 'GPT Terra',
          provider: 'codex',
          shared: false,
          status: 'available' as const,
          source: 'Codex /usage',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 30,
              remainingPercent: 70
            }
          ]
        }
      ]
    }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    // La barre s'ouvre sur le fournisseur du modèle du fil, comme le sélecteur de modèle (demande du
    // 2026-12-16, qui remplace celle du 2026-09-06 : un choix à part, Claude par défaut).
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator, { provider: 'codex' }))
      await Promise.resolve()
    })
    const trigger = document.body.querySelector(
      '[data-testid="model-quota-trigger"]'
    ) as HTMLButtonElement
    expect(trigger.textContent).toContain('70')

    await act(async () => trigger.click())
    const chip = document.body.querySelector(
      '[data-testid="model-quota-provider-claude"]'
    ) as HTMLButtonElement
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    await act(async () => chip.click())
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(trigger.textContent).toContain('25')
    await act(async () => root.unmount())
  })
  it('recharge le quota quand le compte actif change (signal autowin:quotas-stale)', async () => {
    const snapshot = (remaining: number): unknown => ({
      observedAt: '2026-07-24T01:00:00.000Z',
      summary: { remainingPercent: remaining, status: 'healthy' },
      models: [
        {
          modelId: 'claude/opus',
          model: 'opus',
          label: 'Claude Opus',
          provider: 'claude',
          shared: true,
          status: 'fresh',
          source: 'Claude /usage',
          observedAt: '2026-07-24T01:00:00.000Z',
          windows: [
            {
              id: 'five-hour',
              label: '5 h',
              usedPercent: 100 - remaining,
              remainingPercent: remaining,
              resetsAt: '2026-07-24T05:00:00.000Z'
            }
          ]
        }
      ]
    })
    const modelQuotas = vi.fn().mockResolvedValueOnce(snapshot(12)).mockResolvedValue(snapshot(88))
    Object.defineProperty(window, 'api', { configurable: true, value: { modelQuotas } })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(ModelQuotaIndicator, { provider: 'claude' }))
      await Promise.resolve()
    })
    const trigger = document.body.querySelector(
      '[data-testid="model-quota-trigger"]'
    ) as HTMLButtonElement
    expect(trigger.textContent).toContain('12')

    await act(async () => {
      window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
      await Promise.resolve()
    })
    expect(trigger.textContent).toContain('88')
    await act(async () => root.unmount())
  })
})

/*
 * LES COMPTES DE LA BARRE DE QUOTA SUIVENT L'ONGLET OUVERT, comme ceux du sélecteur de modèle.
 * Entrée qui ferait échouer ces tests si la correction était fausse : quotas Claude ET Gemini,
 * comptes Claude fournis, onglet Gemini cliqué → ni compte Claude, ni compte Gemini avant la
 * correction ; après, les comptes Gemini de l'application.
 */
describe('indicateur de quotas — comptes de l’onglet ouvert', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(() => {
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'api')
    vi.restoreAllMocks()
  })

  const quota = (provider: string, label: string) => ({
    modelId: `${provider}/x`,
    model: 'x',
    label,
    provider,
    shared: true,
    status: 'fresh',
    source: label,
    observedAt: '2026-12-13T08:00:00.000Z',
    windows: [{ id: 'five-hour', label: '5 h', usedPercent: 40, remainingPercent: 60 }]
  })
  const chargeChatgpt = (actif: string) => ({
    activeId: actif,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@exemple.fr',
        tier: 'plus',
        active: actif === 'default'
      },
      { id: 'compte-2', displayName: 'pro@exemple.fr', tier: 'pro', active: actif === 'compte-2' }
    ]
  })
  const chargeGemini = (actif: string) => ({
    activeId: actif,
    addPending: false,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@exemple.fr',
        tier: 'gratuit',
        active: actif === 'default'
      },
      { id: 'agy-2', displayName: 'pro@exemple.fr', tier: 'payant', active: actif === 'agy-2' }
    ]
  })
  const comptesClaude = {
    accounts: [{ id: 'default', displayName: 'Compte Claude principal', tier: 'max' }],
    selectedId: undefined,
    activeId: 'default',
    busy: false,
    error: null,
    onSelect: () => {}
  }

  const monter = async (
    surcharges: Record<string, unknown> = {},
    comptesGemini = true,
    comptes: Parameters<typeof ModelQuotaIndicator>[0]['comptes'] = comptesClaude
  ) => {
    const api = {
      modelQuotas: vi.fn(async () => ({
        observedAt: '2026-12-13T08:00:00.000Z',
        summary: { remainingPercent: 60, status: 'healthy' },
        models: [quota('claude', 'Claude Opus'), quota('codex', 'ChatGPT'), quota('agy', 'Gemini')]
      })),
      codexAccounts: vi.fn(async () => chargeChatgpt('default')),
      codexAccountSwitch: vi.fn(async (id: string) => chargeChatgpt(id)),
      codexAccountAdd: vi.fn(async () => chargeChatgpt('default')),
      agyAccounts: vi.fn(async () => chargeGemini('default')),
      agyAccountSwitch: vi.fn(async (id: string) => chargeGemini(id)),
      agyAccountAdd: vi.fn(async () => chargeGemini('default')),
      onAppEvent: vi.fn(() => () => {}),
      ...surcharges
    }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(ModelQuotaIndicator, {
          provider: 'claude',
          comptes,
          comptesGemini
        })
      )
      await Promise.resolve()
    })
    await act(async () => {
      ;(document.body.querySelector('[data-testid="model-quota-trigger"]') as HTMLElement).click()
    })
    return { api, root }
  }
  const ongletChatgpt = async (): Promise<void> => {
    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="model-quota-provider-codex"]') as HTMLElement
      ).click()
    })
  }
  const ongletGemini = async (): Promise<void> => {
    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="model-quota-provider-agy"]') as HTMLElement
      ).click()
    })
  }

  it('réunit le choix et la mesure sur une seule ligne par compte, même hors de l’onglet ouvert', async () => {
    const onSelect = vi.fn()
    const { api, root } = await monter(
      {
        margesDesComptes: async () => [
          { fournisseur: 'claude', compte: 'default', cinqHeures: 42, relais: true },
          { fournisseur: 'codex', compte: 'compte-2', septJours: 60 },
          { fournisseur: 'agy', compte: 'agy-2' }
        ]
      },
      true,
      {
        ...comptesClaude,
        accounts: [...comptesClaude.accounts, { id: 'compte-2', displayName: 'Second' }],
        selectedId: 'compte-2',
        onSelect
      }
    )
    const ligne = (id: string): HTMLElement => {
      const lignes = document.querySelectorAll<HTMLElement>(
        `[data-testid="model-quota-marge-${id}"]`
      )
      expect(lignes).toHaveLength(1)
      return lignes[0]
    }
    const choix = (id: string): HTMLButtonElement => {
      const bouton = ligne(id).querySelector('button')!
      expect(bouton).not.toBeNull()
      return bouton
    }
    expect(document.querySelectorAll('.model-quota-popover .router-account-chip')).toHaveLength(6)
    expect(document.querySelectorAll('.model-quota-popover .router-accounts')).toHaveLength(0)
    expect(ligne('claude-default').textContent).toContain('42 %')
    expect(ligne('claude-default').textContent).toContain('a pris le relais')
    expect(choix('claude-default').getAttribute('aria-pressed')).toBe('false')
    expect(choix('claude-compte-2').getAttribute('aria-pressed')).toBe('true')
    expect(ligne('codex-default').textContent).toContain('non mesuré')
    expect(choix('codex-default').disabled).toBe(true)
    expect(ligne('codex-compte-2').textContent).toContain('60 %')
    const avant = api.modelQuotas.mock.calls.length
    await act(async () => choix('codex-compte-2').click())
    expect(api.codexAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(choix('codex-compte-2').getAttribute('aria-pressed')).toBe('true')
    expect(api.modelQuotas.mock.calls.length).toBeGreaterThan(avant)
    expect(onSelect).not.toHaveBeenCalled()
    await act(async () => choix('agy-agy-2').click())
    expect(api.agyAccountSwitch).toHaveBeenCalledWith('agy-2')
    await act(async () => choix('claude-default').click())
    expect(onSelect).toHaveBeenCalledWith('default')
    await ongletChatgpt()
    expect(
      document.querySelectorAll('[data-testid="model-quota-chatgpt-account-compte-2"]')
    ).toHaveLength(1)
    expect(choix('codex-compte-2').getAttribute('aria-pressed')).toBe('true')
    await act(async () => root.unmount())
  })

  it('un seul cercle plein : le compte du modèle du fil ; les autres services sont en pointillés', async () => {
    const { root } = await monter({
      margesDesComptes: async () => [
        { fournisseur: 'claude', compte: 'default', cinqHeures: 42 },
        { fournisseur: 'codex', compte: 'default', septJours: 60 }
      ]
    })
    const puces = (etat: string): string[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>(`.model-quota-popover .router-account-chip.${etat}`),
        (puce) => puce.dataset.testid ?? ''
      )
    const enPointilles = [
      'model-quota-chatgpt-account-default',
      'model-quota-gemini-account-default'
    ]
    expect(puces('is-active')).toEqual(['model-quota-account-default'])
    expect(puces('est-pour-un-autre-modele')).toEqual(enPointilles)
    const chatgpt = document.querySelector<HTMLElement>(`[data-testid="${enPointilles[0]}"]`)!
    expect(chatgpt.getAttribute('aria-pressed')).toBe('true')
    expect(chatgpt.title).toContain('pas utilisé par cette conversation')

    // Regarder l'onglet ChatGPT ne change pas le modèle du fil : le cercle plein reste chez Claude.
    await ongletChatgpt()
    expect(puces('is-active')).toEqual(['model-quota-account-default'])

    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="model-quota-chatgpt-account-compte-2"]')!
        .click()
    })
    expect(puces('est-pour-un-autre-modele')).toEqual([
      'model-quota-chatgpt-account-compte-2',
      'model-quota-gemini-account-default'
    ])

    await act(async () =>
      root.render(
        createElement(ModelQuotaIndicator, {
          provider: 'codex',
          comptes: comptesClaude,
          comptesGemini: true
        })
      )
    )
    expect(puces('is-active')).toEqual(['model-quota-chatgpt-account-compte-2'])
    expect(puces('est-pour-un-autre-modele')).toEqual([
      'model-quota-account-default',
      'model-quota-gemini-account-default'
    ])
    await act(async () => root.unmount())
  })

  it('garde les choix et les ajouts si les mesures échouent, y compris le retour pendant un ajout Gemini', async () => {
    const { api, root } = await monter({
      margesDesComptes: async () => Promise.reject(new Error('indisponible')),
      agyAccounts: async () => ({ ...chargeGemini('default'), addPending: true })
    })
    const panneau = document.querySelector('[data-testid="model-quota-marges"]')!
    expect(panneau.textContent).toContain('Comptes illisibles')
    const cliquer = (id: string): Promise<void> =>
      act(async () =>
        panneau.querySelector<HTMLButtonElement>(`[data-testid="model-quota-${id}"]`)!.click()
      )
    await cliquer('chatgpt-account-add')
    expect(api.codexAccountAdd).toHaveBeenCalledOnce()
    await cliquer('gemini-account-default')
    expect(api.agyAccountSwitch).toHaveBeenCalledWith('default')
    await cliquer('gemini-account-add')
    expect(api.agyAccountAdd).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
  })

  it('onglet Claude : les comptes Claude, aucun compte Gemini', async () => {
    const { api, root } = await monter()
    expect(document.body.querySelector('[data-testid="model-quota-accounts"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="model-quota-gemini-accounts"]')).toBeNull()
    expect(api.agyAccounts).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })

  it('onglet Gemini : les comptes Gemini avec leur niveau, plus aucun compte Claude', async () => {
    const { root } = await monter()
    await ongletGemini()
    expect(document.body.querySelector('[data-testid="model-quota-accounts"]')).toBeNull()
    const bloc = document.body.querySelector('[data-testid="model-quota-gemini-accounts"]')
    expect(bloc).not.toBeNull()
    const actif = document.body.querySelector('[data-testid="model-quota-gemini-account-default"]')
    expect(actif?.classList.contains('router-account-chip')).toBe(true)
    expect(actif?.getAttribute('aria-pressed')).toBe('true')
    expect(
      document.body.querySelector(
        '[data-testid="model-quota-gemini-account-agy-2"] em.router-account-tier'
      )?.textContent
    ).toBe('payant')
    expect(bloc?.textContent).toContain('+ Ajouter un compte')
    expect(bloc?.textContent).not.toContain('cette conversation')
    await act(async () => root.unmount())
  })

  it('bascule : le compte choisi devient actif et la barre relit ses quotas', async () => {
    const { api, root } = await monter()
    await ongletGemini()
    const lecturesAvant = api.modelQuotas.mock.calls.length
    await act(async () => {
      ;(
        document.body.querySelector(
          '[data-testid="model-quota-gemini-account-agy-2"]'
        ) as HTMLElement
      ).click()
      await Promise.resolve()
    })
    expect(api.agyAccountSwitch).toHaveBeenCalledWith('agy-2')
    expect(
      document.body
        .querySelector('[data-testid="model-quota-gemini-account-agy-2"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
    expect(api.modelQuotas.mock.calls.length).toBeGreaterThan(lecturesAvant)
    await act(async () => root.unmount())
  })

  it('erreur : le refus du processus principal s’affiche tel quel, le compte actif reste', async () => {
    const refus =
      'Changement de compte Gemini refusé : Gemini (agy) travaille encore (1 processus : agy acp --stdio).'
    const { root } = await monter({
      agyAccountSwitch: vi.fn(async () => {
        throw new Error(`Error invoking remote method 'os:agyAccounts:switch': Error: ${refus}`)
      })
    })
    await ongletGemini()
    await act(async () => {
      ;(
        document.body.querySelector(
          '[data-testid="model-quota-gemini-account-agy-2"]'
        ) as HTMLElement
      ).click()
    })
    const erreur = document.body.querySelector('[data-testid="model-quota-gemini-account-error"]')
    expect(erreur?.getAttribute('role')).toBe('alert')
    expect(erreur?.textContent).toBe(refus)
    expect(
      document.body
        .querySelector('[data-testid="model-quota-gemini-account-default"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
    await act(async () => root.unmount())
  })

  it('sans comptesGemini (fil d’un collègue) : onglet Gemini sans compte', async () => {
    const { api, root } = await monter({}, false)
    await ongletGemini()
    expect(document.body.querySelector('[data-testid="model-quota-gemini-accounts"]')).toBeNull()
    expect(api.agyAccounts).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })

  it('onglet ChatGPT : les comptes ChatGPT avec leur forfait, plus aucun compte Claude ni Gemini', async () => {
    const { root } = await monter()
    await ongletChatgpt()
    expect(document.body.querySelector('[data-testid="model-quota-accounts"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="model-quota-gemini-accounts"]')).toBeNull()
    const bloc = document.body.querySelector('[data-testid="model-quota-chatgpt-accounts"]')
    expect(bloc).not.toBeNull()
    const actif = document.body.querySelector('[data-testid="model-quota-chatgpt-account-default"]')
    expect(actif?.classList.contains('router-account-chip')).toBe(true)
    expect(actif?.getAttribute('aria-pressed')).toBe('true')
    expect(
      document.body.querySelector(
        '[data-testid="model-quota-chatgpt-account-compte-2"] em.router-account-tier'
      )?.textContent
    ).toBe('pro')
    expect(bloc?.textContent).toContain('+ Ajouter un compte')
    expect(bloc?.textContent).not.toContain('cette conversation')
    await act(async () => root.unmount())
  })

  it('bascule ChatGPT : le compte choisi devient actif et la barre relit ses quotas', async () => {
    const { api, root } = await monter()
    await ongletChatgpt()
    const lecturesAvant = api.modelQuotas.mock.calls.length
    await act(async () => {
      ;(
        document.body.querySelector(
          '[data-testid="model-quota-chatgpt-account-compte-2"]'
        ) as HTMLElement
      ).click()
      await Promise.resolve()
    })
    expect(api.codexAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(
      document.body
        .querySelector('[data-testid="model-quota-chatgpt-account-compte-2"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
    expect(api.modelQuotas.mock.calls.length).toBeGreaterThan(lecturesAvant)
    await act(async () => root.unmount())
  })

  it('erreur ChatGPT : le refus du processus principal s’affiche tel quel, le compte actif reste', async () => {
    const refus = 'Compte introuvable : compte-2'
    const { root } = await monter({
      codexAccountSwitch: vi.fn(async () => {
        throw new Error(`Error invoking remote method 'os:codexAccounts:switch': Error: ${refus}`)
      })
    })
    await ongletChatgpt()
    await act(async () => {
      ;(
        document.body.querySelector(
          '[data-testid="model-quota-chatgpt-account-compte-2"]'
        ) as HTMLElement
      ).click()
    })
    const erreur = document.body.querySelector('[data-testid="model-quota-chatgpt-account-error"]')
    expect(erreur?.getAttribute('role')).toBe('alert')
    expect(erreur?.textContent).toBe(refus)
    expect(
      document.body
        .querySelector('[data-testid="model-quota-chatgpt-account-default"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true')
    await act(async () => root.unmount())
  })

  it('sans comptesChatgpt (fil d’un collègue) : onglet ChatGPT sans compte', async () => {
    const { api, root } = await monter({}, false)
    await ongletChatgpt()
    expect(document.body.querySelector('[data-testid="model-quota-chatgpt-accounts"]')).toBeNull()
    expect(api.codexAccounts).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
})

/**
 * LA MARGE DE CHAQUE COMPTE. Un compte vide ne coupe plus un tour : la suite part ailleurs, et c'est ici
 * que l'utilisateur voit où elle peut aller et où elle est allée.
 */
describe('indicateur de quotas — marge de chaque compte', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(() => {
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'api')
    vi.restoreAllMocks()
  })

  const ce = (decalageMs: number): string => new Date(Date.now() + decalageMs).toISOString()
  const heure = (iso: string): string =>
    new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  // À midi pile, une heure plus tard reste le même jour : le test ne dépend pas de l'heure du poste.
  const midi = (): void => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 17, 12, 0) })
  }
  afterEach(() => {
    vi.useRealTimers()
  })

  const libre: MargeDuCompte = {
    fournisseur: 'claude',
    compte: 'B',
    nom: 'b@exemple.fr',
    cinqHeures: 37,
    septJours: 82.4
  }
  const monter = async (
    margesDesComptes: ((fil?: string) => Promise<MargeDuCompte[]>) | undefined,
    props: Parameters<typeof ModelQuotaIndicator>[0] = { fil: 'conv-1' }
  ): Promise<(props: Parameters<typeof ModelQuotaIndicator>[0]) => Promise<void>> => {
    const releve = { observedAt: '2026-12-17T08:00:00.000Z', summary: {}, models: [] }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { modelQuotas: async () => ({ ...releve }), margesDesComptes }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const rendre = (suivant: typeof props): Promise<void> =>
      act(async () => root.render(createElement(ModelQuotaIndicator, suivant)))
    await rendre(props)
    await act(async () => {
      ;(document.body.querySelector('[data-testid="model-quota-trigger"]') as HTMLElement).click()
    })
    return rendre
  }
  const liste = (): string | null | undefined =>
    document.body.querySelector('[data-testid="model-quota-marges"]')?.textContent
  const ligne = (id: string): string | null | undefined =>
    document.body.querySelector(`[data-testid="model-quota-marge-${id}"]`)?.textContent

  it('chaque compte de chaque fournisseur : nom, restant, état, et le compte du relais', async () => {
    midi()
    const bientot = ce(60 * 60_000)
    const apresDemain = ce(48 * 60 * 60_000)
    const lire = vi.fn(async () => [
      {
        fournisseur: 'claude',
        compte: 'A',
        nom: 'a@exemple.fr',
        cinqHeures: 0,
        septJours: 46,
        vide: { presque: false, jusqua: bientot }
      },
      { ...libre, relais: true as const },
      {
        fournisseur: 'codex',
        compte: 'X',
        nom: 'x@exemple.fr',
        septJours: 3,
        vide: { presque: true, jusqua: apresDemain }
      },
      { fournisseur: 'agy', compte: 'G', nom: 'g@exemple.fr' }
    ])
    await monter(lire)

    expect(lire).toHaveBeenLastCalledWith('conv-1')
    expect(ligne('claude-A')).toBe(
      `Claude a@exemple.fr5 h 0 %7 j 46 %vide jusqu’à ${heure(bientot)}`
    )
    expect(ligne('claude-B')).toBe(
      'Claude b@exemple.fr5 h 37 %7 j 82 %a pris le relais au dernier appel'
    )
    expect(ligne('codex-X')).toContain('5 h —7 j 3 %presque vide jusqu’à 19/12')
    expect(ligne('agy-G')).toMatch(/g@exemple\.frnon mesuré$/)
  })

  it('une jauge par fenêtre mesurée, longue de ce qui reste ; aucune sur une valeur inconnue', async () => {
    await monter(async () => [
      libre,
      { fournisseur: 'codex', compte: 'X', nom: 'x@exemple.fr', septJours: 3 },
      { fournisseur: 'agy', compte: 'G', nom: 'g@exemple.fr' }
    ])
    const jauges = (id: string): string[] =>
      Array.from(
        document.body.querySelectorAll<HTMLElement>(
          `[data-testid="model-quota-marge-${id}"] .marges-des-comptes-jauge > i`
        ),
        (jauge) => jauge.style.width
      )
    expect(jauges('claude-B')).toEqual(['37%', '82.4%'])
    expect(jauges('codex-X')).toEqual(['3%'])
    expect(jauges('agy-G')).toEqual([])
  })

  it('le total ferme la popup, sous la zone qui défile, et compte chaque compte mesuré', async () => {
    await monter(async () => [
      { ...libre, cinqHeures: 0, septJours: 40, vide: { presque: false } },
      { ...libre, compte: 'C', cinqHeures: 90, septJours: 80 },
      { fournisseur: 'codex', compte: 'X', septJours: 60 },
      { fournisseur: 'agy', compte: 'G' }
    ])
    const popover = document.body.querySelector('[data-testid="model-quota-popover"]')!
    const total = document.body.querySelector<HTMLElement>('[data-testid="model-quota-total"]')!
    expect(popover.lastElementChild).toBe(total)
    expect(total.closest('.model-quota-defile')).toBeNull()
    // 5 h : (0 + 90) / 2, ChatGPT ne publie pas cette fenêtre ; 7 j : (40 + 80 + 60) / 3.
    expect(total.textContent).toBe('Total3 comptes mesurés · 1 vide5 h 45 %7 j 60 %')
  })

  it('aucun total sur un seul compte mesuré : il répéterait sa ligne', async () => {
    await monter(async () => [libre, { fournisseur: 'agy', compte: 'G' }])
    expect(liste()).toBeDefined()
    expect(document.body.querySelector('[data-testid="model-quota-total"]')).toBeNull()
  })

  it('un filet sépare les comptes de deux modèles, jamais deux comptes du même', async () => {
    await monter(async () => [
      libre,
      { ...libre, compte: 'C' },
      { fournisseur: 'codex', compte: 'X' },
      { fournisseur: 'agy', compte: 'G' },
      { fournisseur: 'agy', compte: 'H' }
    ])
    expect(
      Array.from(
        document.body.querySelectorAll<HTMLElement>(
          '.marges-des-comptes .debut-de-modele li:first-child'
        ),
        (compte) => compte.dataset.testid
      )
    ).toEqual(['model-quota-marge-codex-X', 'model-quota-marge-agy-G'])
  })

  it('compte vide sans heure connue : « vide », sans date inventée', async () => {
    await monter(async () => [
      { ...libre, vide: { presque: false } },
      { ...libre, compte: 'C' }
    ])
    expect(ligne('claude-B')).toMatch(/vide$/)
  })

  it('un fil neuf est lu sans fil ; un autre fil ne garde jamais le relais du précédent', async () => {
    let repondre: (marges: MargeDuCompte[]) => void = () => {}
    const lire = vi.fn((fil?: string) =>
      fil === 'conv-2'
        ? new Promise<MargeDuCompte[]>((resoudre) => (repondre = resoudre))
        : Promise.resolve([
            { ...libre, relais: true as const },
            { ...libre, compte: 'C' }
          ])
    )
    const rendre = await monter(lire, { fil: null })
    expect(lire).toHaveBeenLastCalledWith(undefined)
    expect(liste()).toContain('a pris le relais')

    await rendre({ fil: 'conv-2' })
    expect(liste()).not.toContain('a pris le relais')
    expect(liste()).toContain('Lecture des comptes')
    await act(async () => repondre([libre, { ...libre, compte: 'C' }]))
    expect(ligne('claude-B')).toContain('37 %')
    expect(liste()).not.toContain('a pris le relais')
  })

  it('relue avec les quotas : « Actualiser » remet la liste à jour', async () => {
    const lire = vi.fn(async () => [libre, { ...libre, compte: 'C' }])
    await monter(lire)
    const avant = lire.mock.calls.length
    await act(async () => {
      ;(
        document.body.querySelector('button[aria-label="Actualiser les quotas"]') as HTMLElement
      ).click()
    })
    expect(lire.mock.calls.length).toBeGreaterThan(avant)
  })

  it('lecture refusée : elle se dit, et les quotas restent affichés', async () => {
    await monter(async () => Promise.reject(new Error('canal coupé')))
    expect(liste()).toContain('Comptes illisibles')
    expect(document.body.querySelector('.model-quota-list')).not.toBeNull()
  })

  it.each([
    ['un seul compte', async () => [libre], { fil: 'conv-1' }],
    [
      'le fil d’un collègue',
      async () => [libre, { ...libre, compte: 'C' }],
      { fil: 'conv-1', lireLeCompteChoisi: false }
    ],
    ['un Autowin plus ancien', undefined, { fil: 'conv-1' }]
  ])('rien à montrer : %s', async (_cas, lire, props) => {
    await monter(lire, props)
    expect(document.body.querySelector('[data-testid="model-quota-popover"]')).not.toBeNull()
    expect(liste()).toBeUndefined()
  })
})

describe('textes des comptes — la règle de bascule', () => {
  const chat = (cle: Parameters<typeof traduireChatPanneaux>[0]) => (langue: 'fr' | 'en') =>
    traduireChatPanneaux(cle, langue)
  const reglages = (cle: Parameters<typeof traduireSettings>[0]) => (langue: 'fr' | 'en') =>
    traduireSettings(cle, langue)

  it.each([
    ['fenêtre de quota', chat('quota.marges.aide'), /Claude.*ChatGPT/],
    ['choix du compte d’un fil', chat('selecteur.compte.aide'), /Claude.*ChatGPT/],
    ['réglages Claude', reglages('routeur.comptes.aide'), /Claude.*ChatGPT/],
    ['réglages ChatGPT', reglages('routeur.comptesChatgpt.aide'), /ChatGPT.*Claude/],
    ['réglages Gemini', reglages('routeur.comptesGemini.aide'), /Claude.*ChatGPT/]
  ])('%s : la suite part seule, dans l’ordre des relais', (_ecran, texte, ordre) => {
    expect(texte('fr')).toMatch(/la suite part seule/)
    expect(texte('en')).toMatch(/the work carries on by itself/)
    for (const langue of ['fr', 'en'] as const) {
      expect(texte(langue)).toMatch(ordre)
      expect(texte(langue)).not.toMatch(/s’arrête|the turn stops/)
    }
  })
})
