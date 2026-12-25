/**
 * /git (conv-150, 2026-12-13) : un porteur (commit perdu, branche de secours, copie de travail) se juge par son
 * CONTENU, pas par son message ni par un diff textuel. Chaque cas monte un vrai dépôt et vérifie le verdict.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { jugerPorteur, lignesUtiles, partPresente } from './porteur-present.mjs'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer'

const aNettoyer = []
afterEach(() => {
  while (aNettoyer.length) supprimerArbre(aNettoyer.pop())
})

function depot() {
  const dir = mkdtempSync(join(tmpdir(), 'porteur-present-'))
  aNettoyer.push(dir)
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'moi@poste')
  git('config', 'user.name', 'Moi')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(dir, 'a.ts'), 'export const a = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { dir, git }
}

describe('lignesUtiles / partPresente', () => {
  it('ignore les lignes vides, la ponctuation seule et les espaces de bord ; compare ligne à ligne, ordre libre', () => {
    expect(lignesUtiles('  const x = 1\n\n  });\n}\nreturn y // ok\r\n')).toEqual([
      'const x = 1',
      'return y // ok'
    ])
    const r = partPresente(['const x = 1', 'const z = 3'], 'const z = 3\n  const x = 1\n')
    expect(r).toEqual({ total: 2, presentes: 2, manquantes: [] })
    expect(partPresente(['const w = 4'], 'const x = 1').manquantes).toEqual(['const w = 4'])
  })
})

describe('jugerPorteur', () => {
  it('commit dont le contenu est arrivé autrement sur la cible (réécrit, autre ordre) : DOUBLON', () => {
    const { dir, git } = depot()
    git('switch', '-q', '-c', 'perdu')
    writeFileSync(join(dir, 'a.ts'), 'export const a = 1\nexport const b = 2\nexport const c = 3\n')
    git('commit', '-q', '-am', 'ajoute b et c')
    const perdu = git('rev-parse', 'HEAD')
    git('switch', '-q', 'main')
    writeFileSync(
      join(dir, 'a.ts'),
      'export const c = 3\nexport const a = 1\n// autre\nexport const b = 2\n'
    )
    git('commit', '-q', '-am', 'réécrit')
    const v = jugerPorteur({ depot: dir, cible: 'main', porteur: perdu })
    expect(v.verdict).toBe('DOUBLON')
    expect(v.presentes).toBe(v.total)
  })

  it('commit avec une ligne absente de la cible : A_LIRE, la ligne et son fichier nommés', () => {
    const { dir, git } = depot()
    git('switch', '-q', '-c', 'perdu')
    writeFileSync(join(dir, 'b.ts'), 'export const seule = 42\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'nouveau fichier')
    const perdu = git('rev-parse', 'HEAD')
    const v = jugerPorteur({ depot: dir, cible: 'main', porteur: perdu })
    expect(v.verdict).toBe('A_LIRE')
    expect(v.fichiers).toEqual([
      {
        chemin: 'b.ts',
        total: 1,
        presentes: 0,
        manquantes: ['export const seule = 42'],
        absentDeLaCible: true
      }
    ])
  })

  it('copie de travail : ses fichiers modifiés et non suivis, comparés à la cible ; une copie propre est VIDE', () => {
    const { dir, git } = depot()
    const copie = mkdtempSync(join(tmpdir(), 'porteur-copie-'))
    aNettoyer.push(copie)
    git('worktree', 'add', '-q', '--detach', join(copie, 'c'), 'main')
    const c = join(copie, 'c')
    expect(jugerPorteur({ depot: dir, cible: 'main', copie: c }).verdict).toBe('VIDE')
    writeFileSync(join(c, 'a.ts'), 'export const a = 1\nexport const neuf = 7\n')
    writeFileSync(join(c, 'note.md'), 'Une note jamais commitée.\n')
    const v = jugerPorteur({ depot: dir, cible: 'main', copie: c })
    expect(v.verdict).toBe('A_LIRE')
    expect(v.fichiers.map((f) => f.chemin).sort()).toEqual(['a.ts', 'note.md'])
    unlinkSync(join(c, 'note.md'))
    git('worktree', 'remove', '--force', c)
  })
})
