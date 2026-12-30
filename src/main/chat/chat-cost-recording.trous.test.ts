import { describe, expect, it } from 'vitest'
import { ChatTurnCostRecorder } from './chat-cost-recording'

type Envoi = Parameters<ConstructorParameters<typeof ChatTurnCostRecorder>[0]['add']>[0]

function banc(totalDeAppel?: (id: string) => never): {
  recorder: ChatTurnCostRecorder
  envois: Envoi[]
} {
  const envois: Envoi[] = []
  const recorder = new ChatTurnCostRecorder({
    add: (e: Envoi) => void envois.push(e),
    ...(totalDeAppel ? { totalDeAppel } : {})
  } as never)
  return { recorder, envois }
}
const usage = (n: number, champs: object = {}): never =>
  ({
    inputTokens: n,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    ...champs
  }) as never

describe('ChatTurnCostRecorder : seul l’écart depuis le dernier cumul part au journal', () => {
  it('un écart nul n’écrit ni cache ni montant ; un seul token de plus suffit', () => {
    const { recorder, envois } = banc()
    const id = { provider: 'claude' }
    expect(recorder.record(usage(5), id)).toBe(true)
    expect(envois[0]).toEqual({
      provider: 'claude',
      role: 'supervisor',
      inputTokens: 5,
      outputTokens: 0
    })
    expect(recorder.record(usage(5), id)).toBe(false)
    expect(
      recorder.record(usage(5, { cacheReadTokens: 1, cacheCreationTokens: 1, costUsd: 0.5 }), id)
    ).toBe(true)
    expect(envois[1]).toMatchObject({
      inputTokens: 0,
      cacheReadTokens: 1,
      cacheCreationTokens: 1,
      costUsd: 0.5
    })
    expect(envois).toHaveLength(2)
  })

  it('un cumul qui recule dans un compteur n’y retire rien', () => {
    const { recorder, envois } = banc()
    recorder.record(usage(5), { provider: 'claude' })
    recorder.record(usage(2, { outputTokens: 3 }), { provider: 'claude' })
    expect(envois[1]).toMatchObject({ inputTokens: 0, outputTokens: 3 })
  })

  it('l’appel en cours et un appel repris ont chacun leur cumul ; le total déjà écrit prime', () => {
    const { recorder, envois } = banc()
    recorder.record(usage(5), { provider: 'claude' })
    recorder.record(usage(5), {
      provider: 'claude',
      appelId: 'a',
      model: 'm',
      conversationId: 'c',
      turnId: 't'
    })
    expect(envois[1]).toMatchObject({
      inputTokens: 5,
      appelId: 'a',
      model: 'm',
      conversationId: 'c',
      turnId: 't'
    })
    const dejaEcrit = banc(() => usage(4, { costUsd: 0 }))
    dejaEcrit.recorder.record(usage(5), { provider: 'claude', appelId: 'a' })
    expect(dejaEcrit.envois[0].inputTokens).toBe(1)
  })
})
