// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  autoResumeOnce,
  loadConv,
  patchLast,
  publierFil,
  reconcilierTourNonClos,
  refreshConvs,
  reloadActiveFromStore,
  replayTurnJournal,
  type FilCtx
} from './chat-view-fil'
import { etat, fauxCtx, suites } from './chat-view-ctx.test-helpers'
import { memoriserBrouillon } from './brouillons-persistes'
import { derniereConversationOuverte, memoriserDerniereConversation } from './derniere-conversation'
import { memoriserPositionLecture } from './position-lecture'
import type { Conv, Msg } from './chat-view-types'

const api: Record<string, ReturnType<typeof vi.fn>> = {}
let trace: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  window.localStorage.clear()
  for (const nom of Object.keys(api)) delete api[nom]
  vi.stubGlobal('api', api)
  trace = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const demande = (content: string): Msg => ({ role: 'user', content, ts: 1 }) as unknown as Msg
const reponse = (texte: string, plus: object = {}): Msg =>
  ({
    role: 'assistant',
    done: true,
    status: 'completed',
    parts: texte ? [{ kind: 'text', text: texte }] : [],
    ...plus
  }) as unknown as Msg
const fil = (id: string, plus: object = {}): Conv =>
  ({ id, title: id, updatedAt: 1, ...plus }) as unknown as Conv
const textes = (messages: readonly Msg[] | undefined): string[] =>
  (messages ?? []).map((m) =>
    m.role === 'user' ? m.content : m.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('')
  )

function banc(valeurs: Partial<FilCtx> = {}): {
  ctx: FilCtx
  charge: { valeur: { status: string; error?: string } }
  messages: { valeur: Msg[] }
} {
  const charge = etat<{ status: string; error?: string }>({ status: 'idle' })
  const messages = etat<Msg[]>([])
  const ctx = fauxCtx<FilCtx>({
    activeRef: { current: null },
    busyConversationsRef: { current: new Set() },
    convsRef: { current: [] },
    liveMessagesRef: { current: new Map() },
    loadConversationRequestRef: { current: 0 },
    mosaicIdsRef: { current: [] },
    replayedTurnsRef: { current: new Set() },
    sendRef: { current: vi.fn(async () => undefined) },
    setConvLoad: charge.poser as FilCtx['setConvLoad'],
    setMessages: messages.poser,
    ...valeurs
  })
  return { ctx, charge, messages }
}

describe('ouvrir un fil', () => {
  it('le lit, l’affiche, retient ce choix et le marque vu', async () => {
    api.conversation = vi.fn(async () => fil('A', { messages: [demande('salut')] }))
    const { ctx, charge, messages } = banc()
    await loadConv(ctx, fil('A', { updatedAt: 7 }))
    expect(textes(messages.valeur)).toEqual(['salut'])
    expect(textes(ctx.liveMessagesRef.current.get('A'))).toEqual(['salut'])
    expect(ctx.activeRef.current).toBe('A')
    expect(ctx.setActiveId).toHaveBeenCalledWith('A')
    expect(charge.valeur.status).toBe('loading')
    expect(ctx.resetConvLoad).toHaveBeenCalledOnce()
    expect(ctx.marquerConversationVue).toHaveBeenCalledWith('A', 7)
    expect(ctx.setListeTelOuverte).toHaveBeenCalledWith(false)
    expect(ctx.switchComposerDraft).toHaveBeenCalledWith('A')
    expect(ctx.reconcilierTourNonClos).toHaveBeenCalledWith('A')
    expect(derniereConversationOuverte([{ id: 'A' }])).toBe('A')
    // Aucune position retenue : on suit la fin du fil.
    expect(ctx.followTailRef.current).toBe(true)
    expect(ctx.setHasNewActivity).toHaveBeenCalledWith(false)
    expect(ctx.setScrolledAwayFromTail).toHaveBeenCalledWith(false)
    expect(ctx.basculeConvRef.current).toBe(true)
    expect(ctx.gesteLecteurRef.current).toBe(false)
  })

  it('remet le lecteur où il en était', async () => {
    memoriserPositionLecture('A', { scrollTop: 120, clientHeight: 100, scrollHeight: 5_000 })
    const { ctx } = banc()
    await loadConv(ctx, fil('A', { messages: [demande('salut')] }))
    expect(ctx.positionARestaurerRef.current?.top).toBe(120)
    expect(ctx.followTailRef.current).toBe(false)
    expect(ctx.setScrolledAwayFromTail).toHaveBeenCalledWith(true)
  })

  it.each([
    ['lecture en panne', () => Promise.reject(new Error('disque')), 'disque'],
    ['panne sans message', () => Promise.reject('coupé'), 'coupé'],
    ['fil introuvable', async () => null, expect.stringMatching(/\S/)]
  ])('%s : l’erreur se voit et l’ancien fil reste', async (_cas, lire, erreur) => {
    api.conversation = vi.fn(lire)
    const { ctx, charge } = banc()
    ctx.activeRef.current = 'Z'
    await loadConv(ctx, fil('A'))
    expect(charge.valeur).toMatchObject({ status: 'error', error: erreur, target: { id: 'A' } })
    expect(ctx.activeRef.current).toBe('Z')
  })

  it.each([
    ['réponse', true],
    ['panne', false]
  ])('une %s arrivée après un autre clic ne repeint rien', async (_cas, reussit) => {
    let finir: () => void = () => undefined
    api.conversation = vi.fn(
      () =>
        new Promise((ok, ko) => {
          finir = () => (reussit ? ok(fil('A', { messages: [demande('A')] })) : ko(new Error('x')))
        })
    )
    const { ctx, charge, messages } = banc()
    const lente = loadConv(ctx, fil('A'))
    await loadConv(ctx, fil('B', { messages: [demande('B')] }))
    finir()
    await lente
    expect(ctx.activeRef.current).toBe('B')
    expect(textes(messages.valeur)).toEqual(['B'])
    expect(charge.valeur.status).toBe('loading')
  })

  it('un enregistrement vide ne vide pas l’écran ; sans repli il reste vide', async () => {
    const { ctx, messages } = banc()
    await loadConv(ctx, fil('A', { messages: [] }), [demande('déjà là')])
    expect(textes(messages.valeur)).toEqual(['déjà là'])
    await loadConv(ctx, fil('B', { messages: [] }), [])
    expect(messages.valeur).toEqual([])
    await loadConv(ctx, fil('C', { messages: [demande('lu')] }), [demande('repli')])
    expect(textes(messages.valeur)).toEqual(['lu'])
  })
})

