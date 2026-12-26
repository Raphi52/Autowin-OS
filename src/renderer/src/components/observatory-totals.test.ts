import { describe, expect, it } from 'vitest'
import type { HarnessTimelineEvent } from './harness-timeline-model'
import { computeObservatoryTotals, formatObservatoryDuration } from './observatory-totals'

const evenement = (kind: HarnessTimelineEvent['kind'], status: string): HarnessTimelineEvent => ({
  id: `${kind}-${status}`,
  sequence: 1,
  kind,
  status,
  actor: 'Agent',
  label: '',
  content: '',
  detail: '',
  payloads: []
})

describe('computeObservatoryTotals', () => {
  it('somme tokens, coût, durée et compte les événements en échec', () => {
    const totals = computeObservatoryTotals(
      [
        {
          usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 100, costUsd: 0.5 },
          durationMs: 1200
        },
        { usage: { inputTokens: 5, outputTokens: 7 }, durationMs: 800 },
        { durationMs: 0 }
      ],
      [
        evenement('tool-call', 'failed'),
        evenement('gate', 'cancelled'),
        evenement('message', 'completed')
      ]
    )
    expect(totals).toEqual({
      calls: 3,
      input: 15,
      output: 10,
      cache: 100,
      cost: 0.5,
      durationMs: 2000,
      errors: 2
    })
  })

  it('rend des totaux nuls sans appel', () => {
    expect(computeObservatoryTotals([], []).durationMs).toBe(0)
  })

  it('formate la durée sans jamais inventer un zéro', () => {
    expect(formatObservatoryDuration(0)).toBe('')
    expect(formatObservatoryDuration(450)).toBe('450 ms')
    expect(formatObservatoryDuration(1234)).toBe('1,2 s')
    expect(formatObservatoryDuration(184000)).toBe('3 min 04 s')
  })

  it('passe aux heures, et un arrondi ne donne jamais 60', () => {
    expect(formatObservatoryDuration(25_391_000)).toBe('7 h 03 min')
    expect(formatObservatoryDuration(59_960)).toBe('1 min 00 s')
    expect(formatObservatoryDuration(119_600)).toBe('2 min 00 s')
    expect(formatObservatoryDuration(3_599_900)).toBe('1 h 00 min')
  })
})
