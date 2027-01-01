import { mkdtempSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'

/** Rend un objet qui accepte tout : `createWindow` câble bien plus que ce qu'un test regarde. */
export const accepteTout = (): unknown =>
  new Proxy(() => undefined, {
    get: (_cible, cle) =>
      cle === 'then' ? undefined : cle === Symbol.toPrimitive ? (): string => '' : accepteTout(),
    apply: () => accepteTout()
  })

const completer = <T extends object>(objet: T): T =>
  new Proxy(objet, {
    get: (cible, cle) => {
      if (!(cle in cible)) return accepteTout()
      const valeur = Reflect.get(cible, cle) as unknown
      return typeof valeur === 'function' ? valeur.bind(cible) : valeur
    }
  })

export interface Chargement {
  adresse: string
  reussir: () => void
  echouer: () => void
}

export class FausseFenetre extends EventEmitter {
  detruite = false
  focus = vi.fn()
  chargements: Chargement[] = []
  // La page répond aux battements de la surveillance des gels.
  webContents = completer(
    Object.assign(new EventEmitter(), { mainFrame: { executeJavaScript: async () => 1 } })
  )
  isDestroyed(): boolean {
    return this.detruite
  }
  isMinimized(): boolean {
    return false
  }
  fermer(): void {
    this.detruite = true
    this.emit('closed')
  }
  loadFile(adresse: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.chargements.push({
        adresse,
        reussir: resolve,
        echouer: () => reject(new Error('échec'))
      })
    })
  }
  loadURL(adresse: string): Promise<void> {
    return this.loadFile(adresse)
  }
}

/**
 * Le vrai `window.ts` sur un Electron simulé, sans rien ouvrir à l'écran. Chaque chargement de page reste en
 * attente : le test décide quand il réussit, échoue, ou ne se règle jamais.
 */
export async function chargerLeFenetrage(options: { ecritureImpossible?: boolean } = {}): Promise<{
  createWindow: () => void
  fenetrePrincipale: () => unknown
  fenetres: FausseFenetre[]
  signalerInterfaceVisible: ReturnType<typeof vi.fn>
  surveillerFenetreInjoignable: ReturnType<typeof vi.fn>
}> {
  const fenetres: FausseFenetre[] = []
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-fenetrage-'))
  const signalerInterfaceVisible = vi.fn()
  const surveillerFenetreInjoignable = vi.fn()
  const ecran = { workArea: { x: 0, y: 0, width: 1920, height: 1040 }, id: 1, scaleFactor: 1 }
  const doublures: Record<string, () => unknown> = {
    electron: () => ({
      app: completer({ getPath: () => dossier }),
      BrowserWindow: class {
        constructor() {
          const fenetre = new FausseFenetre()
          fenetres.push(fenetre)
          return completer(fenetre)
        }
        static getAllWindows = (): FausseFenetre[] => fenetres
      },
      screen: {
        getPrimaryDisplay: () => ecran,
        getAllDisplays: () => [ecran],
        on: () => undefined
      },
      ...Object.fromEntries(
        ['shell', 'Menu', 'Tray', 'desktopCapturer', 'session', 'ipcMain', 'nativeTheme'].map(
          (nom) => [nom, accepteTout()]
        )
      )
    }),
    '@electron-toolkit/utils': () => ({ is: { dev: false } }),
    '../../../resources/icon.png?asset': () => ({ default: 'icon.png' }),
    '../../../resources/autowin-os-dev.png?asset': () => ({ default: 'dev.png' }),
    '../../../resources/icon.ico?asset': () => ({ default: 'icon.ico' }),
    '../../../resources/autowin-os-dev.ico?asset': () => ({ default: 'dev.ico' }),
    './startup-gate': () => ({ signalerInterfaceVisible }),
    '../gel/gel-fenetre': () => ({ surveillerFenetreInjoignable })
  }
  vi.resetModules()
  for (const [module, doublure] of Object.entries(doublures)) vi.doMock(module, doublure as never)
  if (options.ecritureImpossible)
    vi.doMock('node:fs', async (reel) => ({
      ...(await reel<typeof import('node:fs')>()),
      writeFileSync: () => {
        throw new Error('ENOSPC: no space left on device')
      }
    }))
  try {
    const { createWindowing } = await import('./window')
    const { createWindow, fenetrePrincipale } = createWindowing({
      T0_DEMARRAGE: 0,
      jalonDemarrage: () => undefined,
      automationInstanceMode: { isolated: true, headless: true },
      isolatedTestInstance: true,
      sortieConfirmee: async () => true
    })
    return {
      createWindow,
      fenetrePrincipale,
      fenetres,
      signalerInterfaceVisible,
      surveillerFenetreInjoignable
    }
  } finally {
    for (const module of [...Object.keys(doublures), 'node:fs']) vi.doUnmock(module)
  }
}
