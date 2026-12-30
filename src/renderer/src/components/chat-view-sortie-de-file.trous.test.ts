// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  optionsDeSortieDeFile,
  relacherApresLeVerrou,
  useDrainDuFilAffiche,
  useLotsDesFilsNonAffiches
} from './chat-view-sortie-de-file'
import type { ChatAttachment, QueuedDirective } from './chat-view-types'
import { fauxCtx, monterCrochet } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof useDrainDuFilAffiche>[0]
const entree = (id: number, reste: Partial<QueuedDirective> = {}): QueuedDirective =>
  ({ id, text: `t${id}`, ...reste }) as QueuedDirective
const banc = (files: Record<string, QueuedDirective[]>, valeurs: Partial<Ctx> = {}): Ctx =>
  fauxCtx<Ctx>({
    activeId: 'a',
    activeRef: { current: 'a' },
    busy: false,
    busyConversations: new Set(),
    interruptingConversationsRef: { current: new Set() },
    lotsRetenusDansLeFil: vi.fn(() => false),
    queueRef: { current: new Map(Object.entries(files)) },
    stopDemandeRef: { current: new Set() },
    stoppedQueueDrainRef: { current: new Set() },
    teteRetenueParLeVerrou: vi.fn(() => false),
    ...valeurs
  })

describe('ce qu’une entrée emporte en partant', () => {
  it('une entrée simple part toute seule, sans toucher à la saisie', () => {
    expect(optionsDeSortieDeFile(entree(1, { attachments: [] }))).toStrictEqual({
      keepComposerDraft: true,
      automatique: true,
      redemarrage: undefined
    })
  })

  it('garde pièces, origine et fil visé ; après un conseil, ce n’est pas automatique', () => {
    const piece = { name: 'p' } as unknown as ChatAttachment
    const options = { attachments: [piece], suiteDuModeAuto: true, redemarrage: 'auto' } as const
    expect(
      optionsDeSortieDeFile(entree(1, { ...options, apresConseil: true } as never), 'b')
    ).toStrictEqual({
      keepComposerDraft: true,
      apresConseil: true,
      redemarrage: 'auto',
      suiteDuModeAuto: true,
      targetConversationId: 'b',
      piecesJointesImposees: [piece]
    })
  })
})

describe('le fil affiché', () => {
  const monter = (ctx: Ctx): ReturnType<typeof monterCrochet> =>
    monterCrochet(() => useDrainDuFilAffiche(ctx))

  it('à la fin du tour, envoie le premier et garde le reste ; l’arrêt affiché s’efface', () => {
    const ctx = banc(
      { a: [entree(1), entree(2)] },
      { busy: true, interruptingConversationsRef: { current: new Set(['a']) } }
    )
    const m = monter(ctx)
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.setConversationInterrupting).not.toHaveBeenCalled()
    ctx.busy = false
    m.redessiner()
    expect(ctx.setConversationInterrupting).toHaveBeenCalledWith('a', false)
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('a', [entree(2)])
    expect(vi.mocked(ctx.send).mock.calls).toEqual([
      ['t1', expect.not.objectContaining({ targetConversationId: 'a' })]
    ])
  })

  it('une suite de conseil part vers SON fil', () => {
    const ctx = banc({ a: [entree(1, { apresConseil: true })] })
    monter(ctx)
    expect(ctx.send).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ targetConversationId: 'a' })
    )
    expect(ctx.setConversationInterrupting).not.toHaveBeenCalled()
  })

  it('un Stop retient la file une fois, pas pour toujours', () => {
    const ctx = banc({ a: [entree(1)] }, { stoppedQueueDrainRef: { current: new Set(['a']) } })
    const m = monter(ctx)
    expect(ctx.send).not.toHaveBeenCalled()
    ctx.busy = true
    m.redessiner()
    ctx.busy = false
    m.redessiner()
    expect(ctx.send).toHaveBeenCalledOnce()
  })

  it.each([
    ['sans fil', { activeRef: { current: null } }],
    ['limite atteinte', { lotsRetenusDansLeFil: vi.fn(() => true) }],
    ['verrou tenu', { teteRetenueParLeVerrou: vi.fn(() => true) }],
    ['file refusée', { setConversationQueue: vi.fn(() => false) }]
  ] as [string, Partial<Ctx>][])('%s : rien ne part', (_n, valeurs) => {
    const ctx = banc({ a: [entree(1)] }, valeurs)
    monter(ctx)
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('file vide : rien ne part', () => {
    const ctx = banc({})
    monter(ctx)
    expect(ctx.setConversationQueue).not.toHaveBeenCalled()
  })
})

