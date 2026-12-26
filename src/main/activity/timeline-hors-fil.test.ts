import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimelineHorsFil, type DemandeAuFil, type FilDeTimeline } from './timeline-hors-fil'

const demande = { debut: 0, fin: 1, connus: {} }
const vide = { fils: [], erreurs: [], reste: [] }

class FauxFil extends EventEmitter {
  recus: DemandeAuFil[] = []
  arrete = false
  postMessage(m: DemandeAuFil): void {
    this.recus.push(m)
  }
  unref = (): void => undefined
  terminate(): Promise<number> {
    this.arrete = true
    return Promise.resolve(0)
  }
}
function monter(options: { delaiMs?: number; reposMs?: number } = {}) {
  const fils: FauxFil[] = []
  const client = new TimelineHorsFil('x', {
    ...options,
    creer: () => {
      const fil = new FauxFil()
      fils.push(fil)
      return fil as unknown as FilDeTimeline
    }
  })
  return { client, fils }
}
afterEach(() => vi.useRealTimers())

describe('lecteur de timeline en fil séparé', () => {
  it('rend chaque réponse à sa demande, sur un seul fil', async () => {
    const { client, fils } = monter()
    const [a, b] = [client.page(demande), client.page(demande)]
    fils[0].emit('message', { numero: 2, page: { ...vide, reste: ['b'] } })
    fils[0].emit('message', { numero: 1, erreur: 'disque' })
    await expect(a).rejects.toThrow('disque')
    expect((await b).reste).toEqual(['b'])
    expect(fils).toHaveLength(1)
  })

  it('une panne se voit, et la demande suivante repart d’un fil neuf', async () => {
    const { client, fils } = monter()
    const a = client.page(demande)
    fils[0].emit('error', new Error('mémoire'))
    await expect(a).rejects.toThrow('mémoire')
    const b = client.page(demande)
    fils[1].emit('message', { numero: 2, page: vide })
    await expect(b).resolves.toEqual(vide)
  })

  it('n’attend pas un fil muet, et s’arrête au repos', async () => {
    vi.useFakeTimers()
    const { client, fils } = monter({ delaiMs: 100, reposMs: 1000 })
    const a = client.page(demande)
    const attendu = expect(a).rejects.toThrow('aucune réponse')
    await vi.advanceTimersByTimeAsync(100)
    await attendu
    const b = client.page(demande)
    fils[1].emit('message', { numero: 2, page: vide })
    await b
    await vi.advanceTimersByTimeAsync(1000)
    expect(fils[1].arrete).toBe(true)
  })
})
