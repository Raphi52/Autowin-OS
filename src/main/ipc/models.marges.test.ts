import { beforeEach, describe, expect, it, vi } from 'vitest'

type Canal = (event: unknown, ...args: unknown[]) => Promise<unknown>
const canaux = vi.hoisted(() => new Map<string, Canal>())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, canal: Canal) => canaux.set(nom, canal) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

const { registerModelsIpc } = await import('./models')

describe('marge des comptes — canal de la fenêtre de quota', () => {
  const etatDesComptes = vi.fn(async (fil?: string) => ({
    comptes: [{ fournisseur: 'claude', compte: 'A' }],
    refus: [],
    relais: fil === 'conv-1' ? { fournisseur: 'claude', compte: 'A' } : undefined
  }))
  const brancher = (isolatedTestInstance: boolean): void =>
    registerModelsIpc({
      isolatedTestInstance,
      os: { registry: { etatDesComptes } }
    } as unknown as Parameters<typeof registerModelsIpc>[0])
  const lire = (fil?: unknown): Promise<unknown> =>
    (canaux.get('os:models:marges') as Canal)({}, fil)

  beforeEach(() => {
    canaux.clear()
    etatDesComptes.mockClear()
  })

  it('lit le relais du fil ouvert ; un fil neuf n’en a pas', async () => {
    brancher(false)
    expect(await lire('conv-1')).toEqual([{ fournisseur: 'claude', compte: 'A', relais: true }])
    expect(await lire()).toEqual([{ fournisseur: 'claude', compte: 'A' }])
  })

  it('refuse un fil qui n’est pas un texte', async () => {
    brancher(false)
    await expect(lire({ id: 'conv-1' })).rejects.toThrow('string attendue')
    expect(etatDesComptes).not.toHaveBeenCalled()
  })

  it('instance de test : des comptes d’exemple, aucun compte réel lu', async () => {
    brancher(true)
    expect(await lire('conv-1')).toHaveLength(4)
    expect(etatDesComptes).not.toHaveBeenCalled()
  })
})
