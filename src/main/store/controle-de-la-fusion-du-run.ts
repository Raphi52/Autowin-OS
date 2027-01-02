import { existsSync } from 'node:fs'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { ouvrirCopieDeBase, type CopieDeBase } from '../git/comparaison-a-la-base'
import type { TravailPose } from '../git/entree-groupee'
import { arbreDeLaCopie, estUnPassageDePorte } from '../orchestration/garder-un-essai'
import { parsePorcelainPaths, type VerificationAvantPublication } from '../runs/run-autoclose'
import { controlerAvantPublication } from '../verify/controles-de-publication'
import { seuleDocumentationNonTestee } from '../verify/documentation-non-testee'
import { typerCeQuiPart, type Typeur } from '../verify/typage-avant-publication'
import { surveillerReferencesGit } from './surveillance-references-git'

/**
 * LE CONTRÔLE DE CE QUI ENTRE VRAIMENT dans la base à la fin d'un run.
 *
 * POURQUOI : un run était vérifié dans SA copie, partie d'une base que d'autres runs ont fait avancer
 * depuis. Son vert valait pour l'ancienne base ; la fusion, elle, entrait dans `main` sans qu'aucun
 * test n'y tourne (`worktree-manager-finalisation.ts` : fusion d'intégration, puis avance de la base).
 * Le chat contrôle déjà l'arbre fusionné avant d'écrire (`copie-de-tache.ts`) ; ceci donne la même
 * garde aux runs, avec le même contrôle commun (typage, puis tests de ce qui part).
 *
 * Il tourne hors du Worker de `finalize` (plafond de 300 s) : il dure des minutes. L'appelant
 * (`run-worktree-finalisation.ts`, `fusionner`) tient la file des entrées du projet du contrôle jusqu'à
 * l'entrée : deux travaux contrôlés ensemble se périmeraient l'un l'autre. `finalize` reçoit ensuite
 * l'arbre contrôlé et refuse d'avancer la base si la fusion réelle en diffère ; une base que git a fait
 * bouger hors de l'app est recontrôlée une fois ici, puis par la reprise automatique. Si elle n'a reçu que de
 * la documentation non testée, le vert est gardé et seul l'arbre fusionné est refait.
 */

/** Le verdict du contrôle commun sur un arbre. */
export type VerdictDUnArbre =
  | { statut: 'vert' }
  | { statut: 'rouge'; detail: string }
  | { statut: 'indisponible'; detail: string }

/** Contrôle d'un arbre posé sur une copie de `base` ; `fichiers` = ce qu'il change par rapport à elle. */
export type ControlerUnArbre = (entree: {
  repo: string
  base: string
  arbre: string
  fichiers: string[]
  /** Les fils dont le travail entre, s'ils sont TOUS connus (`bus.verifierAvantPublication`). */
  fils?: readonly string[]
  /** Levé quand ce contrôle ne sert plus à rien : ses tests sont tués, et son verdict n'est pas lu. */
  arret?: AbortSignal
}) => Promise<VerdictDUnArbre>

export type IssueDuControleDeFusion =
  /** Rien à contrôler : aucun apport, ou fusion en conflit (`finalize` le dira lui-même). */
  | { etat: 'sans-controle' }
  | { etat: 'vert'; arbre: string }
  /** Des fichiers visés sont modifiés sans commit dans la base : `finalize` refusera, contrôler serait perdu. */
  | { etat: 'fichiers-occupes' }
  | {
      etat: 'bloque'
      reason: 'fusion-rouge' | 'controle-indisponible' | 'base-in-progress'
      files: string[]
      detail: string
    }

/** Rappel branché par l'app : le contrôle de la fusion d'UN run, avec l'arbitrage du Hub s'il y en a un. */
export type ControleDeLaFusionDuRun = (
  runId: string,
  conflictStrategy?: 'ours' | 'theirs'
) => Promise<IssueDuControleDeFusion>

type Git = (args: string[], cwd: string, env?: NodeJS.ProcessEnv) => Promise<string>

const gitHorsFil: Git = async (args, cwd, env) =>
  (
    await execFileHorsFil('git', args, {
      cwd,
      windowsHide: true,
      timeout: 120_000,
      ...(env ? { env: { ...process.env, ...env } } : {})
    })
  ).stdout

/** Deux contrôles au plus : au-delà, la base est trop agitée, la reprise automatique repassera. */
const CONTROLES_MAX = 2

