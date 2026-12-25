/**
 * LÈVE UN `index.lock` ORPHELIN, que git ne lèvera jamais seul.
 *
 * Git crée `.git/index.lock` vide, y écrit le nouvel index, puis le renomme en `index`. Une
 * commande coupée entre les deux (délai dépassé, app arrêtée) laisse le fichier VIDE sur place, et
 * chaque commande qui écrit l'index échoue ensuite sur « Unable to create '.git/index.lock': File
 * exists ». Mesuré deux fois sur ce poste : un verrou du 2026-11-13 a bloqué l'entrée dans main
 * pendant une journée, puis un verrou du 2026-12-21 a bloqué la mise à jour trois jours, chaque
 * fois jusqu'à ce qu'un humain supprime le fichier.
 *
 * Deux signes ensemble le distinguent d'un verrou TENU : il est vide (une écriture en cours le
 * remplit), et il est plus vieux que n'importe quelle commande d'index, même sur un disque saturé.
 * Un verrou qui porte du contenu n'est jamais touché : c'est aussi la forme des verrous que l'app
 * pose elle-même (`acquireCompensationIndexLock`, contenu JSON).
 */
import { rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Au-delà, aucune commande git d'index n'est encore en vie, même sur le disque mécanique saturé. */
export const AGE_MINIMAL_VERROU_ORPHELIN_MS = 10 * 60_000

export interface VerrouOrphelinLeve {
  chemin: string
  /** Date du verrou retiré : c'est l'heure où la commande git a été coupée. */
  date: Date
}

/**
 * Retire `<dossierGit>/index.lock` s'il est orphelin (vide ET plus vieux que le seuil), et dit
 * lequel. Rend `undefined` dans tous les autres cas : pas de verrou, verrou récent ou non vide,
 * ou suppression refusée par Windows (le fichier est alors encore ouvert par un processus vivant).
 */
export function leverVerrouIndexOrphelin(
  dossierGit: string,
  maintenant: number = Date.now()
): VerrouOrphelinLeve | undefined {
  const chemin = join(dossierGit, 'index.lock')
  try {
    const etat = statSync(chemin)
    if (!etat.isFile() || etat.size > 0) return undefined
    if (maintenant - etat.mtimeMs < AGE_MINIMAL_VERROU_ORPHELIN_MS) return undefined
    rmSync(chemin)
    return { chemin, date: etat.mtime }
  } catch {
    // Absent (le cas normal) ou encore ouvert par un git vivant : il n'y a rien à lever.
    return undefined
  }
}