describe('tour relu non clos', () => {
  const enCours = (): Msg => reponse('', { done: false, status: 'streaming' })
  const avec = (messages: Msg[], occupes: string[] = []): FilCtx =>
    banc({
      activeRef: { current: 'A' },
      busyConversationsRef: { current: new Set(occupes) },
      liveMessagesRef: { current: new Map([['A', messages]]) }
    }).ctx

  it('mort : le fil est libéré et la bulle passe « interrompue »', async () => {
    api.pilotChatActive = vi.fn(async () => ({ active: false }))
    const ctx = avec([enCours()])
    await reconcilierTourNonClos(ctx, 'A')
    expect(ctx.setConversationBusy).toHaveBeenCalledWith('A', false)
    const patch = vi.mocked(ctx.patchLast).mock.calls[0]
    expect(patch[0]).toBe('A')
    const bulle = { done: false, status: 'streaming' } as Parameters<(typeof patch)[1]>[0]
    patch[1](bulle)
    expect(bulle).toMatchObject({ done: true, status: 'interrupted' })
    const echouee = { done: false, status: 'failed' } as Parameters<(typeof patch)[1]>[0]
    patch[1](echouee)
    expect(echouee).toMatchObject({ done: true, status: 'failed' })
  })

  it('vivant : le fil est marqué occupé, une seule fois', async () => {
    api.pilotChatActive = vi.fn(async () => ({ active: true }))
    const libre = avec([enCours(), reponse('récapitulatif')])
    await reconcilierTourNonClos(libre, 'A')
    expect(libre.setConversationBusy).toHaveBeenCalledWith('A', true)
    const occupe = avec([enCours()], ['A'])
    await reconcilierTourNonClos(occupe, 'A')
    expect(occupe.setConversationBusy).not.toHaveBeenCalled()
    for (const ctx of [libre, occupe]) expect(ctx.patchLast).not.toHaveBeenCalled()
  })

  it.each([
    ['sonde en panne', () => Promise.reject(new Error('x'))],
    ['sonde sans réponse', async () => undefined]
  ])('%s : rien ne change', async (_cas, sonder) => {
    api.pilotChatActive = vi.fn(sonder)
    const ctx = avec([enCours()])
    await expect(reconcilierTourNonClos(ctx, 'A')).resolves.toBeUndefined()
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
    expect(ctx.patchLast).not.toHaveBeenCalled()
  })

  it('aucune bulle ouverte : l’app n’est pas sondée', async () => {
    api.pilotChatActive = vi.fn(async () => ({ active: false }))
    await reconcilierTourNonClos(avec([demande('x'), reponse('fini')]), 'A')
    expect(api.pilotChatActive).not.toHaveBeenCalled()
  })

  it('mort, mais sa bulle n’est pas la dernière : elle n’est pas réécrite', async () => {
    api.pilotChatActive = vi.fn(async () => ({ active: false }))
    const ctx = avec([enCours(), reponse('récapitulatif')])
    await reconcilierTourNonClos(ctx, 'A')
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
    expect(ctx.patchLast).not.toHaveBeenCalled()
  })

  it('fil quitté et oublié pendant la sonde : rien ne change', async () => {
    const ctx = avec([enCours()])
    api.pilotChatActive = vi.fn(async () => {
      ctx.activeRef.current = 'B'
      ctx.liveMessagesRef.current.delete('A')
      return { active: true }
    })
    await reconcilierTourNonClos(ctx, 'A')
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
  })
})