/** Le rappel `controlerLaFusion` que l'app donne à ses coordinateurs de copies. */
export function rappelDuControleDeFusion(entree: {
  repo: string
  copieDuRun: (runId: string) => string
  /** Les fils dont le run porte le travail, pour choisir ses tests ; inconnus, la suite entière. */
  filsDuRun?: (runId: string) => readonly string[] | undefined
  /** Lu à chaque entrée : l'app branche son contrôleur après avoir créé ses coordinateurs. */
  controleur: () => ControlerUnArbre | undefined
}): ControleDeLaFusionDuRun {
  return async (runId, conflictStrategy) => {
    const controler = entree.controleur()
    // La porte d'un fil de chat a déjà typé et testé CET arbre fusionné dans sa copie de publication
    // (`garderLeTravailDuFil`, avant son commit) : le recontrôler ici doublait la durée de chaque
    // publication du chat et donnait un motif de refus de plus.
    if (!controler || estUnPassageDePorte(runId)) return { etat: 'sans-controle' }
    return controlerLaFusionDuRun({
      repo: entree.repo,
      copie: entree.copieDuRun(runId),
      runId,
      conflictStrategy,
      fils: entree.filsDuRun?.(runId),
      controler
    })
  }
}

export async function controlerLaFusionDuRun(entree: {
  /** Le dépôt de base, où la fusion entrera. */
  repo: string
  /** Le dossier de la copie du run (absent : sa branche de récupération, si elle existe). */
  copie: string
  runId: string
  conflictStrategy?: 'ours' | 'theirs'
  fils?: readonly string[]
  controler: ControlerUnArbre
}): Promise<IssueDuControleDeFusion> {
  const indisponible = (detail: string, files: string[] = []): IssueDuControleDeFusion => ({
    etat: 'bloque',
    reason: 'controle-indisponible',
    files,
    detail
  })
  let photo: string | undefined
  try {
    photo = await photographierLaCopie(entree.repo, entree.copie, entree.runId)
  } catch (erreur) {
    return indisponible(`photo de la copie impossible : ${messageDe(erreur)}`)
  }
  if (!photo) return { etat: 'sans-controle' }

  let fichiers: string[] = []
  for (let essai = 1; essai <= CONTROLES_MAX; essai++) {
    let base: string
    let arbre: string | undefined
    try {
      base = (await gitHorsFil(['rev-parse', '--verify', 'HEAD^{commit}'], entree.repo)).trim()
      arbre = await arbreFusionne(entree.repo, base, photo, entree.conflictStrategy)
      if (!arbre) return { etat: 'sans-controle' }
      fichiers = await fichiersChanges(entree.repo, base, arbre)
      if (await desFichiersSontOccupes(entree.repo, fichiers)) return { etat: 'fichiers-occupes' }
    } catch (erreur) {
      return indisponible(`fusion simulée impossible : ${messageDe(erreur)}`)
    }
    if (fichiers.length === 0) return { etat: 'sans-controle' }

    const surArbre = { repo: entree.repo, base, arbre, fichiers }
    const verdict = await controlerTantQueLeTravailManque(entree, base, photo, (arret) =>
      entree.controler({ ...surArbre, ...(entree.fils ? { fils: entree.fils } : {}), arret })
    )
    if (!verdict) {
      // La base est relue en tête de boucle : si elle a reculé entre-temps, rien n'entre sans contrôle.
      essai--
      continue
    }
    if (verdict.statut === 'rouge') {
      return {
        etat: 'bloque',
        reason: 'fusion-rouge',
        files: fichiers,
        detail: `La fusion avec la base actuelle est rouge, rien n'a été publié : ${verdict.detail}`
      }
    }
    if (verdict.statut === 'indisponible') {
      return indisponible(`Contrôle de la fusion indisponible : ${verdict.detail}`, fichiers)
    }
    try {
      const issue = await issueSiLeVertVautEncore(entree, base, arbre, photo)
      if (issue) return issue
    } catch (erreur) {
      return indisponible(`base illisible après le contrôle : ${messageDe(erreur)}`, fichiers)
    }
  }
  return {
    etat: 'bloque',
    reason: 'base-in-progress',
    files: fichiers,
    detail: 'La base a avancé pendant chaque contrôle de la fusion : elle sera recontrôlée.'
  }
}

/**
 * Le verdict de `lancer`, ou `undefined` si le travail est entré dans la base entre-temps (poussé par le fil
 * lui-même, puis reçu par le dossier local) : ce contrôle est alors arrêté, au lieu de tenir la file et une
 * place de tests pour rien. Une base qui avance sans ce travail, ou illisible, n'arrête rien.
 */
