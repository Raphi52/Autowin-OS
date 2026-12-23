import type { ReactNode } from 'react'
import { Icone } from '../apparence/icones'
import type { ObjetIcone } from '../apparence/dessins-icones'

/** Un texte qui a sa version courte : la feuille l'échange quand la barre se resserre (BarreDuFil.css). */
export function TexteAmple({ ample, serre }: { ample: string; serre: string }): React.JSX.Element {
  return (
    <span className="barre-fil-ample" data-serre={serre}>
      <span>{ample}</span>
    </span>
  )
}

/** Une icône du jeu choisi dans l'apparence, et l'émoji qui la remplace avec les icônes d'Autowin. */
export type IconeDInfo = readonly [ObjetIcone, string]

/** Une info de la barre du haut du fil : son icône, son étiquette au-dessus, sa valeur dessous. */
export function InfoDuFil({
  nom,
  icone,
  etiquette,
  cede,
  children,
  ...reste
}: {
  nom: string
  icone?: IconeDInfo
  etiquette: ReactNode
  /** Le cran à partir duquel l'info passe derrière « +N » ; absent = toujours dans la barre. */
  cede?: number
  children: ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>): React.JSX.Element {
  return (
    <div className={`barre-fil-info est-${nom}`} data-cede={cede} {...reste}>
      <small>
        {icone && (
          <span className="barre-fil-icone" aria-hidden="true">
            <Icone nom={icone[0]} defaut={icone[1]} />
          </span>
        )}
        <span className="barre-fil-etiquette">{etiquette}</span>
      </small>
      {children}
    </div>
  )
}
