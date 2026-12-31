import { Glyphe } from '../apparence/icones'
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formaterDate, formaterNombre } from '../langue'
import {
  useTextesToutesConversations,
  type CleToutesConversations
} from '../textes-ecrans/toutes-conversations'
import type { FamilleDAction } from '../../../shared/timeline-multi-fils'
import { formatDuration } from './observatory-timeline-axis'
import {
  construireLignes,
  fenetreDe,
  graduations,
  PERIODES,
  type BarreDeTimeline,
  type GraduationDeTimeline,
  type LigneDeTimeline,
  type Periode
} from './toutes-conversations-modele'
import { useToutesConversations } from './useToutesConversations'
import { Spinner } from './Spinner'
import './ToutesConversations.css'

/**
 * TOUTES LES CONVERSATIONS sur un axe d'heures commun : une ligne par fil, une barre par action ou par
 * groupe d'actions trop proches pour être séparées. Un clic ouvre le détail dans la Chronologie.
 *
 * Reste monté quand le détail est ouvert (`visible` faux) : période, filtres et défilement se retrouvent
 * au retour. Rien n'est lu pendant ce temps.
 */
const FAMILLES: readonly FamilleDAction[] = [
  'demande',
  'geste',
  'outil',
  'agent',
  'reponse',
  'controle',
  'incident'
]
const LARGEUR_PAR_DEFAUT = 800

