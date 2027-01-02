import { useRef } from 'react'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { VUES_DES_FILS, type VueDesFils } from './vue-des-fils'
import './ChoixDeLaVue.css'

const LIBELLES = {
  etat: 'vue.etat',
  projet: 'vue.projet',
  jour: 'vue.jour',
  quetes: 'vue.quetes'
} as const

/**
 * LE CLASSEMENT DE LA LISTE, EN QUATRE POSITIONS : état, projet, jour, quêtes. Un groupe de boutons radio : une
 * seule étape de tabulation, puis les flèches passent d'une vue à l'autre.
 */
export function ChoixDeLaVue({
  vue,
  choisir,
  sansEtat
}: {
  vue: VueDesFils
  choisir: (vue: VueDesFils) => void
  /** La raison pour laquelle « État » et « Quêtes » ne peuvent rien dire ici ; absente : elles sont offertes. */
  sansEtat?: string
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const boite = useRef<HTMLDivElement>(null)
  const offertes = VUES_DES_FILS.filter((v) => !sansEtat || v === 'projet' || v === 'jour')
  const avancer = (pas: number): void => {
    const suivante = offertes[(offertes.indexOf(vue) + pas + offertes.length) % offertes.length]
    choisir(suivante)
    boite.current?.querySelector<HTMLButtonElement>(`[data-vue='${suivante}']`)?.focus()
  }
  return (
    <div
      ref={boite}
      className="conv-vues"
      role="radiogroup"
      aria-label={t('vue.aria')}
      data-testid="conv-vues"
      onKeyDown={(event) => {
        const pas = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
        if (!pas) return
        event.preventDefault()
        avancer(pas)
      }}
    >
      {VUES_DES_FILS.map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          data-vue={v}
          aria-checked={v === vue}
          tabIndex={v === vue ? 0 : -1}
          disabled={!offertes.includes(v)}
          title={offertes.includes(v) ? undefined : sansEtat}
          onClick={() => choisir(v)}
        >
          {t(LIBELLES[v])}
        </button>
      ))}
    </div>
  )
}
