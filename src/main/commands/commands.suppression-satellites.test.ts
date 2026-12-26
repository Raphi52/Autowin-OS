import { describe, expect, it } from 'vitest'
import { AppCommandBus } from './commands'

/**
 * Supprimer une conversation depuis le CHAT passe par la même corbeille que l'écran. Avant, la
 * commande agent retirait la conversation elle-même et en effaçait aussitôt les fichiers.
 */
describe('remove_conversation', () => {
  const busAvec = (jeter: (id: string) => Promise<boolean>) => {
    const events: unknown[] = []
    const os = {
      conversations: {
        remove: () => {
          throw new Error('retrait direct, sans corbeille')
        }
      }
    } as never
    const bus = new AppCommandBus(os, (e) => events.push(e))
    bus.corbeille = { jeter, jeterLot: async () => ({ removed: [], echecs: [] }) }
    return { bus, events }
  }

  it('met le fil à la corbeille et rafraîchit la liste', async () => {
    const jetes: string[] = []
    const { bus, events } = busAvec(async (id) => jetes.push(id) > 0)

    const res = await bus.exec('remove_conversation', { id: 'conv-1' })

    expect(res).toMatchObject({ ok: true, data: { removed: true } })
    expect(jetes).toEqual(['conv-1'])
    expect(events).toContainEqual({ type: 'refresh', scope: 'conversations' })
  })

  it('ne rafraîchit rien quand la conversation n’existait pas', async () => {
    const { bus, events } = busAvec(async () => false)
    const res = await bus.exec('remove_conversation', { id: 'absente' })
    expect(res).toMatchObject({ ok: true, data: { removed: false } })
    expect(events).not.toContainEqual({ type: 'refresh', scope: 'conversations' })
  })

  it('une copie impossible remonte en échec', async () => {
    const { bus } = busAvec(async () => {
      throw new Error('disque plein')
    })
    expect(await bus.exec('remove_conversation', { id: 'conv-1' })).toMatchObject({ ok: false })
  })

  it('sans corbeille branchée, refuse au lieu d’effacer', async () => {
    const { bus } = busAvec(async () => true)
    bus.corbeille = undefined
    expect(await bus.exec('remove_conversation', { id: 'conv-1' })).toMatchObject({ ok: false })
  })
})
