// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

/**
 * Un lot de plan sans choix propre part sur le compte de son chef (`compteRetenuDuFil`, main). Ses
 * pop-ups cerclaient le compte actif de l'application : le cercle plein désignait un compte qui ne sert pas.
 */
let harness: ChatHarness | undefined
beforeAll(installRafShim)
afterEach(async () => {
  await harness?.unmount()
  harness = undefined
})

it.each([
  ['un lot sans choix : le compte de son chef', undefined, 'compte-2'],
  ['un lot qui a son choix : le sien', 'compte-3', 'compte-3']
])('%s', async (_cas, choixDuLot, attendu) => {
  const lot = {
    ...conversation('lot', [{ role: 'user', content: 'go' }]),
    ...(choixDuLot ? { claudeAccountId: choixDuLot } : {})
  }
  const chef = { ...conversation('chef'), claudeAccountId: 'compte-2' }
  harness = await mountChat(
    chatApi({
      conversations: vi.fn().mockResolvedValue([lot, chef]),
      conversation: vi.fn().mockResolvedValue(lot),
      claudeAccounts: vi.fn().mockResolvedValue({
        activeId: 'default',
        accounts: ['default', 'compte-2', 'compte-3'].map((id) => ({ id, displayName: id }))
      }),
      plansDeLots: vi.fn(async () => ({
        ok: true,
        plans: [{ chef: 'chef', total: 1, actuel: false, lots: [{ fil: 'lot', rang: 1 }] }]
      }))
    })
  )
  await act(async () => {
    harness!.container
      .querySelector<HTMLElement>('[data-conversation-id="lot"] .conv-pick')
      ?.click()
  })
  await act(async () => new Promise((r) => setTimeout(r, 20)))
  expect(
    harness.container
      .querySelector('[data-testid="chat-view"]')
      ?.getAttribute('data-active-conversation-id')
  ).toBe('lot')
  const selecteur = harness.container.querySelector<HTMLDetailsElement>(
    '[data-testid="chat-orchestrator-model"]'
  )!
  await act(async () => {
    selecteur.open = true
    selecteur.dispatchEvent(new Event('toggle'))
  })
  const retenus = Array.from(
    document.body.querySelectorAll<HTMLElement>(
      '[data-testid^="conv-claude-account-"][aria-pressed="true"]'
    ),
    (puce) => puce.dataset.testid
  )
  expect(retenus).toEqual([`conv-claude-account-${attendu}`])
})
