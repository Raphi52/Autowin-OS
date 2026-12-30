// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SelectionAPlanifier } from '../../../shared/plan-de-lots'
import {
  lancerPlanTape,
  planTapeSousLePanneau,
  useChoixDesCandidats
} from './chat-view-choix-candidats'
import { signatureTour } from './chat-auto-mode'
import { optionsDeSuiteAuto } from './chat-view-mode-auto'
import type { Msg } from './chat-view-types'
import type { LotDeLancement } from './veille-candidats-message'
import { fauxCtx, monterCrochet, poserPont } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof useChoixDesCandidats>[0]
const panneau = (fin = ''): Msg[] => {
  const text = `| Score | Type | What | Why | How |
|---|---|---|---|---|
| 85 | 🔧 fix | Menu bloqué | le clic se perd | src/a.ts:1 |
| 60 | 🆕 new | Menu clair | lisible | src/b.ts:2 |
${fin}`
  return [
    { role: 'user', content: 'Traite et publie le candidat « Menu bloqué »' },
    { role: 'assistant', done: true, turnId: 't1', content: text, parts: [{ kind: 'text', text }] }
  ] as unknown as Msg[]
}

let demonter = (): void => {}
afterEach(() => {
  demonter()
  demonter = () => {}
  delete (window as unknown as Record<string, unknown>).api
})

function banc(over: Partial<Ctx> = {}): {
  ctx: Ctx
  choix: ReturnType<typeof useChoixDesCandidats>
} {
  const ctx = fauxCtx<Ctx>({
    activeId: 'conv-1',
    activeRef: { current: 'conv-1' },
    autoActif: true,
    autoEtatsRef: { current: new Map() },
    busy: false,
    depotPresent: true,
    filsAvecLotsRef: { current: new Set() },
    gardeChaine: () => ({ quotaHebdoPct: 0, toursAutoDAffilee: 0 }) as never,
    liveMessagesRef: { current: new Map([['conv-1', panneau()]]) },
    nextQueueEntryIdRef: { current: 4 },
    send: vi.fn(async () => {}) as never,
    ...over
  })
  const crochet = monterCrochet(() => useChoixDesCandidats(ctx))
  demonter = crochet.demonter
  return { ctx, choix: crochet.lire() }
}
const enFile = (ctx: Ctx): unknown[] =>
  vi.mocked(ctx.enqueueMessage).mock.calls.map(([, texte]) => texte)

describe('cliquer une suite ou des candidats', () => {
  it('fil libre : la première part, les suivantes attendent en file, à la vue de tous', () => {
    const { ctx, choix } = banc()
    choix.pickSuggestion('Un', ['Deux', 'Trois'])
    expect(ctx.send).toHaveBeenCalledExactlyOnceWith('Un', undefined)
    expect(vi.mocked(ctx.enqueueMessage).mock.calls[0]).toEqual([
      'conv-1',
      'Deux',
      undefined,
      undefined,
      { lot: true }
    ])
    expect(enFile(ctx)).toEqual(['Deux', 'Trois'])
    expect(vi.mocked(ctx.setDirectiveReceipt).mock.calls[0]).toEqual([
      'conv-1',
      { id: 4, text: 'Deux' },
      'attente',
      undefined,
      { attenteMotif: 'lot' }
    ])
    expect(ctx.nextQueueEntryIdRef.current).toBe(6)
    expect([...ctx.filsAvecLotsRef.current]).toEqual(['conv-1'])
    expect(ctx.orienter).not.toHaveBeenCalled()
  })

  it('pendant un tour, une seule suite l’oriente ; plusieurs lots passent tous par la file', () => {
    const { ctx, choix } = banc({ busy: true })
    choix.pickSuggestion('Un')
    expect(ctx.orienter).toHaveBeenCalledExactlyOnceWith('Un', undefined)
    choix.pickSuggestion('Un', ['Deux'])
    expect(enFile(ctx)).toEqual(['Un', 'Deux'])
    expect(ctx.send).not.toHaveBeenCalled()
    expect(ctx.orienter).toHaveBeenCalledOnce()
  })

  it('un choix du mode auto garde sa marque, jusque dans la file', () => {
    const { ctx, choix } = banc()
    choix.pickSuggestion('Un', ['Deux'], 'auto' as never)
    expect(ctx.send).toHaveBeenCalledWith('Un', optionsDeSuiteAuto())
    expect(vi.mocked(ctx.enqueueMessage).mock.calls[0]![4]).toEqual({
      lot: true,
      suiteDuModeAuto: true
    })
  })

  it('sans fil ouvert, la première part et le reste n’a pas de file où aller', () => {
    const { ctx, choix } = banc({ activeRef: { current: null } })
    choix.pickSuggestion('Un', ['Deux'])
    expect(ctx.send).toHaveBeenCalledOnce()
    expect(ctx.enqueueMessage).not.toHaveBeenCalled()
  })
})

