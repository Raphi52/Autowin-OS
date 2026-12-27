import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type {
  ExclusionDeLHistorique,
  HistoriqueLocalCree,
  RaisonDExclusion
} from '../../shared/historique-local'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { detectSecret } from '../runs/run-autoclose'
import { racineGitSurDisque } from './depot-git'

/**
 * CRÉER L'HISTORIQUE LOCAL D'UN DOSSIER SANS GIT : au lancement d'un agent qui doit y écrire
 * (`runTask`, `src/main/app/os.ts`), ou au clic. Jamais d'office si l'utilisateur a refusé tout commit.
 *
 * Sans dépôt, aucun agent ne peut démarrer (« Isolation bloquée ») et un fichier réservé par un fil
 * n'est jamais vu comme enregistré : il reste bloqué 30 min. Un `git init` et un premier
 * commit suffisent. Rien n'est envoyé : aucun distant n'est créé.
 *
 * Le dossier appartient à l'utilisateur : ses fichiers ne sont ni modifiés ni déplacés, son
 * `.gitignore` n'est pas touché (les exclusions vont dans `.git/info/exclude`), et un échec retire le
 * seul `.git` que CET appel a créé.
 */

/** Au-delà, un fichier reste hors de l'historique : git garde chaque version pour toujours. */
export const TAILLE_MAX_OCTETS = 20 * 1024 * 1024
/** Dossiers de dépendances, reconstruits par un outil. */
const DEPENDANCES = ['node_modules/', '.venv/', '__pycache__/']
const NOM_SECRET =
  /^(?:\.env.*|\.dev\.vars.*|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|key|ppk|pfx|p12|jks|keystore))$/i
const DELAI_COURT_MS = 30_000
const DELAI_ENREGISTREMENT_MS = 10 * 60_000
const TRANCHE = 1024 * 1024
const RECOUVREMENT = 512
const LECTURES_SIMULTANEES = 8

export type GitDuDossier = (args: readonly string[], delaiMs: number) => Promise<string>

/** Les réglages d'un appelant (`GIT_DIR`…) désigneraient un AUTRE dépôt : on les retire. */
function environnementSansDepot(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const nom of Object.keys(env)) {
    if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|PREFIX)$/i.test(nom))
      delete env[nom]
  }
  return env
}

export function gitDans(dossier: string): GitDuDossier {
  return async (args, timeout) => {
    try {
      const { stdout } = await execFileHorsFil('git', ['-c', 'core.longpaths=true', ...args], {
        cwd: dossier,
        env: environnementSansDepot(),
        timeout,
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true
      })
      return stdout
    } catch (erreur) {
      const e = erreur as Error & { stderr?: string; killed?: boolean }
      if (e.killed) throw new Error(`git arrêté, délai de ${timeout / 1000} s dépassé`)
      throw new Error(e.stderr?.trim() || e.message)
    }
  }
}

const cle = (chemin: string): string => resolve(chemin).toLowerCase()

/** Pourquoi ce dossier ne doit jamais devenir un dépôt, ou `undefined`. Pur. */
export function dossierInterdit(dossier: string, maison = homedir()): string | undefined {
  const vise = resolve(dossier)
  const parent = dirname(vise)
  if (parent === vise) return 'c’est la racine d’un disque'
  if (cle(vise) === cle(maison)) return 'c’est ton dossier utilisateur entier'
  if (cle(maison).startsWith(`${cle(vise)}${sep}`)) return 'il contient ton dossier utilisateur'
  // `Desktop` sur le disque, même en français ; OneDrive le déplace sous son propre dossier.
  if (
    /^(?:desktop|bureau)$/i.test(basename(vise)) &&
    (cle(parent) === cle(maison) || cle(dirname(parent)) === cle(maison))
  )
    return 'c’est ton Bureau entier'
  return undefined
}

