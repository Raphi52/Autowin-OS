import '../fichiers/disque-en-memoire.test-helpers'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RunWorktreeCoordinator } from '../store/run-worktree-coordinator'
import { WorktreeManager } from '../store/worktree-manager'
import { nettoyerRacines, racineDe, roots } from '../store/worktree-manager.test-helpers'
import { AppCommandBus } from './commands'
import { fakeOs, suiteSimulee } from './commands.test-helpers'

/**
 * Ces cas portent sur ce que git garde ou publie : le dépôt et ses copies sont sur le vrai disque. Les données
 * de l'app (réservations, journal des fichiers) restent en mémoire : disque du poste figé, chacun de leurs
 * appels attendait jusqu'à 9 s. La suite du projet édité est simulée ; le reste du bus est dans `commands.test.ts`.
 */

/** Un dossier que git voit : `mkdtempSync` le rendrait en mémoire. */
function dossierReel(prefixe: string): string {
  const dossier = join(tmpdir(), `${prefixe}${randomUUID().slice(0, 8)}`)
  mkdirSync(dossier)
  roots.push(dossier)
  return dossier
}

function depotAvec(fichier: string, contenu: string) {
  const repo = dossierReel('autowin-command-git-')
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  // Sans modèle : ses quinze exemples de crochets sont autant d'écritures puis d'effacements.
  git('init', '-q', '-b', 'main', '--template=')
  // Écrit d'un coup : trois `git config` de plus coûtent trois processus.
  appendFileSync(
    join(repo, '.git', 'config'),
    '[user]\n\temail = t@t\n\tname = T\n[commit]\n\tgpgsign = false\n[maintenance]\n\tauto = false\n'
  )
  writeFileSync(join(repo, fichier), contenu, 'utf8')
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({ scripts: { 'test:unit': 'node check.mjs' } }),
    'utf8'
  )
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
  return { repo, git }
}

describe('edit_file sur un vrai dépôt git', () => {
  afterEach(nettoyerRacines)

  it('garde réellement la base intacte et le bureau rouge après un edit_file invalide', async () => {
    const { repo, git } = depotAvec('code.ts', 'export const ok = 1\n')
    const wtRoot = dossierReel('autowin-command-wt-')
    const baseHead = git('rev-parse', 'HEAD')
    const manager = new WorktreeManager({
      racineCopiesDeTaches: racineDe(wtRoot),
      baseRepo: repo,
      worktreeRoot: wtRoot
    })
    const coordinator = new RunWorktreeCoordinator({ manager })
    const os = fakeOs()
    os.executionWorkspace = repo
    os.worktrees = coordinator
    const bus = new AppCommandBus(os, () => {})
    bus.spawnVerify = suiteSimulee

    const result = await bus.exec(
      'edit_file',
      { path: 'code.ts', oldText: 'export const ok = 1', newText: 'export const =' },
      'conv-1'
    )

    expect(result).toMatchObject({ ok: false })
    expect(git('rev-parse', 'HEAD')).toBe(baseHead)
    expect(git('status', '--porcelain')).toBe('')
    expect(readFileSync(join(repo, 'code.ts'), 'utf8')).toBe('export const ok = 1\n')
    const activity = coordinator.activity()[0]
    expect(activity).toMatchObject({
      state: 'ready',
      verdict: 'red',
      publication: 'not-requested'
    })
    expect(activity.worktreePath && existsSync(activity.worktreePath)).toBe(true)
    expect(readFileSync(join(activity.worktreePath!, 'code.ts'), 'utf8').trim()).toBe(
      'export const ='
    )
  }, 60_000)

  it('publie réellement une seule fois edit_file après vérification verte', async () => {
    const { repo, git } = depotAvec('code.ts', 'export const ok = 1\n')
    const wtRoot = dossierReel('autowin-command-wt-')
    const manager = new WorktreeManager({
      racineCopiesDeTaches: racineDe(wtRoot),
      baseRepo: repo,
      worktreeRoot: wtRoot
    })
    const coordinator = new RunWorktreeCoordinator({ manager })
    const os = fakeOs()
    os.executionWorkspace = repo
    os.worktrees = coordinator
    const bus = new AppCommandBus(os, () => {})
    bus.spawnVerify = suiteSimulee

    const result = await bus.exec(
      'edit_file',
      { path: 'code.ts', oldText: 'export const ok = 1', newText: 'export const ok = 2' },
      'conv-1'
    )

    expect(result).toMatchObject({ ok: true, data: { allowed: true } })
    expect(readFileSync(join(repo, 'code.ts'), 'utf8').trim()).toBe('export const ok = 2')
    expect(git('log', '--format=%s')).toMatch(/^agent command-edit-/)
    expect(
      git('log', '--format=%s')
        .split('\n')
        .filter((line) => line.startsWith('agent command-edit-'))
    ).toHaveLength(1)
    expect(coordinator.activity()[0]).toMatchObject({
      state: 'merged',
      verdict: 'green',
      publication: 'complete'
    })
    expect(coordinator.activity()[0].worktreePath).toBeTruthy()
    expect(existsSync(coordinator.activity()[0].worktreePath!)).toBe(false)
    // Une soixantaine de vrais appels git, copie et publication comprises : leur prix suit la charge du poste.
  }, 120_000)
})
