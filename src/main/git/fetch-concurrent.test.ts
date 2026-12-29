import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { rejouerFetchConcurrent } from './fetch-concurrent'
import { checkForUpdate, type GitRunner } from './git-update'

const COURSE =
  'Command failed: git fetch --quiet\nerror: fetching ref refs/remotes/origin/main failed: incorrect old value provided\n'

describe('rejouerFetchConcurrent', () => {
  it('relance le fetch battu par un autre', async () => {
    const lancer = vi.fn().mockRejectedValueOnce(new Error(COURSE)).mockResolvedValue('ok')
    expect(await rejouerFetchConcurrent(lancer, async () => {})).toBe('ok')
    expect(lancer).toHaveBeenCalledTimes(2)
  })

  it('ne relance pas une vraie panne', async () => {
    const lancer = vi.fn().mockRejectedValue(new Error('Could not resolve host: github.com'))
    await expect(rejouerFetchConcurrent(lancer, async () => {})).rejects.toThrow('resolve host')
    expect(lancer).toHaveBeenCalledTimes(1)
  })

  it('rend l’erreur de git quand la course persiste', async () => {
    const lancer = vi.fn().mockRejectedValue(new Error(COURSE))
    await expect(rejouerFetchConcurrent(lancer, async () => {})).rejects.toThrow('incorrect old')
    expect(lancer).toHaveBeenCalledTimes(3)
  })
})

describe('checkForUpdate pendant un autre fetch, sur un vrai dépôt', () => {
  let racine = ''
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' })
  }
  beforeAll(() => {
    racine = mkdtempSync(join(tmpdir(), 'aos-fetch-concurrent-'))
    git(racine, 'init', '-q', '--bare', '-b', 'main', 'origine.git')
    git(racine, 'clone', '-q', 'origine.git', 'auteur')
    const auteur = join(racine, 'auteur')
    git(auteur, 'config', 'user.email', 't@t')
    git(auteur, 'config', 'user.name', 't')
    git(auteur, 'commit', '-q', '--allow-empty', '-m', 'un')
    git(auteur, 'push', '-q', 'origin', 'HEAD:main')
    git(racine, 'clone', '-q', 'origine.git', 'poste')
  }, 60_000)
  afterAll(() => supprimerArbre(racine))

  it('aucune vérification simultanée ne montre d’erreur', async () => {
    const poste = join(racine, 'poste')
    const lancer: GitRunner = (args, cwd) =>
      new Promise((resolve, reject) =>
        execFile('git', args, { cwd, windowsHide: true }, (erreur, stdout) =>
          erreur ? reject(erreur) : resolve({ stdout })
        )
      )
    const erreurs: string[] = []
    for (let tour = 0; tour < 4; tour++) {
      git(join(racine, 'auteur'), 'commit', '-q', '--allow-empty', '-m', `tour ${tour}`)
      git(join(racine, 'auteur'), 'push', '-q', 'origin', 'HEAD:main')
      const statuts = await Promise.all([1, 2, 3].map(() => checkForUpdate(poste, lancer)))
      erreurs.push(...statuts.flatMap((statut) => (statut.error ? [statut.error] : [])))
    }
    expect(erreurs).toEqual([])
  }, 60_000)
})
