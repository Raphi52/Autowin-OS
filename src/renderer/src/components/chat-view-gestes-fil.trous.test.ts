// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  brancheDansLaCopie,
  envoyerALaSuite,
  forkFromMessage,
  modifierEtRelancer,
  revenirAuTour,
  traiterTravauxNonPublies,
  type GestesFilCtx
} from './chat-view-gestes-fil'
import { NEW_DRAFT_KEY, texteFil } from './chat-view-outils'
import type { Conv, Msg } from './chat-view-types'
import { etat, fauxCtx, poserPont, suites } from './chat-view-ctx.test-helpers'

const fil = (id: string): Conv => ({ id, title: `Fil ${id}` }) as Conv
const messages = [
  { role: 'user', content: 'premier', messageId: 'u1' },
  { role: 'assistant', content: '', parts: [], messageId: 'a1' },
  { role: 'user', content: 'second', messageId: 'u2' }
] as unknown as Msg[]

const banc = (valeurs: Partial<GestesFilCtx> = {}): GestesFilCtx & { avis: () => string } => {
  const avis = etat<{ text: string } | null>(null)
  const ctx = fauxCtx<GestesFilCtx>({
    activeId: 'a',
    activeRef: { current: 'a' },
    busyConversationsRef: { current: new Set() },
    composerRef: { current: { focusAt: vi.fn() } } as never,
    filsAvecLotsRef: { current: new Set() },
    messages,
    nextQueueEntryIdRef: { current: 7 },
    setAppNotice: avis.poser as never,
    ...valeurs
  })
  return Object.assign(ctx, { avis: () => avis.valeur?.text ?? '' })
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    fn(0)
    return 1
  })
})

describe('ouvrir une branche', () => {
  it('copie jusqu’au message, met la liste à jour et ouvre la copie', async () => {
    const conversationsFork = vi.fn(async () => fil('copie'))
    const liste = [fil('a'), fil('copie')]
    poserPont({ conversationsFork, conversations: vi.fn(async () => liste) })
    const ctx = banc()
    await forkFromMessage(ctx, 'u2')
    expect(conversationsFork).toHaveBeenCalledWith('a', 'u2')
    expect(ctx.setConvs).toHaveBeenCalledWith(liste)
    expect(ctx.loadConv).toHaveBeenCalledWith(liste[1])
    expect(ctx.reloadActiveFromStore).not.toHaveBeenCalled()
  })

  it.each([[undefined], [fil('disparue')]])('copie refusée (%j) : on reste', async (copie) => {
    poserPont({
      conversationsFork: vi.fn(async () => copie),
      conversations: vi.fn(async () => [fil('a')])
    })
    const ctx = banc()
    await forkFromMessage(ctx, 'u2')
    expect(ctx.reloadActiveFromStore).toHaveBeenCalledWith('a')
    expect(ctx.loadConv).not.toHaveBeenCalled()
  })

  it('sans fil ouvert, ne copie rien', async () => {
    const conversationsFork = vi.fn()
    poserPont({ conversationsFork })
    await forkFromMessage(banc({ activeId: null }), 'u2')
    expect(conversationsFork).not.toHaveBeenCalled()
  })
})

