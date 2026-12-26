import { describe, expect, it } from 'vitest'
import { AppCommandBus } from './commands'

/**
 * `removeMany` existait dans le store et jusqu'au preload, mais AUCUN appelant ne pouvait la
 * declencher : ni l'interface, ni le catalogue agent. Ces tests verrouillent son exposition en
 * commande agent, et surtout le fait que CHAQUE conversation supprimee passe par la corbeille.
 */
describe('remove_conversations', () => {
  const busAvec = (ids: string[], enEchec: Array<{ id: string; raison: string }> = []) => {
    const restantes = new Set(ids)
    const os = {} as never
    const events: unknown[] = []
    const bus = new AppCommandBus(os, (e) => events.push(e))
    const jetes: string[] = []
    bus.corbeille = {
      jeter: async () => false,
      jeterLot: async (demandes) => {
        const removed = demandes.filter((id) => restantes.delete(id))
        jetes.push(...removed)
        return { removed, echecs: enEchec }
      }
    }
    return { bus, events, jetes, restantes }
  }

  it('met le lot nomme a la corbeille et rafraichit', async () => {
    const { bus, events, jetes, restantes } = busAvec(['conv-1', 'conv-2', 'conv-3'])

    const res = await bus.exec('remove_conversations', { ids: ['conv-1', 'conv-3'] })

    expect(res).toMatchObject({ ok: true, data: { removed: ['conv-1', 'conv-3'], count: 2 } })
    expect(jetes).toEqual(['conv-1', 'conv-3'])
    expect(events).toContainEqual({ type: 'refresh', scope: 'conversations' })
    // La conversation NON nommee reste intacte.
    expect([...restantes]).toEqual(['conv-2'])
  })

  it('nomme les fils qui n ont pas pu etre copies', async () => {
    const echec = { id: 'conv-2', raison: 'disque plein' }
    const { bus } = busAvec(['conv-1'], [echec])
    const res = await bus.exec('remove_conversations', { ids: ['conv-1', 'conv-2'] })
    expect(res).toMatchObject({
      ok: true,
      data: { removed: ['conv-1'], count: 1, echecs: [echec] }
    })
  })

  it('ne jette ni ne rafraichit quand aucun id ne correspond', async () => {
    const { bus, events, jetes } = busAvec(['conv-1'])

    const res = await bus.exec('remove_conversations', { ids: ['inconnue'] })

    expect(res).toMatchObject({ ok: true, data: { count: 0 } })
    expect(jetes).toEqual([])
    expect(events).not.toContainEqual({ type: 'refresh', scope: 'conversations' })
  })

  /*
   * L'OUTIL NATIF ENVOIE LA LISTE EN TEXTE (2026-10-13) : `schemaEntree`
   * (skill-node-mcp.ts) declare tout argument en `type: 'string'`, donc le modele envoie
   * '["conv-1","conv-3"]' et le lot repondait « ids doit etre une liste ». Meme defaut, meme
   * correctif que `marquer_travaux_tries` (commands.marquage-lot.test.ts).
   */
  it('accepte la liste envoyee en TEXTE JSON par l outil natif', async () => {
    const { bus, jetes, restantes } = busAvec(['conv-1', 'conv-2', 'conv-3'])

    const res = await bus.exec('remove_conversations', { ids: '["conv-1","conv-3"]' })

    expect(res).toMatchObject({ ok: true, data: { removed: ['conv-1', 'conv-3'], count: 2 } })
    expect(jetes).toEqual(['conv-1', 'conv-3'])
    expect([...restantes]).toEqual(['conv-2'])
  })

  it('refuse un texte JSON qui n est pas une liste, sans rien supprimer', async () => {
    const { bus, jetes, restantes } = busAvec(['conv-1'])

    for (const ids of ['"conv-1"', '{"ids":["conv-1"]}', '[conv-1']) {
      expect(await bus.exec('remove_conversations', { ids })).toMatchObject({ ok: false })
    }
    expect(jetes).toEqual([])
    expect([...restantes]).toEqual(['conv-1'])
  })

  it('refuse un `ids` qui n est pas une liste', async () => {
    const { bus } = busAvec(['conv-1'])

    const res = await bus.exec('remove_conversations', { ids: 'conv-1' })

    expect(res).toMatchObject({ ok: false })
  })

  it('est declaree destructive dans le catalogue', () => {
    const { bus } = busAvec([])
    const entree = bus.catalog().find((t) => t.name === 'remove_conversations')
    expect(entree?.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false })
  })
})
