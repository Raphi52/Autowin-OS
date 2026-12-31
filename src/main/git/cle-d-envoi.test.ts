import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { FICHIER_DES_CLES, depotDeLAdresse, distantDuPush, envDeLaCleDEnvoi } from './cle-d-envoi'
import { defaultGitRunner } from '../runs/run-autoclose'

let racine: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'cle-envoi-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  supprimerArbre(racine)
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
    // Port local fermé : la connexion est refusée sur place, rien ne sort du poste.
    git('remote', 'add', 'origin', 'ssh://git@127.0.0.1:1/moi/depot.git')
    vi.stubEnv('APPDATA', racine)
    execFileSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(donnees)})`])
    regler({ '127.0.0.1/moi/depot': cle() }, donnees)
    // La trace de git dit la commande ssh lancée. Un faux ssh en tête du PATH ne la verrait pas : hors
    // d'un terminal Git Bash, donc dans l'app, `cmd/git.exe` remet ses propres outils devant.
    const trace = join(racine, 'trace.txt')
    vi.stubEnv('GIT_TRACE', trace.replace(/\\/gu, '/'))
    vi.stubEnv('GIT_SSH', undefined)
    vi.stubEnv('GIT_SSH_COMMAND', undefined)
    const sshLance = (): string => {
      const lignes = readFileSync(trace, 'utf8').split('\n')
      return lignes.filter((l) => /run_command:.*ssh.*127\.0\.0\.1/u.test(l)).join('\n')
    }
    const runGit = await defaultGitRunner()
    await expect(runGit(['push', 'origin', 'HEAD:refs/heads/main'], racine)).rejects.toThrow()
    expect(sshLance()).toContain('ma_cle')
    rmSync(trace)
    await expect(runGit(['ls-remote', 'origin'], racine)).rejects.toThrow()
    expect(sshLance()).not.toBe('')
    expect(sshLance()).not.toContain('ma_cle')
  })
})
