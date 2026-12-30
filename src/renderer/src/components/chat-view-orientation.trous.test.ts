// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleBtw, queueCurrentMessage, submitBtw } from './chat-view-orientation'
import { texteFil } from './chat-view-outils'
import type { ChatAttachment, ComposerDraft } from './chat-view-types'
import { fauxCtx, poserPont, suites } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof submitBtw>[0]
const piece = { name: 'image.png' } as unknown as ChatAttachment
const brouillon = (reste: Partial<ComposerDraft> = {}): ComposerDraft =>
  ({ input: '', attachments: [], ...reste }) as ComposerDraft

const banc = (valeurs: Partial<Ctx> = {}, saisie: Partial<ComposerDraft> = {}): Ctx =>
  fauxCtx<Ctx>({
    activeId: 'a',
    activeRef: { current: 'a' },
    busy: true,
    busyConversationsRef: { current: new Set() },
    composerDraftKeyRef: { current: 'cle' },
    conseilsActifs: new Set(),
    getComposerDraft: vi.fn(() => brouillon(saisie)),
    liveMessagesRef: { current: new Map() },
    liveRuns: {},
    nextQueueEntryIdRef: { current: 3 },
    ...valeurs
  } as Partial<Ctx>)
const injecter = (rendu: unknown): ReturnType<typeof vi.fn> => {
  const injectDirective = vi.fn(async () => rendu)
  poserPont({ injectDirective })
  return injectDirective
}

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined))
afterEach(() => vi.restoreAllMocks())

