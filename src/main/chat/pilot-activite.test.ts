import { describe, expect, it } from 'vitest'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { DepensesDuPilote } from './pilot-activite'

/**
 * QUI A JOUÉ LE TOUR. Un compte vide passe la main à un autre fournisseur en plein tour : l'activité et les
 * coûts gardaient celui du PREMIER appel, donc une réponse de ChatGPT se comptait chez Claude.
 */
describe('DepensesDuPilote — le fournisseur compté est celui qui a répondu', () => {
  const depenses = (): DepensesDuPilote =>
    new DepensesDuPilote({
      os: { cost: {}, executionSupervisor: { currentSnapshot: () => undefined } },
      turnRuntimeBinding: { provider: 'claude', model: 'opus-5', reasoningEffort: 'high' }
    } as unknown as ConstructorParameters<typeof DepensesDuPilote>[0])
  const appel = (
    provider: string,
    status: 'completed' | 'failed',
    resolvedModel?: string
  ): PilotEvent => ({
    kind: 'prompt-call',
    status,
    ...(resolvedModel ? { resolvedModel } : {}),
    prompt: { provider, options: {}, messages: [], transport: 't' } as unknown as NonNullable<
      PilotEvent['prompt']
    >
  })

  it('Claude coupé par son quota, ChatGPT finit : le tour est compté chez ChatGPT', () => {
    const tour = depenses()
    tour.surAppel(appel('claude', 'failed', 'claude-opus-5-5'))
    tour.surAppel(appel('codex', 'completed'))
    // Ni le modèle ni l'effort de Claude ne se collent au fournisseur suivant.
    expect(tour.identite).toEqual({ provider: 'codex' })
    tour.surAppel(appel('codex', 'completed', 'gpt-5.6'))
    expect(tour.identite).toMatchObject({ provider: 'codex', model: 'gpt-5.6' })
  })

  it('sans relais, un prompt muet laisse le modèle et l’effort réglés pour le fil', () => {
    const tour = depenses()
    const regles = { provider: 'claude', model: 'opus-5', reasoningEffort: 'high' }
    expect(tour.identite).toEqual(regles)
    tour.surAppel(appel('claude', 'completed'))
    expect(tour.identite).toEqual(regles)
  })

  it('jumeau : un appel échoué ne reprend pas le tour à celui qui a répondu', () => {
    const tour = depenses()
    tour.surAppel(appel('claude', 'completed', 'claude-opus-5-5'))
    tour.surAppel(appel('codex', 'failed'))
    expect(tour.identite).toMatchObject({ provider: 'claude', model: 'claude-opus-5-5' })
  })
})
