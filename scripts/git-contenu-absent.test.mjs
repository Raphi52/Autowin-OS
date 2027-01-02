/**
 * Vécu le 2026-12-16 (conv-2596) : un commit au même titre qu'un commit publié, mais écrit autrement,
 * passait pour un doublon. Seules ses lignes jamais publiées disaient l'écart.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { comparerAuPublie } from './git-contenu-absent.mjs'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer'

const aNettoyer = []
afterEach(() => {
  while (aNettoyer.length) supprimerArbre(aNettoyer.pop())
})

function dossier(prefixe) {
  const dir = mkdtempSync(join(tmpdir(), prefixe))
  aNettoyer.push(dir)
  return dir
}

function depot() {
  const dir = dossier('contenu-absent-')
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  const ecrire = (f, c) => writeFileSync(join(dir, f), c)
  const commit = (m) => {
    git('add', '-A')
    git('commit', '-q', '-m', m)
  }
  ecrire('a.ts', 'ligne de départ\n')
  commit('base')
  const comparer = (...porteurs) => comparerAuPublie({ depot: dir, base: 'main', porteurs })
  return { git, ecrire, commit, comparer }
}

describe('comparerAuPublie', () => {
  it('même titre, écriture différente : les lignes jamais publiées ressortent', () => {
    const d = depot()
    d.git('switch', '-q', '-c', 'essai')
    d.ecrire('a.ts', 'ligne de départ\navocat par la liste\n')
    d.commit('feat: avocats')
    d.git('switch', '-q', 'main')
    d.ecrire('a.ts', 'ligne de départ\navocat par la table\n')
    d.commit('feat: avocats')
    const [r] = d.comparer('essai')
    expect(r.jamais).toEqual([{ fichier: 'a.ts', texte: 'avocat par la liste' }])
  })

  it('un porteur sans ancêtre commun avec la base est jugé en entier, sans arrêter la comparaison des autres', () => {
    const d = depot()
    d.git('switch', '-q', '--orphan', 'sans-souche')
    d.ecrire('a.ts', 'ligne de départ\nligne jamais publiée\n')
    d.commit('travail préservé')
    d.git('switch', '-q', '-c', 'essai', 'main')
    d.ecrire('a.ts', 'ligne de départ\nautre travail\n')
    d.commit('essai')
    const [orphelin, essai] = d.comparer('sans-souche', 'essai')
    expect(orphelin.jamais).toEqual([{ fichier: 'a.ts', texte: 'ligne jamais publiée' }])
    expect(orphelin.souche).toBe('aucune')
    expect(essai.jamais).toEqual([{ fichier: 'a.ts', texte: 'autre travail' }])
  })

  it('en ligne dans un autre fichier, ou publié puis réécrit : jamais 0', () => {
    const d = depot()
    d.git('switch', '-q', '-c', 'essai')
    d.ecrire('a.ts', 'ligne de départ\n  première version\nligne gardée\n')
    d.commit('travail')
    d.git('switch', '-q', 'main')
    d.ecrire('a.ts', 'ligne de départ\npremière version\n')
    d.ecrire('b.ts', 'ligne gardée\n')
    d.commit('repris')
    d.ecrire('a.ts', 'ligne de départ\nseconde version\n')
    d.commit('réécrit')
    const [r] = d.comparer('essai')
    expect(r).toMatchObject({ ajouts: 2, enLigne: 1, reecrites: 1, jamais: [] })
  })

  it('copie de travail : le non commité et le fichier neuf comptent', () => {
    const d = depot()
    const copie = join(dossier('contenu-absent-copie-'), 'copie')
    d.git('worktree', 'add', '-q', '--detach', copie)
    writeFileSync(join(copie, 'a.ts'), 'ligne de départ\nmodifié sans commit\n')
    writeFileSync(join(copie, 'neuf é.ts'), 'fichier jamais suivi\n')
    const [r] = d.comparer(copie)
    expect(r.nom).toBe('copie')
    expect(r.jamais).toEqual([
      { fichier: 'a.ts', texte: 'modifié sans commit' },
      { fichier: 'neuf é.ts', texte: 'fichier jamais suivi' }
    ])
  })

  // Vécu le 2026-12-21 (conv-3026) : 33 branches de sauvegarde portaient des lignes « jamais publiées ». Sans l'état
  // de leurs fichiers sur la base, un écran retiré exprès et un travail perdu se lisaient pareil.
  it('état de chaque fichier aux lignes jamais publiées : présent, supprimé de la base ou jamais dedans', () => {
    const d = depot()
    d.ecrire('retire.ts', 'écran publié\n')
    d.commit('écran')
    d.git('switch', '-q', '-c', 'essai')
    d.ecrire('a.ts', 'ligne de départ\najout dans un fichier vivant\n')
    d.ecrire('retire.ts', 'écran publié\najout sur un écran retiré\n')
    d.ecrire('neuf.ts', 'fichier jamais publié\n')
    d.commit('travail')
    d.git('switch', '-q', 'main')
    d.git('rm', '-q', 'retire.ts')
    d.commit('retrait de l’écran')
    const suppression = d.git('rev-parse', 'HEAD')
    const [r] = d.comparer('essai')
    expect(r.fichiers).toEqual({
      'a.ts': { etat: 'present' },
      'retire.ts': { etat: 'supprime', commit: suppression, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      'neuf.ts': { etat: 'jamais' }
    })
  })
})
