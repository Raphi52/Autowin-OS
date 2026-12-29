import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { synchrone, horsFil } = vi.hoisted(() => ({
  synchrone: vi.fn(() => ({ status: 0 })),
  horsFil: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawnSync: synchrone,
  execFileSync: synchrone
}))
vi.mock('../gel/execution-hors-fil', () => ({ execFileHorsFil: horsFil }))

import {
  assertArgvWithinLimit,
  createStreamWatchdog,
  killEscalate,
  resolveProviderTimeoutMs,
  withHardDeadline,
  withIdleDeadline
} from './watchdog'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('withHardDeadline', () => {
  it('résout normalement si la promesse gagne la course', async () => {
    await expect(withHardDeadline(Promise.resolve('ok'), 1000, 'trop long')).resolves.toBe('ok')
  })

  it('REJETTE une promesse qui ne se règle jamais (le cas « bloqué des jours »)', async () => {
    const never = new Promise<string>(() => {}) // ne se règle jamais
    await expect(withHardDeadline(never, 20, 'watchdog: figé')).rejects.toThrow(/figé/)
  })

  it('appelle onExpire (kill best-effort) au déclenchement', async () => {
    const onExpire = vi.fn()
    const never = new Promise<string>(() => {})
    await expect(withHardDeadline(never, 20, 'stop', onExpire)).rejects.toThrow()
    expect(onExpire).toHaveBeenCalledOnce()
  })

  it('propage un rejet d’origine sans attendre la deadline', async () => {
    await expect(
      withHardDeadline(Promise.reject(new Error('boom')), 1000, 'trop long')
    ).rejects.toThrow('boom')
  })
})

