// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { EtatDesDemandesRecues } from '../../main/board/demandes-entre-postes'

vi.mock('./components/ChatView', () => ({ ChatView: () => createElement('div') }))
vi.mock('./components/ObservatoryView', () => ({ ObservatoryView: () => null }))
vi.mock('./components/TicketsView', () => ({ TicketsView: () => null }))
vi.mock('./components/AgentStudioView', () => ({ AgentStudioView: () => null }))
vi.mock('./components/KnowledgeView', () => ({ KnowledgeView: () => null }))
vi.mock('./components/SettingsView', () => ({ SettingsView: () => null }))
// L'écran Équipe a SA section des demandes : seule la pastille de la navigation compte ici.
vi.mock('./components/EquipeView', () => ({ EquipeView: () => null }))

import { MainApp } from './App'

/**
 * La pastille des demandes reçues sur l'entrée CHAT du menu : les demandes se traitent en haut de la
 * liste des fils du chat. Entrées qui doivent faire échouer ce fichier : une pastille encore sur
 * l'entrée Équipe, absente de l'entrée Chat, ou présente sans demande en attente.
 */
const ATTENTE: EtatDesDemandesRecues = {
  demandes: [
    {
      compte: 'alice',
      nom: 'Alice Martin',
      id: 'd-1',
      texte: 'Peux-tu relancer les tests ?',
      cible: { conversationId: 'conv-42' },
      creeA: '2026-12-10T09:00:00.000Z',
      recueA: Date.parse('2026-12-10T09:00:05.000Z')
    }
  ],
  autorises: []
}

let racine: Root | null = null

async function monter(recues: EtatDesDemandesRecues): Promise<HTMLElement> {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      storageMigration: vi.fn().mockResolvedValue({}),
      completeStorageMigration: vi.fn().mockResolvedValue(true),
      appState: vi.fn(async () => ({ tab: 'chat' })),
      onAppEvent: vi.fn(() => vi.fn()),
      demandesRecues: vi.fn(async () => recues),
      onDemandesRecues: vi.fn(() => vi.fn())
    }
  })
  const hote = document.createElement('div')
  document.body.append(hote)
  racine = createRoot(hote)
  await act(async () => {
    racine?.render(createElement(MainApp))
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
  return hote
}

const pastilleDans = (vue: HTMLElement, entree: string): Element | null =>
  vue.querySelector(`[data-testid="nav-${entree}"] [data-testid="nav-equipe-demandes"]`)

describe('navigation : la pastille des demandes reçues', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    await act(async () => racine?.unmount())
    racine = null
    document.body.replaceChildren()
    localStorage.clear()
  })

  it('une demande en attente : la pastille est sur l’entrée Chat, plus sur l’entrée Équipe', async () => {
    const vue = await monter(ATTENTE)
    expect(pastilleDans(vue, 'chat')?.textContent).toBe('1')
    expect(pastilleDans(vue, 'equipe')).toBeNull()
  })

  it('aucune demande en attente : aucune pastille', async () => {
    const vue = await monter({ demandes: [], autorises: [] })
    expect(vue.querySelector('[data-testid="nav-equipe-demandes"]')).toBeNull()
  })
})
