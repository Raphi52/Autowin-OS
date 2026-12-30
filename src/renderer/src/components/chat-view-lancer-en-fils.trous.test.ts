// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLancerEnFils } from './chat-view-lancer-en-fils'
import {
  EVT_LANCER_EN_FILS,
  lireSouvenir,
  type DemandeDeLancement
} from './proposition-fils-evenements'
import { texteFil } from './chat-view-outils'
import type { FilPrevu } from '../../../shared/lancer-en-fils'
import { etat, fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof useLancerEnFils>[0]
const tache = (titre: string): FilPrevu['taches'][number] =>
  ({ titre, demande: `fais ${titre}`, fichiers: [] }) as unknown as FilPrevu['taches'][number]
const groupe = (...titres: string[]): FilPrevu => ({ taches: titres.map(tache) }) as FilPrevu
const stocke = [
  { role: 'user', messageId: 'u1' },
  { role: 'user' },
  { role: 'assistant', messageId: 'a1', turnId: 't1' },
  { role: 'user', messageId: 'u2' }
]

let demonter = (): void => undefined
afterEach(() => {
  demonter()
  localStorage.clear()
})

const lancer = async (
  demande: Partial<DemandeDeLancement>,
  api: Record<string, unknown> = {},
  valeurs: Partial<Ctx> = {}
) => {
  demonter()
  let n = 0
  const pont = {
    conversation: vi.fn(async () => ({ messages: stocke })),
    conversationsFork: vi.fn(async () => ({ id: `b${++n}` })),
    conversationsRename: vi.fn(async () => true),
    conversations: vi.fn(async () => [{ id: 'b1' }]),
    ...api
  }
  poserPont(pont)
  const avis = etat<{ text: string } | null>(null)
  const ctx = fauxCtx<Ctx>({
    activeRef: { current: 'a' },
    convsRef: { current: [] },
    setAppNotice: avis.poser as never,
    ...valeurs
  })
  const m = monterCrochet(() => useLancerEnFils(ctx))
  demonter = m.demonter
  const detail = { mode: 'fils', cle: 'carte', messageId: 'a1', ...demande }
  await act(async () => {
    window.dispatchEvent(new CustomEvent(EVT_LANCER_EN_FILS, { detail }))
    await suites()
    await suites()
  })
  return { ctx, pont, avis: avis.valeur?.text ?? '', recu: lireSouvenir('carte') }
}
const plan = [groupe('un', 'deux'), groupe('trois')]

describe('lancer en plusieurs fils', () => {
  it('une branche par groupe, partie du message d’avant la carte, avec ses tâches', async () => {
    const { ctx, pont, avis, recu } = await lancer({ plan })
    expect(vi.mocked(pont.conversationsFork).mock.calls).toEqual([
      ['a', 'u1'],
      ['a', 'u1']
    ])
    expect(pont.conversationsRename).toHaveBeenCalledWith('b1', 'un + deux')
    const envois = vi.mocked(ctx.envoyerALaSuite).mock.calls
    expect(envois.map(([id, textes]) => [id, textes.length])).toEqual([
      ['b1', 2],
      ['b2', 1]
    ])
    expect(envois[0]?.[1][0]).toContain('un')
    // Chaque branche sait ce que font les autres, pas ce qu'elle fait elle-même.
    expect(envois[1]?.[1][0]).toContain('deux')
    expect(ctx.setConvViewMode).toHaveBeenCalledWith('mosaic')
    expect(vi.mocked(ctx.ouvrirDansMosaique).mock.calls).toEqual([['a'], ['b1'], ['b2']])
    expect(ctx.setConvs).toHaveBeenCalledWith([{ id: 'b1' }])
    expect(ctx.convsRef.current).toEqual([{ id: 'b1' }])
    expect(recu).toEqual({
      mode: 'fils',
      fils: [
        { id: 'b1', titre: 'un + deux' },
        { id: 'b2', titre: 'trois' }
      ]
    })
    expect(avis).toBe(
      [
        texteFil('fils.lances', { n: 2, fils: 'un + deux (b1) · trois (b2)' }),
        texteFil('fils.memesFichiers'),
        texteFil('fils.couts', { n: 3 })
      ].join(' ')
    )
  })

  it('une réponse peinte en direct se retrouve par son tour', async () => {
    const { pont } = await lancer({ plan, messageId: undefined, turnId: 't1' })
    expect(pont.conversationsFork).toHaveBeenCalledWith('a', 'u1')
    const inconnue = await lancer({ plan, messageId: 'zz', turnId: 't1' })
    expect(inconnue.pont.conversationsFork).toHaveBeenCalledWith('a', 'u1')
  })

  it('une branche refusée est dite, l’autre part', async () => {
    const conversationsFork = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: 'b2' })
    const { ctx, avis, recu } = await lancer({ plan }, { conversationsFork })
    const refus = texteFil('fils.brancheRefusee', { rang: 1, titre: 'un + deux' })
    expect(recu).toEqual({ mode: 'fils', fils: [{ id: 'b2', titre: 'trois' }], refus: [refus] })
    expect(ctx.envoyerALaSuite).toHaveBeenCalledOnce()
    expect(avis).toBe(
      [
        texteFil('fils.lance', { n: 1, fils: 'trois (b2)' }),
        texteFil('fils.cout', { n: 1 }),
        texteFil('fils.nonParti', { refus })
      ].join(' ')
    )
  })

  it('toutes en panne : rien n’est parti, la carte rend ses boutons', async () => {
    const { ctx, avis, recu } = await lancer(
      { plan },
      { conversationsFork: vi.fn().mockRejectedValue(new Error('disque')) }
    )
    const refus = [1, 2].map((rang) =>
      texteFil('fils.refus', { rang, titre: rang === 1 ? 'un + deux' : 'trois', raison: 'disque' })
    )
    expect(recu).toEqual({ mode: 'fils', fils: [], refus, rienNestParti: true })
    expect(avis).toBe(texteFil('fils.rienParti', { raisons: refus.join(' · ') }))
    expect(ctx.setConvViewMode).not.toHaveBeenCalled()
  })

  it('titre ou liste en panne : les tâches partent quand même', async () => {
    const { ctx } = await lancer(
      { plan },
      {
        conversationsRename: vi.fn().mockRejectedValue(new Error('x')),
        conversations: vi.fn().mockRejectedValue(new Error('x'))
      }
    )
    expect(ctx.envoyerALaSuite).toHaveBeenCalledTimes(2)
    expect(ctx.setConvViewMode).toHaveBeenCalledWith('mosaic')
  })

  it.each([
    ['carte introuvable', {}, { messageId: 'zz' }, texteFil('fils.reponseIntrouvable')],
    [
      'carte sans demande avant elle',
      { conversation: vi.fn(async () => ({ messages: [{ role: 'assistant', messageId: 'a1' }] })) },
      {},
      texteFil('fils.messageIntrouvable')
    ],
    [
      'fil absent du disque',
      { conversation: vi.fn(async () => null) },
      {},
      texteFil('fils.reponseIntrouvable')
    ],
    [
      'fil illisible',
      { conversation: vi.fn().mockRejectedValue(new Error('verrou')) },
      {},
      texteFil('fils.origineIllisible', { raison: 'verrou' })
    ]
  ])('%s : rien ne part, et c’est dit', async (_n, api, demande, refus) => {
    const { pont, recu, ctx } = await lancer({ plan, ...demande }, api)
    expect(pont.conversationsFork).not.toHaveBeenCalled()
    expect(recu).toEqual({ mode: 'fils', fils: [], refus: [refus], rienNestParti: true })
    expect(ctx.envoyerALaSuite).not.toHaveBeenCalled()
  })
})

