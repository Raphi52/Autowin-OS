// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  rendreLaFileAuComposer,
  stopPilotTurn,
  tourEncoreVivant,
  useVeilleDesTours
} from './chat-view-tours-vivants'
import { STOP_REARMEMENT_MS, TOUR_VIVANT_SONDE_MS } from './chat-view-outils'
import type { ChatAttachment, Msg, QueuedDirective } from './chat-view-types'
import { fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof stopPilotTurn>[0]
const piece = { name: 'p' } as unknown as ChatAttachment

/** Le dernier message du fil, tel que `patchLast` le change. */
const banc = (valeurs: Partial<Ctx> = {}, status = 'streaming') => {
  const message = { status, done: false } as Record<string, unknown>
  const ctx = fauxCtx<Ctx>({
    activeRef: { current: 'a' },
    autoEssaisRef: { current: new Map([['a', 1]]) } as never,
    autoSuiviesRef: { current: new Map([['a', 1]]) } as never,
    busyConversationsRef: { current: new Set(['a']) },
    composerDraftKeyRef: { current: 'cle' },
    getComposerDraft: vi.fn(() => ({ input: '', attachments: [] })) as never,
    interruptingConversationsRef: { current: new Set() },
    patchLast: ((_id: string, fn: (m: unknown) => void) => fn(message)) as never,
    queueRef: { current: new Map() },
    sendLocksRef: { current: new Set(['a']) },
    stopDemandeRef: { current: new Set() },
    stoppedQueueDrainRef: { current: new Set() },
    ...valeurs
  })
  return { ctx, message }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('le tour vit-il encore ?', () => {
  const vivant = (messages: unknown[], api: Record<string, unknown>): Promise<boolean> => {
    poserPont(api)
    return tourEncoreVivant(
      { liveMessagesRef: { current: new Map([['a', messages as Msg[]]]) } },
      'a'
    )
  }
  const enCours = [{ role: 'assistant', status: 'streaming' }, { role: 'user' }]
  const sonde = (rendu: unknown): Record<string, unknown> => ({
    pilotChatActive: vi.fn(async () => rendu)
  })

  it('oui seulement si l’app principale le confirme', async () => {
    expect(await vivant(enCours, sonde({ active: true }))).toBe(true)
    expect(await vivant(enCours, sonde({ active: false }))).toBe(false)
    expect(await vivant(enCours, sonde(undefined))).toBe(false)
    expect(await vivant(enCours, {})).toBe(false)
    expect(
      await vivant(enCours, { pilotChatActive: vi.fn().mockRejectedValue(new Error('x')) })
    ).toBe(false)
  })

  it.each([
    ['fil vide', []],
    ['réponse close', [{ role: 'assistant', status: 'streaming', done: true }]],
    ['réponse finie', [{ role: 'assistant', status: 'completed' }]]
  ])('%s : non, sans même le demander', async (_n, messages) => {
    const api = sonde({ active: true })
    expect(await vivant(messages, api)).toBe(false)
    expect(api.pilotChatActive).not.toHaveBeenCalled()
  })
})

describe('veille des tours', () => {
  const veiller = (ctx: Ctx, occupes = ['a']) =>
    monterCrochet(() =>
      useVeilleDesTours(Object.assign(ctx, { busyConversations: new Set(occupes) }))
    )
  const sonder = (fois = 1): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(TOUR_VIVANT_SONDE_MS * fois)))

  it('libère au deuxième « rien ne tourne » de suite : réponse close, envoi rouvert', async () => {
    poserPont({ pilotChatActive: vi.fn(async () => ({ active: false })) })
    const { ctx, message } = banc()
    veiller(ctx)
    await sonder()
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
    await sonder()
    expect(ctx.setConversationInterrupting).toHaveBeenCalledWith('a', false)
    expect(ctx.setConversationBusy).toHaveBeenCalledExactlyOnceWith('a', false)
    expect(ctx.sendLocksRef.current.has('a')).toBe(false)
    expect(message).toEqual({ status: 'interrupted', done: true })
    await sonder()
    expect(ctx.setConversationBusy).toHaveBeenCalledOnce()
  })

  it.each([
    ['vivant', async () => ({ active: true })],
    ['illisible', async () => Promise.reject(new Error('x'))]
  ])('un « %s » entre deux remet le compte à zéro', async (_n, entreDeux) => {
    const mort = async (): Promise<unknown> => ({ active: false })
    poserPont({
      pilotChatActive: vi
        .fn(mort)
        .mockImplementationOnce(mort)
        .mockImplementationOnce(entreDeux as never)
    })
    const { ctx } = banc()
    veiller(ctx)
    await sonder(3)
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
    await sonder()
    expect(ctx.setConversationBusy).toHaveBeenCalledOnce()
  })

  it('aucun tour, ou vue démontée : personne n’est interrogé', async () => {
    const pilotChatActive = vi.fn(async () => ({ active: true }))
    poserPont({ pilotChatActive })
    veiller(banc().ctx, [])
    await sonder(2)
    expect(pilotChatActive).not.toHaveBeenCalled()
    const m = veiller(banc().ctx)
    m.demonter()
    await sonder(2)
    expect(pilotChatActive).not.toHaveBeenCalled()
  })
})

