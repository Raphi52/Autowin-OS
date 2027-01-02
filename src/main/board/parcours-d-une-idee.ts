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
  details: [
    {
      pourquoi: 'Sans tes réponses, l’agent choisirait à ta place.',
      comment: 'Dans ce fil : chaque question arrive avec des réponses à cliquer et un conseil.'
    },
    {
      pourquoi: 'Un malentendu se corrige ici en un mot, et plus tard en refaisant.',
      comment: 'Le résumé s’affiche dans ce fil ; ton oui termine la quête.'
    }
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
  details: [
    {
      pourquoi: 'Un goût se reconnaît en comparant, rarement en le décrivant.',
      comment: 'Les trois images s’affichent dans le fil ; tu cliques celle que tu gardes.'
    },
    {
      pourquoi: 'Un bel écran peut cacher un geste pénible.',
      comment:
        'Le fil montre chaque écran du geste, dans l’allure choisie ; ton oui en fait le modèle.'
    }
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
  details: [
    {
      pourquoi: 'Qui l’a construit ne voit plus ce qui manque au premier démarrage.',
      comment: 'Un fil neuf suit seulement « Pour l’essayer » dans `PROJET.md`.'
    },
    {
      pourquoi: 'Une promesse jamais jouée n’est qu’une intention.',
      comment:
        'Chaque geste de la fiche est refait en entier ; un écart devient une quête de réparation.'
    }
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
  details: [
    {
      pourquoi: 'Le refaire à côté donnerait deux versions du même geste.',
      comment: 'L’agent cherche ce geste dans le projet et l’essaie.'
    },
    {
      pourquoi: 'Aucune autre quête ne s’en charge.',
      comment: 'L’agent part de ce qui existe et n’ajoute que la part absente.'
    },
    {
      pourquoi: 'Seul le geste rejoué montre que la promesse est tenue.',
      comment: 'L’agent ouvre le projet, fait le geste et compare avec le résultat attendu.'
    }
  ],
  effort: 'moyen',
  promesses: [id],
  ...(apres.length ? { apres } : {})
})
