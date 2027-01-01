import { useEffect, useRef } from 'react'
import { nomDeTheme } from '../textes'
import { useTextesApparence } from '../textes-ecrans/apparence'
import { THEMES } from '../theme-mode'
import { basculerTheme } from '../transition-de-vue'
import {
  choisirApparence,
  choisirTheme,
  estThemeTableau,
  JEUX_ICONES,
  montrerPanneauApparence,
  PANNEAUX,
  TAILLE,
  useApparence,
  usePanneauApparence
} from './apparence'
import { FONDS, type FamilleDeFond } from './fonds'
import type { ObjetIcone } from './dessins-icones'
import { Glyphe, Icone, IconeDuJeu } from './icones'
import './apparence.css'

/**
 * LA POPUP DES RÉGLAGES D'APPARENCE : le fond, les icônes, la taille des textes et les panneaux, chacun
 * à part. Tout s'applique aussitôt, popup ouverte : c'est l'app derrière elle qui sert d'aperçu.
 */

/** Trois objets montrent un jeu d'icônes ; à défaut de dessin, les émojis du menu. */
const APERCU_DU_JEU: readonly (readonly [ObjetIcone, string])[] = [
  ['chat', '💬'],
  ['knowledge', '🧠'],
  ['worktree', '🌳']
]

const CRANS = Array.from(
  { length: (TAILLE.max - TAILLE.min) / TAILLE.pas + 1 },
  (_, i) => TAILLE.min + i * TAILLE.pas
)

/** Change l'apparence en cercle, depuis le point du geste (transition-de-vue.ts). */
function enCercle(cible: Element, identique: boolean, appliquer: () => void): void {
  const boite = cible.getBoundingClientRect()
  basculerTheme(
    document,
    identique,
    { x: boite.left + boite.width / 2, y: boite.top + boite.height / 2 },
    { largeur: window.innerWidth, hauteur: window.innerHeight },
    appliquer
  )
}

function Fonds({
  titre,
  familles
}: {
  titre: string
  familles: readonly FamilleDeFond[]
}): React.JSX.Element {
  const { t } = useTextesApparence()
  const { theme, fond } = useApparence()
  return (
    <>
      <p className="apparence__titre apparence__bloc">{titre}</p>
      <div className="apparence__fonds apparence__bloc" role="group" aria-label={titre}>
        {familles.flatMap((famille) =>
          FONDS.filter((f) => f.famille === famille).map(({ code }) => {
            const choisi = estThemeTableau(theme) && fond === code
            const rang = FONDS.findIndex((f) => f.code === code)
            return (
              <button
                type="button"
                key={code}
                aria-pressed={choisi}
                data-testid={`apparence-fond-${code}`}
                onClick={(e) =>
                  enCercle(e.currentTarget, choisi, () => choisirApparence({ fond: code }))
                }
              >
                <span aria-hidden="true">
                  <i style={{ backgroundPositionY: `${(100 * rang) / (FONDS.length - 1)}%` }} />
                </span>
                {t(`fond.${code}`)}
              </button>
            )
          })
        )}
      </div>
    </>
  )
}

function Icones(): React.JSX.Element {
  const { t } = useTextesApparence()
  const { icones } = useApparence()
  return (
    <>
      <p className="apparence__titre apparence__bloc">{t('apparence.icones')}</p>
      <div
        className="apparence__icones apparence__bloc"
        role="group"
        aria-label={t('apparence.icones')}
      >
        {JEUX_ICONES.map((jeu) => (
          <button
            type="button"
            key={jeu}
            aria-pressed={icones === jeu}
            data-testid={`apparence-icones-${jeu}`}
            onClick={() => choisirApparence({ icones: jeu })}
          >
            <span aria-hidden="true">
              {APERCU_DU_JEU.map(([nom, emoji]) =>
                jeu === 'autowin' ? (
                  <b key={nom}>{emoji}</b>
                ) : (
                  <IconeDuJeu key={nom} nom={nom} jeu={jeu} />
                )
              )}
            </span>
            {t(`icones.${jeu}`)}
          </button>
        ))}
      </div>
    </>
  )
}

/**
 * La jauge de la taille des textes : des barres qui montent, du petit « A » au grand. On la tire, on
 * clique une barre, ou les flèches ; pendant qu'on la tire, le reste de la popup s'efface pour laisser
 * voir l'app (apparence.css).
 */