export function ToutesConversations({
  visible,
  cleDeLecture,
  onOuvrir
}: {
  visible: boolean
  cleDeLecture: number
  /** Sans `eventId` : la conversation seule. */
  onOuvrir: (conversationId: string, eventId?: string) => void
}): React.JSX.Element {
  const { t } = useTextesToutesConversations()
  const [periode, setPeriode] = useState<Periode>('24h')
  const [recul, setRecul] = useState(0)
  /** Heure figée quand on regarde le passé : la fenêtre ne glisse pas sous les yeux du lecteur. */
  const [ancre, setAncre] = useState(() => Date.now())
  const [recherche, setRecherche] = useState('')
  const [echecsSeulement, setEchecsSeulement] = useState(false)
  const [largeurPx, setLargeurPx] = useState(LARGEUR_PAR_DEFAUT)
  const liste = useRef<HTMLDivElement>(null)
  const axe = useRef<HTMLDivElement>(null)
  const defilement = useRef(0)

  const { fils, conversations, maintenant, complete, erreur, relire } = useToutesConversations({
    visible,
    debut: fenetreDe(periode, recul, ancre).debut,
    cleDeLecture
  })
  const reference = recul ? ancre : maintenant
  const fenetre = useMemo(() => fenetreDe(periode, recul, reference), [periode, recul, reference])

  // Masquée, la liste perd sa hauteur, donc son défilement : il est rendu à son retour.
  useLayoutEffect(() => {
    if (visible && liste.current) liste.current.scrollTop = defilement.current
  }, [visible])

  useLayoutEffect(() => {
    const element = axe.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const mesurer = (): void => {
      if (element.clientWidth > 0) setLargeurPx(element.clientWidth)
    }
    const observateur = new ResizeObserver(mesurer)
    observateur.observe(element)
    return () => observateur.disconnect()
  }, [])

  const lignes = useMemo(
    () =>
      construireLignes({
        fils,
        conversations,
        fenetre,
        maintenant,
        largeurPx,
        recherche,
        echecsSeulement
      }),
    [fils, conversations, fenetre, maintenant, largeurPx, recherche, echecsSeulement]
  )
  const reperes = useMemo(
    () => graduations(fenetre, periode, largeurPx),
    [fenetre, periode, largeurPx]
  )
  const illisibles = useMemo(
    () => [...fils.values()].reduce((somme, fil) => somme + fil.illisibles, 0),
    [fils]
  )
  const actions = lignes.reduce((somme, ligne) => somme + ligne.actions, 0)
  const filtre = Boolean(recherche.trim()) || echecsSeulement

  function reculer(pas: number): void {
    if (recul === 0) setAncre(maintenant)
    setRecul((n) => Math.max(0, n + pas))
  }
  function choisirPeriode(choix: Periode): void {
    setPeriode(choix)
    setRecul(0)
    setAncre(maintenant)
  }

  return (
    <section
      className="toutes-conv"
      data-testid="toutes-conversations"
      aria-label={t('titre')}
      hidden={!visible}
    >
      <div className="toutes-conv__barre">
        <div className="toutes-conv__groupe" role="group" aria-label={t('periode')}>
          {PERIODES.map((choix) => (
            <button
              key={choix}
              type="button"
              aria-pressed={periode === choix}
              onClick={() => choisirPeriode(choix)}
            >
              {t(`periode.${choix}`)}
            </button>
          ))}
        </div>
        <div className="toutes-conv__groupe">
          <button type="button" aria-label={t('precedente')} onClick={() => reculer(1)}>
            <Glyphe>‹</Glyphe>
          </button>
          <button
            type="button"
            aria-label={t('suivante')}
            disabled={recul === 0}
            onClick={() => reculer(-1)}
          >
            <Glyphe>›</Glyphe>
          </button>
          <button type="button" disabled={recul === 0} onClick={() => setRecul(0)}>
            {t('maintenant')}
          </button>
        </div>
        <input
          type="search"
          value={recherche}
          placeholder={t('recherche')}
          aria-label={t('recherche')}
          onChange={(event) => setRecherche(event.target.value)}
        />
        <button
          type="button"
          aria-pressed={echecsSeulement}
          onClick={() => setEchecsSeulement((avant) => !avant)}
        >
          {t('echecsSeulement')}
        </button>
        <span className="toutes-conv__resume" role="status">
          {complete ? (
            t(lignes.length === 1 ? 'resume.une' : 'resume', {
              lignes: formaterNombre(lignes.length),
              actions: formaterNombre(actions)
            })
          ) : erreur ? null : (
            <>
              <Spinner /> {t('lecture')}
            </>
          )}
        </span>
      </div>

      <ul className="toutes-conv__legende" aria-label={t('legende')}>
        {FAMILLES.map((famille) => (
          <li key={famille} data-famille={famille}>
            {t(`famille.${famille}`)}
          </li>
        ))}
        <li data-etat="refus">{t('etat.refus')}</li>
        <li data-etat="echec">{t('etat.echec')}</li>
      </ul>

      {erreur && (
        <aside className="toutes-conv__erreur" role="alert">
          <span>{t('erreur', { raison: erreur })}</span>
          <button type="button" onClick={relire}>
            {t('reessayer')}
          </button>
        </aside>
      )}

      <div
        ref={liste}
        className="toutes-conv__liste"
        data-testid="toutes-conversations-liste"
        onScroll={(event) => {
          if (visible) defilement.current = event.currentTarget.scrollTop
        }}
      >
        <div className="toutes-conv__axe" aria-hidden="true">
          <div ref={axe}>
            {reperes.map((repere) => (
              <small
                key={repere.a}
                style={{ left: `${repere.gauche}%` }}
                data-bord={repere.gauche < 4 ? 'debut' : repere.gauche > 96 ? 'fin' : undefined}
              >
                {repere.libelle}
              </small>
            ))}
          </div>
        </div>
        {lignes.map((ligne) => (
          <Ligne key={ligne.id} ligne={ligne} reperes={reperes} onOuvrir={onOuvrir} />
        ))}
        {complete && !erreur && lignes.length === 0 && (
          <p className="toutes-conv__vide">{t(filtre ? 'vide.filtre' : 'vide')}</p>
        )}
      </div>
      <p className="toutes-conv__note">
        {t('retention')}
        {illisibles > 0 && ` ${t('illisibles', { n: formaterNombre(illisibles) })}`}
      </p>
    </section>
  )
}

/** Flèches gauche et droite : du nom de la ligne à ses barres, sans mille arrêts de tabulation. */
function deplacerAuClavier(event: React.KeyboardEvent<HTMLElement>): void {
  const pas = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  if (!pas) return
  const nom = event.currentTarget.querySelector<HTMLElement>('.toutes-conv__nom')
  const barres = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('.toutes-conv__action')
  ].sort((a, b) => Number(a.dataset.debut) - Number(b.dataset.debut))
  const cibles = nom ? [nom, ...barres] : barres
  const suivante = cibles[cibles.indexOf(document.activeElement as HTMLElement) + pas]
  if (!suivante) return
  event.preventDefault()
  suivante.focus()
}

