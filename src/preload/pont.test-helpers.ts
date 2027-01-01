import { vi } from 'vitest'

export type AppelDuPont = [canal: string, ...args: unknown[]]

/** Le vrai pont de l'interface, chargé sur un Electron simulé : `appels` dit quel canal chaque geste joue. */
export async function chargerLePont(): Promise<{
  api: Record<string, (...args: unknown[]) => unknown>
  appels: AppelDuPont[]
}> {
  const appels: AppelDuPont[] = []
  const exposes: Record<string, unknown> = {}
  const isole = Object.getOwnPropertyDescriptor(process, 'contextIsolated')
  vi.resetModules()
  vi.doMock('electron', () => ({
    contextBridge: {
      exposeInMainWorld: (nom: string, valeur: unknown) => {
        exposes[nom] = valeur
      }
    },
    ipcRenderer: {
      invoke: (...appel: AppelDuPont) => {
        appels.push(appel)
        return Promise.resolve(undefined)
      },
      send: () => undefined,
      on: () => undefined,
      removeListener: () => undefined
    },
    webFrame: {}
  }))
  Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
  try {
    await import('./index')
  } finally {
    vi.doUnmock('electron')
    if (isole) Object.defineProperty(process, 'contextIsolated', isole)
    else delete (process as { contextIsolated?: boolean }).contextIsolated
  }
  return { api: exposes.api as Record<string, (...args: unknown[]) => unknown>, appels }
}
