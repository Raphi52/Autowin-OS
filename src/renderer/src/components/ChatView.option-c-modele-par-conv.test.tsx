// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'
import { OrchestratorModelSelector } from './OrchestratorModelSelector'
import type { RuntimeModel } from './chat-view-model'

const CATALOG: RuntimeModel[] = [
  {
    id: 'opus',
    provider: 'claude',
    model: 'claude-opus-5-5',
    label: 'Opus 5.5',
    reasoningEfforts: ['low', 'medium', 'high']
  },
  {
    id: 'sonnet',
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    label: 'Sonnet 4.6',
    reasoningEfforts: ['low', 'medium', 'high']
  },
  {
    id: 'gpt',
    provider: 'codex',
    model: 'gpt-5.4',
    label: 'GPT-5.4',
    reasoningEfforts: ['low', 'medium', 'high']
  }
]

const regler = async (): Promise<void> => {
  await act(async () => {
    await new Promise((fin) => setTimeout(fin, 0))
  })
}

async function ouvrirLeSelecteur(h: ChatHarness): Promise<void> {
  const details = h.container.querySelector(
    'details[data-testid="chat-orchestrator-model"]'
  ) as HTMLDetailsElement | null
  expect(details).not.toBeNull()
  await act(async () => {
    details!.open = true
    details!.dispatchEvent(new Event('toggle'))
  })
}

async function cliquer(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => (element as HTMLElement).click())
  await regler()
}

