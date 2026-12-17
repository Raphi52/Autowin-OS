import { useSyncExternalStore } from 'react'
import { useLangue } from '../langue'
import { abonnerALaMinute } from './heure-de-la-liste'
import { dateDeLigne, dateEntiere, type VueDesFils } from './vue-des-fils'

/**
 * Au bout de chaque ligne de la liste : l'ancienneté du fil, ou son heure quand on classe par jour.
 * Abonnée à son TEXTE : une minute qui passe ne redessine ni la ligne autour, ni ChatView.
 */
export function AgeDuFil({
  date,
  vue
}: {
  date: number
  vue: VueDesFils
}): React.JSX.Element | null {
  const langue = useLangue()
  const texte = useSyncExternalStore(abonnerALaMinute, () =>
    dateDeLigne(date, vue, Date.now(), langue)
  )
  if (!texte) return null
  return (
    <span className="conv-age tnum" title={dateEntiere(date, langue)}>
      {texte}
    </span>
  )
}
