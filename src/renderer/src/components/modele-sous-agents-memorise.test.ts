// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoriserModeleSousAgents, sousAgentsDuFilNeuf } from './modele-sous-agents-memorise'

const FABLE = { provider: 'claude', model: 'fable', reasoningEffort: 'low' }

describe('sousAgentsDuFilNeuf', () => {
  const models = vi.fn(async () => [{ id: 'claude/fable', ...FABLE, reasoningEfforts: ['low'] }])
  beforeEach(() => vi.stubGlobal('api', { models }))
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('rend le dernier choix, et rien après un retour à « Identique au chat »', async () => {
    memoriserModeleSousAgents(FABLE)
    expect(await sousAgentsDuFilNeuf()).toEqual({ modeleSousAgents: FABLE })
    memoriserModeleSousAgents(null)
    expect(await sousAgentsDuFilNeuf()).toEqual({})
  })

  it.each([
    ['un modèle retiré du catalogue', { provider: 'claude', model: 'retiré' }],
    ['un effort que le modèle n’a plus', { ...FABLE, reasoningEffort: 'max' }]
  ])('omet %s : la création refuserait le fil entier', async (_cas, modele) => {
    memoriserModeleSousAgents(modele)
    expect(await sousAgentsDuFilNeuf()).toEqual({})
  })
})
