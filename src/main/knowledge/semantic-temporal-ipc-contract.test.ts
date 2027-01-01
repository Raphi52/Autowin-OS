import { describe, expect, it, vi } from 'vitest'
import { chargerLePont } from '../../preload/pont.test-helpers'

const etat = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => unknown>(),
  garde: vi.fn(),
  projeter: vi.fn(() => 'projection')
}))
vi.mock('electron', () => ({
  app: { getPath: () => 'donnees-de-l-app' },
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => etat.canaux.set(nom, f) }
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: etat.garde }))
vi.mock('../activity/brain-trace-spool', () => ({
  readBrainTraces: (fil: string) => [`brain ${fil}`]
}))
vi.mock('./semantic-temporal-store', () => ({ rebuildSemanticTemporalProjection: etat.projeter }))
vi.mock('../brain/brain-context', async (reel) => ({
  ...(await reel<typeof import('../brain/brain-context')>()),
  sharedBrainRoot: () => 'brain-partage'
}))

import { registerComportementIpc } from '../ipc/chat-comportement'

describe('semantic temporal IPC contract', () => {
  it('expose une projection dérivée gardée sans écrire dans le Brain canonique', async () => {
    registerComportementIpc({
      causalTrace: { readConversationBestEffort: (fil: string) => [`trace ${fil}`] }
    } as never)
    const evenement = {}
    const jouer = (): unknown => etat.canaux.get('os:semanticTimeline')!(evenement, 'conv-1')

    etat.garde.mockImplementationOnce(() => {
      throw new Error('origine refusée')
    })
    expect(jouer).toThrow('origine refusée')
    expect(etat.projeter).not.toHaveBeenCalled()

    expect(jouer()).toBe('projection')
    // La copie dérivée va dans les données de l'app ; le Brain partagé n'est que lu.
    expect(etat.projeter.mock.calls).toEqual([
      [
        { events: ['trace conv-1'], brainTraces: ['brain conv-1'] },
        { base: 'donnees-de-l-app', brainRoot: 'brain-partage' }
      ]
    ])
  })

  it('le preload joue ce canal avec le fil demandé', async () => {
    const { api, appels } = await chargerLePont()
    await api.semanticTimeline('conv-1')
    expect(appels).toEqual([['os:semanticTimeline', 'conv-1']])
  })
})
