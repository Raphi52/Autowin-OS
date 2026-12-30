import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import type { TraceEventV1 } from '../activity/trace-event'
import { DepensesDuPilote, TraceDuPilote } from './pilot-activite'

const ecrites = vi.hoisted((): Array<{ durationMs?: number }> => [])
vi.mock('../activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../activity/conv-activity')>()),
  appendConvActivity: (_fil: string, ligne: { durationMs?: number }) => ecrites.push(ligne)
}))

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

/** Repris après un redémarrage, un tour de 82 min se notait 1 s : son temps repartait de la reprise. */
describe('DepensesDuPilote — la durée d’un tour repris', () => {
  afterEach(() => {
    vi.useRealTimers()
    ecrites.length = 0
  })

  const dureeNotee = (call?: object): number | undefined => {
    const tour = new DepensesDuPilote({
      os: { cost: {}, executionSupervisor: { currentSnapshot: () => undefined } },
      conversationId: 'conv-1',
      turnId: 'tour',
      turnRuntimeBinding: { provider: 'claude' },
      turnStartedAtMs: performance.now() - 1_000,
      ...(call ? { recovery: { call, providerCall: { result: {} } } } : {}),
      extrait: () => '',
      broadcast: () => undefined
    } as unknown as ConstructorParameters<typeof DepensesDuPilote>[0])
    tour.terminer()
    return ecrites.at(-1)?.durationMs
  }

  it('compte depuis le vrai départ du tour, pas depuis la reprise', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00.000Z') })
    expect(dureeNotee({ debutDuTour: Date.now() - 82 * 60_000 })).toBe(82 * 60_000)
  })

  it('sans reprise, ou sans heure de départ connue, garde le temps écoulé ici', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00.000Z') })
    expect(dureeNotee()).toBe(1_000)
    expect(dureeNotee({})).toBe(1_000)
  })
})

/** Une commande d'Autowin n'avait aucune durée dans la trace : l'Observatory la réduisait à un trait. */
describe('TraceDuPilote — la durée des outils d’Autowin', () => {
  afterEach(() => vi.useRealTimers())

  const tracer = (
    dejaEcrits: TraceEventV1[] = []
  ): { trace: TraceDuPilote; ecrits: TraceEventV1[] } => {
    const ecrits = [...dejaEcrits]
    const trace = new TraceDuPilote({
      conversationId: 'conv-1',
      turnId: 'tour',
      bus: { catalog: () => [] },
      causalTrace: {
        append: (event: TraceEventV1) => ecrits.push(event),
        nextSequence: () => ecrits.length,
        preparerEcriture: async () => undefined,
        readConversationBestEffort: () => ecrits
      }
    } as unknown as ConstructorParameters<typeof TraceDuPilote>[0])
    return { trace, ecrits }
  }
  const commande = (actionId: string): PilotEvent => ({
    kind: 'command',
    name: 'brain_query',
    actionId,
    args: {}
  })
  const retour = (actionId: string, ok = true): PilotEvent => ({
    kind: 'result',
    name: 'brain_query',
    actionId,
    ok,
    data: {}
  })
  const durees = (ecrits: TraceEventV1[]): Array<number | undefined> =>
    ecrits.filter(({ type }) => type === 'tool-result').map(({ metrics }) => metrics?.durationMs)

  it('écrit sur chaque retour le temps depuis SA commande, même entrecroisées', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00.000Z') })
    const { trace, ecrits } = tracer()
    trace.recevoir(commande('a'))
    vi.advanceTimersByTime(1_000)
    trace.recevoir(commande('b'))
    vi.advanceTimersByTime(2_500)
    trace.recevoir(retour('a'))
    vi.advanceTimersByTime(500)
    trace.recevoir(retour('b', false))
    expect(durees(ecrits)).toEqual([3_500, 3_000])
  })

  it('garde la durée quand le tour est repris entre la commande et son retour', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00.000Z') })
    const avant = tracer()
    avant.trace.recevoir(commande('a'))
    vi.advanceTimersByTime(7_000)
    const apres = tracer(avant.ecrits)
    apres.trace.commencer(true)
    apres.trace.recevoir(retour('a'))
    expect(durees(apres.ecrits)).toEqual([7_000])
  })
})
