import { describe, expect, it } from 'vitest'
import { messageDuTour } from './message-du-tour'
import { CONSIGNE_UI_GENERATIVE } from '../consignes/consigne-ui-generative'
import { FORME_PAGE_REACT } from '../../shared/ui-generative'

/**
 * INTERRUPTEUR « PAGE REACT » DU CHAT : chaque tour d'un fil allumé reçoit la consigne d'écrire sa
 * réponse en page React, et demande le texte en direct (la page s'affiche pendant qu'elle s'écrit).
 * Un fil éteint ne reçoit ni l'un ni l'autre.
 */
const tour = (allume: boolean) =>
  messageDuTour({
    history: [{ role: 'user', content: 'les 5 dernières conversations sur le Brain' }],
    conversationId: 'conv-1',
    workspaceDuTour: '',
    resumeSessionId: undefined,
    snapshot: {},
    retrievedContext: '',
    tourCoupePourCeMessage: undefined,
    lectureRetenue: undefined,
    bus: { pageReactDuFil: (id: string) => id === 'conv-1' && allume } as never,
    growDejaEnvoye: new Set(),
    rappelDejaEnvoye: new Map(),
    dernierEtatPousse: new Map(),
    consommerCompteRendu: () => undefined
  })

describe('message du tour — fil en page React', () => {
  it('un fil allumé reçoit la consigne de la page React, et le texte en direct', () => {
    const ouverture = tour(true)
    expect(ouverture.blocsDuTour.find((b) => b.name === 'uiGenerative')?.text).toBe(
      CONSIGNE_UI_GENERATIVE
    )
    expect(ouverture.convo).toContain(CONSIGNE_UI_GENERATIVE)
    expect(ouverture.pageEnDirect).toBe(true)
  })

  it('jumeau : un fil éteint ne reçoit ni la consigne ni le texte en direct', () => {
    const ouverture = tour(false)
    expect(ouverture.blocsDuTour.some((b) => b.name === 'uiGenerative')).toBe(false)
    expect(ouverture.pageEnDirect).toBe(false)
  })

  it('la consigne garde les outils de l’agent et fixe la forme de la page', () => {
    expect(CONSIGNE_UI_GENERATIVE).toContain('Tes outils restent les tiens')
    expect(CONSIGNE_UI_GENERATIVE).toContain('```' + FORME_PAGE_REACT)
    expect(CONSIGNE_UI_GENERATIVE).toContain('function App()')
    expect(CONSIGNE_UI_GENERATIVE).toContain('#autowin-prompt')
  })
})
