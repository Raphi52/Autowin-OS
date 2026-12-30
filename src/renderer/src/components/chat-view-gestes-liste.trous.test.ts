// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginConversationsResize,
  confirmBulkDelete,
  confirmDeleteRun,
  confirmRemoveConv,
  confirmRenameConv,
  quitterModeSelection,
  removeConv,
  renameConv,
  requestDeleteRun,
  toggleConvSelection,
  type GestesListeCtx
} from './chat-view-gestes-liste'
import type { ComposerDraft, Conv, RunEntry } from './chat-view-types'
import { etat, fauxCtx } from './chat-view-ctx.test-helpers'

const fil = (id: string): Conv => ({ id, title: `Fil ${id}` }) as Conv
const run = { path: 'C:/runs/un/RUN.md' } as RunEntry
const brouillon = { text: 'en cours' } as unknown as ComposerDraft
const pont = (api: Record<string, unknown>): void => {
  ;(window as unknown as { api: unknown }).api = api
}
const PANNES: [unknown, string][] = [
  [new Error('disque plein'), 'disque plein'],
  ['coupé', 'coupé']
]

afterEach(() => window.localStorage.clear())

describe('renommer', () => {
  const candidat = (value: string): GestesListeCtx =>
    fauxCtx<GestesListeCtx>({ renameCandidate: { conv: fil('a'), value } })

  it('ouvre la saisie sur le titre actuel', () => {
    const ctx = fauxCtx<GestesListeCtx>({})
    renameConv(ctx, fil('a'))
    expect(ctx.setRenameCandidate).toHaveBeenCalledWith({ conv: fil('a'), value: 'Fil a' })
  })

  it('enregistre le titre sans ses espaces, ferme la saisie et relit la liste', async () => {
    const conversationsRename = vi.fn(async () => true)
    pont({ conversationsRename })
    const ctx = candidat('  Neuf ')
    await confirmRenameConv(ctx)
    expect(conversationsRename).toHaveBeenCalledWith('a', 'Neuf')
    expect(ctx.setRenameCandidate).toHaveBeenCalledWith(null)
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
  })

  it.each(['   ', 'Fil a'])('« %s » ferme la saisie sans rien enregistrer', async (value) => {
    const conversationsRename = vi.fn()
    pont({ conversationsRename })
    const ctx = candidat(value)
    await confirmRenameConv(ctx)
    expect(ctx.setRenameCandidate).toHaveBeenCalledWith(null)
    expect(conversationsRename).not.toHaveBeenCalled()
  })

  it('sans saisie ouverte, ne fait rien', async () => {
    const ctx = fauxCtx<GestesListeCtx>({ renameCandidate: null })
    await confirmRenameConv(ctx)
    expect(ctx.setRenameCandidate).not.toHaveBeenCalled()
  })
})

