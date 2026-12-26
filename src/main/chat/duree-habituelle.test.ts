import { describe, expect, it } from 'vitest'
import type { Msg } from '../store/conversations'
import { commandeDeTete, dureesHabituelles, lecteurDeDureeHabituelle } from './duree-habituelle'

const MIN = 60_000
const demande = (content: unknown, reste: Partial<Msg> = {}): Msg =>
  ({ role: 'user', content, ts: 1, ...reste }) as Msg
const reponse = (reasoningMs: unknown, reste: Partial<Msg> = {}): Msg =>
  ({
    role: 'assistant',
    content: 'ok',
    ts: 1,
    status: 'completed',
    ...(reasoningMs === undefined ? {} : { reasoningMs }),
    ...reste
  }) as Msg
/** Un fil par tour : une demande, sa réponse. */
const tours = (texte: string, minutes: number[]): Array<{ messages: Msg[] }> =>
  minutes.map((m) => ({ messages: [demande(texte), reponse(m * MIN)] }))
const de1a = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1)

describe('commandeDeTete', () => {
  it.each([
    ['/build fais ceci', '/build'],
    ['  /BUILD x', '/build'],
    ['/build', '/build'],
    ['/build\nsuite', '/build'],
    ['fais un /build', ''],
    ['/c/Users/viral/fichier', ''],
    ['/', ''],
    ['', ''],
    ['   ', '']
  ])('%j → %j', (texte, commande) => expect(commandeDeTete(texte)).toBe(commande))
})

describe('dureesHabituelles', () => {
  it('rien à 0 ni à 9 tours, une fourchette à 10', () => {
    expect(dureesHabituelles([]).size).toBe(0)
    expect(dureesHabituelles(tours('/build', de1a(9))).size).toBe(0)
    expect(dureesHabituelles(tours('/build', de1a(10))).get('/build')).toEqual({
      basMs: 3 * MIN,
      hautMs: 8 * MIN,
      tours: 10
    })
  })

  it.each([
    ['sans durée', reponse(undefined)],
    ['en texte', reponse('12')],
    ['NaN', reponse(Number.NaN)],
    ['infinie', reponse(Number.POSITIVE_INFINITY)],
    ['négative', reponse(-5)],
    ['zéro', reponse(0)],
    ['coupé', reponse(5 * MIN, { status: 'cancelled' })],
    ['interrompu', reponse(5 * MIN, { status: 'interrupted' })],
    ['en échec', reponse(5 * MIN, { status: 'failed' })]
  ])('un tour %s ne compte pas', (_nom, exclu) => {
    const neuf = tours('/build', de1a(9))
    expect(dureesHabituelles([...neuf, { messages: [demande('/build'), exclu] }]).size).toBe(0)
  })

  it('un tour de 20 h compte sans emporter la fourchette', () => {
    const f = dureesHabituelles(tours('/build', [...de1a(9), 20 * 60])).get('/build')
    expect(f).toEqual({ basMs: 3 * MIN, hautMs: 8 * MIN, tours: 10 })
  })

  it('chaque commande a son groupe ; vide et sans commande vont ensemble', () => {
    const f = dureesHabituelles([
      ...tours('/build a', de1a(10)),
      ...tours('', de1a(4)),
      ...tours('bonjour', de1a(3)),
      ...tours('/c/Users/x', de1a(3)),
      ...tours('/scout', de1a(5))
    ])
    expect([...f.keys()].sort()).toEqual(['', '/build'])
    expect(f.get('')?.tours).toBe(10)
  })

  it('une orientation ne change pas le groupe du tour', () => {
    const fils = de1a(10).map((m) => ({
      messages: [
        demande('/build'),
        demande('plutôt en bleu', { orientation: true }),
        reponse(m * MIN)
      ]
    }))
    expect([...dureesHabituelles(fils).keys()]).toEqual(['/build'])
  })

  it('une demande sans texte (image seule) va avec les demandes libres', () => {
    const fils = de1a(10).map((m) => ({ messages: [demande(undefined), reponse(m * MIN)] }))
    expect([...dureesHabituelles(fils).keys()]).toEqual([''])
  })
})

describe('lecteurDeDureeHabituelle', () => {
  const enCours = {
    messages: [demande('/build ceci'), reponse(undefined, { status: 'streaming', turnId: 't' })]
  }
  const store = (fils: unknown[]) =>
    ({ listAvecMessages: () => [enCours], listAvecTexte: () => fils }) as never

  it('rend la fourchette de la commande du tour en cours', () => {
    const lire = lecteurDeDureeHabituelle(store([enCours, ...tours('/build', de1a(10))]))
    expect(lire('t')).toEqual({ basMs: 3 * MIN, hautMs: 8 * MIN, tours: 10 })
    expect(lire('inconnu')).toBeNull()
    expect(lire('')).toBeNull()
  })

  it('ne recalcule qu’après une minute', () => {
    let calculs = 0
    let heure = 0
    const lire = lecteurDeDureeHabituelle(
      {
        listAvecMessages: () => [enCours],
        listAvecTexte: () => {
          calculs += 1
          return []
        }
      } as never,
      () => heure
    )
    expect(lire('t')).toBeNull()
    heure = 60_000
    lire('t')
    expect(calculs).toBe(1)
    heure = 60_001
    lire('t')
    expect(calculs).toBe(2)
  })
})
