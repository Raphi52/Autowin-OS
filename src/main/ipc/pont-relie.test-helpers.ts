import { vi } from 'vitest'

/**
 * L'INTERFACE ET LE PROCESSUS PRINCIPAL RELIÉS POUR DE VRAI : `window.api.x()` traverse le vrai
 * preload et atteint le vrai gestionnaire du canal. Un canal mal nommé d'un côté rejette, comme dans l'app.
 *
 * Usage : `vi.mock('electron', async () => (await import('…/pont-relie.test-helpers')).electronRelie())`.
 */
type Gestionnaire = (evenement: unknown, ...args: unknown[]) => unknown
export const canaux = new Map<string, Gestionnaire>()
const exposes = new Map<string, unknown>()

export function electronRelie(app: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    app: {
      on: () => undefined,
      getPath: () => '',
      getAppPath: () => '',
      isPackaged: false,
      ...app
    },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: (canal: string, f: Gestionnaire) => canaux.set(canal, f) },
    ipcRenderer: {
      invoke: async (canal: string, ...args: unknown[]) => {
        const gestionnaire = canaux.get(canal)
        if (!gestionnaire) throw new Error(`No handler registered for '${canal}'`)
        return gestionnaire({}, ...args)
      },
      on: () => undefined,
      removeListener: () => undefined
    },
    contextBridge: {
      exposeInMainWorld: (nom: string, valeur: unknown) => exposes.set(nom, valeur)
    },
    webFrame: { getZoomFactor: () => 1, setZoomFactor: () => undefined }
  }
}

/** `window.api`, tel que le preload l'expose à l'interface. */
export async function apiDeLInterface(): Promise<Record<string, (...args: unknown[]) => unknown>> {
  // Le preload refuse de s'exposer sans isolation de contexte : on se place dans le cas réel.
  const processus = process as { contextIsolated?: boolean }
  const avant = processus.contextIsolated
  processus.contextIsolated = true
  try {
    await vi.importActual('../../preload/index')
  } finally {
    processus.contextIsolated = avant
  }
  const api = exposes.get('api')
  if (!api) throw new Error('window.api absent')
  return api as Record<string, (...args: unknown[]) => unknown>
}