describe('faire un plan d’une sélection', () => {
  const selection = { titre: 'Deux pistes', lots: [] } as unknown as SelectionAPlanifier
  const auto = { ...selection, origine: 'auto' } as unknown as SelectionAPlanifier

  it('lance le plan dans ce fil et marque le tour comme traité', async () => {
    const plansDeLots = vi.fn(async () => ({ ok: true }))
    poserPont({ plansDeLots })
    const { ctx, choix } = banc()
    expect(await choix.planSelection(selection)).toEqual({ ok: true })
    expect(plansDeLots).toHaveBeenCalledWith(
      'lancer-selection',
      'conv-1',
      undefined,
      undefined,
      selection
    )
    expect(ctx.autoEtatsRef.current.get('conv-1')!.tour).toBe(signatureTour(panneau()))
    expect(ctx.journaliserSaisie).not.toHaveBeenCalled()
  })

  it('parti du mode auto, il s’écrit dans l’historique des saisies', async () => {
    poserPont({ plansDeLots: async () => ({ ok: true }) })
    const { ctx, choix } = banc()
    await choix.planSelection(auto)
    expect(ctx.journaliserSaisie).toHaveBeenCalledWith('conv-1', 'Deux pistes', 'message', 'auto')
  })

  it('un refus ou une panne se rend tel quel, sans rien journaliser', async () => {
    const refus = { ok: false, erreur: 'fichier pris' }
    poserPont({ plansDeLots: async () => refus })
    const { ctx, choix } = banc()
    expect(await choix.planSelection(auto)).toBe(refus)
    poserPont({ plansDeLots: () => Promise.reject(new Error('pont coupé')) })
    expect(await choix.planSelection(auto)).toEqual({ ok: false, erreur: 'pont coupé' })
    expect(ctx.journaliserSaisie).not.toHaveBeenCalled()
  })

  it('sans fil ou sans plans, l’ancienne voie reste ouverte ; un fil vide n’est pas marqué', async () => {
    const repli = { ok: false, erreur: '', repli: true }
    poserPont({})
    expect(await banc().choix.planSelection(selection)).toEqual(repli)
    demonter()
    poserPont({ plansDeLots: async () => ({ ok: true }) })
    expect(await banc({ activeRef: { current: null } }).choix.planSelection(selection)).toEqual(
      repli
    )
    demonter()
    const { ctx, choix } = banc({ liveMessagesRef: { current: new Map() } })
    await choix.planSelection(selection)
    expect(ctx.autoEtatsRef.current.size).toBe(0)
  })
})

describe('le clic automatique des candidats', () => {
  function auto(fil: Msg[], over: Partial<Ctx> = {}): (dernier: boolean, fini: boolean) => boolean {
    const { choix } = banc({
      dernierRendu: { current: { messages: fil, brouillonPresent: false } as never },
      ...over
    })
    return (dernier, fini) => {
      let oui = false
      act(() => {
        oui = choix.doitAutoLancerCandidats('m1', dernier, fini)
      })
      return oui
    }
  }
  const CIBLE = 'CIBLE: ligne 1'

  it('part une seule fois, à la fin d’un tour vu en cours, sur la ligne demandée', () => {
    const doit = auto(panneau(CIBLE))
    expect(doit(true, false)).toBe(false)
    expect(doit(true, true)).toBe(true)
    expect(doit(true, true)).toBe(false)
  })

  it('jamais sur un tour déjà fini à l’ouverture, ni sur un ancien tour', () => {
    expect(auto(panneau(CIBLE))(true, true)).toBe(false)
    demonter()
    const doit = auto(panneau(CIBLE))
    doit(false, false)
    expect(doit(true, true)).toBe(false)
    doit(true, false)
    expect(doit(false, true)).toBe(false)
  })

  it.each([
    ['∞ éteint', CIBLE, { autoActif: false }],
    ['aucun fil', CIBLE, { activeId: null }],
    ['aucune cible déclarée', '', {}],
    ['deux cibles', 'CIBLES: lignes 1, 2', {}],
    ['une autre ligne que celle demandée', 'CIBLE: ligne 2', {}],
    ['quota atteint', CIBLE, { gardeChaine: () => ({ quotaHebdoPct: 100, toursAutoDAffilee: 0 }) }]
  ])('ne part pas : %s', (_cas, fin, over) => {
    const doit = auto(panneau(fin), over as never)
    doit(true, false)
    expect(doit(true, true)).toBe(false)
  })

  it('ne part pas sous une réponse sans panneau', () => {
    const doit = auto([panneau()[0]!, { role: 'assistant', done: true, parts: [] } as never])
    doit(true, false)
    expect(doit(true, true)).toBe(false)
  })
})

