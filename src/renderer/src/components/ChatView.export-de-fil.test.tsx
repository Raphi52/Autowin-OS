// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ChatView } from './ChatView'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

/**
 * EXPORTER UN FIL AVEC SON PLAN, IMPORTER CELUI D'UN COLLÈGUE — les deux gestes de l'écran.
 * L'entrée du menu « ⋮ » d'un fil appelle l'export et dit où est le fichier ; le bouton du pied de
 * liste importe, dit ce qu'il reste à faire, puis OUVRE le fil importé. Un pont absent (preload
 * d'avant redémarrage) se dit, comme pour les autres entrées du menu.
 */
describe('ChatView — exporter et importer un fil avec son plan', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0)
    })
  })

  let container: HTMLDivElement | null = null
  let root: Root | null = null

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    container?.remove()
    root = null
    container = null
    vi.restoreAllMocks()
  })

  const conversation = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: `Conversation ${id}`,
    provider: 'codex',
    messages: [],
    updatedAt: 1,
    ...extra
  })

  function api(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      conversations: vi.fn().mockResolvedValue([conversation('A')]),
      conversation: vi.fn().mockResolvedValue(conversation('B')),
      conversationRuns: vi.fn().mockResolvedValue([]),
      listRuns: vi.fn().mockResolvedValue([]),
      runTrace: vi.fn().mockResolvedValue(null),
      topology: vi.fn().mockResolvedValue({
        orchestrator: { provider: 'codex', modelId: 'gpt', reasoningEffort: 'auto' }
      }),
      models: vi.fn().mockResolvedValue([{ id: 'gpt', provider: 'codex', model: 'gpt' }]),
      roles: vi.fn().mockResolvedValue({ orchestrator: { provider: 'codex', model: 'gpt' } }),
      onAppEvent: vi.fn(() => vi.fn()),
      onPilotEvent: vi.fn(() => vi.fn()),
      setActiveConversation: vi.fn(),
      ...overrides
    }
  }

  async function mount(mockApi: Record<string, unknown>): Promise<void> {
    Object.defineProperty(window, 'api', { configurable: true, value: mockApi })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(ChatView))
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  async function ouvrirMenu(titre: string): Promise<void> {
    const carte = [...container!.querySelectorAll<HTMLButtonElement>('.conv-pick')].find((b) =>
      b.textContent?.includes(titre)
    )
    if (!carte) throw new Error(`conversation « ${titre} » absente de la liste`)
    await act(async () =>
      carte.parentElement?.querySelector<HTMLButtonElement>('.conv-menu-trigger')!.click()
    )
  }

  const avis = (): string =>
    document.querySelector('[data-testid="chat-workflow-notice"]')?.textContent ?? ''

  async function cliquer(bouton: HTMLButtonElement): Promise<void> {
    await act(async () => {
      bouton.click()
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
  }

  it('exporte le fil depuis son menu et dit où est le fichier et ce qui reste ici', async () => {
    const filsExporter = vi.fn().mockResolvedValue({
      ok: true,
      chemin: 'C:\\Docs\\Refonte.autowin-fil',
      fils: 19,
      plan: { titre: 'Refonte', lots: 35, faits: 15 },
      nonPublies: [{ rang: 15, titre: 'Écrans' }]
    })
    await mount(api({ filsExporter }))
    await ouvrirMenu('Conversation A')
    const entree = document.querySelector<HTMLButtonElement>('[data-testid="conv-menu-exporter"]')
    expect(entree, 'aucune entrée « Exporter » dans le menu du fil').not.toBeNull()
    expect(entree!.textContent).toContain('Exporter avec son plan…')
    await cliquer(entree!)
    expect(filsExporter).toHaveBeenCalledWith('A')
    expect(avis()).toContain('Exporté dans C:\\Docs\\Refonte.autowin-fil : 19 fil(s).')
    expect(avis()).toContain('Lots 15 en cours')
  })

  it('importe le fil d’un collègue depuis le pied de liste, puis l’ouvre', async () => {
    const conversations = vi
      .fn()
      .mockResolvedValueOnce([conversation('A')])
      .mockResolvedValue([conversation('A'), conversation('B', { updatedAt: 5 })])
    const filsImporter = vi.fn().mockResolvedValue({
      ok: true,
      depart: 'B',
      fils: 3,
      poste: 'collegue',
      plan: { titre: 'Refonte', lots: 3, faits: 1 },
      dossier: 'C:\\Depot',
      code: 'a-tirer'
    })
    const setActiveConversation = vi.fn()
    await mount(api({ conversations, filsImporter, setActiveConversation }))
    const bouton = container!.querySelector<HTMLButtonElement>('[data-testid="conv-importer-fil"]')
    expect(bouton, 'aucun bouton d’import dans le pied de liste').not.toBeNull()
    await cliquer(bouton!)
    expect(filsImporter).toHaveBeenCalledTimes(1)
    expect(avis()).toContain('Importé du poste de collegue : 3 fil(s).')
    expect(avis()).toContain('fais un git pull dans C:\\Depot')
    expect(setActiveConversation).toHaveBeenLastCalledWith('B')
  })

  it('dit pourquoi un import a échoué', async () => {
    const filsImporter = vi.fn().mockRejectedValue(new Error('fichier abîmé'))
    await mount(api({ filsImporter }))
    await cliquer(container!.querySelector<HTMLButtonElement>('[data-testid="conv-importer-fil"]')!)
    expect(avis()).toContain('fichier abîmé')
  })

  it('dit qu’il faut redémarrer quand le pont manque', async () => {
    await mount(api())
    await ouvrirMenu('Conversation A')
    await cliquer(document.querySelector<HTMLButtonElement>('[data-testid="conv-menu-exporter"]')!)
    expect(avis()).toContain('Autowin doit redémarrer')
  })
})