async function controlerTantQueLeTravailManque(
  entree: { repo: string; conflictStrategy?: 'ours' | 'theirs' },
  base: string,
  photo: string,
  lancer: (arret: AbortSignal) => Promise<VerdictDUnArbre>
): Promise<VerdictDUnArbre | undefined> {
  const { repo } = entree
  const arret = new AbortController()
  let fini = false
  let vue = base
  const relireLaBase = async (): Promise<void> => {
    if (fini) return
    const actuelle = (await gitHorsFil(['rev-parse', '--verify', 'HEAD^{commit}'], repo)).trim()
    if (actuelle === vue) return
    const arbre = await arbreFusionne(repo, actuelle, photo, entree.conflictStrategy)
    const entre = arbre && (await fichiersChanges(repo, actuelle, arbre)).length === 0
    vue = actuelle
    if (entre && !fini) {
      fini = true
      arret.abort()
    }
  }
  let releve = Promise.resolve()
  const relire = (): void => {
    releve = releve.then(relireLaBase).catch((erreur: unknown) => {
      console.warn('[contrôle de la fusion] base illisible, le contrôle continue :', erreur)
    })
  }
  const cesser = surveillerReferencesGit(repo, relire)
  // La base a pu avancer avant que la surveillance ne commence.
  relire()
  try {
    const verdict = await lancer(arret.signal).catch((erreur: unknown): VerdictDUnArbre => ({
      statut: 'indisponible',
      detail: messageDe(erreur)
    }))
    return arret.signal.aborted ? undefined : verdict
  } finally {
    fini = true
    cesser?.()
    await releve
  }
}

/**
 * Ce que vaut, sur la base du moment, le vert obtenu sur `base` : le même arbre si elle n'a pas bougé, l'arbre
 * refait si elle n'a reçu que de la documentation non testée, `undefined` s'il faut recontrôler. La base est
 * relue jusqu'à être stable : `finalize` refuse un arbre qui n'est pas celui de la fusion réelle.
 */
async function issueSiLeVertVautEncore(
  entree: { repo: string; conflictStrategy?: 'ours' | 'theirs' },
  base: string,
  arbreControle: string,
  photo: string
): Promise<IssueDuControleDeFusion | undefined> {
  const { repo } = entree
  let arbre = arbreControle
  for (let posee = base; ;) {
    const actuelle = (await gitHorsFil(['rev-parse', '--verify', 'HEAD^{commit}'], repo)).trim()
    if (actuelle === posee) return { etat: 'vert', arbre }
    const refait = await arbreFusionne(repo, actuelle, photo, entree.conflictStrategy)
    if (!refait) return { etat: 'sans-controle' }
    if (!(await seuleDocumentationNonTestee({ repo, depuis: base, vers: actuelle, arbre: refait })))
      return undefined
    arbre = refait
    posee = actuelle
  }
}

async function fichiersChanges(repo: string, base: string, arbre: string): Promise<string[]> {
  const sortie = await gitHorsFil(
    ['diff-tree', '-r', '-z', '--name-only', '--no-renames', base, arbre],
    repo
  )
  return sortie.split('\0').filter(Boolean)
}

/**
 * La question de `blockingDirtyFiles` (`finalize`), posée AVANT le contrôle : posée après, un refus certain
 * coûtait un contrôle entier, qui tenait la file de tout le projet.
 */
async function desFichiersSontOccupes(repo: string, fichiers: string[]): Promise<boolean> {
  if (fichiers.length === 0) return false
  const occupes = new Set(
    parsePorcelainPaths(
      await gitHorsFil(['status', '--porcelain=v1', '-z', '--untracked-files=all'], repo, {
        GIT_OPTIONAL_LOCKS: '0'
      })
    )
  )
  return fichiers.some((fichier) => occupes.has(fichier))
}

/**
 * Pose à blanc le travail d'un run sur `tete`, pour l'entrée groupée ; `undefined` : rien à poser, conflit, ou
 * fichiers occupés dans la base (il passe seul, et son refus ne coûte aucun contrôle au groupe).
 */
export async function poserLaFusionDuRun(entree: {
  repo: string
  copie: string
  runId: string
  conflictStrategy?: 'ours' | 'theirs'
  tete: string
}): Promise<TravailPose | undefined> {
  const { repo, copie, runId, conflictStrategy, tete } = entree
  const photo = await photographierLaCopie(repo, copie, runId)
  const arbre = photo && (await arbreFusionne(repo, tete, photo, conflictStrategy))
  if (!photo || !arbre) return undefined
  if (await desFichiersSontOccupes(repo, await fichiersChanges(repo, tete, arbre))) return undefined
  const empreinte = (await gitHorsFil(['rev-parse', `${photo}^{tree}`], repo)).trim()
  return { arbre, parent: photo, empreinte }
}

