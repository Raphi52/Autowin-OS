import { describe, expect, it, vi } from 'vitest'
import {
  drainerApresVerrou,
  enqueueMessage,
  lancerCompactionAuto,
  lotsRetenusDansLeFil,
  marquerRecusDesLots,
  setConversationBusy,
  setConversationInterrupting,
  setConversationQueue,
  teteRetenueParLeVerrou,
  type FileAttenteCtx
} from './chat-view-file-attente'
import { COMPACT_REQUEST } from '../../../shared/context-gauge'
import type { ChatAttachment, DirectiveReceipt, Msg, QueuedDirective } from './chat-view-types'
import { etat, fauxCtx } from './chat-view-ctx.test-helpers'

const entree = (id: number, reste: Partial<QueuedDirective> = {}): QueuedDirective =>
  ({ id, text: `t${id}`, ...reste }) as QueuedDirective
const recu = (id: number, reste: Partial<DirectiveReceipt>): DirectiveReceipt =>
  ({ id, text: `t${id}`, status: 'attente', ...reste }) as DirectiveReceipt
const LIMITE = "You've hit your session limit · resets 3:20pm (Europe/Paris)"
const coupe = [
  { role: 'assistant', status: 'failed', parts: [{ kind: 'error', message: LIMITE }] }
] as unknown as Msg[]

const banc = (
  file: QueuedDirective[] = [],
  valeurs: Partial<FileAttenteCtx> = {}
): FileAttenteCtx =>
  fauxCtx<FileAttenteCtx>({
    busyConversationsRef: { current: new Set() },
    compactionEnAttenteRef: { current: new Set() },
    dernierMessageUtilisateurDe: vi.fn(() => 'bonjour'),
    drainApresVerrouRef: { current: new Set() },
    interruptingConversationsRef: { current: new Set() },
    liveMessagesRef: { current: new Map() },
    lotsRetenusDansLeFil: vi.fn(() => false),
    lotsRetenusRef: { current: new Set() },
    nextQueueEntryIdRef: { current: 10 },
    queueRef: { current: new Map(file.length ? [['a', file]] : []) },
    sendLocksRef: { current: new Set() },
    stopDemandeRef: { current: new Set() },
    stoppedQueueDrainRef: { current: new Set() },
    teteRetenueParLeVerrou: vi.fn(() => false),
    ...valeurs
  })

describe('occupé, en arrêt', () => {
  it.each([
    ['occupé', setConversationBusy, 'busyConversationsRef', 'setBusyConversations'],
    [
      'en arrêt',
      setConversationInterrupting,
      'interruptingConversationsRef',
      'setInterruptingConversations'
    ]
  ] as const)('%s : posé puis retiré, en mémoire et à l’écran', (_n, poser, ref, ecran) => {
    const ctx = banc()
    ctx[ref].current.add('b')
    poser(ctx, 'a', true)
    expect(ctx[ecran]).toHaveBeenLastCalledWith(new Set(['b', 'a']))
    poser(ctx, 'a', false)
    expect(ctx[ecran]).toHaveBeenLastCalledWith(new Set(['b']))
    expect([...ctx[ref].current]).toEqual(['b'])
  })

  it('un tour qui repart relâche les lots retenus ; sa fin, ou un fil sans lot, non', () => {
    const ctx = banc([], { lotsRetenusRef: { current: new Set(['a']) } })
    setConversationBusy(ctx, 'a', false)
    expect(ctx.lotsRetenusRef.current.has('a')).toBe(true)
    expect(ctx.marquerRecusDesLots).not.toHaveBeenCalled()
    setConversationBusy(ctx, 'a', true)
    expect(ctx.lotsRetenusRef.current.has('a')).toBe(false)
    expect(ctx.marquerRecusDesLots).toHaveBeenCalledExactlyOnceWith('a', 'lot')
    setConversationBusy(ctx, 'a', true)
    expect(ctx.marquerRecusDesLots).toHaveBeenCalledOnce()
  })
})

