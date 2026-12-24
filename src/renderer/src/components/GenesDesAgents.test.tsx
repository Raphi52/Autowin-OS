// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GenesDesAgents } from './GenesDesAgents'
import type { GenesDesAgents as Genes } from '../../../shared/genes'
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = []
afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.container.remove()
  }
})

async function monter(genesDesAgents: () => Promise<Genes>): Promise<HTMLDivElement> {
  Object.defineProperty(window, 'api', { configurable: true, value: { genesDesAgents } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  await act(async () => root.render(createElement(GenesDesAgents)))
  await act(async () => undefined)
  return container
}

describe('Réglages › Diagnostic — gênes des agents', () => {
  it('montre le classement mesuré, puis à part les phrases signalées', async () => {
    const c = await monter(async () => ({
      mesurees: [
        { outil: 'grow_bilan', fils: 210, message: 'bilan refusé' },
        { outil: 'verify', fils: 1, message: 'rouge' }
      ],
      signalees: [
        {
          gene: 'Le refus ne dit pas quoi écrire',
          conversationId: 'conv-7',
          derniereFois: '2026-12-24T10:00:00.000Z'
        }
      ]
    }))
    const lignes = [...c.querySelectorAll('[data-testid="genes-mesurees"] li')]
    expect(lignes).toHaveLength(2)
    expect(lignes[0]?.textContent).toContain('grow_bilan210 conversations')
    expect(lignes[0]?.textContent).toContain('bilan refusé')
    expect(lignes[1]?.textContent).toContain('1 conversation')
    expect(lignes[1]?.textContent).not.toContain('conversations')
    const signalees = c.querySelector('[data-testid="genes-signalees"]')
    expect(signalees?.textContent).toContain('Le refus ne dit pas quoi écrire')
    expect(signalees?.textContent).toContain('conv-7')
  })

  it('sans rien : le dit, sans erreur', async () => {
    const c = await monter(async () => ({ mesurees: [], signalees: [] }))
    expect(c.textContent).toContain('Aucune gêne relevée sur 7 jours.')
    expect(c.textContent).toContain('Aucun agent n’a signalé de gêne.')
    expect(c.querySelector('[role="alert"]')).toBeNull()
  })

  it('lecture impossible : une alerte, pas une liste vide', async () => {
    const c = await monter(vi.fn().mockRejectedValue(new Error('canal absent')))
    expect(c.querySelector('[role="alert"]')?.textContent).toContain('n’ont pas pu être lues')
    expect(c.textContent).not.toContain('Aucune gêne')
  })
})
