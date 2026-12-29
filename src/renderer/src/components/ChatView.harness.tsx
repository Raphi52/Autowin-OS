// Harnais partagé des tests de la vue Chat (montage réel de `ChatView` sur happy-dom).
// Extrait pour que chaque levier ait son fichier de test sans recopier 90 lignes de mocks IPC.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import { ChatView } from './ChatView'
import { installerLecteurDuFil } from './lecteur-du-fil.harness'

export const conversation = (id: string, messages: unknown[] = []): Record<string, unknown> => ({
  id,
  title: `Conversation ${id}`,
  provider: 'codex',
  messages,
  updatedAt: 1
})

export function chatApi(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversations: vi.fn().mockResolvedValue([conversation('A')]),
    // Palette `/` deduite des skills installees : ChatView lit ce canal au montage. Sans le stub,
    // les 14 fichiers de test de la vue tombaient tous sur « capabilityControls is not a function ».
    capabilityControls: vi.fn().mockResolvedValue([]),
    conversationRuns: vi.fn().mockResolvedValue([]),
    fichesDuFil: vi.fn().mockResolvedValue([]),
    listRuns: vi.fn().mockResolvedValue([]),
    deleteConversationRun: vi.fn().mockResolvedValue({ ok: true, kind: 'deleted' }),
    deleteRun: vi.fn().mockResolvedValue({ ok: true }),
    runTrace: vi.fn().mockResolvedValue(null),
    readNodeFile: vi.fn(async (path: string) => ({ path, content: '' })),
    topology: vi.fn().mockResolvedValue({
      orchestrator: { provider: 'codex', modelId: 'gpt', reasoningEffort: 'auto' }
    }),
    models: vi.fn().mockResolvedValue([{ id: 'gpt', provider: 'codex', model: 'gpt' }]),
    roles: vi.fn().mockResolvedValue({ orchestrator: { provider: 'codex', model: 'gpt' } }),
    onAppEvent: vi.fn(() => vi.fn()),
    onPilotEvent: vi.fn(() => vi.fn()),
    setActiveConversation: vi.fn(),
    conversationsCreate: vi.fn(),
    pilotChat: vi.fn().mockResolvedValue({ ok: true }),
    markResponseDisplayed: vi.fn().mockResolvedValue(undefined),
    cancelPilotChat: vi.fn().mockResolvedValue(undefined),
    injectDirective: vi.fn().mockResolvedValue({ ok: true }),
    orchestrate: vi.fn().mockResolvedValue({ ok: true }),
    cancelOrchestration: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }
}

/**
 * Laisse passer `n` images, l'une après l'autre. Une durée fixe (« 20 ms ») expire avant la fin d'une
 * chaîne d'images dès que le poste est chargé ; ici chaque image attend celle que le produit a
 * demandée avant elle.
 */
export async function passerImages(n = 8): Promise<void> {
  for (let i = 0; i < n; i += 1)
    await new Promise<void>((fin) => window.requestAnimationFrame(() => fin()))
}

/** Avance l'horloge simulée (`vi.useFakeTimers()` posée avant le montage) de `ms`. */
export async function avancerHorloge(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

export interface ChatHarness {
  container: HTMLDivElement
  type: (value: string) => Promise<void>
  click: (selector: string) => Promise<void>
  unmount: () => Promise<void>
  textarea: () => HTMLTextAreaElement
}

export function installRafShim(): void {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // rAF ET cAF doivent être shimés ENSEMBLE : un rAF rendu par setTimeout produit un id de
  // timer, qu'un cancelAnimationFrame natif ne connaît pas. Shimer seulement rAF rendait donc
  // TOUT cleanup d'animation frame inopérant sous test — un effet démonté continuait de tirer
  // (ack de notice envoyé après unmount, et attribué au montage suivant).
  Object.defineProperty(window, 'requestAnimationFrame', {
    configurable: true,
    writable: true, // l'horloge simulée doit pouvoir les remplacer
    value: (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0)
  })
  Object.defineProperty(window, 'cancelAnimationFrame', {
    configurable: true,
    writable: true, // l'horloge simulée doit pouvoir les remplacer
    value: (handle: number) => window.clearTimeout(handle)
  })
}

/**
 * La liste se dessine par tranches après son premier rendu : attend que le fil `dernierId`, le plus
 * bas de la liste, soit dessiné. Borné : une liste qui ne le dessine jamais fait échouer l'assertion
 * qui suit, au lieu de bloquer le test.
 */
export async function attendreLaListe(container: HTMLElement, dernierId: string): Promise<void> {
  for (let tour = 0; tour < 500; tour += 1) {
    if (container.querySelector(`.conv-item[data-conversation-id="${dernierId}"]`)) return
    await act(async () => {
      await new Promise((fin) => setTimeout(fin, 10))
    })
  }
}

export async function mountChat(
  mockApi: Record<string, unknown>,
  props: Record<string, unknown> = {}
): Promise<ChatHarness> {
  Object.defineProperty(window, 'api', { configurable: true, value: mockApi })
  // Sans mise en page, le fil entier « tient à l'écran » : ses tranches anciennes se rendent.
  installerLecteurDuFil()
  const container = document.createElement('div')
  document.body.append(container)
  let root: Root | null = createRoot(container)
  await act(async () => {
    root?.render(createElement(ChatView, props))
    await Promise.resolve()
    await Promise.resolve()
  })
  const textarea = (): HTMLTextAreaElement =>
    container.querySelector('textarea') as HTMLTextAreaElement
  return {
    container,
    textarea,
    async type(value: string) {
      const el = textarea()
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
        setter?.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      })
    },
    async click(selector: string) {
      const element = container.querySelector(selector) as HTMLElement
      if (!element) throw new Error(`sélecteur introuvable : ${selector}`)
      await act(async () => element.click())
    },
    async unmount() {
      if (root) await act(async () => root?.unmount())
      root = null
      container.remove()
    }
  }
}
