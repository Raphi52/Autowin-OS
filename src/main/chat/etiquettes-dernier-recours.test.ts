import { describe, expect, it } from 'vitest'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { ParoleDuPilote } from './pilot-evenements'

/**
 * LES ÉTIQUETTES D'ACTION SONT UN DERNIER RECOURS — deux garanties qui ne valent qu'ENSEMBLE.
 *
 * Mesuré le 2026-08-15 sur les conversations de sonde : 36 sur 39 commençaient par
 * « [a exécuté …] », y compris quand la réponse en dessous était parfaitement rédigée. Verdict de
 * l'utilisateur : « c'est pas du tout l'expérience utilisateur que je veux offrir ».
 *
 * Mais les supprimer purement ferait revenir un défaut plus ancien et pire — la BULLE VIDE d'un tour
 * qui n'a fait qu'agir. D'où le couple, indissociable :
 *   · aucune étiquette quand une vraie réponse existe ;
 *   · jamais de bulle vide quand elle n'existe pas.
 *
 * Joué sur `ParoleDuPilote`, qui compose le texte du tour : tant que ce code vivait dans un module
 * impossible à charger, ce test ne pouvait que relire son source.
 */
const GESTE: PilotEvent = { kind: 'command', name: 'verify' }

function parole(...evenements: PilotEvent[]): ParoleDuPilote {
  const recue = new ParoleDuPilote('')
  for (const evenement of evenements) recue.recevoir(evenement)
  return recue
}

describe('étiquettes d’action : dernier recours, jamais devant une vraie réponse', () => {
  it.each<[string, PilotEvent]>([
    ['diffusée en direct', { kind: 'delta', streamId: 's', text: 'Le tri est corrigé.' }],
    ['rendue d’un bloc', { kind: 'think', text: 'Le tri est corrigé.' }],
    ['donnée à la clôture', { kind: 'done', text: 'Le tri est corrigé.' }]
  ])('une réponse %s part seule, sans étiquette', (_cas, reponse) => {
    expect(parole(GESTE, reponse).texte).toBe('Le tri est corrigé.')
  })

  it('l’extrait du registre suit la même règle', () => {
    const reponse: PilotEvent = { kind: 'think', text: 'Le tri est corrigé.' }
    expect(parole(GESTE, reponse).extrait).toBe('Le tri est corrigé.')
    expect(parole(GESTE).extrait).toBe('[a exécuté verify]')
  })

  it('le filet anti-bulle-vide SUBSISTE : un tour qui n’a fait qu’agir dit ce qu’il a fait', () => {
    expect(parole(GESTE, { kind: 'command', name: 'navigate' }, { kind: 'done' }).texte).toBe(
      '[a exécuté verify]\n[a exécuté navigate]'
    )
  })
})