describe('les fils quittés des yeux', () => {
  /** Le fil b a des lots et on l'a vu tourner ; `fin` joue la fin de son tour. */
  const banc2 = (valeurs: Partial<Ctx> = {}) => {
    const ctx = banc({ b: [entree(1, { lot: true }), entree(2, { lot: true })] }, valeurs)
    const m = monterCrochet(() => useLotsDesFilsNonAffiches(ctx))
    const occuper = (...ids: string[]): void => {
      ctx.busyConversations = new Set(ids)
      m.redessiner()
    }
    m.lire().current.add('b')
    return { ctx, lots: m.lire().current, occuper }
  }

  it('la fin d’un tour vu tourner envoie le lot suivant, un seul', () => {
    const { ctx, occuper } = banc2()
    occuper('b')
    expect(ctx.send).not.toHaveBeenCalled()
    occuper()
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('b', [entree(2, { lot: true })])
    expect(vi.mocked(ctx.send).mock.calls).toEqual([
      ['t1', expect.objectContaining({ targetConversationId: 'b' })]
    ])
    occuper()
    expect(ctx.send).toHaveBeenCalledOnce()
  })

  it('un tour jamais vu ne relâche rien', () => {
    const { ctx, occuper } = banc2()
    occuper()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it.each([
    ['fil affiché', { activeId: 'b' }],
    ['file gelée', { stoppedQueueDrainRef: { current: new Set(['b']) } }],
    ['Stop', { stopDemandeRef: { current: new Set(['b']) } }],
    ['limite', { lotsRetenusDansLeFil: vi.fn(() => true) }],
    ['verrou', { teteRetenueParLeVerrou: vi.fn(() => true) }],
    ['file refusée', { setConversationQueue: vi.fn(() => false) }]
  ] as [string, Partial<Ctx>][])('%s : rien ne part', (_n, valeurs) => {
    const { ctx, occuper } = banc2(valeurs)
    occuper('b')
    occuper()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('un fil dont la file est vide n’est plus suivi', () => {
    const { ctx, lots, occuper } = banc2()
    ctx.queueRef.current.delete('b')
    occuper('b')
    expect(lots.has('b')).toBe(false)
  })

  it('la suite d’un conseil fini part même sans avoir vu son tour, sauf affiché ou occupé', () => {
    const suite = (): QueuedDirective[] => [entree(1, { apresConseil: true })]
    const ctx = banc(
      { a: suite(), b: suite(), c: suite(), d: [entree(2)] },
      { busyConversations: new Set(['c']) }
    )
    monterCrochet(() => useLotsDesFilsNonAffiches(ctx))
    expect(vi.mocked(ctx.drainerApresVerrou).mock.calls).toEqual([['b']])
  })
})

describe('le verrou d’un envoi se lève', () => {
  it('le résumé d’abord, puis la file, une fois chacun', () => {
    type Verrou = Parameters<typeof relacherApresLeVerrou>[0]
    const ordre: string[] = []
    const ctx = fauxCtx<Verrou>({
      compactionEnAttenteRef: { current: new Set(['a']) },
      drainApresVerrouRef: { current: new Set(['a']) },
      lancerCompactionAuto: vi.fn(() => void ordre.push('résumé')),
      drainerApresVerrou: vi.fn(() => void ordre.push('file'))
    })
    relacherApresLeVerrou(ctx, 'b')
    expect(ordre).toEqual([])
    relacherApresLeVerrou(ctx, 'a')
    expect(ordre).toEqual(['résumé', 'file'])
    ctx.compactionEnAttenteRef.current.clear()
    relacherApresLeVerrou(ctx, 'a')
    expect(ordre).toHaveLength(2)
  })
})
