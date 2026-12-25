import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FICHIER_DES_CLES, depotDeLAdresse, distantDuPush, envDeLaCleDEnvoi } from './cle-d-envoi'

let racine: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'cle-envoi-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(racine, { recursive: true, force: true })
})

const regler = (contenu: unknown, dossier = racine): void =>
  writeFileSync(
    join(dossier, FICHIER_DES_CLES),
    typeof contenu === 'string' ? contenu : JSON.stringify(contenu)
  )
const cle = (nom = 'ma_cle'): string => {
  const chemin = join(racine, nom)
  writeFileSync(chemin, 'factice')
  return chemin
}

describe('la clé d’envoi propre à un dépôt', () => {
  it.each([
    'git@github.com:Moi/Mon-Depot',
    'git@github.com:Moi/Mon-Depot.git',
    'ssh://git@github.com/Moi/Mon-Depot.git',
    'ssh://git@github.com:22/Moi/Mon-Depot',
    'https://github.com/Moi/Mon-Depot.git',
    'https://jeton@github.com/Moi/Mon-Depot/'
  ])('%s désigne le même dépôt', (adresse) => {
    expect(depotDeLAdresse(adresse)).toBe('github.com/moi/mon-depot')
  })

  it.each(['C:/depots/projet.git', '/srv/depot.git', '../origin.git', ''])(
    'un distant sur disque (« %s ») n’a pas de clé',
    (adresse) => expect(depotDeLAdresse(adresse)).toBeUndefined()
  )

  it('sert la clé du dépôt nommé, et elle seule', () => {
    regler({ 'github.com/Moi/Depot': cle() })
    expect(envDeLaCleDEnvoi('git@github.com:moi/depot.git', racine).GIT_SSH_COMMAND).toMatch(
      /^ssh -i "[^"\\]+\/ma_cle" -o IdentitiesOnly=yes/u
    )
    expect(envDeLaCleDEnvoi('git@github.com:moi/autre.git', racine)).toEqual({})
  })

  it.each([
    ['clé disparue', { 'github.com/moi/depot': 'C:/absente/cle' }],
    ['chemin qui sortirait du shell', { 'github.com/moi/depot': 'x" ; rm -rf "$HOME' }],
    ['fichier abîmé', '{pas du json'],
    ['valeur d’un autre type', { 'github.com/moi/depot': 3 }]
  ])('%s : la clé du poste reste', (_cas, contenu) => {
    regler(contenu)
    expect(envDeLaCleDEnvoi('git@github.com:moi/depot', racine)).toEqual({})
  })

  it('le distant se lit après les options', () => {
    expect(distantDuPush(['push', '--quiet', 'origin', 'a:refs/heads/main'])).toBe('origin')
    expect(distantDuPush(['fetch', 'origin'])).toBeUndefined()
  })

  it('un vrai `git push` de l’app part avec cette clé, une lecture non', async () => {
    const donnees = join(racine, 'autowin-os')
    execFileSync('git', ['init', '--quiet', '-b', 'main', racine])
    const git = (...args: string[]): unknown => execFileSync('git', args, { cwd: racine })
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
    git('remote', 'add', 'origin', 'git@github.com:moi/depot.git')
    vi.stubEnv('APPDATA', racine)
    execFileSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(donnees)})`])
    regler({ 'github.com/moi/depot': cle() }, donnees)
    // Un faux ssh en tête du PATH note ses arguments : aucun réseau.
    const note = join(racine, 'ssh.txt').replace(/\\/gu, '/')
    writeFileSync(join(racine, 'ssh'), `#!/bin/sh\necho "$@" > "${note}"\nexit 1\n`, {
      mode: 0o755
    })
    vi.stubEnv('PATH', `${racine}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`)
    const { defaultGitRunner } = await import('../runs/run-autoclose')
    const runGit = await defaultGitRunner()
    await expect(runGit(['push', 'origin', 'HEAD:refs/heads/main'], racine)).rejects.toThrow()
    expect(readFileSync(note, 'utf8')).toContain('ma_cle')
    rmSync(note)
    await expect(runGit(['ls-remote', 'origin'], racine)).rejects.toThrow()
    expect(readFileSync(note, 'utf8')).not.toContain('ma_cle')
  })
})
