// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MargeDuCompte } from '../../../shared/model-quotas'
import { ModelQuotaIndicator } from './ModelQuotaIndicator'
import type { OrchestratorAccounts } from './OrchestratorModelSelector'
import { totalDesComptes } from './marges-des-comptes'

const MARGES: MargeDuCompte[] = [
  {
    fournisseur: 'claude',
    compte: 'pro',
    cinqHeures: 0,
    septJours: 40,
    vide: { presque: false }
  },
  { fournisseur: 'claude', compte: 'perso', cinqHeures: 90, septJours: 80 },
  { fournisseur: 'codex', compte: 'gpt-1', septJours: 60 },
  { fournisseur: 'agy', compte: 'gem-1' }
]

describe('popup des quotas : quel compte sert, et ce qui reste au total', () => {
  let root: Root | undefined

  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'api')
  })

  const charge = (actif: string, ids: string[]): object => ({
    activeId: actif,
    accounts: ids.map((id) => ({ id, displayName: `${id}@exemple.fr`, tier: '' }))
  })
  const claude: OrchestratorAccounts = {
    accounts: ['pro', 'perso'].map((id) => ({ id, displayName: `${id}@exemple.fr` })),
    selectedId: 'pro',
    activeId: 'pro',
    busy: false,
    error: null,
    onSelect: vi.fn()
  }

  async function ouvrir(
    provider: string | undefined,
    marges: MargeDuCompte[] = MARGES
  ): Promise<{
    api: Record<string, ReturnType<typeof vi.fn>>
    rendre: (provider: string | undefined) => Promise<void>
  }> {
    const api = {
      modelQuotas: vi.fn(async () => ({
        observedAt: '2026-12-25T08:00:00.000Z',
        summary: {},
        models: ['claude', 'codex', 'agy'].map((nom) => ({ provider: nom, windows: [] }))
      })),
      margesDesComptes: vi.fn(async () => marges),
      codexAccounts: vi.fn(async () => charge('gpt-1', ['gpt-1', 'gpt-2'])),
      codexAccountSwitch: vi.fn(async (id: string) => charge(id, ['gpt-1', 'gpt-2'])),
      agyAccounts: vi.fn(async () => charge('gem-1', ['gem-1', 'gem-2'])),
      onAppEvent: vi.fn(() => () => {})
    }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    const zone = document.body.appendChild(document.createElement('div'))
    root = createRoot(zone)
    const rendre = (suivant: string | undefined): Promise<void> =>
      act(async () =>
        root?.render(
          createElement(ModelQuotaIndicator, {
            provider: suivant,
            comptes: claude,
            comptesGemini: true
          })
        )
      )
    await rendre(provider)
    await cliquer('model-quota-trigger')
    return { api, rendre }
  }
  const element = (id: string): HTMLElement | null =>
    document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const cliquer = (id: string): Promise<void> => act(async () => element(id)!.click())
  const puces = (classe: string): Array<string | undefined> =>
    Array.from(
      document.querySelectorAll<HTMLElement>(`.model-quota-popover .router-account-chip.${classe}`),
      (puce) => puce.dataset.testid
    )

  it('un seul cercle plein, le compte du modèle du fil ; les autres services en pointillés', async () => {
    const { rendre } = await ouvrir('claude')
    expect(puces('is-active')).toEqual(['model-quota-account-pro'])
    expect(puces('est-pour-un-autre-modele')).toEqual([
      'model-quota-chatgpt-account-gpt-1',
      'model-quota-gemini-account-gem-1'
    ])
    expect(element('model-quota-chatgpt-account-gpt-1')?.title).toBe(
      'gpt-1@exemple.fr · compte ChatGPT actif, pas utilisé par cette conversation'
    )

    // L'onglet ouvert ne change pas le modèle du fil : le cercle plein ne bouge pas.
    await cliquer('model-quota-provider-codex')
    expect(puces('is-active')).toEqual(['model-quota-account-pro'])

    await rendre('codex')
    expect(puces('is-active')).toEqual(['model-quota-chatgpt-account-gpt-1'])
    expect(puces('est-pour-un-autre-modele')).toEqual([
      'model-quota-account-pro',
      'model-quota-gemini-account-gem-1'
    ])
  })

  it('modèle du fil pas encore lu : aucun cercle plein, plutôt qu’un faux', async () => {
    await ouvrir(undefined)
    expect(puces('is-active')).toEqual([])
    expect(puces('est-pour-un-autre-modele')).toHaveLength(3)
  })

  it('le clic active le compte dans son service, cercle compris', async () => {
    const { api, rendre } = await ouvrir('claude')
    await cliquer('model-quota-chatgpt-account-gpt-2')
    expect(api.codexAccountSwitch).toHaveBeenCalledWith('gpt-2')
    expect(puces('est-pour-un-autre-modele')).toContain('model-quota-chatgpt-account-gpt-2')
    await rendre('codex')
    expect(puces('is-active')).toEqual(['model-quota-chatgpt-account-gpt-2'])
    await cliquer('model-quota-account-perso')
    expect(claude.onSelect).toHaveBeenCalledWith('perso')
  })

  it('le total ferme la popup, sous la zone qui défile', async () => {
    await ouvrir('claude')
    const total = element('model-quota-total')!
    expect(element('model-quota-popover')?.lastElementChild).toBe(total)
    expect(total.closest('.model-quota-defile')).toBeNull()
    expect(element('model-quota-marges')?.closest('.model-quota-defile')).not.toBeNull()
    expect(total.textContent).toBe('Total3 comptes mesurés · 1 vide5 h 45 %7 j 60 %')
  })

  it('un seul compte mesuré : aucun total, il répéterait sa ligne', async () => {
    await ouvrir('claude', [MARGES[1], MARGES[3]])
    expect(element('model-quota-marges')).not.toBeNull()
    expect(element('model-quota-total')).toBeNull()
  })
})

describe('totalDesComptes', () => {
  it('chaque fenêtre se moyenne sur les seuls comptes qui la publient', () => {
    expect(totalDesComptes(MARGES)).toEqual({
      comptes: 3,
      vides: 1,
      cinqHeures: 45,
      septJours: 60
    })
  })

  it('fenêtre publiée par personne : absente, jamais 0 %', () => {
    const total = totalDesComptes([
      { fournisseur: 'codex', compte: 'a', septJours: 10 },
      { fournisseur: 'codex', compte: 'b', septJours: 30 }
    ])
    expect(total?.cinqHeures).toBeUndefined()
    expect(total?.septJours).toBe(20)
  })

  it('moins de deux comptes mesurés : rien', () => {
    expect(totalDesComptes([])).toBeUndefined()
    expect(totalDesComptes([MARGES[1], MARGES[3]])).toBeUndefined()
  })
})