describe('changer la file', () => {
  it('retire les reçus des textes sortis, garde les lots retenus tant qu’il en reste', () => {
    const [un, deux] = [entree(1), entree(2)]
    const ctx = banc([un, deux], { lotsRetenusRef: { current: new Set(['a']) } })
    setConversationQueue(ctx, 'a', [deux])
    expect(ctx.queueRef.current.get('a')).toEqual([deux])
    expect(ctx.retirerRecusEnAttente).toHaveBeenCalledExactlyOnceWith('a', ['t1'])
    expect(ctx.lotsRetenusRef.current.has('a')).toBe(true)
    setConversationQueue(ctx, 'a', [])
    expect(ctx.queueRef.current.has('a')).toBe(false)
    expect(ctx.lotsRetenusRef.current.has('a')).toBe(false)
  })

  it('un ajout ne retire aucun reçu', () => {
    const ctx = banc()
    setConversationQueue(ctx, 'a', [entree(1)])
    expect(ctx.retirerRecusEnAttente).not.toHaveBeenCalled()
  })

  it('range un message ordinaire avant ceux à passer en dernier, et ceux-ci à la fin', () => {
    const [un, btw] = [entree(1), entree(2, { mode: 'btw' })]
    const ctx = banc([un, btw])
    enqueueMessage(ctx, 'a', 'neuf')
    expect(ctx.setConversationQueue).toHaveBeenLastCalledWith('a', [
      un,
      { id: 10, text: 'neuf', mode: undefined },
      btw
    ])
    enqueueMessage(ctx, 'a', 'dernier', 'btw')
    expect(ctx.setConversationQueue).toHaveBeenLastCalledWith('a', [
      un,
      btw,
      { id: 11, text: 'dernier', mode: 'btw' }
    ])
    const queDuBtw = banc([btw])
    enqueueMessage(queDuBtw, 'a', 'neuf')
    expect(vi.mocked(queDuBtw.setConversationQueue).mock.calls[0]?.[1][1]).toBe(btw)
  })

  it('garde ses pièces et son origine, et rien de plus', () => {
    const piece = { name: 'p' } as unknown as ChatAttachment
    const ctx = banc()
    enqueueMessage(ctx, 'a', 'x', undefined, [piece], {
      lot: true,
      apresConseil: true,
      suiteDuModeAuto: true,
      redemarrage: 'auto'
    })
    const mise = (): unknown => vi.mocked(ctx.setConversationQueue).mock.lastCall?.[1][0]
    expect(mise()).toStrictEqual({
      id: 10,
      text: 'x',
      mode: undefined,
      attachments: [piece],
      lot: true,
      apresConseil: true,
      suiteDuModeAuto: true,
      redemarrage: 'auto'
    })
    enqueueMessage(ctx, 'a', 'x', undefined, [])
    expect(mise()).toStrictEqual({ id: 11, text: 'x', mode: undefined })
  })

  it('un message écrit après Stop lève le gel ; une suite du mode auto, non', () => {
    const ctx = banc([], { stoppedQueueDrainRef: { current: new Set(['a']) } })
    enqueueMessage(ctx, 'a', 'x', undefined, undefined, { suiteDuModeAuto: true })
    expect(ctx.stoppedQueueDrainRef.current.has('a')).toBe(true)
    enqueueMessage(ctx, 'a', 'x')
    expect(ctx.stoppedQueueDrainRef.current.has('a')).toBe(false)
  })
})

describe('lots retenus par la limite', () => {
  it('le reçu des seuls lots en attente change de raison', () => {
    const liste = [
      recu(1, { attenteMotif: 'lot' }),
      recu(2, { attenteMotif: 'lot-quota' }),
      recu(3, { attenteMotif: 'hors-tour' }),
      recu(4, { attenteMotif: 'lot', status: 'sent' })
    ]
    const recus = etat<Record<string, DirectiveReceipt[]>>({ a: liste })
    marquerRecusDesLots(banc([], { setDirectiveReceipts: recus.poser }), 'a', 'lot-quota')
    expect(recus.valeur.a?.map((r) => r.attenteMotif)).toEqual([
      'lot-quota',
      'lot-quota',
      'hors-tour',
      'lot'
    ])
    const sansLot = { a: [recu(3, { attenteMotif: 'hors-tour' })] }
    const autres = etat<Record<string, DirectiveReceipt[]>>(sansLot)
    const ctx = banc([], { setDirectiveReceipts: autres.poser })
    marquerRecusDesLots(ctx, 'a', 'lot')
    marquerRecusDesLots(ctx, 'inconnu', 'lot')
    expect(autres.valeur).toBe(sansLot)
  })

  it('le lot suivant attend quand le précédent a buté sur la limite', () => {
    const lots = [entree(1, { lot: true })]
    const ctx = banc(lots, { liveMessagesRef: { current: new Map([['a', coupe]]) } })
    expect(lotsRetenusDansLeFil(ctx, 'a')).toBe(true)
    expect(ctx.lotsRetenusRef.current.has('a')).toBe(true)
    expect(ctx.marquerRecusDesLots).toHaveBeenCalledExactlyOnceWith('a', 'lot-quota')
    ctx.liveMessagesRef.current.clear()
    expect(lotsRetenusDansLeFil(ctx, 'a')).toBe(true)
  })

  it('sans limite, sans lot en tête ou sans file : rien n’est retenu', () => {
    expect(lotsRetenusDansLeFil(banc([entree(1, { lot: true })]), 'a')).toBe(false)
    const memoire = { liveMessagesRef: { current: new Map([['a', coupe]]) } }
    expect(lotsRetenusDansLeFil(banc([entree(1)], memoire), 'a')).toBe(false)
    expect(lotsRetenusDansLeFil(banc([], memoire), 'a')).toBe(false)
  })
})

