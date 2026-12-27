/**
 * LES LIGNES QU'UN FIL A COMMITÉES — la preuve de repli quand le journal des écritures n'a pas les lignes.
 *
 * Une écriture passée par le terminal laisse un chemin, sans empreinte de ligne : c'est le cas courant.
 * Le commit du fil, lui, porte `(conv-NNN)` et ses lignes exactes. Lecture seule, hors du fil principal ;
 * relue seulement quand la tête du dépôt bouge ou qu'un autre fil est demandé.
 */
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { empreinteCourte } from './fichiers-des-demandes'

export interface CommitDuFil {
  fil: string
  quand: number
  /** Les lignes ajoutées, par chemin en minuscules relatif au projet. */
  lignes: Map<string, Set<number>>
}

const DELAI_MAX_MS = 20_000
const LIGNES_PAR_PAQUET = 4_000
const DEBUT = '\u0001'

/** Lit `git log -p -U0`, sans tenir le processus principal plus de quelques millisecondes. */
export async function lireLesCommits(
  journal: string,
  voulus: ReadonlySet<string>,
  ceder: () => Promise<void> = () => new Promise((r) => setImmediate(r))
): Promise<CommitDuFil[]> {
  const commits: CommitDuFil[] = []
  let siennes: Set<number> | null = null
  let dansUnBloc = false
  let n = 0
  for (const ligne of journal.split('\n')) {
    n += 1
    if (n % LIGNES_PAR_PAQUET === 0) await ceder()
    if (ligne.startsWith(DEBUT)) {
      const [quand, sujet] = ligne.slice(1).split('\t', 2)
      const fil = [...(sujet ?? '').matchAll(/\((conv-\d+)\)/g)].at(-1)?.[1] ?? ''
      commits.push({ fil, quand: Number(quand) * 1000, lignes: new Map() })
      siennes = null
      dansUnBloc = false
    } else if (ligne.startsWith('diff --git ')) {
      siennes = null
      dansUnBloc = false
    } else if (ligne.startsWith('@@')) dansUnBloc = true
    else if (!dansUnBloc && ligne.startsWith('+++ b/')) {
      const chemin = ligne.slice(6).trimEnd().toLowerCase()
      siennes = voulus.has(chemin) ? new Set() : null
      if (siennes) commits.at(-1)?.lignes.set(chemin, siennes)
    } else if (dansUnBloc && siennes && ligne.startsWith('+'))
      siennes.add(empreinteCourte(exactLineFingerprint(ligne.slice(1).replace(/\r$/, ''))))
  }
  return commits
}

export function creerLecteurDesCommits(
  executer: typeof execFileHorsFil = execFileHorsFil
): (
  dossier: string,
  fils: readonly string[],
  voulus: ReadonlySet<string>
) => Promise<CommitDuFil[]> {
  const memoire = new Map<string, { signature: string; commits: CommitDuFil[] }>()
  return async (dossier, fils, voulus) => {
    if (!fils.length) return []
    const git = async (...args: string[]): Promise<string> =>
      (
        await executer('git', ['-c', 'core.quotepath=off', ...args], {
          cwd: dossier,
          encoding: 'utf8',
          windowsHide: true,
          timeout: DELAI_MAX_MS,
          maxBuffer: 64 * 1024 * 1024
        })
      ).stdout
    try {
      const tete = (await git('rev-parse', 'HEAD')).trim()
      const signature = JSON.stringify([tete, [...fils].sort(), [...voulus].sort()])
      const connu = memoire.get(dossier)
      if (connu?.signature === signature) return connu.commits
      const journal = await git(
        'log',
        'HEAD',
        '--no-merges',
        '--fixed-strings',
        ...fils.map((fil) => `--grep=(${fil})`),
        `--format=${DEBUT}%at%x09%s`,
        '-p',
        '-U0',
        '--no-color',
        '--no-ext-diff',
        '--no-renames',
        '--relative'
      )
      const commits = await lireLesCommits(journal, voulus)
      memoire.set(dossier, { signature, commits })
      return commits
    } catch {
      // Pas un dépôt git, ou git trop lent : la part de ces demandes reste inconnue.
      return []
    }
  }
}
