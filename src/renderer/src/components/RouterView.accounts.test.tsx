// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RouterView } from './RouterView'

vi.mock('./OrchestratorModelSelector', () => ({
  OrchestratorModelSelector: (): null => null
}))

/** Multi-comptes Claude côté Routage : lister, basculer en un clic, ajouter, retirer. */

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

let container: HTMLDivElement
let root: Root

function mountWith(api: Record<string, unknown>): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      models: async () => [
        {
          id: 'claude/claude-opus-5',
          provider: 'claude',
          model: 'claude-opus-5',
          label: 'Claude Opus 5',
          dynamicallyLoaded: true,
          reasoningEfforts: []
        }
      ],
      providerStatus: async () => [{ provider: 'claude', status: 'authenticated', testable: true }],
      roles: async () => ({}),
      providerTest: vi.fn(),
      providerLogin: vi.fn(),
      onAppEvent: vi.fn(() => () => undefined),
      setProviderMode: vi.fn(),
      setRole: vi.fn(),
      ...api
    }
  })
}

const chips = (): HTMLButtonElement[] =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.router-account-chip'))

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('RouterView — comptes Claude', () => {
  it('affiche les comptes et marque l’actif', async () => {
    mountWith({
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [
          { id: 'default', displayName: 'prenom.nom@example.com', tier: 'team', active: true },
          { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: false }
        ]
      })
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    // Le titre nomme Claude : sans lui, la rangée Claude et la rangée Gemini se confondraient.
    expect(container.querySelector('.router-accounts-title')!.textContent).toBe('Comptes Claude')
    expect(chips().map((chip) => chip.textContent)).toEqual([
      'prenom.nom@example.comteam',
      'perso@gmail.commax'
    ])
    // L'actif est signalé ET non cliquable : rebasculer sur soi-même ne doit rien déclencher.
    expect(chips()[0].getAttribute('aria-pressed')).toBe('true')
    expect(chips()[0].disabled).toBe(true)
    expect(chips()[1].disabled).toBe(false)
  })

  it('bascule en UN clic et recharge les statuts (le badge d’auth ne doit pas rester périmé)', async () => {
    const claudeAccountSwitch = vi.fn(async () => ({
      activeId: 'compte-2',
      accounts: [
        { id: 'default', displayName: 'pro@example.com', tier: 'team', active: false },
        { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: true }
      ]
    }))
    const providerStatus = vi.fn(async () => [
      { provider: 'claude', status: 'authenticated', testable: true }
    ])
    mountWith({
      providerStatus,
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [
          { id: 'default', displayName: 'pro@example.com', tier: 'team', active: true },
          { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: false }
        ]
      }),
      claudeAccountSwitch
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const callsBefore = providerStatus.mock.calls.length
    await act(async () => {
      chips()[1].click()
    })
    await flush()

    expect(claudeAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(chips()[1].getAttribute('aria-pressed')).toBe('true')
    expect(chips()[0].disabled).toBe(false)
    // Changer de compte change l'identité du CLI : les statuts sont re-sollicités.
    expect(providerStatus.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('previent la barre de quota AVANT le re-test d’auth (qui dure plusieurs secondes)', async () => {
    let libererStatuts: () => void = () => undefined
    const providerStatus = vi.fn(
      async () =>
        await new Promise<{ provider: string; status: string; testable: boolean }[]>((resolve) => {
          libererStatuts = () =>
            resolve([{ provider: 'claude', status: 'authenticated', testable: true }])
        })
    )
    const stale = vi.fn()
    window.addEventListener('autowin:quotas-stale', stale)
    mountWith({
      providerStatus,
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [
          { id: 'default', displayName: 'pro@example.com', tier: 'team', active: true },
          { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: false }
        ]
      }),
      claudeAccountSwitch: async () => ({
        activeId: 'compte-2',
        accounts: [
          { id: 'default', displayName: 'pro@example.com', tier: 'team', active: false },
          { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: true }
        ]
      })
    })
    await act(async () => root.render(createElement(RouterView, {})))
    libererStatuts()
    await flush()

    await act(async () => {
      chips()[1].click()
    })
    await flush()

    // Le re-test d'auth est encore EN COURS : la barre de quota doit deja avoir ete prevenue.
    expect(stale).toHaveBeenCalled()
    libererStatuts()
    await flush()
    window.removeEventListener('autowin:quotas-stale', stale)
  })

  it('ajoute un compte (le login dédié est déclenché côté principal)', async () => {
    const claudeAccountAdd = vi.fn(async () => ({
      activeId: 'default',
      accounts: [
        { id: 'default', displayName: 'pro@example.com', tier: 'team', active: true },
        { id: 'compte-2', displayName: 'compte-2', tier: '', active: false }
      ]
    }))
    mountWith({
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [{ id: 'default', displayName: 'pro@example.com', tier: 'team', active: true }]
      }),
      claudeAccountAdd
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    expect(chips()).toHaveLength(1)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.router-account-add')!.click()
    })
    await flush()

    expect(claudeAccountAdd).toHaveBeenCalled()
    expect(chips()).toHaveLength(2)
  })

  it('n’offre pas de retirer le compte par défaut — c’est le seul repli', async () => {
    mountWith({
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [
          { id: 'default', displayName: 'pro@example.com', tier: 'team', active: true },
          { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: false }
        ]
      })
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const removes = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.router-account-remove')
    )
    expect(removes).toHaveLength(1)
    expect(removes[0].getAttribute('aria-label')).toContain('perso@gmail.com')
  })

  it('une IPC en échec laisse la liste précédente au lieu de vider l’écran', async () => {
    mountWith({
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [
          { id: 'default', displayName: 'pro@example.com', tier: 'team', active: true },
          { id: 'compte-2', displayName: 'perso@gmail.com', tier: 'max', active: false }
        ]
      }),
      claudeAccountSwitch: async () => {
        throw new Error('IPC morte')
      }
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()
    await act(async () => {
      chips()[1].click()
    })
    await flush()

    expect(chips()).toHaveLength(2)
    expect(chips()[0].getAttribute('aria-pressed')).toBe('true')
  })

  it('ne montre aucun bloc comptes pour un provider autre que Claude', async () => {
    mountWith({
      models: async () => [],
      providerStatus: async () => [{ provider: 'codex', status: 'authenticated', testable: true }],
      claudeAccounts: async () => ({ activeId: 'default', accounts: [] })
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    expect(container.querySelector('[data-provider="codex"] .router-accounts')).toBeNull()
  })

  it('deux comptes de MÊME email restent distinguables par leur niveau', async () => {
    mountWith({
      claudeAccounts: async () => ({
        activeId: 'default',
        accounts: [
          {
            id: 'default',
            displayName: 'prenom.nom@example.com',
            tier: 'team',
            active: true
          },
          {
            id: 'compte-2',
            displayName: 'prenom.nom@example.com',
            tier: 'max',
            active: false
          }
        ]
      })
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const tiers = Array.from(container.querySelectorAll<HTMLElement>('.router-account-tier')).map(
      (node) => node.textContent
    )
    expect(tiers).toEqual(['team', 'max'])
    // Le nom seul ne suffit plus a les separer : c'est bien la pastille qui porte la distinction.
    expect(chips()[0].textContent).not.toBe(chips()[1].textContent)
  })

  it('coche « autre personne » sur une carte, sans re-tester les connexions', async () => {
    const comptes = (marque: boolean) => ({
      activeId: 'default',
      accounts: [
        { id: 'default', displayName: 'pro@example.com', tier: 'team', active: true },
        {
          id: 'compte-2',
          displayName: 'collegue@example.com',
          tier: 'team',
          active: false,
          autrePersonne: marque
        }
      ]
    })
    const claudeAccountAutrePersonne = vi.fn(async () => comptes(true))
    const providerStatus = vi.fn(async () => [
      { provider: 'claude', status: 'authenticated', testable: true }
    ])
    mountWith({
      providerStatus,
      claudeAccounts: async () => comptes(false),
      claudeAccountAutrePersonne
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()

    const caseDe = (id: string): HTMLInputElement =>
      container.querySelector<HTMLInputElement>(
        `[data-testid="claude-account-autrui-${id}"] input`
      )!
    expect(caseDe('compte-2').checked).toBe(false)
    expect(caseDe('compte-2').getAttribute('aria-label')).toBe(
      'collegue@example.com appartient à une autre personne'
    )
    const callsBefore = providerStatus.mock.calls.length
    await act(async () => {
      caseDe('compte-2').click()
    })
    await flush()

    expect(claudeAccountAutrePersonne).toHaveBeenCalledWith('compte-2', true)
    expect(caseDe('compte-2').checked).toBe(true)
    expect(caseDe('default').checked).toBe(false)
    // Ni le compte actif ni sa session ne changent : les statuts ne sont pas re-sollicités.
    expect(providerStatus.mock.calls.length).toBe(callsBefore)
  })
})

/**
 * Comptes Gemini (agy) : la même rangée de cartes que Claude, sur les canaux `agyAccounts*`.
 * Une seule session Gemini pour toute l'app : la bascule est REFUSÉE pendant un tour Gemini, et ce
 * refus doit se lire en clair (pas l'enveloppe technique d'Electron, pas un catch muet).
 */
describe('RouterView — comptes Gemini', () => {
  const deuxComptes = (actif: string): Record<string, unknown> => ({
    activeId: actif,
    addPending: false,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@gmail.com',
        email: 'perso@gmail.com',
        tier: 'gratuit',
        active: actif === 'default'
      },
      {
        id: 'compte-2',
        displayName: 'abonne@gmail.com',
        email: 'abonne@gmail.com',
        tier: 'payant',
        active: actif === 'compte-2'
      },
      {
        id: 'compte-3',
        displayName: 'autre@gmail.com',
        email: 'autre@gmail.com',
        tier: '',
        active: actif === 'compte-3'
      }
    ]
  })
  const statutGemini = async (): Promise<unknown[]> => [
    { provider: 'agy', status: 'authenticated', testable: true }
  ]
  const bloc = (): HTMLElement | null =>
    container.querySelector<HTMLElement>('[data-provider="agy"] [data-testid="agy-accounts"]')
  const cartes = (): HTMLButtonElement[] =>
    Array.from(bloc()?.querySelectorAll<HTMLButtonElement>('.router-account-chip') ?? [])
  const croix = (): HTMLButtonElement[] =>
    Array.from(bloc()?.querySelectorAll<HTMLButtonElement>('.router-account-remove') ?? [])

  async function monter(api: Record<string, unknown>): Promise<void> {
    mountWith({ models: async () => [], providerStatus: statutGemini, ...api })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()
  }

  it('liste les comptes sous un titre propre à Gemini, niveau en puce, actif mis en avant', async () => {
    await monter({ agyAccounts: async () => deuxComptes('compte-2') })

    expect(bloc()!.querySelector('.router-accounts-title')!.textContent).toBe('Comptes Gemini')
    expect(bloc()!.closest('.router-accounts-list')).toBeNull()
    expect(bloc()!.querySelector('.router-accounts-list')).not.toBeNull()
    expect(cartes().map((carte) => carte.textContent)).toEqual([
      'perso@gmail.comgratuit',
      'abonne@gmail.compayant',
      // Niveau inconnu (« ») : aucune puce plutôt qu'une puce vide.
      'autre@gmail.com'
    ])
    expect(cartes()[1].className).toContain('is-active')
    expect(cartes()[1].getAttribute('aria-pressed')).toBe('true')
    expect(cartes()[1].disabled).toBe(true)
    expect(cartes()[0].disabled).toBe(false)
    expect(cartes()[0].title).toBe('perso@gmail.com')
    // Ni le compte par défaut ni le compte actif ne se retirent : seul compte-3 a sa croix.
    expect(croix().map((bouton) => bouton.getAttribute('aria-label'))).toEqual([
      'Retirer autre@gmail.com'
    ])
    expect(bloc()!.textContent).toContain('Un seul compte Gemini actif pour toute l’app')
    // Le bloc Claude, s'il était là, ne porterait pas ce titre : il n'existe pas sans fournisseur Claude.
    expect(container.querySelector('[data-testid="claude-accounts"]')).toBeNull()
  })

  it('bascule en un clic et re-teste les statuts', async () => {
    const agyAccountSwitch = vi.fn(async () => deuxComptes('default'))
    const providerStatus = vi.fn(statutGemini)
    await monter({
      providerStatus,
      agyAccounts: async () => deuxComptes('compte-2'),
      agyAccountSwitch
    })

    const avant = providerStatus.mock.calls.length
    await act(async () => {
      cartes()[0].click()
    })
    await flush()

    expect(agyAccountSwitch).toHaveBeenCalledWith('default')
    expect(cartes()[0].getAttribute('aria-pressed')).toBe('true')
    expect(cartes()[1].disabled).toBe(false)
    expect(providerStatus.mock.calls.length).toBeGreaterThan(avant)
  })

  it('ajoute un compte : connexion en cours annoncée, la carte active redevient cliquable', async () => {
    const enAttente = { ...deuxComptes('default'), addPending: true }
    const agyAccountAdd = vi.fn(async () => enAttente)
    await monter({ agyAccounts: async () => deuxComptes('default'), agyAccountAdd })

    expect(bloc()!.querySelector('[role="status"]')).toBeNull()
    await act(async () => {
      bloc()!.querySelector<HTMLButtonElement>('.router-account-add')!.click()
    })
    await flush()

    expect(agyAccountAdd).toHaveBeenCalled()
    expect(bloc()!.querySelector('[role="status"]')!.textContent).toContain('Connexion en cours')
    // La session de la carte active a été rangée pour la connexion : la cliquer abandonne l'ajout
    // et la reprend. Désactivée, elle laissait l'utilisateur sans retour si le terminal est fermé.
    expect(cartes()[0].getAttribute('aria-pressed')).toBe('true')
    expect(cartes()[0].disabled).toBe(false)
  })

  it('retire un compte rangé par sa croix', async () => {
    const agyAccountRemove = vi.fn(async () => ({
      ...deuxComptes('compte-2'),
      accounts: (deuxComptes('compte-2').accounts as unknown[]).slice(0, 2)
    }))
    await monter({ agyAccounts: async () => deuxComptes('compte-2'), agyAccountRemove })

    await act(async () => {
      croix()[0].click()
    })
    await flush()

    expect(agyAccountRemove).toHaveBeenCalledWith('compte-3')
    expect(cartes()).toHaveLength(2)
    expect(croix()).toHaveLength(0)
  })

  it('le refus pendant un tour Gemini se lit en clair, la liste reste en place', async () => {
    const refus =
      'Changement de compte Gemini refusé : Gemini (agy) travaille encore (1 processus : agy). ' +
      'Réessaie quand le tour Gemini en cours est fini.'
    await monter({
      agyAccounts: async () => deuxComptes('compte-2'),
      // Le rejet tel qu'Electron 44 le livre au renderer depuis un `ipcMain.handle` qui lève.
      agyAccountSwitch: async () => {
        throw new Error(`Error invoking remote method 'os:agyAccounts:switch': Error: ${refus}`)
      }
    })
    await act(async () => {
      cartes()[0].click()
    })
    await flush()

    const alerte = container.querySelector<HTMLElement>('[data-testid="agy-account-error"]')
    expect(alerte!.getAttribute('role')).toBe('alert')
    expect(alerte!.className).toBe('router-account-error')
    expect(alerte!.textContent).toBe(`Action impossible : ${refus}`)
    expect(cartes()).toHaveLength(3)
    expect(cartes()[1].getAttribute('aria-pressed')).toBe('true')
    // L'échec Gemini ne s'affiche pas sous les comptes Claude.
    expect(container.querySelector('[data-testid="claude-account-error"]')).toBeNull()
  })

  it('un échec de lecture de la liste est dit, pas avalé', async () => {
    await monter({
      agyAccounts: async () => {
        throw new Error(
          "Error invoking remote method 'os:agyAccounts:list': Error: coffre illisible"
        )
      }
    })

    expect(container.querySelector('[data-testid="agy-account-error"]')!.textContent).toBe(
      'Action impossible : coffre illisible'
    )
  })

  it('pendant la première lecture (agy models, 2 à 3 s), la rangée le dit au lieu de rester vide', async () => {
    let rendre: (charge: Record<string, unknown>) => void = () => undefined
    await monter({
      agyAccounts: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          rendre = resolve
        })
    })

    const lecture = bloc()!.querySelector('[data-testid="agy-accounts-lecture"]')
    expect(lecture!.getAttribute('role')).toBe('status')
    expect(lecture!.textContent).toContain('Lecture des comptes Gemini…')
    expect(cartes()).toHaveLength(0)

    await act(async () => rendre(deuxComptes('compte-2')))
    await flush()

    expect(bloc()!.querySelector('[data-testid="agy-accounts-lecture"]')).toBeNull()
    expect(cartes()).toHaveLength(3)
  })

  it('relit la liste quand le principal annonce un changement (compte revenu du terminal)', async () => {
    // Tous les abonnés reçoivent l'événement, comme le pont réel : Réglages écoute les rôles, et
    // les comptes Gemini ont leur propre abonnement.
    const ecouteurs: Array<(event: { type: string; scope?: string }) => void> = []
    const agyAccounts = vi
      .fn()
      .mockResolvedValueOnce({
        ...deuxComptes('default'),
        accounts: (deuxComptes('default').accounts as unknown[]).slice(0, 1)
      })
      .mockResolvedValue(deuxComptes('default'))
    await monter({
      agyAccounts,
      onAppEvent: vi.fn((callback: (typeof ecouteurs)[number]) => {
        ecouteurs.push(callback)
        return () => undefined
      })
    })
    expect(cartes()).toHaveLength(1)

    await act(async () => {
      for (const ecouteur of ecouteurs) ecouteur({ type: 'refresh', scope: 'agyAccounts' })
    })
    await flush()

    expect(cartes()).toHaveLength(3)
  })
})

/**
 * Comptes ChatGPT (Codex) : la même rangée de cartes, sur les canaux `codexAccounts*`, sous la
 * carte ChatGPT. Un compte = un dossier de session ; l'identité vient du CLI (`account/read`).
 */
describe('RouterView — comptes ChatGPT', () => {
  const deuxComptes = (actif: string): Record<string, unknown> => ({
    activeId: actif,
    accounts: [
      {
        id: 'default',
        displayName: 'raphael@example.com',
        email: 'raphael@example.com',
        tier: 'prolite',
        active: actif === 'default'
      },
      {
        id: 'compte-2',
        displayName: 'perso@example.com',
        email: 'perso@example.com',
        tier: 'plus',
        active: actif === 'compte-2'
      }
    ]
  })
  const bloc = (): HTMLElement | null =>
    container.querySelector<HTMLElement>('[data-provider="codex"] [data-testid="codex-accounts"]')
  const cartes = (): HTMLButtonElement[] =>
    Array.from(bloc()?.querySelectorAll<HTMLButtonElement>('.router-account-chip') ?? [])

  async function monter(api: Record<string, unknown>): Promise<void> {
    mountWith({
      models: async () => [],
      providerStatus: async () => [{ provider: 'codex', status: 'authenticated', testable: true }],
      ...api
    })
    await act(async () => root.render(createElement(RouterView, {})))
    await flush()
  }

  it('liste les comptes sous « Comptes ChatGPT », forfait en puce, croix sauf sur le compte par défaut', async () => {
    await monter({ codexAccounts: async () => deuxComptes('default') })

    expect(bloc()!.querySelector('.router-accounts-title')!.textContent).toBe('Comptes ChatGPT')
    expect(cartes().map((carte) => carte.textContent)).toEqual([
      'raphael@example.comprolite',
      'perso@example.complus'
    ])
    expect(cartes()[0].getAttribute('aria-pressed')).toBe('true')
    expect(bloc()!.querySelectorAll('.router-account-remove')).toHaveLength(1)
    expect(bloc()!.querySelector('.router-account-add')!.textContent).toBe('+ Ajouter un compte')
  })

  it('bascule en un clic, ajoute par le bouton : la liste rendue par le principal s’affiche', async () => {
    const codexAccountSwitch = vi.fn(async () => deuxComptes('compte-2'))
    const codexAccountAdd = vi.fn(async () => deuxComptes('compte-2'))
    await monter({
      codexAccounts: async () => deuxComptes('default'),
      codexAccountSwitch,
      codexAccountAdd
    })

    await act(async () => {
      cartes()[1].click()
    })
    await flush()
    expect(codexAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(cartes()[1].getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      bloc()!.querySelector<HTMLButtonElement>('.router-account-add')!.click()
    })
    await flush()
    expect(codexAccountAdd).toHaveBeenCalled()
  })

  it('pendant la première lecture, la rangée le dit ; un échec est dit en clair', async () => {
    await monter({ codexAccounts: () => new Promise(() => undefined) })
    expect(bloc()!.querySelector('[data-testid="codex-accounts-lecture"]')!.textContent).toContain(
      'Lecture des comptes ChatGPT…'
    )

    act(() => root.unmount())
    root = createRoot(container)
    await monter({
      codexAccounts: async () => {
        throw new Error("Error invoking remote method 'os:codexAccounts:list': Error: disque plein")
      }
    })
    expect(container.querySelector('[data-testid="codex-account-error"]')!.textContent).toBe(
      'Action impossible : disque plein'
    )
  })

  it('un Autowin sans ces canaux n’affiche pas de rangée ChatGPT', async () => {
    await monter({})
    expect(container.querySelector('[data-provider="codex"]')).not.toBeNull()
    expect(bloc()).toBeNull()
  })
})
