import { describe, expect, it } from 'vitest'
import { adresseDistanteDeConfig, sansIdentifiants } from './git-read'

/*
 * L'ADRESSE DU DÉPÔT DANS L'ONGLET GIT (demande du 2026-12-08 : « dans Chat > Fichiers > Git je
 * veux l'url du repo »). Lue dans le fichier `config` du dépôt, sans processus git.
 */
describe('adresseDistanteDeConfig', () => {
  const config = [
    '[core]',
    '\trepositoryformatversion = 0',
    '[remote "amont"]',
    '\turl = https://github.com/amont/projet.git',
    '\tfetch = +refs/heads/*:refs/remotes/amont/*',
    '[remote "origin"]',
    '\turl = https://github.com/equipe/projet.git',
    '[branch "main"]',
    '\tremote = origin',
    '[branch "suivi-amont"]',
    '\tremote = amont'
  ].join('\r\n')

  it('prend le distant de la branche courante', () => {
    expect(adresseDistanteDeConfig(config, 'main')).toBe('https://github.com/equipe/projet.git')
    expect(adresseDistanteDeConfig(config, 'suivi-amont')).toBe(
      'https://github.com/amont/projet.git'
    )
  })

  it('sans distant pour la branche (nouvelle branche, HEAD détachée) : origin', () => {
    expect(adresseDistanteDeConfig(config, '(detached)')).toBe(
      'https://github.com/equipe/projet.git'
    )
  })

  it('sans origin : le premier distant déclaré ; sans distant : rien', () => {
    expect(adresseDistanteDeConfig('[remote "seul"]\n url = git@github.com:a/b.git', 'main')).toBe(
      'git@github.com:a/b.git'
    )
    expect(adresseDistanteDeConfig('[core]\n bare = false', 'main')).toBeUndefined()
    expect(adresseDistanteDeConfig('', 'main')).toBeUndefined()
  })

  it('lit guillemets, commentaires, casse des clés et ancienne forme [remote.origin]', () => {
    expect(
      adresseDistanteDeConfig(
        '# commentaire\n[Remote "origin"]\n  URL = "https://h/x.git" ; note',
        'main'
      )
    ).toBe('https://h/x.git')
    expect(adresseDistanteDeConfig('[remote.origin]\nurl=https://h/y.git', 'main')).toBe(
      'https://h/y.git'
    )
  })

  it("n'affiche jamais un jeton collé dans l'adresse", () => {
    const avecJeton = '[remote "origin"]\n url = https://moi:jeton-fictif-123@github.com/a/b.git'
    expect(adresseDistanteDeConfig(avecJeton, 'main')).toBe('https://github.com/a/b.git')
  })
})

describe('sansIdentifiants', () => {
  it('retire utilisateur et jeton des adresses http(s)', () => {
    expect(
      sansIdentifiants('https://Organisation@dev.azure.com/Organisation/Projet/_git/Depot')
    ).toBe('https://dev.azure.com/Organisation/Projet/_git/Depot')
    expect(sansIdentifiants('http://u:p@h/r.git')).toBe('http://h/r.git')
  })

  it("garde l'utilisateur d'une adresse ssh, nécessaire pour s'en servir", () => {
    expect(sansIdentifiants('git@github.com:a/b.git')).toBe('git@github.com:a/b.git')
    expect(sansIdentifiants('ssh://git@h/r.git')).toBe('ssh://git@h/r.git')
  })
})
