import { describe, expect, it } from 'vitest'
import type { Conv } from './chat-view-types'
import { lireSigneSuperConv, signesDesSuperConvs } from './signe-super-conv'

// Le signe « Raccourci » d'une super conv dans la liste de gauche.
const fil = (id: string, etat: Partial<Conv> = {}): Conv => ({
  id,
  title: id,
  provider: 'claude',
  updatedAt: 0,
  messageCount: 2,
  lastMessageRole: 'assistant',
  lastAssistantStatus: 'completed',
  ...etat
})

const lien = (
  chef: string,
  rang: number,
  total: number,
  onglet = true
): { chef: string; rang: number; total: number; onglet: boolean; fait?: true } => ({
  chef,
  rang,
  total,
  onglet
})

describe('signesDesSuperConvs', () => {
  it('un segment par lot du plan montré, par rang ; un lot sans fil est à faire', () => {
    const convs = [
      fil('chef'),
      fil('l1'),
      fil('l2', { lastAssistantStatus: 'failed' }),
      fil('l3'),
      fil('l4', { lastAssistantAsksUser: true })
    ]
    const liens = new Map([
      ['l3', lien('chef', 3, 6)],
      ['l1', lien('chef', 1, 6)],
      ['l2', lien('chef', 2, 6)],
      ['l4', lien('chef', 5, 6)]
    ])
    const signes = signesDesSuperConvs(convs, liens, new Set(['l3']))
    expect(signes.get('chef')).toBe('fecxqx|5|l4')
    expect(lireSigneSuperConv(signes.get('chef') ?? '')).toEqual({
      segments: ['fini', 'echec', 'cours', 'afaire', 'question', 'afaire'],
      finis: 1,
      total: 6,
      question: { rang: 5, fil: 'l4' }
    })
  })

  it('le raccourci vise la PREMIÈRE question par rang', () => {
    const convs = [
      fil('a', { lastAssistantAsksUser: true }),
      fil('b', { lastAssistantAsksUser: true })
    ]
    const liens = new Map([
      ['b', lien('chef', 4, 4)],
      ['a', lien('chef', 2, 4)]
    ])
    expect(signesDesSuperConvs(convs, liens, new Set()).get('chef')).toBe('xqxq|2|a')
  })

  it('les lots des anciens plans ne comptent pas, mais le chef garde son signe (pile seule)', () => {
    const liens = new Map([['vieux', lien('chef', 1, 3, false)]])
    const signes = signesDesSuperConvs([fil('vieux')], liens, new Set())
    expect(signes.get('chef')).toBe('')
    expect(lireSigneSuperConv('')).toEqual({ segments: [], finis: 0, total: 0 })
  })

  it('un lot validé dans le plan reste fini même si une reprise de son fil a échoué après (plan-c10e0cd5)', () => {
    const convs = [
      fil('l1', { lastAssistantStatus: 'failed' }),
      fil('l2', { lastAssistantStatus: 'failed' })
    ]
    const liens = new Map([
      ['l1', { ...lien('chef', 1, 2), fait: true as const }],
      ['l2', lien('chef', 2, 2)]
    ])
    expect(
      lireSigneSuperConv(signesDesSuperConvs(convs, liens, new Set()).get('chef') ?? '')
    ).toEqual({
      segments: ['fini', 'echec'],
      finis: 1,
      total: 2
    })
  })

  it('compte fini un lot clos sans avoir ouvert de fil, même si aucun lot du plan n’a de fil', () => {
    const convs = [
      fil('l1', { lastAssistantStatus: 'failed' }),
      fil('l2', { lastAssistantStatus: 'failed' }),
      fil('l3', { lastAssistantStatus: 'failed' }),
      fil('l4', { lastAssistantStatus: 'failed' })
    ]
    const liens = new Map([
      ['l1', { ...lien('chef', 1, 5), fait: true as const }],
      ['l2', { ...lien('chef', 2, 5), fait: true as const }],
      ['l3', { ...lien('chef', 3, 5), fait: true as const }],
      ['l4', { ...lien('chef', 4, 5), fait: true as const }]
    ])
    const faitsSansFil = new Map([
      ['chef', { total: 5, rangs: [5] }],
      ['chef-seul', { total: 2, rangs: [1, 2] }]
    ])
    const signes = signesDesSuperConvs(convs, liens, new Set(), faitsSansFil)
    expect(lireSigneSuperConv(signes.get('chef') ?? '')).toEqual({
      segments: ['fini', 'fini', 'fini', 'fini', 'fini'],
      finis: 5,
      total: 5
    })
    expect(lireSigneSuperConv(signes.get('chef-seul') ?? '')).toEqual({
      segments: ['fini', 'fini'],
      finis: 2,
      total: 2
    })
  })

  it('un fil hors plan n’a pas de signe', () => {
    const signes = signesDesSuperConvs([fil('seul')], new Map(), new Set())
    expect(signes.has('seul')).toBe(false)
  })
})
