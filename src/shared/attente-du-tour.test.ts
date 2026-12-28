import { describe, expect, it } from 'vitest'
import { gesteDeLaLigne } from './gestes-agent'
import {
  attenteInquiete,
  estLigneDAttente,
  ligneDAttente,
  lireLigneDAttente,
  sansMarqueDAttente
} from './attente-du-tour'

describe('ligne d’attente', () => {
  it('se relit telle qu’écrite', () => {
    const attente = { etat: 'fige' as const, phrase: 'Commande sans aucune activité · 3 min' }
    expect(lireLigneDAttente(ligneDAttente(attente))).toEqual(attente)
    expect(attenteInquiete('fige')).toBe(true)
    expect(attenteInquiete('avance')).toBe(false)
  })

  it('n’est prise ni pour une action, ni confondue avec un outil', () => {
    expect(gesteDeLaLigne(ligneDAttente({ etat: 'avance', phrase: 'Attend Claude' }))).toBe(
      undefined
    )
    for (const ligne of ['Bash · Attente avance · x', 'Attente · x', 'Bash en cours - 2 min', ''])
      expect(estLigneDAttente(ligne)).toBe(false)
  })

  it('perd sa marque dans une note de travail délégué, avec ou sans modèle devant', () => {
    expect(sansMarqueDAttente('Attente avance · Attend les tests')).toBe('Attend les tests')
    expect(sansMarqueDAttente('build · Attente fige · Commande muette')).toBe(
      'build · Commande muette'
    )
    expect(sansMarqueDAttente('build · Attente finie · ')).toBeUndefined()
    expect(sansMarqueDAttente('Bash · npm test')).toBe('Bash · npm test')
  })
})
