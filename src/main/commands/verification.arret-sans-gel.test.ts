import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'

/**
 * Couper une commande (Stop ou plafond de durée) ne doit jamais tenir le fil principal : un
 * `taskkill` synchrone y fige la fenêtre le temps que Windows réponde.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CES TESTS SI LA CORRECTION EST FAUSSE : un `taskkill` qui tarde. En
 * synchrone, `spawnSync` est appelé ; oublié trop tôt, l'arbre n'est plus suivi pendant l'attente et
 * survivrait à une fermeture de l'app.
 *
 * Le vrai process est lancé, et le vrai `taskkill` finit par le couper : rien ne reste derrière.
 */
const { synchrone, horsFil, porte } = vi.hoisted(() => ({
  synchrone: vi.fn(),
  horsFil: vi.fn(),
  porte: { ouvrir: () => {}, attente: Promise.resolve() as Promise<void> }
}))
vi.mock('node:child_process', async (original) => {
  const reel = await original<typeof import('node:child_process')>()
  synchrone.mockImplementation(reel.spawnSync as never)
  return { ...reel, spawnSync: synchrone }
})
vi.mock('../gel/execution-hors-fil', async (original) => {
  const reel = await original<typeof import('../gel/execution-hors-fil')>()
  horsFil.mockImplementation((async (...args: Parameters<typeof reel.execFileHorsFil>) => {
    await porte.attente
    return reel.execFileHorsFil(...args)
  }) as never)
  return { ...reel, execFileHorsFil: horsFil }
})

import type { AppCommandBus } from './commands'
import { arbresSuivis } from '../verify/verify-extinction'
import { spawnVerify } from './verification'

const bus = { workspaceDuTour: undefined } as unknown as AppCommandBus
const COMMANDE = ['ping', '-n', '30', '127.0.0.1']

const verifierArretSansGel = async (): Promise<void> => {
  expect(synchrone).not.toHaveBeenCalled()
  const [pid] = arbresSuivis()
  expect(horsFil).toHaveBeenCalledExactlyOnceWith(
    'taskkill',
    ['/PID', String(pid), '/T', '/F'],
    expect.objectContaining({ windowsHide: true, timeout: expect.any(Number) })
  )
  // `taskkill` n'a pas encore répondu : l'arbre reste à la charge de la garde de sortie.
  expect(arbresSuivis()).toHaveLength(1)
  porte.ouvrir()
  await attendreQue(() => arbresSuivis().length === 0)
}

describe.runIf(process.platform === 'win32')('spawnVerify — arrêt sans figer la fenêtre', () => {
  beforeEach(() => {
    synchrone.mockClear()
    horsFil.mockClear()
    porte.attente = new Promise((resolve) => {
      porte.ouvrir = resolve
    })
  })
  afterEach(() => {
    porte.ouvrir()
    vi.unstubAllEnvs()
  })

  it('Stop : rend la main sans attendre la fin de taskkill', async () => {
    const stop = new AbortController()
    setTimeout(() => stop.abort('user'), 300)
    const issue = await spawnVerify(bus, COMMANDE, process.cwd(), 'ping', undefined, stop.signal)
    expect(issue.output).toContain('arret demande')
    await verifierArretSansGel()
  }, 20_000)

  it('plafond de durée : rend la main sans attendre la fin de taskkill', async () => {
    vi.stubEnv('AUTOWIN_VERIFY_TIMEOUT_MS', '300')
    const issue = await spawnVerify(bus, COMMANDE, process.cwd(), 'ping')
    expect(issue).toMatchObject({ ok: false, exitCode: null })
    await verifierArretSansGel()
  }, 20_000)
})