describe('reprise au démarrage', () => {
  const tour = (conversationId: string, events: number, age = 1_000): object => ({
    conversationId,
    turnId: `t-${conversationId}`,
    events,
    updatedAt: Date.now() - age
  })
  const recent = (id: string, dernierMessage: number): Conv =>
    fil(id, { lastUserMessageAt: dernierMessage, updatedAt: dernierMessage })
  const TOUS = [recent('A', 10), recent('B', 30), recent('C', 20)]
  const ouverts = (ctx: FilCtx): string[] => vi.mocked(ctx.loadConv).mock.calls.map(([c]) => c.id)

  it('un tour coupé s’ouvre et se rejoue', async () => {
    api.unfinishedTurns = vi.fn(async () => [tour('A', 3)])
    memoriserDerniereConversation('C')
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ouverts(ctx)).toEqual(['A'])
    expect(ctx.replayTurnJournal).toHaveBeenCalledWith('A', 't-A')
  })

  it('un message à moitié écrit ailleurs garde l’écran ; le tour coupé est rejoué quand même', async () => {
    api.unfinishedTurns = vi.fn(async () => [tour('A', 3)])
    memoriserDerniereConversation('C')
    memoriserBrouillon('C', 'à moitié écrit')
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ouverts(ctx)).toEqual(['C'])
    expect(ctx.replayTurnJournal).toHaveBeenCalledExactlyOnceWith('A', 't-A')
  })

  it('brouillon dans le fil du tour coupé : rejoué une seule fois', async () => {
    api.unfinishedTurns = vi.fn(async () => [tour('C', 3)])
    memoriserDerniereConversation('C')
    memoriserBrouillon('C', 'à moitié écrit')
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ouverts(ctx)).toEqual(['C'])
    expect(ctx.replayTurnJournal).toHaveBeenCalledOnce()
  })

  it.each([
    ['le dernier fil ouvert', 'C', 'C'],
    ['sans mémoire, celui où l’on a parlé en dernier', undefined, 'B']
  ])('rien à reprendre : %s', async (_cas, memoire, attendu) => {
    if (memoire) memoriserDerniereConversation(memoire)
    api.unfinishedTurns = vi.fn(async () => [])
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ouverts(ctx)).toEqual([attendu])
    expect(ctx.replayTurnJournal).not.toHaveBeenCalled()
  })

  it('aucun fil : rien ne s’ouvre ; inventaire en panne : elle se retrouve et rien ne s’ouvre', async () => {
    api.unfinishedTurns = vi.fn(async () => [])
    const vide = banc().ctx
    await autoResumeOnce(vide, [])
    expect(ouverts(vide)).toEqual([])
    const panne = new Error('pont coupé')
    api.unfinishedTurns = vi.fn().mockRejectedValue(panne)
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ouverts(ctx)).toEqual([])
    expect(trace).toHaveBeenCalledWith(expect.stringContaining('unfinished-turns'), panne)
  })

  it('un tour mort sans rien produire repart seul : le plus récent, et lui seul', async () => {
    api.unfinishedTurns = vi.fn(async () => [tour('A', 0, 9_000), tour('C', 0, 1_000)])
    api.conversation = vi.fn(async (id: string) => ({
      messages: [demande(`demande ${id}`), { role: 'assistant', status: 'interrupted', parts: [] }]
    }))
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ctx.sendRef.current).toHaveBeenCalledExactlyOnceWith('demande C', {
      targetConversationId: 'C'
    })
  })

  it('une relance qui échoue se retrouve, et le candidat suivant est essayé', async () => {
    const panne = new Error('fil illisible')
    api.unfinishedTurns = vi.fn(async () => [tour('A', 0, 9_000), tour('C', 0, 1_000)])
    api.conversation = vi.fn(async (id: string) => {
      if (id === 'C') throw panne
      return {
        messages: [demande('demande A'), { role: 'assistant', status: 'interrupted', parts: [] }]
      }
    })
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(trace).toHaveBeenCalledWith(expect.stringContaining('relance-gratuite'), panne)
    expect(ctx.sendRef.current).toHaveBeenCalledExactlyOnceWith('demande A', {
      targetConversationId: 'A'
    })
  })

  it('un tour qui avait déjà écrit n’est pas relancé', async () => {
    api.unfinishedTurns = vi.fn(async () => [tour('A', 0)])
    api.conversation = vi.fn(async () => ({
      messages: [
        demande('x'),
        { role: 'assistant', status: 'interrupted', parts: [{ kind: 'text', text: 'début' }] }
      ]
    }))
    const { ctx } = banc()
    await autoResumeOnce(ctx, TOUS)
    expect(ctx.sendRef.current).not.toHaveBeenCalled()
  })
})

