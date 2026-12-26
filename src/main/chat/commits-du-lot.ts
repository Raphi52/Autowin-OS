import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { CommandeDuTour } from '../activity/gestes-en-direct'
import type { GitRunner } from '../runs/run-autoclose'

/**
 * LES COMMITS QU'UN LOT A FAITS LUI-MÊME, LUS PAR GIT.
 *
 * Un lot qui commite et pousse son travail ne laisse rien à publier à l'app : son rapport est vide, et rien ne
 * distinguait « tout est en ligne » de « un commit est resté sur le poste ». La réponse de l'agent n'entre pas
 * ici : un commit est à lui s'il porte le nom de son fil, publié si la branche suivie sur le distant le contient,
 * ou contient le même changement (commit rejoué par-dessus l'avance des autres).
 *
 * Limite connue : un commit fait dans une copie temporaire ensuite supprimée n'est plus joignable. Il n'est alors
 * ni publié ni non publié, donc jamais une preuve.
 */
export interface CommitsDuLot {
  /** Commits du tour présents sur la branche publiée. */
  publies: string[]
  /** Commits du tour qui n'y sont pas, prêts à être nommés au chef. */
  nonPublies: string[]
  /** Fichiers des commits publiés, dans le dépôt du lot. */
  fichiers: string[]
  /** Ces fichiers sont dans le dépôt du lot tels qu'ils ont été publiés : les y tester prouve ce qui est en ligne. */
  controlables: boolean
}

const CHANGE_DE_DOSSIER =
  /(?:\b(?:cd|pushd|set-location|push-location)|\bgit\s+-C)\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|"']+))/gi
const COMMITE = /\bgit\b[^\n;&|]*\b(?:commit|cherry-pick|revert|am)\b/i

const cleDe = (chemin: string): string =>
  process.platform === 'win32' ? resolve(chemin).toLowerCase() : resolve(chemin)

/** Git Bash écrit `/d/Projet` ce que Windows appelle `D:/Projet`. */
const cheminNatif = (chemin: string): string =>
  process.platform === 'win32' ? chemin.replace(/^\/([a-z])(?=\/|$)/i, '$1:/') : chemin