describe('supprimer un fil', () => {
  const banc = (activeId: string | null = 'a'): GestesListeCtx =>
    fauxCtx<GestesListeCtx>({
      activeId,
      deleteCandidate: fil('a'),
      composerDraftsRef: { current: new Map([['a', brouillon]]) }
    })

  it('demande confirmation, l’erreur d’avant effacée', async () => {
    const ctx = fauxCtx<GestesListeCtx>({})
    await removeConv(ctx, fil('a'))
    expect(ctx.setBulkDeleteError).toHaveBeenCalledWith(null)
    expect(ctx.setDeleteCandidate).toHaveBeenCalledWith(fil('a'))
  })

  it('propose « Annuler » avec le brouillon, puis ouvre un fil neuf et relit la liste', async () => {
    pont({ conversationsRemove: vi.fn(async () => true) })
    const ctx = banc()
    await confirmRemoveConv(ctx)
    expect(ctx.annoncerSuppression).toHaveBeenCalledWith([
      { id: 'a', titre: 'Fil a', brouillon, etaitOuvert: true }
    ])
    expect(ctx.setBulkDeleteError).toHaveBeenCalledWith(null)
    expect(ctx.setDeleteCandidate).toHaveBeenCalledWith(null)
    expect(ctx.composerDraftsRef.current.has('a')).toBe(false)
    expect(ctx.oublierBrouillons).toHaveBeenCalledWith(['a'])
    expect(ctx.newConv).toHaveBeenCalledOnce()
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
  })

  it('un fil sans brouillon ni ouvert ne promet ni l’un ni l’autre, et le fil ouvert reste', async () => {
    pont({ conversationsRemove: vi.fn(async () => true) })
    const ctx = fauxCtx<GestesListeCtx>({
      activeId: 'b',
      deleteCandidate: fil('a'),
      composerDraftsRef: { current: new Map() }
    })
    await confirmRemoveConv(ctx)
    expect(ctx.annoncerSuppression).toHaveBeenCalledWith([{ id: 'a', titre: 'Fil a' }])
    expect(ctx.newConv).not.toHaveBeenCalled()
  })

  it('un fil déjà parti n’offre pas d’annulation', async () => {
    pont({ conversationsRemove: vi.fn(async () => false) })
    const ctx = banc()
    await confirmRemoveConv(ctx)
    expect(ctx.annoncerSuppression).not.toHaveBeenCalled()
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
  })

  it.each(PANNES)('un refus (%s) est dit, la carte et le brouillon restent', async (panne, dit) => {
    pont({ conversationsRemove: vi.fn().mockRejectedValue(panne) })
    const ctx = banc()
    await confirmRemoveConv(ctx)
    expect(ctx.setBulkDeleteError).toHaveBeenLastCalledWith(dit)
    expect(ctx.setDeleteCandidate).not.toHaveBeenCalled()
    expect(ctx.composerDraftsRef.current.has('a')).toBe(true)
    expect(ctx.newConv).not.toHaveBeenCalled()
  })

  it('sans fil désigné, n’appelle rien', async () => {
    const conversationsRemove = vi.fn()
    pont({ conversationsRemove })
    await confirmRemoveConv(fauxCtx<GestesListeCtx>({ deleteCandidate: null }))
    expect(conversationsRemove).not.toHaveBeenCalled()
  })
})

describe('sélection', () => {
  it('un clic ajoute, le suivant retire, sans toucher aux autres', () => {
    const choix = etat<ReadonlySet<string>>(new Set(['b']))
    const ctx = fauxCtx<GestesListeCtx>({ setSelectedConvIds: choix.poser })
    toggleConvSelection(ctx, 'a')
    expect([...choix.valeur]).toEqual(['b', 'a'])
    toggleConvSelection(ctx, 'a')
    expect([...choix.valeur]).toEqual(['b'])
  })

  it('la quitter vide la sélection et l’erreur', () => {
    const ctx = fauxCtx<GestesListeCtx>({})
    quitterModeSelection(ctx)
    expect(ctx.setConvSelectionMode).toHaveBeenCalledWith(false)
    expect(ctx.setSelectedConvIds).toHaveBeenCalledWith(new Set())
    expect(ctx.setBulkDeleteError).toHaveBeenCalledWith(null)
  })
})