describe('rejeu d’un tour depuis son journal', () => {
  const JOURNAL = [
    { kind: 'delta', text: 'Bon' },
    { kind: 'command', text: 'pas du texte' },
    { kind: 'delta', text: 12 },
    { kind: 'delta', text: 'jour' }
  ]
  const rejouer = async (
    enregistre: unknown,
    vivant: Msg[] = [],
    journal: unknown = JOURNAL
  ): Promise<FilCtx> => {
    api.turnJournal = vi.fn(async () => journal)
    api.conversation = vi.fn(async () => enregistre)
    const { ctx } = banc({ liveMessagesRef: { current: new Map([['A', vivant]]) } })
    await replayTurnJournal(ctx, 'A', 't1')
    return ctx
  }

  it('le texte produit app fermée s’ajoute sous le fil, une seule fois', async () => {
    const ctx = await rejouer({ messages: [] }, [demande('salut')])
    await replayTurnJournal(ctx, 'A', 't1')
    expect(ctx.publierFil).toHaveBeenCalledOnce()
    const [id, messages] = vi.mocked(ctx.publierFil).mock.calls[0]
    expect(id).toBe('A')
    expect(textes(messages)).toEqual(['salut', 'Bonjour'])
    expect(messages[1]).toMatchObject({ turnId: 't1', status: 'completed' })
    expect(ctx.liveMessagesRef.current.get('A')).toBe(messages)
  })

  it.each([
    ['journal sans texte', { messages: [] }, [], [{ kind: 'delta', text: '  ' }]],
    ['journal absent', { messages: [] }, [], null],
    ['tour déjà affiché', { messages: [] }, [reponse('Bonjour', { turnId: 't1' })], JOURNAL],
    [
      'tour déjà enregistré',
      { messages: [{ role: 'assistant', turnId: 't1', content: 'Bonjour' }] },
      [],
      JOURNAL
    ]
  ])('%s : rien n’est ajouté', async (_cas, enregistre, vivant, journal) => {
    const ctx = await rejouer(enregistre, vivant as Msg[], journal)
    expect(ctx.publierFil).not.toHaveBeenCalled()
  })

  it.each([
    ['déjà affiché', { messages: [] }, [reponse('Bonjour', { turnId: 't1' })]],
    ['déjà enregistré', { messages: [{ role: 'assistant', turnId: 't1', content: 'Bonjour' }] }, []]
  ])('un tour %s est retenu : le rejeu suivant ne relit pas le fil', async (_c, stocke, vivant) => {
    const ctx = await rejouer(stocke, vivant as Msg[])
    await replayTurnJournal(ctx, 'A', 't1')
    expect(api.conversation).toHaveBeenCalledOnce()
  })

  it('journal illisible : la panne se retrouve, rien n’est ajouté', async () => {
    const panne = new Error('journal')
    api.turnJournal = vi.fn().mockRejectedValue(panne)
    const { ctx } = banc()
    await replayTurnJournal(ctx, 'A', 't1')
    expect(trace).toHaveBeenCalledWith(expect.stringContaining('turn-journal'), panne)
    expect(ctx.publierFil).not.toHaveBeenCalled()
  })

  it('enregistrement illisible : la panne se retrouve, le texte s’affiche quand même', async () => {
    const panne = new Error('store')
    api.turnJournal = vi.fn(async () => JOURNAL)
    api.conversation = vi.fn().mockRejectedValue(panne)
    const { ctx } = banc()
    await replayTurnJournal(ctx, 'A', 't1')
    expect(trace).toHaveBeenCalledWith(expect.stringContaining('turn-journal'), panne)
    expect(ctx.publierFil).toHaveBeenCalledOnce()
  })

  it('deux rejeux lancés ensemble n’ajoutent qu’une bulle', async () => {
    api.turnJournal = vi.fn(async () => JOURNAL)
    api.conversation = vi.fn(async () => null)
    const { ctx } = banc()
    await Promise.all([replayTurnJournal(ctx, 'A', 't1'), replayTurnJournal(ctx, 'A', 't1')])
    expect(ctx.publierFil).toHaveBeenCalledOnce()
  })
})

