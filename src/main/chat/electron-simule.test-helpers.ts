/**
 * ELECTRON SIMULÉ, une seule fois pour les bancs du chat : la fenêtre appelle les vrais canaux, et
 * `pontDeLaFenetre` charge le vrai preload en notant ce qu'il envoie.
 *
 * À importer avant les modules de l'app.
 */
import { vi } from 'vitest'

const simule = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => unknown>(),
  exposes: new Map<string, unknown>(),
  envois: [] as unknown[][]
}))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (canal: string, f: (...args: unknown[]) => unknown) => simule.canaux.set(canal, f),
    on: () => undefined
  },
  shell: {},
  contextBridge: {
    exposeInMainWorld: (nom: string, valeur: unknown) => simule.exposes.set(nom, valeur)
  },
  ipcRenderer: {
    invoke: async (...args: unknown[]) => void simule.envois.push(args),
    on: () => undefined,
    removeListener: () => undefined,
    sendSync: () => undefined,
    send: () => undefined
  },
  webFrame: {},
  webUtils: { getPathForFile: () => '' }
}))
vi.mock('../ipc/ipc-senders', () => ({
  assertTrustedRendererSender: (evenement: { intrus?: boolean }) => {
    if (evenement.intrus) throw new Error('expéditeur refusé')
  }
}))

/** Une fenêtre qui appelle les canaux ; `intrus` vient d'une page qui n'est pas l'app. */
export function fenetre(evenement: object = {}) {
  return async (canal: string, ...args: unknown[]): Promise<unknown> => {
    const f = simule.canaux.get(canal)
    if (!f) throw new Error(`canal absent : ${canal}`)
    return f(evenement, ...args)
  }
}
export const intrus = fenetre({ intrus: true })

/** Le vrai preload : son `api`, et chaque envoi fait sur un canal. */
export async function pontDeLaFenetre(): Promise<{
  api: Record<string, (...args: unknown[]) => unknown>
  envois: unknown[][]
}> {
  const processus = process as { contextIsolated?: boolean }
  const avant = processus.contextIsolated
  // Le preload refuse de s'exposer hors isolation de contexte : on se place dans le cas réel.
  processus.contextIsolated = true
  try {
    await import('../../preload/index')
  } finally {
    processus.contextIsolated = avant
  }
  simule.envois.length = 0
  return { api: simule.exposes.get('api') as never, envois: simule.envois }
}