/** Un chemin exact, écrit comme motif d'exclusion git ancré à la racine. */
export function motifDExclusion(chemin: string): string {
  return `/${chemin.replace(/[\\*?[\]]/g, '\\$&')}`
}

/** Le fichier porte-t-il un secret ? Lu par tranches, pour ne pas tenir la fenêtre sur un gros texte. */
async function contientUnSecret(chemin: string): Promise<boolean> {
  const octets = await readFile(chemin)
  const utf16 = octets.length > 1 && octets[0] === 0xff && octets[1] === 0xfe
  if (!utf16 && octets.subarray(0, 8000).includes(0)) return false
  for (let debut = 0; debut < octets.length; debut += TRANCHE) {
    const tranche = octets.subarray(Math.max(0, debut - RECOUVREMENT), debut + TRANCHE)
    if (detectSecret(tranche.toString(utf16 ? 'utf16le' : 'utf8'))) return true
    if (octets.length > TRANCHE) await new Promise((suite) => setImmediate(suite))
  }
  return false
}

async function raisonDExclure(
  dossier: string,
  chemin: string
): Promise<RaisonDExclusion | undefined> {
  // git rend un dossier (`x/`) au lieu de ses fichiers quand ce dossier est lui-même un dépôt.
  if (chemin.endsWith('/')) return 'depot-imbrique'
  if (NOM_SECRET.test(basename(chemin))) return 'secret'
  try {
    const infos = await lstat(join(dossier, chemin))
    if (!infos.isFile()) return undefined
    if (infos.size > TAILLE_MAX_OCTETS) return 'trop-gros'
    return (await contientUnSecret(join(dossier, chemin))) ? 'secret' : undefined
  } catch {
    return 'illisible'
  }
}

/**
 * La raison de chaque chemin, dans l'ordre. Mesuré sur 4 200 fichiers (330 Mo) : 414 s un par un, 6 s
 * à huit : le temps passait à attendre chaque lecture. Huit bornent aussi la mémoire (160 Mo).
 */
async function raisonsDExclure(
  dossier: string,
  chemins: readonly string[]
): Promise<Array<RaisonDExclusion | undefined>> {
  const raisons: Array<RaisonDExclusion | undefined> = new Array(chemins.length)
  let prochain = 0
  const lecteur = async (): Promise<void> => {
    while (prochain < chemins.length) {
      const rang = prochain++
      raisons[rang] = await raisonDExclure(dossier, chemins[rang])
    }
  }
  await Promise.all(Array.from({ length: LECTURES_SIMULTANEES }, lecteur))
  return raisons
}

async function identiteDeSecours(git: GitDuDossier): Promise<string[]> {
  const reglee = (nom: string): Promise<boolean> =>
    git(['config', nom], DELAI_COURT_MS).then(
      (valeur) => valeur.trim() !== '',
      () => false
    )
  if ((await reglee('user.name')) && (await reglee('user.email'))) return []
  // Pour ce seul commit : aucun réglage git n'est écrit.
  return ['-c', 'user.name=Autowin', '-c', 'user.email=autowin@localhost']
}

const lignesNul = (sortie: string): string[] => sortie.split('\0').filter(Boolean)