describe('liste et peinture', () => {
  it('relire la liste la pose tout de suite et ne reprend qu’une fois', async () => {
    api.conversations = vi.fn(async () => [fil('A')])
    const { ctx } = banc({ autoResumeOnce: vi.fn(async () => undefined) })
    await refreshConvs(ctx)
    await refreshConvs(ctx)
    expect(ctx.convsRef.current.map((c) => c.id)).toEqual(['A'])
    expect(ctx.setConvs).toHaveBeenCalledTimes(2)
    expect(ctx.autoResumeOnce).toHaveBeenCalledOnce()
  })

  it('recharger le fil ouvert jette le cache et le rouvre ; disparu, il ne s’ouvre pas', async () => {
    api.conversations = vi.fn(async () => [fil('A')])
    const cache = new Map([['A', [demande('vieux')]]])
    const { ctx } = banc({ liveMessagesRef: { current: cache } })
    await reloadActiveFromStore(ctx, 'A')
    await suites()
    expect(cache.has('A')).toBe(false)
    expect(ctx.convsRef.current).toHaveLength(1)
    expect(ctx.setConvs).toHaveBeenCalledOnce()
    expect(vi.mocked(ctx.loadConv).mock.calls.map(([c]) => c.id)).toEqual(['A'])
    await reloadActiveFromStore(ctx, 'parti')
    expect(ctx.loadConv).toHaveBeenCalledOnce()
  })

  it('un fil se peint à l’écran s’il est ouvert, dans sa fenêtre s’il est en mosaïque', () => {
    const fenetres = etat<Record<string, Msg[]>>({ C: [] })
    const { ctx, messages } = banc({
      activeRef: { current: 'A' },
      mosaicIdsRef: { current: ['B'] },
      setMosaicFils: fenetres.poser
    })
    publierFil(ctx, 'A', [demande('un')])
    expect(textes(messages.valeur)).toEqual(['un'])
    expect(fenetres.valeur).toEqual({ C: [] })
    publierFil(ctx, 'B', [demande('deux')])
    expect(textes(messages.valeur)).toEqual(['un'])
    expect(textes(fenetres.valeur.B)).toEqual(['deux'])
    expect(fenetres.valeur.C).toEqual([])
  })

  describe('écrire dans la dernière réponse', () => {
    const patcher = (
      depart: Msg[] | undefined,
      porte?: Parameters<typeof patchLast>[3]
    ): Msg[] | undefined => {
      const cache = new Map(depart ? [['A', depart]] : [])
      const { ctx } = banc({ liveMessagesRef: { current: cache } })
      patchLast(ctx, 'A', (m) => m.parts.push({ kind: 'text', text: '+' }), porte)
      const publie = vi.mocked(ctx.publierFil).mock.calls[0]?.[1]
      expect(publie).toBe(publie && cache.get('A'))
      return publie
    }

    it('dans la bulle ouverte en fin de fil, sans toucher à l’ancienne copie', () => {
      const bulle = reponse('a')
      expect(textes(patcher([demande('x'), bulle]))).toEqual(['x', 'a+'])
      expect(textes([bulle])).toEqual(['a'])
    })
    it('jamais au-dessus d’une demande : une bulle neuve s’ouvre dessous', () => {
      expect(textes(patcher([reponse('a'), demande('x')]))).toEqual(['a', 'x', '+'])
    })
    it('une réponse seule dans le fil est bien visée', () => {
      expect(textes(patcher([reponse('a')]))).toEqual(['a+'])
    })
    it('la bulle qui porte la part visée, même au-dessus d’une demande', () => {
      const messages = [reponse('a', { turnId: 'p', done: false }), demande('x')]
      expect(textes(patcher(messages, (m) => m.turnId === 'p'))).toEqual(['a+', 'x'])
    })
    it('un fil absent ou vide n’est pas peint', () => {
      expect(patcher(undefined)).toBeUndefined()
      expect(patcher([])).toBeUndefined()
    })
  })
})