describe('supprimer un lot', () => {
  const banc = (activeId: string | null = 'a'): GestesListeCtx =>
    fauxCtx<GestesListeCtx>({
      activeId,
      convs: ['a', 'b', 'c'].map(fil),
      selectedConvIds: new Set(['a', 'b']),
      composerDraftsRef: {
        current: new Map([
          ['a', brouillon],
          ['b', brouillon]
        ])
      }
    })

  it('tout parti : la carte se ferme, « Annuler » couvre le lot, un fil neuf s’ouvre', async () => {
    const conversationsRemoveMany = vi.fn(async () => ({ removed: ['a', 'b'], echecs: [] }))
    pont({ conversationsRemoveMany })
    const ctx = banc()
    await confirmBulkDelete(ctx)
    expect(conversationsRemoveMany).toHaveBeenCalledWith(['a', 'b'])
    expect(ctx.annoncerSuppression).toHaveBeenCalledWith([
      { id: 'a', titre: 'Fil a', brouillon, etaitOuvert: true },
      { id: 'b', titre: 'Fil b', brouillon }
    ])
    expect(ctx.composerDraftsRef.current.size).toBe(0)
    expect(ctx.oublierBrouillons).toHaveBeenCalledWith(['a', 'b'])
    expect(ctx.newConv).toHaveBeenCalledOnce()
    expect(ctx.setBulkDeleteError).toHaveBeenCalledWith(null)
    expect(ctx.setBulkDeleteAsking).toHaveBeenCalledWith(false)
    expect(ctx.quitterModeSelection).toHaveBeenCalledOnce()
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
  })

  it('un fil resté est nommé avec sa raison, et reste seul sélectionné', async () => {
    pont({
      conversationsRemoveMany: vi.fn(async () => ({
        removed: ['a'],
        echecs: [
          { id: 'b', raison: 'tour en cours' },
          { id: 'z', raison: 'introuvable' }
        ]
      }))
    })
    const ctx = banc('b')
    await confirmBulkDelete(ctx)
    expect(ctx.setSelectedConvIds).toHaveBeenCalledWith(new Set(['b', 'z']))
    const dit = String(vi.mocked(ctx.setBulkDeleteError).mock.lastCall?.[0])
    expect(dit).toContain('Fil b (tour en cours)')
    expect(dit).toContain('z (introuvable)')
    expect(ctx.setBulkDeleteAsking).not.toHaveBeenCalled()
    expect(ctx.quitterModeSelection).not.toHaveBeenCalled()
    expect(ctx.annoncerSuppression).toHaveBeenCalledWith([{ id: 'a', titre: 'Fil a', brouillon }])
    expect(ctx.newConv).not.toHaveBeenCalled()
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
  })

  it.each(PANNES)('un refus (%s) est dit, les brouillons restent', async (panne, dit) => {
    pont({ conversationsRemoveMany: vi.fn().mockRejectedValue(panne) })
    const ctx = banc()
    await confirmBulkDelete(ctx)
    expect(ctx.setBulkDeleteError).toHaveBeenLastCalledWith(dit)
    expect(ctx.composerDraftsRef.current.size).toBe(2)
  })

  it('sélection vide : rien n’est demandé', async () => {
    const conversationsRemoveMany = vi.fn()
    pont({ conversationsRemoveMany })
    await confirmBulkDelete(fauxCtx<GestesListeCtx>({ selectedConvIds: new Set() }))
    expect(conversationsRemoveMany).not.toHaveBeenCalled()
  })
})

