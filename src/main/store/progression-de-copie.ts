import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * COMBIEN DE FICHIERS SONT DÉJÀ POSÉS : la preuve qu'une copie de travail avance.
 *
 * Git écrit la copie fichier par fichier et ne dit rien avant la fin. Sur un poste chargé, il lui faut
 * plus de trois minutes : ce compte distingue alors une création lente d'une création figée, que seul
 * un délai fixe confondait (voir `WorktreeOperationClient.run`).
 *
 * Compte la copie de l'agent et les copies d'intégration de sa publication, qui vivent sous une autre
 * racine. Les liens ne sont pas suivis : `node_modules` est une jonction vers le dépôt.
 */
export async function fichiersDesCopies(
  copie: string,
  racineDIntegration: string,
  agentId: string
): Promise<number> {
  const voisins = await readdir(racineDIntegration).catch(() => [])
  const integrations = voisins
    .filter((nom) => nom.startsWith(`integration__${agentId}__`))
    .map((nom) => join(racineDIntegration, nom))
  let total = 0
  for (const dossier of [copie, ...integrations]) {
    // Un dossier absent, ou qui bouge pendant la lecture, compte pour zéro : le contrôle suivant relit.
    const entrees = await readdir(dossier, { recursive: true, withFileTypes: true }).catch(() => [])
    total += entrees.length
  }
  return total
}
