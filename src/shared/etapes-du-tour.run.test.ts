import { describe, expect, it } from 'vitest'
import { avancerLesEtapes, ligneDEtapeDUneNote, type EtapeDatee } from './etapes-du-tour'

describe('étapes tenues par les agents d’un run', () => {
  const jouer = (...notes: string[]): readonly EtapeDatee[] =>
    notes.reduce<readonly EtapeDatee[]>((l, n, i) => avancerLesEtapes(l, n, i), [])

  it('reconnaît une note signée, pas une commande ordinaire', () => {
    expect(ligneDEtapeDUneNote('opus · Étape #1 en cours · A · B')).toEqual({
      agent: 'opus',
      ligne: 'Étape #1 en cours · A · B'
    })
    expect(ligneDEtapeDUneNote('Bash · npm test')).toBeNull()
  })

  it('deux agents en parallèle ne se marchent pas dessus', () => {
    expect(
      jouer('a · Étape #1 à faire · X', 'b · Étape #1 en cours · Y').map((e) => [e.id, e.sujet])
    ).toEqual([
      ['a:1', 'X'],
      ['b:1', 'Y']
    ])
  })

  it('une réparation qui renumérote depuis 1 remplace l’ancienne liste', () => {
    const avant = ['Étape #1 à faire · A', 'Étape #2 à faire · B', 'Étape #1 terminée · A']
    expect(jouer(...avant, 'Étape #1 à faire · Corriger').map((e) => e.sujet)).toEqual(['Corriger'])
    // Jumeau : la même étape rouverte reste dans sa liste.
    expect(jouer(...avant, 'Étape #1 en cours · A').map((e) => e.sujet)).toEqual(['A', 'B'])
  })

  it('une étape supprimée sort ; une répétition ne change rien', () => {
    const l = jouer('Étape #1 à faire · A', 'Étape #2 à faire · B')
    expect(avancerLesEtapes(l, 'Étape #2 à faire · B', 9)).toBe(l)
    expect(avancerLesEtapes(l, 'Étape #1 supprimée · A', 9).map((e) => e.id)).toEqual(['2'])
  })
})
