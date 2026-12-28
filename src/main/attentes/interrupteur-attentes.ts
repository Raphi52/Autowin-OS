import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dossierDesAttentes } from './memoire-des-attentes'

/**
 * L'INTERRUPTEUR DES RÉGLAGES : allumé, l'app agit sur une attente figée ; éteint, elle observe et
 * note seulement ce qu'elle aurait fait.
 *
 * Allumé par défaut : `scripts/rejeu-des-attentes.mjs` finit en code 0 avec ce code. S'il repasse en
 * code 1, c'est ce défaut qu'on éteint, pas le rejeu qu'on desserre.
 */
const ALLUME_PAR_DEFAUT = true

let connu: { fichier: string; permis: boolean } | undefined

/** Synchrone, lu une fois : aucun autre programme n'écrit ce fichier. Hors de l'app (tests), éteint. */
export function agirPermis(dossier = dossierDesAttentes()): boolean {
  if (!dossier) return false
  const fichier = join(dossier, 'reglage.json')
  if (connu?.fichier !== fichier) connu = { fichier, permis: lire(fichier) }
  return connu.permis
}

function lire(fichier: string): boolean {
  let brut: string
  try {
    brut = readFileSync(fichier, 'utf8')
  } catch (erreur) {
    return (erreur as NodeJS.ErrnoException).code === 'ENOENT' ? ALLUME_PAR_DEFAUT : false
  }
  try {
    // Réglage abîmé : l'utilisateur l'avait peut-être éteint.
    return (JSON.parse(brut) as { agir?: unknown }).agir === true
  } catch {
    return false
  }
}

/** Vaut dès le prochain regard, tours en cours compris. */
export async function reglerAgir(
  permis: boolean,
  dossier = dossierDesAttentes()
): Promise<boolean> {
  if (!dossier) return false
  const fichier = join(dossier, 'reglage.json')
  await mkdir(dirname(fichier), { recursive: true })
  await writeFile(`${fichier}.tmp`, JSON.stringify({ agir: permis }), 'utf8')
  await rename(`${fichier}.tmp`, fichier)
  connu = { fichier, permis }
  return permis
}
