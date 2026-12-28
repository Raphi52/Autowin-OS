import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { raisonDeLErreur as message } from '../../shared/raison-de-l-erreur'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { GIT_COMMAND_TIMEOUT_MS } from './worktree-manager-outils'

/*
 * UN RETRAIT COUPÉ PEUT LAISSER LE FICHIER `.git` EN PLACE alors que git a déjà oublié la copie : le lien ne
 * mène plus nulle part. Aucune commande git n'y marche, donc rien ne dit si elle porte un travail resté
 * dehors. Cette preuve le dit autrement : chaque fichier est comparé, par son contenu, à ceux que le dépôt garde.
 */

/** Les références qui durent. Celles de `refs/autowin/` et la remise de côté sont effacées au fil de l'eau. */
const REFERENCES_DURABLES = ['--branches', '--tags', '--remotes', '--glob=refs/salvage/*']

export interface PreuveDeCopieCoupee {
  /** Fichiers dont le contenu est dans le dépôt. */
  prouves: number
  /** Ce qui n'y est pas, ou n'a pas pu être vérifié : un seul suffit à garder la copie. */
  manquants: string[]
}

/** Le lien git de la copie existe-t-il encore sans mener nulle part ? Illisible ou absent : non. */
export function lienGitMort(copie: string): boolean {
  let lien: string
  try {
    lien = readFileSync(join(copie, '.git'), 'utf8')
  } catch {
    return false
  }
  const cible = /^gitdir:\s*(.+?)\s*$/mu.exec(lien)?.[1]
  return cible !== undefined && !existsSync(resolve(copie, cible))
}

async function lireGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileHorsFil('git', args, {
    cwd,
    windowsHide: true,
    timeout: GIT_COMMAND_TIMEOUT_MS,
    maxBuffer: 512 * 1024 * 1024
  })
  return stdout
}

const empreinte = (contenu: Buffer, algorithme: string): string =>
  createHash(algorithme).update(`blob ${contenu.length}\0`).update(contenu).digest('hex')

/** Git range un texte avec des fins de ligne LF : Windows peut l'avoir écrit en CRLF dans la copie. */
function empreintesPossibles(contenu: Buffer, algorithme: string): string[] {
  const brute = empreinte(contenu, algorithme)
  if (contenu.includes(0) || !contenu.includes('\r\n')) return [brute]
  const enLf = Buffer.from(contenu.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
  return [brute, empreinte(enLf, algorithme)]
}

/**
 * Compare chaque fichier de la copie aux contenus du dépôt. Les règles d'ignorance sont celles de la copie ;
 * `ignoresARetenir` dit, parmi les entrées ignorées, lesquelles comptent quand même. Rejette si git échoue.
 */
export async function prouverLaCopieCoupee(entree: {
  copie: string
  /** Le dossier git du dépôt, qui répond à la place du lien mort. */
  dossierGit: string
  ignoresARetenir: (sortie: string) => string[]
}): Promise<PreuveDeCopieCoupee> {
  const { copie, dossierGit } = entree
  const lister = (...options: string[]): Promise<string> =>
    lireGit(copie, [
      `--git-dir=${dossierGit}`,
      `--work-tree=${copie}`,
      'ls-files',
      '-z',
      ...options,
      '--exclude-standard'
    ])
  // `--cached` suit l'index du dépôt : il ne sert qu'à nommer des fichiers, leur contenu est lu dans la copie.
  const visibles = (await lister('--cached', '--others')).split('\0').filter(Boolean)
  const ignores = entree.ignoresARetenir(await lister('--others', '--ignored', '--directory'))
  const connus = new Set(
    (
      await lireGit(dossierGit, [
        'rev-list',
        '--objects',
        '--no-object-names',
        ...REFERENCES_DURABLES
      ])
    ).split('\n')
  )
  const algorithme = [...connus][0]?.length === 64 ? 'sha256' : 'sha1'

  const preuve: PreuveDeCopieCoupee = { prouves: 0, manquants: [] }
  for (const fichier of new Set([...visibles, ...ignores])) {
    const chemin = join(copie, fichier)
    try {
      const infos = await lstat(chemin)
      // Le lien des modules est délié par le retrait, jamais suivi.
      if (infos.isSymbolicLink() && /^node_modules\/?$/u.test(fichier)) continue
      // Un lien ou un dépôt imbriqué ne se compare pas par son contenu : dans le doute, il retient la copie.
      if (
        infos.isFile() &&
        empreintesPossibles(await readFile(chemin), algorithme).some((e) => connus.has(e))
      )
        preuve.prouves += 1
      else preuve.manquants.push(fichier)
    } catch (erreur) {
      // Nommé par l'index du dépôt mais absent de la copie : rien à perdre.
      if ((erreur as NodeJS.ErrnoException).code === 'ENOENT') continue
      preuve.manquants.push(`${fichier} (${message(erreur)})`)
    }
  }
  return preuve
}
