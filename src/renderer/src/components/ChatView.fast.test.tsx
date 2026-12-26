// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appliquerLangue } from '../langue'
import { CLE_DERNIERE_CONVERSATION } from './derniere-conversation'
import { ouvrirChezLeCollegue, reinitialiserCollegueChoisi } from './chat-collegue-choisi'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'
import { RouterView } from './RouterView'

const astra = {
  id: 'codex:astra',
  provider: 'codex',
  model: 'gpt-6.3-astra',
  label: 'GPT-6.3 Astra',
  supportsFast: true,
  fastCompatible: true,
  reasoningEfforts: ['high']
}
const opus = {
  ...astra,
  id: 'claude:opus',
  provider: 'claude',
  model: 'claude-opus-5-5',
  label: 'Opus 5.5'
}
const fil = (id: string, provider: string, model: string) => ({
  ...conversation(id),
  modeleChoisi: { provider, model, reasoningEffort: 'high' }
})

const bouton = '.barre-fil .chat-vitesse'
const menu = '.chat-vitesse-menu'
const routage = '.router-provider[data-provider="codex"] .router-speed'
function choix(zone: string, nom: string): HTMLButtonElement {
  const cible = [...document.querySelectorAll<HTMLButtonElement>(zone + ' button')].find(
    (b) => b.textContent === nom
  )
  expect(cible, zone + ' · ' + nom).toBeDefined()
  return cible!
}
async function clic(zone: string, nom: string): Promise<void> {
  await act(async () => choix(zone, nom).click())
}

