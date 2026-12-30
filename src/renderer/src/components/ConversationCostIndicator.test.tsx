// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ConversationCostIndicator } from './ConversationCostIndicator'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const flush = (): Promise<void> =>
  act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

interface Api {
  costBreakdown?: (dimension: string, conversationId?: string) => Promise<unknown>
  promptCalls?: (conversationId: string) => Promise<unknown>
}

function setApi(api: Api): { calls: Array<[string, string | undefined]> } {
  const calls: Array<[string, string | undefined]> = []
  ;(globalThis as unknown as { window: { api: unknown } }).window.api = {
    costBreakdown: async (dimension: string, conversationId?: string) => {
      calls.push([dimension, conversationId])
      return api.costBreakdown ? await api.costBreakdown(dimension, conversationId) : []
    },
    promptCalls: async (conversationId: string) =>
      api.promptCalls ? await api.promptCalls(conversationId) : []
  }
  return { calls }
}

async function render(props: { conversationId?: string; busy?: boolean }): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(createElement(ConversationCostIndicator, props))
  })
  await flush()
}

const rows = [
  {
    key: 'subagent',
    calls: 18,
    costUsd: 10.05,
    inputTokens: 900_000,
    outputTokens: 5000,
    cacheReadTokens: 0,
    cacheHitRatio: 0,
    unpricedCalls: 0
  },
  {
    key: 'orchestrator',
    calls: 12,
    costUsd: 0.86,
    inputTokens: 42_000,
    outputTokens: 900,
    cacheReadTokens: 40_000,
    cacheHitRatio: 0.95,
    unpricedCalls: 0
  }
]

