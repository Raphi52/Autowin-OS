import type { ObjetIcone } from '../apparence/dessins-icones'
import { IconeDuJeu, IconeGeste } from '../apparence/icones'
import './IconeDeRubrique.css'

export type TonDeRubrique = 'gold' | 'rose' | 'violet' | 'ok' | 'err'

/**
 * L'icône devant le nom d'un onglet, d'une rubrique ou d'un groupe, dans une couleur du thème. Les icônes
 * d'Autowin n'ont rien pour ces objets : elle y prend le dessin à deux tons, et celui du jeu choisi ailleurs.
 */
export function IconeDeRubrique({
  nom,
  ton
}: {
  nom: ObjetIcone
  ton: TonDeRubrique
}): React.JSX.Element {
  return (
    <span className="icone-rubrique" data-ton={ton} aria-hidden="true">
      <IconeGeste nom={nom} taille={16}>
        <IconeDuJeu nom={nom} jeu="deux-tons" />
      </IconeGeste>
    </span>
  )
}
