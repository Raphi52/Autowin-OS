// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ligneDEtape } from '../../../shared/etapes-du-tour'
import { AssistantActivityGroup } from './ChatView.parts'
import { noterEtapeDePipeline, type ChatPart } from './chat-view-model'

/** De la note de l'agent à la liste cochée affichée dans le bloc Orchestration ouvert. */
type Action = Parameters<typeof AssistantActivityGroup>[0]['actions'][number]
const MIN = 60_000
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ now: 0 })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const ouverte = (over: Partial<Action> = {}): ChatPart[] => [
  {
    kind: 'action',
    name: 'orchestrate',
    args: { task: 'ma tache' },
    pipeline: [{ phase: 'build', prompt: 'PROMPT' }],
    ...over
  } as ChatPart
]
const jouer = (parts: ChatPart[], notes: Array<[string, number]>, phase = 'build'): ChatPart[] =>
  notes.reduce((p, [note, quand]) => noterEtapeDePipeline(p, note, phase, quand), parts)
const rendre = (parts: ChatPart[]): void => {
  act(() => root.render(createElement(AssistantActivityGroup, { actions: parts as Action[] })))
}
const ouvrir = (): void =>
  act(() => container.querySelector<HTMLElement>('[data-testid="activity-group"]')!.click())
const lignes = (): Array<[string, string, string]> =>
  [...container.querySelectorAll('[data-testid="orch-etapes"] > li')].map((li) => [
    li.getAttribute('data-statut')!,
    li.querySelector('.orch-etape-sujet')!.textContent!,
    li.querySelector('.orch-etape-duree')!.textContent!
  ])

const NOTES: Array<[string, number]> = [
  [ligneDEtape('1', 'pending', 'Village'), 0],
  [ligneDEtape('2', 'pending', 'Score'), 0],
  [ligneDEtape('3', 'pending', 'Tests'), 0],
  [ligneDEtape('1', 'in_progress', 'Village'), 0],
  [ligneDEtape('1', 'completed', 'Village'), 11 * MIN],
  [ligneDEtape('2', 'in_progress', 'Score'), 11 * MIN]
]

describe('la liste cochée du bloc Orchestration', () => {
  it('coche les finies avec leur durée, date celle qui tourne, garde les suivantes', () => {
    vi.setSystemTime(23 * MIN)
    rendre(jouer(ouverte(), NOTES))
    ouvrir()
    expect(lignes()).toEqual([
      ['completed', 'Village', '11 min'],
      ['in_progress', 'Score', 'depuis 12 min'],
      ['pending', 'Tests', '']
    ])
    act(() => void vi.advanceTimersByTime(MIN))
    expect(lignes()[1]![2]).toBe('depuis 13 min')
    expect(container.querySelector('.orch-attente')).toBeNull()
  })

  it('run fini : une étape restée ouverte ne compte plus et se dit non terminée', () => {
    const parts = jouer(ouverte(), NOTES)
    rendre([{ ...parts[0], ok: false } as ChatPart])
    ouvrir()
    expect(lignes()[1]).toEqual(['arretee', 'Score', 'non terminée'])
  })

  it('sans étape reçue, aucune liste vide', () => {
    rendre(ouverte())
    ouvrir()
    expect(container.querySelector('[data-testid="orch-etapes"]')).toBeNull()
    expect(container.querySelector('.orch-attente')).not.toBeNull()
  })

  it('plusieurs phases : chaque liste reste sous la sienne', () => {
    const parts = ouverte({ pipeline: [{ phase: 'build' }, { phase: 'clean' }] })
    const apres = jouer(jouer(parts, NOTES), [[ligneDEtape('1', 'pending', 'Relire'), 0]], 'clean')
    expect((apres[0] as Action).pipeline!.map((l) => l.etapes?.map((e) => e.sujet))).toEqual([
      ['Village', 'Score', 'Tests'],
      ['Relire']
    ])
  })

  it('run rattaché sans phase connue : la première étape ouvre sa ligne', () => {
    const apres = jouer(ouverte({ pipeline: undefined }), NOTES.slice(0, 1))
    expect((apres[0] as Action).pipeline).toMatchObject([{ phase: 'build', etapes: [{ id: '1' }] }])
  })

  it('run clos : une étape en retard ne le rouvre pas', () => {
    const clos = ouverte({ ok: true })
    expect(jouer(clos, NOTES)).toBe(clos)
  })
})
