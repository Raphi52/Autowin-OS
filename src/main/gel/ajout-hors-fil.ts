import { appendFileSync, mkdirSync } from 'node:fs'
import { appendFile, mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * AJOUTER UNE LIGNE À UN JOURNAL HORS DU FIL PRINCIPAL. `appendFileSync` attend le disque avec la
 * fenêtre : sur un disque saturé, une ligne de 300 octets l'a figée plusieurs secondes.
 *
 * Ce que l'ajout synchrone donnait sans y penser, et qui tient ici :
 *  - L'ORDRE : une seule écriture en vol par fichier ; ce qui arrive pendant part avec la suivante.
 *  - RELIRE SES AJOUTS : `ajoutsEnAttente` rend ce qui n'est pas encore sur le disque.
 *  - LA FERMETURE : `viderLesAjoutsEnAttente`, depuis `before-quit`, pose le reste sur place.
 *
 * LA LIMITE : un plantage du processus perd ce qui n'est pas encore posé. Un journal où chaque ligne est
 * une preuve (`trace-store.ts`) garde donc son écriture synchrone.
 */
interface File {
  /** Partis vers le disque : ils y sont peut-être déjà. */
  enVol: string[]
  attente: string[]
  boucle?: Promise<void>
  /** Le journal a été supprimé pendant que `enVol` partait : l'écriture l'aura recréé. */
  aEffacer?: boolean
}

const files = new Map<string, File>()

async function derouler(chemin: string, file: File): Promise<void> {
  while (file.attente.length > 0) {
    file.enVol = file.attente
    file.attente = []
    try {
      await mkdir(dirname(chemin), { recursive: true })
      await appendFile(chemin, file.enVol.join(''), 'utf8')
    } catch (erreur) {
      // Journal d'appoint : la ligne manque, l'action notée continue.
      console.warn(`[ajout-hors-fil] ${chemin} non complété :`, erreur)
    }
    file.enVol = []
    if (file.aEffacer) {
      file.aEffacer = false
      await rm(chemin, { force: true }).catch(() => undefined)
    }
  }
  file.boucle = undefined
  if (files.get(chemin) === file) files.delete(chemin)
}

/** Ajoute `texte` à la fin du fichier et rend la main. Le dossier est créé s'il manque. */
export function ajouterAuFichier(chemin: string, texte: string): void {
  const file = files.get(chemin) ?? { enVol: [], attente: [] }
  files.set(chemin, file)
  file.attente.push(texte)
  // Un `await` d'abord : une rafale du même tour de boucle part en une seule écriture.
  file.boucle ??= Promise.resolve().then(() => derouler(chemin, file))
}

/**
 * Ce qui manque peut-être encore au disque, dans l'ordre : `enVol` peut y être déjà, `attente` non. Un
 * lecteur synchrone le recolle à ce qu'il lit (`avecLesAjouts`).
 */
export function ajoutsEnAttente(chemin: string): { enVol: string[]; attente: string[] } {
  const file = files.get(chemin)
  if (!file) return { enVol: [], attente: [] }
  return { enVol: file.aEffacer ? [] : [...file.enVol], attente: [...file.attente] }
}

/** Le contenu du fichier tel que ses ajouts le laisseront : `surDisque` plus ce qui n'y est pas encore. */
export function avecLesAjouts(chemin: string, surDisque: string): string {
  const { enVol, attente } = ajoutsEnAttente(chemin)
  const lot = enVol.join('')
  return (lot && surDisque.endsWith(lot) ? surDisque : surDisque + lot) + attente.join('')
}

/**
 * Le journal va être supprimé : ce qui attendait est oublié, et ce qui partait ne le ressuscitera pas.
 * Rend vrai s'il restait quelque chose à écrire.
 */
export function oublierLesAjouts(chemin: string): boolean {
  const file = files.get(chemin)
  if (!file) return false
  file.attente = []
  if (file.enVol.length > 0) file.aEffacer = true
  return true
}

/** Attend que tout ajout déjà demandé à ce fichier soit posé (ou refusé), sans tenir le fil. */
export async function attendreLesAjouts(chemin: string): Promise<void> {
  await files.get(chemin)?.boucle
}

/**
 * Pose sur place ce qui n'est pas parti : à n'appeler que depuis `before-quit`. Le lot en vol, lui, finit
 * seul dans le pool de Node ; le reposer le doublerait.
 */
export function viderLesAjoutsEnAttente(): void {
  for (const [chemin, file] of files) {
    const reste = file.attente.join('')
    file.attente = []
    if (!reste) continue
    try {
      mkdirSync(dirname(chemin), { recursive: true })
      appendFileSync(chemin, reste, 'utf8')
    } catch (erreur) {
      console.error(`[ajout-hors-fil] fermeture : ${chemin} non complété :`, erreur)
    }
  }
}
