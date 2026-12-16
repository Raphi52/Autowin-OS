import { describe, expect, it } from 'vitest'
import { demandeDuDernierTour, sansAvisDeLApp } from './echange-du-fil'

const demande = (content: string) => ({ role: 'user', content })
const reponse = (content: string) => ({ role: 'assistant', content, turnId: 't1' })
const avis = (content: string) => ({ role: 'assistant', content })
const textes = (fil: readonly { content: string }[]): string[] => fil.map((m) => m.content)

describe('sansAvisDeLApp', () => {
  it('retire les avis autour de la réponse, dans chaque échange', () => {
    const fil = [
      demande('un'),
      avis('copie ouverte'),
      reponse('fait'),
      avis('envoi refusé'),
      demande('deux'),
      reponse('refait'),
      avis('1 commit')
    ]
    expect(textes(sansAvisDeLApp(fil))).toEqual(['un', 'fait', 'deux', 'refait'])
  })

  it('garde un échange sans réponse reconnue : ancien fil, ou tour refusé avant de partir', () => {
    const fil = [demande('un'), avis('réponse d’un ancien fil'), demande('deux'), reponse('fait')]
    expect(sansAvisDeLApp(fil)).toEqual(fil)
  })

  it('le récapitulatif d’un travail repris est une réponse, pas un avis', () => {
    const repris = { ...avis('Reprise du fil : travail livré'), repriseDuChantier: 'run-1' }
    const fil = [demande('un'), reponse('lancé'), repris, avis('1 commit')]
    expect(textes(sansAvisDeLApp(fil))).toEqual(['un', 'lancé', repris.content])
  })

  it('rend le même tableau quand il n’y a rien à retirer', () => {
    const fil = [demande('un'), reponse('fait')]
    expect(sansAvisDeLApp(fil)).toBe(fil)
  })
})

describe('demandeDuDernierTour', () => {
  it('réunit la demande et les précisions tapées pendant le tour', () => {
    const fil = [demande('avant'), reponse('ok'), demande('corrige'), demande('en français')]
    expect(demandeDuDernierTour([...fil, reponse('fait')])).toBe('corrige\nen français')
  })

  it('rien d’écrit avant la réponse : demande inconnue, pas une demande vide', () => {
    expect(demandeDuDernierTour([reponse('fait')])).toBeUndefined()
    expect(demandeDuDernierTour([demande('  '), reponse('fait')])).toBeUndefined()
  })
})
