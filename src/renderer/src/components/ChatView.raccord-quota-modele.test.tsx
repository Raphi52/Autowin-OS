// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

/**
 * LA POP-UP DE QUOTA ET CELLE DU MODÈLE RESTENT RACCORD (2026-12-16 : « quand je change de provider
 * dans l'un ca change dans l'autre et quand je change de compte aussi »).
 *
 * Avant : la barre de quota gardait SON fournisseur (`autowin:quota-provider`, Claude par défaut) et
 * le sélecteur de modèle SON onglet. Passer le fil sur ChatGPT laissait la barre sur Claude.
 *
 * Montage réel de la vue, gestes réels : onglets, crans et puces cliqués dans les deux pop-ups.
 */
const MODELES = [
  {
    id: 'opus',
    provider: 'claude',
    model: 'claude-opus-5-5',
    label: 'Opus 5.5',
    reasoningEfforts: ['low', 'high']
  },
  {
    id: 'terra',
    provider: 'codex',
    model: 'gpt-terra',
    label: 'GPT Terra',
    reasoningEfforts: ['low', 'high']
  },
  { id: 'neon', provider: 'agy', model: 'neon', label: 'Gemini Neon' }
]

const RESTANT = { claude: 25, codex: 70, agy: 90 }

const releve = {
  observedAt: '2026-12-16T08:00:00.000Z',
  summary: { remainingPercent: 25, status: 'warning' },
  models: MODELES.map((m) => ({
    modelId: m.id,
    model: m.model,
    label: m.label,
    provider: m.provider,
    shared: true,
    status: 'available',
    source: `Quota ${m.provider}`,
    windows: [
      {
        id: 'five-hour',
        label: '5 h',
        usedPercent: 100 - RESTANT[m.provider as keyof typeof RESTANT],
        remainingPercent: RESTANT[m.provider as keyof typeof RESTANT]
      }
    ]
  }))
}

const COMPTES = {
  activeId: 'default',
  accounts: [
    { id: 'default', displayName: 'Compte principal', tier: 'max' },
    { id: 'compte-2', displayName: 'Compte pro', tier: 'team' }
  ]
}

const parTestId = (id: string): HTMLElement | null =>
  document.body.querySelector(`[data-testid="${id}"]`)

async function regler(): Promise<void> {
  await act(async () => {
    await new Promise((fin) => setTimeout(fin, 20))
  })
}

async function cliquer(element: Element | null): Promise<void> {
  expect(element).not.toBeNull()
  await act(async () => (element as HTMLElement).click())
  await regler()
}

/** Ouvre la pop-up du modèle, ou la referme comme un clic à côté. */
async function popupModele(ouverte: boolean): Promise<void> {
  const details = parTestId('chat-orchestrator-model') as HTMLDetailsElement
  await act(async () => {
    details.open = ouverte
    details.dispatchEvent(new Event('toggle'))
  })
}

const ongletOuvertDuModele = (): string | undefined =>
  document.body
    .querySelector('[data-testid="effort-matrix-onglets"] [aria-selected="true"]')
    ?.getAttribute('data-testid')
    ?.replace('effort-matrix-onglet-', '')

const fournisseurDuQuota = (): string | undefined =>
  document.body
    .querySelector('.model-quota-providers [aria-pressed="true"]')
    ?.getAttribute('data-testid')
    ?.replace('model-quota-provider-', '')

const barre = (): string | null | undefined =>
  parTestId('model-quota-trigger')?.querySelector('.model-quota-bar-value')?.textContent

