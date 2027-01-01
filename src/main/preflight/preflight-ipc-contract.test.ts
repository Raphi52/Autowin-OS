import { beforeEach, describe, expect, it, vi } from 'vitest'

const etat = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => unknown>(),
  diagnostiquer: vi.fn(async () => ({ ok: true })),
  dernier: vi.fn(() => ({ ok: true })),
  garde: vi.fn()
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (canal: string, geste: (...args: unknown[]) => unknown) => etat.canaux.set(canal, geste)
  },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./preflight-probes', () => ({
  runAppPreflight: etat.diagnostiquer,
  getLastAppPreflightResult: etat.dernier,
  appPreflightProbes: vi.fn()
}))
vi.mock('./preflight-repair', () => ({ repairPreflightCheck: vi.fn() }))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: etat.garde }))

import { registerPreflightIpc } from '../ipc/preflight'

const EVENEMENT = { senderFrame: { url: 'https://ailleurs.example' } }

describe('preflight IPC trust contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    etat.garde.mockReset()
    registerPreflightIpc({ preflightProviderOptions: () => ({ standbyProviders: [] }) })
  })

  it.each([
    ['preflight:recheck', etat.diagnostiquer],
    ['preflight:current', etat.dernier]
  ])('%s : un expéditeur refusé n’atteint jamais la dépendance', async (canal, dependance) => {
    const jouer = async (): Promise<unknown> => etat.canaux.get(canal)!(EVENEMENT)
    etat.garde.mockImplementationOnce(() => {
      throw new Error('origine refusée')
    })
    await expect(jouer()).rejects.toThrow('origine refusée')
    expect(etat.garde).toHaveBeenCalledWith(EVENEMENT, 'Preflight')
    expect(dependance).not.toHaveBeenCalled()

    // Jumeau accepté : l'expéditeur reconnu reçoit le résultat.
    expect(await jouer()).toEqual({ ok: true })
    expect(dependance).toHaveBeenCalledTimes(1)
  })
})
