import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { depotModele, initSansExemples } from './depot-modele.test-helpers'

const racine = mkdtempSync(join(tmpdir(), 'autowin-copies-du-modele-'))
afterAll(() => supprimerArbre(racine))

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

let constructions = 0
const copier = depotModele((dir) => {
  constructions++
  initSansExemples(dir)
  mkdirSync(join(dir, 'src'))
  // Des noms de longueurs différentes : l'index aligne chaque entrée selon la sienne.
  for (const nom of ['a.txt', 'src/été.txt', 'src/nom-plus-long.txt']) {
    writeFileSync(join(dir, nom), `${nom}\n`)
  }
  git(dir, 'add', '-A')
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init')
})

it('chaque copie est un dépôt propre à elle, vu sans changement même par les dates seules', () => {
  const [une, autre] = ['une', 'autre'].map((nom) => join(racine, nom))
  copier(une)
  copier(autre)
  expect(constructions).toBe(1)
  // `diff-files` ne relit pas le contenu : une date fausse dans l'index suffirait à lister le fichier.
  expect(git(une, 'diff-files')).toBe('')

  writeFileSync(join(une, 'a.txt'), 'autre contenu\n')
  expect(git(une, 'diff-files', '--name-only')).toBe('a.txt')
  expect(git(autre, 'status', '--porcelain')).toBe('')
  expect(git(autre, 'fsck', '--strict')).toBe('')
})