describe('ChatView — pop-up de quota et pop-up du modèle raccord', () => {
  beforeAll(installRafShim)
  let h: ChatHarness | null = null
  let modelQuotas: ReturnType<typeof vi.fn>
  /** Un reset offert au seul « Compte pro » : il ne doit se lire que sous sa puce. */
  const claudeResets = vi.fn(async (compte?: string) => ({
    status: 'available',
    eligible: true,
    grants:
      compte === 'compte-2'
        ? [{ id: 'offert', label: 'Reset pro', resetsLeft: 1, resetsTotal: 1, usableNow: true }]
        : []
  }))

  beforeEach(async () => {
    window.localStorage.clear()
    modelQuotas = vi.fn(async () => releve)
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([conversation('A'), conversation('B')]),
        conversation: vi.fn(async (id: string) => conversation(id)),
        models: vi.fn().mockResolvedValue(MODELES),
        roles: vi
          .fn()
          .mockResolvedValue({ orchestrator: { provider: 'claude', model: 'claude-opus-5-5' } }),
        conversationSetModel: vi.fn(
          async (_id: string, provider: string | null, model?: string, effort?: string) =>
            provider ? { provider, model, reasoningEffort: effort } : null
        ),
        setRole: vi.fn().mockResolvedValue({}),
        claudeAccounts: vi.fn().mockResolvedValue(COMPTES),
        conversationSetClaudeAccount: vi.fn().mockResolvedValue('compte-2'),
        claudeAccountSwitch: vi.fn().mockResolvedValue({ ...COMPTES, activeId: 'compte-2' }),
        claudeResets,
        modelQuotas
      })
    )
    await h.click('.conv-item[data-conversation-id="A"] .conv-pick')
    await regler()
  })

  afterEach(async () => {
    await h?.unmount()
    h = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('un modèle ChatGPT choisi pour le fil : la barre et la pop-up de quota passent sur ChatGPT', async () => {
    expect(barre()).toBe('25')
    await popupModele(true)
    await cliquer(parTestId('effort-matrix-onglet-codex'))
    await cliquer(document.body.querySelector('[data-row="codex:gpt-terra"] [data-effort="high"]'))
    expect(barre()).toBe('70')
    await cliquer(parTestId('model-quota-trigger'))
    expect(fournisseurDuQuota()).toBe('codex')
  })

  it('un onglet ouvert dans la pop-up du modèle s’ouvre aussi dans celle du quota', async () => {
    await popupModele(true)
    await cliquer(parTestId('effort-matrix-onglet-agy'))
    await popupModele(false)
    expect(barre()).toBe('90')
    await cliquer(parTestId('model-quota-trigger'))
    expect(fournisseurDuQuota()).toBe('agy')
  })

  it('un fournisseur choisi dans la pop-up de quota s’ouvre aussi dans celle du modèle', async () => {
    await cliquer(parTestId('model-quota-trigger'))
    await cliquer(parTestId('model-quota-provider-codex'))
    await popupModele(true)
    expect(ongletOuvertDuModele()).toBe('codex')
    // Fermée puis rouverte : elle ne revient pas seule à Claude pendant que le quota dit ChatGPT.
    await popupModele(false)
    await popupModele(true)
    expect(ongletOuvertDuModele()).toBe('codex')
    expect(barre()).toBe('70')
  })

  it('changer de fil ramène les deux pop-ups sur le fournisseur du modèle de CE fil', async () => {
    await cliquer(parTestId('model-quota-trigger'))
    await cliquer(parTestId('model-quota-provider-codex'))
    await h?.click('.conv-item[data-conversation-id="B"] .conv-pick')
    await regler()
    expect(barre()).toBe('25')
    await popupModele(true)
    expect(ongletOuvertDuModele()).toBe('claude')
    await popupModele(false)
    // Et l'onglet d'avant ne resurgit pas en revenant sur le premier fil.
    await h?.click('.conv-item[data-conversation-id="A"] .conv-pick')
    await regler()
    expect(barre()).toBe('25')
  })

  it('un compte choisi dans la pop-up du modèle : même puce et mêmes chiffres dans celle du quota', async () => {
    await popupModele(true)
    await cliquer(parTestId('conv-claude-account-compte-2'))
    await cliquer(parTestId('model-quota-trigger'))
    expect(parTestId('model-quota-account-compte-2')?.getAttribute('aria-pressed')).toBe('true')
    expect(modelQuotas).toHaveBeenLastCalledWith(true, 'compte-2')
  })

  it('un compte choisi dans la pop-up de quota : ses resets aussitôt, et même puce dans celle du modèle', async () => {
    await cliquer(parTestId('model-quota-trigger'))
    expect(parTestId('model-quota-resets')).toBeNull()
    await cliquer(parTestId('model-quota-account-compte-2'))
    // La pop-up restée ouverte montre tout de suite ce qui appartient au nouveau compte.
    expect(parTestId('model-quota-resets')?.textContent).toContain('Reset pro')
    await popupModele(true)
    expect(parTestId('conv-claude-account-compte-2')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('un compte ChatGPT choisi dans la pop-up de quota : quotas relus et même puce dans celle du modèle', async () => {
    let actif = 'default'
    const chargeChatgpt = () => ({
      activeId: actif,
      accounts: [
        {
          id: 'default',
          displayName: 'Compte par défaut',
          tier: 'plus',
          active: actif === 'default'
        },
        { id: 'compte-2', displayName: 'Compte pro', tier: 'pro', active: actif === 'compte-2' }
      ]
    })
    const codexAccountSwitch = vi.fn(async (id: string) => {
      actif = id
      return chargeChatgpt()
    })
    Object.assign(window.api, {
      codexAccounts: vi.fn(async () => chargeChatgpt()),
      codexAccountSwitch,
      codexAccountAdd: vi.fn(async () => chargeChatgpt())
    })

    await cliquer(parTestId('model-quota-trigger'))
    await cliquer(parTestId('model-quota-provider-codex'))
    expect(parTestId('model-quota-chatgpt-account-default')?.getAttribute('aria-pressed')).toBe(
      'true'
    )
    const lecturesAvant = modelQuotas.mock.calls.length
    await cliquer(parTestId('model-quota-chatgpt-account-compte-2'))

    expect(codexAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(parTestId('model-quota-chatgpt-account-compte-2')?.getAttribute('aria-pressed')).toBe(
      'true'
    )
    expect(modelQuotas.mock.calls.length).toBeGreaterThan(lecturesAvant)

    await popupModele(true)
    expect(ongletOuvertDuModele()).toBe('codex')
    expect(parTestId('conv-chatgpt-account-compte-2')?.getAttribute('aria-pressed')).toBe('true')
  })
})
