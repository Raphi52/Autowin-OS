import { describe, expect, it } from 'vitest'
import { messageDuTour } from './message-du-tour'
import { CONSIGNE_UI_GENERATIVE } from '../consignes/consigne-ui-generative'
import { VUE_UI_GENERATIVE } from '../../shared/ui-generative'

/**
 * VUE « UI GÉNÉRATIVE » : ses explorations sont des conversations menées par l'agent du chat. Chaque
 * tour d'un tel fil reçoit la consigne d'écrire sa réponse en page React, et demande le texte en
 * direct (la page s'affiche pendant qu'elle s'écrit). Un fil du chat ne reçoit ni l'un ni l'autre.
 */
const tour = (vue: string | undefined) =>
  messageDuTour({
    history: [{ role: 'user', content: 'les 5 dernières conversations sur le Brain' }],
    conversationId: 'conv-1',
    workspaceDuTour: '',
    resumeSessionId: undefined,
    snapshot: {},
    retrievedContext: '',
    tourCoupePourCeMessage: undefined,
    lectureRetenue: undefined,
    bus: { vueDuFil: (id: string) => (id === 'conv-1' ? vue : undefined) } as never,
    growDejaEnvoye: new Set(),
    rappelDejaEnvoye: new Map(),
    dernierEtatPousse: new Map(),
    consommerCompteRendu: () => undefined
  })

describe('message du tour — fil de la vue UI générative', () => {
  it('un fil de la vue reçoit la consigne de la page React, et le texte en direct', () => {
    const ouverture = tour(VUE_UI_GENERATIVE)
    expect(ouverture.blocsDuTour.find((b) => b.name === 'uiGenerative')?.text).toBe(
      CONSIGNE_UI_GENERATIVE
    )
    expect(ouverture.convo).toContain(CONSIGNE_UI_GENERATIVE)
    expect(ouverture.pageEnDirect).toBe(true)
  })

  it('jumeau : un fil du chat ne reçoit ni la consigne ni le texte en direct', () => {
    const ouverture = tour(undefined)
    expect(ouverture.blocsDuTour.some((b) => b.name === 'uiGenerative')).toBe(false)
    expect(ouverture.pageEnDirect).toBe(false)
  })

  it('la consigne garde les outils de l’agent et fixe la forme de la page', () => {
    expect(CONSIGNE_UI_GENERATIVE).toContain('Tes outils restent les tiens')
    expect(CONSIGNE_UI_GENERATIVE).toContain('```jsx')
    expect(CONSIGNE_UI_GENERATIVE).toContain('function App()')
    expect(CONSIGNE_UI_GENERATIVE).toContain('#autowin-prompt')
  })
})