const Ligne = memo(function Ligne({
  ligne,
  reperes,
  onOuvrir
}: {
  ligne: LigneDeTimeline
  reperes: readonly GraduationDeTimeline[]
  onOuvrir: (conversationId: string, eventId?: string) => void
}): React.JSX.Element {
  const { t } = useTextesToutesConversations()
  const [survol, setSurvol] = useState<{ cle: string; versLeHaut: boolean } | null>(null)
  const compte = (
    n: number,
    un: CleToutesConversations,
    plusieurs: CleToutesConversations
  ): string => (n === 1 ? t(un) : t(plusieurs, { n: formaterNombre(n) }))

  function montrer(cle: string, cible: HTMLElement): void {
    const cadre = cible.closest('.toutes-conv__liste')?.getBoundingClientRect()
    // La liste coupe ce qui dépasse : en bas, la bulle s'ouvre au-dessus de la barre.
    const versLeHaut = Boolean(cadre && cible.getBoundingClientRect().bottom + 110 > cadre.bottom)
    setSurvol({ cle, versLeHaut })
  }

  return (
    <div
      className="toutes-conv__ligne"
      data-testid="toutes-conversations-ligne"
      data-conversation={ligne.id}
      data-en-cours={ligne.enCours || undefined}
      onClick={() => onOuvrir(ligne.id)}
      onKeyDown={deplacerAuClavier}
    >
      <button
        type="button"
        className="toutes-conv__nom"
        title={ligne.titre}
        aria-label={t('ligne.ouvrir', { titre: ligne.titre })}
        onClick={(event) => {
          event.stopPropagation()
          onOuvrir(ligne.id)
        }}
      >
        <b>{ligne.titre}</b>
        <small>
          {ligne.enCours && <em data-etat="en-cours">{t('ligne.enCours')}</em>}
          <span>{compte(ligne.actions, 'ligne.action', 'ligne.actions')}</span>
          {ligne.echecs > 0 && (
            <em data-etat="echec">{compte(ligne.echecs, 'ligne.echec', 'ligne.echecs')}</em>
          )}
          {ligne.refus > 0 && (
            <em data-etat="refus">{compte(ligne.refus, 'ligne.unRefus', 'ligne.refus')}</em>
          )}
        </small>
      </button>
      <div className="toutes-conv__piste">
        {reperes.map((repere) => (
          <i key={repere.a} style={{ left: `${repere.gauche}%` }} aria-hidden="true" />
        ))}
        {ligne.tours.map((tour) => (
          <span
            key={tour.id}
            className="toutes-conv__tour"
            style={{ left: `${tour.gauche}%`, width: `${tour.largeur}%` }}
            aria-hidden="true"
          />
        ))}
        {ligne.barres.map((barre) => (
          <button
            key={barre.cle}
            type="button"
            tabIndex={-1}
            className="toutes-conv__action"
            data-famille={barre.famille}
            data-etat={barre.etat}
            data-sans-fin={barre.sansFin}
            data-debut={barre.debut}
            data-event={barre.eventId}
            style={{ left: `${barre.gauche}%`, width: `${barre.largeur}%` }}
            aria-label={descriptionDe(barre, t).join(' · ')}
            onMouseEnter={(event) => montrer(barre.cle, event.currentTarget)}
            onFocus={(event) => montrer(barre.cle, event.currentTarget)}
            onMouseLeave={() => setSurvol(null)}
            onBlur={() => setSurvol(null)}
            onClick={(event) => {
              event.stopPropagation()
              onOuvrir(ligne.id, barre.eventId)
            }}
          >
            {survol?.cle === barre.cle && (
              <span
                className="toutes-conv__bulle"
                data-cote={barre.gauche > 55 ? 'fin' : undefined}
                data-haut={survol.versLeHaut || undefined}
              >
                <b>{descriptionDe(barre, t).slice(0, -1).join(' · ')}</b>
                <span>{barre.resume}</span>
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
})

/** Ce qu'une barre dit d'elle-même ; le résumé de l'action vient en dernier. */
function descriptionDe(
  barre: BarreDeTimeline,
  t: ReturnType<typeof useTextesToutesConversations>['t']
): string[] {
  const jour: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }
  return [
    t(`famille.${barre.famille}`),
    ...(barre.etat === 'ok' ? [] : [t(`etat.${barre.etat}`)]),
    ...(barre.nombre > 1 ? [t('barre.groupe', { n: formaterNombre(barre.nombre) })] : []),
    formaterDate(barre.debut, jour),
    ...(barre.fin > barre.debut ? [formatDuration(barre.fin - barre.debut)] : []),
    ...(barre.outils ? [t('barre.outils', { n: formaterNombre(barre.outils) })] : []),
    ...(barre.outilsNonTraces ? [t('barre.outilsNonTraces')] : []),
    ...(barre.sansFin
      ? [t(barre.sansFin === 'en-cours' ? 'barre.enCours' : 'barre.finNonTracee')]
      : []),
    barre.resume
  ]
}
