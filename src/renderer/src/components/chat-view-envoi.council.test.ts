// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { chargeDuTour, relancerApresSurcharge } from './chat-view-envoi-etapes'
import { agent, humain, piece } from './chat-view-envoi.harness'

const council = [
  { provider: 'claude', model: 'claude-opus-4-8' },
  { provider: 'agy', model: 'gemini-4-hydrogen' },
  { provider: 'codex', model: 'gpt-6-luna' }
]
const question = '/council Que retenir de ce document ?'
const pieces = [piece('projet.txt')]

it('joint le conseil au dernier message uniquement, sans le recopier dans le fil', () => {
  const fil = [humain('Premier avis'), agent('Voici.'), humain(question), agent('')]
  const mentions = { files: [], runs: [] }
  expect(chargeDuTour(fil, pieces, mentions, council)).toEqual([
    { role: 'user', content: 'Premier avis' },
    { role: 'assistant', content: 'Voici.' },
    { role: 'user', content: question, attachments: pieces, council }
  ])
  expect(fil[2]).not.toHaveProperty('council')
  const suite = [...fil, humain('Merci'), agent('')]
  expect(chargeDuTour(suite, [], mentions).some((m) => m.council)).toBe(false)
})

it('une reprise après surcharge conserve les trois choix et les pièces de la demande', async () => {
  const send = vi.fn()
  vi.useFakeTimers()
  try {
    const reprise = relancerApresSurcharge(
      { send, loadConv: vi.fn(), setConvs: vi.fn() },
      'A',
      question,
      pieces,
      { tentative: 1, attenteMs: 30000 },
      undefined,
      council
    )
    await vi.advanceTimersByTimeAsync(30000)
    await reprise
    expect(send).toHaveBeenCalledExactlyOnceWith(
      question,
      expect.objectContaining({ targetConversationId: 'A', piecesJointesImposees: pieces, council })
    )
  } finally {
    vi.useRealTimers()
  }
})
