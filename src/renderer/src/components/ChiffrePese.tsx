import { pese } from './chiffre-pese'

/** Le « 73 % » d'un texte traduit prend l'épaisseur ; ses mots gardent la police du texte. */
export function PourcentPese({
  texte,
  valeur,
  grand = false
}: {
  texte: string
  valeur: number
  /** À partir de 18 px : le trait part de plus fin. */
  grand?: boolean
}): React.JSX.Element {
  const nombre = /\d[\d.,]*\s?%/.exec(texte)
  if (!nombre) return <>{texte}</>
  return (
    <>
      {texte.slice(0, nombre.index)}
      <span className={`chiffre-pese${grand ? ' chiffre-pese--grand' : ''}`} style={pese(valeur)}>
        {nombre[0]}
      </span>
      {texte.slice(nombre.index + nombre[0].length)}
    </>
  )
}
