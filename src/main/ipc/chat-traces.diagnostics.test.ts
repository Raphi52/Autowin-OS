import { describe, expect, it, vi } from 'vitest'
import { DiagnosticCapabilities } from '../activity/diagnostic-capability'

/** L'accès aux traces se donne sans fenêtre de confirmation, mais à la seule fenêtre d'Autowin. */
const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => canaux.set(nom, f) }
}))
vi.mock('./ipc-senders', () => ({
  assertTrustedRendererSender: (event: { fiable: boolean }) => {
    if (!event.fiable) throw new Error('expéditeur refusé')
  }
}))

const { registerTracesIpc } = await import('./chat-traces')

describe('accès aux diagnostics', () => {
  it('se donne à la fenêtre qui le demande, et à elle seule', () => {
    registerTracesIpc({
      bus: {},
      os: {},
      diagnosticCapabilities: new DiagnosticCapabilities(),
      headlessTestInstance: false
    } as never)
    const autoriser = canaux.get('os:authorizeDiagnostics')!
    const lire = canaux.get('os:promptTracesGlobal')!
    const fenetre = { fiable: true, sender: { id: 1 } }

    expect(() => autoriser({ fiable: false, sender: { id: 1 } })).toThrow('expéditeur refusé')
    expect(() => lire({ fiable: true, sender: { id: 2 } }, autoriser(fenetre))).toThrow('denied')
    expect(Array.isArray(lire(fenetre, autoriser(fenetre)))).toBe(true)
  })
})