function JaugeDesTextes(): React.JSX.Element {
  const { t } = useTextesApparence()
  const { taille } = useApparence()
  return (
    <div className="apparence__taille">
      <span id="apparence-taille">{t('apparence.taille')}</span>
      <b aria-hidden="true">A</b>
      <span className="apparence__jauge">
        {CRANS.map((cran, i) => (
          <i
            key={cran}
            aria-hidden="true"
            data-plein={cran <= taille ? 'true' : undefined}
            data-ici={cran === taille ? 'true' : undefined}
            style={{ height: `${30 + (70 * i) / (CRANS.length - 1)}%` }}
          />
        ))}
        <input
          type="range"
          className="apparence__curseur"
          min={TAILLE.min}
          max={TAILLE.max}
          step={TAILLE.pas}
          value={taille}
          aria-labelledby="apparence-taille"
          aria-valuetext={`${taille} %`}
          data-testid="apparence-taille"
          onChange={(e) => choisirApparence({ taille: Number(e.target.value) })}
        />
      </span>
      <b aria-hidden="true">A</b>
      <button
        type="button"
        title={t('apparence.taille.normale')}
        disabled={taille === TAILLE.normale}
        onClick={() => choisirApparence({ taille: TAILLE.normale })}
      >
        {taille} %
      </button>
    </div>
  )
}

function ChoixDesPanneaux(): React.JSX.Element {
  const { t } = useTextesApparence()
  const { theme, panneaux } = useApparence()
  const possible = estThemeTableau(theme)
  return (
    <div className="apparence__panneaux apparence__bloc">
      <span id="apparence-panneaux">{t('apparence.panneaux')}</span>
      <div role="group" aria-labelledby="apparence-panneaux">
        {PANNEAUX.map((choix) => {
          const choisi = possible && panneaux === choix
          return (
            <button
              type="button"
              key={choix}
              aria-pressed={choisi}
              disabled={!possible}
              title={t(possible ? `panneaux.${choix}.aide` : 'apparence.panneaux.bientot')}
              data-testid={`apparence-panneaux-${choix}`}
              onClick={(e) =>
                enCercle(e.currentTarget, choisi, () => choisirApparence({ panneaux: choix }))
              }
            >
              {t(`panneaux.${choix}`)}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ChoixDuTheme(): React.JSX.Element {
  const { langue, t } = useTextesApparence()
  const { theme } = useApparence()
  return (
    <label className="apparence__theme apparence__bloc">
      <span>{t('apparence.theme')}</span>
      <select
        className="select"
        value={theme}
        data-testid="apparence-theme"
        onChange={(e) => {
          const choisi = e.target.value
          enCercle(e.currentTarget, choisi === theme, () => choisirTheme(choisi))
        }}
      >
        {THEMES.map((th) => (
          <option key={th.id} value={th.id}>
            {nomDeTheme(th.id, th.libelle, langue)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** La popup, montée une fois à la racine de la coque. Rien n'est rendu tant qu'elle est fermée. */
export function PanneauApparence(): React.JSX.Element | null {
  const ouvert = usePanneauApparence()
  const { t } = useTextesApparence()
  const boite = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ouvert) return
    const avant = document.activeElement
    boite.current?.focus()
    const auClavier = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') montrerPanneauApparence(false)
    }
    window.addEventListener('keydown', auClavier)
    return () => {
      window.removeEventListener('keydown', auClavier)
      if (avant instanceof HTMLElement) avant.focus()
    }
  }, [ouvert])

  if (!ouvert) return null
  return (
    <>
      {/* Voile transparent : un clic AILLEURS ferme la popup. */}
      <div className="apparence__voile" onClick={() => montrerPanneauApparence(false)} />
      <div
        className="apparence"
        ref={boite}
        role="dialog"
        aria-label={t('apparence.titre')}
        tabIndex={-1}
        data-testid="panneau-apparence"
      >
        <Fonds titre={t('apparence.tableaux')} familles={['tableau']} />
        <Fonds titre={t('apparence.matieres')} familles={['matiere', 'autowin']} />
        <Icones />
        <div className="apparence__options">
          <JaugeDesTextes />
          <ChoixDesPanneaux />
          <ChoixDuTheme />
        </div>
        <button
          type="button"
          className="apparence__fermer apparence__bloc"
          aria-label={t('apparence.fermer')}
          title={t('apparence.fermer')}
          onClick={() => montrerPanneauApparence(false)}
        >
          <Glyphe>×</Glyphe>
        </button>
      </div>
    </>
  )
}

/** Son bouton, dans le menu de gauche : visible de toutes les vues. */
export function BoutonApparence(): React.JSX.Element {
  const ouvert = usePanneauApparence()
  const { t } = useTextesApparence()
  return (
    <button
      type="button"
      className={`nav-item apparence-bouton${ouvert ? ' active' : ''}`}
      aria-expanded={ouvert}
      title={t('apparence.bouton.aide')}
      data-testid="ouvrir-apparence"
      onClick={() => montrerPanneauApparence(!ouvert)}
    >
      <span className="space-toy-icon" aria-hidden="true">
        <Icone nom="apparence" defaut="🎨" />
      </span>
      <span>{t('apparence.bouton')}</span>
    </button>
  )
}
