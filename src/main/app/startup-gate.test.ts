import { describe, expect, it, vi } from 'vitest'
import { RunWorktreeCoordinator } from '../store/run-worktree-coordinator'
import { chargerLeFenetrage } from './fausse-fenetre.test-helpers'
import { appelUnique, lireLeCode, nomDe, option } from './structure-du-code.test-helpers'
import { interfaceVisible, signalerInterfaceVisible } from './startup-gate'

/**
 * La garde de démarrage, et le défaut précis qu'elle remplace.
 *
 * MESURÉ : la réconciliation des copies git est synchrone et dure ~23 s. Faite dans le constructeur,
 * elle retardait `app.whenReady` à 26 047 ms — reportée de 1 500 ms par une minuterie, elle le
 * retardait ENCORE à 26 047 ms, parce qu'un délai ne garantit aucun ordonnancement : le travail
 * tombait juste avant la micro-tâche de `whenReady`. Test d'inversion (report à 45 s) : `whenReady` à
 * 1 545 ms. C'est ce minutage aveugle que ces tests interdisent de revenir.
 */

describe('garde de démarrage', () => {
  it('se résout quand la fenêtre est signalée visible', async () => {
    signalerInterfaceVisible()
    await expect(interfaceVisible).resolves.toBeUndefined()
  })

  it('est idempotente : `ready-to-show` peut être émis plusieurs fois', () => {
    expect(() => {
      signalerInterfaceVisible()
      signalerInterfaceVisible()
    }).not.toThrow()
  })

  it('garde un filet, sinon un démarrage sans fenêtre ne récupérerait JAMAIS les runs', async () => {
    // Les pilotes de fumée et les scénarios sans fenêtre n'émettent jamais `ready-to-show`. Un
    // démarrage rapide au prix d'un état jamais restauré serait une régression, pas un gain.
    vi.useFakeTimers()
    const minuteur = vi.spyOn(globalThis, 'setTimeout')
    try {
      vi.resetModules()
      const garde = await import('./startup-gate')
      const passee = vi.fn()
      void garde.interfaceVisible.then(passee)
      await vi.advanceTimersByTimeAsync(19_999)
      expect(passee).not.toHaveBeenCalled()
      // Sans `unref`, ce minuteur retiendrait tout seul un processus prêt à sortir.
      expect((minuteur.mock.results[0].value as NodeJS.Timeout).hasRef()).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(passee).toHaveBeenCalledTimes(1)
    } finally {
      minuteur.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('le report de la réconciliation attend un ÉVÉNEMENT, jamais un délai', () => {
  /** Le vrai coordinateur sur un gestionnaire de copies espionné. */
  function coordonner(deferRecoveryUntil?: Promise<unknown>) {
    const manager = {
      reconcileResidues: vi.fn(() => ({ swept: [], blocked: [] })),
      reconcileResiduesAsync: vi.fn(async () => ({ swept: [], blocked: [] })),
      listAgentIds: () => [],
      operationsAreIsolated: () => false
    }
    new RunWorktreeCoordinator({
      manager,
      pointsDeRepriseVivants: () => new Set(),
      ...(deferRecoveryUntil ? { deferRecoveryUntil } : {})
    } as never)
    return manager
  }
  const laisserPasser = (): Promise<void> => new Promise((resoudre) => setImmediate(resoudre))

  it('attend la garde, puis passe par la variante NON BLOQUANTE', async () => {
    // MESURÉ : le balayage des copies abandonnées pesait 19,7 s des 23 s, et balayait 0 copie. Derrière
    // une interface chargée, ce travail synchrone gelait quand même tous les IPC.
    let ouvrir: () => void = () => undefined
    const manager = coordonner(new Promise<void>((resolve) => (ouvrir = resolve)))
    await laisserPasser()
    expect(manager.reconcileResiduesAsync).not.toHaveBeenCalled()
    ouvrir()
    await laisserPasser()
    expect(manager.reconcileResiduesAsync).toHaveBeenCalledTimes(1)
    expect(manager.reconcileResidues).not.toHaveBeenCalled()
  })

  it('un rejet de la garde ne fait pas sauter la récupération', async () => {
    // Une garde en échec doit dégrader vers « tout de suite », jamais vers « jamais ».
    const manager = coordonner(Promise.reject(new Error('aucune fenêtre')))
    await laisserPasser()
    expect(manager.reconcileResiduesAsync).toHaveBeenCalledTimes(1)
  })

  it('reste SYNCHRONE quand aucune garde n’est fournie', () => {
    // C'est le contrat que lisent les tests du coordinateur : construire, puis lire l'état réconcilié.
    const manager = coordonner()
    expect(manager.reconcileResidues).toHaveBeenCalledTimes(1)
    expect(manager.reconcileResiduesAsync).not.toHaveBeenCalled()
  })

  it('la production branche la garde sur la fenêtre visible', () => {
    // Structure : le moteur n'ouvre ses copies que dans une vraie app (worker, dépôt, dossier de données).
    const garde = option(
      appelUnique(lireLeCode('src/main/app/os.ts'), 'RunWorktreeCoordinator'),
      'deferRecoveryUntil'
    )
    expect(garde && nomDe(garde as never)).toBe('interfaceVisible')
  })

  it('le signal part du CHARGEMENT de l’interface, ni de `ready-to-show` ni de l’écran d’attente', async () => {
    // MESURÉ : signalé à `ready-to-show`, le travail synchrone occupait le fil principal avant même
    // que l'interface soit demandée — écran d'attente à 6,5 s, interface réelle à 32,8 s. Écouté dès la
    // création de la fenêtre, le signal partait au chargement de l'écran d'attente : gain nul.
    const { createWindow, fenetres, signalerInterfaceVisible } = await chargerLeFenetrage()
    createWindow()
    const [fenetre] = fenetres
    fenetre.webContents.emit('did-finish-load')
    fenetre.emit('ready-to-show')
    fenetre.chargements[0].reussir()
    await laisserPasser()
    expect(fenetre.chargements).toHaveLength(2)
    expect(signalerInterfaceVisible).not.toHaveBeenCalled()
    fenetre.webContents.emit('did-finish-load')
    expect(signalerInterfaceVisible).toHaveBeenCalledTimes(1)
  })
})
