// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Sans carte graphique, la vraie scène 3D ne se monte pas ; ce fichier ne regarde que l'en-tête.
vi.mock('react-force-graph-3d', () => ({ default: () => null }))

import { BehaviourView } from './components/BehaviourView'
import { CapabilitiesView } from './components/CapabilitiesView'
import { GraphView } from './components/GraphView'
import { KnowledgeView } from './components/KnowledgeView'
import { ObservatoryView } from './components/ObservatoryView'
import { SettingsView } from './components/SettingsView'
import { TaskManagerView } from './components/TaskManagerView'
import { WorktreeView } from './components/WorktreeView'

/**
 * CHAQUE VUE EST POSÉE DANS LE MÊME CADRE ET TITRÉE PAR LE MÊME COMPOSANT. Entrées qui doivent faire
 * échouer ce fichier : une vue qui décrit de nouveau son propre cadre (titre jamais à la même distance
 * des bords d'un onglet à l'autre), ou un `<h1>` fait main, hors de `ModuleHeader`.
 */
let racine: Root
let hote: HTMLElement

/** Tout canal existe ; rien n'a encore répondu : c'est l'état où une vue pose son cadre. */
const canalMuet = new Proxy(
  {},
  {
    get: (_cible, nom) =>
      String(nom).startsWith('on') ? () => () => undefined : () => new Promise(() => undefined)
  }
)

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('api', canalMuet)
  hote = document.createElement('div')
  document.body.append(hote)
  racine = createRoot(hote)
})
afterEach(async () => {
  await act(async () => racine.unmount())
  hote.remove()
  vi.unstubAllGlobals()
})

async function monter(vue: unknown): Promise<HTMLElement> {
  const proprietes = { active: true, kind: 'skills', onSectionChange: () => undefined }
  await act(async () =>
    racine.render(createElement(vue as ComponentType<typeof proprietes>, proprietes))
  )
  return hote.firstElementChild as HTMLElement
}
const titresHorsDuComposant = (): string[] =>
  [...hote.querySelectorAll('h1')]
    .filter((titre) => !titre.closest('.module-header'))
    .map((titre) => titre.outerHTML)

describe('le cadre de page partagé', () => {
  it.each([
    ['KnowledgeView', KnowledgeView, 'domain-shell'],
    ['SettingsView', SettingsView, 'domain-shell'],
    ['ObservatoryView', ObservatoryView, 'observatory-view'],
    ['TaskManagerView', TaskManagerView, 'task-manager-view'],
    ['WorktreeView', WorktreeView, 'worktree-tab']
  ])('%s est posée dedans', async (_nom, vue, propre) => {
    const cadre = await monter(vue)
    expect([...cadre.classList]).toEqual(expect.arrayContaining(['view-page', propre]))
  })
})

describe('le titre partagé', () => {
  it.each([
    ['GraphView', GraphView],
    ['ObservatoryView', ObservatoryView],
    ['CapabilitiesView', CapabilitiesView],
    ['BehaviourView', BehaviourView]
  ])('%s se titre par lui, et lui seul', async (_nom, vue) => {
    await monter(vue)
    expect(hote.querySelector('.module-header h1')?.textContent?.trim()).toBeTruthy()
    expect(titresHorsDuComposant()).toEqual([])
  })
})