describe('ChatView — Option C : modèle gravé par conv, sous-agents, rappel en-tête et puce de liste', () => {
  beforeAll(installRafShim)
  let h: ChatHarness | null = null
  let standaloneRoot: Root | null = null
  let standaloneContainer: HTMLDivElement | null = null

  afterEach(async () => {
    await h?.unmount()
    h = null
    if (standaloneRoot) {
      await act(async () => standaloneRoot?.unmount())
      standaloneRoot = null
    }
    standaloneContainer?.remove()
    standaloneContainer = null
    window.localStorage.clear()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  function api(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return chatApi({
      models: vi.fn().mockResolvedValue(CATALOG),
      roles: vi.fn().mockResolvedValue({
        orchestrator: { provider: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium' }
      }),
      topology: vi.fn().mockResolvedValue({
        orchestrator: { provider: 'codex', modelId: 'gpt-5.4', reasoningEffort: 'medium' }
      }),
      conversationSetModel: vi.fn(
        async (_id: string, provider: string | null, model?: string, effort?: string) =>
          provider ? { provider, model, reasoningEffort: effort } : null
      ),
      conversationSetSubagentModel: vi.fn(
        async (_id: string, provider: string | null, model?: string, effort?: string) =>
          provider ? { provider, model, reasoningEffort: effort } : null
      ),
      setRole: vi.fn().mockResolvedValue({}),
      ...overrides
    })
  }

  it('grave immédiatement le modèle Chat et les sous-agents armés dès conversationsCreate à l’envoi', async () => {
    const createMock = vi.fn(async (input: Record<string, unknown>) => ({
      id: 'conv-neuf',
      title: String(input.title ?? 'Nouveau'),
      provider: String(input.provider ?? 'claude'),
      modeleChoisi: input.modeleChoisi,
      modeleSousAgents: input.modeleSousAgents,
      messages: [],
      updatedAt: Date.now()
    }))
    const mock = api({
      conversations: vi.fn().mockResolvedValue([]),
      conversationsCreate: createMock
    })
    h = await mountChat(mock)
    await regler()

    // Arme un modèle Chat (Opus 5.5 high) puis un modèle sous-agents (GPT-5.4 medium) sur « Nouveau fil ».
    await ouvrirLeSelecteur(h)
    const ongletClaude = document.body.querySelector('[data-testid="effort-matrix-onglet-claude"]')
    if (ongletClaude) await cliquer(ongletClaude)
    await cliquer(
      document.body.querySelector(
        '[data-testid="effort-matrix"] [role="radio"][data-effort="high"]'
      )
    )

    await ouvrirLeSelecteur(h)
    await cliquer(document.body.querySelector('[data-testid="model-select-cible-sous-agents"]'))
    const ongletCodex = document.body.querySelector('[data-testid="effort-matrix-onglet-codex"]')
    if (ongletCodex) await cliquer(ongletCodex)
    await cliquer(
      document.body.querySelector(
        '[data-testid="effort-matrix"] [role="radio"][data-effort="medium"]'
      )
    )

    await h.type('Bonjour Option C')
    await h.click('[data-testid="composer-send"]')
    await regler()

    expect(createMock).toHaveBeenCalledTimes(1)
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        modeleChoisi: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' },
        modeleSousAgents: { provider: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium' }
      })
    )
    // Déjà gravé par conversationsCreate : aucun appel redondant à conversationSetModel.
    expect(mock.conversationSetModel).not.toHaveBeenCalled()
    expect(mock.conversationSetSubagentModel).not.toHaveBeenCalled()

    // La puce modèle apparaît dans la liste et le rappel sous-agents apparaît en en-tête.
    const puce = h.container.querySelector('[data-testid="conv-modele-conv-neuf"]')
    expect(puce?.textContent).toBe('Opus 5.5')
    expect(puce?.getAttribute('title')).toContain('GPT-5.4')
    const rappel = h.container.querySelector('[data-testid="chat-runtime-sous-agents"]')
    expect(rappel?.textContent).toContain('GPT-5.4')
  })

  it('grave le modèle Chat courant dès la création d’une fenêtre en mosaïque', async () => {
    window.localStorage.setItem('autowin.chat.conversationsViewMode', 'mosaic')
    window.localStorage.setItem('autowin.chat.mosaicOpenIds', '[]')
    const createMock = vi.fn(async (input: Record<string, unknown>) => ({
      id: 'conv-mos',
      title: 'Nouvelle conversation',
      provider: String(input.provider ?? 'codex'),
      modeleChoisi: input.modeleChoisi,
      messages: [],
      updatedAt: Date.now()
    }))
    const mock = api({
      conversations: vi.fn().mockResolvedValue([]),
      conversationsCreate: createMock
    })
    h = await mountChat(mock)
    await regler()

    await h.click('.conv-new-row')
    await regler()

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        modeleChoisi: { provider: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium' }
      })
    )
    expect(h.container.querySelector('[data-testid="conv-modele-conv-mos"]')?.textContent).toBe(
      'GPT-5.4'
    )
  })

  it('signale un refus de modèle hors catalogue à la création (envoi normal et mosaïque) sans créer de fil', async () => {
    const createReject = vi
      .fn()
      .mockRejectedValue(new Error('Modèle hors catalogue : claude-inconnu'))
    const mock = api({
      conversations: vi.fn().mockResolvedValue([]),
      conversationsCreate: createReject
    })
    h = await mountChat(mock)
    await regler()

    await h.type('Premier essai')
    await h.click('[data-testid="composer-send"]')
    await regler()

    expect(createReject).toHaveBeenCalledTimes(1)
    expect(h.container.querySelectorAll('.conv-item')).toHaveLength(0)
    expect(h.textarea().value).toBe('Premier essai')
    expect(h.container.textContent).toContain('Modèle hors catalogue : claude-inconnu')

    // Même refus en mode mosaïque : aucune fenêtre ouverte et refus affiché.
    await h.unmount()
    h = null
    window.localStorage.setItem('autowin.chat.conversationsViewMode', 'mosaic')
    window.localStorage.setItem('autowin.chat.mosaicOpenIds', '[]')
    const createRejectMos = vi.fn().mockRejectedValue(new Error('Modèle inconnu en mosaïque'))
    const mockMos = api({
      conversations: vi.fn().mockResolvedValue([]),
      conversationsCreate: createRejectMos
    })
    h = await mountChat(mockMos)
    await regler()

    await h.click('.conv-new-row')
    await regler()

    expect(createRejectMos).toHaveBeenCalledTimes(1)
    expect(h.container.querySelectorAll('.conv-item')).toHaveLength(0)
    expect(h.container.textContent).toContain('Modèle inconnu en mosaïque')
  })

  it('permet de choisir et réinitialiser le modèle sous-agents par conv, avec rappel cliquable en en-tête', async () => {
    const mock = api({
      conversations: vi.fn().mockResolvedValue([
        {
          ...conversation('A'),
          modeleChoisi: { provider: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium' }
        }
      ])
    })
    h = await mountChat(mock)
    await h.click('.conv-pick')
    await regler()

    // Sans modeleSousAgents : aucun rappel en en-tête.
    expect(h.container.querySelector('[data-testid="chat-runtime-sous-agents"]')).toBeNull()

    // Ouvre le menu : deux onglets « Chat » et « Sous-agents ».
    await ouvrirLeSelecteur(h)
    const tabChat = document.body.querySelector('[data-testid="model-select-cible-chat"]')
    const tabSousAgents = document.body.querySelector(
      '[data-testid="model-select-cible-sous-agents"]'
    )
    expect(tabChat?.getAttribute('aria-selected')).toBe('true')
    expect(tabSousAgents?.getAttribute('aria-selected')).toBe('false')

    // Passe sur « Sous-agents » : la puce « Identique au chat » est active par défaut.
    await cliquer(tabSousAgents)
    const identiqueBtn = document.body.querySelector(
      '[data-testid="conv-subagent-identique-btn"]'
    ) as HTMLButtonElement | null
    expect(identiqueBtn).not.toBeNull()
    expect(identiqueBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(identiqueBtn?.disabled).toBe(true)

    // Épingle Claude Opus 5.5 (high) pour les sous-agents de cette conv.
    const ongletClaude = document.body.querySelector('[data-testid="effort-matrix-onglet-claude"]')
    if (ongletClaude) await cliquer(ongletClaude)
    await cliquer(
      document.body.querySelector(
        '[data-testid="effort-matrix"] [role="radio"][data-effort="high"]'
      )
    )

    expect(mock.conversationSetSubagentModel).toHaveBeenCalledWith(
      'A',
      'claude',
      'claude-opus-5-5',
      'high'
    )
    expect(mock.conversationSetModel).not.toHaveBeenCalled()
    expect(mock.setRole).not.toHaveBeenCalled()

    // Le rappel discret s'affiche maintenant à côté du sélecteur.
    const rappel = h.container.querySelector('[data-testid="chat-runtime-sous-agents"]')
    expect(rappel).not.toBeNull()
    expect(rappel?.textContent).toContain('Opus 5.5')

    // Un clic sur le rappel ouvre le menu DIRECTEMENT sur l'onglet « Sous-agents ».
    await cliquer(rappel)
    expect(
      document.body
        .querySelector('[data-testid="model-select-cible-sous-agents"]')
        ?.getAttribute('aria-selected')
    ).toBe('true')
    const identiqueRevenir = document.body.querySelector(
      '[data-testid="conv-subagent-identique-btn"]'
    ) as HTMLButtonElement | null
    expect(identiqueRevenir?.getAttribute('aria-pressed')).toBe('false')
    expect(identiqueRevenir?.disabled).toBe(false)

    // Revenir à « Identique au chat » envoie null et masque le rappel.
    await cliquer(identiqueRevenir)
    expect(mock.conversationSetSubagentModel).toHaveBeenLastCalledWith(
      'A',
      null,
      undefined,
      undefined
    )
    expect(h.container.querySelector('[data-testid="chat-runtime-sous-agents"]')).toBeNull()
  })

  describe('l’effort de la barre du haut ouvre la popup du modèle', () => {
    const effort = (): HTMLButtonElement | null | undefined =>
      h?.container.querySelector<HTMLButtonElement>('[data-testid="chat-effort"] .barre-fil-valeur')
    const popup = (): Element | null => document.body.querySelector('.model-select-menu')
    /** Un vrai clic : l'appui part d'abord, et c'est lui qui ferme les menus ouverts. */
    async function clicDeSouris(element: Element | null | undefined): Promise<void> {
      expect(element).toBeTruthy()
      await act(async () => {
        element!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      })
      await cliquer(element)
    }

    it('un clic l’ouvre sur « Chat », un second la referme, comme le nom du modèle', async () => {
      const mock = api()
      h = await mountChat(mock)
      await regler()
      expect(popup()).toBeNull()

      await clicDeSouris(effort())
      expect(popup()?.querySelector('[data-testid="effort-matrix"]')).toBeTruthy()
      expect(
        popup()
          ?.querySelector('[data-testid="model-select-cible-chat"]')
          ?.getAttribute('aria-selected')
      ).toBe('true')
      expect(document.body.querySelectorAll('.model-select-menu')).toHaveLength(1)

      await clicDeSouris(effort())
      expect(popup()).toBeNull()
      // Ouvrir ou fermer la popup ne change aucun réglage.
      expect(mock.conversationSetModel).not.toHaveBeenCalled()
      expect(mock.setRole).not.toHaveBeenCalled()
    })

    it('laisse passer l’appui : les autres menus ouverts se ferment', async () => {
      h = await mountChat(api())
      await regler()
      const appuis = vi.fn()
      document.addEventListener('pointerdown', appuis)
      await clicDeSouris(effort())
      document.removeEventListener('pointerdown', appuis)
      expect(appuis).toHaveBeenCalledTimes(1)
      expect(popup()).toBeTruthy()
    })

    it('un cran de la jauge règle le niveau sans ouvrir la popup', async () => {
      h = await mountChat(
        api({
          conversations: vi.fn().mockResolvedValue([
            {
              ...conversation('A'),
              modeleChoisi: { provider: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium' }
            }
          ])
        })
      )
      await h.click('.conv-pick')
      await regler()
      const crans = h.container.querySelectorAll('[data-testid="chat-effort"] .barre-fil-cran')
      await clicDeSouris(crans[2])
      expect(popup()).toBeNull()
      expect(effort()?.textContent).toBe('Élevé')
    })
  })

  describe('le dernier modèle de sous-agents choisi vaut pour les fils suivants', () => {
    const SONNET_LOW = { provider: 'claude', model: 'claude-sonnet-4-6', reasoningEffort: 'low' }
    const CLE = 'autowin.chat.modeleSousAgentsNouveauFil'
    const rappel = (): string | null | undefined =>
      h?.container.querySelector('[data-testid="chat-runtime-sous-agents"]')?.textContent

    /** Crée les fils comme le main : il grave les modèles reçus et les rend. */
    const creer = (): ReturnType<typeof vi.fn> => {
      let n = 0
      return vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        id: `neuf-${++n}`,
        messages: [],
        updatedAt: Date.now()
      }))
    }

    async function choisirPourLesSousAgents(effort: string): Promise<void> {
      await ouvrirLeSelecteur(h!)
      await cliquer(document.body.querySelector('[data-testid="model-select-cible-sous-agents"]'))
      const onglet = document.body.querySelector('[data-testid="effort-matrix-onglet-claude"]')
      if (onglet) await cliquer(onglet)
      await cliquer(
        document.body.querySelector(
          `[data-testid="effort-matrix"] [role="radio"][data-effort="${effort}"]`
        )
      )
    }

    async function envoyerDansUnFilNeuf(texte: string): Promise<void> {
      await h!.click('.conv-new-row')
      await regler()
      await h!.type(texte)
      await h!.click('[data-testid="composer-send"]')
      await regler()
    }

    it('reprend dans un fil neuf le modèle choisi dans un autre fil, puis dans le suivant', async () => {
      const create = creer()
      h = await mountChat(
        api({
          conversations: vi.fn().mockResolvedValue([conversation('A')]),
          conversationsCreate: create
        })
      )
      await h.click('.conv-pick')
      await regler()
      await choisirPourLesSousAgents('high')

      await h.click('.conv-new-row')
      await regler()
      // Annoncé avant le premier message, puis gravé à la création.
      expect(rappel()).toContain('Opus 5.5')

      const attendu = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' }
      await envoyerDansUnFilNeuf('Premier fil')
      await envoyerDansUnFilNeuf('Deuxième fil')
      expect(create.mock.calls.map(([input]) => input.modeleSousAgents)).toEqual([attendu, attendu])
    })

    it('le garde après un redémarrage de l’application', async () => {
      window.localStorage.setItem(CLE, JSON.stringify(SONNET_LOW))
      const create = creer()
      h = await mountChat(
        api({ conversations: vi.fn().mockResolvedValue([]), conversationsCreate: create })
      )
      await regler()
      expect(rappel()).toContain('Sonnet 4.6')
      await envoyerDansUnFilNeuf('Après redémarrage')
      expect(create.mock.calls[0][0].modeleSousAgents).toEqual(SONNET_LOW)
    })

    it('le reprend aussi dans une fenêtre neuve de la mosaïque', async () => {
      window.localStorage.setItem(CLE, JSON.stringify(SONNET_LOW))
      window.localStorage.setItem('autowin.chat.conversationsViewMode', 'mosaic')
      window.localStorage.setItem('autowin.chat.mosaicOpenIds', '[]')
      const create = creer()
      h = await mountChat(
        api({ conversations: vi.fn().mockResolvedValue([]), conversationsCreate: create })
      )
      await regler()
      await h.click('.conv-new-row')
      await regler()
      expect(create.mock.calls[0][0].modeleSousAgents).toEqual(SONNET_LOW)
    })

    it('« Identique au chat » choisi dans un fil vaut aussi pour les fils suivants', async () => {
      window.localStorage.setItem(CLE, JSON.stringify(SONNET_LOW))
      const create = creer()
      h = await mountChat(
        api({
          conversations: vi
            .fn()
            .mockResolvedValue([{ ...conversation('A'), modeleSousAgents: SONNET_LOW }]),
          conversationsCreate: create
        })
      )
      await h.click('.conv-pick')
      await regler()
      await ouvrirLeSelecteur(h)
      await cliquer(document.body.querySelector('[data-testid="model-select-cible-sous-agents"]'))
      await cliquer(document.body.querySelector('[data-testid="conv-subagent-identique-btn"]'))

      await envoyerDansUnFilNeuf('Comme le chat')
      expect(create.mock.calls[0][0]).not.toHaveProperty('modeleSousAgents')
      expect(window.localStorage.getItem(CLE)).toBeNull()
    })

    it('un changement refusé n’est pas retenu pour les fils suivants', async () => {
      const create = creer()
      h = await mountChat(
        api({
          conversations: vi.fn().mockResolvedValue([conversation('A')]),
          conversationsCreate: create,
          conversationSetSubagentModel: vi.fn().mockRejectedValue(new Error('refusé'))
        })
      )
      await h.click('.conv-pick')
      await regler()
      await choisirPourLesSousAgents('high')
      await envoyerDansUnFilNeuf('Après le refus')
      expect(create.mock.calls[0][0]).not.toHaveProperty('modeleSousAgents')
    })

    it.each([
      ['un modèle retiré du catalogue', JSON.stringify({ provider: 'claude', model: 'retiré' })],
      ['un effort que le modèle n’a plus', JSON.stringify({ ...SONNET_LOW, reasoningEffort: 'x' })]
    ])('%s ne bloque pas la création, et reste mémorisé', async (_cas, memorise) => {
      window.localStorage.setItem(CLE, memorise)
      const create = creer()
      h = await mountChat(
        api({ conversations: vi.fn().mockResolvedValue([]), conversationsCreate: create })
      )
      await regler()
      expect(rappel()).toBeUndefined()
      await envoyerDansUnFilNeuf('Sans ce modèle')
      expect(create.mock.calls[0][0]).not.toHaveProperty('modeleSousAgents')
      expect(window.localStorage.getItem(CLE)).toBe(memorise)
    })

    it.each(['{cassé', '"texte"', 'null', '{"provider":3}'])(
      'une mémoire illisible (%s) vaut « Identique au chat »',
      async (memorise) => {
        window.localStorage.setItem(CLE, memorise)
        const create = creer()
        h = await mountChat(
          api({ conversations: vi.fn().mockResolvedValue([]), conversationsCreate: create })
        )
        await regler()
        await envoyerDansUnFilNeuf('Mémoire abîmée')
        expect(create.mock.calls[0][0]).not.toHaveProperty('modeleSousAgents')
      }
    )
  })

  it('n’affiche pas de rappel en-tête si modeleSousAgents est identique au modèle Chat, et rend la puce liste + infobulle', async () => {
    const mock = api({
      conversations: vi.fn().mockResolvedValue([
        {
          ...conversation('MEME'),
          modeleChoisi: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' },
          modeleSousAgents: {
            provider: 'claude',
            model: 'claude-opus-5-5',
            reasoningEffort: 'high'
          }
        },
        {
          ...conversation('DIFF'),
          modeleChoisi: { provider: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium' },
          modeleSousAgents: {
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            reasoningEffort: 'low'
          }
        },
        {
          ...conversation('HORS_CAT'),
          modeleChoisi: { provider: 'claude', model: 'Claude Archive 3' }
        },
        {
          ...conversation('SANS')
        }
      ])
    })
    h = await mountChat(mock)
    await regler()

    // Liste à gauche : puce courte si modeleChoisi est présent, rien sinon.
    const puceMeme = h.container.querySelector('[data-testid="conv-modele-MEME"]')
    const puceDiff = h.container.querySelector('[data-testid="conv-modele-DIFF"]')
    const puceHorsCat = h.container.querySelector('[data-testid="conv-modele-HORS_CAT"]')
    const puceSans = h.container.querySelector('[data-testid="conv-modele-SANS"]')
    expect(puceMeme?.textContent).toBe('Opus 5.5')
    expect(puceMeme?.getAttribute('title')).not.toContain('Sous-agents')
    expect(puceDiff?.textContent).toBe('GPT-5.4')
    expect(puceDiff?.getAttribute('title')).toContain('Sonnet 4.6')
    expect(puceHorsCat?.textContent).toBe('Archive 3')
    expect(puceSans).toBeNull()

    // Ouvre MEME : même modèle Chat et Sous-agents → aucun rappel en-tête.
    await h.click('.conv-item[data-conversation-id="MEME"] .conv-pick')
    expect(h.container.querySelector('[data-testid="chat-runtime-sous-agents"]')).toBeNull()

    // Ouvre DIFF : modèle différent → rappel visible.
    await h.click('.conv-item[data-conversation-id="DIFF"] .conv-pick')
    expect(
      h.container.querySelector('[data-testid="chat-runtime-sous-agents"]')?.textContent
    ).toContain('Sonnet 4.6')
  })

  it('garde OrchestratorModelSelector rétrocompatible pour Routage quand sousAgents est absent', async () => {
    standaloneContainer = document.createElement('div')
    document.body.append(standaloneContainer)
    standaloneRoot = createRoot(standaloneContainer)
    await act(async () => {
      standaloneRoot?.render(
        createElement(OrchestratorModelSelector, {
          busy: false,
          catalogLoaded: true,
          models: CATALOG,
          binding: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' },
          pending: false,
          error: null,
          onSelect: vi.fn()
        })
      )
    })
    const details = standaloneContainer.querySelector('details') as HTMLDetailsElement
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })

    expect(document.body.querySelector('[data-testid="model-select-cibles"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="conv-subagent-model-identique"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="effort-matrix"]')).not.toBeNull()
  })
})
