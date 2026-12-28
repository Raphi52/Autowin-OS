import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { lstat, readdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { raisonDeLErreur as message } from '../../shared/raison-de-l-erreur'
import { estUneCopieDeFil, racineDesCopiesDeTaches } from '../copies/chemins-de-copies'
import { copieDUnAutreDepot } from '../copies/copie-de-tache'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { defaultGitRunner, type GitRunner } from '../runs/run-autoclose'
import { lienGitMort } from '../store/preuve-de-copie-coupee'
import type { WorktreeRunRecord } from '../store/worktree-run-state'
import {
  CALME_AVANT_MENAGE_MS,
  decisionPourLaCopie,
  ouvertureSurLeDisque,
  type FilDuMenage
} from './menage-des-copies-de-fil'

/*
 * LES DOSSIERS COMPILÉS DES COPIES GARDÉES. Le ménage des copies retire celle d'un fil fini, sauf si elle
 * porte un travail non publié : elle reste alors avec tout ce que le fil a compilé, jusqu'à 245 Mo pour
 * 106 Mo de sources (mesuré le 28/12/2026). Cette passe retire ces seuls dossiers. Ils se refont à la
 * demande, au prix d'une compilation ; les sources, publiées ou non, ne sont jamais touchées.
 *
 * Les copies d'exécution (`run-*`) finies y passent aussi : `raisonDeGarderLExecution`.
 *
 * Réservé aux copies du dépôt d'Autowin : ailleurs, un `out/` ignoré par git peut être un livrable.
 */
export const DOSSIERS_REGENERABLES = [
  'out',
  '.autowin-data/interface-compilee',
  '.autowin-data/vite'
] as const

/** Sous `.autowin-data`, que git ignore : une suppression coupée ne ressemble pas à un travail non publié. */
const MIS_DE_COTE = '.autowin-data/a-vider'

export interface BilanDesRegenerables {
  /** Les dossiers retirés et leur poids. */
  vides: Array<{ chemin: string; octets: number }>
  /** Les copies qui avaient de quoi vider et qu'on laisse, avec la raison. */
  gardees: Array<{ chemin: string; raison: string }>
  echecs: Array<{ chemin: string; raison: string }>
}

const estUnVraiDossier = (chemin: string): boolean => {
  try {
    return lstatSync(chemin).isDirectory()
  } catch {
    return false
  }
}

async function octetsDe(chemin: string): Promise<number> {
  const infos = await lstat(chemin)
  if (!infos.isDirectory()) return infos.isSymbolicLink() ? 0 : infos.size
  let total = 0
  for (const nom of await readdir(chemin)) total += await octetsDe(join(chemin, nom))
  return total
}

/**
 * Les lignes de commande qui citent une copie de travail : un aperçu ou une app lancés depuis une copie
 * survivent au tour, et lisent leurs fichiers compilés. Rejette si Windows ne répond pas.
 */
async function commandesDansLesCopies(): Promise<string> {
  if (process.platform !== 'win32') return ''
  const { stdout } = await execFileHorsFil(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%copies-de-taches%'" | ForEach-Object { $_.CommandLine }`
    ],
    { windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
  )
  return stdout
}

const citeLaCopie = (commandes: string, nom: string): boolean =>
  new RegExp(`copies-de-taches[\\\\/]+${nom}(?![\\w-])`, 'iu').test(commandes)

/** Ce que l'app sait d'une exécution d'agent, lu sans attendre : le constat précède le geste. */
export interface EtatDesExecutions {
  fiche: (
    runId: string
  ) => Pick<WorktreeRunRecord, 'verdict' | 'publication' | 'conversationId'> | undefined
  processusVivant: (runId: string) => boolean
}

const estUneCopieDExecution = (nom: string): boolean => /^run-[\w-]+$/u.test(nom)

const PUBLICATIONS_FINIES = new Set(['not-requested', 'published', 'cleanup-pending', 'complete'])

/**
 * Pourquoi laisser la copie d'une exécution, ou `undefined` si elle est finie. Le doute la garde : fiche absente
 * ou illisible, verdict non rendu. La date de la fiche ne dit rien du calme, chaque essai de rangement la
 * rajeunit : c'est celui du fil qui compte.
 */
function raisonDeGarderLExecution(
  runId: string,
  copie: string,
  entree: {
    dossierDeDonnees: string
    lireFils: () => readonly FilDuMenage[]
    occupe: (id: string) => boolean
    executions: EtatDesExecutions
    maintenant: number
  }
): string | undefined {
  if (existsSync(join(entree.dossierDeDonnees, 'run-state', `${runId}.json`)))
    return 'elle tourne ou attend une reprise (point de reprise présent)'
  if (entree.executions.processusVivant(runId)) return 'son agent tourne encore'
  const fiche = entree.executions.fiche(runId)
  if (!fiche) return 'aucune fiche : on ne sait pas si elle est finie'
  if (!['green', 'red', 'cancelled'].includes(fiche.verdict)) return `verdict « ${fiche.verdict} »`
  // Une publication bloquée ou retenue attend une reprise, sauf si le lien git de la copie est mort.
  if (!PUBLICATIONS_FINIES.has(fiche.publication) && !lienGitMort(copie))
    return `publication « ${fiche.publication} »`
  const id = fiche.conversationId
  if (id === undefined) return undefined
  if (entree.occupe(id)) return `${id} a un tour ou un envoi en cours`
  const fil = entree.lireFils().find((candidat) => candidat.id === id)
  return fil && entree.maintenant - fil.updatedAt < CALME_AVANT_MENAGE_MS
    ? `${id} n’est pas fini`
    : undefined
}

/**
 * Vide les dossiers régénérables des copies de fil au repos et des exécutions finies. « Au repos » est la décision du ménage des copies
 * (aucun tour, calme depuis une heure), relue juste avant chaque geste. Ne lève jamais : c'est un ménage de fond.
 */
export async function viderLesDossiersRegenerables(entree: {
  dossierDeDonnees: string
  depot: string
  lireFils: () => readonly FilDuMenage[]
  /** Un tour ou un envoi de ce fil est-il en cours ? */
  occupe: (id: string) => boolean
  /** Absent : les copies d'exécution ne sont pas regardées. */
  executions?: EtatDesExecutions
  maintenant?: () => number
  runGit?: GitRunner
  lireCommandes?: () => Promise<string>
}): Promise<BilanDesRegenerables> {
  const bilan: BilanDesRegenerables = { vides: [], gardees: [], echecs: [] }
  const racine = racineDesCopiesDeTaches(entree.dossierDeDonnees)
  const { executions } = entree
  let noms: string[]
  try {
    noms = existsSync(racine)
      ? readdirSync(racine).filter(
          (nom) => estUneCopieDeFil(nom) || (executions && estUneCopieDExecution(nom))
        )
      : []
  } catch (erreur) {
    bilan.echecs.push({ chemin: racine, raison: message(erreur) })
    return bilan
  }
  const raisonDeGarder = (nom: string, copie: string): string | undefined => {
    const maintenant = (entree.maintenant ?? Date.now)()
    if (executions && !estUneCopieDeFil(nom))
      return raisonDeGarderLExecution(nom, copie, { ...entree, executions, maintenant })
    if (entree.occupe(nom)) return `${nom} a un tour ou un envoi en cours`
    const decision = decisionPourLaCopie({
      copie,
      fils: entree.lireFils(),
      tourEnCours: entree.occupe,
      maintenant,
      ouverteA: ouvertureSurLeDisque(copie)
    })
    return decision.supprimer ? undefined : decision.raison
  }
  let commandes: string | undefined
  for (const nom of noms) {
    const copie = join(racine, nom)
    // Sans `.git`, rien ne dit de quel dépôt elle vient.
    if (!existsSync(join(copie, '.git')) || copieDUnAutreDepot(copie, entree.depot)) continue
    // Chaque niveau est vérifié : un lien mènerait hors de la copie, dans les données d'un autre.
    const presents = [...DOSSIERS_REGENERABLES, MIS_DE_COTE].filter(
      (dossier) =>
        estUnVraiDossier(join(copie, dossier.split('/')[0])) &&
        estUnVraiDossier(join(copie, dossier))
    )
    if (!presents.length) continue
    let garder: string | undefined
    try {
      garder = raisonDeGarder(nom, copie)
    } catch (erreur) {
      garder = `état non lu : ${message(erreur)}`
    }
    if (garder) {
      bilan.gardees.push({ chemin: copie, raison: garder })
      continue
    }
    try {
      commandes ??= await (entree.lireCommandes ?? commandesDansLesCopies)()
    } catch (erreur) {
      // Sans cette réponse, une app ouverte depuis une copie ne se verrait pas : rien ne part.
      bilan.echecs.push({ chemin: racine, raison: `programmes non lus : ${message(erreur)}` })
      return bilan
    }
    if (citeLaCopie(commandes, nom)) {
      bilan.gardees.push({ chemin: copie, raison: 'un programme tourne depuis cette copie' })
      continue
    }
    for (const dossier of presents) {
      const chemin = join(copie, dossier)
      try {
        const git = entree.runGit ?? (await defaultGitRunner())
        // Suivi par git, ou nouveau et non ignoré : c'est du travail, quel que soit le nom du dossier.
        // Un lien git mort ne répond plus : le dépôt juge à sa place, avec les règles de la copie.
        const parLeDepot = lienGitMort(copie)
          ? [`--git-dir=${join(entree.depot, '.git')}`, `--work-tree=${copie}`]
          : []
        const travail = await git(
          [...parLeDepot, 'ls-files', '--cached', '--others', '--exclude-standard', '--', dossier],
          copie
        )
        if (travail.trim()) {
          bilan.gardees.push({ chemin, raison: 'il porte des fichiers que git n’ignore pas' })
          continue
        }
        const octets = await octetsDe(chemin)
        // Relu et renommé dans le même geste synchrone : un tour qui démarre ensuite ne voit jamais un
        // dossier à moitié vidé, et Windows refuse le renommage si un fichier y est ouvert.
        const repris = raisonDeGarder(nom, copie)
        if (repris) {
          bilan.gardees.push({ chemin: copie, raison: repris })
          break
        }
        let aRetirer = chemin
        if (dossier !== MIS_DE_COTE) {
          mkdirSync(join(copie, MIS_DE_COTE), { recursive: true })
          aRetirer = join(copie, MIS_DE_COTE, `${dossier.replaceAll('/', '__')}-${Date.now()}`)
          renameSync(chemin, aRetirer)
        }
        await supprimerArbreAsync(aRetirer)
        bilan.vides.push({ chemin, octets })
      } catch (erreur) {
        bilan.echecs.push({ chemin, raison: message(erreur) })
      }
    }
    // Encore plein (une suppression a échoué) ou déjà parti : la passe suivante s'en charge.
    await rmdir(join(copie, MIS_DE_COTE)).catch(() => undefined)
  }
  return bilan
}
