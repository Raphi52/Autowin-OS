import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  depotPrincipalSurDisque,
  estDansUnDepotGit,
  racineGitSurDisque,
  shaHeadSurDisque
} from './depot-git'

const temporaires: string[] = []
const dossierTemp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'depot-git-'))
  temporaires.push(d)
  return d
}
afterEach(() => {
  for (const d of temporaires.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('estDansUnDepotGit', () => {
  it('reconnait la racine d un depot', () => {
    const racine = dossierTemp()
    mkdirSync(join(racine, '.git'))
    expect(estDansUnDepotGit(racine)).toBe(true)
  })

  it('reconnait un SOUS-DOSSIER d un depot comme depot', () => {
    const racine = dossierTemp()
    mkdirSync(join(racine, '.git'))
    const sous = join(racine, 'src', 'profond')
    mkdirSync(sous, { recursive: true })
    expect(estDansUnDepotGit(sous)).toBe(true)
  })

  it('reconnait une copie de travail isolee (.git fichier)', () => {
    const racine = dossierTemp()
    writeFileSync(join(racine, '.git'), 'gitdir: ailleurs\n')
    expect(estDansUnDepotGit(racine)).toBe(true)
  })

  it('rend false hors de tout depot', () => {
    const sous = join(dossierTemp(), 'a', 'b')
    mkdirSync(sous, { recursive: true })
    // Le dossier temporaire systeme n'est normalement dans aucun depot.
    expect(estDansUnDepotGit(sous)).toBe(false)
  })
})

/** Écrit `fichiers` (chemin relatif → contenu) sous un dossier neuf, et rend ce dossier. */
function poser(fichiers: Record<string, string>): string {
  const racine = dossierTemp()
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(racine, chemin)), { recursive: true })
    writeFileSync(join(racine, chemin), contenu)
  }
  return racine
}
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

describe('racineGitSurDisque et depotPrincipalSurDisque', () => {
  it('remontent au dépôt, et ne trouvent rien ailleurs', () => {
    const racine = poser({ '.git/HEAD': '', 'src/x/a.ts': '' })
    expect(racineGitSurDisque(join(racine, 'src', 'x'))).toBe(racine)
    expect(depotPrincipalSurDisque(join(racine, 'src', 'x'))).toBe(racine)
    expect(racineGitSurDisque(dossierTemp())).toBeUndefined()
    expect(depotPrincipalSurDisque(dossierTemp())).toBeUndefined()
  })

  it('une copie liée désigne son dépôt, même par un chemin relatif ; un dossier git nu, lui-même', () => {
    const racine = poser({
      'depot/.git/worktrees/c/commondir': '../..\n',
      'depot/copies/c/.git': 'gitdir: ../../.git/worktrees/c\n',
      'nu.data/worktrees/d/commondir': '../..\n',
      'd/.git': 'gitdir: ../nu.data/worktrees/d\n'
    })
    expect(depotPrincipalSurDisque(join(racine, 'depot', 'copies', 'c'))).toBe(
      join(racine, 'depot')
    )
    expect(depotPrincipalSurDisque(join(racine, 'd'))).toBe(join(racine, 'nu.data'))
  })

  it('un `.git` illisible ne désigne rien, au lieu du dépôt qui l’entoure', () => {
    const racine = poser({ '.git/HEAD': SHA_A, 'copie/.git': 'autre chose' })
    expect(depotPrincipalSurDisque(join(racine, 'copie'))).toBeUndefined()
    expect(shaHeadSurDisque(join(racine, 'copie'))).toBe('')
  })
})

describe('shaHeadSurDisque', () => {
  const tete = (fichiers: Record<string, string>): string => shaHeadSurDisque(poser(fichiers))

  it('lit un HEAD détaché, une référence en fichier, puis une référence groupée', () => {
    expect(tete({ '.git/HEAD': `${SHA_A}\n` })).toBe(SHA_A)
    const surMain = { '.git/HEAD': 'ref: refs/heads/main\n' }
    const groupees = `# pack-refs\n${SHA_A} refs/heads/autre\n${SHA_B} refs/heads/main\n`
    expect(tete({ ...surMain, '.git/refs/heads/main': `${SHA_A}\n` })).toBe(SHA_A)
    expect(tete({ ...surMain, '.git/packed-refs': groupees })).toBe(SHA_B)
    // Le fichier est plus récent que le groupe.
    expect(
      tete({ ...surMain, '.git/refs/heads/main': `${SHA_A}\n`, '.git/packed-refs': groupees })
    ).toBe(SHA_A)
  })

  it('d’une copie liée, lit la référence dans le dossier git commun', () => {
    const racine = poser({
      'depot/.git/worktrees/c/HEAD': 'ref: refs/heads/essai\n',
      'depot/.git/worktrees/c/commondir': '../..\n',
      'depot/.git/refs/heads/essai': SHA_B,
      'c/.git': 'gitdir: ../depot/.git/worktrees/c\n'
    })
    expect(shaHeadSurDisque(join(racine, 'c'))).toBe(SHA_B)
  })

  it.each<[string, Record<string, string>]>([
    ['hors dépôt', {}],
    ['sans HEAD', { '.git/config': '' }],
    ['HEAD abîmé', { '.git/HEAD': 'abc' }],
    ['branche sans commit', { '.git/HEAD': 'ref: refs/heads/main' }],
    ['référence abîmée', { '.git/HEAD': 'ref: refs/heads/main', '.git/refs/heads/main': 'abc' }],
    [
      'groupe abîmé',
      { '.git/HEAD': 'ref: refs/heads/main', '.git/packed-refs': 'abc refs/heads/main\n\n' }
    ]
  ])('rend une chaîne vide : %s', (_cas, fichiers) => {
    expect(tete(fichiers)).toBe('')
  })
})
