import { afterEach, describe, expect, it, vi } from 'vitest'
import { ECART_DES_DEPARTS_MS, StartupResumeQueue } from './startup-resume-queue'

/** Une reprise dont le test décide la fin. */
function reprise(): { lancer: () => Promise<void>; finir: () => void; partie: () => boolean } {
  let finir!: () => void
  const fin = new Promise<void>((resolve) => (finir = resolve))
  const lancer = vi.fn(() => fin)
  return { lancer, finir, partie: () => lancer.mock.calls.length > 0 }
}

afterEach(() => vi.useRealTimers())

describe('StartupResumeQueue', () => {
  it('sans nombre de places, ne lance jamais deux reprises en meme temps', async () => {
    const queue = new StartupResumeQueue()
    let releaseFirst!: () => void
    const first = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
    )
    const second = vi.fn(async () => undefined)

    const firstRun = queue.enqueue(first)
    const secondRun = queue.enqueue(second)
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    expect(second).not.toHaveBeenCalled()

    releaseFirst()
    await Promise.all([firstRun, secondRun])
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('continue la file quand une reprise echoue', async () => {
    const queue = new StartupResumeQueue()
    const failed = queue.enqueue(async () => {
      throw new Error('run rouge')
    })
    const next = vi.fn(async () => undefined)
    const continued = queue.enqueue(next)

    await expect(failed).rejects.toThrow('run rouge')
    await expect(continued).resolves.toBeUndefined()
    expect(next).toHaveBeenCalledTimes(1)
  })

  /**
   * LE RATÉ REJOUÉ (2026-12-25). Après le redémarrage de 10 h 49, une reprise de plus de 1 h 40 a
   * retenu six travaux dont l'agent avait déjà fini : leur résultat n'est jamais revenu dans le fil.
   */
  it('une longue reprise ne retient pas les travaux déjà finis des autres fils', async () => {
    vi.useFakeTimers()
    const queue = new StartupResumeQueue(3)
    const longue = reprise()
    void queue.enqueue(longue.lancer, 'conv-436')
    const finis = ['conv-437', 'conv-435', 'conv-433', 'conv-434', 'conv-439', 'conv-438']
    const rendus: string[] = []
    for (const fil of finis) void queue.enqueue(async () => void rendus.push(fil), fil)

    await vi.advanceTimersByTimeAsync(finis.length * ECART_DES_DEPARTS_MS)
    expect(longue.partie()).toBe(true)
    expect(rendus).toEqual(finis)
  })

  it('jamais plus de reprises ensemble que de places', async () => {
    vi.useFakeTimers()
    const queue = new StartupResumeQueue(2)
    const [a, b, c] = [reprise(), reprise(), reprise()]
    void queue.enqueue(a.lancer, 'a')
    void queue.enqueue(b.lancer, 'b')
    void queue.enqueue(c.lancer, 'c')
    await vi.advanceTimersByTimeAsync(10 * ECART_DES_DEPARTS_MS)
    expect([a.partie(), b.partie(), c.partie()]).toEqual([true, true, false])
    a.finir()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.partie()).toBe(true)
  })

  it('deux reprises du même fil passent l’une après l’autre, sans prendre la place d’un autre fil', async () => {
    vi.useFakeTimers()
    const queue = new StartupResumeQueue(2)
    const [premiere, seconde, ailleurs] = [reprise(), reprise(), reprise()]
    void queue.enqueue(premiere.lancer, 'conv-1')
    void queue.enqueue(seconde.lancer, 'conv-1')
    void queue.enqueue(ailleurs.lancer, 'conv-2')
    await vi.advanceTimersByTimeAsync(3 * ECART_DES_DEPARTS_MS)
    expect([premiere.partie(), seconde.partie(), ailleurs.partie()]).toEqual([true, false, true])
    premiere.finir()
    await vi.advanceTimersByTimeAsync(0)
    expect(seconde.partie()).toBe(true)
  })

  it('hors des places : part sans attendre une place ni en prendre une, jamais deux fois dans un fil', async () => {
    vi.useFakeTimers()
    const queue = new StartupResumeQueue(1)
    const [agent, tape, suite, autre] = [reprise(), reprise(), reprise(), reprise()]
    void queue.enqueue(agent.lancer, 'a')
    void queue.enqueue(autre.lancer, 'c')
    void queue.enqueue(tape.lancer, 'b', true)
    void queue.enqueue(suite.lancer, 'b', true)
    await vi.advanceTimersByTimeAsync(3 * ECART_DES_DEPARTS_MS)
    expect([agent.partie(), tape.partie(), suite.partie(), autre.partie()]).toEqual([
      true,
      true,
      false,
      false
    ])
    agent.finir()
    await vi.advanceTimersByTimeAsync(0)
    expect(autre.partie()).toBe(true)
  })

  /** Une app qui meurt pendant une reprise abandonne celles parties depuis moins d'une minute. */
  it('espace les départs tant qu’une autre reprise tourne, et part aussitôt si la place est vide', async () => {
    vi.useFakeTimers()
    const queue = new StartupResumeQueue(3)
    const [a, b, c] = [reprise(), reprise(), reprise()]
    void queue.enqueue(a.lancer, 'a')
    void queue.enqueue(b.lancer, 'b')
    await vi.advanceTimersByTimeAsync(ECART_DES_DEPARTS_MS - 1)
    expect([a.partie(), b.partie()]).toEqual([true, false])
    await vi.advanceTimersByTimeAsync(1)
    expect(b.partie()).toBe(true)
    a.finir()
    b.finir()
    await vi.advanceTimersByTimeAsync(0)
    void queue.enqueue(c.lancer, 'c')
    await vi.advanceTimersByTimeAsync(0)
    expect(c.partie()).toBe(true)
  })
})
