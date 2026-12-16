import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * LES RESETS OFFERTS SUIVENT LE COMPTE DU FIL (2026-12-16 : « quand je change de compte aussi ca doit
 * affecter partout »). La pop-up de quota montrait les chiffres du compte du fil et les resets du
 * compte de l'application. Consommer un reset est irréversible : un compte inconnu se refuse, il ne
 * se rabat jamais sur le compte actif.
 */
type Canal = (event: unknown, ...args: unknown[]) => Promise<unknown>
const canaux = vi.hoisted(() => new Map<string, Canal>())
const resets = vi.hoisted(() => ({ lire: vi.fn(), consommer: vi.fn() }))
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, canal: Canal) => canaux.set(nom, canal) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))
vi.mock('../providers/claude-resets', () => ({
  readClaudeResets: resets.lire,
  claimClaudeReset: resets.consommer
}))

const { registerModelsIpc } = await import('./models')

describe('resets offerts — compte du fil', () => {
  beforeEach(() => {
    canaux.clear()
    resets.lire.mockReset().mockResolvedValue({ status: 'available', eligible: true, grants: [] })
    resets.consommer.mockReset().mockResolvedValue({ result: 'not_limited' })
    registerModelsIpc({
      isolatedTestInstance: false,
      compteClaude: (id: string) =>
        id === 'compte-2' ? { configDir: 'C:/comptes/compte-2' } : undefined
    } as unknown as Parameters<typeof registerModelsIpc>[0])
  })
  const appeler = (nom: string, ...args: unknown[]): Promise<unknown> =>
    (canaux.get(nom) as Canal)({}, ...args)

  it('fil au compte choisi : lecture et consommation visent CE compte', async () => {
    const compte = { configDir: 'C:/comptes/compte-2' }
    await appeler('os:claude:resets', 'compte-2')
    expect(resets.lire).toHaveBeenCalledWith({ compte })
    await appeler('os:claude:resets:claim', 'offert', 'compte-2')
    expect(resets.consommer).toHaveBeenCalledWith('offert', { compte })
  })

  it('fil sans compte choisi : le compte de l’application, comme avant', async () => {
    await appeler('os:claude:resets', undefined)
    expect(resets.lire).toHaveBeenCalledWith()
    await appeler('os:claude:resets:claim', 'offert', undefined)
    expect(resets.consommer).toHaveBeenCalledWith('offert', {})
  })

  it('compte retiré : rien n’est lu ni consommé ailleurs', async () => {
    expect(await appeler('os:claude:resets', 'parti')).toMatchObject({ status: 'unavailable' })
    expect(await appeler('os:claude:resets:claim', 'offert', 'parti')).toMatchObject({
      result: 'unavailable'
    })
    expect(resets.lire).not.toHaveBeenCalled()
    expect(resets.consommer).not.toHaveBeenCalled()
  })
})
