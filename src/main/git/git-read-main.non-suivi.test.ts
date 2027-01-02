import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'

const lances = vi.hoisted(() => vi.fn())
vi.mock('../gel/execution-hors-fil', async (original) => {
  const reel = await original<typeof import('../gel/execution-hors-fil')>()
  return {
    ...reel,
    execFileHorsFil: (...args: Parameters<typeof reel.execFileHorsFil>) => {
      lances(args[1])
      return reel.execFileHorsFil(...args)
    }
  }
})
const { readNoIndexGitDiff } = await import('./git-read-main')

/*
 * Un dossier de jeu portait 1 370 images et fiches pas encore suivies : autant de lancements de git au
 * premier relevé, sur un poste où un seul coûtait plusieurs secondes.
 */
let racine = ''
beforeAll(() => {
  racine = mkdtempSync(join(tmpdir(), 'autowin-non-suivi-'))
  execFileSync('git', ['init', '-q'], { cwd: racine })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: racine })
  mkdirSync(join(racine, 'sous'))
  const poser = (nom: string, contenu: string | Buffer): void =>
    writeFileSync(join(racine, nom), contenu)
  poser('image.webp', Buffer.from([82, 73, 0, 1, 2, 255]))
  poser('sous/fiche.import', 'un\n\ndeux é\n')
  poser('une.txt', 'seule\n')
  poser('sans-fin.txt', 'un\ndeux')
  poser('vide.txt', '')
  poser('crlf.txt', 'un\r\ndeux\r\n')
  poser('avec espace.txt', 'un\n')
})
afterAll(() => supprimerArbre(racine))

const deGit = (chemin: string): string => {
  try {
    return execFileSync('git', ['diff', '--no-color', '--no-index', '--', '/dev/null', chemin], {
      cwd: racine,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (erreur) {
    return String((erreur as { stdout?: unknown }).stdout)
  }
}

describe('diff d’un fichier non suivi', () => {
  it.each(['image.webp', 'sous/fiche.import', 'une.txt', 'sans-fin.txt', 'vide.txt'])(
    '%s : le texte exact de git, sans lancer git',
    async (chemin) => {
      lances.mockClear()
      expect(await readNoIndexGitDiff(racine, chemin)).toBe(deGit(chemin))
      expect(lances).not.toHaveBeenCalled()
    }
  )

  it.each(['crlf.txt', 'avec espace.txt', 'sous/'])(
    '%s : git garde la main, son texte dépend de réglages ou d’un cas particulier',
    async (chemin) => {
      lances.mockClear()
      expect(await readNoIndexGitDiff(racine, chemin)).toBe(deGit(chemin))
      expect(lances).toHaveBeenCalledTimes(1)
    }
  )
})
