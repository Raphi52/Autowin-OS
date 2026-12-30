// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `App.tsx` lit ces deux constantes au chargement : elles se posent avant l'import.
vi.hoisted(() => {
  Object.assign(globalThis, { __BUILD_NUMBER__: '4321', __BUILD_SHA__: 'abc1234' })
})
vi.mock('./components/DecorDeFond', () => ({
  DecorDeFond: ({ actif }: { actif: boolean }) =>
    createElement('div', { 'data-testid': 'decor', 'data-actif': actif })
}))
vi.mock('./apparence/FondTableau', () => ({
  FondTableau: ({ visible }: { visible: boolean }) =>
    createElement('div', { 'data-testid': 'peinture', 'data-visible': visible })
}))
vi.mock('./components/HomeView', () => ({ HomeView: () => null }))
vi.mock('./components/ChatView', () => ({ ChatView: () => null }))
vi.mock('./components/ObservatoryView', () => ({ ObservatoryView: () => null }))
vi.mock('./components/TicketsView', () => ({ TicketsView: () => null }))
vi.mock('./components/WorkflowProfilesView', () => ({ WorkflowProfilesView: () => null }))
vi.mock('./components/KnowledgeView', () => ({
  KnowledgeView: (vue: { active: boolean; onCleanMemory: (brain: string) => void }) =>
    createElement('div', {
      'data-testid': 'savoir',
      'data-active': vue.active,
      onClick: () => vue.onCleanMemory('Métier')
    })
}))
vi.mock('./components/SettingsView', () => ({ SettingsView: () => null }))

import packageManifest from '../../../package.json'
import { choisirApparence } from './apparence/apparence'
import { MainApp } from './App'
import { choisirModeAccueil } from './ville/mode-accueil'

describe('coquille de l’application', () => {
  let racine: Root | null = null
  let page: HTMLElement

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => {
    await act(async () => racine?.unmount())
    racine = null
    document.body.replaceChildren()
    document.documentElement.removeAttribute('data-session')
    document.documentElement.removeAttribute('data-ecran')
    localStorage.clear()
    vi.unstubAllGlobals()
  })

  async function monter(affichage = { distante: false, telephone: false }): Promise<void> {
    vi.stubGlobal('api', {
      storageMigration: vi.fn().mockResolvedValue({}),
      completeStorageMigration: vi.fn().mockResolvedValue(true),
      appState: vi.fn(async () => ({ tab: 'accueil' })),
      appCommand: vi.fn().mockResolvedValue({ ok: true }),
      onAppEvent: vi.fn(() => vi.fn()),
      affichageSession: vi.fn().mockResolvedValue(affichage)
    })
    page = document.createElement('div')
    document.body.append(page)
    racine = createRoot(page)
    await act(async () => {
      racine!.render(createElement(MainApp))
      await new Promise((fin) => setTimeout(fin, 20))
    })
  }

  it.each([
    ['sur place', { distante: false, telephone: false }],
    ['à distance', { distante: true, telephone: false }],
    ['à distance, au téléphone', { distante: true, telephone: true }]
  ])('le décor 3D de l’Accueil reste affiché %s', async (_nom, affichage) => {
    await monter(affichage)
    // Témoin : la session est bien reçue, le décor n'est pas là faute de l'avoir lue.
    expect(document.documentElement.getAttribute('data-session')).toBe(
      affichage.distante ? 'distante' : null
    )
    expect(page.querySelector('[data-testid="decor"]')).not.toBeNull()
  })

  const ouvrir = (vue: string): Promise<void> =>
    act(async () => page.querySelector<HTMLElement>(`[data-testid="nav-${vue}"]`)!.click())
  const releve = (nom: string, donnee: string): string | null | undefined =>
    page.querySelector(`[data-testid="${nom}"]`)?.getAttribute(`data-${donnee}`)

  it('la coque dit quelle vue est ouverte, sous une classe fixe : c’est ce que lisent les thèmes', async () => {
    await monter()
    const coque = page.querySelector('.shell')!
    expect([...coque.classList].sort()).toEqual(['cosmic-outline', 'shell', 'theme-serious'])
    expect(coque.getAttribute('data-zone')).toBe('accueil')
    await ouvrir('knowledge')
    expect(coque.getAttribute('data-zone')).toBe('knowledge')
    expect(releve('savoir', 'active')).toBe('true')
    await ouvrir('accueil')
    expect(releve('savoir', 'active')).toBe('false')
  })

  it('nettoyer un Brain ouvre le Chat avec la demande qui le nomme', async () => {
    await monter()
    await ouvrir('knowledge')
    const recu = new Promise<string>((fin) =>
      window.addEventListener(
        'autowin:brainwash',
        (e) => fin((e as CustomEvent<{ prompt: string }>).detail.prompt),
        { once: true }
      )
    )
    await act(async () => page.querySelector<HTMLElement>('[data-testid="savoir"]')!.click())
    expect(page.querySelector('.shell')!.getAttribute('data-zone')).toBe('chat')
    expect(await recu).toContain('« Métier »')
  })

  it('le décor 3D ne se dessine que sur l’Accueil en mode village', async () => {
    await monter()
    expect(releve('decor', 'actif')).toBe('true')
    await ouvrir('knowledge')
    expect(releve('decor', 'actif')).toBe('false')
    await ouvrir('accueil')
    await act(async () => choisirModeAccueil('ville'))
    expect(releve('decor', 'actif')).toBe('false')
    await act(async () => choisirModeAccueil('village'))
    expect(releve('decor', 'actif')).toBe('true')
  })

  it('la peinture choisie ne se voit que hors de l’Accueil', async () => {
    await act(async () => choisirApparence({ fond: 'bouquet' }))
    await monter()
    expect(releve('peinture', 'visible')).toBeUndefined()
    await ouvrir('knowledge')
    expect(releve('peinture', 'visible')).toBe('true')
    await ouvrir('accueil')
    expect(releve('peinture', 'visible')).toBe('false')
  })

  it('le pied de barre dit la version, le numéro de build et le commit', async () => {
    await monter()
    const pied = page.querySelector('.rail-foot')?.textContent ?? ''
    for (const attendu of [packageManifest.version, '4321', 'abc1234']) {
      expect(pied).toContain(attendu)
    }
  })

  it('la marque s’écrit « Autowin OS » d’un seul tenant, avec son logo', async () => {
    await monter()
    const nom = page.querySelector('.brand-name')
    expect(nom?.textContent?.trim()).toBe('Autowin OS')
    expect(nom?.children).toHaveLength(0)
    expect(page.querySelector('img.brand-logo')?.getAttribute('src')).toContain(
      'autowin-logo-anneau-relief'
    )
  })
})
