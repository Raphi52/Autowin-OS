import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureAutowinAppData } from '../app/app-data'
import { lireProprietairesDeFichiers, type FilProprietaire } from '../fichiers/proprietaire-fichier'
import { defaultGitRunner, parsePorcelainPaths, type GitRunner } from '../runs/run-autoclose'

/**
 * LES BROUILLONS QU'UN TOUR DE RÉPARATION PEUT REMPLACER DANS LE DOSSIER PARTAGÉ.
 *
 * La porte refuse un travail quand un fichier visé est modifié et non commité dans le dossier partagé. Si ce
 * fichier est un reste du fil lui-même, le tour de réparation doit y poser la version de sa copie
 * (`reparation-du-refus.ts`) ; la garde d'écriture (`scripts/garde-ecriture-hors-copie.mjs`) refusait ce geste
 * comme toute écriture dans le dossier partagé, et les trois réparations échouaient l'une après l'autre.
 *
 * L'app relève donc, au départ de ce tour seulement, les fichiers que le registre attribue à CE fil et qui n'ont
 * pas bougé depuis. La garde reçoit la liste par l'environnement du CLI, que l'agent ne peut pas modifier : un
 * fichier de données, il pourrait l'écrire lui-même.
 */

/** Nom recopié dans la garde, qui n'importe rien du dépôt : `brouillons-a-poser.test.ts` joue les deux. */
export const VARIABLE_BROUILLONS_A_POSER = 'AUTOWIN_BROUILLONS_A_POSER'

/** Sous la limite de 32 Ko d'une variable d'environnement Windows. */
const TAILLE_MAX = 30_000
/** Le plafond d'un appel à `lireProprietairesDeFichiers`. */
const PAQUET = 50

export interface BrouillonsAPoser {
  copie: string
  /** Chemin relatif au dépôt → sha256 du brouillon tel qu'il est dans le dossier partagé. */
  fichiers: Record<string, string>
}

const parFil = new Map<string, BrouillonsAPoser>()

/** Le fichier est-il le brouillon intact de ce seul fil ? L'avoir seulement vu changer ne prouve rien. */
export function estUnBrouillonIntactDuFil(fils: readonly FilProprietaire[]): boolean {
  return fils.length > 0 && fils.every((f) => f.toi && f.diffInchange && !f.vuSeulement)
}

/** Empreinte d'un fichier ordinaire ; `undefined` s'il manque ou si c'est un lien. */
async function empreinte(chemin: string): Promise<string | undefined> {
  try {
    if (!(await lstat(chemin)).isFile()) return undefined
    return createHash('sha256')
      .update(await readFile(chemin))
      .digest('hex')
  } catch {
    return undefined
  }
}

/** Les brouillons intacts de ce fil que sa copie remplacerait ; `undefined` s'il n'y en a aucun. */
export async function releverLesBrouillons(entree: {
  conversationId: string
  copie: string
  depot: string
  runGit?: GitRunner
  spoolBase?: string
}): Promise<BrouillonsAPoser | undefined> {
  const { conversationId, copie, depot } = entree
  const git = entree.runGit ?? (await defaultGitRunner())
  const sales = parsePorcelainPaths(
    await git(
      ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
      depot
    )
  )
  // L'empreinte AVANT la question : un fichier retouché entre les deux n'a plus le diff du fil.
  const candidats = new Map<string, string>()
  for (const chemin of sales) {
    const [brouillon, version] = await Promise.all([
      empreinte(join(depot, chemin)),
      empreinte(join(copie, chemin))
    ])
    if (brouillon && version && brouillon !== version) candidats.set(chemin, brouillon)
  }
  const chemins = [...candidats.keys()]
  const fichiers: Record<string, string> = {}
  for (let i = 0; i < chemins.length; i += PAQUET) {
    const reponse = await lireProprietairesDeFichiers({
      workspace: depot,
      chemins: chemins.slice(i, i + PAQUET),
      conversationId,
      spoolBase: entree.spoolBase ?? ensureAutowinAppData()
    })
    for (const f of reponse.fichiers) {
      const brouillon = candidats.get(f.chemin)
      if (!brouillon || f.refus || !estUnBrouillonIntactDuFil(f.fils)) continue
      fichiers[f.chemin] = brouillon
      if (JSON.stringify({ copie, fichiers }).length > TAILLE_MAX) {
        delete fichiers[f.chemin]
        return { copie, fichiers }
      }
    }
  }
  return Object.keys(fichiers).length ? { copie, fichiers } : undefined
}

/**
 * Ouvre l'autorisation pour le tour de réparation qui part, et rend de quoi la fermer à sa fin. Ne lève pas :
 * sans relevé, la garde refuse comme avant.
 */
export async function ouvrirLesBrouillonsAPoser(
  entree: Parameters<typeof releverLesBrouillons>[0]
): Promise<() => void> {
  try {
    const releve = await releverLesBrouillons(entree)
    if (releve) parFil.set(entree.conversationId, releve)
  } catch (erreur) {
    console.warn('[reparation du refus] brouillons du fil non relevés :', erreur)
  }
  return () => void parFil.delete(entree.conversationId)
}

/** La variable à poser dans l'environnement du CLI de ce fil ; vide hors d'un tour de réparation. */
export function envDesBrouillonsAPoser(conversationId: string | undefined): Record<string, string> {
  const releve = parFil.get(conversationId?.trim() ?? '')
  return releve ? { [VARIABLE_BROUILLONS_A_POSER]: JSON.stringify(releve) } : {}
}
