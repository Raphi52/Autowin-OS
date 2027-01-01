import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { applyUpdate, type GitRunner } from './git-update'

/**
 * VÉCU LE 2026-10-25 (conv-178) : trois clics sur « Fusionner origin/main », et jamais le bouton
 * « Faire réparer ». `git merge` écrivait des centaines de fichiers DANS le dossier d'où tourne
 * l'interface (serveur de développement), avant de buter sur 4 conflits et d'être annulé. Le
 * serveur rechargeait la page 27 à 40 fois pendant ce temps : la page qui attendait la réponse
 * n'existait plus, et l'échec n'était affiché par personne.
 *
 * D'où la règle testée ici sur un VRAI dépôt : un conflit se détecte AVANT d'écrire (fusion simulée
 * par `git merge-tree`), et aucun fichier du dossier de travail n'est touché. La preuve est la DATE
 * des fichiers : une fusion lancée puis annulée remet le même contenu, mais réécrit le fichier.
 */

const dossiers: string[] = []
afterEach(() => {
  while (dossiers.length) supprimerArbre(dossiers.pop()!)
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

function ecrire(cwd: string, fichier: string, contenu: string): void {
  writeFileSync(join(cwd, fichier), contenu, 'utf8')
}

/** Un « origin » et un clone qui ont chacun commité de leur côté, comme `main` le 2026-10-25. */
function deuxHistoires(conflit: boolean): { clone: string } {
  const racine = mkdtempSync(join(tmpdir(), 'maj-conflit-'))
  dossiers.push(racine)
  const origine = join(racine, 'origine')
  execFileSync('git', ['init', '-q', '-b', 'main', origine], { windowsHide: true })
  // Fins de ligne telles quelles : un `core.autocrlf` global (Windows) changerait le contenu lu.
  git(origine, 'config', 'core.autocrlf', 'false')
  git(origine, 'config', 'user.name', 'equipe')
  git(origine, 'config', 'user.email', 'equipe@exemple.test')
  ecrire(origine, 'partage.txt', 'ligne commune\n')
  ecrire(origine, 'equipe.txt', 'version 1\n')
  git(origine, 'add', '.')
  git(origine, 'commit', '-q', '-m', 'depart')

  const clone = join(racine, 'clone')
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', origine, clone], {
    windowsHide: true
  })
  git(clone, 'config', 'user.name', 'moi')
  git(clone, 'config', 'user.email', 'moi@exemple.test')

  // L'équipe : un fichier qu'elle seule touche (la fusion l'écrirait), et la ligne partagée.
  ecrire(origine, 'equipe.txt', 'version 2\n')
  if (conflit) ecrire(origine, 'partage.txt', 'ligne de l equipe\n')
  git(origine, 'commit', '-q', '-am', 'travail de l equipe')

  // Moi : la MÊME ligne autrement (conflit), ou un fichier à moi (aucun conflit).
  if (conflit) ecrire(clone, 'partage.txt', 'ma ligne\n')
  else ecrire(clone, 'moi.txt', 'mon travail\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-q', '-m', 'mon travail')
  git(clone, 'fetch', '-q')
  return { clone }
}

/** Date ancienne posée sur les fichiers : toute réécriture la remplace par l'heure courante. */
const AUTREFOIS = new Date('2020-01-01T00:00:00Z')

function vieillir(clone: string, fichiers: string[]): void {
  for (const f of fichiers) utimesSync(join(clone, f), AUTREFOIS, AUTREFOIS)
}

function dateDe(clone: string, fichier: string): number {
  return statSync(join(clone, fichier)).mtimeMs
}

describe('mise à jour en conflit — détectée AVANT d’écrire le moindre fichier', () => {
  it('refuse sans toucher au dossier de travail, et nomme les fichiers en conflit', async () => {
    const { clone } = deuxHistoires(true)
    vieillir(clone, ['partage.txt', 'equipe.txt'])
    const tete = git(clone, 'rev-parse', 'HEAD').trim()

    const r = await applyUpdate(clone, { strategy: 'merge' }, undefined, async () => {})

    // D'abord ce que voyait l'utilisateur : AUCUN fichier réécrit — c'est ce qui rechargeait la page.
    expect(dateDe(clone, 'equipe.txt')).toBe(AUTREFOIS.getTime())
    expect(dateDe(clone, 'partage.txt')).toBe(AUTREFOIS.getTime())
    expect(readFileSync(join(clone, 'partage.txt'), 'utf8')).toBe('ma ligne\n')
    // Aucune fusion n'a été OUVERTE : pas de MERGE_HEAD, la tête n'a pas bougé.
    expect(existsSync(join(clone, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(git(clone, 'rev-parse', 'HEAD').trim()).toBe(tete)
    // Et l'échec DIT quoi : les fichiers en conflit, et la garantie que rien n'a bougé.
    expect(r.ok).toBe(false)
    expect(r.strategy).toBe('merge')
    expect(r.conflits).toEqual(['partage.txt'])
    expect(r.error).toContain('partage.txt')
    expect(r.error).toContain('INTACT')
  })

  it('la même simulation garde le rebase : aucune réécriture quand la fin entrerait en conflit', async () => {
    const { clone } = deuxHistoires(true)
    vieillir(clone, ['partage.txt', 'equipe.txt'])

    const r = await applyUpdate(clone, { strategy: 'rebase' }, undefined, async () => {})

    expect(r).toMatchObject({ ok: false, strategy: 'rebase', conflits: ['partage.txt'] })
    expect(existsSync(join(clone, '.git', 'rebase-merge'))).toBe(false)
    expect(dateDe(clone, 'equipe.txt')).toBe(AUTREFOIS.getTime())
  })

  it('sans conflit, la fusion a bien lieu (la simulation ne bloque que ce qui échouerait)', async () => {
    const { clone } = deuxHistoires(false)

    const r = await applyUpdate(clone, { strategy: 'merge' }, undefined, async () => {})

    expect(r.ok).toBe(true)
    expect(readFileSync(join(clone, 'equipe.txt'), 'utf8')).toBe('version 2\n')
    expect(readFileSync(join(clone, 'moi.txt'), 'utf8')).toBe('mon travail\n')
  })

  it('un git trop ancien pour simuler (merge-tree refusé) retombe sur la fusion d’avant', async () => {
    const calls: string[] = []
    const run: GitRunner = async (args) => {
      const key = args.join(' ')
      calls.push(key)
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/x' }
      if (args[0] === 'merge-tree')
        throw Object.assign(new Error('usage: git merge-tree'), { code: 129, stdout: '' })
      return { stdout: '' }
    }

    const r = await applyUpdate('/r', { strategy: 'merge' }, run, async () => {})

    expect(r).toMatchObject({ ok: true, strategy: 'merge' })
    expect(calls).toContain('merge origin/main')
  })
})
