import { describe, expect, it } from 'vitest'
import { argumentsDuPilote, bancDuTour } from './banc-du-tour-de-chat.test-helpers'
import { orientationsDuTourPrecedent } from './chat-turn-messages'

/**
 * `orientationsDuTourPrecedent` lit le drapeau `orientation` dans l'historique, mais l'écran n'envoie
 * que { role, content, attachments } : sans relecture du fil enregistré, le drapeau n'arrivait jamais
 * au pilote. Le vrai tour est joué, et c'est l'historique remis au pilote qui est jugé.
 */
describe('le drapeau orientation atteint le pilote', () => {
  it('une consigne envoyée pendant le tour garde son drapeau, une demande ordinaire n’en a pas', async () => {
    const { conversations, fil, lancer, chat } = bancDuTour()
    conversations.append(fil, { role: 'user', content: 'première demande' })
    conversations.append(fil, { role: 'user', content: 'plutôt en bleu', orientation: true })
    conversations.append(fil, { role: 'assistant', content: 'Fait en bleu.' })
    // L'écran ne transmet que le rôle et le texte, comme en vrai.
    const deLEcran = (conversations.get(fil)?.messages ?? []).map(({ role, content }) => ({
      role,
      content
    }))
    await lancer(undefined, [...deLEcran, { role: 'user', content: 'et la suite ?' }], fil)

    const { messages } = argumentsDuPilote(chat.mock.calls[0])
    expect(messages.map((m) => [m.content, m.orientation])).toEqual([
      ['première demande', undefined],
      ['plutôt en bleu', true],
      ['Fait en bleu.', undefined],
      ['et la suite ?', undefined]
    ])
    expect(orientationsDuTourPrecedent(messages as never)).toContain('plutôt en bleu')
  })
})