describe('modifier et relancer', () => {
  it('le premier message repart dans un fil neuf, son texte dans la saisie', async () => {
    const ctx = banc()
    await modifierEtRelancer(ctx, 'u1')
    expect(ctx.newConv).toHaveBeenCalledOnce()
    expect(ctx.setDraftInput).toHaveBeenCalledWith(NEW_DRAFT_KEY, 'premier')
    expect(ctx.composerRef.current?.focusAt).toHaveBeenCalledWith(-1)
  })

  it('un message suivant ouvre une copie arrêtée juste avant, sans rien envoyer', async () => {
    const conversationsFork = vi.fn(async () => fil('copie'))
    const liste = [fil('copie')]
    poserPont({ conversationsFork, conversations: vi.fn(async () => liste) })
    const ctx = banc()
    await modifierEtRelancer(ctx, 'u2')
    expect(conversationsFork).toHaveBeenCalledWith('a', 'a1')
    expect(ctx.setConvs).toHaveBeenCalledWith(liste)
    expect(ctx.setDraftInput).toHaveBeenCalledWith('copie', 'second')
    expect(ctx.loadConv).toHaveBeenCalledWith(liste[0])
    expect(ctx.composerRef.current?.focusAt).toHaveBeenCalledWith(-1)
    expect(ctx.newConv).not.toHaveBeenCalled()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('pendant un tour, reste sur le fil et dit où est la copie', async () => {
    poserPont({
      conversationsFork: vi.fn(async () => fil('copie')),
      conversations: vi.fn(async () => [fil('copie')])
    })
    const ctx = banc({ busyConversationsRef: { current: new Set(['a']) } })
    await modifierEtRelancer(ctx, 'u2')
    expect(ctx.avis()).toBe(texteFil('copie.creee', { titre: 'Fil copie' }))
    expect(ctx.loadConv).not.toHaveBeenCalled()
  })

  it('copie refusée : on reste, sans brouillon égaré', async () => {
    poserPont({
      conversationsFork: vi.fn(async () => undefined),
      conversations: vi.fn(async () => [fil('a')])
    })
    const ctx = banc()
    await modifierEtRelancer(ctx, 'u2')
    expect(ctx.reloadActiveFromStore).toHaveBeenCalledWith('a')
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
  })

  it.each([
    ['une réponse', 'a1', {}],
    ['un message inconnu', 'zz', {}],
    ['aucun fil', 'u2', { activeRef: { current: null } }]
  ] as [string, string, Partial<GestesFilCtx>][])('%s ne se modifie pas', async (_n, id, v) => {
    const conversationsFork = vi.fn()
    poserPont({ conversationsFork })
    const ctx = banc(v)
    await modifierEtRelancer(ctx, id)
    expect(conversationsFork).not.toHaveBeenCalled()
    expect(ctx.newConv).not.toHaveBeenCalled()
  })
})

describe('revenir à un tour', () => {
  const retourOk = { ok: true, chemin: 'C:/copie' }
  const pontRevenir = (retour: unknown, liste = [fil('b')]): void =>
    poserPont({
      conversationRevenirAuTour: vi.fn(async () => retour),
      conversations: vi.fn(async () => liste)
    })
  const brancheOk = (): GestesFilCtx['brancheDansLaCopie'] =>
    vi.fn(async () => ({ ok: true as const, id: 'b' }))

  it('ouvre la branche posée sur la copie du code, texte prêt, et le dit', async () => {
    pontRevenir(retourOk)
    const ctx = banc({ brancheDansLaCopie: brancheOk() })
    await revenirAuTour(ctx, 'u2')
    expect(window.api.conversationRevenirAuTour).toHaveBeenCalledWith('a', 'u2')
    expect(ctx.brancheDansLaCopie).toHaveBeenCalledWith(
      'a',
      'a1',
      'C:/copie',
      texteFil('revenir.titre')
    )
    expect(ctx.setConvs).toHaveBeenCalledWith([fil('b')])
    expect(ctx.setDraftInput).toHaveBeenCalledWith('b', 'second')
    expect(ctx.avis()).toBe(texteFil('revenir.fait', { chemin: 'C:/copie' }))
    expect(ctx.loadConv).toHaveBeenCalledWith(fil('b'))
    expect(ctx.composerRef.current?.focusAt).toHaveBeenCalledWith(-1)
  })

  it('avant le premier message, la branche naît sans rien copier', async () => {
    pontRevenir(retourOk)
    const ctx = banc({ brancheDansLaCopie: brancheOk() })
    await revenirAuTour(ctx, 'u1')
    expect(vi.mocked(ctx.brancheDansLaCopie).mock.calls[0]?.[1]).toBeUndefined()
  })

  it('pendant un tour, prépare la branche sans quitter le fil', async () => {
    pontRevenir(retourOk)
    const ctx = banc({
      brancheDansLaCopie: brancheOk(),
      busyConversationsRef: { current: new Set(['a']) }
    })
    await revenirAuTour(ctx, 'u2')
    expect(ctx.setDraftInput).toHaveBeenCalled()
    expect(ctx.loadConv).not.toHaveBeenCalled()
  })

  it('sans photo du code, dit pourquoi et ne crée rien', async () => {
    pontRevenir({ ok: false, raison: 'pas de photo' })
    const ctx = banc()
    await revenirAuTour(ctx, 'u2')
    expect(ctx.avis()).toBe('pas de photo')
    expect(ctx.brancheDansLaCopie).not.toHaveBeenCalled()
  })

  it('branche refusée : dit la raison et où est la copie du code', async () => {
    pontRevenir(retourOk)
    const ctx = banc({
      brancheDansLaCopie: vi.fn(async () => ({ ok: false as const, raison: 'verrou' }))
    })
    await revenirAuTour(ctx, 'u2')
    expect(ctx.avis()).toBe(
      texteFil('revenir.brancheRefusee', { chemin: 'C:/copie', raison: 'verrou' })
    )
    expect(ctx.setConvs).not.toHaveBeenCalled()
  })

  it('branche absente de la liste relue : aucun brouillon égaré', async () => {
    pontRevenir(retourOk, [])
    const ctx = banc({ brancheDansLaCopie: brancheOk() })
    await revenirAuTour(ctx, 'u2')
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
  })

  it.each([
    ['une réponse', 'a1', {}],
    ['aucun fil', 'u2', { activeRef: { current: null } }]
  ] as [string, string, Partial<GestesFilCtx>][])('%s : ne demande rien', async (_n, id, v) => {
    pontRevenir(retourOk)
    await revenirAuTour(banc(v), id)
    expect(window.api.conversationRevenirAuTour).not.toHaveBeenCalled()
  })
})

describe('branche née dans sa copie', () => {
  const chemin = 'C:\\copies\\un'
  const projet = 'C:\\copies\\un'

  it('copie le fil avec son dossier', async () => {
    const conversationsFork = vi.fn(async () => ({ id: 'b', projectPath: projet }))
    poserPont({ conversationsFork })
    const rendu = await brancheDansLaCopie(banc(), 'a', 'a1', chemin, 'Retour')
    expect(conversationsFork).toHaveBeenCalledWith('a', 'a1', { dossier: chemin })
    expect(rendu).toEqual({ ok: true, id: 'b' })
  })

  it('sans rien à copier, crée un fil neuf dans ce dossier', async () => {
    const conversationsCreate = vi.fn(async () => ({ id: 'b', projectPath: projet }))
    poserPont({ conversationsCreate })
    const ctx = banc({
      refreshRuntimeIdentity: vi.fn(async () => ({ provider: 'codex' })) as never
    })
    expect(await brancheDansLaCopie(ctx, 'a', undefined, chemin, 'Retour')).toEqual({
      ok: true,
      id: 'b'
    })
    expect(conversationsCreate).toHaveBeenCalledWith({
      title: 'Retour',
      category: 'codex',
      provider: 'codex',
      projectPath: chemin
    })
  })

  it.each([
    [undefined, 'branche.refusee'],
    [{ id: 'b' }, 'branche.dossierNonPose'],
    [{ id: 'b', projectPath: 'C:\\autre' }, 'branche.dossierNonPose']
  ] as const)('rendue %j : refusée', async (branche, cle) => {
    poserPont({ conversationsFork: vi.fn(async () => branche) })
    expect(await brancheDansLaCopie(banc(), 'a', 'a1', chemin, 't')).toEqual({
      ok: false,
      raison: texteFil(cle)
    })
  })

  it.each([
    [new Error('disque plein'), 'disque plein'],
    ['coupé', 'coupé']
  ])('une panne (%s) devient une raison', async (panne, raison) => {
    poserPont({ conversationsFork: vi.fn().mockRejectedValue(panne) })
    expect(await brancheDansLaCopie(banc(), 'a', 'a1', chemin, 't')).toEqual({ ok: false, raison })
  })
})

describe('plusieurs messages à la suite', () => {
  it('le premier part sans toucher à la saisie, les autres attendent leur tour', () => {
    const ctx = banc()
    envoyerALaSuite(ctx, 'b', ['un', 'deux', 'trois'])
    expect(ctx.send).toHaveBeenCalledExactlyOnceWith('un', {
      targetConversationId: 'b',
      keepComposerDraft: true
    })
    expect(vi.mocked(ctx.enqueueMessage).mock.calls).toEqual([
      ['b', 'deux', undefined, undefined, { lot: true }],
      ['b', 'trois', undefined, undefined, { lot: true }]
    ])
    expect(vi.mocked(ctx.setDirectiveReceipt).mock.calls).toEqual([
      ['b', { id: 7, text: 'deux' }, 'attente', undefined, { attenteMotif: 'lot' }],
      ['b', { id: 8, text: 'trois' }, 'attente', undefined, { attenteMotif: 'lot' }]
    ])
    expect([...ctx.filsAvecLotsRef.current]).toEqual(['b'])
  })

  it('un fil occupé les reçoit tous en file', () => {
    const ctx = banc({ busyConversationsRef: { current: new Set(['b']) } })
    envoyerALaSuite(ctx, 'b', ['un', 'deux'])
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.enqueueMessage).toHaveBeenCalledTimes(2)
  })

  it('aucun texte : rien ne part', () => {
    const ctx = banc()
    envoyerALaSuite(ctx, 'b', [])
    expect(ctx.send).not.toHaveBeenCalled()
  })
})

describe('traiter les travaux non publiés', () => {
  it('écrit la demande dans un fil neuf et l’envoie', async () => {
    poserPont({
      getWorktreeActivity: vi.fn(async () => [{ agentId: 'run-42', travailNonPublie: true }])
    })
    const ctx = banc()
    await traiterTravauxNonPublies(ctx)
    expect(ctx.newConv).toHaveBeenCalledOnce()
    const demande = vi.mocked(ctx.send).mock.calls[0]?.[0]
    expect(demande).toContain('run-42')
    expect(ctx.setDraftInput).toHaveBeenCalledWith(NEW_DRAFT_KEY, demande)
  })

  it('activité illisible ou vide : aucun fil neuf', async () => {
    for (const lire of [vi.fn().mockRejectedValue(new Error('non')), vi.fn(async () => [])]) {
      poserPont({ getWorktreeActivity: lire })
      const ctx = banc()
      await traiterTravauxNonPublies(ctx)
      expect(ctx.newConv).not.toHaveBeenCalled()
      expect(ctx.send).not.toHaveBeenCalled()
    }
    await suites()
  })
})
