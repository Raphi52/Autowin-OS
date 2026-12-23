import { useApparence, type JeuIcones } from './apparence'
import {
  JEUX_DESSINES,
  OBJETS,
  OBJETS_DE_LA_BARRE,
  TRACES,
  type ObjetIcone
} from './dessins-icones'

/** Les deux planches d'un jeu dessiné : leurs objets dans l'ordre, et leur nombre de colonnes. */
const PLANCHES: readonly { nom: 'menu' | 'barre'; objets: readonly string[]; colonnes: number }[] =
  [
    { nom: 'menu', objets: OBJETS, colonnes: 5 },
    { nom: 'barre', objets: OBJETS_DE_LA_BARRE, colonnes: 4 }
  ]

/** L'icône d'un objet dans un jeu donné. Décorative : le nom de l'entrée est écrit à côté. */
export function IconeDuJeu({
  nom,
  jeu
}: {
  nom: ObjetIcone
  jeu: Exclude<JeuIcones, 'autowin'>
}): React.JSX.Element {
  const planche = PLANCHES.find((p) => p.objets.includes(nom)) ?? PLANCHES[0]
  const rang = planche.objets.indexOf(nom)
  const { colonnes } = planche
  const derniereRangee = Math.ceil(planche.objets.length / colonnes) - 1
  if (JEUX_DESSINES.includes(jeu))
    return (
      <i
        className="icone-jeu"
        data-jeu={jeu}
        data-planche={planche.nom}
        aria-hidden="true"
        style={{
          backgroundPosition: `${((rang % colonnes) * 100) / (colonnes - 1)}% ${(Math.floor(rang / colonnes) * 100) / derniereRangee}%`
        }}
      />
    )
  return (
    <svg
      className="icone-jeu"
      data-jeu={jeu}
      data-ton={rang % 4}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {TRACES[nom].map(([role, d]) => (
        <path key={d} className={`icone-jeu__${role}`} d={d} />
      ))}
    </svg>
  )
}

/** L'icône dans le jeu choisi ; `defaut` est celle d'Autowin (rien, là où l'app n'en montrait pas). */
export function Icone({
  nom,
  defaut = null
}: {
  nom: ObjetIcone
  defaut?: React.ReactNode
}): React.JSX.Element {
  const { icones } = useApparence()
  return icones === 'autowin' ? <>{defaut}</> : <IconeDuJeu nom={nom} jeu={icones} />
}
