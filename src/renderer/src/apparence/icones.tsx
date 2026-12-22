import { useApparence, type JeuIcones } from './apparence'
import { JEUX_DESSINES, OBJETS, TRACES, type ObjetIcone } from './dessins-icones'

/** L'icône d'un objet dans un jeu donné. Décorative : le nom de l'entrée est écrit à côté. */
export function IconeDuJeu({
  nom,
  jeu
}: {
  nom: ObjetIcone
  jeu: Exclude<JeuIcones, 'autowin'>
}): React.JSX.Element {
  const rang = OBJETS.indexOf(nom)
  if (JEUX_DESSINES.includes(jeu))
    return (
      <i
        className="icone-jeu"
        data-jeu={jeu}
        aria-hidden="true"
        style={{ backgroundPosition: `${(rang % 5) * 25}% ${(Math.floor(rang / 5) * 100) / 3}%` }}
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
