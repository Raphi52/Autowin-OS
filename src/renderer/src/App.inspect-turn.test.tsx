// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./components/ChatView', () => ({
  ChatView: ({
    onInspectTurn
  }: {
    onInspectTurn: (target: { conversationId: string; turnId: string }) => void
  }) =>
    createElement(
      'button',
      {
        type: 'button',
        onClick: () => onInspectTurn({ conversationId: 'conv-7', turnId: 'turn-8' })
      },
      'Inspecter ce tour'
    )
}))
vi.mock('./components/ObservatoryView', () => ({
  ObservatoryView: ({ focus }: { focus?: { conversationId: string; turnId: string } }) =>
    createElement('output', null, focus ? `${focus.conversationId}:${focus.turnId}` : 'sans cible')
}))
vi.mock('./components/GraphView', () => ({ GraphView: () => null }))
vi.mock('./components/WorkflowProfilesView', () => ({
  WorkflowProfilesView: ({ active }: { active: boolean }) =>
    createElement('output', { 'data-testid': 'workflow-profiles-stub' }, `Workflows ${active}`)
}))
vi.mock('./components/CapabilitiesView', () => ({ CapabilitiesView: () => null }))
vi.mock('./components/BehaviourView', () => ({ BehaviourView: () => null }))

import { MainApp } from './App'

describe('App inspect-turn navigation', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(() => document.body.replaceChildren())

  it('opens Observatory with the exact conversation and turn focus', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        storageMigration: vi.fn().mockResolvedValue({}),
        completeStorageMigration: vi.fn().mockResolvedValue(true),
        appCommand: vi.fn().mockResolvedValue({ ok: true }),
        onAppEvent: vi.fn(() => vi.fn())
      }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(MainApp))
      await Promise.resolve()
    })

    // L'application ouvre desormais sur l'ACCUEIL, et les vues sont montees a la demande : `ChatView`
    // n'existe donc pas encore, ni son bouton. On y navigue d'abord, comme le ferait quelqu'un.
    // Ce que le test verifie -- inspecter un tour ouvre l'Observatoire sur le bon focus -- est inchange.
    await act(async () => {
      ;(container.querySelector('[data-testid="nav-chat"]') as HTMLButtonElement).click()
    })

    const inspect = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Inspecter ce tour'
    ) as HTMLButtonElement
    expect(inspect).toBeDefined()
    await act(async () => inspect.click())

    expect(container.querySelector('output')?.textContent).toBe('conv-7:turn-8')
    expect(container.querySelector('.nav-item.active')?.textContent).toContain('Observatory')
    await act(async () => root.unmount())
  })

  it('renders exactly the canonical product destinations', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        storageMigration: vi.fn().mockResolvedValue({}),
        completeStorageMigration: vi.fn().mockResolvedValue(true),
        onAppEvent: vi.fn(() => vi.fn())
      }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(MainApp))
      await Promise.resolve()
    })

    // Dans le menu de navigation seulement : « Apparence », en bas, ouvre une popup, pas un écran.
    const navItems = [...container.querySelectorAll('.nav .nav-item')]
    const expectedLabels = [
      // L'Accueil ouvre la liste : c'est la vue d'ouverture de l'application, pas un ecran accessoire.
      'Accueil',
      'Chat',
      'Workflows',
      'Knowledge',
      'Observatory',
      'Task Manager',
      'Worktrees',
      // Tickets n'est plus un écran : un onglet du Board, et sa veille un bloc de Maintenance.
      // Carte des besoins (2026-10-22), placée avant Maintenance dans navigation.ts.
      // Renommée « Carte du projet », puis « Board » : même identifiant `besoins`.
      'Board',
      // L'ancienne vue Tests, renommée Maintenance : même identifiant `tests`.
      'Maintenance',
      'Agents distants',
      'Settings'
    ]
    expect(navItems).toHaveLength(expectedLabels.length)
    expectedLabels.forEach((label, index) => expect(navItems[index].textContent).toContain(label))
    for (const id of [
      'accueil',
      'chat',
      'workflows',
      'knowledge',
      'observatory',
      'task-manager',
      'worktree',
      'besoins',
      'tests',
      'agents-distants',
      'settings'
    ]) {
      expect(container.querySelector(`[data-testid="nav-${id}"]`)).not.toBeNull()
    }
    // Les écrans Équipe et Agent Studio sont supprimés.
    expect(container.querySelector('[data-testid="nav-equipe"]')).toBeNull()
    expect(container.querySelector('[data-testid="nav-agent-studio"]')).toBeNull()
    await act(async () => root.unmount())
  })

  // Routage a quitté Agent Studio pour Settings (2026-10-15 : « la view Routage il faut
  // la mettre dans Settings ») : l'ancien nom « router » doit donc ouvrir Settings sur la vue
  // Routage, et non plus Agent Studio (cf. LEGACY_LOCATIONS de src/shared/navigation.ts).
  it('opens Settings on the Routage view when an agent navigates to the legacy Router target', async () => {
    let emitAppEvent: ((event: { type: string; tab?: string }) => void) | undefined
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        storageMigration: vi.fn().mockResolvedValue({}),
        completeStorageMigration: vi.fn().mockResolvedValue(true),
        onAppEvent: vi.fn((listener) => {
          emitAppEvent = listener
          return vi.fn()
        })
      }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(MainApp))
      await Promise.resolve()
    })

    await act(async () => emitAppEvent?.({ type: 'navigate', tab: 'router' }))

    expect(container.querySelector('.nav-item.active')?.textContent).toContain('Settings')
    expect(container.querySelector('.router-view')).not.toBeNull()
    await act(async () => root.unmount())
  })
})
