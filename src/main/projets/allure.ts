/**
 * L'ALLURE D'UN PROJET, montrée avant de coder : l'étape est-elle due, faite ou sans objet ? La méthode est
 * dans `skills/quetes/references/allure.md` ; ici, seulement ce que la fiche et les fichiers prouvent.
 * La fiche ne suffit pas : une maquette citée mais effacée ne guide plus personne.
 */
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { FicheDuProjet } from '../../shared/fiche-projet'

export const DOSSIER_DES_MAQUETTES = 'maquettes'

export type AllureDuProjet =
  | { etat: 'sans-objet' }
  | { etat: 'due'; raison: 'jamais-choisie' }
  /** `image` : la maquette que la fiche cite et que le projet n'a pas. */
  | { etat: 'due'; raison: 'image-disparue'; image: string }
  /** Chemins relatifs au projet, avec des « / ». `html` manque si seule l'image est restée. */
  | { etat: 'faite'; image: string; html?: string }

const IMAGE = /\.(?:png|jpe?g|webp|svg|gif)$/i

/** Le chemin relatif au projet, ou `undefined` s'il en sort. */
function dansLeProjet(dossier: string, chemin: string): string | undefined {
  const relatif = relative(resolve(dossier), resolve(dossier, chemin.replace(/\\/g, '/')))
  if (!relatif || relatif === '..' || relatif.startsWith(`..${sep}`) || isAbsolute(relatif))
    return undefined
  return relatif.split(sep).join('/')
}

async function fichierRempli(dossier: string, relatif: string): Promise<boolean> {
  try {
    const infos = await stat(resolve(dossier, relatif))
    return infos.isFile() && infos.size > 0
  } catch {
    // Absent ou illisible : dans les deux cas, une quête ne pourra pas l'ouvrir.
    return false
  }
}

export async function allureDuProjet(
  { allure }: Pick<FicheDuProjet, 'allure'>,
  dossier: string
): Promise<AllureDuProjet> {
  const image = allure.image && dansLeProjet(dossier, allure.image)
  // « Sans écran de connexion » se lit aussi « sans écran » : une maquette rangée dit le contraire. Une
  // image citée ailleurs peut être le résultat même d'un projet sans écran.
  const maquette = image && image.toLowerCase().startsWith(`${DOSSIER_DES_MAQUETTES}/`)
  if (allure.sansEcran && !maquette) return { etat: 'sans-objet' }
  if (!allure.image) return { etat: 'due', raison: 'jamais-choisie' }
  if (!image || !IMAGE.test(image) || !(await fichierRempli(dossier, image)))
    return { etat: 'due', raison: 'image-disparue', image: allure.image }
  const html = image.replace(IMAGE, '.html')
  return { etat: 'faite', image, ...((await fichierRempli(dossier, html)) ? { html } : {}) }
}

/** Ce qui s'ajoute au message d'une quête de construction. Vide tant qu'aucune maquette n'est à suivre. */
export function consigneDeLAllure(allure: AllureDuProjet): string {
  if (allure.etat !== 'faite') return ''
  const source = allure.html ? ` (sa source : \`${allure.html}\`)` : ''
  return [
    `L’allure est déjà choisie : avant de toucher à un écran, ouvre \`${allure.image}\`${source}.`,
    'Reprends sa disposition, ses couleurs et ses mots ; un écran qu’elle ne montre pas suit le même style.',
    'Avant de dire « fini », capture ton écran à la même taille, pose-le à côté d’elle et corrige chaque écart.',
    'S’il en reste un que tu ne peux pas corriger, dis-le-moi.'
  ].join(' ')
}