describe('createStreamWatchdog', () => {
  it('ne tue JAMAIS un tour qui progresse, même au-delà de l’ancien cap de 40 minutes', () => {
    // Turn aa90027e-01c1-4d39-9645-7e5d01619323 : deux appels tués à 2 400 018 ms alors
    // que le tour battait toutes les 30 s. Plus aucun plafond de durée ne doit exister.
    vi.useFakeTimers()
    try {
      const onTrip = vi.fn()
      const wd = createStreamWatchdog({
        inactivityMs: REGLAGES_ATTENTES.filetDuFluxMs,
        onTrip
      })

      for (let minute = 0; minute < 180; minute += 1) {
        vi.advanceTimersByTime(60_000)
        wd.beat()
      }

      expect(onTrip).not.toHaveBeenCalled()
      wd.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('déclenche sur INACTIVITÉ quand aucun beat n’arrive', async () => {
    const onTrip = vi.fn()
    const wd = createStreamWatchdog({ inactivityMs: 30, onTrip })
    await wait(60)
    expect(onTrip).toHaveBeenCalledWith('inactivity')
    wd.dispose()
  })

  it('NE déclenche PAS tant que des beats réguliers arrivent (tâche qui progresse)', async () => {
    // Horloge simulée : à 20 ms près, une machine chargée ferait couper un flux régulier.
    vi.useFakeTimers()
    try {
      const onTrip = vi.fn()
      const wd = createStreamWatchdog({ inactivityMs: 40, onTrip })
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(20)
        wd.beat()
      }
      expect(onTrip).not.toHaveBeenCalled()
      wd.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ne déclenche PAS sur la durée écoulée tant que les beats continuent', async () => {
    const onTrip = vi.fn()
    const wd = createStreamWatchdog({ inactivityMs: 1000, onTrip })
    for (let i = 0; i < 5; i++) {
      await wait(15)
      wd.beat()
    }
    expect(onTrip).not.toHaveBeenCalled()
    wd.dispose()
  })

  it('couvert par le surveillant, il laisse passer ; dès que celui-ci se tait, il coupe', () => {
    vi.useFakeTimers()
    try {
      const onTrip = vi.fn()
      let vivant = true
      const wd = createStreamWatchdog({ inactivityMs: 1_000, couvert: () => vivant, onTrip })
      vi.advanceTimersByTime(60_000)
      expect(onTrip).not.toHaveBeenCalled()
      vivant = false
      vi.advanceTimersByTime(1_000)
      expect(onTrip).toHaveBeenCalledOnce()
      wd.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ne déclenche qu’UNE fois et dispose() neutralise', async () => {
    const onTrip = vi.fn()
    const wd = createStreamWatchdog({ inactivityMs: 20, onTrip })
    await wait(45)
    wd.dispose()
    await wait(30)
    expect(onTrip).toHaveBeenCalledTimes(1)
  })
})

describe('resolveProviderTimeoutMs', () => {
  it('fait primer le devis orchestré sur la garde locale du fournisseur', () => {
    expect(resolveProviderTimeoutMs(7_200_000, 2_400_000)).toBe(7_200_000)
  })

  it('conserve la garde locale hors orchestration ou pour une valeur invalide', () => {
    expect(resolveProviderTimeoutMs(undefined, 120_000)).toBe(120_000)
    expect(resolveProviderTimeoutMs(0, 120_000)).toBe(120_000)
  })
})

describe('assertArgvWithinLimit (anti spawn ENAMETOOLONG)', () => {
  it('laisse passer un argv normal', () => {
    expect(() => assertArgvWithinLimit('cli', ['-p', '--model', 'opus'])).not.toThrow()
  })

  it('refuse un argv trop long AVANT le spawn, en nommant le coupable', () => {
    const huge = 'z'.repeat(40_000)
    expect(() => assertArgvWithinLimit('claude CLI', ['-p', huge])).toThrow(
      /claude CLI.*trop longue/s
    )
  })

  it('compte le CUMUL des arguments, pas seulement le plus gros', () => {
    const args = Array.from({ length: 30 }, () => 'x'.repeat(1_000)) // 30 × 1k > budget
    expect(() => assertArgvWithinLimit('cli', args)).toThrow(/trop longue/)
  })
})

describe('withIdleDeadline', () => {
  it('ne coupe PAS tant que des battements arrivent, coupe dès le silence', async () => {
    // fix-ok: cause mesurée — 20 ms réelles en durent plus de 40 sur un poste chargé, et le délai coupait.
    vi.useFakeTimers()
    try {
      let fini: (v: string) => void = () => undefined
      const travail = new Promise<string>((resolve) => {
        fini = resolve
      })
      const { promise, beat } = withIdleDeadline(travail, 40, 'silence coordination')
      const livre = expect(promise).resolves.toBe('livré')
      // 5 × 39 ms : bien au-delà du délai en tout, jamais 40 ms sans battement.
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(39)
        beat()
      }
      fini('livré')
      await livre

      const coupe = vi.fn()
      const jamais = new Promise<string>(() => undefined)
      const mort = withIdleDeadline(jamais, 20, 'silence coordination', coupe)
      const refus = expect(mort.promise).rejects.toThrow('silence coordination')
      await vi.advanceTimersByTimeAsync(19)
      expect(coupe).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(coupe).toHaveBeenCalledOnce()
      await refus
    } finally {
      vi.useRealTimers()
    }
  })
})

/**
 * Arrêter un CLI ne doit jamais tenir le fil principal : un `taskkill` synchrone y a figé la fenêtre
 * 14,75 s d'un bloc (19 gels, 65,6 s en deux jours dans `gels.jsonl`).
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST SI LA CORRECTION EST FAUSSE : un fils Windows encore vivant
 * (`exitCode: null`) après le délai de grâce, seul cas où l'arbre est coupé.
 */
describe('killEscalate sous Windows', () => {
  const plateforme = Object.getOwnPropertyDescriptor(process, 'platform')!

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.defineProperty(process, 'platform', { ...plateforme, value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', plateforme)
    vi.useRealTimers()
  })

  it("coupe l'arbre hors du fil principal, sans aucun appel bloquant", async () => {
    killEscalate({ pid: 4242, exitCode: null, kill: () => true })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(synchrone).not.toHaveBeenCalled()
    expect(horsFil).toHaveBeenCalledTimes(1)
    expect(horsFil).toHaveBeenCalledWith(
      'taskkill',
      ['/PID', '4242', '/T', '/F'],
      expect.objectContaining({ windowsHide: true, timeout: expect.any(Number) })
    )
  })
})
