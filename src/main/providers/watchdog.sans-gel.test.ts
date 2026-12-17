import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Arrêter un CLI ne doit jamais tenir le fil principal : un `taskkill` synchrone y a figé la fenêtre
 * 14,75 s d'un bloc (19 gels, 65,6 s en deux jours dans `gels.jsonl`).
 */
const { synchrone, horsFil } = vi.hoisted(() => ({
  synchrone: vi.fn(() => ({ status: 0 })),
  horsFil: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawnSync: synchrone
}))
vi.mock('../gel/execution-hors-fil', () => ({ execFileHorsFil: horsFil }))

import { killEscalate } from './watchdog'

const plateforme = Object.getOwnPropertyDescriptor(process, 'platform')!

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  Object.defineProperty(process, 'platform', { ...plateforme, value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', plateforme)
  vi.useRealTimers()
})

describe('killEscalate sous Windows', () => {
  it("coupe l'arbre hors du fil principal, sans aucun appel bloquant", async () => {
    killEscalate({ pid: 4242, exitCode: null, kill: () => true })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(synchrone).not.toHaveBeenCalled()
    expect(horsFil).toHaveBeenCalledTimes(1)
    expect(horsFil).toHaveBeenCalledWith(
      'taskkill',
      ['/PID', '4242', '/T', '/F'],
      expect.objectContaining({ windowsHide: true, timeout: expect.any(Number) })
    )
  })
})
