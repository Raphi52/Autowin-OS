import { describe, expect, it } from 'vitest'
import {
  askEnAttente,
  askReponseDuFil,
  demandeDeLaReponse,
  lastUserPromptBefore
} from './chat-message-keys'
import { hydraterFilStocke } from './chat-view-outils'
import type { Msg } from './chat-view-types'

/**
 * FIXTURE CORRIGEE (2026-08-28, salvage run-0be31590f330-1) : ce test fabriquait une part
 * `{ kind: 'ask-decision' }`, forme qui N'EXISTE PAS dans `PersistedChatPart`
 * (text|action|artifact|error). Il validait donc une implementation morte. Une question `ask`
 * arrive comme part d'ACTION ; le bloc `ask-decision` est produit par `groupAssistantActivity`.
 */
const ask = (): Msg =>
  ({
    role: 'assistant',
    parts: [
      {
        kind: 'action',
        actionId: 'a1',
        name: 'ask',
        ok: true,
        data: { question: 'q', options: [{ libelle: 'o1' }, { libelle: 'o2' }] }
      }
    ]
  }) as unknown as Msg
const user = (): Msg => ({ role: 'user', content: 'coucou' }) as unknown as Msg
const texte = (): Msg =>
  ({ role: 'assistant', parts: [{ kind: 'text', text: 'bla' }] }) as unknown as Msg

it('rattache chaque réponse à la demande avant les interventions, même après relecture', () => {
  const messages = hydraterFilStocke([
    { role: 'user', content: '/council Avis ?' },
    { role: 'user', content: 'Une précision', orientation: true },
    { role: 'user', content: 'Encore une', orientation: true },
    { role: 'assistant', content: 'Arrêté', status: 'cancelled' },
    { role: 'user', content: 'Ensuite' },
    { role: 'user', content: '/council Faux départ', orientation: true },
    { role: 'assistant', content: 'Interrompu', status: 'interrupted' }
  ])
  expect(demandeDeLaReponse(messages, 3)).toEqual({ texte: '/council Avis ?', conseil: true })
  expect(lastUserPromptBefore(messages, 3)).toBeUndefined()
  expect(lastUserPromptBefore(messages, 6)).toBe('Ensuite')
})

it('garde la demande du tour ordinaire mais renvoie sa dernière précision humaine', () => {
  const messages = hydraterFilStocke([
    { role: 'user', content: 'Demande témoin' },
    { role: 'user', content: 'Précision', orientation: true },
    { role: 'assistant', content: 'En cours' },
    { role: 'user', content: 'Dernière précision', orientation: true },
    { role: 'user', content: ' /COUNCIL Faux départ', orientation: true },
    { role: 'assistant', content: 'Échec', status: 'failed' },
    { role: 'user', content: 'Autre demande' },
    { role: 'assistant', content: 'Autre échec', status: 'failed' }
  ])
  expect(demandeDeLaReponse(messages, 5)).toEqual({ texte: 'Demande témoin', conseil: false })
  expect(lastUserPromptBefore(messages, 2)).toBe('Précision')
  expect(lastUserPromptBefore(messages, 5)).toBe('Dernière précision')
  expect(lastUserPromptBefore(messages, 7)).toBe('Autre demande')
})

it('ignore les interventions automatiques et ne renvoie rien sans demande identifiable', () => {
  const messages: Msg[] = [
    { role: 'user', content: 'Demande témoin' },
    { role: 'user', content: 'Précision', orientation: true, origine: 'utilisateur' },
    { role: 'user', content: 'Note interne', orientation: true, origine: 'agent' },
    { role: 'user', content: '   ', orientation: true },
    texte()
  ]
  expect(lastUserPromptBefore(messages, 4)).toBe('Précision')
  expect(lastUserPromptBefore(messages.slice(1), 3)).toBeUndefined()
})

describe('askEnAttente', () => {
  it.each([true, false])('même libellé qu’une option, réponse depuis le chat %s', (humain) => {
    const fil = [
      ask(),
      ...hydraterFilStocke([
        { role: 'user', messageId: 'u', content: 'o1' },
        {
          role: 'assistant',
          content: 'Noté',
          parentMessageId: 'u',
          ts: Date.parse('2026-12-17T09:00:00Z'),
          runtime: { provider: 'codex', ...(humain && { ouvertDepuisLeChat: true }) }
        }
      ])
    ]
    expect(askReponseDuFil(fil, 0)).toBe(humain ? 'o1' : undefined)
    expect(askEnAttente(fil)).toBe(!humain)
  })

  it('vrai quand une question ask termine le fil', () => {
    expect(askEnAttente([user(), ask()])).toBe(true)
  })
  it('faux quand un message utilisateur y a repondu', () => {
    expect(askEnAttente([ask(), user()])).toBe(false)
  })
  it('faux sans question ask', () => {
    expect(askEnAttente([user(), texte()])).toBe(false)
  })
})