describe('écrire pendant un tour', () => {
  it('le texte rejoint le tour ; écrit dans le fil, son reçu provisoire s’en va', async () => {
    const injectDirective = injecter({ ok: true, messageId: 'm' })
    const ctx = banc()
    await submitBtw(ctx, '  plus court ')
    expect(injectDirective).toHaveBeenCalledWith('a', 'plus court')
    expect(ctx.journaliserSaisie).toHaveBeenCalledWith('a', 'plus court', 'orientation', undefined)
    expect(ctx.setDraftInput).toHaveBeenCalledWith('cle', '')
    expect(vi.mocked(ctx.setDirectiveReceipt).mock.calls).toEqual([
      ['a', { id: 3, text: 'plus court', mode: 'btw' }, 'sending', false]
    ])
    expect(ctx.nextQueueEntryIdRef.current).toBe(4)
    expect(ctx.retirerDirectiveReceipt).toHaveBeenCalledWith('a', 3)
    expect(ctx.enqueueMessage).not.toHaveBeenCalled()
    expect(ctx.setDraftAttachments).not.toHaveBeenCalled()
  })

  it.each([
    [{}, 'sent'],
    [{ a: { status: 'running' } }, 'differee'],
    [{ a: { status: 'completed' } }, 'sent'],
    [{ b: { status: 'running' } }, 'sent']
  ])('accepté sans message écrit, travail %j : reçu « %s »', async (liveRuns, statut) => {
    injecter({ ok: true })
    const ctx = banc({ liveRuns } as unknown as Partial<Ctx>)
    await submitBtw(ctx, 'x')
    expect(ctx.setDirectiveReceipt).toHaveBeenLastCalledWith(
      'a',
      expect.anything(),
      statut,
      false,
      {}
    )
    expect(ctx.enqueueMessage).not.toHaveBeenCalled()
  })

  it.each([
    [
      { ok: false, motif: 'commande', commande: '/git' },
      { attenteMotif: 'commande', commande: '/git' }
    ],
    [{ ok: false, motif: 'commande' }, {}],
    [{ ok: false, motif: 'hors-tour' }, { attenteMotif: 'hors-tour' }],
    [{ ok: false }, {}],
    [undefined, {}]
  ])('refusé %j : attend la fin du tour et dit pourquoi', async (rendu, attente) => {
    injecter(rendu)
    const ctx = banc()
    await submitBtw(ctx, 'x', 'normal', true)
    expect(ctx.enqueueMessage).toHaveBeenCalledWith('a', 'x', undefined, undefined, undefined)
    expect(ctx.setDirectiveReceipt).toHaveBeenLastCalledWith(
      'a',
      { id: 3, text: 'x', mode: undefined },
      'attente',
      true,
      attente
    )
  })

  it('panne de l’envoi : le texte attend, et le reçu dit l’échec', async () => {
    poserPont({ injectDirective: vi.fn().mockRejectedValue(new Error('pont')) })
    const ctx = banc()
    await submitBtw(ctx, 'x')
    expect(ctx.enqueueMessage).toHaveBeenCalledWith('a', 'x', 'btw', undefined, undefined)
    expect(vi.mocked(ctx.setDirectiveReceipt).mock.lastCall?.[2]).toBe('failed')
    expect(console.warn).toHaveBeenCalledOnce()
  })

  it('une suite du mode auto garde son origine jusque dans la file', async () => {
    const injectDirective = injecter({ ok: false })
    const ctx = banc()
    await submitBtw(ctx, 'x', 'normal', false, undefined, {
      suiteDuModeAuto: true,
      keepComposerDraft: true
    })
    expect(injectDirective).toHaveBeenCalledWith('a', 'x', undefined, 'mode-auto')
    expect(ctx.enqueueMessage).toHaveBeenCalledWith('a', 'x', undefined, undefined, {
      suiteDuModeAuto: true
    })
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
  })

  it.each([
    [{ ok: true }, 0],
    [{ ok: false }, 1],
    [undefined, 1]
  ])('les pièces jointes partent avec lui ; rendu %j → %i mise en file', async (rendu, fois) => {
    const injectDirective = injecter(rendu)
    const ctx = banc({}, { attachments: [piece] })
    await submitBtw(ctx, 'vois', 'normal')
    expect(injectDirective).toHaveBeenCalledWith('a', 'vois', [piece])
    expect(ctx.enqueueMessage).toHaveBeenCalledTimes(fois)
    if (fois) expect(ctx.enqueueMessage).toHaveBeenCalledWith('a', 'vois', undefined, [piece])
    const vider = vi.mocked(ctx.setDraftAttachments).mock.calls[0]
    expect(vider?.[0]).toBe('cle')
    expect(vider?.[1]([piece])).toEqual([])
  })

  it('pièces jointes en panne : tout attend en file, rien n’est perdu', async () => {
    poserPont({ injectDirective: vi.fn().mockRejectedValue(new Error('pont')) })
    const ctx = banc({}, { attachments: [piece] })
    await submitBtw(ctx, '')
    expect(ctx.enqueueMessage).toHaveBeenCalledWith('a', '', 'btw', [piece])
    expect(console.warn).toHaveBeenCalledOnce()
  })

  it('sans texte ni pièce, nettoie la saisie et n’envoie rien', async () => {
    const injectDirective = injecter({ ok: true })
    const ctx = banc()
    await submitBtw(ctx, '  ')
    expect(ctx.setDraftInput).toHaveBeenCalledWith('cle', '')
    expect(injectDirective).not.toHaveBeenCalled()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('aucun tour en cours : part comme un message normal', async () => {
    const injectDirective = injecter({ ok: true })
    const ctx = banc({ busy: false })
    await submitBtw(ctx, 'x')
    expect(ctx.send).toHaveBeenCalledWith('x', undefined)
    await submitBtw(ctx, 'y', 'btw', false, 'b')
    expect(ctx.send).toHaveBeenLastCalledWith('y', { targetConversationId: 'b' })
    expect(injectDirective).not.toHaveBeenCalled()
  })

  it('une fenêtre de mosaïque oriente SON fil, avec sa propre saisie', async () => {
    const injectDirective = injecter({ ok: true, messageId: 'm' })
    const ctx = banc({ busy: false, busyConversationsRef: { current: new Set(['b']) } })
    await submitBtw(ctx, 'x', 'btw', false, 'b')
    expect(injectDirective).toHaveBeenCalledWith('b', 'x')
    expect(ctx.setDraftInput).toHaveBeenCalledWith('b', '')
  })

  it('sans fil, ne fait rien', async () => {
    const ctx = banc({ activeRef: { current: null } })
    await submitBtw(ctx, 'x')
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.getComposerDraft).not.toHaveBeenCalled()
  })
})

describe('écrire pendant un conseil', () => {
  const conseil = { conseilsActifs: new Set(['a']) } as unknown as Partial<Ctx>

  it('attend la fin du conseil avec ses pièces, saisie vidée et erreur effacée', async () => {
    const injectDirective = injecter({ ok: true })
    const ctx = banc(conseil, { attachments: [piece], error: 'ancienne' } as never)
    await submitBtw(ctx, 'x', 'normal')
    expect(ctx.enqueueMessage).toHaveBeenCalledWith('a', 'x', undefined, [piece], {
      apresConseil: true
    })
    expect(ctx.setDraftError).toHaveBeenCalledWith('cle', null)
    expect(ctx.setDraftInput).toHaveBeenCalledWith('cle', '')
    expect(vi.mocked(ctx.setDraftAttachments).mock.calls[0]?.[1]([piece])).toEqual([])
    expect(injectDirective).not.toHaveBeenCalled()
  })

  it('sans pièce ni erreur, ni l’une ni l’autre n’est touchée', async () => {
    const ctx = banc(conseil)
    await submitBtw(ctx, 'x', 'normal', false, undefined, { keepComposerDraft: true })
    expect(ctx.setDraftError).not.toHaveBeenCalled()
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
    expect(ctx.setDraftAttachments).not.toHaveBeenCalled()
  })

  it('une pièce encore en lecture : dit d’attendre', async () => {
    const ctx = banc(conseil, { lectures: 1 } as never)
    await submitBtw(ctx, 'x')
    expect(ctx.setDraftError).toHaveBeenCalledWith('cle', texteFil('council.lectureSuite'))
    expect(ctx.enqueueMessage).not.toHaveBeenCalled()
  })

  it('file refusée : la saisie reste', async () => {
    const ctx = banc({ ...conseil, enqueueMessage: vi.fn(() => false) } as never)
    await submitBtw(ctx, 'x')
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
  })
})

describe('depuis la saisie', () => {
  it('le message tapé oriente le tour ; image seule comprise', async () => {
    const injectDirective = injecter({ ok: true, messageId: 'm' })
    queueCurrentMessage(banc({ texteDuComposer: () => 'plus vite' }))
    await suites()
    expect(injectDirective).toHaveBeenLastCalledWith('a', 'plus vite')
    queueCurrentMessage(banc({ texteDuComposer: () => ' ' }, { attachments: [piece] }))
    await suites()
    expect(injectDirective).toHaveBeenLastCalledWith('a', '', [piece])
  })

  it('saisie vide ou aucun fil : rien', () => {
    const vide = banc({ texteDuComposer: () => ' ' })
    queueCurrentMessage(vide)
    expect(vide.setDraftInput).not.toHaveBeenCalled()
    const sansFil = banc({ activeId: null, texteDuComposer: () => 'x' })
    queueCurrentMessage(sansFil)
    expect(sansFil.journaliserSaisie).not.toHaveBeenCalled()
  })

  it('« /btw » est reconnu et envoyé sans son préfixe ; le reste passe son chemin', async () => {
    const injectDirective = injecter({ ok: true, messageId: 'm' })
    expect(handleBtw(banc({ texteDuComposer: () => '/btw en bleu' }))).toBe(true)
    await suites()
    expect(injectDirective).toHaveBeenCalledExactlyOnceWith('a', 'en bleu')
    expect(handleBtw(banc({ texteDuComposer: () => 'en bleu' }))).toBe(false)
    await suites()
    expect(injectDirective).toHaveBeenCalledOnce()
  })
})
