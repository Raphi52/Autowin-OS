import { describe, expect, it } from 'vitest'
import type { DemandeDeVille } from '../../../shared/ville'
import { cleDuJour, joursDesDemandes, joursDeVille } from './jours-de-ville'

const le = (jour: number, heure = 12): number => new Date(2026, 11, jour, heure).getTime()
const demande = (debut?: number): DemandeDeVille => ({
  cle: String(debut),
  conversationId: 'c',
  titreDuFil: '',
  titre: '',
  statut: 'prouve',
  personne: { cle: 'moi', nom: '' },
  fichiers: [],
  ...(debut ? { debut } : {})
})

describe('les jours de la ville', () => {
  it('compte les demandes par jour du poste, minuit compris, et garde aujourd’hui même vide', () => {
    const demandes = [demande(le(23, 0)), demande(le(23, 23)), demande(le(26))]
    expect(joursDeVille(demandes, le(27)).map((j) => [j.cle, j.demandes])).toEqual([
      ['2026-12-23', 2],
      ['2026-12-26', 1],
      ['2026-12-27', 0]
    ])
  })

  it('une demande sans heure prend le jour de celle d’avant', () => {
    const jours = joursDesDemandes([demande(), demande(le(26)), demande()])
    expect(jours).toEqual([null, cleDuJour(le(26)), cleDuJour(le(26))])
  })
})
