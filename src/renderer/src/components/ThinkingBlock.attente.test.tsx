// @vitest-environment happy-dom
/**
 * L'ATTENTE EN COURS prend la ligne d'état du fil : pas de second bandeau, pas de ligne de plus dans
 * le journal d'actions.
 */
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { reduceAssistantPilotEvent } from './chat-view-evenements'
import { ThinkingBlock } from './ThinkingBlock'
import { actionsDuTour, dernierStatutDAction } from './thinking-block-corps'

const FIGEE = 'Attente fige · Commande sans aucune activité depuis 3 min'
const AVANCE = 'Attente avance · Attend les tests depuis 6 min, ils travaillent'
const LOG = ['Bash · npm test']

// Un rendu laissé monté travaille encore après la fin du fichier : « window is not defined ».
const montes: Array<{ racine: Root; hote: HTMLElement }> = []
afterEach(() => {
  for (const { racine, hote } of montes.splice(0)) {
    act(() => racine.unmount())
    hote.remove()
  }
})
function rendre(props: Partial<ComponentProps<typeof ThinkingBlock>>): HTMLElement {
  const hote = document.body.appendChild(document.createElement('div'))
  const racine = createRoot(hote)
  montes.push({ racine, hote })
  act(() => racine.render(createElement(ThinkingBlock, { text: '', done: false, ...props })))
  return hote
}
const statut = (el: HTMLElement, bloc: string): Element | null =>
  el.querySelector(`[data-testid="${bloc}-status"]`)

describe('attente dans le fil', () => {
  it('se lit sans sa marque, en alerte seulement quand rien n’avance', () => {
    const avance = statut(rendre({ status: AVANCE, statusLog: LOG }), 'action-block')
    expect(avance?.textContent).toBe('Attend les tests depuis 6 min, ils travaillent')
    expect(avance?.className).not.toContain('inquiet')
    const figee = statut(rendre({ status: FIGEE, statusLog: LOG }), 'action-block')
    expect(figee?.textContent).toBe('Commande sans aucune activité depuis 3 min')
    expect(figee?.className).toContain('thinking-status--inquiet')
  })

  it('prend toute la ligne : la légende des outils lui laisse sa place, puis revient', () => {
    const enAttente = rendre({ status: AVANCE, statusLog: LOG })
    expect(enAttente.querySelector('summary .anneau-legende')).toBeNull()
    const enAction = rendre({ status: LOG[0], statusLog: LOG })
    expect(enAction.querySelector('summary .anneau-legende')).not.toBeNull()
  })

  it('sans aucune action, elle se lit sous Raisonnement ; finie, elle disparaît', () => {
    const el = rendre({ status: 'Attente fige · Claude ne donne plus signe depuis 5 min' })
    expect(statut(el, 'action-block')).toBeNull()
    expect(statut(el, 'thinking-block')?.textContent).toBe(
      'Claude ne donne plus signe depuis 5 min'
    )
    expect(statut(rendre({ status: 'Attente finie · ' }), 'thinking-block')).toBeNull()
    expect(statut(rendre({ status: FIGEE, done: true }), 'thinking-block')).toBeNull()
  })

  it('n’ajoute pas d’action, et rend la ligne à la dernière action une fois finie', () => {
    expect(actionsDuTour([...LOG, FIGEE], FIGEE)).toHaveLength(1)
    expect(actionsDuTour(undefined, FIGEE)).toEqual([])
    expect(dernierStatutDAction(LOG, 'Attente finie · ')).toBe(LOG[0])
  })

  it('dite avant le départ du tour, elle ne fait pas ignorer la réponse qui suit', () => {
    const vide = { role: 'assistant', parts: [], done: false } as never
    const enAttente = reduceAssistantPilotEvent(vide, {
      kind: 'provider-status',
      text: 'Attente attente-legitime · Autowin attend de redémarrer'
    })
    expect(enAttente.providerStatus).toContain('attend de redémarrer')
    const parti = reduceAssistantPilotEvent(enAttente, {
      kind: 'provider-status',
      turnId: 'vrai-tour',
      text: 'Bash · npm test'
    })
    expect(parti).toMatchObject({ turnId: 'vrai-tour', providerStatus: 'Bash · npm test' })
  })

  it('n’entre pas dans le journal d’actions du message', () => {
    const message = { role: 'assistant', parts: [], done: false, providerStatusLog: LOG } as never
    const suivant = reduceAssistantPilotEvent(message, {
      kind: 'provider-status',
      text: FIGEE
    } as never)
    expect(suivant).toMatchObject({ providerStatus: FIGEE, providerStatusLog: LOG })
  })
})
