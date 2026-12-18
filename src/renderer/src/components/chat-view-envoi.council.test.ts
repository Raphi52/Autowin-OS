// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { chargeDuTour, recevoirLeRefus } from './chat-view-envoi-etapes'
import { deciderRelanceAuto } from './chat-auto-mode'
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

it('ne programme aucune reprise du conseil sur une surcharge', () => {
  const erreur = { ok: false, error: 'API Error: 529 Overloaded' }
  const ctx = { patchLast: vi.fn() }
  expect(recevoirLeRefus(ctx, 'A', erreur, 0, undefined)).not.toBeNull()
  expect(recevoirLeRefus(ctx, 'A', erreur, null, undefined)).toBeNull()
})

it('même réouvert en mode auto, le conseil reste consultatif', () => {
  const fil = [
    humain(question),
    agent('👉 Recommandé\nRelis le code\nAUTOWIN_PROMPT_V1: [95] Relis le code')
  ]
  const decision = deciderRelanceAuto({
    fil,
    actif: true,
    occupe: false,
    dernierTourTraite: null,
    dernierPromptEnvoye: null,
    brouillonPresent: false
  })
  expect(decision.action).toBe('attendre')
})