describe('le verrou d’envoi', () => {
  it('retient la tête et s’en souvient ; libre, laisse passer', () => {
    const ctx = banc([], { sendLocksRef: { current: new Set(['a']) } })
    expect(teteRetenueParLeVerrou(ctx, 'a')).toBe(true)
    expect(teteRetenueParLeVerrou(ctx, 'b')).toBe(false)
    expect([...ctx.drainApresVerrouRef.current]).toEqual(['a'])
  })

  it('levé, le premier message en file part et les autres restent', () => {
    const [un, deux] = [entree(1), entree(2)]
    const ctx = banc([un, deux])
    drainerApresVerrou(ctx, 'a')
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('a', [deux])
    expect(ctx.send).toHaveBeenCalledExactlyOnceWith(
      't1',
      expect.objectContaining({ targetConversationId: 'a', keepComposerDraft: true })
    )
  })

  it.each([
    ['un tour reparti', { busyConversationsRef: { current: new Set(['a']) } }],
    ['un verrou repris', { teteRetenueParLeVerrou: vi.fn(() => true) }],
    ['une file gelée', { stoppedQueueDrainRef: { current: new Set(['a']) } }],
    ['un Stop', { stopDemandeRef: { current: new Set(['a']) } }],
    ['une limite', { lotsRetenusDansLeFil: vi.fn(() => true) }],
    ['une file refusée', { setConversationQueue: vi.fn(() => false) }]
  ] as [string, Partial<FileAttenteCtx>][])('%s : rien ne part', (_n, valeurs) => {
    const ctx = banc([entree(1)], valeurs)
    drainerApresVerrou(ctx, 'a')
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('file vide : rien ne part', () => {
    const ctx = banc()
    drainerApresVerrou(ctx, 'a')
    expect(ctx.setConversationQueue).not.toHaveBeenCalled()
    expect(ctx.send).not.toHaveBeenCalled()
  })
})

describe('résumé automatique du fil', () => {
  it('part tout de suite si le fil est libre', () => {
    const ctx = banc([], { compactionEnAttenteRef: { current: new Set(['a']) } })
    lancerCompactionAuto(ctx, 'a')
    expect(ctx.send).toHaveBeenCalledWith(COMPACT_REQUEST, { targetConversationId: 'a' })
    expect(ctx.compactionEnAttenteRef.current.size).toBe(0)
  })

  it.each(['sendLocksRef', 'busyConversationsRef'] as const)('attend si %s le tient', (ref) => {
    const ctx = banc([], { [ref]: { current: new Set(['a']) } })
    lancerCompactionAuto(ctx, 'a')
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.compactionEnAttenteRef.current.has('a')).toBe(true)
  })

  it('ne redouble pas un résumé déjà demandé ; un fil sans demande en reçoit un', () => {
    const deja = banc([], { dernierMessageUtilisateurDe: vi.fn(() => ` ${COMPACT_REQUEST} `) })
    lancerCompactionAuto(deja, 'a')
    expect(deja.send).not.toHaveBeenCalled()
    const vide = banc([], { dernierMessageUtilisateurDe: vi.fn(() => undefined) })
    lancerCompactionAuto(vide, 'a')
    expect(vide.send).toHaveBeenCalledOnce()
  })
})