describe('Vitesse préférée dans l’en-tête du chat', () => {
  beforeAll(installRafShim)
  let h: ChatHarness
  let reglages: Root | undefined
  afterEach(async () => {
    await act(async () => reglages?.unmount())
    reglages = undefined
    await h?.unmount()
    reinitialiserCollegueChoisi()
    localStorage.removeItem(CLE_DERNIERE_CONVERSATION)
    appliquerLangue('fr')
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  async function monter(fastMode = false) {
    const modeles = [
      { ...astra },
      { ...opus },
      { ...astra, id: 'codex:lent', model: 'lent', label: 'Modèle lent', supportsFast: false },
      { ...opus, id: 'claude:autre', model: 'autre' }
    ]
    const etats = [
      { provider: 'codex', status: 'authenticated', testable: true, fastMode },
      { provider: 'claude', status: 'authenticated', testable: true, fastMode: false }
    ]
    const lire = vi.fn(async () => structuredClone(etats))
    const ecrire = vi.fn(async (provider: string, fast: boolean) => {
      etats.find((etat) => etat.provider === provider)!.fastMode = fast
      return { mode: 'active', fastMode: fast || undefined }
    })
    const ecoutes = new Set<(e: { type: string; scope: string }) => void>()
    const rafraichir = async (scope = 'roles'): Promise<void> => {
      await act(async () => ecoutes.forEach((f) => f({ type: 'refresh', scope })))
    }
    const api = chatApi({
      conversations: async () => [
        fil('A', 'codex', astra.id),
        fil('B', 'claude', opus.model),
        fil('C', 'codex', 'lent'),
        fil('D', 'codex', 'autre'),
        { ...fil('E', 'claude', opus.model), claudeAccountId: 'second' }
      ],
      models: async () => structuredClone(modeles),
      roles: async () => ({
        orchestrator: { provider: 'codex', model: astra.model, reasoningEffort: 'high' }
      }),
      providerStatus: lire,
      setProviderFastMode: ecrire,
      claudeAccounts: async () => ({
        activeId: 'principal',
        accounts: [{ id: 'principal', displayName: 'Principal' }]
      }),
      conversationSetModel: vi.fn(),
      setRole: vi.fn(),
      claudeAccountSwitch: vi.fn(),
      onAppEvent: (f: (e: { type: string; scope: string }) => void) => {
        ecoutes.add(f)
        return () => ecoutes.delete(f)
      }
    })
    h = await mountChat(api)
    return { api, etats, ecrire, lire, modeles, rafraichir }
  }
  async function ouvrirRoutage(): Promise<void> {
    reglages = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => reglages!.render(<RouterView />))
  }
  const vitesse = (): HTMLButtonElement => h.container.querySelector<HTMLButtonElement>(bouton)!
  const aller = (id: string): Promise<void> =>
    h.click('[data-conversation-id="' + id + '"] .conv-pick')
  async function ouvrirModeles(): Promise<void> {
    const selecteur = h.container.querySelector<HTMLDetailsElement>(
      '[data-testid="chat-orchestrator-model"]'
    )!
    await act(async () => {
      selecteur.open = true
      selecteur.dispatchEvent(new Event('toggle'))
    })
  }

  it('fil neuf puis existant, explique le coût avant écriture et synchronise les deux écrans dans les deux sens', async () => {
    const { api, ecrire } = await monter()
    await ouvrirRoutage()
    expect(vitesse()?.textContent).toBe('Standard')
    expect(document.querySelector('.router-view .chat-vitesse')).toBeNull()
    await h.click(bouton)
    const aide = document.getElementById(choix(menu, 'Fast').getAttribute('aria-describedby')!)!
    expect(aide.textContent).toMatch(/quota/)
    expect(aide.textContent).toMatch(
      /prochain appel.*tous les fils et agents.*ChatGPT.*compatibles/
    )
    expect(ecrire).not.toHaveBeenCalled()
    await clic(menu, 'Fast')
    expect(vitesse().textContent).toBe('Fast')
    expect(choix(routage, 'Fast').getAttribute('aria-pressed')).toBe('true')
    await aller('A')
    const modele = () =>
      ['.barre-fil summary', '[data-testid="chat-effort"] .barre-fil-valeur']
        .map((s) => h.container.querySelector(s)?.textContent)
        .join(' ')
    expect(modele()).toMatch(/Astra.*Élevé/)
    expect(vitesse().textContent).toBe('Fast')
    await h.click(bouton)
    await clic(menu, 'Standard')
    expect(choix(routage, 'Standard').getAttribute('aria-pressed')).toBe('true')
    expect(vitesse().textContent).toBe('Standard')
    await clic(routage, 'Fast')
    expect(vitesse().textContent).toBe('Fast')
    await clic(routage, 'Standard')
    expect(vitesse().textContent).toBe('Standard')
    expect(ecrire.mock.calls).toEqual([
      ['codex', true],
      ['codex', false],
      ['codex', true],
      ['codex', false]
    ])
    expect(modele()).toMatch(/Astra.*Élevé/)
    for (const action of ['conversationSetModel', 'setRole', 'claudeAccountSwitch', 'pilotChat']) {
      expect(api[action]).not.toHaveBeenCalled()
    }
  })

  it('ne reprend pas Fast sur un autre fournisseur, un modèle incompatible, inconnu ou un compte épinglé différent', async () => {
    const { ecrire } = await monter(true)
    await aller('A')
    expect(vitesse()?.textContent).toBe('Fast')
    await aller('B')
    expect(vitesse().textContent).toBe('Standard')
    await h.click(bouton)
    expect(document.querySelector(menu)?.textContent).toContain('crédits payants hors abonnement')
    await act(async () => appliquerLangue('en'))
    expect(document.querySelector(menu)?.textContent).toMatch(
      /paid credits.*all threads and agents.*Claude/
    )
    await clic(menu, 'Fast')
    expect(ecrire).toHaveBeenCalledWith('claude', true)
    for (const id of ['C', 'D', 'E']) {
      await aller(id)
      expect(vitesse().textContent).toBe('Standard')
      expect(vitesse().disabled).toBe(true)
      await h.click(bouton)
      expect(document.querySelector(menu)).toBeNull()
    }
    await aller('A')
    expect(vitesse().textContent).toBe('Fast')
    expect(ecrire).toHaveBeenCalledTimes(1)
  })

  it('garde les comptes Gemini dans les deux écrans et réserve Fast au fournisseur autorisé', async () => {
    const { api, etats, modeles, rafraichir, ecrire } = await monter()
    modeles.push({
      ...astra,
      provider: 'agy',
      id: 'agy:hydrogen',
      model: 'hydrogen',
      label: 'Gemini Hydrogen',
      supportsFast: false,
      fastCompatible: false
    })
    etats.push({ provider: 'agy', status: 'authenticated', testable: true, fastMode: false })
    let actif = 'initial'
    api.agyAccounts = async () => ({
      activeId: actif,
      addPending: false,
      accounts: [{ id: actif, displayName: actif, active: true }]
    })
    await rafraichir()
    await ouvrirRoutage()
    await h.click(bouton)
    await clic(menu, 'Fast')
    await ouvrirModeles()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="effort-matrix-onglet-agy"]')!.click()
    })
    const comptes = () =>
      ['conv-gemini', 'agy'].map(
        (zone) =>
          document.querySelector(`[data-testid="${zone}-accounts"] [aria-pressed="true"]`)
            ?.textContent
      )
    expect(comptes()).toEqual(['initial', 'initial'])
    actif = 'second'
    await rafraichir('agyAccounts')
    expect(comptes()).toEqual(['second', 'second'])
    expect(document.querySelector('[data-provider="agy"] .router-speed')).toBeNull()
    expect(vitesse().textContent).toBe('Fast')
    expect(choix(routage, 'Fast').getAttribute('aria-pressed')).toBe('true')
    expect(ecrire.mock.calls).toEqual([['codex', true]])
  })

  it('ferme le choix au clavier, à la sortie du fil et chez un collègue', async () => {
    const { ecrire } = await monter()
    await h.click(bouton)
    expect(document.activeElement).toBe(choix(menu, 'Standard'))
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(document.querySelector(menu)).toBeNull()
    expect(document.activeElement).toBe(vitesse())
    await h.click(bouton)
    await aller('A')
    expect(document.querySelector(menu)).toBeNull()
    await h.click(bouton)
    act(() => ouvrirChezLeCollegue({ compte: 'ailleurs', conversationId: null, nouveau: true }))
    expect(document.querySelector(menu)).toBeNull()
    expect(vitesse()).toBeNull()
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('le curseur différé du fil ne reprend pas le clavier au menu déjà ouvert', async () => {
    const { ecrire } = await monter()
    const rappels: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((rappel) => rappels.push(rappel))
    await aller('A')
    await h.click(bouton)
    const standard = choix(menu, 'Standard')
    expect(document.activeElement).toBe(standard)
    await act(async () => rappels.splice(0).forEach((rappel) => rappel(performance.now())))
    expect(document.activeElement === standard).toBe(true)
    await clic(menu, 'Fast')
    expect(ecrire).toHaveBeenCalledWith('codex', true)
  })

  it('suit le modèle choisi dans la grille du même fil sans effacer la préférence du fournisseur', async () => {
    const { api, ecrire } = await monter(true)
    await aller('A')
    api.conversationSetModel = async (
      _id: string,
      provider: string,
      model: string,
      reasoningEffort: string
    ) => ({ provider, model, reasoningEffort })
    async function selectionner(model: string): Promise<void> {
      await ouvrirModeles()
      const cran = document.querySelector<HTMLButtonElement>(
        `[data-row="codex:${model}"] [data-effort="high"]`
      )
      expect(cran).not.toBeNull()
      await act(async () => cran!.click())
    }
    expect(vitesse().textContent).toBe('Fast')
    await selectionner('lent')
    expect(vitesse().textContent).toBe('Standard')
    expect(vitesse().disabled).toBe(true)
    await selectionner(astra.model)
    expect(vitesse().textContent).toBe('Fast')
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('conserve le choix confirmé si la sauvegarde échoue ou si la relecture le contredit', async () => {
    const { ecrire, lire, etats } = await monter(true)
    ecrire.mockRejectedValueOnce(new Error('écriture impossible'))
    await h.click(bouton)
    await clic(menu, 'Standard')
    expect(vitesse().textContent).toBe('Fast')
    expect(document.querySelector(menu + ' [role="alert"]')?.textContent).toContain(
      'écriture impossible'
    )
    lire.mockResolvedValueOnce(structuredClone(etats))
    await clic(menu, 'Standard')
    expect(vitesse().textContent).toBe('Fast')
    expect(document.querySelector(menu + ' [role="alert"]')?.textContent).toContain('non confirmée')
    await clic(menu, 'Standard')
    expect(vitesse().textContent).toBe('Standard')
    expect(document.querySelector(menu)).toBeNull()
  })

  it('verrouille le fournisseur pendant la sauvegarde et ignore son retour tardif sur un autre fil', async () => {
    const { ecrire, etats } = await monter()
    await ouvrirRoutage()
    let terminer!: () => void
    ecrire.mockImplementationOnce(async () => {
      await new Promise<void>((fin) => {
        terminer = fin
      })
      etats[0].fastMode = true
      return { mode: 'active', fastMode: true }
    })
    await h.click(bouton)
    await clic(menu, 'Fast')
    await clic(menu, 'Fast')
    await clic(routage, 'Fast')
    expect(vitesse().textContent).toBe('Standard')
    expect(ecrire).toHaveBeenCalledTimes(1)
    await aller('B')
    await act(async () => terminer())
    expect(vitesse().textContent).toBe('Standard')
    expect(document.querySelector(menu)).toBeNull()
    await aller('A')
    expect(vitesse().textContent).toBe('Fast')
  })

  it('retire Fast dès la perte du droit même à modèle identique, puis le repropose après réautorisation', async () => {
    const { modeles, rafraichir, ecrire } = await monter(true)
    await ouvrirRoutage()
    expect(vitesse()?.textContent).toBe('Fast')
    await h.click(bouton)
    for (const droit of [false, undefined]) {
      Object.assign(modeles[0], { supportsFast: droit })
      await rafraichir()
      expect(vitesse().textContent).toBe('Standard')
      expect(vitesse().disabled).toBe(true)
      expect(document.querySelector(menu)).toBeNull()
      expect(choix(routage, 'Fast').disabled).toBe(true)
      expect(choix(routage, 'Fast').getAttribute('aria-pressed')).toBe('false')
    }
    modeles[0].supportsFast = true
    await rafraichir()
    expect(vitesse().textContent).toBe('Fast')
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('invalide le droit dès le changement de compte, avant la réponse du nouveau catalogue', async () => {
    const { api, etats, modeles, rafraichir, ecrire } = await monter()
    etats[1].fastMode = true
    await rafraichir()
    await aller('B')
    await ouvrirRoutage()
    await h.click(bouton)
    expect(vitesse().textContent).toBe('Fast')
    let terminer!: () => void
    const reponse = new Promise<void>((fin) => {
      terminer = fin
    })
    api.claudeAccounts = async () => ({
      activeId: 'second',
      accounts: [{ id: 'second', displayName: 'Second', active: true }]
    })
    api.models = async () => {
      await reponse
      return modeles.map((m) => ({ ...m, supportsFast: undefined }))
    }
    await rafraichir('claudeAccounts')
    expect(vitesse().textContent).toBe('Standard')
    expect(vitesse().disabled).toBe(true)
    expect(document.querySelector(menu)).toBeNull()
    await act(async () => terminer())
    expect(vitesse().disabled).toBe(true)
    expect(
      document.querySelector('[data-testid="claude-accounts"] [aria-pressed="true"]')?.textContent
    ).toBe('Second')
    expect(choix('[data-provider="claude"] .router-speed', 'Fast').disabled).toBe(true)
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('ne réutilise pas le statut précédent entre le retour du catalogue et celui du fournisseur', async () => {
    const { lire, etats, rafraichir, ecrire } = await monter(true)
    expect(vitesse().textContent).toBe('Fast')
    let terminer!: () => void
    lire.mockImplementationOnce(async () => {
      await new Promise<void>((fin) => {
        terminer = fin
      })
      return [{ ...etats[0], status: 'expired' }]
    })
    await rafraichir()
    expect(vitesse().textContent).toBe('Standard')
    expect(vitesse().disabled).toBe(true)
    await act(async () => terminer())
    expect(vitesse().disabled).toBe(true)
    await rafraichir()
    expect(vitesse().textContent).toBe('Fast')
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('ne propose pas Fast à un compte déconnecté malgré une ancienne capacité positive dans le catalogue', async () => {
    const { etats, rafraichir, ecrire } = await monter(true)
    await ouvrirRoutage()
    for (const status of ['expired', 'absent']) {
      etats[0].status = status
      await rafraichir()
      expect(vitesse().disabled).toBe(true)
      expect(vitesse().textContent).toBe('Standard')
      expect(choix(routage, 'Fast').disabled).toBe(true)
      expect(choix(routage, 'Standard').getAttribute('aria-pressed')).toBe('true')
    }
    expect(ecrire).not.toHaveBeenCalled()
  })

  it('tient compte d’une déconnexion signalée par la relecture de la préférence', async () => {
    const { etats } = await monter()
    await ouvrirRoutage()
    await h.click(bouton)
    etats[0].status = 'expired'
    await clic(menu, 'Fast')
    expect(vitesse().textContent).toBe('Standard')
    expect(vitesse().disabled).toBe(true)
    expect(choix(routage, 'Fast').disabled).toBe(true)
    expect(choix(routage, 'Fast').getAttribute('aria-pressed')).toBe('false')
  })

  it('ne laisse pas une ancienne lecture du chat écraser une confirmation plus récente de Routage', async () => {
    const { lire, etats, rafraichir } = await monter()
    await aller('A')
    expect(vitesse().getAttribute('aria-label')).toContain('ChatGPT')
    const avant = structuredClone(etats)
    let terminer!: () => void
    lire.mockImplementationOnce(async () => {
      await new Promise<void>((fin) => {
        terminer = fin
      })
      return avant
    })
    await rafraichir()
    await ouvrirRoutage()
    await clic(routage, 'Fast')
    expect(vitesse().textContent).toBe('Fast')
    await act(async () => terminer())
    expect(vitesse().textContent).toBe('Fast')
    expect(choix(routage, 'Fast').getAttribute('aria-pressed')).toBe('true')
  })
})
