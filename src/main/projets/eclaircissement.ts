/**
 * LA FIN DE LA QUÊTE « ÉCLAIRCIR » : l'agent qui la dit finie ne suffit pas, c'est `PROJET.md` qui en
 * décide. Sans effet : l'appelant lit le fichier et envoie le message.
 */
import {
  FICHIER_DU_PROJET,
  lireLaFiche,
  manquesPourConstruire,
  type ManquePourConstruire
} from '../../shared/fiche-projet'

export type Eclaircissement =
  { pret: true } | { pret: false; manques: ManquePourConstruire[]; message: string }

/** `texte` : le contenu de `PROJET.md`, `undefined` s'il n'existe pas. */
export function eclaircissement(texte: string | undefined): Eclaircissement {
  const manques = manquesPourConstruire(lireLaFiche(texte ?? ''))
  if (!manques.length) return { pret: true }
  return {
    pret: false,
    manques,
    message: [
      texte === undefined
        ? `Le projet n’est pas encore éclairci : \`${FICHIER_DU_PROJET}\` n’existe pas à la racine.`
        : `Le projet n’est pas encore éclairci. Dans \`${FICHIER_DU_PROJET}\` :`,
      '',
      ...manques.map((m) => `- ${m.texte}`),
      '',
      'Si ma réponse est déjà dans ce fil, note-la sans me la redemander. Une promesse vague, réécris-la toi-même : ' +
        'un geste → ce qu’on voit. Pour le reste, pose-moi la première question qui manque, une seule, avec ton conseil.'
    ].join('\n')
  }
}
