import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { envRaccourciNpx } from './claude'

const mod = resolve('mods/autowin')
const dossier = mkdtempSync(join(tmpdir(), 'raccourci-npx-'))
afterAll(() => supprimerArbre(dossier))

// Un outil installé dans le projet, et un faux `npx` qui dit quand on lui passe la main.
mkdirSync(join(dossier, 'node_modules', '.bin'), { recursive: true })
mkdirSync(join(dossier, 'sous', 'dossier'), { recursive: true })
mkdirSync(join(dossier, 'vrai'))
writeFileSync(
  join(dossier, 'node_modules', '.bin', 'outil'),
  '#!/bin/sh\necho "outil:$#:$1"\nexit 3\n',
  { mode: 0o755 }
)
writeFileSync(join(dossier, 'vrai', 'npx'), '#!/bin/sh\necho "vrai:$*"\nexit 4\n', { mode: 0o755 })

const bashDeGit = 'C:/Program Files/Git/bin/bash.exe'
const bash = process.platform === 'win32' ? bashDeGit : 'bash'
const jouer = (commande: string, cwd = dossier): { sortie: string; code: number | null } => {
  const r = spawnSync(bash, ['-c', `PATH="$RACINE/vrai:$PATH"; ${commande}`], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      // Hors du CLI, Bash ne lit que `BASH_ENV` : ici il ne sert qu'à charger le fichier.
      BASH_ENV: envRaccourciNpx(mod, {}).CLAUDE_ENV_FILE,
      RACINE: dossier.replace(/^([A-Za-z]):/, '/$1').replaceAll('\\', '/')
    }
  })
  return { sortie: r.stdout.trim(), code: r.status }
}

describe('raccourci npx des agents', () => {
  it('lance l’outil du projet, avec ses arguments et son code de sortie, même depuis un sous-dossier', () => {
    expect(jouer('npx outil "a b"')).toEqual({ sortie: 'outil:1:a b', code: 3 })
    expect(jouer('npx outil x', join(dossier, 'sous', 'dossier'))).toEqual({
      sortie: 'outil:1:x',
      code: 3
    })
  })

  it('rend la main au vrai npx pour une option, une version demandée ou un outil absent', () => {
    expect(jouer('npx -y outil')).toEqual({ sortie: 'vrai:-y outil', code: 4 })
    expect(jouer('npx outil@2')).toEqual({ sortie: 'vrai:outil@2', code: 4 })
    expect(jouer('npx absent z')).toEqual({ sortie: 'vrai:absent z', code: 4 })
    expect(jouer('set -u; npx')).toEqual({ sortie: 'vrai:', code: 4 })
  })

  it('ne pose rien sans mod, sans fichier, ou quand le poste a déjà le sien', () => {
    expect(envRaccourciNpx(undefined, {})).toEqual({})
    expect(envRaccourciNpx(mod, {}, () => false)).toEqual({})
    expect(envRaccourciNpx(mod, { CLAUDE_ENV_FILE: '/a/moi.sh' })).toEqual({})
  })

  it('jamais par BASH_ENV : le CLI refuserait les commandes longues', () => {
    expect(Object.keys(envRaccourciNpx(mod, {}))).toEqual(['CLAUDE_ENV_FILE'])
  })

  it('app empaquetée : vise la copie sur disque, que Bash sait lire', () => {
    const asar = 'C:/app/resources/app.asar/mods/autowin'
    expect(envRaccourciNpx(asar, {}, () => true).CLAUDE_ENV_FILE).toBe(
      'C:/app/resources/app.asar.unpacked/mods/autowin/runtime/raccourci-npx.sh'
    )
  })
})
