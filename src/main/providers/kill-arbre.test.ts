import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { killEscalate } from './watchdog'

/**
 * Le Stop de l'utilisateur doit couper l'ARBRE du CLI, pas seulement son process direct :
 * sinon les petits-enfants (node du CLI, outils shell, serveurs MCP) continuent de travailler.
 * Le même arrêt joué sur de vrais processus : `kill-arbre.reel.test.ts`.
 */
const plateforme = Object.getOwnPropertyDescriptor(process, 'platform')!
const surPlateforme = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { ...plateforme, value })
}

describe('killEscalate', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    Object.defineProperty(process, 'platform', plateforme)
    vi.useRealTimers()
  })

  it("Windows, en direct : coupe l'arbre avant de toucher à la racine", async () => {
    surPlateforme('win32')
    const gestes: string[] = []
    const child = {
      pid: 4242,
      exitCode: null,
      kill: vi.fn((signal?: NodeJS.Signals) => gestes.push(`kill ${signal}`) > 0)
    }
    killEscalate(child, { tuerArbre: async (pid) => void gestes.push(`arbre ${pid}`) })
    expect(gestes).toEqual(['arbre 4242'])
    await vi.advanceTimersByTimeAsync(5_000)
    // La coupe de l'arbre n'a pas suffi (racine encore vivante) : la racine est visée seule.
    expect(gestes).toEqual(['arbre 4242', 'kill SIGKILL'])
  })

  it("Windows, en direct : ne vise plus la racine une fois l'arbre coupé", async () => {
    surPlateforme('win32')
    const child = { pid: 4242, exitCode: null as number | null, kill: vi.fn(() => true) }
    killEscalate(child, { tuerArbre: async () => void (child.exitCode = 1) })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('Windows, par le relais : coupe la racine tout de suite, sans attendre taskkill', () => {
    surPlateforme('win32')
    const tuerArbre = vi.fn(async () => undefined)
    const child = { pid: 4242, exitCode: null, kill: vi.fn(() => true) }
    killEscalate(child, { relais: true, tuerArbre })
    expect(child.kill.mock.calls).toEqual([['SIGTERM']])
    expect(tuerArbre).not.toHaveBeenCalled()
  })

  it('ailleurs : demande l’arrêt, puis force après le délai de grâce', async () => {
    surPlateforme('linux')
    const child = { pid: 4242, exitCode: null, kill: vi.fn(() => true) }
    killEscalate(child, { tuerArbre: async () => undefined })
    expect(child.kill.mock.calls).toEqual([['SIGTERM']])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']])
  })

  it.each([
    ['par un code', { exitCode: 0 }],
    ['par un signal', { exitCode: null, signalCode: 'SIGTERM' as const }]
  ])('ne tue rien si le fils est déjà sorti %s', async (_cas, sortie) => {
    const tues: number[] = []
    const child = { pid: 7, kill: vi.fn(() => true), ...sortie }
    killEscalate(child, { tuerArbre: async (pid) => void tues.push(pid) })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tues).toEqual([])
    expect(child.kill).not.toHaveBeenCalled()
  })
})
