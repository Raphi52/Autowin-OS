import { existsSync } from 'node:fs'
import { rejouerFetchConcurrent } from '../git/fetch-concurrent'
import type { GitRunner } from '../runs/run-autoclose'

/**
 * LA COPIE D'UN LOT À BRANCHE (`shared/branche-de-lot.ts`) : une copie git sur la branche du lot,
 * ouverte depuis sa base dans le dépôt du chef, puis retirée à la validation. Le dossier du chef
 * n'est jamais touché : `git worktree add` n'écrit que des références et le dossier de la copie.
 */

export type OuvertureDeBranche =
  { ok: true; dossier: string; deja: boolean } | { ok: false; erreur: string }

/**
 * Un geste git à la fois par dépôt : les lots d'une vague s'ouvrent ensemble, et deux `git fetch` ou
 * `git worktree add` simultanés dans le même dépôt se disputent ses verrous (`index.lock`, références).
 */
const files = new Map<string, Promise<unknown>>()
function enFile<T>(depot: string, geste: () => Promise<T>): Promise<T> {
  const cle = depot
    .replace(/[\\/]+$/u, '')
    .replace(/\\/gu, '/')
    .toLowerCase()
  const suite = (files.get(cle) ?? Promise.resolve()).then(geste, geste)
  files.set(
    cle,
    suite.catch(() => undefined)
  )
  return suite
}

const message = (e: unknown): string => {
  const brut = e as { stderr?: unknown; message?: unknown }
  const texte = typeof brut?.stderr === 'string' && brut.stderr.trim() ? brut.stderr : brut?.message
  return String(texte ?? e)
    .trim()
    .split(/\r?\n/u)
    .slice(0, 3)
    .join(' ')
}

/**
 * Ouvre la copie du lot, ou la reprend si elle est déjà là sur sa branche (relance du lot). Une
 * branche qui existe déjà est reprise telle quelle : sa base ne compte plus. Une base `origin/…` est
 * d'abord rafraîchie : partir d'une référence périmée ferait refaire au lot un travail déjà fusionné.
 */
export function ouvrirLaBrancheDuLot(e: EntreeOuverture): Promise<OuvertureDeBranche> {
  return enFile(e.depot, () => ouvrirSansFile(e))
}

interface EntreeOuverture {
  depot: string
  dossier: string
  branche: string
  base: string
  runGit: GitRunner
  existe?: (chemin: string) => boolean
}

async function ouvrirSansFile(e: EntreeOuverture): Promise<OuvertureDeBranche> {
  const existe = e.existe ?? existsSync
  if (existe(e.dossier)) {
    const tete = await e
      .runGit(['rev-parse', '--abbrev-ref', 'HEAD'], e.dossier)
      .then((t) => t.trim())
      .catch(() => '')
    if (tete === e.branche) return { ok: true, dossier: e.dossier, deja: true }
    return {
      ok: false,
      erreur: `le dossier ${e.dossier} existe déjà sans être la copie de la branche ${e.branche} (tête : ${tete || 'illisible'}) : rien n’a été écrit par-dessus.`
    }
  }
  const distant = /^([^/]+)\//u.exec(e.base)?.[1]
  if (distant === 'origin') {
    try {
      await rejouerFetchConcurrent(() => e.runGit(['fetch', '--quiet', 'origin'], e.depot))
    } catch (erreur) {
      return {
        ok: false,
        erreur: `git fetch origin a échoué (${message(erreur)}) : la base ${e.base} serait périmée.`
      }
    }
  }
  const brancheExiste = await e
    .runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${e.branche}`], e.depot)
    .then(() => true)
    .catch(() => false)
  const args = brancheExiste
    ? ['worktree', 'add', e.dossier, e.branche]
    : ['worktree', 'add', '--no-track', '-b', e.branche, e.dossier, e.base]
  try {
    await e.runGit(args, e.depot)
  } catch (erreur) {
    return { ok: false, erreur: `git ${args.join(' ')} a échoué : ${message(erreur)}` }
  }
  return { ok: true, dossier: e.dossier, deja: false }
}

export type RetraitDeBranche =
  { ok: true; fait: 'retiree' | 'absente' } | { ok: false; raison: string }

/**
 * Retire la copie d'un lot validé. Sans `--force` : git refuse une copie qui porte des fichiers
 * modifiés ou non suivis, et elle reste alors là où elle est. La branche, elle, reste dans le dépôt.
 */
export function retirerLaBrancheDuLot(e: {
  depot: string
  dossier: string
  runGit: GitRunner
  existe?: (chemin: string) => boolean
}): Promise<RetraitDeBranche> {
  return enFile(e.depot, async () => {
    const existe = e.existe ?? existsSync
    if (!existe(e.dossier)) return { ok: true, fait: 'absente' } as const
    try {
      await e.runGit(['worktree', 'remove', e.dossier], e.depot)
      return { ok: true, fait: 'retiree' } as const
    } catch (erreur) {
      return { ok: false, raison: message(erreur) } as const
    }
  })
}
