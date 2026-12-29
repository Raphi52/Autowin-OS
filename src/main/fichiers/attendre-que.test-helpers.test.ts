import { expect, it, vi } from 'vitest'
import { attendreQue } from './attendre-que.test-helpers'

it('rend la main dès que l’évènement est là, pas avant', async () => {
  let regards = 0
  await attendreQue(() => ++regards === 3, 1)
  expect(regards).toBe(3)
})

it('attend une condition asynchrone, même horloge du test figée', async () => {
  vi.useFakeTimers()
  try {
    let regards = 0
    await attendreQue(async () => ++regards === 2, 1)
    expect(regards).toBe(2)
  } finally {
    vi.useRealTimers()
  }
})
