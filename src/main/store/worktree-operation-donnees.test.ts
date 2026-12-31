import { describe, expect, it } from 'vitest'
import { appelUnique, evaluer, lireLeCode } from '../app/structure-du-code.test-helpers'
import { donneesDuWorker, optionsDuGestionnaireDuWorker } from './worktree-operation-protocol'

describe('données transmises au worker d’opérations', () => {
  it('lui transmet la racine unique : c’est le worker qui crée la copie pendant la préparation', () => {
    const donnees = donneesDuWorker({
      baseRepo: 'C:/depot-temoin',
      worktreeRoot: 'C:/data/worktrees/depot',
      racineCopiesDeTaches: 'C:/data/copies-de-taches',
      requireCanonicalRemote: true
    })

    expect(donnees.racineCopiesDeTaches).toBe('C:/data/copies-de-taches')
  })

  it('le gestionnaire que le worker construit reçoit la racine unique de ses données', () => {
    const options = optionsDuGestionnaireDuWorker(
      donneesDuWorker({
        baseRepo: 'C:/depot-temoin',
        worktreeRoot: 'C:/data/worktrees/depot',
        racineCopiesDeTaches: 'C:/data/copies-de-taches',
        requireCanonicalRemote: true
      })
    )

    expect(options.racineCopiesDeTaches).toBe('C:/data/copies-de-taches')
    expect(options.disableAsyncOperations).toBe(true)
  })

  it('le worker bâtit son gestionnaire par cette fonction : la racine ne se perd pas en chemin', () => {
    // Le worker exige `parentPort` et ne s'importe pas : ce qu'il remet à son gestionnaire est joué.
    const construction = appelUnique(
      lireLeCode('src/main/store/worktree-operation-worker.ts'),
      'WorktreeManager'
    )
    const donnees = donneesDuWorker({
      baseRepo: 'C:/depot-temoin',
      worktreeRoot: 'C:/data/worktrees/depot',
      racineCopiesDeTaches: 'C:/data/copies-de-taches',
      requireCanonicalRemote: true
    })
    const recues = evaluer(construction.arguments![0]!, {
      optionsDuGestionnaireDuWorker,
      workerData: donnees
    })
    expect(recues).toEqual(optionsDuGestionnaireDuWorker(donnees))
  })

  it('sans racine unique, refuse de fabriquer les données du worker : aucune copie sous l’ancien dossier', () => {
    expect(() =>
      donneesDuWorker({
        baseRepo: 'C:/depot-temoin',
        worktreeRoot: 'C:/data/worktrees/depot',
        requireCanonicalRemote: false
      } as never)
    ).toThrow(/racine unique/)
  })

  it('transmet aussi la branche de base et le contrôle du distant', () => {
    const donnees = donneesDuWorker({
      baseRepo: 'C:/depot-temoin',
      worktreeRoot: 'C:/data/worktrees/depot',
      racineCopiesDeTaches: 'C:/data/copies-de-taches',
      configuredBaseBranch: 'main',
      requireCanonicalRemote: true
    })

    expect(donnees.baseBranch).toBe('main')
    expect(donnees.requireCanonicalRemote).toBe(true)
  })
})
