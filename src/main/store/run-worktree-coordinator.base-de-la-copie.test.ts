import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import { WorktreeManager } from './worktree-manager'
import { nettoyerRacines, racineDe, roots, tempRepo } from './worktree-manager.test-helpers'
import { WorktreeRunStateStore } from './worktree-run-state'

/**
 * LA BASE D'UNE COPIE RETROUVÉE SANS MANIFESTE, c'est là où la copie est partie, pas le main du jour.
 *
 * Mesuré le 2026-12-01 (conv-2261) : deux copies d'un dépôt de l'utilisateur, parties de a7d49abe
 * (28/11) et 7ef02dd3 (27/11), ont été listées « base 845c303 » — la pointe de main au redémarrage
 * de 17:46. Leur manifeste, créé à ce moment (« Agent récupéré »), portait cette base ; le contrôle
 * d'ascendance les a déclarées « ne descend pas du SHA de départ autorisé » (définitif), et le tri
 * des travaux non publiés a répété ce faux diagnostic.
 *
 * Entrée qui ferait échouer ce test si la correction était fausse : une copie posée sur A, avec un
 * commit d'agent, et main avancé à B APRÈS sa création. Une base relue comme « pointe de main »
 * rend B ; seule une base tirée de la copie elle-même rend A.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
}

function gitCode(dir: string, ...args: string[]): number {
  try {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
    return 0
  } catch (error) {
    return (error as { status?: number }).status ?? 1
  }
}

function gestionnaire(repo: string, worktreeRoot: string): WorktreeManager {
  return new WorktreeManager({
    racineCopiesDeTaches: racineDe(worktreeRoot),
    baseRepo: repo,
    worktreeRoot
  })
}

function magasin(worktreeRoot: string): WorktreeRunStateStore {
  return new WorktreeRunStateStore(worktreeRoot, 'repo-test', {
    racineCopiesDeTaches: racineDe(worktreeRoot)
  })
}

/** Une copie posée sur A, un commit d'agent dedans, puis main avancé à B. Aucun manifeste. */
function copiePuisMainAvance(runId: string): {
  repo: string
  worktreeRoot: string
  copie: string
  a: string
  b: string
} {
  const repo = tempRepo()
  const worktreeRoot = mkdtempSync(join(tmpdir(), 'autowin-base-copie-'))
  roots.push(worktreeRoot)
  const a = git(repo, 'rev-parse', 'HEAD')
  const copie = gestionnaire(repo, worktreeRoot).acquire(runId)
  writeFileSync(join(copie, 'agent.txt'), 'travail de l’agent\n')
  git(copie, 'add', 'agent.txt')
  git(copie, 'commit', '-q', '-m', `agent ${runId}`)
  writeFileSync(join(repo, 'main.txt'), 'main avance\n')
  git(repo, 'add', 'main.txt')
  git(repo, 'commit', '-q', '-m', 'main avance')
  const b = git(repo, 'rev-parse', 'HEAD')
  return { repo, worktreeRoot, copie, a, b }
}

afterEach(async () => {
  // Un manifeste encore en vol recréerait des fichiers pendant l'effacement.
  await attendreFichier()
  nettoyerRacines()
})

describe('base d’une copie de run retrouvée sans manifeste', () => {
  it('rend le commit où la copie est partie (A), pas le main du jour (B)', async () => {
    const { repo, worktreeRoot, a, b } = copiePuisMainAvance('run-parti-de-a')
    expect(a).not.toBe(b)

    // Redémarrage : nouveau gestionnaire, aucun manifeste pour ce run.
    const coordinateur = new RunWorktreeCoordinator({
      manager: gestionnaire(repo, worktreeRoot),
      stateStore: magasin(worktreeRoot)
    })

    const entree = coordinateur.activity().find((x) => x.agentId === 'run-parti-de-a')
    expect(entree?.baseSha).toBe(a)
    // Le manifeste créé pour la copie retrouvée garde la même base : c'est lui que relisent le
    // redémarrage suivant et le contrôle d'ascendance de la reprise.
    await attendreFichier()
    const manifeste = magasin(worktreeRoot)
      .list()
      .find((x) => x.runId === 'run-parti-de-a')
    expect(manifeste?.baseSha).toBe(a)
  })

  it('l’inventaire de reprise (fil d’opérations) rend la même base A', () => {
    const { repo, worktreeRoot, a } = copiePuisMainAvance('run-inventaire')
    const inventaire = gestionnaire(repo, worktreeRoot).recoveryInventory()
    const agent = inventaire.agents.find((x) => x.agentId === 'run-inventaire')
    expect(agent?.context?.baseSha).toBe(a)
  })

  it('jumeau : une copie sans histoire commune avec main reste refusée par le contrôle d’ascendance', () => {
    const { repo, worktreeRoot, copie, b } = copiePuisMainAvance('run-sans-ancetre')
    git(copie, 'checkout', '-q', '--orphan', 'etrangere')
    git(copie, 'commit', '-q', '-m', 'histoire sans rapport')
    const tete = git(copie, 'rev-parse', 'HEAD')

    const agent = gestionnaire(repo, worktreeRoot)
      .recoveryInventory()
      .agents.find((x) => x.agentId === 'run-sans-ancetre')
    // Aucun point de départ commun : la base retombe sur la pointe de main, et la copie n'en
    // descend pas — le refus « ne descend pas du SHA de départ autorisé » reste mérité.
    expect(agent?.context?.baseSha).toBe(b)
    expect(gitCode(repo, 'merge-base', '--is-ancestor', b, tete)).not.toBe(0)
  })

  it('jumeau : une copie partie de la pointe actuelle de main garde cette pointe pour base', () => {
    const repo = tempRepo()
    const worktreeRoot = mkdtempSync(join(tmpdir(), 'autowin-base-copie-'))
    roots.push(worktreeRoot)
    gestionnaire(repo, worktreeRoot).acquire('run-a-jour')
    const agent = gestionnaire(repo, worktreeRoot)
      .recoveryInventory()
      .agents.find((x) => x.agentId === 'run-a-jour')
    expect(agent?.context?.baseSha).toBe(git(repo, 'rev-parse', 'refs/heads/main'))
  })
})
