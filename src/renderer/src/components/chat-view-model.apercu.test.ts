import { describe, expect, it } from 'vitest'
import {
  fondreLotDEvenementsPilote,
  reduceAssistantPilotEvent,
  type HydratedAssistantMessage
} from './chat-view-model'

/**
 * TEXTE EN DIRECT D'UN FIL EN PAGE REACT (`apercu`) : Claude ne rend sa réponse qu'en bloc entier,
 * à la fin ; la page s'afficherait d'un coup. L'aperçu s'accumule donc à part (`apercu`), pendant que
 * la page s'écrit, et s'efface dès que la réponse arrive en `delta` — sans quoi le fil montrerait la
 * page deux fois.
 */
const vide = (): HydratedAssistantMessage => ({
  role: 'assistant',
  turnId: 't1',
  parts: [],
  status: 'streaming',
  done: false
})

describe('réducteur du fil — aperçu d’une page React', () => {
  it('accumule les morceaux, sans rien mettre dans la réponse', () => {
    const message = vide()
    fondreLotDEvenementsPilote(message, [
      { kind: 'apercu', turnId: 't1', text: 'Je mets en page.\n```page-react\n' },
      { kind: 'apercu', turnId: 't1', text: 'function SectionEntete() {' }
    ])
    expect(message.apercu).toBe('Je mets en page.\n```page-react\nfunction SectionEntete() {')
    expect(message.parts).toEqual([])
  })

  it('s’efface quand la réponse arrive : la page n’est montrée qu’une fois', () => {
    const message = vide()
    fondreLotDEvenementsPilote(message, [
      { kind: 'apercu', turnId: 't1', text: '```page-react\nfunction App() {' },
      { kind: 'delta', turnId: 't1', streamId: 's1', text: '```page-react\nfunction App() {}\n```' }
    ])
    expect(message.apercu).toBeUndefined()
    const texte = message.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('')
    expect(texte).toContain('function App() {}')
  })

  it('un AUTRE texte arrivé en cours (ligne de compréhension de l’app) ne l’efface pas', () => {
    // Vu sur capture : « Voici les » disparaissait de la page qui s'écrivait, effacé par la ligne
    // de compréhension que l'app pose en `delta` pendant que le modèle écrit déjà.
    const message = vide()
    fondreLotDEvenementsPilote(message, [
      { kind: 'apercu', turnId: 't1', text: 'Voici les ' },
      {
        kind: 'delta',
        turnId: 't1',
        streamId: 'app',
        text: 'Compréhension : « trois villes »\n\n'
      },
      { kind: 'apercu', turnId: 't1', text: 'trois villes.\n```page-react\nfunction App() {' }
    ])
    expect(message.apercu).toBe('Voici les trois villes.\n```page-react\nfunction App() {')
  })

  it('une réponse qui ne couvre que le début de l’aperçu en laisse la suite', () => {
    const message = vide()
    fondreLotDEvenementsPilote(message, [
      { kind: 'apercu', turnId: 't1', text: 'Je cherche.Voici la page' },
      { kind: 'delta', turnId: 't1', streamId: 's1', text: 'Je cherche.' }
    ])
    expect(message.apercu).toBe('Voici la page')
  })

  it('s’efface à la fin du tour, même sans réponse', () => {
    let message = vide()
    message = reduceAssistantPilotEvent(message, { kind: 'apercu', turnId: 't1', text: 'abc' })
    Object.assign(message, reduceAssistantPilotEvent(message, { kind: 'done', turnId: 't1' }))
    expect(message.apercu).toBeUndefined()
  })
})
