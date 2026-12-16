import { afterEach, describe, expect, it, vi } from 'vitest'
import { DELAIS_REPRISE, ESSAIS_MAX } from './delai-de-reprise'
import {
  manifesteDuSuivi,
  reprisesEpuisees,
  suiviRecupere,
  SuiviDesRuns,
  type RunSuivi
} from './run-worktree-suivi'

const BASE = '1'.repeat(40)
const run = (de: Partial<RunSuivi> = {}): RunSuivi => ({
  runId: 'r',
  agentName: 'Builder',
  isMutation: true,
  startedAtMs: 10,
  state: 'working',
  files: [],
  worktreePath: '/wt/r',
  baseBranch: 'main',
  baseSha: BASE,
  ...de
})
const entree = { verdict: 'green', publication: 'pending', retryCount: 0, maintenant: 99 } as const

describe('le manifeste d’un run', () => {
  it('tait ce que le suivi ignore, et garde zéro et faux, qui sont des réponses', () => {
    const record = manifesteDuSuivi(
      run({
        task: '',
        causalWatchPaths: [],
        excludedDirtyFiles: [],
        excludedDirtyFileCount: 0,
        excludedDirtyFilesTruncated: false,
        worktreeAvailable: false,
        causalPublicationDeliveredAtMs: 0
      }),
      undefined,
      entree
    )
    expect(Object.keys(record)).not.toEqual(
      expect.arrayContaining(['task', 'causalWatchPaths', 'excludedDirtyFiles', 'sourceSha'])
    )
    expect(record).toMatchObject({
      excludedDirtyFileCount: 0,
      excludedDirtyFilesTruncated: false,
      worktreeAvailable: false,
      causalPublicationDeliveredAtMs: 0,
      files: [],
      createdAtMs: 10,
      updatedAtMs: 99
    })
  })

  it('un champ perdu par le suivi garde sa dernière valeur ; une fin de conflit, elle, s’efface', () => {
    const avant = manifesteDuSuivi(
      run({ sourceSha: BASE, conflictFile: 'a.ts', conflictBaseSha: BASE }),
      undefined,
      entree
    )
    const apres = manifesteDuSuivi(run({ baseSha: undefined, startedAtMs: 50 }), avant, entree)
    expect(apres).toMatchObject({ baseSha: BASE, sourceSha: BASE, createdAtMs: 10 })
    expect(apres.conflictFile).toBeUndefined()
    expect(apres.conflictBaseSha).toBeUndefined()
  })

  it('aller-retour : un run relu depuis son manifeste retrouve ce qu’il avait écrit', () => {
    const tracked = run({ task: 'Corriger', conversationId: 'conv-1', publishedSha: BASE })
    const record = manifesteDuSuivi(tracked, undefined, entree)
    const relu = suiviRecupere('r', record, { maintenant: 0, files: [] })
    expect(relu).toMatchObject({ ...tracked, recovered: true, publication: 'pending' })
  })

  it('un budget n’est dépensé que si le manifeste le dit ET que le compte y est', () => {
    const record = manifesteDuSuivi(run({ attentionReason: 'retry-exhausted' }), undefined, {
      ...entree,
      retryCount: ESSAIS_MAX
    })
    expect(reprisesEpuisees(record)).toBe(true)
    expect(reprisesEpuisees({ ...record, retryCount: ESSAIS_MAX - 1 })).toBe(false)
    expect(reprisesEpuisees({ ...record, attentionReason: 'base-in-progress' })).toBe(false)
    expect(reprisesEpuisees(undefined)).toBe(false)
  })
})

describe('la minuterie de reprise', () => {
  afterEach(() => vi.useRealTimers())

  it('suit le run le MOINS avancé, une seule fois, et se tait quand rien n’attend', () => {
    vi.useFakeTimers()
    const reprendreLesAttentes = vi.fn()
    const suivi = new SuiviDesRuns({
      manager: {} as never,
      now: () => 1,
      emit: () => undefined,
      reprendreLesAttentes
    })
    suivi.scheduleRecoveryRetry()
    expect(vi.getTimerCount()).toBe(0)

    suivi.waitingForRetry.add('patient').add('frais')
    suivi.retryCounts.set('patient', ESSAIS_MAX - 1)
    suivi.scheduleRecoveryRetry()
    suivi.scheduleRecoveryRetry()
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(DELAIS_REPRISE[0] - 1)
    expect(reprendreLesAttentes).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(reprendreLesAttentes).toHaveBeenCalledOnce()
  })
})
