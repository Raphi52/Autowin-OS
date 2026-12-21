import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { isForbidden } from '../commands/edit-file-command'
import { memeContenu } from '../fichiers/meme-contenu'

const executer = promisify(execFile)

/**
 * LA VERIFICATION NE DOIT PAS SE JOUER DANS UN DOSSIER QUE QUELQU'UN D'AUTRE ECRIT.
 *
 * DEFAUT MESURE le 2026-09-02 : `verify` lance la suite dans l'espace de travail
 * PARTAGE. Pendant un lot de tests, un autre agent a reecrit `src/main/runs/conv-runs.ts` a
 * 14:23:44 puis l'a remis a l'identique — la suite a echoue au chargement (« Unterminated regular
 * expression ») sur un fichier qui n'avait aucun defaut. Un verdict qu'une ecriture concurrente
 * peut retourner ne prouve rien : ni le rouge (faux rouge, ici), ni le vert.
 *
 * La correction est celle d'`edit_file` : jouer dans une COPIE isolee. Mais une copie nait sur un
 * COMMIT et exclut donc tout le travail non committe — verifier dedans repondrait a une question
 * que personne ne pose (« le dernier commit est-il vert ? »). L'etat COURANT doit donc y etre
 * reporte : c'est ce que fait ce module, fichier a fichier, et rien d'autre.
 */

export type GesteDeVerification =
  | { action: 'copier'; relatif: string; source: string; destination: string }
  | { action: 'supprimer'; relatif: string; destination: string }
  | { action: 'ignorer'; relatif: string; raison: string }

/**
 * Identifiant STABLE du bureau de verification — un par conversation, pas un par appel.
 *
 * Meme levier que `cleDeBureau` pour `edit_file` (2026-08-25) : sans stabilite, chaque `verify`
 * fabriquerait une copie de plus. La cle reste courte : elle nomme un DOSSIER, donc elle consomme
 * le budget de chemin de Windows.
 */
