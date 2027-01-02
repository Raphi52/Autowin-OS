/**
 * LE PARCOURS D'UNE IDÉE : ce que `PROJET.md` et les fichiers disent d'un projet, et l'étape que l'app doit
 * poser ensuite (l'allure, la recette). Sans mémoire ni envoi : `quetes-proposees.ts` garde et lance.
 *
 * L'allure et la recette sont des quêtes comme les autres, marquées par `sorte`, et non des moments de
 * plus : un `quetes-proposees.json` déjà sur un poste se relit tel quel, et le chemin garde ses six moments.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  FICHIER_DU_PROJET,
  lireLaFiche,
  suitLeFormat,
  type FicheDuProjet
} from '../../shared/fiche-projet'
import type { QueteProposee } from '../../shared/quetes-proposees'
import { bundledSkillsRoot } from '../app/native-registry'
import { allureDuProjet, type AllureDuProjet } from '../projets/allure'
import { eclaircissement, type Eclaircissement } from '../projets/eclaircissement'

export interface LectureDuProjet {
  /** `PROJET.md`, tel qu'il est sur le disque. */
  texte?: string
  fiche: FicheDuProjet
  /**
   * L'app peut contrôler ce projet : il est né d'une idée écrite ici, ou sa fiche a nos sections. Faux, il
   * garde le chemin d'avant la fiche.
   */
  guide: boolean
  eclairci: Eclaircissement
  allure: AllureDuProjet
}

export async function lireLeProjet(dossier: string, ne: boolean): Promise<LectureDuProjet> {
  const texte = await readFile(join(dossier, FICHIER_DU_PROJET), 'utf8').catch(
    (erreur: NodeJS.ErrnoException) => {
      // Verrouillé n'est pas absent : le dire vide ferait reposer des questions déjà tranchées.
      if (erreur.code !== 'ENOENT') throw erreur
      return undefined
    }
  )
  const fiche = lireLaFiche(texte ?? '')
  return {
    ...(texte === undefined ? {} : { texte }),
    fiche,
    guide: ne || (texte !== undefined && suitLeFormat(texte)),
    eclairci: eclaircissement(texte),
    allure: await allureDuProjet(fiche, dossier)
  }
}

/** Chemin complet : le fil d'une quête travaille dans le dossier du projet, pas dans celui d'Autowin. */
export const methodeDesQuetes = (nom: 'eclaircir' | 'allure' | 'recette'): string =>
  join(bundledSkillsRoot() ?? 'skills', 'quetes', 'references', `${nom}.md`)

/** La première quête d'une idée, menée dans le fil où elle a été écrite. */
export const QUETE_ECLAIRCIR: QueteProposee = {
  id: 'eclaircir',
  titre: 'Éclaircir ton idée',
  moment: 'eclaircir',
  pourquoi:
    'Ton idée laisse des choix ouverts. Les trancher maintenant évite de tout refaire ensuite.',
  etapes: [
    'Répondre à quelques questions simples, une à la fois.',
    'Relire en cinq lignes ce que sera ton projet, et dire oui.'
  ],
  effort: 'court'
}

export const QUETE_ALLURE: QueteProposee = {
  id: 'allure',
  sorte: 'allure',
  titre: 'Choisir l’allure de ton projet',
  moment: 'eclaircir',
  pourquoi:
    'Voir ce que tu vas obtenir avant de construire : changer une image coûte une minute, changer un projet fini coûte des jours.',
  etapes: [
    'Comparer trois propositions du même écran, et en prendre une.',
    'Voir le geste principal dessiné du début à la fin, et dire oui.'
  ],
  effort: 'court'
}

/** Son numéro est celui de la recette : la même ne s'ajoute pas deux fois, la suivante est une autre. */
export const queteDeRecette = (passe: number): QueteProposee => ({
  id: `recette-${passe}`,
  sorte: 'recette',
  titre: 'Essayer le projet pour de vrai',
  moment: 'finition',
  pourquoi:
    'Rien n’est fini sans avoir été essayé : quelqu’un qui n’a pas construit le projet l’ouvre et joue chaque promesse.',
  etapes: [
    'Ouvrir le projet comme quelqu’un qui le découvre.',
    'Jouer chaque promesse, et noter ce qui ne va pas.'
  ],
  effort: 'moyen'
})

/** Une promesse que l'étude a oubliée : construite quand même, après ce que l'étude a prévu. */
export const queteDeLaPromesse = (
  { id, texte }: FicheDuProjet['promesses'][number],
  apres: string[]
): QueteProposee => ({
  id: `promesse-${id.toLowerCase()}`,
  titre: `Tenir la promesse ${id}`,
  moment: 'coeur',
  pourquoi: `C’est promis, et rien d’autre sur le chemin ne s’en charge : « ${texte} ».`,
  etapes: [
    'Regarde si le projet le fait déjà.',
    'Construis ce qui manque.',
    `Contrôle : rejoue le geste en entier. Résultat attendu : ${texte}`
  ],
  effort: 'moyen',
  promesses: [id],
  ...(apres.length ? { apres } : {})
})
