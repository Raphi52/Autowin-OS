import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileHorsFil } from '../gel/execution-hors-fil'

const DELAI_MS = 20_000

/**
 * Les fichiers des commits FAITS dans cette copie de travail, lus dans le journal de son HEAD.
 *
 * Le journal, et pas une comparaison à `origin/main` : il ignore le commit d'un collègue
 * ramené par une mise à jour, et il garde le travail déjà publié. Le dossier principal ne rend rien :
 * plusieurs fils y commitent, ses commits ne disent pas qui a travaillé. Git muet rend une liste vide.
 */
export async function fichiersCommitesIci(copie: string): Promise<string[]> {
  try {
    // Une copie de travail porte un FICHIER `.git` ; le dépôt principal, un dossier.
    if (!(await stat(join(copie, '.git'))).isFile()) return []
    const git = async (...args: string[]): Promise<string> =>
      (
        await execFileHorsFil('git', args, {
          cwd: copie,
          windowsHide: true,
          timeout: DELAI_MS,
          maxBuffer: 16 * 1024 * 1024
        })
      ).stdout
    const commits = (await git('log', '-g', '--format=%H %gs', 'HEAD'))
      .split('\n')
      .flatMap((ligne) => /^([0-9a-f]{40,64}) commit\b/.exec(ligne)?.[1] ?? [])
    if (commits.length === 0) return []
    const sortie = await git(
      'show',
      '--format=',
      '--name-only',
      '--no-renames',
      '-z',
      ...new Set(commits)
    )
    return [...new Set(sortie.split('\0').map((chemin) => chemin.trim()))].filter(Boolean)
  } catch {
    return []
  }
}
