import { describe, expect, it, vi } from 'vitest'
import ts from 'typescript'
import { creerCompteDesRuns } from './mascotte-runs'
import { chercher, evaluer, lireLeCode } from '../app/structure-du-code.test-helpers'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getPath: () => '', getAppPath: () => '', isPackaged: false, on: vi.fn() },
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => canaux.set(nom, f) },
  BrowserWindow: { getAllWindows: () => [] },
  nativeTheme: {}
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

import { registerApplicationIpc } from '../ipc/chat-application'

/**
 * Le compte des runs de la mascotte (ligne 1 du scout). Entrée qui doit faire échouer ce
 * fichier : la bille qui reprend son nombre de l'interface (`os:presence`) au lieu des événements
 * du moteur — fenêtre fermée, le nombre se figeait.
 */
describe('compte des runs de la mascotte, tenu par le moteur (conv-1196)', () => {
  it('fenêtre fermée pendant un run : la seule fin du run ramène le compte à zéro', () => {
    const compte = creerCompteDesRuns()
    compte.evenement({ type: 'orchestrate-start', convId: 'conv-1', runPath: 'run-a' })
    expect(compte.nombre()).toBe(1)
    // Aucune interface pour renvoyer un nombre : seuls les événements du moteur arrivent.
    compte.evenement({ type: 'orchestrate-phase', convId: 'conv-1', runPath: 'run-a' })
    compte.evenement({ type: 'orchestrate-end', convId: 'conv-1', runPath: 'run-a' })
    expect(compte.nombre()).toBe(0)
  })

  it('un run par fil : deux fils comptent deux, un nouveau départ dans le même fil remplace', () => {
    const compte = creerCompteDesRuns()
    compte.evenement({ type: 'orchestrate-start', convId: 'conv-1', runPath: 'run-a' })
    compte.evenement({ type: 'orchestrate-start', convId: 'conv-2', runPath: 'run-b' })
    expect(compte.nombre()).toBe(2)
    compte.evenement({ type: 'orchestrate-start', convId: 'conv-1', runPath: 'run-c' })
    expect(compte.nombre()).toBe(2)
    compte.evenement({ type: 'orchestrate-end', convId: 'conv-2', runPath: 'run-b' })
    expect(compte.nombre()).toBe(1)
  })

  it('une fin qui nomme un AUTRE run du fil ne ferme rien ; une fin sans chemin ferme', () => {
    const compte = creerCompteDesRuns()
    compte.evenement({ type: 'orchestrate-start', convId: 'conv-1', runPath: 'run-c' })
    compte.evenement({ type: 'orchestrate-end', convId: 'conv-1', runPath: 'run-a' })
    expect(compte.nombre()).toBe(1)
    compte.evenement({ type: 'orchestrate-end', convId: 'conv-1' })
    expect(compte.nombre()).toBe(0)
  })

  it('jamais négatif : fin inconnue, événement sans fil ou d’un autre type ignorés', () => {
    const compte = creerCompteDesRuns()
    compte.evenement({ type: 'orchestrate-end', convId: 'conv-9', runPath: 'run-z' })
    compte.evenement({ type: 'orchestrate-start', runPath: 'run-sans-fil' })
    compte.evenement({ type: 'refresh', convId: 'conv-1' })
    expect(compte.nombre()).toBe(0)
  })
})

/** Câblage : `broadcast` est une fonction interne d'index.ts, jouée ici hors du démarrage de l'app. */
describe('câblage dans le moteur', () => {
  it('broadcast, passage unique des départs et fins de run, nourrit la mascotte', () => {
    const fonction = chercher(lireLeCode('src/main/index.ts'), ts.isFunctionDeclaration).find(
      (f) => f.name?.text === 'broadcast'
    )!
    const compte = creerCompteDesRuns()
    const broadcast = evaluer(fonction as unknown as ts.Expression, {
      BrowserWindow: { getAllWindows: () => [] },
      mascotteDuBureau: { evenementDeRun: compte.evenement },
      wakeWatchdog: () => undefined
    }) as (evenement: unknown) => void
    broadcast({ type: 'orchestrate-start', convId: 'conv-1', runPath: 'run-a' })
    expect(compte.nombre()).toBe(1)
    broadcast({ type: 'orchestrate-end', convId: 'conv-1', runPath: 'run-a', status: 'green' })
    expect(compte.nombre()).toBe(0)
  })

  it('la mascotte ne prend plus son nombre de runs de l’interface (os:presence)', () => {
    const refleterRunsVivants = vi.fn()
    const mascotte = vi.fn()
    registerApplicationIpc({
      os: {},
      bus: {},
      refleterRunsVivants,
      mascotteDuBureau: new Proxy({}, { get: () => mascotte })
    } as never)
    canaux.get('os:presence')!({}, { runsActifs: 3, etapesFaites: 1, etapesTotales: 5 })
    expect(refleterRunsVivants).toHaveBeenCalledWith({
      runsActifs: 3,
      etapesFaites: 1,
      etapesTotales: 5
    })
    expect(mascotte).not.toHaveBeenCalled()
  })
})
