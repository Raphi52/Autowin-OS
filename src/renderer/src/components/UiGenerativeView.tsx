/**
 * VUE « UI GÉNÉRATIVE » — chaque page est écrite par un modèle, à la demande.
 *
 * L'utilisateur tape ce qu'il veut voir ; le processus principal fait écrire UNE page HTML au modèle
 * des petites tâches (`src/main/ui-generative/ui-generative.ts`). Elle s'affiche dans le même cadre
 * isolé qu'un bloc ```html-interactif du chat (`BlocHtmlInteractif`) : ses scripts tournent, sans
 * réseau ni accès à l'app.
 *
 * Navigation : dans le chat, un lien `#autowin-prompt` de la page REMPLIT la zone de saisie. Ici, la
 * vue fournit cette même fonction, et le libellé du lien devient la demande de la page suivante. Ce
 * qui part reste ce que l'utilisateur a cliqué (le bloc exige un vrai clic), et il part vers un modèle
 * sans outil : rien d'autre ne peut en sortir qu'une page.
 *
 * Historique comme un navigateur : Retour et le fil des pages réaffichent une page déjà écrite, sans
 * la regénérer ; une page demandée depuis une page ancienne remplace celles qui la suivaient.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApiUiGenerative } from '../../../shared/ui-generative'
import { BlocHtmlInteractif } from './BlocHtmlInteractif'
import { RemplirSaisieDuFil } from './saisie-du-fil'
import { Spinner } from './Spinner'
import { ViewTopBar } from './ViewTopBar'
import { useTextesUiGenerative } from '../textes-ecrans/ui-generative'
import './UiGenerativeView.css'

interface PageGeneree {
  demande: string
  html: string
  modele: string
}

interface Historique {
  pages: PageGeneree[]
  /** L'index de la page affichée ; -1 = aucune. */
  position: number
}

const HISTORIQUE_VIDE: Historique = { pages: [], position: -1 }

function apiUiGenerative(): ApiUiGenerative | undefined {
  return (window.api as { uiGenerative?: ApiUiGenerative } | undefined)?.uiGenerative
}

export function UiGenerativeView({ active }: { active: boolean }): React.JSX.Element {
  const { t } = useTextesUiGenerative()
  const [saisie, setSaisie] = useState('')
  const [historique, setHistorique] = useState<Historique>(HISTORIQUE_VIDE)
  const [enCours, setEnCours] = useState<string | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  // Lus par `lancer`, qui doit rester stable : la page affichée garde la même fonction de clic.
  const historiqueRef = useRef(historique)
  const enCoursRef = useRef(false)
  useEffect(() => {
    historiqueRef.current = historique
  }, [historique])

  const lancer = useCallback(
    async (brut: string, depuisUnLien: boolean): Promise<void> => {
      const demande = brut.trim()
      // Une seule page à la fois : un double clic ne paie pas deux pages.
      if (!demande || enCoursRef.current) return
      const api = apiUiGenerative()
      if (!api) {
        setErreur(t('ui.indisponible'))
        return
      }
      const { pages, position } = historiqueRef.current
      const avant = pages.slice(0, position + 1)
      const courante = avant.at(-1)
      enCoursRef.current = true
      setEnCours(demande)
      setErreur(null)
      try {
        const issue = await api.generer({
          demande,
          // Un lien parle de la page où il est : le modèle la reçoit, avec le chemin parcouru.
          ...(depuisUnLien && courante
            ? { chemin: avant.map((p) => p.demande), pagePrecedente: courante.html }
            : {})
        })
        if (!issue.ok) {
          setErreur(t('ui.erreur', { erreur: issue.erreur }))
          return
        }
        const suivantes = [...avant, { demande, html: issue.html, modele: issue.modele }]
        setHistorique({ pages: suivantes, position: suivantes.length - 1 })
        if (!depuisUnLien) setSaisie('')
      } catch (e) {
        setErreur(t('ui.erreur', { erreur: e instanceof Error ? e.message : String(e) }))
      } finally {
        enCoursRef.current = false
        setEnCours(null)
      }
    },
    [t]
  )

  const suivreUnLien = useCallback((texte: string) => void lancer(texte, true), [lancer])

  const { pages, position } = historique
  const page = position >= 0 ? pages[position] : undefined

  return (
    <section className="view-page ui-generative" data-active={active}>
      <ViewTopBar
        eyebrow={t('ui.eyebrow')}
        title={t('ui.titre')}
        description={t('ui.description')}
      />

      <form
        className="ui-generative-demande"
        onSubmit={(e) => {
          e.preventDefault()
          void lancer(saisie, false)
        }}
      >
        <input
          type="text"
          aria-label={t('ui.champ')}
          placeholder={t('ui.exemple')}
          value={saisie}
          onChange={(e) => setSaisie(e.target.value)}
          disabled={enCours !== null}
        />
        <button type="submit" disabled={enCours !== null || !saisie.trim()}>
          {t('ui.generer')}
        </button>
      </form>

      {pages.length > 0 && (
        <nav className="ui-generative-chemin" aria-label={t('ui.chemin')}>
          <button
            type="button"
            disabled={position <= 0 || enCours !== null}
            onClick={() => setHistorique((h) => ({ ...h, position: h.position - 1 }))}
          >
            {t('ui.retour')}
          </button>
          <ol>
            {pages.map((p, i) => (
              <li key={`${i}-${p.demande}`}>
                <button
                  type="button"
                  aria-current={i === position ? 'page' : undefined}
                  disabled={enCours !== null}
                  onClick={() => setHistorique((h) => ({ ...h, position: i }))}
                >
                  {p.demande}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}

      {/* Hors de la zone qui défile : un lien cliqué en bas d'une longue page doit voir que la
          suivante s'écrit, sans remonter. */}
      {enCours !== null && (
        <div className="ui-generative-etat" role="status">
          <Spinner /> {t('ui.enCours', { demande: enCours })}
        </div>
      )}
      {erreur && (
        <div className="ui-generative-etat ui-generative-erreur" role="alert">
          {erreur}
        </div>
      )}

      <div className="ui-generative-page">
        {page ? (
          <RemplirSaisieDuFil.Provider value={suivreUnLien}>
            {/* Une clé par page : une page réaffichée repart de son propre cadre, propre. */}
            <BlocHtmlInteractif key={`${position}-${page.demande}`} html={page.html} />
            <p className="ui-generative-modele">{t('ui.ecritePar', { modele: page.modele })}</p>
          </RemplirSaisieDuFil.Provider>
        ) : (
          enCours === null && <p className="ui-generative-vide">{t('ui.vide')}</p>
        )}
      </div>
    </section>
  )
}