async function enregistrer(dossier: string, git: GitDuDossier): Promise<HistoriqueLocalCree> {
  // Sans modèle : un modèle réglé sur le poste poserait ses crochets dans ce dépôt.
  await git(['init', '-q', '--template=', '--initial-branch=main'], DELAI_COURT_MS)
  const gitDir = join(dossier, '.git')
  const fichierDExclusions = join(gitDir, 'info', 'exclude')
  await mkdir(dirname(fichierDExclusions), { recursive: true })
  await writeFile(fichierDExclusions, `${DEPENDANCES.join('\n')}\n`, 'utf8')

  const dependances = await git(
    [
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--directory',
      ...DEPENDANCES.flatMap((motif) => ['-x', motif])
    ],
    DELAI_ENREGISTREMENT_MS
  )
  const exclus: ExclusionDeLHistorique[] = lignesNul(dependances).map((chemin) => ({
    chemin,
    raison: 'dependances'
  }))

  const gardes: string[] = []
  const trouves = await git(
    ['ls-files', '-z', '--others', '--exclude-standard'],
    DELAI_ENREGISTREMENT_MS
  )
  const chemins = lignesNul(trouves)
  const raisons = await raisonsDExclure(dossier, chemins)
  chemins.forEach((chemin, rang) => {
    const raison = raisons[rang]
    if (raison) exclus.push({ chemin, raison })
    else gardes.push(chemin)
  })

  await writeFile(
    fichierDExclusions,
    [
      '# Écrit par Autowin à la création de cet historique local.',
      ...DEPENDANCES,
      '.env*',
      '.dev.vars*',
      ...exclus.filter((e) => e.raison !== 'dependances').map((e) => motifDExclusion(e.chemin)),
      ''
    ].join('\n'),
    'utf8'
  )

  if (gardes.length > 0) {
    // La liste EXACTE, et non `add -A` : un `!.env` du `.gitignore` passerait devant nos exclusions.
    const liste = join(gitDir, 'autowin-premier-commit')
    await writeFile(liste, gardes.join('\0'), 'utf8')
    await git(
      ['--literal-pathspecs', 'add', `--pathspec-from-file=${liste}`, '--pathspec-file-nul'],
      DELAI_ENREGISTREMENT_MS
    )
    await supprimerArbreAsync(liste)
  }
  await git(
    [
      ...(await identiteDeSecours(git)),
      ...['-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'],
      ...['-c', `core.hooksPath=${join(gitDir, 'aucun-crochet')}`],
      ...['commit', '-q', '--allow-empty', '-m', 'Historique local créé par Autowin']
    ],
    DELAI_ENREGISTREMENT_MS
  )
  return { dossier, dejaLa: false, fichiers: gardes.length, exclus }
}

async function creer(dossier: string, git: GitDuDossier): Promise<HistoriqueLocalCree> {
  const interdit = dossierInterdit(dossier)
  if (interdit) throw new Error(`Aucun historique créé dans ${dossier} : ${interdit}.`)
  const racine = racineGitSurDisque(dossier)
  if (racine) {
    const dotGit = join(racine, '.git')
    try {
      await git([`--git-dir=${dotGit}`, 'rev-parse', '--git-dir'], DELAI_COURT_MS)
    } catch (erreur) {
      const cause = erreur instanceof Error ? erreur.message : String(erreur)
      throw new Error(
        `${dotGit} existe mais git ne sait pas le lire. Je n’y ai pas touché. ${cause}`
      )
    }
    return { dossier, dejaLa: true, fichiers: 0, exclus: [] }
  }
  try {
    return await enregistrer(dossier, git)
  } catch (erreur) {
    const cause = erreur instanceof Error ? erreur.message : String(erreur)
    const reste = await supprimerArbreAsync(join(dossier, '.git')).then(
      () => '',
      (e: Error) => ` Le dossier .git commencé n’a pas pu être retiré : ${e.message}`
    )
    throw new Error(
      `L’historique n’a pas pu être créé, tes fichiers sont intacts. Cause : ${cause}${reste}`
    )
  }
}

const enCours = new Map<string, Promise<HistoriqueLocalCree>>()

/** Deux clics, ou deux fils sur le même dossier, partagent la même création : un seul commit. */
export function creerHistoriqueLocal(
  dossier: string,
  git: GitDuDossier = gitDans(resolve(dossier))
): Promise<HistoriqueLocalCree> {
  const vise = resolve(dossier)
  const deja = enCours.get(cle(vise))
  if (deja) return deja
  const creation = creer(vise, git).finally(() => enCours.delete(cle(vise)))
  enCours.set(cle(vise), creation)
  return creation
}