describe('« 1 et 2 » tapé sous le panneau', () => {
  const lire = (value: string, envoi: object = {}): ReturnType<typeof planTapeSousLePanneau> =>
    planTapeSousLePanneau(
      { liveMessagesRef: { current: new Map([['conv-1', panneau()]]) } },
      { sourceConversationId: 'conv-1', outgoingAttachments: [], ...envoi } as never,
      value
    )

  it('se lit comme un plan de ce fil', () => {
    const lu = lire('1 et 2')!
    expect(lu.conversationId).toBe('conv-1')
    expect(lu.plan.flatMap((lot) => lot.candidats.map((c) => c.titre)).sort()).toEqual([
      'Menu bloqué',
      'Menu clair'
    ])
  })

  it('un message ordinaire, une pièce jointe ou aucun fil : pas de plan', () => {
    expect(lire('merci')).toBeNull()
    expect(lire('1 et 2', { outgoingAttachments: [{}] })).toBeNull()
    expect(lire('1 et 2', { sourceConversationId: null })).toBeNull()
    expect(lire('1 et 2', { sourceConversationId: 'conv-2' })).toBeNull()
  })

  const lot = (titre: string): LotDeLancement =>
    ({ voie: 'directe', candidats: [{ titre, url: 'src/a.ts:1' }] }) as unknown as LotDeLancement
  function lancer(
    issue: object,
    ...lots: LotDeLancement[]
  ): Promise<Parameters<typeof lancerPlanTape>[0]> {
    const ctx = fauxCtx<Parameters<typeof lancerPlanTape>[0]>({
      planSelection: vi.fn(async () => issue) as never
    })
    return lancerPlanTape(ctx, lots, 'conv-1').then(() => ctx)
  }

  it('une seule piste part comme un message ; aucune, rien', async () => {
    const un = await lancer({}, lot('Menu'))
    expect(un.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Menu'))
    expect(un.planSelection).not.toHaveBeenCalled()
    const zero = await lancer({})
    expect(zero.send).not.toHaveBeenCalled()
    expect(zero.planSelection).not.toHaveBeenCalled()
  })

  it('le plan lancé vide la saisie et le dit', async () => {
    const ctx = await lancer({ ok: true }, lot('A'), lot('B'))
    expect(ctx.setDraftInput).toHaveBeenCalledWith('conv-1', '')
    expect(vi.mocked(ctx.setAppNotice).mock.calls).toEqual([
      [{ text: expect.stringContaining('2') }]
    ])
    expect(ctx.pickSuggestion).not.toHaveBeenCalled()
  })

  it('refusé, la saisie reste et le motif se lit', async () => {
    const ctx = await lancer({ ok: false, erreur: 'fichier pris' }, lot('A'), lot('B'))
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
    expect(ctx.setAppNotice).toHaveBeenCalledWith({
      text: expect.stringContaining('fichier pris')
    })
    expect(ctx.pickSuggestion).not.toHaveBeenCalled()
  })

  it('sans plan possible, les pistes partent l’une après l’autre', async () => {
    const ctx = await lancer({ ok: false, erreur: '', repli: true }, lot('A'), lot('B'))
    expect(ctx.setDraftInput).toHaveBeenCalledWith('conv-1', '')
    expect(ctx.pickSuggestion).toHaveBeenCalledWith(expect.stringContaining('A'), [
      expect.stringContaining('B')
    ])
    expect(ctx.setAppNotice).not.toHaveBeenCalled()
  })
})
