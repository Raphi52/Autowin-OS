// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  annulerEnvoiEnAttente,
  journaliserSaisie,
  rebaseDirectiveReceiptsAfterStreamReset,
  retirerDirectiveReceipt,
  retirerRecusEnAttente,
  setDirectiveReceipt,
  useRecusDuFil,
  type RecusCtx
} from './chat-view-recus'
import type { DirectiveReceipt, Msg, QueuedDirective } from './chat-view-types'
import { etat, fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

type Recus = Record<string, DirectiveReceipt[]>
const texte = (text: string, streamId?: string): unknown => ({
  kind: 'text',
  text,
  ...(streamId ? { streamId } : {})
})
const reponse = (...parts: unknown[]): Msg => ({ role: 'assistant', parts }) as unknown as Msg
const demande = { role: 'user', content: 'x' } as unknown as Msg
const recu = (id: number, reste: Partial<DirectiveReceipt> = {}): DirectiveReceipt =>
  ({
    id,
    text: `t${id}`,
    status: 'sent',
    afterMessageIndex: 0,
    afterPartIndex: 0,
    ...reste
  }) as DirectiveReceipt

const banc = (fil: Msg[] | undefined, depart: Recus = {}, file: QueuedDirective[] = []) => {
  const recus = etat(depart)
  const ctx = fauxCtx<RecusCtx>({
    liveMessagesRef: { current: new Map(fil ? [['a', fil]] : []) },
    pilotFlushRef: { current: vi.fn() },
    queueRef: { current: new Map([['a', file]]) },
    setDirectiveReceipts: recus.poser
  })
  return { ctx, recus }
}

afterEach(() => vi.restoreAllMocks())

describe('garder la saisie sur disque', () => {
  it('transmet l’origine quand elle existe, et l’omet sinon', () => {
    const ecrire = vi.fn(async () => undefined)
    poserPont({ journaliserSaisie: ecrire })
    journaliserSaisie('a', 'texte', 'message')
    journaliserSaisie('a', 'texte', 'orientation', 'mode-auto')
    expect(ecrire.mock.calls).toEqual([
      ['a', 'texte', 'message'],
      ['a', 'texte', 'orientation', 'mode-auto']
    ])
  })

  it('une panne, tout de suite ou plus tard, laisse une trace sans gêner l’envoi', async () => {
    const trace = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    poserPont({ journaliserSaisie: vi.fn().mockRejectedValue(new Error('disque')) })
    journaliserSaisie('a', 'x', 'message')
    await suites()
    expect(trace).toHaveBeenCalledOnce()
    poserPont({
      journaliserSaisie: () => {
        throw new Error('pont')
      }
    })
    expect(() => journaliserSaisie('a', 'x', 'message')).not.toThrow()
    expect(trace).toHaveBeenCalledTimes(2)
    poserPont({})
    expect(() => journaliserSaisie('a', 'x', 'message')).not.toThrow()
    expect(trace).toHaveBeenCalledTimes(2)
  })
})

describe('poser un reçu', () => {
  const entree: QueuedDirective = { id: 9, text: 'oriente' }

  it('s’accroche au bout du texte déjà montré, tampon vidé d’abord', () => {
    const { ctx, recus } = banc([demande])
    ctx.pilotFlushRef.current = vi.fn(() => {
      ctx.liveMessagesRef.current.set('a', [demande, reponse(texte('un'), texte('douze'))])
    })
    setDirectiveReceipt(ctx, 'a', entree, 'sending')
    expect(recus.valeur.a).toEqual([
      {
        id: 9,
        text: 'oriente',
        status: 'sending',
        afterMessageIndex: 1,
        afterPartIndex: 1,
        afterTextOffset: 5
      }
    ])
  })

  it.each([
    ['après une demande', [demande], 0, -1],
    ['après une réponse vide', [reponse()], 0, -1],
    ['après une action', [reponse({ kind: 'action' })], 0, 0],
    ['dans un fil inconnu', undefined, -1, -1]
  ])('%s, sans position dans un texte', (_n, fil, afterMessageIndex, afterPartIndex) => {
    const { ctx, recus } = banc(fil as Msg[] | undefined)
    setDirectiveReceipt(ctx, 'a', entree, 'sent')
    expect(recus.valeur.a?.[0]).toEqual({
      id: 9,
      text: 'oriente',
      status: 'sent',
      afterMessageIndex,
      afterPartIndex
    })
  })

  it('une réponse à une question se distingue, une attente dit pourquoi', () => {
    const { ctx, recus } = banc([demande])
    setDirectiveReceipt(ctx, 'a', entree, 'attente', true, { attenteMotif: 'lot' })
    expect(recus.valeur.a?.[0]).toMatchObject({ reponse: true, attenteMotif: 'lot' })
    expect(recus.valeur.a?.[0]?.status).toBe('attente')
  })

  it('met à jour le même reçu à sa place, sans toucher aux autres fils', () => {
    const autres = [recu(1)]
    const { ctx, recus } = banc([demande, demande], { a: [recu(9), recu(2)], b: autres })
    setDirectiveReceipt(ctx, 'a', entree, 'attente', undefined, { attenteMotif: 'hors-tour' })
    expect(recus.valeur.a).toEqual([
      { ...recu(9), status: 'attente', attenteMotif: 'hors-tour' },
      recu(2)
    ])
    expect(recus.valeur.b).toBe(autres)
  })
})

describe('retirer un reçu', () => {
  it('seuls les reçus en attente ou en échec du texte parti s’en vont', () => {
    const liste = [
      recu(1, { status: 'attente', text: 'x' }),
      recu(2, { status: 'failed', text: 'x' }),
      recu(3, { status: 'sent', text: 'x' }),
      recu(4, { status: 'attente', text: 'y' })
    ]
    const { ctx, recus } = banc([], { a: liste })
    retirerRecusEnAttente(ctx, 'a', ['x'])
    expect(recus.valeur.a?.map((r) => r.id)).toEqual([3, 4])
  })

  it('rien à retirer : l’état ne bouge pas', () => {
    const depart = { a: [recu(1)] }
    const { ctx, recus } = banc([], depart)
    retirerRecusEnAttente(ctx, 'a', ['t1'])
    retirerRecusEnAttente(ctx, 'inconnu', ['t1'])
    retirerDirectiveReceipt(ctx, 'a', 99)
    retirerDirectiveReceipt(ctx, 'inconnu', 1)
    expect(recus.valeur).toBe(depart)
    retirerDirectiveReceipt(ctx, 'a', 1)
    expect(recus.valeur.a).toEqual([])
  })

  it('annuler un envoi retire une seule des entrées de même texte, puis son reçu', () => {
    const file = [1, 2, 3].map((id) => ({ id, text: id === 1 ? 'avant' : 'pareil' }))
    const { ctx } = banc([], {}, file)
    annulerEnvoiEnAttente(ctx, 'a', recu(50, { text: 'pareil' }))
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('a', [file[0], file[2]])
    expect(ctx.retirerDirectiveReceipt).toHaveBeenCalledWith('a', 50)
  })

  it('annuler la première entrée la retire ; déjà partie, seul le reçu s’en va', () => {
    const { ctx } = banc([], {}, [{ id: 1, text: 't50' }])
    annulerEnvoiEnAttente(ctx, 'a', recu(50))
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('a', [])
    annulerEnvoiEnAttente(ctx, 'z', recu(51))
    expect(ctx.setConversationQueue).toHaveBeenCalledOnce()
    expect(ctx.retirerDirectiveReceipt).toHaveBeenLastCalledWith('z', 51)
  })
})

describe('un texte effacé par une relance déplace les reçus', () => {
  const fil = [reponse(texte('a', 's'), { kind: 'action' }, texte('b', 's'), texte('c', 'autre'))]
  const rebaser = (
    recus: DirectiveReceipt[],
    messages: Msg[] | undefined = fil
  ): { avant: Recus; apres: Recus } => {
    const avant = { a: recus }
    const b = banc(messages, avant)
    rebaseDirectiveReceiptsAfterStreamReset(b.ctx, 'a', { streamId: 's' })
    return { avant, apres: b.recus.valeur }
  }

  it('recule de ce qui a disparu avant lui', () => {
    const { apres } = rebaser([recu(1, { afterPartIndex: 3, afterTextOffset: 1 })])
    expect(apres.a?.[0]).toMatchObject({ afterPartIndex: 1, afterTextOffset: 1 })
  })

  it('son propre appui effacé : recule d’un cran de plus, sans position de texte', () => {
    const { apres } = rebaser([recu(1, { afterPartIndex: 2, afterTextOffset: 1 })])
    expect(apres.a?.[0]?.afterPartIndex).toBe(0)
    expect(apres.a?.[0]?.afterTextOffset).toBeUndefined()
  })

  it('tout effacé avant lui : se pose devant ce qui reste', () => {
    const { apres } = rebaser([recu(1, { afterPartIndex: 0, afterTextOffset: 1 })])
    expect(apres.a?.[0]).toMatchObject({ afterPartIndex: 0, afterTextOffset: 0 })
  })

  it.each([
    ['sans appui', [recu(1, { afterPartIndex: -1 })], fil],
    ['sur une demande', [recu(1, { afterPartIndex: 1 })], [demande]],
    ['sur un fil absent', [recu(1, { afterPartIndex: 1 })], []],
    ['sans texte effacé', [recu(1, { afterPartIndex: 0 })], [reponse(texte('c', 'autre'))]]
  ] as [string, DirectiveReceipt[], Msg[]][])('%s : rien ne bouge', (_n, recus, messages) => {
    const { avant, apres } = rebaser(recus, messages)
    expect(apres).toBe(avant)
  })
})

describe('reçus du fil ouvert', () => {
  const orientation = { texte: 'relu', ts: 1, turnId: 't' }
  const duTour = { ...reponse(texte('ok')), turnId: 't' } as Msg
  const monter = (activeId: string | null, messages: Msg[] = [demande, duTour]) =>
    monterCrochet(() => useRecusDuFil({ activeId, messagesRef: { current: messages } }))

  it('sans fil ou sans canal, rien n’est lu', async () => {
    const lire = vi.fn(async () => [])
    poserPont({ orientationsDeConversation: lire })
    const sansFil = monter(null)
    expect(lire).not.toHaveBeenCalled()
    expect(sansFil.lire().activeDirectiveReceipts).toEqual([])
    poserPont({})
    expect(() => monter('a')).not.toThrow()
  })

  it('rejoue les consignes du journal dans un fil encore sans reçu', async () => {
    poserPont({ orientationsDeConversation: vi.fn(async () => [orientation]) })
    const m = monter('a')
    await act(suites)
    expect(m.lire().activeDirectiveReceipts).toMatchObject([{ text: 'relu', afterMessageIndex: 1 }])
  })

  it('un journal illisible ne casse rien', async () => {
    poserPont({ orientationsDeConversation: vi.fn().mockRejectedValue(new Error('non')) })
    const m = monter('a')
    await act(suites)
    expect(m.lire().activeDirectiveReceipts).toEqual([])
  })

  it('groupe les reçus par message, sauf ceux sans message', async () => {
    poserPont({ orientationsDeConversation: vi.fn(async () => []) })
    const m = monter('a')
    const [r1, r2, r3, r4] = [
      recu(1, { afterMessageIndex: 0 }),
      recu(2, { afterMessageIndex: 0 }),
      recu(3, { afterMessageIndex: 2 }),
      recu(4, { afterMessageIndex: -1 })
    ]
    await act(async () => m.lire().setDirectiveReceipts({ a: [r1, r2, r3, r4], b: [recu(5)] }))
    expect(m.lire().activeDirectiveReceipts).toHaveLength(4)
    expect([...m.lire().activeDirectiveReceiptsByMessage]).toEqual([
      [0, [r1, r2]],
      [2, [r3]]
    ])
  })

  it('les reçus du direct gagnent sur ceux du journal', async () => {
    let rendre = (_: unknown): void => undefined
    poserPont({ orientationsDeConversation: () => new Promise((ok) => (rendre = ok)) })
    const m = monter('a')
    await act(async () => m.lire().setDirectiveReceipts({ a: [recu(1)] }))
    await act(async () => {
      rendre([orientation])
      await suites()
    })
    expect(m.lire().activeDirectiveReceipts).toEqual([recu(1)])
  })
})