/** Les dossiers où les commandes git du tour ont travaillé, sans ceux qu'une variable nomme (`$C`). */
function dossiersVisites(commandes: readonly CommandeDuTour[], depot: string): string[] {
  const vus = new Map<string, string>()
  for (const { texte, dossier } of commandes) {
    if (!/\bgit\b/i.test(texte)) continue
    let courant = dossier ?? depot
    if (dossier) vus.set(cleDe(dossier), dossier)
    for (const [, doubles, simples, nu] of texte.matchAll(CHANGE_DE_DOSSIER)) {
      const cible = doubles ?? simples ?? nu!
      if (/[$`~%]/.test(cible)) continue
      courant = resolve(courant, cheminNatif(cible))
      vus.set(cleDe(courant), courant)
    }
  }
  return [...vus.values()]
}

const lignes = (sortie: string): string[] =>
  sortie
    .split(/\r?\n/)
    .map((ligne) => ligne.trim())
    .filter(Boolean)

const chemins = (sortie: string): string[] => sortie.split('\0').filter(Boolean)

/** La branche où ce qui part de `dossier` est publié ; `undefined` : rien n'y est publié. */
async function branchePubliee(
  dossiers: readonly string[],
  runGit: GitRunner
): Promise<string | undefined> {
  const lire = async (args: string[], dossier: string): Promise<string> =>
    (await runGit(args, dossier).catch(() => '')).trim()
  for (const dossier of dossiers) {
    const branche = await lire(['symbolic-ref', '--short', '-q', 'HEAD'], dossier)
    // Copie détachée : c'est la branche de son dépôt qui publie.
    if (!branche) continue
    // Sans distant, la branche elle-même est l'arrivée.
    if (!(await lire(['remote'], dossier))) return `refs/heads/${branche}`
    for (const ref of ['@{upstream}', `refs/remotes/origin/${branche}`]) {
      const sha = await lire(['rev-parse', '--verify', '-q', ref], dossier)
      if (sha) return sha
    }
    return undefined
  }
  return undefined
}

interface CommitLu {
  sha: string
  parents: string[]
  message: string
}

/** Les commits récents joignables depuis une branche, un distant ou la tête d'une copie de travail. */
async function commitsRecents(
  depot: string,
  depuis: number,
  runGit: GitRunner
): Promise<CommitLu[]> {
  const tetes = lignes(await runGit(['worktree', 'list', '--porcelain'], depot)).flatMap(
    (ligne) => /^HEAD ([0-9a-f]{40,})$/.exec(ligne)?.[1] ?? []
  )
  const sortie = await runGit(
    [
      'log',
      `--since=${new Date(Math.floor(depuis / 1000) * 1000).toISOString()}`,
      '--format=%H%x1f%P%x1f%B%x1e',
      '--branches',
      '--remotes',
      ...tetes.filter((sha) => !/^0+$/.test(sha))
    ],
    depot
  )
  return sortie.split('\x1e').flatMap((bloc) => {
    const [sha = '', parents = '', message = ''] = bloc.trim().split('\x1f')
    return sha ? [{ sha, parents: parents.split(' ').filter(Boolean), message }] : []
  })
}

async function lireUnDepot(
  entree: { conversationId: string; depuis: number; aCommite: boolean; runGit: GitRunner },
  dossiers: readonly string[]
): Promise<Pick<CommitsDuLot, 'publies' | 'nonPublies' | 'fichiers'> & { ref?: string }> {
  const { conversationId, runGit } = entree
  const depot = dossiers[0]!
  const duFil = new RegExp(`${conversationId.replace(/[^\w-]/g, '\\$&')}(?![\\w-])`)
  const lus = (await commitsRecents(depot, entree.depuis, runGit)).filter(
    ({ message }) => duFil.test(message) || (entree.aCommite && !/\bconv-\d+/.test(message))
  )
  const rendu = { publies: [] as string[], nonPublies: [] as string[], fichiers: [] as string[] }
  if (!lus.length) return rendu
  const ref = await branchePubliee(dossiers, runGit)
  const absents = new Set(
    ref
      ? lignes(await runGit(['rev-list', ...lus.map((c) => c.sha), `^${ref}`], depot))
      : lus.map((c) => c.sha)
  )
  const fichiers = new Set<string>()
  for (const { sha, parents, message } of lus) {
    const duTour = duFil.test(message)
    const publie = !absents.has(sha)
    // Présent en ligne sans nom de fil : il peut être à n'importe qui, il ne prouve rien pour ce lot.
    if (publie && !duTour) continue
    const siens = chemins(
      await runGit(
        parents.length > 1
          ? ['show', '--cc', '--format=', '--name-only', '-z', sha]
          : [
              'diff-tree',
              '--root',
              '--no-commit-id',
              '--name-only',
              '--no-renames',
              '-r',
              '-z',
              sha
            ],
        depot
      )
    )
    // Une fusion sans contenu à elle ne porte que des commits déjà lus un par un.
    if (!siens.length) continue
    if (!publie) {
      const rejoue =
        ref !== undefined &&
        parents.length === 1 &&
        lignes(await runGit(['cherry', ref, sha, parents[0]!], depot)).every((l) => l[0] === '-')
      if (!rejoue) {
        rendu.nonPublies.push(`${sha.slice(0, 8)} « ${message.split('\n')[0]} » (${depot})`)
        continue
      }
    } else rendu.publies.push(sha)
    if (duTour) for (const fichier of siens) fichiers.add(fichier)
  }
  return { ...rendu, fichiers: [...fichiers], ref }
}

export async function lireLesCommitsDuLot(entree: {
  conversationId: string
  /** Départ du tour. */
  depuis: number
  /** Le dépôt où le travail du lot est réuni et testé. */
  depot: string
  /** Commandes du tour : elles disent dans quels autres dépôts il a pu commiter. */
  commandes: readonly CommandeDuTour[]
  runGit: GitRunner
}): Promise<CommitsDuLot> {
  const { commandes, runGit } = entree
  const racineCommune = async (dossier: string): Promise<string> =>
    cleDe(
      (await runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], dossier)).trim()
    )
  const racineDuLot = await racineCommune(entree.depot)
  const parDepot = new Map<string, string[]>([[racineDuLot, [entree.depot]]])
  for (const dossier of dossiersVisites(commandes, entree.depot)) {
    if (!(await stat(dossier).catch(() => undefined))?.isDirectory()) continue
    // Un dossier hors de tout dépôt n'a pas de commit.
    const racine = await racineCommune(dossier).catch(() => undefined)
    if (racine) parDepot.set(racine, [...(parDepot.get(racine) ?? []), dossier])
  }
  const commun = {
    conversationId: entree.conversationId,
    depuis: entree.depuis,
    aCommite: commandes.some(({ texte }) => COMMITE.test(texte)),
    runGit
  }
  const rendu: CommitsDuLot = { publies: [], nonPublies: [], fichiers: [], controlables: true }
  for (const [racine, dossiers] of parDepot) {
    const lu = await lireUnDepot(commun, dossiers)
    rendu.publies.push(...lu.publies)
    rendu.nonPublies.push(...lu.nonPublies)
    if (racine !== racineDuLot) {
      if (lu.publies.length) rendu.controlables = false
      continue
    }
    rendu.fichiers = lu.fichiers
    if (lu.ref && lu.fichiers.length)
      rendu.controlables &&= !chemins(
        await runGit(
          ['diff', '--name-only', '--no-renames', '-z', lu.ref, '--', ...lu.fichiers],
          entree.depot
        )
      ).length
  }
  return rendu
}
