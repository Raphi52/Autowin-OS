import { describe, expect, it } from 'vitest'
import { gesteDeLaLigne } from './gestes-agent'
import {
  attenteInquiete,
  estLigneDAttente,
  ligneDAttente,
  lireLigneDAttente,
  prouveQueLeTourVit,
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

  it('ne repousse un compte à rebours que si l’attente avance ou est voulue', () => {
    const dit = (etat: Parameters<typeof ligneDAttente>[0]['etat']): boolean =>
      prouveQueLeTourVit(ligneDAttente({ etat, phrase: 'x' }))
    expect([dit('avance'), dit('attente-legitime')]).toEqual([true, true])
    for (const etat of ['fond', 'inconnu', 'fige', 'mort', 'finie'] as const)
      expect(dit(etat)).toBe(false)
    expect(prouveQueLeTourVit('Bash · npm test')).toBe(true)
    expect(prouveQueLeTourVit(undefined)).toBe(true)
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
