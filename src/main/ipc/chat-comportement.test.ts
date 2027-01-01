import { beforeEach, describe, expect, it, vi } from 'vitest'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const readBrainTraces = vi.hoisted(() => vi.fn(() => ['trace']))
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  ipcMain: { handle: (canal: string, fn: (...args: unknown[]) => unknown) => canaux.set(canal, fn) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))
vi.mock('../activity/brain-trace-spool', () => ({ readBrainTraces }))

import { registerComportementIpc } from './chat-comportement'

describe('os:brainTraces — les traces du Brain d’UN fil', () => {
  beforeEach(() => {
    readBrainTraces.mockClear()
    registerComportementIpc({} as never)
  })

  it('ne lit que le fil demandé', () => {
    expect(canaux.get('os:brainTraces')!({}, 'conv-1')).toEqual(['trace'])
    expect(readBrainTraces.mock.calls).toEqual([['conv-1']])
  })

  it.each([undefined, null, 42])('sans fil valable (%s), rien n’est lu', (fil) => {
    // Lue sans fil, la fonction rend les traces de TOUS les fils.
    expect(() => canaux.get('os:brainTraces')!({}, fil)).toThrow(/conversationId/)
    expect(readBrainTraces).not.toHaveBeenCalled()
  })
})