describe('supprimer un run', () => {
  type Candidat = NonNullable<GestesListeCtx['deleteRunCandidate']>
  const banc = (candidat: Partial<Candidat>, ouvert = run.path): GestesListeCtx =>
    fauxCtx<GestesListeCtx>({
      deleteRunCandidate: { run, scope: 'conv', ...candidat },
      openRun: { path: ouvert, content: '' },
      runDeletePending: false
    })

  it('demande confirmation pour le fil affiché, et pour lui seul', () => {
    const ctx = fauxCtx<GestesListeCtx>({ activeId: 'a' })
    requestDeleteRun(ctx, run)
    expect(ctx.setRunDeleteError).toHaveBeenCalledWith(null)
    expect(ctx.setDeleteRunCandidate).toHaveBeenCalledWith({
      run,
      scope: 'conv',
      conversationId: 'a'
    })
    const sansFil = fauxCtx<GestesListeCtx>({ activeId: null })
    requestDeleteRun(sansFil, run)
    expect(sansFil.setDeleteRunCandidate).not.toHaveBeenCalled()
  })

  it('le retire du fil, replie le run ouvert et relit la liste', async () => {
    const deleteConversationRun = vi.fn(async () => undefined)
    const deleteRun = vi.fn()
    pont({ deleteConversationRun, deleteRun })
    const ctx = banc({ conversationId: 'a' })
    await confirmDeleteRun(ctx)
    expect(deleteConversationRun).toHaveBeenCalledWith('a', run.path)
    expect(deleteRun).not.toHaveBeenCalled()
    expect(ctx.setOpenRun).toHaveBeenCalledWith(null)
    expect(ctx.setOpenTrace).toHaveBeenCalledWith(null)
    expect(ctx.setDeleteRunCandidate).toHaveBeenCalledWith(null)
    expect(ctx.refreshRuns).toHaveBeenCalledOnce()
    expect(vi.mocked(ctx.setRunDeletePending).mock.calls).toEqual([[true], [false]])
    expect(vi.mocked(ctx.setRunDeleteError).mock.calls).toEqual([[null]])
  })

  it('« tous » le retire partout ; un autre run déplié reste ouvert', async () => {
    const deleteRun = vi.fn(async () => undefined)
    pont({ deleteRun })
    const ctx = banc({ scope: 'tous' }, 'C:/runs/deux/RUN.md')
    await confirmDeleteRun(ctx)
    expect(deleteRun).toHaveBeenCalledWith(run.path)
    expect(ctx.setOpenRun).not.toHaveBeenCalled()
  })

  it('sans fil connu, le dit au lieu de supprimer', async () => {
    const ctx = banc({})
    await confirmDeleteRun(ctx)
    expect(String(vi.mocked(ctx.setRunDeleteError).mock.lastCall?.[0])).toMatch(/\S/)
    expect(ctx.setDeleteRunCandidate).not.toHaveBeenCalled()
    expect(ctx.setRunDeletePending).toHaveBeenLastCalledWith(false)
  })

  it.each(PANNES)('un refus (%s) est dit et rend la main', async (panne, dit) => {
    pont({ deleteConversationRun: vi.fn().mockRejectedValue(panne) })
    const ctx = banc({ conversationId: 'a' })
    await confirmDeleteRun(ctx)
    expect(ctx.setRunDeleteError).toHaveBeenLastCalledWith(dit)
    expect(ctx.setDeleteRunCandidate).not.toHaveBeenCalled()
    expect(ctx.setRunDeletePending).toHaveBeenLastCalledWith(false)
  })

  it('un second clic pendant la suppression, ou sans run désigné, ne fait rien', async () => {
    const enCours = fauxCtx<GestesListeCtx>({
      deleteRunCandidate: { run, scope: 'tous' },
      runDeletePending: true
    })
    const vide = fauxCtx<GestesListeCtx>({ deleteRunCandidate: null, runDeletePending: false })
    await confirmDeleteRun(enCours)
    await confirmDeleteRun(vide)
    expect(enCours.setRunDeletePending).not.toHaveBeenCalled()
    expect(vide.setRunDeletePending).not.toHaveBeenCalled()
  })
})

describe('largeur de la liste', () => {
  const bouger = (type: string, clientX = 0): void => {
    window.dispatchEvent(Object.assign(new Event(type), { clientX }))
  }

  it('suit le pointeur, se retient au relâchement, puis ne bouge plus', () => {
    const ctx = fauxCtx<GestesListeCtx>({ conversationsPaneWidth: 300 })
    const preventDefault = vi.fn()
    beginConversationsResize(ctx, {
      clientX: 100,
      preventDefault
    } as unknown as React.PointerEvent<HTMLDivElement>)
    expect(preventDefault).toHaveBeenCalledOnce()
    bouger('pointermove', 120)
    expect(ctx.setConversationsPaneWidth).toHaveBeenLastCalledWith(320)
    expect(window.localStorage.getItem('autowin.chat.conversationsPaneWidth')).toBeNull()
    bouger('pointerup')
    expect(window.localStorage.getItem('autowin.chat.conversationsPaneWidth')).toBe('320')

    window.localStorage.clear()
    bouger('pointermove', 110)
    bouger('pointerup')
    expect(ctx.setConversationsPaneWidth).toHaveBeenCalledOnce()
    expect(window.localStorage.getItem('autowin.chat.conversationsPaneWidth')).toBeNull()
  })
})