describe('tout dans le même fil', () => {
  it.each([
    ['demandé', { mode: 'ici' as const, plan }, ['un', 'deux', 'trois']],
    ['un seul groupe', { plan: [groupe('un', 'deux')] }, ['un', 'deux']]
  ])('%s : les tâches se suivent dans le fil d’origine', async (_n, demande, titres) => {
    const { ctx, pont, avis, recu } = await lancer({ ...demande, conversationId: 'origine' })
    expect(ctx.envoyerALaSuite).toHaveBeenCalledExactlyOnceWith(
      'origine',
      titres.map((t) => `fais ${t}`)
    )
    expect(pont.conversationsFork).not.toHaveBeenCalled()
    expect(avis).toBe(texteFil('fils.aLaSuite', { n: titres.length }))
    expect(recu).toMatchObject({ fils: [] })
    expect(recu).not.toHaveProperty('refus')
    expect(recu).not.toHaveProperty('rienNestParti')
  })

  it.each([
    ['sans tâche', { plan: [] }, {}],
    ['sans fil', { plan }, { activeRef: { current: null } }]
  ] as [string, Partial<DemandeDeLancement>, Partial<Ctx>][])(
    '%s : la carte le dit',
    async (_n, demande, valeurs) => {
      const { ctx, recu } = await lancer(demande, {}, valeurs)
      expect(recu).toMatchObject({
        refus: [texteFil('fils.origineIntrouvable')],
        rienNestParti: true
      })
      expect(ctx.envoyerALaSuite).not.toHaveBeenCalled()
    }
  )
})

describe('l’écoute', () => {
  it('une demande sans plan est ignorée ; démontée, la vue n’écoute plus', async () => {
    const { ctx, recu } = await lancer({ plan: undefined as never })
    expect(recu).toBeNull()
    demonter()
    window.dispatchEvent(
      new CustomEvent(EVT_LANCER_EN_FILS, { detail: { mode: 'ici', cle: 'carte', plan } })
    )
    await suites()
    expect(ctx.envoyerALaSuite).not.toHaveBeenCalled()
  })

  it('une panne imprévue répond quand même, avec les fils déjà ouverts', async () => {
    const { recu } = await lancer(
      { plan },
      {},
      { ouvrirDansMosaique: vi.fn().mockRejectedValue(new Error('écran')) }
    )
    expect(recu).toMatchObject({ fils: [{ id: 'b1' }, { id: 'b2' }] })
    expect(JSON.stringify(recu)).toContain('écran')
  })
})
