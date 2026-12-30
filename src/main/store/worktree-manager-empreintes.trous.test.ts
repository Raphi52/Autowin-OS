import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Empreintes from './worktree-manager-empreintes'

/**
 * L'empreinte d'un processus dit si un numéro désigne toujours le même programme. Des défauts introduits exprès
 * (`scripts/defauts-injectes.mjs`) passaient aux bornes de la mémoire courte et au départ du sondage de fond.
 */

const sondes = vi.hoisted(() => ({ fond: vi.fn(), bloquante: vi.fn() }))
vi.mock('../gel/execution-hors-fil', () => ({ execFileHorsFil: sondes.fond }))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFileSync: sondes.bloquante
}))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  platform: () => 'win32'
}))

const PID = 424_242
/** La durée de la mémoire courte : juste avant, l'empreinte sert encore ; à cet instant, elle est relue. */
const MEMOIRE_MS = 5_000
const DEPART = 1_000_000

let module: typeof Empreintes
beforeEach(async () => {
  // Un module neuf par cas : l'autorisation de bloquer et les sondages en vol y restent, sinon.
  vi.resetModules()
  sondes.fond.mockReset().mockResolvedValue({ stdout: '', stderr: '' })
  sondes.bloquante.mockReset().mockReturnValue('')
  module = await import('./worktree-manager-empreintes')
})
afterEach(() => vi.restoreAllMocks())

/** `undefined` : le processus vit ; sinon le code que le système rend. */
const systeme = (code?: string): void => {
  vi.spyOn(process, 'kill').mockImplementation(() => {
    if (code) throw Object.assign(new Error(code), { code })
    return true
  })
}

describe('empreinte d’un processus — un numéro disparu ne garde jamais son ancienne empreinte', () => {
  const memoriser = (): void => {
    systeme()
    module.prechargerEmpreintesProcessus([PID], () => new Map([[PID, 'ancienne']]))
    expect(module.empreinteConnue(PID)).toBe('ancienne')
  }
  const relue = (): string | null | undefined => {
    systeme()
    return module.defaultProcessIdentity(PID, () => 'nouvelle')
  }

  it.each([
    ['empreinteConnue', () => module.empreinteConnue(PID)],
    ['defaultProcessIdentity', () => module.defaultProcessIdentity(PID, () => 'jamais lue')]
  ])('%s : absent = undefined, interdit = null, et la mémoire est purgée', (_nom, lire) => {
    memoriser()
    systeme('ESRCH')
    expect(lire()).toBeUndefined()
    expect(relue()).toBe('nouvelle')
    module.oublierEmpreintesProcessus()
    memoriser()
    systeme('EPERM')
    expect(lire()).toBeNull()
    expect(relue()).toBe('nouvelle')
  })

  it('le préchargement purge un absent sans le sonder, et sonde un processus interdit', () => {
    memoriser()
    systeme('ESRCH')
    const sonde = vi.fn(() => new Map<number, string | null>())
    module.prechargerEmpreintesProcessus([PID, 0, -1, 1.5], sonde)
    expect(sonde).not.toHaveBeenCalled()
    expect(relue()).toBe('nouvelle')
    module.oublierEmpreintesProcessus()
    systeme('EPERM')
    module.prechargerEmpreintesProcessus([PID, PID], sonde)
    expect(sonde).toHaveBeenCalledExactlyOnceWith([PID])
  })
})

describe('la mémoire courte sert jusqu’à sa borne, jamais au-delà', () => {
  const memoriser = (): void => {
    systeme()
    module.prechargerEmpreintesProcessus(
      [PID],
      () => new Map([[PID, 'ancienne']]),
      () => DEPART
    )
  }

  it.each<[string, (instant: number) => string | null | undefined]>([
    [
      'defaultProcessIdentity',
      (instant) =>
        module.defaultProcessIdentity(
          PID,
          () => 'relue',
          () => instant
        )
    ],
    [
      'prechargerEmpreintesProcessus',
      (instant) => {
        const sonde = (): Map<number, string | null> => new Map([[PID, 'relue']])
        module.prechargerEmpreintesProcessus([PID], sonde, () => instant)
        return module.empreinteConnue(PID, () => instant)
      }
    ]
  ])('%s relit le système à l’instant où la mémoire expire', (_nom, lire) => {
    memoriser()
    expect(lire(DEPART + MEMOIRE_MS - 1)).toBe('ancienne')
    expect(lire(DEPART + MEMOIRE_MS)).toBe('relue')
  })

  it('empreinteConnue ne rend plus une empreinte expirée : elle est inconnue et se relit en fond', () => {
    memoriser()
    expect(module.empreinteConnue(PID, () => DEPART + MEMOIRE_MS - 1)).toBe('ancienne')
    expect(sondes.fond).not.toHaveBeenCalled()
    expect(module.empreinteConnue(PID, () => DEPART + MEMOIRE_MS)).toBeNull()
    expect(sondes.fond).toHaveBeenCalledOnce()
  })

  it('l’empreinte lue par une sonde est gardée, échec compris', () => {
    systeme()
    for (const lue of ['lue', null]) {
      module.oublierEmpreintesProcessus()
      const sonde = vi.fn(() => lue)
      expect(module.defaultProcessIdentity(PID, sonde, () => DEPART)).toBe(lue)
      expect(module.defaultProcessIdentity(PID, sonde, () => DEPART + 1)).toBe(lue)
      expect(sonde).toHaveBeenCalledOnce()
    }
  })
})

describe('qui sonde, et comment', () => {
  it('un numéro qui ne désigne pas un processus n’est jamais sondé, même quand le système répond', () => {
    systeme()
    const sonde = vi.fn(() => new Map<number, string | null>())
    module.prechargerEmpreintesProcessus([0, -1, 1.5, PID], sonde)
    expect(sonde).toHaveBeenCalledExactlyOnceWith([PID])
  })

  it.each<[string, () => unknown]>([
    ['prechargerEmpreintesProcessus', () => module.prechargerEmpreintesProcessus([PID])],
    ['empreinteConnue', () => module.empreinteConnue(PID)],
    ['defaultProcessIdentity', () => module.defaultProcessIdentity(PID)]
  ])(
    '%s, sur le fil principal, lit en fond et sert la réponse au passage suivant',
    async (_nom, lire) => {
      systeme()
      sondes.fond.mockResolvedValue({ stdout: `${PID}|638|C:\\outil.exe\r\n`, stderr: '' })
      expect(lire() ?? null).toBeNull()
      expect(sondes.fond).toHaveBeenCalledOnce()
      expect(sondes.fond.mock.calls[0][1].join(' ')).toContain(String(PID))
      await sondes.fond.mock.results[0].value
      await Promise.resolve()
      expect(module.empreinteConnue(PID)).toBe('638|C:\\outil.exe')
      expect(sondes.bloquante).not.toHaveBeenCalled()
    }
  )

  it('là où bloquer est permis, empreinteConnue rend l’empreinte tout de suite', () => {
    systeme()
    sondes.bloquante.mockReturnValue('638|C:\\outil.exe\r\n')
    module.autoriserSondageBloquant()
    expect(module.empreinteConnue(PID)).toBe('638|C:\\outil.exe')
    expect(sondes.fond).not.toHaveBeenCalled()
  })
})
