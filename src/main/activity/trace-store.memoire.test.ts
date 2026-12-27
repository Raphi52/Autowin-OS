import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RELECTURE_INUTILISEE_MS, TraceStore } from './trace-store'

/**
 * CE QU'UNE TRACE RELUE GARDE EN MÉMOIRE. Mesuré sur un instantané du moteur : 180 Mo de longs textes,
 * dont dix exemplaires d'un même fichier Excel de 4,5 Mo et des dizaines de la même consigne.
 */
const ligne = (sequence: number, charge: Record<string, unknown>): string =>
  JSON.stringify({
    schema: 'autowin.trace/v1',
    id: `evt-${sequence}`,
    conversationId: 'conv-1',
    turnId: 'turn-1',
    timestamp: new Date(1_000 + sequence).toISOString(),
    sequence,
    type: 'message',
    status: 'completed',
    actor: { id: 'human', kind: 'human', label: 'Vous' },
    recipient: { id: 'autowin', kind: 'system', label: 'Autowin OS' },
    channel: 'user',
    payloads: [charge],
    observation: { boundary: 'renderer', fidelity: 'exact' }
  })

setFlagsFromString('--expose_gc')
const ramasser = runInNewContext('gc') as () => void

/** Écrit à la main : les fichiers d'avant le filtre portent encore leurs pièces jointes. */
const ecrire = (charges: Record<string, unknown>[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'autowin-trace-memoire-'))
  writeFileSync(join(root, 'conv-1.jsonl'), charges.map((c, i) => `${ligne(i, c)}\n`).join(''))
  return root
}

describe('TraceStore — la mémoire des traces relues', () => {
  afterEach(() => vi.useRealTimers())

  it('une pièce jointe binaire déjà écrite dans le fichier n’entre pas en mémoire', () => {
    const store = new TraceStore(
      ecrire([
        {
          kind: 'attachment',
          name: 'a.xls',
          mediaType: 'application/vnd.ms-excel',
          content: '0M8R4KGx'.repeat(50_000)
        }
      ])
    )
    const [charge] = store.readConversation('conv-1')[0].payloads
    expect(charge.content!.length).toBeLessThan(200)
    expect(charge.name).toBe('a.xls')
  })

  it('un même long texte répété à chaque appel tient en un seul exemplaire', () => {
    const consigne = 'consigne '.repeat(8_000)
    const store = new TraceStore(
      ecrire(Array.from({ length: 200 }, () => ({ kind: 'system-instruction', content: consigne })))
    )
    ramasser()
    const avant = process.memoryUsage().heapUsed
    const events = store.readConversation('conv-1')
    ramasser()
    const pris = process.memoryUsage().heapUsed - avant
    expect(events).toHaveLength(200)
    expect(events.every((e) => e.payloads[0].content === consigne)).toBe(true)
    // Sans partage : 200 x 72 Ko, soit 14 Mo tenus par le cache.
    expect(pris).toBeLessThan(3_000_000)
  })

  it('un store abandonné part tout de suite : son minuteur ne le retient pas', async () => {
    const root = ecrire([{ kind: 'user-message', content: 'bonjour' }])
    const temoin = (() => {
      const store = new TraceStore(root)
      store.readConversation('conv-1')
      return new WeakRef(store)
    })()
    await new Promise((r) => setTimeout(r, 20))
    ramasser()
    expect(temoin.deref()).toBeUndefined()
  })

  it('une trace que plus personne ne relit quitte la mémoire, et se relit du fichier', () => {
    vi.useFakeTimers()
    const store = new TraceStore(ecrire([{ kind: 'user-message', content: 'bonjour' }]))
    store.readConversation('conv-1')
    vi.advanceTimersByTime(RELECTURE_INUTILISEE_MS / 2)
    store.readConversation('conv-1')
    vi.advanceTimersByTime(RELECTURE_INUTILISEE_MS / 2 + 1_000)
    // Relue entre-temps : elle reste.
    expect(store.tracesEnMemoire).toBe(1)
    vi.advanceTimersByTime(RELECTURE_INUTILISEE_MS)
    expect(store.tracesEnMemoire).toBe(0)
    expect(store.readConversation('conv-1')).toHaveLength(1)
  })
})
