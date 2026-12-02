/**
 * VUE « UI GÉNÉRATIVE » — chaque page est un composant React écrit par un modèle, à la demande, et
 * affiché PENDANT qu'il s'écrit.
 *
 * L'utilisateur tape ce qu'il veut voir ; le processus principal fait écrire la page au modèle des
 * petites tâches (`src/main/ui-generative/ui-generative.ts`) et relaie sa réponse morceau par
 * morceau. La page tourne dans une page isolée de l'app (`CadreReactGenere`, `page-react.html` :
 * sans réseau ni accès à l'app), qui affiche chaque section dès qu'elle est complète.
 *
 * Navigation : un lien `#autowin-prompt` de la page devient la demande de la page suivante. Ce qui
 * part reste ce que l'utilisateur a cliqué (l'amorce de la page exige un vrai clic), et il part vers
 * un modèle sans outil : rien d'autre ne peut en sortir qu'une page.
 *
 * Historique comme un navigateur : Retour et le fil des pages réaffichent une page déjà écrite, sans
 * la regénérer ; une page demandée depuis une page ancienne remplace celles qui la suivaient.
 *
 * Mémoire : les pages et la demande en cours sont gardées dans le stockage local. Une relance de
 * l'app (ou un rechargement de l'interface) remonte la vue de zéro : sans elle, tout ce qui avait été
 * écrit et payé disparaissait, et une page coupée en pleine écriture était oubliée.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { extraireCode, type ApiUiGenerative } from '../../../shared/ui-generative'
import { CadreReactGenere } from './CadreReactGenere'
import { Spinner } from './Spinner'
import { ViewTopBar } from './ViewTopBar'
import { useTextesUiGenerative } from '../textes-ecrans/ui-generative'
import './UiGenerativeView.css'

interface PageGeneree {
  /** Identifiant de la génération : il garde le même cadre de l'écriture à la page finie. */
  id: string
  demande: string
  /** Le code React de la page. */
  code: string
  modele: string
}

interface Historique {
  pages: PageGeneree[]
  /** L'index de la page affichée ; -1 = aucune. */
  position: number
}

/** Une demande partie au modèle : depuis la saisie, ou depuis un lien de la page affichée. */
interface Demande {
  demande: string
  depuisUnLien: boolean
}

/** La génération en cours : sa demande et ce que le modèle en a déjà écrit. */
interface Generation extends Demande {
  id: string
  texte: string
}

const HISTORIQUE_VIDE: Historique = { pages: [], position: -1 }

const CLE_MEMOIRE = 'autowin.uiGenerative.session'
/** Au-delà, les plus anciennes pages tombent : le stockage local d'une fenêtre est borné. */
const PAGES_GARDEES = 20

interface Memoire {
  historique: Historique
  /** Partie au modèle et jamais revenue : la vue a été remontée pendant l'écriture. */
  aReprendre: Demande | null
}

function estUnePage(p: unknown): p is PageGeneree {
  const page = p as Partial<PageGeneree> | null
  return (
    typeof page?.id === 'string' &&
    typeof page.demande === 'string' &&
    typeof page.code === 'string' &&
    typeof page.modele === 'string'
  )
}

function lireMemoire(): Memoire {
  const vide: Memoire = { historique: HISTORIQUE_VIDE, aReprendre: null }
  const brut = window.localStorage.getItem(CLE_MEMOIRE)
  if (!brut) return vide
  try {
    const lu = JSON.parse(brut) as Partial<Memoire>
    // Une page d'avant React (HTML) n'a ni identifiant ni code : elle ne se réaffiche pas.
    const pages = Array.isArray(lu.historique?.pages) ? lu.historique.pages.filter(estUnePage) : []
    const position = Math.min(Math.max(Number(lu.historique?.position) || 0, 0), pages.length - 1)
    const r = lu.aReprendre
    return {
      historique: { pages, position },
      aReprendre:
        typeof r?.demande === 'string' && r.demande.trim()
          ? { demande: r.demande, depuisUnLien: r.depuisUnLien === true }
          : null
    }
  } catch (e) {
    // Une mémoire illisible ne bloque pas la vue : elle repart vide, et la cause reste visible.
    console.warn('[ui-generative] mémoire illisible, la vue repart vide :', e)
    return vide
  }
}

function ecrireMemoire(memoire: Memoire): void {
  try {
    window.localStorage.setItem(CLE_MEMOIRE, JSON.stringify(memoire))
  } catch (e) {
    console.warn('[ui-generative] pages non gardées (stockage local plein ?) :', e)
  }
}

function apiUiGenerative(): ApiUiGenerative | undefined {
  return (window.api as { uiGenerative?: ApiUiGenerative } | undefined)?.uiGenerative
}

