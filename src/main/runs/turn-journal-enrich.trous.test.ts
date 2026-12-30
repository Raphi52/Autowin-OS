import { describe, expect, it } from 'vitest'
import * as enrichir from './turn-journal-enrich'

type Entree = Parameters<typeof enrichir.promptCallJournalEvents>[0]

describe('appel au modèle écrit au journal — champs absents', () => {
  const lire = (plus: object, prompt: object = {}) =>
    enrichir.promptCallJournalEvents(
      {
        kind: 'prompt',
        prompt: { provider: 'claude', messages: [{ role: 'user', content: 'Bonjour' }], ...prompt },
        ...plus
      } as unknown as Entree,
      {} as never,
      7
    )

  it('sans numéro, consigne, issue ni réponse : zéros et « completed », jamais inventés', () => {
    const lignes = lire({})
    expect(lignes.map((l) => l.kind)).toEqual(['user', 'prompt-call'])
    expect(lignes[0]).toMatchObject({ iteration: 0, text: 'Bonjour', chars: 7 })
    expect(lignes[1]).toMatchObject({
      iteration: 0,
      status: 'completed',
      systemChars: 0,
      responseChars: 0,
      at: 7
    })
    for (const cle of ['error', 'usage', 'durationMs', 'sessionId', 'model'])
      expect(lignes[1]).not.toHaveProperty(cle)
  })

  it('présents, ils s’écrivent tels quels', () => {
    const lignes = lire(
      { iteration: 3, status: 'failed', response: 'oui', error: 'non', callDurationMs: 1.6 },
      { system: 'Règle' }
    )
    expect(lignes.map((l) => [l.kind, l.iteration])).toEqual([
      ['user', 3],
      ['prompt-system', 3],
      ['prompt-call', 3]
    ])
    expect(lignes[2]).toMatchObject({
      status: 'failed',
      responseChars: 3,
      systemChars: 5,
      error: 'non',
      durationMs: 2
    })
    // Sans numéro, la consigne se range à l'étape zéro.
    expect(lire({}, { system: 'Règle' })[1]).toMatchObject({ kind: 'prompt-system', iteration: 0 })
  })
})

describe('la pensée se regroupe par flux', () => {
  it('même flux : une ligne ; autre flux, autre étape ou autre chose : la ligne se ferme', () => {
    const ecrites: Array<Record<string, unknown>> = []
    const journal = enrichir.journalDuPiloteRegroupe((e) => void ecrites.push(e), 60_000)
    const pense = (text: string, plus: object = {}): void =>
      journal.recevoir({ kind: 'reasoning', text, ...plus }, 1)
    pense('a')
    pense('b')
    pense('c', { iteration: 1 })
    pense('d', { iteration: 1 })
    pense('e', { iteration: 1, streamId: 's' })
    pense('f', { iteration: 2, streamId: 's' })
    expect(ecrites.map((e) => [e.text, e.fragments])).toEqual([
      ['ab', 2],
      ['cd', 2]
    ])
    journal.recevoir({ kind: 'retry', text: 'x' }, 2)
    journal.vider()
    expect(ecrites.slice(2).map((e) => [e.kind, e.text, e.fragments])).toEqual([
      ['reasoning-step', 'ef', 2],
      ['retry', 'x', undefined]
    ])
  })
})
