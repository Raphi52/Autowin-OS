import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Empreintes from './worktree-manager-empreintes'

/**
 * L'empreinte d'un processus dit si un numéro désigne toujours le même programme. Des défauts introduits exprès
 * (`scripts/defauts-injectes.mjs`) passaient aux bornes de la mémoire courte et au départ du sondage de fond.
 */

const sondes = vi.hoisted(() => ({ fond: vi.fn(), bloquante: vi.fn(), systeme: 'win32' }))
vi.mock('../gel/execution-hors-fil', () => ({ execFileHorsFil: sondes.fond }))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFileSync: sondes.bloquante
}))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  platform: () => sondes.systeme
}))

const PID = 424_242
/** La durée de la mémoire courte : juste avant, l'empreinte sert encore ; à cet instant, elle est relue. */
const MEMOIRE_MS = 5_000
const DEPART = 1_000_000

let module: typeof Empreintes
beforeEach(async () => {
  // Un module neuf par cas : l'autorisation de bloquer et les sondages en vol y restent, sinon.
  vi.resetModules()
  sondes.systeme = 'win32'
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

describe('lire la réponse du système — une ligne abîmée ne donne jamais d’empreinte', () => {
  const [A, B, C] = [PID, PID + 1, PID + 2]
  /** Un numéro que personne n'a demandé, une ligne sans numéro, une ligne vide : rien n'en sort. */
  const reponse = (sep: string): string =>
    [
      '',
      `${A}${sep}lundi${sep}a.exe`,
      `${sep}orpheline`,
      `x${sep}y`,
      `9${sep}z`,
      `${B}${sep}`
    ].join('\r\n')
  const connues = (): unknown[] => [A, B, C].map((pid) => module.empreinteConnue(pid))
  const rendu = async (): Promise<void> => {
    await new Promise((fin) => setImmediate(fin))
  }

  it.each([
    ['win32', '|', 'lundi|a.exe', 'powershell.exe'],
    ['darwin', ' ', 'lundi a.exe', 'ps']
  ])('en fond, sous %s', async (os, sep, attendue, commande) => {
    systeme()
    sondes.systeme = os
    sondes.fond.mockResolvedValue({ stdout: reponse(sep), stderr: '' })
    module.prechargerEmpreintesProcessus([A, B, C])
    // Une seconde demande pendant la première ne relance rien.
    module.prechargerEmpreintesProcessus([A, B, C])
    await rendu()
    expect(connues()).toEqual([attendue, null, null])
    expect(sondes.fond).toHaveBeenCalledTimes(1)
    expect(sondes.fond.mock.calls[0]![0]).toBe(commande)
    // Une fois lue puis expirée, elle se relit : le sondage n'est plus « en vol ».
    module.empreinteConnue(A, () => Date.now() + 2 * MEMOIRE_MS)
    expect(sondes.fond).toHaveBeenCalledTimes(2)
  })

  it('une sonde en échec garde ce qu’elle a lu ; un lancement impossible libère les numéros', async () => {
    systeme()
    sondes.fond.mockRejectedValueOnce(Object.assign(new Error('délai'), { stdout: `${A}|lue` }))
    module.prechargerEmpreintesProcessus([A])
    await rendu()
    expect(module.empreinteConnue(A)).toBe('lue')
    module.oublierEmpreintesProcessus()
    sondes.fond.mockImplementationOnce(() => {
      throw new Error('lancement impossible')
    })
    module.prechargerEmpreintesProcessus([A])
    expect(sondes.fond).toHaveBeenCalledTimes(2)
    expect(module.empreinteConnue(A)).toBeNull()
    expect(sondes.fond).toHaveBeenCalledTimes(2)
    module.empreinteConnue(A, () => Date.now() + 2 * MEMOIRE_MS)
    expect(sondes.fond).toHaveBeenCalledTimes(3)
  })

  it('en bloquant : un seul programme pour tous, ou un par numéro hors de Windows', () => {
    systeme()
    module.autoriserSondageBloquant()
    sondes.bloquante.mockReturnValue(reponse('|'))
    module.prechargerEmpreintesProcessus([A, B, C])
    expect(connues()).toEqual(['lundi|a.exe', null, null])
    expect(sondes.bloquante).toHaveBeenCalledTimes(1)
    module.oublierEmpreintesProcessus()
    sondes.systeme = 'darwin'
    sondes.bloquante.mockClear().mockReturnValue(' lundi a \n')
    module.prechargerEmpreintesProcessus([A, B])
    expect([A, B].map((pid) => module.empreinteConnue(pid))).toEqual(['lundi a', 'lundi a'])
    expect(sondes.bloquante.mock.calls.map(([commande]) => commande)).toEqual(['ps', 'ps'])
  })

  it('en bloquant, un numéro seul : la bonne commande ; une sonde qui tombe vaut « non lue »', () => {
    systeme()
    module.autoriserSondageBloquant()
    sondes.bloquante.mockReturnValue('lundi|a\n')
    expect(module.empreinteConnue(A)).toBe('lundi|a')
    expect(sondes.bloquante.mock.calls[0]![0]).toBe('powershell.exe')
    module.oublierEmpreintesProcessus()
    sondes.bloquante.mockImplementation(() => {
      throw new Error('délai')
    })
    expect(module.empreinteConnue(A)).toBeNull()
  })
})
