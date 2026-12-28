/**
 * LA DERNIÈRE VILLE MESURÉE, GARDÉE SUR CE POSTE — ce que l'Accueil montre en attendant la neuve.
 *
 * Mesurer la ville relit les fichiers et l'historique git de chaque projet, et rien n'en reste en
 * mémoire après un redémarrage. Ce fichier n'est qu'un cache : absent ou illisible, la vue attend.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { VilleDuPoste } from '../../shared/ville'
import { ecrireEntier } from './board-dossier'

export const FICHIER_DE_LA_VILLE = 'ville-gardee.json'
/** À augmenter quand la forme de `VilleDuPoste` change : une ville d'une autre forme ne se lit pas. */
const FORME = 1

const estUnObjet = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const estUneVille = (v: unknown): v is VilleDuPoste =>
  estUnObjet(v) &&
  estUnObjet(v.fils) &&
  Array.isArray(v.projets) &&
  v.projets.every((p) => estUnObjet(p) && Array.isArray(p.demandes))

function villeLisible(brut: unknown): VilleDuPoste | null {
  return estUnObjet(brut) && brut.forme === FORME && estUneVille(brut.ville) ? brut.ville : null
}

export function creerVilleGardee({ racine }: { racine: string }): {
  lire: () => Promise<VilleDuPoste | null>
  /** Ne rejette jamais : une ville non gardée ne coûte que l'attente de la prochaine ouverture. */
  retenir: (ville: VilleDuPoste) => Promise<void>
} {
  const fichier = join(racine, FICHIER_DE_LA_VILLE)
  let ecrit = ''
  let file = Promise.resolve()
  return {
    lire: async () => {
      try {
        return villeLisible(JSON.parse(await readFile(fichier, 'utf8')))
      } catch {
        return null
      }
    },
    retenir: (ville) => {
      file = file.then(async () => {
        // La vue relit la ville chaque minute : la même ne se réécrit pas.
        const contenu = JSON.stringify({ forme: FORME, ville })
        if (contenu === ecrit) return
        try {
          await ecrireEntier(fichier, contenu)
          ecrit = contenu
        } catch (erreur) {
          console.warn('[ville] dernière ville non gardée :', erreur)
        }
      })
      return file
    }
  }
}