describe('rendre la file à la saisie', () => {
  const entree = (text: string, reste: Partial<QueuedDirective> = {}): QueuedDirective =>
    ({ id: 1, text, ...reste }) as QueuedDirective
  const avecFile = (file: QueuedDirective[], valeurs: Partial<Ctx> = {}, input = ''): Ctx =>
    banc({
      queueRef: { current: new Map([['a', file]]) },
      getComposerDraft: vi.fn(() => ({ input, attachments: [] })) as never,
      ...valeurs
    }).ctx

  it('les textes suivent ce qui était déjà tapé, et la file se vide', () => {
    const ctx = avecFile([entree('un'), entree('deux')], {}, 'tapé')
    rendreLaFileAuComposer(ctx, 'a')
    expect(ctx.setDraftInput).toHaveBeenCalledWith('cle', 'tapé\n\nun\n\ndeux')
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('a', [])
    expect(ctx.setDraftAttachments).not.toHaveBeenCalled()
  })

  it('un conseil arrêté rend SES messages et leurs pièces à SA saisie, les autres restent', () => {
    const autre = entree('autre', { tentativeCouncil: 't2' })
    const sien = entree('sien', {
      tentativeCouncil: 't1',
      apresConseil: true,
      attachments: [piece]
    })
    const ctx = avecFile([sien, autre], { activeRef: { current: 'z' } })
    rendreLaFileAuComposer(ctx, 'a', 't1')
    expect(ctx.setDraftInput).toHaveBeenCalledWith('a', 'sien')
    const [cle, ajouter] = vi.mocked(ctx.setDraftAttachments).mock.calls[0] ?? []
    const deja = { name: 'déjà' } as unknown as ChatAttachment
    expect(cle).toBe('a')
    expect(ajouter?.([deja])).toEqual([deja, piece])
    expect(ctx.setConversationQueue).toHaveBeenCalledWith('a', [autre])
  })

  it('un conseil sans pièce ne touche pas aux pièces', () => {
    const ctx = avecFile([entree('x', { apresConseil: true })])
    rendreLaFileAuComposer(ctx, 'a')
    expect(ctx.setDraftAttachments).not.toHaveBeenCalled()
  })

  it('file vide, ou file d’un autre fil : rien ne bouge', () => {
    for (const ctx of [avecFile([]), avecFile([entree('x')], { activeRef: { current: 'z' } })]) {
      rendreLaFileAuComposer(ctx, 'a')
      expect(ctx.setDraftInput).not.toHaveBeenCalled()
      expect(ctx.setConversationQueue).not.toHaveBeenCalled()
    }
  })
})

