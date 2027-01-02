import { arbreDeLaCopie } from '../orchestration/garder-un-essai'
import { defaultGitRunner } from '../runs/run-autoclose'
import { AGE_MAX_D_UN_VERT_MS } from './passages-de-controle'

/**
 * UNE SUITE ENTIÈRE DÉJÀ VERTE SUR LE MÊME CONTENU NE SE REJOUE PAS.
 *
 * Un travail est contrôlé à son entrée dans la branche, puis la branche l'est encore avant son envoi en
 * ligne : deux copies, le même contenu. Sans vitest, chaque contrôle joue toute la suite du projet ; la
 * seconde durait 40 min, prenait les places de tests et retenait les travaux qui attendaient leur entrée.
 *
 * Le contenu est l'arbre git de ce qui est testé, fichiers non suivis compris. En mémoire seulement : après
 * un redémarrage, la suite se rejoue.
 */
const vertes = new Map<string, { depuis: number; commande: string }>()

/** L'arbre testé, ou `undefined` s'il est illisible : rien ne se réutilise alors. */
export async function contenuTeste(repo: string): Promise<string | undefined> {
  try {
    return await arbreDeLaCopie(repo, await defaultGitRunner())
  } catch {
    return undefined
  }
}

/** La commande déjà verte sur ce contenu. */
export function suiteDejaVerte(contenu: string | undefined): string | undefined {
  for (const [arbre, { depuis }] of vertes)
    if (Date.now() - depuis > AGE_MAX_D_UN_VERT_MS) vertes.delete(arbre)
  return contenu === undefined ? undefined : vertes.get(contenu)?.commande
}

/** `avant` et `apres` : un fichier changé pendant la suite, et plus rien ne dit sur quoi le vert a porté. */
export function noterSuiteVerte(
  avant: string | undefined,
  apres: string | undefined,
  commande: string
): void {
  if (avant !== undefined && avant === apres) vertes.set(avant, { depuis: Date.now(), commande })
}
