import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorktreeManager } from './worktree-manager'
import { git, nettoyerRacines, roots, tempRepo } from './worktree-manager.test-helpers'

/**
 * UN TRAVAIL VALIDÉ ENTRE DANS LE DOSSIER, MÊME QUAND LES DONNÉES DE L'APP SONT RANGÉES PROFOND.
 *
 * Vécu le 25/12/2026, deux essais sur un dossier sans historique : le juge validait, puis la fusion
 * échouait sur « fatal: '$GIT_DIR' too big » et l'écran disait « Travail NON fusionné ». Git pour
 * Windows refuse de peupler une copie dont le `.git` dépasse 220 caractères, `core.longpaths` compris.
 *
 * Vrais dépôts git en tmp : même budget que les autres fichiers `worktree-manager.*`.
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

afterEach(nettoyerRacines)

const RUN = 'run-4d41dc2d38f7-1'

describe('WorktreeManager — données de l’app rangées dans un dossier profond', () => {
  // Les longueurs des deux essais. À 180, seul le rangement de la copie de l'agent reste à refaire.
  it.each([
    { longueur: 157, issue: 'merged' },
    { longueur: 180, issue: 'cleanup-pending' }
  ])('racine de $longueur caractères : le travail entre ($issue)', ({ longueur, issue }) => {
    const repo = tempRepo()
    const racine = mkdtempSync(join(tmpdir(), 'autowin-wmprofond-'))
    roots.push(racine)
    const profond = join(racine, 'd'.repeat(longueur - racine.length - 1))
    expect(profond).toHaveLength(longueur)
    const wm = new WorktreeManager({
      baseRepo: repo,
      worktreeRoot: profond,
      racineCopiesDeTaches: join(racine, 'copies-de-taches')
    })
    writeFileSync(join(wm.acquire(RUN), 'a.txt'), 'APRES\n')

    const res = wm.finalize(RUN)

    expect(res).toMatchObject({ outcome: issue })
    expect(readFileSync(join(repo, 'a.txt'), 'utf8').trim()).toBe('APRES')
    expect(git(repo, 'status', '--porcelain')).toBe('')
    expect(existsSync(wm.pathFor(RUN))).toBe(issue !== 'merged')
  })
})
