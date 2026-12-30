// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AssistantActivityGroup, StepThread } from './ChatView.parts'
import type { OrchStep } from './chat-view-model'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const afficher = (element: ReactElement): void => act(() => root.render(element))

describe('AssistantActivityGroup — l’en-tête ne compte que ce qui existe', () => {
  const finie = { kind: 'action', name: 'read', ok: true, args: {}, data: {} }
  const enVol = { kind: 'action', name: 'read', args: {} }
  const coupee = { kind: 'action', name: 'read', args: {}, interrupted: true }

  it.each([
    ['rien de fini', [enVol, enVol], ['2 actions en cours'], ['terminée', 'interrompue']],
    ['une finie', [finie, enVol], ['1 action terminée', '1 action en cours'], ['interrompue']],
    ['toutes coupées', [coupee, coupee], ['2 actions interrompues'], ['terminée', 'en cours']],
    ['une finie, une coupée', [finie, coupee], ['1 action terminée', '1 action interrompue'], []],
    ['toutes finies', [finie, finie], ['2 actions terminées'], ['en cours', 'interrompue']]
  ])('%s', (_cas, actions, presents, absents) => {
    afficher(createElement(AssistantActivityGroup, { actions } as never))
    const entete = container.querySelector('[data-testid="activity-group"]')!.textContent
    for (const texte of presents) expect(entete).toContain(texte)
    for (const texte of absents) expect(entete).not.toContain(texte)
  })
})

describe('EvidenceList — le code de sortie se lit quand il existe', () => {
  const preuve = (exitCode?: number): OrchStep[] =>
    [
      {
        step: 'exec',
        evidence: [
          {
            type: 'command_execution',
            kind: 'verification',
            ok: !exitCode,
            summary: 'x',
            command: 'ls',
            exitCode
          }
        ]
      }
    ] as OrchStep[]
  const lu = (): string | null | undefined => container.querySelector('.evidence-exit')?.textContent

  it.each([
    [0, 'réussi · exit 0'],
    [1, 'échec · exit 1'],
    [undefined, undefined]
  ])('code %s → %s', (code, attendu) => {
    afficher(createElement(StepThread, { steps: preuve(code) }))
    expect(container.querySelector('.evidence-item')).not.toBeNull()
    expect(lu()).toBe(attendu)
  })
})
