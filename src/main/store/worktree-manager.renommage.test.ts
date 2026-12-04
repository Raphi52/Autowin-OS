import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { git, manager, nettoyerRacines, tempRepo } from './worktree-manager.test-helpers'

/**
 * UNE COPIE QUI RENOMME UN FICHIER SE PUBLIE, ET LE DOSSIER DE L'UTILISATEUR RESTE PROPRE.
 *
 * Vécu le 04/12/2026 (un lot de plan, dans un dépôt de l'utilisateur) : le lot avait déplacé deux jeux de
 * test (`Jeux/Retires/X.sql` → `Jeux/X.sql`). La liste des fichiers de l'agent se lisait par
 * `git diff --name-only base...sha` SANS `--no-renames` : git n'y nomme un renommage que par son NOUVEAU
 * chemin. Au fast-forward de publication, la suppression de l'ancien chemin changeait donc l'index d'un
 * chemin « hors agent » ; le garde de la transaction y lisait un index modifié par l'utilisateur
 * (`AUTOWIN_GUARD:index-changed`) et refusait la mise à jour de main — après que git eut déjà écrit l'index
 * et l'arbre. Le dossier partagé restait avec tout le lot préparé, non commité, main inchangé, et le lot
 * était rapporté « L’index utilisateur a changé pendant la publication » sans que personne n'y ait touché.
 * Le fil suivant qui ouvrait sa copie prenait ce travail dans sa base : deux refus de plus.
 *
 * Vrais dépôts git en tmp : même budget que les autres fichiers `worktree-manager.*`.
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

afterEach(nettoyerRacines)

function renommer(copie: string, de: string, vers: string): void {
  mkdirSync(join(copie, vers, '..'), { recursive: true })
  renameSync(join(copie, de), join(copie, vers))
}

describe('WorktreeManager — copie qui renomme un fichier', () => {
  it('le renommage entre dans main, ancien chemin compris, sans rien laisser dans le dossier', () => {
    const repo = tempRepo()
    const wm = manager(repo)
    const copie = wm.acquire('builder')
    renommer(copie, 'a.txt', 'jeux/a.txt')

    const res = wm.finalize('builder')

    expect(res.outcome).toBe('merged')
    expect(git(repo, 'show', 'HEAD:jeux/a.txt')).toBe('ligne1\nligne2\nligne3')
    expect(git(repo, 'ls-tree', '--name-only', 'HEAD', 'a.txt')).toBe('')
    // Rien de préparé ni de modifié ne reste chez l'utilisateur.
    expect(git(repo, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    expect(existsSync(join(repo, 'a.txt'))).toBe(false)
  })

  it('contrôle : l’ancien chemin modifié chez l’utilisateur bloque en base-dirty, sans rien écrire', () => {
    const repo = tempRepo()
    const wm = manager(repo)
    const copie = wm.acquire('builder')
    const tete = git(repo, 'rev-parse', 'HEAD')
    writeFileSync(join(repo, 'a.txt'), 'travail local non commité\n')
    renommer(copie, 'a.txt', 'jeux/a.txt')

    const res = wm.finalize('builder')

    expect(res).toMatchObject({ outcome: 'blocked', reason: 'base-dirty', files: ['a.txt'] })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(tete)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('travail local non commité\n')
  })
})
