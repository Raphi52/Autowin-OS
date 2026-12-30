import { describe, expect, it } from 'vitest'
import {
  estUnTourArrete,
  NOTE_REPRISE_APRES_ARRET,
  noteRepriseApresArret
} from './reprise-apres-arret'

const demande = { role: 'user' }
const arrete = { role: 'assistant', arrete: true }

describe('note de reprise après un tour arrêté — bornes de l’historique', () => {
  it('le tour arrêté est le tout premier message', () => {
    expect(noteRepriseApresArret([arrete, demande])).toBe(NOTE_REPRISE_APRES_ARRET)
  })

  it('une vraie demande entre les deux coupe la recherche, une consigne en vol non', () => {
    expect(noteRepriseApresArret([arrete, demande, demande])).toBe('')
    expect(noteRepriseApresArret([arrete, { role: 'user', orientation: true }, demande])).toBe(
      NOTE_REPRISE_APRES_ARRET
    )
  })

  it('un trou dans l’historique est sauté ; un message d’un autre rôle arrête', () => {
    expect(noteRepriseApresArret([arrete, undefined as never, demande])).toBe(
      NOTE_REPRISE_APRES_ARRET
    )
    expect(noteRepriseApresArret([arrete, { role: 'system' }, demande])).toBe('')
  })

  it('une demande seule, ou rien, ne rend rien', () => {
    expect(noteRepriseApresArret([demande])).toBe('')
    expect(noteRepriseApresArret([])).toBe('')
    expect(estUnTourArrete(undefined)).toBe(false)
  })
})
