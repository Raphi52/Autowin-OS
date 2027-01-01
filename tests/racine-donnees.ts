import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer'
import { DOSSIER_A_EPARGNER } from './temp-cleanup'

/**
 * UN DOSSIER DE DONNÉES PAR LANCEMENT DE VITEST, effacé à la fin.
 *
 * Il était commun à toutes les suites du poste et jamais vidé. MESURÉ le 2026-12-31 : le journal
 * `prompt-observability/conv-1.jsonl` y pesait 47,9 Mo, écrit par des tests qui nomment tous leur fil
 * « conv-1 », et y ajouter une ligne a pris jusqu'à 11 s. Deux suites jouées ensemble y lisaient aussi
 * les fichiers l'une de l'autre.
 *
 * Le numéro du processus et son heure de départ : la même valeur à chaque relecture de la configuration
 * (vitest la relit pour chaque groupe), une autre pour chaque lancement, même si Windows redonne le numéro.
 */
export function racineDonneesDuLancement(
  temporaire: string = tmpdir(),
  pid: number = process.pid,
  depart: number = performance.timeOrigin
): string {
  return join(temporaire, `${DOSSIER_A_EPARGNER}-${pid}-${Math.round(depart)}`)
}

/** Gardé d'un lancement à l'autre : le programme qui lance les agents s'y compile une seule fois. */
export const PROGRAMMES_DU_RELAIS = join(tmpdir(), DOSSIER_A_EPARGNER, 'programmes-du-relais')

/** Crée le dossier, et rend de quoi l'effacer. */
export function ouvrirRacineDonnees(racine: string = racineDonneesDuLancement()): () => void {
  mkdirSync(racine, { recursive: true })
  return () => {
    try {
      supprimerArbre(racine)
    } catch {
      // Un fichier encore ouvert ne rend pas la suite rouge : la purge des plus de 24 h le reprendra.
    }
  }
}

export default function setup(): () => void {
  return ouvrirRacineDonnees()
}
