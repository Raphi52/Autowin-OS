// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TravauxNonPublies } from './TravauxNonPublies'

/**
 * Le panneau MONTRE un travail avant qu'on en décide : supprimer, écraser ou trancher un conflit n'y ont
 * pas leur place. On clique donc TOUT ce qu'il propose et on relève chaque appel fait à l'application.
 * Réintégrer est permis : c'est retenter la publication, rien n'est détruit.
 */
const PERMIS = [
  'getTravauxNonPublies',
  'getRapportRetention',
  'getPatchTravailNonPublie',
  'retryWorktreeRecovery'
]
let root: Root | undefined

afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
})

globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('aucun bouton du panneau n’appelle autre chose que lire et réintégrer', async () => {
  const reponses: Record<string, unknown> = {
    getTravauxNonPublies: [{ agentId: 'run-7', date: '2026-08-20', fichiers: ['a.ts'] }],
    getRapportRetention: { examines: 2, reportees: 0, sansPerte: ['s1'], aTrancher: ['p1'] },
    getPatchTravailNonPublie: { patch: '+ ligne', tronque: false },
    retryWorktreeRecovery: { state: 'blocked', detail: 'motif' }
  }
  const appeles = new Set<string>()
  const api = new Proxy(
    {},
    {
      get: (_cible, nom) => async () => {
        appeles.add(String(nom))
        return reponses[String(nom)]
      }
    }
  )
  Object.defineProperty(window, 'api', { configurable: true, value: api })
  const hote = document.body.appendChild(document.createElement('div'))
  root = createRoot(hote)
  const onFermer = vi.fn()
  await act(async () => root!.render(createElement(TravauxNonPublies, { onFermer })))

  // Réintégrer appartient à l'utilisateur, après lecture : l'ouverture du panneau ne fait que lire.
  expect([...appeles].sort()).toEqual(['getRapportRetention', 'getTravauxNonPublies'])

  const cliques = new Set<string>()
  // Un clic peut en faire apparaître d'autres : on recommence tant qu'il reste un bouton jamais cliqué.
  for (;;) {
    const bouton = [...hote.querySelectorAll<HTMLElement>('button, summary, a')].find(
      (b) => !cliques.has(b.dataset.testid ?? b.outerHTML)
    )
    if (!bouton) break
    cliques.add(bouton.dataset.testid ?? bouton.outerHTML)
    await act(async () => bouton.click())
  }

  expect(cliques.size).toBeGreaterThanOrEqual(5)
  expect(onFermer).toHaveBeenCalledOnce()
  expect([...appeles].sort()).toEqual([...PERMIS].sort())
})