describe('Stop', () => {
  const arreter = async (rendu: unknown, valeurs: Partial<Ctx> = {}, cible?: string) => {
    const cancelPilotChat = vi.fn(async () => rendu)
    poserPont({ cancelPilotChat })
    const b = banc(valeurs)
    vi.mocked(b.ctx.setConversationInterrupting).mockImplementation((id, oui) => {
      if (oui) b.ctx.interruptingConversationsRef.current.add(id)
      else b.ctx.interruptingConversationsRef.current.delete(id)
    })
    stopPilotTurn(b.ctx, cible)
    await suites()
    return { ...b, cancelPilotChat }
  }

  it('coupe le tour, gèle la file, éteint la relance et rend la file à la saisie', async () => {
    const file = [{ id: 1, text: 'en file' }] as QueuedDirective[]
    const { ctx, cancelPilotChat } = await arreter(
      { ok: true },
      { queueRef: { current: new Map([['a', file]]) } }
    )
    expect(cancelPilotChat).toHaveBeenCalledWith('a')
    expect(ctx.stoppedQueueDrainRef.current.has('a')).toBe(true)
    expect(ctx.stopDemandeRef.current.has('a')).toBe(true)
    expect(ctx.setDraftInput).toHaveBeenCalledWith('cle', 'en file')
    expect(ctx.autoSuiviesRef.current.has('a')).toBe(false)
    expect(ctx.autoEssaisRef.current.has('a')).toBe(false)
    expect(ctx.desarmerAuto).toHaveBeenCalledWith('a')
    expect(ctx.interruptingConversationsRef.current.has('a')).toBe(true)
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
  })

  it('le tour ne meurt pas : le bouton redevient cliquable au bout du délai', async () => {
    const { ctx } = await arreter({ ok: true })
    vi.advanceTimersByTime(STOP_REARMEMENT_MS - 1)
    expect(ctx.interruptingConversationsRef.current.has('a')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(ctx.interruptingConversationsRef.current.has('a')).toBe(false)
  })

  it.each([
    ['le tour est fini', 'busyConversationsRef'],
    ['l’arrêt est déjà levé', 'interruptingConversationsRef']
  ] as const)('si %s entre-temps, le délai ne touche à rien', async (_n, ref) => {
    const { ctx } = await arreter({ ok: true })
    ctx[ref].current.delete('a')
    vi.mocked(ctx.setConversationInterrupting).mockClear()
    vi.advanceTimersByTime(STOP_REARMEMENT_MS)
    expect(ctx.setConversationInterrupting).not.toHaveBeenCalled()
  })

  it('rien ne tournait : le fil est libéré tout de suite', async () => {
    const { ctx, message } = await arreter({ ok: false })
    expect(ctx.setConversationBusy).toHaveBeenCalledWith('a', false)
    expect(ctx.interruptingConversationsRef.current.has('a')).toBe(false)
    expect(message).toMatchObject({ done: true, status: 'interrupted' })
  })

  it('une réponse déjà en échec garde son état', async () => {
    poserPont({ cancelPilotChat: vi.fn(async () => ({ ok: false })) })
    const { ctx, message } = banc({}, 'failed')
    stopPilotTurn(ctx)
    await suites()
    expect(message).toMatchObject({ done: true, status: 'failed' })
  })

  it('fil déjà libéré entre-temps : sa réponse n’est pas retouchée', async () => {
    let rendre = (_: unknown): void => undefined
    poserPont({ cancelPilotChat: () => new Promise((ok) => (rendre = ok)) })
    const { ctx, message } = banc()
    stopPilotTurn(ctx)
    ctx.busyConversationsRef.current.delete('a')
    rendre({ ok: false })
    await suites()
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
    expect(message.done).toBe(false)
  })

  it('demande d’arrêt en panne : le bouton se rend', async () => {
    poserPont({ cancelPilotChat: vi.fn().mockRejectedValue(new Error('x')) })
    const { ctx } = banc()
    stopPilotTurn(ctx)
    await suites()
    expect(ctx.setConversationInterrupting).toHaveBeenLastCalledWith('a', false)
  })

  it.each([
    ['aucun fil', { activeRef: { current: null } }, undefined],
    ['arrêt déjà demandé', { interruptingConversationsRef: { current: new Set(['a']) } }, 'a'],
    ['fil au repos', { busyConversationsRef: { current: new Set<string>() } }, 'a']
  ] as [string, Partial<Ctx>, string | undefined][])('%s : rien', async (_n, valeurs, cible) => {
    expect((await arreter({ ok: true }, valeurs, cible)).cancelPilotChat).not.toHaveBeenCalled()
  })

  it('en mosaïque, arrête sa propre fenêtre', async () => {
    const { cancelPilotChat } = await arreter(
      { ok: true },
      { busyConversationsRef: { current: new Set(['b']) } },
      'b'
    )
    expect(cancelPilotChat).toHaveBeenCalledWith('b')
  })
})
