import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import {
  attendreFichier,
  deposerFichier,
  depotEnCours,
  viderFichiersEnAttente
} from '../gel/ecriture-hors-fil'

/**
 * MODIFIER UN RUN.md SANS TENIR LA FENÊTRE. Il se relit et se réécrit à chaque étape d'une tâche : en
 * bloquant, 50 s de fenêtre figée en deux jours, 29 s d'un coup (`gels.jsonl`, 2026-12-20).
 *
 * UNE FILE PAR FICHIER : une étape, un changement de compte et la clôture modifient le même fichier à
 * quelques millisecondes d'écart. Chacune relit ce que la précédente a laissé, sinon la dernière
 * effacerait les autres. Le fichier se relit À CHAQUE FOIS sur le disque : un agent peut l'avoir édité.
 */
type Modification = (md: string) => string

const files = new Map<string, { attente: Modification[]; boucle: Promise<void> }>()

async function derouler(chemin: string, attente: Modification[]): Promise<void> {
  while (attente.length > 0) {
    try {
      const md = depotEnCours(chemin) ?? (await readFile(chemin, 'utf8'))
      // Retirées APRÈS la lecture : la fermeture de l'app reprend tout ce qui est encore ici.
      const suivant = appliquer(md, attente.splice(0))
      if (suivant !== md) deposerFichier(chemin, suivant)
      await attendreFichier(chemin)
    } catch {
      // Au mieux : un RUN.md illisible garde sa version d'avant, la tâche continue.
      attente.length = 0
    }
  }
  files.delete(chemin)
}

/** Une modification qui échoue ne retient pas les autres. */
function appliquer(md: string, modifications: readonly Modification[]): string {
  return modifications.reduce((texte, modifier) => {
    try {
      return modifier(texte)
    } catch {
      return texte
    }
  }, md)
}

/** Rendue quand la modification est posée (ou refusée). Ne rejette jamais. */
export function modifierLeRunMd(chemin: string, modification: Modification): Promise<void> {
  const file = files.get(chemin)
  if (file) {
    file.attente.push(modification)
    return file.boucle
  }
  const attente = [modification]
  const boucle = Promise.resolve().then(() => derouler(chemin, attente))
  files.set(chemin, { attente, boucle })
  return boucle
}

/**
 * Pose sur place les modifications pas encore faites : à n'appeler que depuis `before-quit`. Une clôture
 * perdue laisserait la tâche « en cours » jusqu'au prochain démarrage, qui la dirait interrompue.
 */
export function terminerLesRunMdEnAttente(): void {
  for (const [chemin, { attente }] of files) {
    const restantes = attente.splice(0)
    if (restantes.length === 0) continue
    try {
      const md = depotEnCours(chemin) ?? readFileSync(chemin, 'utf8')
      deposerFichier(chemin, appliquer(md, restantes))
    } catch {
      // Même repli que hors fermeture : le RUN.md garde sa version d'avant.
    }
  }
  viderFichiersEnAttente()
}
