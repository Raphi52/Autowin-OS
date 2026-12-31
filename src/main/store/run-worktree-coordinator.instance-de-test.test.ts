import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noyauReel } from '../app/os-reel.test-helpers'
import { INTERVALLE_BALAYAGE_MS } from './repechage-automatique'
import { ReconciliationDesCopies } from './run-worktree-reconciliation'
import { RunWorktreeCoordinator, type RunWorktreeCoordinatorDeps } from './run-worktree-coordinator'

/**
 * UNE INSTANCE DE TEST NE RÉCUPÈRE RIEN (bulletin de maintenance du 2026-10-31).
 *
 * Vécu deux fois : `lot5nav` le 29/10 à 19:26 et `sonde-fondu-conv-1322` le 30/10 à 14:00. Une
 * instance a son propre dossier de données, mais elle partage le `.git` du vrai dépôt. Sa
 * récupération de démarrage y a donc adopté les branches `autowin/recovery/*` (« Agent récupéré »),
 * puis le balayage automatique a appelé `retryRunAsync` → `git worktree add` sur le VRAI dépôt, sans
 * aucun clic. Résultat : une copie du vrai dépôt enregistrée dans le dossier jetable de l'instance.
 *
 * Le test attrape un correctif qui ne couperait qu'un des deux chemins : le recensement au démarrage
 * ET le balayage périodique doivent rester muets, sinon le défaut revient à la minute suivante.
 */
describe('instance de test isolée — aucune récupération sur le dépôt partagé', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const coordinateur = (
    reglages: Pick<RunWorktreeCoordinatorDeps, 'sansRecuperation' | 'pointsDeRepriseVivants'> = {}
  ): {
    c: RunWorktreeCoordinator
    gestes: string[]
    recensementParti: Promise<void>
    balayage: ReturnType<typeof vi.spyOn>
  } => {
    const gestes: string[] = []
    let annoncerLeRecensement = (): void => {}
    const recensementParti = new Promise<void>((resolve) => (annoncerLeRecensement = resolve))
    const manager = {
      listAgentIds: () => ['run-du-vrai-depot'],
      hasActiveProcesses: () => false,
      operationsAreIsolated: () => true,
      recoveryInventoryAsync: () => {
        gestes.push('recensement')
        annoncerLeRecensement()
        return new Promise(() => {})
      }
    }
    const stateStore = { list: () => [], get: () => undefined, save: () => {}, remove: () => {} }
    const balayage = vi
      .spyOn(RunWorktreeCoordinator.prototype as never, 'repecherLesTravauxEnAttente' as never)
      .mockResolvedValue(undefined as never)
    const c = new RunWorktreeCoordinator({
      manager: manager as never,
      stateStore: stateStore as never,
      onActivity: () => {},
      ...reglages
    } as never)
    return { c, gestes, recensementParti, balayage }
  }

  it('sansRecuperation : ni recensement au démarrage, ni balayage ensuite', async () => {
    // Points de reprise fournis, donc sans lecture du disque : un recensement parti à tort se voit
    // aussitôt, au lieu d'arriver après la vérification et de la laisser verte.
    const { c, gestes, balayage } = coordinateur({
      sansRecuperation: true,
      pointsDeRepriseVivants: () => new Set()
    })
    await vi.advanceTimersByTimeAsync(INTERVALLE_BALAYAGE_MS * 3)
    c.arreterLeBalayageAutomatique()
    expect(gestes).toEqual([])
    expect(balayage).not.toHaveBeenCalled()
  })

  it('la vraie app garde sa récupération et son balayage', async () => {
    const { c, gestes, recensementParti, balayage } = coordinateur()
    await vi.advanceTimersByTimeAsync(INTERVALLE_BALAYAGE_MS * 3)
    c.arreterLeBalayageAutomatique()
    // Le recensement part après la lecture des points de reprise (`ReconciliationDesCopies.demarrer`) :
    // une vraie lecture du disque, que l'horloge simulée n'avance pas.
    await recensementParti
    expect(gestes).toEqual(['recensement'])
    expect(balayage).toHaveBeenCalled()
  })

  it.each([
    ['lancée comme instance de test', '--isolated-test-instance', 0],
    ['lancée normalement', '--autre-option', 1]
  ])('l’app %s : départs de la récupération et du balayage', (_titre, option, departs) => {
    vi.useRealTimers()
    const recensement = vi
      .spyOn(ReconciliationDesCopies.prototype, 'demarrer')
      .mockReturnValue(undefined as never)
    const balayage = vi
      .spyOn(RunWorktreeCoordinator.prototype, 'demarrerLeBalayageAutomatique' as never)
      .mockReturnValue(undefined as never)
    const arguments_ = process.argv
    process.argv = [...arguments_, option]
    vi.stubEnv('AUTOWIN_ISOLATED_TEST_INSTANCE', '')
    try {
      expect(noyauReel({ depot: true }).os.worktrees).toBeInstanceOf(RunWorktreeCoordinator)
    } finally {
      process.argv = arguments_
      vi.unstubAllEnvs()
    }
    expect(recensement).toHaveBeenCalledTimes(departs)
    expect(balayage).toHaveBeenCalledTimes(departs)
  })
})