export function cleDuBureauDeVerification(conversationId: string | undefined): string {
  const conv = (conversationId ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(-12)
  return `command-verify-${conv || 'sans-conversation'}`
}

/**
 * Decide PUREMENT quoi reporter de l'espace de travail vivant vers la copie, pour les chemins
 * NOMMES par git (fichiers modifies ou non suivis). Rien d'autre n'est touche : le reste de la
 * copie porte deja le commit de base.
 *
 * `lireOctets` rend `undefined` quand le chemin n'est pas un fichier lisible — c'est ce qui permet
 * de distinguer un fichier SUPPRIME dans l'espace de travail (present dans la copie : on l'enleve)
 * d'un chemin absent des deux cotes (rien a faire).
 */
export async function gestesDeVerification(
  changements: readonly string[],
  workspace: string | undefined,
  bureau: string | undefined,
  lireOctets: (chemin: string) => Uint8Array | undefined | Promise<Uint8Array | undefined>
): Promise<GesteDeVerification[]> {
  if (!workspace?.trim() || !bureau?.trim()) return []
  const racineWorkspace = resolve(workspace)
  const racineBureau = resolve(bureau)
  // Une copie confondue avec l'espace de travail n'a rien a synchroniser — et se copier sur
  // soi-meme detruirait le fichier.
  if (racineWorkspace === racineBureau) return []
  const gestes: GesteDeVerification[] = []
  const vus = new Set<string>()
  for (const chemin of changements) {
    const brut = (chemin ?? '').trim()
    if (!brut) continue
    const absolu = isAbsolute(brut) ? resolve(brut) : resolve(racineWorkspace, brut)
    const relatif = relative(racineWorkspace, absolu).split(String.fromCharCode(92)).join('/')
    if (!relatif || relatif.startsWith('..') || isAbsolute(relatif)) {
      gestes.push({ action: 'ignorer', relatif: brut, raison: "hors de l'espace de travail" })
      continue
    }
    if (vus.has(relatif.toLowerCase())) continue
    vus.add(relatif.toLowerCase())
    const interdit = isForbidden(relatif)
    if (interdit) {
      gestes.push({ action: 'ignorer', relatif, raison: interdit })
      continue
    }
    const destination = resolve(racineBureau, relatif)
    const octetsWorkspace = await lireOctets(absolu)
    const octetsBureau = await lireOctets(destination)
    if (!octetsWorkspace) {
      if (octetsBureau) gestes.push({ action: 'supprimer', relatif, destination })
      else gestes.push({ action: 'ignorer', relatif, raison: 'absent des deux côtés' })
      continue
    }
    if (octetsBureau && memeContenu(octetsWorkspace, octetsBureau)) {
      gestes.push({ action: 'ignorer', relatif, raison: 'déjà identique' })
      continue
    }
    gestes.push({ action: 'copier', relatif, source: absolu, destination })
  }
  return gestes
}

/** Lecture qui ne jette jamais : un dossier, un lien casse ou un droit manquant valent « absent ». */
async function octetsOuRien(chemin: string): Promise<Uint8Array | undefined> {
  try {
    const infos = await stat(chemin)
    if (!infos.isFile()) return undefined
    return await readFile(chemin)
  } catch {
    return undefined
  }
}

/**
 * Git nomme un DOSSIER quand tout son contenu est non suivi (`? src/nouveau/`). Sans cette
 * expansion, un module entier tout neuf — le cas le plus courant d'un travail en cours — resterait
 * absent de la copie, et la verification se jouerait sur un etat qui n'existe nulle part.
 *
 * Bornee : au-dela de `plafond` fichiers on s'arrete, un dossier non suivi enorme (build, cache)
 * ne doit pas transformer une verification en copie de disque.
 */
async function fichiersDeLEtatCourant(
  workspace: string,
  changements: readonly string[],
  plafond = 2000
): Promise<string[]> {
  const sortie: string[] = []
  const empiler = async (relatif: string): Promise<void> => {
    if (sortie.length >= plafond) return
    const absolu = resolve(workspace, relatif)
    let infos: Awaited<ReturnType<typeof stat>>
    try {
      infos = await stat(absolu)
    } catch {
      // Chemin disparu (fichier supprime dans l'espace de travail) : il reste dans la liste, c'est
      // lui qui produira le geste « supprimer » cote copie.
      sortie.push(relatif)
      return
    }
    if (infos.isFile()) {
      sortie.push(relatif)
      return
    }
    if (!infos.isDirectory()) return
    if (isForbidden(relatif)) return
    let entrees: string[] = []
    try {
      entrees = await readdir(absolu)
    } catch {
      return
    }
    for (const entree of entrees) await empiler(`${relatif.replace(/\/+$/, '')}/${entree}`)
  }
  for (const chemin of changements) {
    const propre = (chemin ?? '').trim()
    if (propre) await empiler(propre)
  }
  return sortie
}

type RapportDeReport = { copies: string[]; supprimes: string[]; ignores: string[] }

/** Dernier report de chaque copie : voir `synchroniserBureauDeVerification`. */
const reportsParBureau = new Map<string, Promise<void>>()

/**
 * Reporte l'etat courant dans la copie et rend ce qui a REELLEMENT ete fait. Les gestes ignores
 * sont rendus aussi : une synchronisation muette empecherait de comprendre un verdict surprenant.
 *
 * Tout passe par des lectures ASYNCHRONES : la copie nait sur `origin`, donc un `main` local en
 * retard nomme des centaines de fichiers, et les relire en synchrone gelait toute l'app (11,5 s
 * mesurees le 2026-10-31). En contrepartie, deux `verify` simultanes du meme fil pourraient ecrire
 * les memes fichiers : les reports d'une meme copie passent donc l'un apres l'autre.
 */
export function synchroniserBureauDeVerification(
  workspace: string,
  bureau: string,
  changements: readonly string[]
): Promise<RapportDeReport> {
  const precedent = reportsParBureau.get(bureau) ?? Promise.resolve()
  const report = precedent.then(() => reporterEtatCourant(workspace, bureau, changements))
  // La file ne garde ni un echec (rendu a son appelant) ni une entree par copie deja servie.
  const fin = report.then(
    () => undefined,
    () => undefined
  )
  reportsParBureau.set(bureau, fin)
  void fin.then(() => {
    if (reportsParBureau.get(bureau) === fin) reportsParBureau.delete(bureau)
  })
  return report
}

async function reporterEtatCourant(
  workspace: string,
  bureau: string,
  changements: readonly string[]
): Promise<RapportDeReport> {
  const gestes = await gestesDeVerification(
    await fichiersDeLEtatCourant(workspace, changements),
    workspace,
    bureau,
    octetsOuRien
  )
  const copies: string[] = []
  const supprimes: string[] = []
  const ignores: string[] = []
  for (const geste of gestes) {
    if (geste.action === 'copier') {
      await mkdir(dirname(geste.destination), { recursive: true })
      await copyFile(geste.source, geste.destination)
      copies.push(geste.relatif)
    } else if (geste.action === 'supprimer') {
      await rm(geste.destination, { force: true })
      supprimes.push(geste.relatif)
    } else {
      ignores.push(`${geste.relatif} (${geste.raison})`)
    }
  }
  return { copies, supprimes, ignores }
}

/**
 * CE QUI EST COMMITE LOCALEMENT APRES LE COMMIT DE LA COPIE (2026-10-17).
 *
 * La copie nait sur `origin/main`, pas sur le commit LOCAL. Reporter seulement les fichiers non
 * commites laissait donc dans la copie la VIEILLE version de tout fichier commite localement mais
 * pas encore pousse. Mesure : branche locale en avance de 13 commits, la copie recevait le
 * `src/main/index.ts` modifie mais gardait les anciens `commands.ts` et `relance-auto-moteur.ts`.
 * `verify type:typecheck` rendait le code 2, `npm run typecheck` 0 dans le vrai depot : faux rouge.
 *
 * Rend les chemins (relatifs a l'espace de travail) qui different entre le commit de la copie et
 * le commit local, dans les DEUX sens : un fichier pousse sur `origin` mais absent en local est
 * aussi a remettre a l'etat local. `--no-renames` nomme l'ancien ET le nouveau chemin d'un
 * renommage, sinon l'ancien survivrait dans la copie. `null` quand git ne repond pas : l'appelant
 * le dit, au lieu de passer pour une copie complete.
 */
export async function fichiersCommitesHorsDeLaCopie(
  workspace: string,
  bureau: string
): Promise<string[] | null> {
  const git = async (cwd: string, args: string[]): Promise<string> =>
    (
      await executer('git', args, {
        cwd,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8'
      })
    ).stdout
  try {
    const base = (await git(bureau, ['rev-parse', 'HEAD'])).trim()
    const local = (await git(workspace, ['rev-parse', 'HEAD'])).trim()
    if (!base || !local) return null
    if (base === local) return []
    const sortie = await git(workspace, [
      'diff',
      '--relative',
      '--name-only',
      '--no-renames',
      '-z',
      base,
      local
    ])
    return sortie.split('\0').filter(Boolean)
  } catch {
    return null
  }
}

/**
 * UNE COPIE NE PROUVE RIEN SUR UN AUTRE DEPOT (conv-150, 2026-10-30).
 *
 * Les copies sortent du depot ouvert au demarrage (`os.ts`, `baseRepo`), alors que le dossier du
 * tour suit le fil. Pour un fil range ailleurs, `verify` jouait la suite d'Autowin avec les fichiers
 * du fil deposes dedans : un verdict sur le mauvais projet. Un sous-dossier reste couvert : c'est
 * le cas d'un run, dont la copie vit sous `.autowin-data`.
 */
export function copieCouvreLeDossier(depotDesCopies: string | undefined, dossier: string): boolean {
  if (!depotDesCopies?.trim()) return true
  const relatif = relative(resolve(depotDesCopies), resolve(dossier))
  return !isAbsolute(relatif) && relatif.split(/[\\/]/)[0] !== '..'
}

/**
 * CE QUE LA COPIE GARDE DE LA VERIFICATION D'AVANT (2026-10-31).
 *
 * La copie vit d'un `verify` a l'autre, et le depot ne nomme que ce qui y differe AUJOURD'HUI. Un
 * fichier recopie hier, puis retabli ou supprime par un autre fil, n'est plus nomme par personne :
 * il restait fige dans la copie. Mesure : 6 erreurs de typage et un test rouge sur un fichier disparu
 * et un autre deja retabli, alors que le typage rendait 0 dans le vrai depot. La copie est un miroir,
 * jamais du travail : ses propres ecarts s'ajoutent donc a la liste, et `gestesDeVerification` les
 * ramene a l'etat du depot (copie du fichier, ou retrait s'il n'existe plus).
 *
 * `null` si git ne lit pas la copie : elle reste alors comme elle est, ce qui est l'ancien defaut,
 * jamais une perte. `--no-renames` : une entree de renommage porte deux chemins.
 */
export async function fichiersRestesDansLaCopie(bureau: string): Promise<string[] | null> {
  try {
    const { stdout } = await executer(
      'git',
      ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
      { cwd: bureau, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }
    )
    return stdout
      .split('\0')
      .filter(Boolean)
      .map((entree) => entree.slice(3))
  } catch {
    return null
  }
}

/** Le dossier existe-t-il vraiment ? Une copie annoncee mais absente ne doit pas etre utilisee. */
export function bureauUtilisable(chemin: string | undefined): chemin is string {
  return typeof chemin === 'string' && chemin.trim().length > 0 && existsSync(chemin)
}

/** Rappel porte AVEC le verdict quand la copie isolee n'a pas pu etre obtenue. */
export const VERIFY_SANS_ISOLATION =
  '⚠ vérification jouée dans le dossier partagé (copie isolée indisponible) — une écriture concurrente peut fausser ce verdict'