describe('ConversationCostIndicator — la dépense est à l’écran', () => {
  it('dit combien de temps a pris chaque poste, et sa part : le plus cher n’est pas forcément le plus lent', async () => {
    const durees: Record<string, number> = { subagent: 30_000, orchestrator: 90_000 }
    setApi({
      costBreakdown: async () => rows.map((row) => ({ ...row, durationMs: durees[row.key] }))
    })
    await render({ conversationId: 'conv-76' })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="conversation-cost-total"]')?.click()
    )
    await flush()
    const temps = (poste: string): string | null | undefined =>
      document.querySelector(`[data-testid="conversation-time-${poste}"]`)?.textContent
    expect(temps('subagent')).toMatch(/30,0 s.*25/)
    expect(temps('orchestrator')).toMatch(/1 min 30.*75/)
  })

  it('affiche le total de la conversation', async () => {
    setApi({ costBreakdown: async () => rows })
    await render({ conversationId: 'conv-76' })
    expect(
      container.querySelector('[data-testid="conversation-cost-total"]')?.textContent
    ).toContain('10,91 $')
  })

  it('interroge le canal pour LA conversation affichée, dimension acteur', async () => {
    const { calls } = setApi({ costBreakdown: async () => rows })
    await render({ conversationId: 'conv-76' })
    expect(calls).toEqual([['actor', 'conv-76']])
  })

  it('keeps an unpriced provider call visible', async () => {
    setApi({
      costBreakdown: async () => [
        {
          key: 'codex',
          calls: 1,
          costUsd: 0,
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheHitRatio: 0,
          unpricedCalls: 1
        }
      ]
    })
    await render({ conversationId: 'conv-unpriced' })
    const totalNonChiffre = container.querySelector(
      '[data-testid="conversation-cost-total"]'
    )?.textContent
    // Demande utilisateur du 2026-09-03 : plus jamais « non exposé ». Rien n'étant récupérable ici
    // (aucun modèle, aucune session), l'indicateur COMPTE ce qui manque au lieu de l'avouer.
    expect(totalNonChiffre).toContain('1 appel non chiffré')
    expect(totalNonChiffre).not.toContain('non exposé')
  })

  it('rien dépensé → l’indicateur ne s’affiche PAS (aucun faux « 0 $ »)', async () => {
    setApi({ costBreakdown: async () => [] })
    await render({ conversationId: 'conv-76' })
    expect(container.querySelector('[data-testid="conversation-cost"]')).toBeNull()
  })

  /*
   * CONTRAT RETOURNÉ le 2026-09-21. Ce test affirmait « un tour EN COURS n'interroge pas le journal
   * (la dépense n'y est pas encore) ». La prémisse était fausse : le journal porte TOUS les tours
   * déjà finis, seul le tour en vol y manque. Ne rien lire en arrivant sur un fil occupé laissait à
   * l'écran le total du fil PRÉCÉDENT — « je navigue de conv en conv et ça écrit le même coût ».
   * Le bon contrat : on lit à l'arrivée, puis on relit à la fin du tour.
   */
  it('un fil OCCUPÉ lit son journal à l’arrivée, puis le relit à la fin du tour', async () => {
    const { calls } = setApi({ costBreakdown: async () => rows })
    await render({ conversationId: 'conv-76', busy: true })
    expect(calls).toEqual([['actor', 'conv-76']])
    await act(async () => {
      root.render(
        createElement(ConversationCostIndicator, { conversationId: 'conv-76', busy: false })
      )
    })
    await flush()
    expect(calls).toEqual([
      ['actor', 'conv-76'],
      ['actor', 'conv-76']
    ])
  })

  it('le clic déplie le détail par acteur, trié par coût', async () => {
    setApi({ costBreakdown: async () => rows })
    await render({ conversationId: 'conv-76' })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="conversation-cost-total"]')?.click()
    )
    await flush()
    const keys = [...container.querySelectorAll('.conv-cost-key')].map((n) => n.textContent)
    expect(keys).toEqual(['subagent', 'orchestrator'])
  })

  it('le détail s’ouvre en fondu, comme le sélecteur de modèle (conv-981)', async () => {
    // Le panneau n'existe qu'ouvert : l'apparition `.fade-in` (theme.css) joue donc a CHAQUE
    // ouverture, et jamais pendant qu'il reste ouvert.
    setApi({ costBreakdown: async () => rows })
    await render({ conversationId: 'conv-76' })
    expect(container.querySelector('[data-testid="conversation-cost-panel"]')).toBeNull()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="conversation-cost-total"]')?.click()
    )
    await flush()
    const panneau = container.querySelector('[data-testid="conversation-cost-panel"]')
    expect(panneau?.classList.contains('fade-in')).toBe(true)
  })

  it('un contexte RÉÉCRIT est signalé — c’est ce qui fait grimper la facture', async () => {
    setApi({ costBreakdown: async () => rows })
    await render({ conversationId: 'conv-76' })
    const total = container.querySelector('[data-testid="conversation-cost-total"]')
    expect(total?.className).toContain('est-a-surveiller')
    await act(async () => (total as HTMLButtonElement)?.click())
    await flush()
    expect(
      container.querySelector('[data-testid="conversation-cost-warning"]')?.textContent
    ).toContain('réécrit')
  })

  it('un bon cache n’affiche AUCUNE alerte', async () => {
    setApi({
      costBreakdown: async () => [
        {
          key: 'orchestrator',
          calls: 20,
          costUsd: 2,
          inputTokens: 100_000,
          outputTokens: 900,
          cacheReadTokens: 90_000,
          cacheHitRatio: 0.9,
          unpricedCalls: 0
        }
      ]
    })
    await render({ conversationId: 'conv-76' })
    expect(
      container.querySelector('[data-testid="conversation-cost-total"]')?.className
    ).not.toContain('est-a-surveiller')
  })

  it('un canal qui JETTE ne casse pas le composeur', async () => {
    setApi({
      costBreakdown: async () => {
        throw new Error('journal illisible')
      }
    })
    await render({ conversationId: 'conv-76' })
    expect(container.querySelector('[data-testid="conversation-cost"]')).toBeNull()
  })

  it('sans conversation active, aucun appel et aucun affichage', async () => {
    const { calls } = setApi({ costBreakdown: async () => rows })
    await render({})
    expect(calls).toEqual([])
    expect(container.querySelector('[data-testid="conversation-cost"]')).toBeNull()
  })

  it('canal absent (version ancienne) → aucun crash', async () => {
    ;(globalThis as unknown as { window: { api: unknown } }).window.api = {}
    await render({ conversationId: 'conv-76' })
    expect(container.querySelector('[data-testid="conversation-cost"]')).toBeNull()
  })

  it('un appel non tarife se dit avec le MEME mot sur la ligne et sur le total', async () => {
    // Regret 10 : la ligne de detail disait « + inconnu » la ou le total dit « + non expose ».
    // Un seul mot d'incertitude dans tout le vocabulaire de couverture.
    setApi({
      costBreakdown: async () => [
        {
          key: 'codex',
          calls: 4,
          costUsd: 1.5,
          inputTokens: 10_000,
          outputTokens: 500,
          cacheReadTokens: 0,
          cacheHitRatio: 0,
          unpricedCalls: 2
        }
      ]
    })
    await render({ conversationId: 'conv-76' })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="conversation-cost-total"]')?.click()
    )
    await flush()
    const total = container.querySelector('[data-testid="conversation-cost-total"]')?.textContent
    const ligne = container.querySelector(
      '[data-testid="conversation-cost-row-codex"] .conv-cost-amount'
    )?.textContent
    expect(total).toContain('2 appels non chiffrés')
    expect(ligne).toContain('2 appels non chiffrés')
    expect(total).not.toContain('non exposé')
    expect(ligne).not.toContain('non exposé')
    expect(ligne).not.toContain('inconnu')
  })
})

describe('composition du prompt', () => {
  it('additionne les blocs injectés sous le tableau des coûts', async () => {
    setApi({
      costBreakdown: async () => rows,
      promptCalls: async () => [
        {
          system: 'x'.repeat(1000),
          systemBlocks: [{ name: 'pilotage', chars: 600 }],
          contextBlocks: [{ name: 'echangeIntraTour', chars: 200 }]
        },
        {
          system: 'x'.repeat(1000),
          systemBlocks: [{ name: 'pilotage', chars: 600 }]
        }
      ]
    })
    await render({ conversationId: 'conv-1' })
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="conversation-cost-total"]')?.click()
    })
    await flush()
    const section = container.querySelector('[data-testid="conversation-composition"]')
    expect(section).not.toBeNull()
    expect(
      section?.querySelector('[data-testid="conversation-composition-row-pilotage"]')?.textContent
    ).toContain('0.6 kcar/appel')
    // Le reste du system que nul bloc ne déclare est MONTRÉ, pas fondu dans le total.
    expect(section?.textContent).toContain('non attribué')
  })

  it("n'affiche aucune section quand aucun appel n'est lisible", async () => {
    setApi({ costBreakdown: async () => rows, promptCalls: async () => [] })
    await render({ conversationId: 'conv-1' })
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="conversation-cost-total"]')?.click()
    })
    await flush()
    expect(container.querySelector('[data-testid="conversation-composition"]')).toBeNull()
  })
})
