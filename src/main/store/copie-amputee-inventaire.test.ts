import { afterEach, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorktreeManager } from './worktree-manager'
import { racineDe } from './worktree-manager.test-helpers'

/**
 * UNE COPIE SANS `.git` NE DOIT PAS FAIRE LEVER L'INVENTAIRE DE SES FICHIERS.
 *
 * Défaut mesuré : sept runs (conv-111, conv-116, conv-117, du 2026-10-08 au 2026-10-25) ont fini en
 * `merge-failed` ou en « Orchestration en échec » sur
 * `Command failed: git ls-files … --directory -- .` suivi de
 * `fatal: git ls-files: internal error - directory entry not superset of prefix`.
 *
 * La cause n'est PAS passagère. La copie `agent__run-1315e7e2899b-1`, restée sur le disque, n'a plus
 * de `.git`. Git remonte alors jusqu'au dépôt de base, puisque les copies vivent DANS ce dépôt
 * (`.autowin-data/…`, ignoré). Vu depuis un dossier ignoré, `--directory` replie ce dossier en une
 * entrée plus courte que le préfixe courant, et git meurt en 128. Rejoué le 2026-10-26 : même code,
 * même message.
 *
 * Le chemin qui lève : le coordinateur appelle `changedFiles` AVANT `finalize`, donc avant
 * `ownershipIssue`, qui aurait nommé le vrai problème (« n'est pas une racine de travail »).
 *
 * ENTRÉE QUI FAIT ÉCHOUER CES TESTS SI LA CORRECTION EST FAUSSE :
 * - une copie privée de son `.git` sous un dossier ignoré de la base. Sans correctif, `changedFiles`
 *   lève l'erreur de `ls-files` ;
 * - un fichier modifié dans la BASE. Un correctif qui avalerait l'exception puis garderait
 *   `git status` listerait le travail de l'UTILISATEUR comme celui de la copie ;
 * - le jumeau : une copie saine garde son inventaire complet, y compris un fichier ignoré nommé.
 *   Un correctif qui rendrait toujours `[]` le ferait échouer.
 */

const racines: string[] = []
afterEach(() => {
  for (const chemin of racines.splice(0)) {
    try {
      rmSync(chemin, { recursive: true, force: true })
    } catch {
      /* Windows relâche ses verrous en différé : le ménage n'est pas le verdict */
    }
  }
})

const SAUT = String.fromCharCode(10)

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
}

/** Base dont la racine des copies vit DANS le dépôt, sous un dossier ignoré — comme en production. */
function baseAvecCopiesInternes(): { repo: string; manager: WorktreeManager } {
  const repo = mkdtempSync(join(tmpdir(), 'autowin-amputee-'))
  racines.push(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 'T')
  git(repo, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, '.gitignore'), '.autowin-data' + SAUT + 'secret.local' + SAUT)
  writeFileSync(join(repo, 'a.txt'), 'base' + SAUT)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'init')
  const worktreeRoot = join(repo, '.autowin-data', 'autowin-os', 'worktrees', 'h')
  mkdirSync(worktreeRoot, { recursive: true })
  return {
    repo,
    manager: new WorktreeManager({
      baseRepo: repo,
      worktreeRoot,
      racineCopiesDeTaches: racineDe(worktreeRoot),
      disableAsyncOperations: true
    })
  }
}

describe('changedFiles — copie sans .git sous un dossier ignoré de la base', () => {
  it('rend une liste vide au lieu de lever, et ne prend pas les fichiers de la base', () => {
    const { repo, manager } = baseAvecCopiesInternes()
    const copie = manager.acquire('ampute')
    writeFileSync(join(copie, 'travail.txt'), 'agent' + SAUT)
    // Travail de l'utilisateur dans la base : il n'appartient pas à la copie.
    writeFileSync(join(repo, 'a.txt'), 'modifie par l utilisateur' + SAUT)
    rmSync(join(copie, '.git'), { force: true })

    // Constat de départ : c'est bien git qui meurt ici, avec le message des sept runs.
    let sortie = ''
    try {
      execFileSync(
        'git',
        ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--', '.'],
        { cwd: copie, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      )
    } catch (err) {
      sortie = String((err as { stderr?: string }).stderr ?? '')
    }
    expect(sortie).toContain('directory entry not superset of prefix')

    expect(() => manager.changedFiles('ampute')).not.toThrow()
    expect(manager.changedFiles('ampute')).toEqual([])
  })

  it('finalize nomme la copie amputée au lieu de remonter l’erreur de ls-files', () => {
    const { manager } = baseAvecCopiesInternes()
    const copie = manager.acquire('ampute2')
    writeFileSync(join(copie, 'travail.txt'), 'agent' + SAUT)
    rmSync(join(copie, '.git'), { force: true })

    const res = manager.finalize('ampute2')
    expect(res.outcome).toBe('blocked')
    const detail = (res as { detail?: string }).detail ?? ''
    expect(detail).toContain('pas une racine de travail')
    expect(detail).not.toContain('ls-files')
  })

  it('jumeau : une copie saine garde tout son inventaire, fichier ignoré nommé compris', () => {
    const { manager } = baseAvecCopiesInternes()
    const copie = manager.acquire('saine')
    writeFileSync(join(copie, 'travail.txt'), 'agent' + SAUT)
    writeFileSync(join(copie, 'secret.local'), 'livrable local' + SAUT)

    expect(manager.changedFiles('saine').sort()).toEqual(['secret.local', 'travail.txt'])
  })
})
