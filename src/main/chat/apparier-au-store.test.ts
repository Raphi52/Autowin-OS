import { describe, expect, it } from 'vitest'
import type { Msg } from '../store/conversations'
import { apparierAuStore } from './apparier-au-store'

const agent = (content: string, plus: object = {}): Msg =>
  ({ role: 'assistant', content, ...plus }) as Msg
const demande = (content: string, plus: object = {}): Msg =>
  ({ role: 'user', content, ...plus }) as Msg
const transmis = (fil: readonly Msg[]): { role: string; content: string }[] =>
  fil.map(({ role, content }) => ({ role, content }))

describe('apparierAuStore — chaque message reçu retrouve SA ligne', () => {
  const fil = [
    demande('a', { orientation: true }),
    agent('pareil', { status: 'interrupted', turnId: '1' }),
    demande('a', { attachments: [{ name: 'b.png' }] }),
    agent('pareil', { status: 'completed', turnId: '2' })
  ]

  it('deux textes identiques gardent chacun leur statut, leur orientation et leurs pièces', () => {
    const recus = [...transmis(fil), { role: 'user', content: 'go' }]
    const paires = apparierAuStore(recus, fil)
    expect(recus.map((m) => paires.get(m))).toEqual([...fil, undefined])
  })

  it('tronqué à gauche : les occurrences se comptent depuis la fin', () => {
    const recus = [...transmis(fil.slice(2)), { role: 'user', content: 'go' }]
    const paires = apparierAuStore(recus, fil)
    expect(recus.map((m) => paires.get(m))).toEqual([...fil.slice(2), undefined])
  })

  it('un message inconnu du store reste sans ligne et n’en prend aucune', () => {
    const recus = [{ role: 'assistant', content: 'pareil' }, ...transmis(fil), demande('go')]
    expect(apparierAuStore(recus, fil).get(recus[0])).toBeUndefined()
  })

  it('un même texte dit par l’agent et par la personne ne se confond pas', () => {
    const croise = [demande('ok'), agent('ok', { turnId: '1' })]
    const recus = [...transmis(croise), demande('suite')]
    expect(recus.slice(0, 2).map((m) => apparierAuStore(recus, croise).get(m))).toEqual(croise)
  })

  it('la demande courante n’est pas l’ancienne au même texte', () => {
    const passe = [demande('a', { orientation: true }), agent('fait', { turnId: '1' })]
    const recus = [...transmis(passe), demande('a')]
    const paires = apparierAuStore(recus, passe)
    expect(paires.get(recus[2])).toBeUndefined()
    expect(paires.get(recus[0])).toBe(passe[0])
  })

  it('un tour repris : sa demande est enregistrée, sa réponse partielle ne compte pas', () => {
    const coupe = [...fil, demande('a'), agent('pareil', { status: 'streaming', turnId: '3' })]
    const recus = transmis(coupe.slice(0, -1))
    const paires = apparierAuStore(recus, coupe, '3')
    expect(recus.map((m) => paires.get(m))).toEqual(coupe.slice(0, -1))
  })
})
