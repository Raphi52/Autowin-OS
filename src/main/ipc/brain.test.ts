import { beforeEach, describe, expect, it, vi } from 'vitest'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const gestes = vi.hoisted(() => [] as string[])
vi.mock('electron', () => ({
  ipcMain: { handle: (canal: string, fn: (...args: unknown[]) => unknown) => canaux.set(canal, fn) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))
vi.mock('../brain/brain-paths', async (original) => ({
  ...(await original<typeof import('../brain/brain-paths')>()),
  teamWorkspaces: () => ['equipe']
}))
vi.mock('../brain/brain-inbox', async (original) => ({
  ...(await original<typeof import('../brain/brain-inbox')>()),
  assertBrainVaultRoot: (racine: string) => racine,
  promoteInboxCandidate: () => void gestes.push('promotion'),
  rejectInboxCandidate: () => void gestes.push('rejet')
}))
vi.mock('../brain/brain-retrieval', async (original) => ({
  ...(await original<typeof import('../brain/brain-retrieval')>()),
  retrieveBrainContext: async () => {
    gestes.push('recherche globale')
    return { context: '', status: 'empty' }
  }
}))
vi.mock('../activity/brain-trace-spool', () => ({
  appendBrainTrace: () => undefined,
  readBrainTraces: () => []
}))

import { BrainSearchCoordinator } from '../viz/brain-search-coordinator'
import { registerBrainIpc } from './brain'

/** Un worker qui note chaque demande et son délai ; `refuse` nomme la demande qui échoue. */
const worker = (nom: string, refuse?: string): object => ({
  requestWithTimeout: async (delaiMs: number, demande: string, ...args: unknown[]) => {
    gestes.push(`${nom}: ${demande}`)
    expect(delaiMs).toBeGreaterThan(0)
    expect(delaiMs).toBeLessThanOrEqual(5_000)
    if (demande === refuse) throw new Error('hors périmètre')
    return demande === 'authorizeVault' ? args[0] : []
  }
})

function brancher(refuse?: string): void {
  registerBrainIpc({
    os: { executionWorkspace: process.cwd() },
    bus: {},
    brainWorker: worker('graphe'),
    brainSearchWorker: worker('recherche', refuse),
    brainInboxWorker: worker('réception'),
    brainSearchCoordinator: new BrainSearchCoordinator(),
    curationRecoveryReady: Promise.resolve(),
    // Rendue plus tard : un appelant qui n'attend pas rendrait la main avant « remise à zéro ».
    invalidateBrainRuntime: async () => {
      await new Promise((suite) => setImmediate(suite))
      gestes.push('remise à zéro')
    }
  } as never)
}
const appeler = async (canal: string, ...args: unknown[]): Promise<unknown> =>
  canaux.get(canal)!({}, ...args)

describe('canaux du Brain', () => {
  beforeEach(() => {
    gestes.length = 0
    brancher()
  })

  it.each([
    ['os:promoteInbox', ['promotion', 'remise à zéro']],
    ['os:rejectInbox', ['rejet', 'remise à zéro']],
    ['os:refreshBrain', ['remise à zéro']]
  ])('%s vide les mémoires du Brain avant de rendre la main', async (canal, attendus) => {
    await appeler(canal, 'D:/brain', 'note.md')
    expect(gestes).toEqual(attendus)
  })

  it('la boîte de réception est lue par son worker, avec un délai', async () => {
    await expect(appeler('os:listInbox', 'D:/brain')).resolves.toEqual([])
    expect(gestes).toEqual(['réception: listInbox'])
  })

  it('une recherche autorise le dossier AVANT de lire quoi que ce soit', async () => {
    await appeler('os:searchBrain', 'D:/brain', 'comment publier un travail vérifié')
    expect(gestes[0]).toBe('recherche: authorizeVault')
    expect(gestes.slice(1).sort()).toEqual(['recherche globale', 'recherche: searchBrain'])
  })

  it('un dossier refusé ne lance ni recherche locale ni recherche globale', async () => {
    brancher('authorizeVault')
    await expect(
      appeler('os:searchBrain', 'D:/ailleurs', 'comment publier un travail vérifié')
    ).rejects.toThrow('hors périmètre')
    expect(gestes).toEqual(['recherche: authorizeVault'])
  })
})
