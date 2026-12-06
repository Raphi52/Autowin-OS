import { afterEach, describe, expect, it } from 'vitest'
import {
  configureTemoinQuotaAgyMesure,
  getModelQuotaSnapshot,
  invalidateModelQuotaCache,
  parseAgyUsageJson,
  resetQuotasParCompteForTests
} from './model-quotas'

const SORTIE_REELLE_AGY_USAGE = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              window: 'weekly',
              remaining_fraction: 0.985,
              reset_time: '2026-12-12T10:03:38Z'
            },
            {
              id: 'gemini-5h',
              window: '5h',
              remaining_fraction: 0.94,
              reset_time: '2026-12-05T15:03:38Z'
            }
          ]
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              window: 'weekly',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z'
            }
          ]
        }
      ]
    }
  }
})

afterEach(() => {
  invalidateModelQuotaCache()
  resetQuotasParCompteForTests()
})

describe('quotas Google (agy usage --json)', () => {
  it('extrait les fenêtres 5 h et 7 j du groupe Gemini dans l’ordre canonique', () => {
    const fenetres = parseAgyUsageJson(SORTIE_REELLE_AGY_USAGE)
    expect(fenetres).toEqual([
      {
        id: 'five-hour',
        label: '5 h',
        usedPercent: 6,
        remainingPercent: 94,
        resetsAt: '2026-12-05T15:03:38.000Z'
      },
      {
        id: 'seven-day',
        label: '7 j',
        usedPercent: 1.5,
        remainingPercent: 98.5,
        resetsAt: '2026-12-12T10:03:38.000Z'
      }
    ])
  })

  it('alimente le snapshot de quotas pour les modèles agy', async () => {
    const snap = await getModelQuotaSnapshot(
      [
        {
          id: 'agy/gemini-4-hydrogen',
          provider: 'agy',
          model: 'gemini-4-hydrogen',
          label: 'Gemini 4 Hydrogen',
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultReasoningEffort: 'high',
          dynamicallyLoaded: true
        }
      ],
      {
        force: true,
        now: Date.UTC(2026, 11, 5, 10, 0, 0),
        home: 'Z:\\inexistant',
        agyUsageFn: async () => SORTIE_REELLE_AGY_USAGE
      }
    )
    const gemini = snap.models.find((m) => m.provider === 'agy')!
    expect(gemini.status).toBe('available')
    expect(gemini.windows.map((w) => [w.id, w.remainingPercent])).toEqual([
      ['five-hour', 94],
      ['seven-day', 98.5]
    ])
  })

  it('notifie le témoin de levée du mur de quota lorsque agy mesure des fenêtres valides', async () => {
    const recues: Array<{ nb: number; mesureLe: number }> = []
    configureTemoinQuotaAgyMesure((fenetres, mesureLe) => {
      recues.push({ nb: fenetres.length, mesureLe })
    })
    const now = Date.UTC(2026, 11, 5, 10, 0, 0)
    await getModelQuotaSnapshot(
      [
        {
          id: 'agy/gemini-4-hydrogen',
          provider: 'agy',
          model: 'gemini-4-hydrogen',
          label: 'Gemini 4 Hydrogen',
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'high',
          dynamicallyLoaded: true
        }
      ],
      { force: true, now, home: 'Z:\\inexistant', agyUsageFn: async () => SORTIE_REELLE_AGY_USAGE }
    )
    expect(recues).toEqual([{ nb: 2, mesureLe: now }])
  })
})
