import { effortLabel, sortEfforts } from './model-effort-labels'
import { texteFil } from './chat-view-outils'

/** Le niveau d'effort du fil en crans dorés, sous sa valeur : un clic sur un cran le règle. */
export function JaugeEffort({
  efforts,
  effort,
  onChoisir,
  verrou
}: {
  /** Les niveaux du modèle, tels que le catalogue les donne. */
  efforts: string[]
  effort?: string
  onChoisir: (effort: string) => void
  /** Pourquoi le niveau ne se change pas maintenant (tour en cours) ; absent = réglable. */
  verrou?: string
}): React.JSX.Element | null {
  const crans = sortEfforts(efforts.filter((niveau) => niveau !== 'none'))
  if (crans.length === 0) return null
  const choisi = effort ? crans.indexOf(effort) : -1
  return (
    <span
      className="barre-fil-crans"
      role="radiogroup"
      aria-label={texteFil('entete.etiquette.effort')}
    >
      {crans.map((niveau, rang) => {
        const nom = effortLabel(niveau)
        return (
          <button
            key={niveau}
            type="button"
            role="radio"
            className={`barre-fil-cran${rang <= choisi ? ' est-plein' : ''}`}
            aria-checked={rang === choisi}
            aria-label={nom}
            aria-disabled={verrou ? true : undefined}
            title={verrou ? `${nom} — ${verrou}` : nom}
            onClick={() => {
              if (!verrou && rang !== choisi) onChoisir(niveau)
            }}
          />
        )
      })}
    </span>
  )
}