/**
 * Le commit qu'aura la copie quand `finalize` la committera (`add -A`, comme `commitCopyIfDirty`),
 * calculé sur une COPIE de son index : ni l'index ni les fichiers de la copie ne bougent, et git ne relit
 * que ce qui a changé (parti d'un index neuf, il relisait tout et dépassait son délai).
 */
async function photographierLaCopie(
  repo: string,
  copie: string,
  runId: string
): Promise<string | undefined> {
  if (!existsSync(copie)) {
    const recuperation = await gitHorsFil(
      ['rev-parse', '--verify', '--quiet', `refs/heads/autowin/recovery/${runId}^{commit}`],
      repo
    ).catch(() => '')
    return recuperation.trim() || undefined
  }
  const tete = (await gitHorsFil(['rev-parse', '--verify', 'HEAD^{commit}'], copie)).trim()
  const arbre = await arbreDeLaCopie(copie, (args, cwd, options) =>
    gitHorsFil(args, cwd, options?.env)
  )
  const arbreDeTete = (await gitHorsFil(['rev-parse', `${tete}^{tree}`], copie)).trim()
  if (arbre === arbreDeTete) return tete
  return (
    await gitHorsFil(
      ['commit-tree', arbre, '-p', tete, '-m', 'contrôle de la fusion du run'],
      copie
    )
  ).trim()
}

/** L'arbre de la fusion, sans rien écrire ; `undefined` = conflit (git rend le code 1). */
async function arbreFusionne(
  repo: string,
  base: string,
  photo: string,
  conflictStrategy?: 'ours' | 'theirs'
): Promise<string | undefined> {
  try {
    const sortie = await gitHorsFil(
      [
        'merge-tree',
        '--write-tree',
        '--no-messages',
        ...(conflictStrategy ? ['-X', conflictStrategy] : []),
        base,
        photo
      ],
      repo
    )
    return sortie.split(/\r?\n/)[0].trim()
  } catch (erreur) {
    if ((erreur as { code?: unknown })?.code === 1) return undefined
    throw erreur
  }
}

/**
 * Le contrôle COMMUN du chat appliqué à un arbre : une copie de la base reçoit l'arbre fusionné
 * (`read-tree -m -u`), puis typage et tests de ce qui part, avec les règles de
 * `controlerAvantPublication` — rouge = refus, non vérifié = refus, absence de test établie = passe.
 */
export function controleurCommunDUnArbre(entree: {
  typer: Typeur
  verifier: (
    racine: string,
    fichiers: readonly string[],
    fils?: readonly string[],
    arret?: AbortSignal
  ) => Promise<VerificationAvantPublication>
}): ControlerUnArbre {
  return async ({ repo, base, arbre, fichiers, fils, arret }) => {
    const ouvrir = async (): Promise<CopieDeBase> => {
      arret?.throwIfAborted()
      const copie = await ouvrirCopieDeBase(repo, undefined, base)
      try {
        await gitHorsFil(['read-tree', '-m', '-u', 'HEAD', arbre], copie.chemin)
        return copie
      } catch (erreur) {
        await copie.fermer()
        throw erreur
      }
    }
    const preuves = await controlerAvantPublication(
      repo,
      fichiers,
      () =>
        typerCeQuiPart({
          repo,
          fichiers,
          typer: entree.typer,
          ouvrirCopie: ouvrir,
          appliquer: () => {}
        }),
      async () => {
        let copie: CopieDeBase
        try {
          copie = await ouvrir()
        } catch (erreur) {
          return {
            statut: 'non-verifie',
            copieIndisponible: true,
            raison: `copie de la fusion impossible : ${messageDe(erreur)}`
          }
        }
        try {
          return await entree.verifier(copie.chemin, fichiers, fils, arret)
        } finally {
          await copie.fermer()
        }
      }
    )
    if (!preuves.refus) return { statut: 'vert' }
    const rouge = preuves.typage.statut === 'echec' || preuves.verification?.statut === 'echec'
    return { statut: rouge ? 'rouge' : 'indisponible', detail: preuves.refus }
  }
}

function messageDe(erreur: unknown): string {
  return erreur instanceof Error ? erreur.message : String(erreur)
}
