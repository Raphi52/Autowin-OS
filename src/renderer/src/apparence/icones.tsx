import { useApparence, type JeuIcones } from './apparence'
import {
  JEUX_DESSINES,
  OBJETS,
  OBJETS_DE_LA_BARRE,
  TRACES,
  type ObjetIcone
} from './dessins-icones'
import {
  OBJET_DU_GLYPHE,
  OBJETS_DES_ETATS,
  OBJETS_DES_GESTES,
  type IconeDuGlyphe
} from './dessins-gestes'

/** Les planches d'un jeu dessiné : leurs objets dans l'ordre, et leurs colonnes et rangées. */
const PLANCHES: readonly {
  nom: 'menu' | 'barre' | 'gestes' | 'etats'
  objets: readonly string[]
  colonnes: number
  rangees: number
}[] = [
  { nom: 'menu', objets: OBJETS, colonnes: 5, rangees: 4 },
  { nom: 'barre', objets: OBJETS_DE_LA_BARRE, colonnes: 4, rangees: 4 },
  { nom: 'gestes', objets: OBJETS_DES_GESTES, colonnes: 6, rangees: 5 },
  { nom: 'etats', objets: OBJETS_DES_ETATS, colonnes: 6, rangees: 5 }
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
  const { colonnes, rangees } = planche
  if (JEUX_DESSINES.includes(jeu))
    return (
      <i
        className="icone-jeu"
        data-jeu={jeu}
        data-planche={planche.nom}
        aria-hidden="true"
        style={{
          backgroundPosition: `${((rang % colonnes) * 100) / (colonnes - 1)}% ${(Math.floor(rang / colonnes) * 100) / (rangees - 1)}%`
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

/**
 * L'icône d'un bouton, d'un menu ou d'une ligne : le dessin d'Autowin (`children`), ou celle du jeu
 * choisi, dans une boîte de `taille` pixels (à défaut, celle du texte autour).
 */
export function IconeGeste({
  nom,
  tours,
  taille,
  children = null
}: {
  nom: ObjetIcone
  /** Quarts de tour vers la droite : le chevron et la flèche sont dessinés vers le bas. */
  tours?: IconeDuGlyphe[1]
  taille?: number
  children?: React.ReactNode
}): React.JSX.Element {
  const { icones } = useApparence()
  if (icones === 'autowin') return <>{children}</>
  return (
    <span
      className="icone-geste"
      data-objet={nom}
      data-tours={tours}
      style={taille ? { width: taille, height: taille } : undefined}
      aria-hidden="true"
    >
      <IconeDuJeu nom={nom} jeu={icones} />
    </span>
  )
}

const SYMBOLES = Object.keys(OBJET_DU_GLYPHE)
/** Le signe tel quel dans une expression régulière. */
const brut = (g: string): string => (g === '+' ? '\\+' : g)
/** Dans une phrase, ces deux-là sont de la ponctuation. */
const SEULEMENT_ISOLES = ['!', '?']
const enTete = new RegExp(
  `^(${SYMBOLES.filter((g) => !SEULEMENT_ISOLES.includes(g))
    .map(brut)
    .join('|')})\\uFE0F?(?=\\s)`,
  'u'
)
const enQueue = new RegExp(
  `(?<=\\s)(${SYMBOLES.filter((g) => !SEULEMENT_ISOLES.includes(g))
    .map(brut)
    .join('|')})\\uFE0F?$`,
  'u'
)

/**
 * Un texte dont le premier ou le dernier signe est un symbole (« × », « ↻ Relancer », « Détail → ») : avec
 * les icônes d'Autowin il s'affiche tel quel, avec un autre jeu le symbole devient l'icône du jeu.
 */
export function Glyphe({ children }: { children: string }): React.JSX.Element {
  const { icones } = useApparence()
  if (icones === 'autowin') return <>{children}</>
  const seul = OBJET_DU_GLYPHE[children.trim().replace(/\uFE0F/gu, '')]
  if (seul) return <IconeGeste nom={seul[0]} tours={seul[1]} />
  const debut = enTete.exec(children)
  const fin = enQueue.exec(children)
  const icone = (trouve: RegExpExecArray | null): React.ReactNode => {
    if (!trouve) return null
    const [nom, tours] = OBJET_DU_GLYPHE[trouve[1]]
    return <IconeGeste nom={nom} tours={tours} />
  }
  return (
    <>
      {icone(debut)}
      {children.slice(debut?.[0].length ?? 0, fin?.index)}
      {icone(fin)}
    </>
  )
}