export function UiGenerativeView({ active }: { active: boolean }): React.JSX.Element {
  const { t } = useTextesUiGenerative()
  const [saisie, setSaisie] = useState('')
  const [memoireInitiale] = useState(lireMemoire)
  const [historique, setHistorique] = useState<Historique>(memoireInitiale.historique)
  const [enCours, setEnCours] = useState<Generation | null>(null)
  const [aReprendre, setAReprendre] = useState<Demande | null>(memoireInitiale.aReprendre)
  const [erreur, setErreur] = useState<string | null>(null)
  // Lus par `lancer`, qui doit rester stable : la page affichée garde la même fonction de clic.
  const historiqueRef = useRef(historique)
  const enCoursRef = useRef<string | null>(null)
  useEffect(() => {
    historiqueRef.current = historique
  }, [historique])
  useEffect(() => {
    ecrireMemoire({ historique, aReprendre: enCours ?? aReprendre })
  }, [historique, enCours, aReprendre])

  // Les morceaux de la génération en cours, et d'elle seule : une réponse d'avant un rechargement
  // ou d'une autre fenêtre ne se mêle pas à la page.
  useEffect(() => {
    const api = apiUiGenerative()
    if (!api?.surMorceau) return
    return api.surMorceau((morceau) => {
      if (morceau.id !== enCoursRef.current) return
      setEnCours((g) => (g && g.id === morceau.id ? { ...g, texte: g.texte + morceau.texte } : g))
    })
  }, [])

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
      const id = crypto.randomUUID()
      enCoursRef.current = id
      setEnCours({ id, demande, depuisUnLien, texte: '' })
      setAReprendre(null)
      setErreur(null)
      try {
        const issue = await api.generer({
          id,
          demande,
          // Un lien parle de la page où il est : le modèle la reçoit, avec le chemin parcouru.
          ...(depuisUnLien && courante
            ? { chemin: avant.map((p) => p.demande), pagePrecedente: courante.code }
            : {})
        })
        if (!issue.ok) {
          setErreur(t('ui.erreur', { erreur: issue.erreur }))
          return
        }
        const suivantes = [...avant, { id, demande, code: issue.code, modele: issue.modele }].slice(
          -PAGES_GARDEES
        )
        setHistorique({ pages: suivantes, position: suivantes.length - 1 })
        if (!depuisUnLien) setSaisie('')
      } catch (e) {
        setErreur(t('ui.erreur', { erreur: e instanceof Error ? e.message : String(e) }))
      } finally {
        enCoursRef.current = null
        setEnCours(null)
      }
    },
    [t]
  )

  const suivreUnLien = useCallback((texte: string) => void lancer(texte, true), [lancer])
  const montrerErreurDePage = useCallback(
    (message: string) => setErreur(t('ui.erreurPage', { erreur: message })),
    [t]
  )

  const { pages, position } = historique
  const page = position >= 0 ? pages[position] : undefined
  // Pendant l'écriture, la page en cours remplace l'affichée dès que son code a commencé.
  const codeEnCours = enCours ? extraireCode(enCours.texte, false) : ''
  const affichee = codeEnCours
    ? { id: enCours!.id, code: codeEnCours, fin: false, modele: null }
    : page
      ? { id: page.id, code: page.code, fin: true, modele: page.modele }
      : null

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
            onClick={() => {
              setErreur(null)
              setHistorique((h) => ({ ...h, position: h.position - 1 }))
            }}
          >
            {t('ui.retour')}
          </button>
          <ol>
            {pages.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  aria-current={i === position ? 'page' : undefined}
                  disabled={enCours !== null}
                  onClick={() => {
                    setErreur(null)
                    setHistorique((h) => ({ ...h, position: i }))
                  }}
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
          <Spinner /> {t('ui.enCours', { demande: enCours.demande })}
          {codeEnCours && (
            <span className="ui-generative-modele">
              {t('ui.ecrits', { nombre: codeEnCours.length.toLocaleString() })}
            </span>
          )}
        </div>
      )}
      {enCours === null && aReprendre && (
        <div className="ui-generative-etat" role="status">
          {t('ui.coupee', { demande: aReprendre.demande })}
          <button
            type="button"
            onClick={() => void lancer(aReprendre.demande, aReprendre.depuisUnLien)}
          >
            {t('ui.relancer')}
          </button>
          <button type="button" onClick={() => setAReprendre(null)}>
            {t('ui.ignorer')}
          </button>
        </div>
      )}
      {erreur && (
        <div className="ui-generative-etat ui-generative-erreur" role="alert">
          {erreur}
        </div>
      )}

      <div className="ui-generative-page">
        {affichee ? (
          <>
            {/* Une clé par génération : le même cadre de l'écriture à la page finie, un cadre
                propre pour une page réaffichée. */}
            <CadreReactGenere
              key={affichee.id}
              code={affichee.code}
              fin={affichee.fin}
              surLien={suivreUnLien}
              surErreur={montrerErreurDePage}
            />
            {affichee.modele && (
              <p className="ui-generative-modele">
                {t('ui.ecritePar', { modele: affichee.modele })}
              </p>
            )}
          </>
        ) : (
          enCours === null && <p className="ui-generative-vide">{t('ui.vide')}</p>
        )}
      </div>
    </section>
  )
}
