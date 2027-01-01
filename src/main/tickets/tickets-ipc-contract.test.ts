import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_TICKET_SOURCE } from '../../shared/tickets'
import { chargerLePont } from '../../preload/pont.test-helpers'
import { registerTicketsIpc } from './tickets-ipc'

/** Les canaux posés par le moteur, dans la table où Electron irait les chercher. */
function canaux(list: (request: unknown, signal?: AbortSignal) => Promise<never>) {
  const poses = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  registerTicketsIpc({
    ipc: { handle: (canal, geste) => void poses.set(canal, geste) },
    service: { list } as never,
    people: {} as never,
    assertTrusted: () => undefined
  })
  return poses
}

describe('Tickets IPC main contract', () => {
  it('chaque canal tickets joué par le preload a son handler dans le moteur, et réciproquement', async () => {
    const { api, appels } = await chargerLePont()
    for (const geste of Object.keys(api).filter((nom) => /ticket/iu.test(nom)))
      if (typeof api[geste] === 'function') void api[geste]('x')
    const joues = [...new Set(appels.map(([canal]) => canal))].filter((c) =>
      c.startsWith('tickets:')
    )
    expect(joues.sort()).toEqual([
      'tickets:cancel',
      'tickets:get',
      'tickets:list',
      'tickets:people',
      'tickets:source:save',
      'tickets:sources',
      'tickets:update'
    ])
    expect([...canaux(vi.fn()).keys()].sort()).toEqual(joues)
  })

  it('relie la liste et l’annulation au même requestId', async () => {
    let signal: AbortSignal | undefined
    const poses = canaux(
      (_request, recu) =>
        new Promise((_resolve, reject) => {
          signal = recu
          recu?.addEventListener('abort', () => reject(new Error('annulée')))
        })
    )
    const event = { sender: { id: 1 } }
    const lecture = Promise.resolve(
      poses.get('tickets:list')!(event, { source: DEFAULT_TICKET_SOURCE, requestId: 'lue' })
    )
    const issue = expect(lecture).rejects.toThrow('annulée')

    poses.get('tickets:cancel')!(event, 'autre')
    expect(signal?.aborted).toBe(false)
    poses.get('tickets:cancel')!(event, 'lue')
    await issue
  })
})
