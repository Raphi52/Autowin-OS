import type { ReactNode } from 'react'

/** Un texte qui a sa version courte : la feuille l'échange quand la barre se resserre (BarreDuFil.css). */
export function TexteAmple({ ample, serre }: { ample: string; serre: string }): React.JSX.Element {
  return (
    <span className="barre-fil-ample" data-serre={serre}>
      <span>{ample}</span>
    </span>
  )
}

/** Une info de la barre du haut du fil : son étiquette au-dessus, sa valeur dessous. */
export function InfoDuFil({
  nom,
  etiquette,
  cede,
  children,
  ...reste
}: {
  nom: string
  etiquette: ReactNode
  /** Le cran à partir duquel l'info passe derrière « +N » ; absent = toujours dans la barre. */
  cede?: number
  children: ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>): React.JSX.Element {
  return (
    <div className={`barre-fil-info est-${nom}`} data-cede={cede} {...reste}>
      <small>{etiquette}</small>
      {children}
    </div>
  )
}
