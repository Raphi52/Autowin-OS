// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeView } from './HomeView'
import type { Conv } from './chat-view-types'
import { oublierLesDecisions } from './decisions-en-attente'
import { CLE_TUILES_SORTIES, oublierTuilesSorties } from '../quartier/quartier-tuiles'
import { HOME_WIDGET_IDS } from './home-layout'

/** La tuile « Conversations » et le compteur « À décider » de l'accueil lisent la même liste. */
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const question = (id: string, title: string, depuis: number): Conv => ({
  id,
  title,
  provider: 'claude',
  updatedAt: depuis,
  messageCount: 2,
  lastMessageRole: 'assistant',
  lastAssistantStatus: 'completed',
  lastAssistantAsksUser: true,
  questionOuverte: {
    question: `Question de ${title} ?`,
    depuis,
    decision: {
      question: `Question de ${title} ?`,
      options: [{ libelle: 'Oui' }, { libelle: 'Non' }]
    }
  }
})
let fils: Conv[] = []
let app: (e: Record<string, unknown>) => void = () => undefined

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = []

beforeEach(() => {
  // Toutes les tuiles sorties de leurs tours : ces tests portent sur leur contenu et leur place.
  window.localStorage.setItem(CLE_TUILES_SORTIES, JSON.stringify(HOME_WIDGET_IDS))
  oublierTuilesSorties()
  ;(window as unknown as { innerWidth: number }).innerWidth = 1440
  ;(window as unknown as { innerHeight: number }).innerHeight = 900
  ;(window as unknown as { api: unknown }).api = {
    taskManagerSnapshot: vi.fn(async () => ({ tasks: [], alerts: [] })),
    outlookSnapshot: vi.fn(async () => ({ ok: true, mails: [], evenements: [] })),
    conversations: vi.fn(async () => fils),
    onAppEvent: (ecoute: typeof app) => {
      app = ecoute
      return () => undefined
    }
  }
  fils = []
  oublierLesDecisions()
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.container.remove()
  }
  window.localStorage.clear()
})

async function mount(onNavigate?: (d: string) => void): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  await act(async () => {
    root.render(createElement(HomeView, { active: true, onNavigate }))
  })
  return container
}

const tuile = (c: HTMLDivElement): HTMLElement =>
  c.querySelector('[data-testid="home-widget-conversations"]') as HTMLElement

describe('accueil — widget conversations', () => {
  it('remplace le hublot : aucune tuile hublot ne subsiste', async () => {
    const c = await mount()
    expect(c.querySelector('[data-testid="home-widget-hublot"]')).toBeNull()
    expect(tuile(c)).not.toBeNull()
  })

  it('la tuile et le compteur annoncent le même nombre ; un tour fini n’y est pas', async () => {
    fils = [
      question('conv-9', 'Baseline', 2_000),
      question('conv-1577', 'Widget', 1_000),
      { ...question('conv-3', 'Fini', 500), lastAssistantAsksUser: undefined }
    ]
    const c = await mount()
    const lignes = [...tuile(c).querySelectorAll<HTMLElement>('[data-testid="home-conversation"]')]
    expect(lignes.map((l) => l.dataset.convId)).toEqual(['conv-1577', 'conv-9'])
    expect(tuile(c).querySelector('.home-tile__count')?.textContent).toBe('2')
    expect(c.querySelector('[data-testid="decisions-compte"]')?.textContent).toBe('2')
  })

  it('sans question : tuile vide et aucun compteur', async () => {
    const c = await mount()
    expect(tuile(c).textContent).toContain('Aucune question en attente')
    expect(c.querySelector('[data-testid="decisions-bouton"]')).toBeNull()
  })

  it('une question répondue ailleurs quitte la tuile', async () => {
    fils = [question('conv-9', 'Baseline', 2_000), question('conv-1577', 'Widget', 1_000)]
    const c = await mount()
    fils = [fils[0]]
    await act(async () => {
      app({ type: 'refresh', scope: 'conversations' })
      await new Promise((resolve) => setTimeout(resolve, 1_100))
    })
    expect(tuile(c).querySelector('.home-tile__count')?.textContent).toBe('1')
    expect(tuile(c).textContent).toContain('Baseline')
  })

  it('un clic ouvre LA conversation cliquée et bascule sur le chat', async () => {
    fils = [question('conv-9', 'Baseline', 2_000), question('conv-1577', 'Widget', 1_000)]
    const navigations: string[] = []
    const ouvertes: unknown[] = []
    const ecoute = (e: Event): void => {
      ouvertes.push((e as CustomEvent).detail)
    }
    window.addEventListener('autowin:open-conversation', ecoute)
    const c = await mount((d) => navigations.push(d))
    const cible = tuile(c).querySelectorAll<HTMLButtonElement>(
      '[data-testid="home-conversation"]'
    )[1]
    await act(async () => cible.click())
    window.removeEventListener('autowin:open-conversation', ecoute)
    expect(ouvertes).toEqual(['conv-9'])
    expect(navigations).toEqual(['chat'])
  })
})
