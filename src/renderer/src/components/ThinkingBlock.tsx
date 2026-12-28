/**
 * Blocs « Raisonnement » et « Actions » du fil — DEUX blocs repliables, écrits en direct.
 *
 * DISPOSITION (2026-10-17, « A · Côte à côte ») : les deux blocs se partagent une ligne,
 * dans un cadre centré ; le bloc « Étapes » prend toute la largeur de ce cadre DESSOUS.
 * Avant : trois blocs empilés pleine largeur, Étapes entre Raisonnement et Actions.
 *
 * Avant le 2026-09-12 un seul bloc « Réflexion » portait les deux : la pensée du modèle ET les
 * lignes de signe de vie (outil en cours, tâche de fond, nouvelle tentative API). Sur les modèles
 * dont la pensée arrive chiffrée (opus-5), le bloc ne montrait donc QUE des actions sous un titre
 * qui promettait de la réflexion. Demande de l'utilisateur : « un bloc raisonnement et un bloc
 * action l'un au dessus de l'autre ».
 *
 * Ouverture : PLIÉS par défaut, en cours comme terminés (demande du 2026-09-01) — l'en-tête dit
 * déjà ce qui se passe. Un clic de l'utilisateur reprend TOUJOURS la main.
 *
 * EN-TETE « R5 · Sous la ligne » (choix de l'utilisateur sur maquettes, 2026-10-10 :
 * « la gueule du 1, la barre avec les actions du 3, pas les mots de raisonnement, seulement un
 * compteur de secondes », puis « go R5 ») : chaque titre est une CAPSULE à bord dégradé (icône
 * ronde, libellé, compteurs, chevron DEDANS) ; le signe de vie reste dehors, en gris.
 *
 * Habillage « Fumé net » (2026-10-10, maquettes .autowin-tmp/draft-capsules, « Agent
 * assorti implémente c magnifique », puis « reflet bombé ») : la capsule est en verre fumé (reflet
 * en arc, bord dégradé de 2 px). La barre de temps des actions reste SOUS la ligne, hors de la
 * capsule, et déborde sous le signe de vie : un essai l'avait mise dans la capsule, refusé
 * (« sors-la de la capsule Actions, mets-la comme avant en dessous »). Visible bloc plié.
 */
// fix-ok: le bloc Actions ne recevait que statusLog (texte) sans statut ; mesure claude.ts:1687 (is_error) jamais transmis -> lignes de fin parsees dans thinking-block-corps.ts, frise C3 ; edits 3-4 = echappement de retour a la ligne casse par le shell, corrige.
import React, {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { LegendeDesOutils, RondDIcone, RondDuCompte, RefletDuCadre } from './anneau-activite'
import {
  actionsDuTour,
  avancementDesEtapes,
  avancerChronosDesEtapes,
  chantierAffiche,
  comptesDuChantier,
  bilanDesActions,
  chronoDepuisLeDebutDuTour,
  chronoMemorise,
  chronosDesEtapesMemorises,
  corpsDuBloc,
  attenteEnCours,
  dernierStatutDAction,
  fourchetteEnMinutes,
  derniereLigneDuRaisonnement,
  dureeLisible,
  memoriserChrono,
  memoriserChronosDesEtapes,
  paragraphesDeLaPensee,
  piedDesEtapes,
  resumeDesEtapes,
  resumeDuChantier,
  secondesDesActions,
  secondesDesEtapes,
  secondesDuChrono,
  statutLisible,
  valeurDeLEtape,
  type ActionFrise,
  type AvancementEtape,
  type Chrono
} from './thinking-block-corps'
import type { DureeHabituelle } from '../../../shared/duree-habituelle'
import { etapesDuJournal, type Etape } from '../../../shared/etapes-du-tour'
import { chantiersDuJournal, type Chantier } from '../../../shared/chantier-du-tour'
import { useTextesChatDecisions } from '../textes-ecrans/chat-decisions'

/** Étincelle : la pensée. Dessinée en SVG — l'ancien glyphe « ✻ » dépendait de la police. */
const ICONE_RAISONNEMENT = (
  <svg viewBox="0 0 16 16" focusable="false">
    <path d="M8 1 L9.6 6.4 L15 8 L9.6 9.6 L8 15 L6.4 9.6 L1 8 L6.4 6.4 Z" fill="currentColor" />
  </svg>
)

/**
 * DEUX LIGNES (2026-10-12 : « je veux aussi 2 lignes pour les boutons raisonnement et
 * actions », a la suite du cadre choisi pour la barre d'activite). Le bloc prend le meme cadre que
 * la barre : un grand rond degrade a gauche (le NOMBRE d'actions et la pastille de leur exception,
 * ou l'icone de la pensee — « Rond de verre »), puis deux lignes : le libelle et ses compteurs, et
 * dessous ce qui se passe — la legende des outils, la derniere pensee, l'action courante. Le
 * chevron dessine ferme la ligne. Le rond et la legende remplacent la barre de temps sous la ligne.
 */
function BlocRepliable({
  testid,
  classe,
  rond,
  libelle,
  live,
  compteurs,
  titre,
  legende,
  entete,
  attente,
  corps,
  frise,
  contenu,
  ouvertParDefaut = false,
  dependances
}: {
  testid: string
  classe: string
  /** Le grand rond de gauche : l'anneau des actions, ou le rond degrade de l'icone. */
  rond: React.ReactNode
  libelle: string
  live: boolean
  /** Ce qui suit le libellé : secondes du raisonnement, durée des actions. */
  compteurs?: React.ReactNode
  /** Infobulle de la première ligne (bilan complet des actions, échecs compris). */
  titre?: string
  /** Seconde ligne : la légende de l'anneau (outils, couleur sur l'exception). */
  legende?: React.ReactNode
  entete?: string
  /** L'en-tête dit une attente : il prend toute la ligne, en couleur d'alerte si rien n'avance. */
  attente?: { inquiete: boolean }
  corps: string
  /** Actions structurees : si present, le corps est dessine en FRISE (variante C3). */
  frise?: ActionFrise[]
  /** Corps deja dessine (liste des etapes) : prend la place du texte et de la frise. */
  contenu?: React.ReactNode
  /** Ouverture tant que l'utilisateur n'a pas clique (les autres blocs restent plies). */
  ouvertParDefaut?: boolean
  dependances: unknown[]
}): React.JSX.Element {
  const [manuel, setManuel] = useState<boolean | null>(null)
  const ouvert = manuel ?? ouvertParDefaut
  const ref = useRef<HTMLElement | null>(null)
  // Stable : une fonction neuve à chaque rendu défaisait le `memo` de la frise.
  const poserCorps = useCallback((el: HTMLElement | null) => {
    ref.current = el
  }, [])
  // Le flux s'écrit vers le BAS : sans cela, le contenu défile hors du cadre et on regarde le début.
  useEffect(() => {
    const el = ref.current
    if (el && ouvert) el.scrollTop = el.scrollHeight
    // eslint-disable-next-line react-hooks/exhaustive-deps -- liste de longueur libre fournie par l'appelant (ce qui fait grandir le corps) : le défilement doit suivre exactement ces valeurs, que le linter ne peut pas vérifier
  }, [...dependances, ouvert])
  return (
    <details
      className={`thinking-block thinking-block--deux-lignes cadre-anneau ${classe}${live ? ' is-live' : ' is-done'}`}
      data-testid={testid}
      open={ouvert}
      onToggle={(event) => setManuel(event.currentTarget.open)}
    >
      <summary>
        <RefletDuCadre actif={live} />
        {/* AUCUN spinner ici : un seul tourne pour tout le tour, sur la ligne « Agent »
            (demande du 2026-09-12 « met qu'un spinner sur la ligne agent »). Deux blocs
            empiles donnaient deux spinners cote a cote pour une seule attente. */}
        <span className="anneau-tete">
          {rond}
          <span className="anneau-col">
            <span
              className="anneau-l1"
              data-testid={`${testid}-capsule`}
              {...(titre ? { title: titre } : {})}
            >
              <span className="thinking-label">{libelle}</span>
              {compteurs}
            </span>
            {(legende || entete) && (
              <span className="anneau-l2">
                {/* Enveloppe de la legende : bloc plie = DEUX lignes, jamais plus. Elle
                    se coupe en « … » au lieu de passer a la ligne. */}
                {legende && !attente && <span className="anneau-legende">{legende}</span>}
                {entete && (
                  <span
                    className={`thinking-status${attente ? ' thinking-status--attente' : ''}${attente?.inquiete ? ' thinking-status--inquiet' : ''}`}
                    data-testid={`${testid}-status`}
                    title={entete}
                  >
                    {entete}
                  </span>
                )}
              </span>
            )}
          </span>
          <span className="anneau-chevron" aria-hidden="true" />
        </span>
      </summary>
      {contenu ? (
        contenu
      ) : frise ? (
        <FriseDesActions actions={frise} testid={`${testid}-body`} refCorps={poserCorps} />
      ) : (
        <pre className="thinking-body" ref={poserCorps} data-testid={`${testid}-body`}>
          {corps}
        </pre>
      )}
    </details>
  )
}

/**
 * CORPS DÉPLIÉ DU RAISONNEMENT — « Liseuse + Fil de pensée » (2026-10-18, /draft « un
 * meilleur bloc raisonnement pour mieux voir le texte quand il est déplié », puis « Implémenter
 * 1 + 3 »). Remplace un <pre> gris de 13 px dans une fenêtre de 240 px à ascenseur, dont la
 * première ligne était coupée en haut.
 *   - de la 1 (Liseuse) : texte clair en 14 px, plus d'ascenseur ; au-delà d'une demi-fenêtre, un
 *     fondu et « Tout lire · N paragraphes », qui déplie TOUT le texte (puis « Réduire ») ;
 *   - de la 3 (Fil de pensée) : un point numéroté par paragraphe sur un rail placé sous le rond de
 *     l'en-tête ; le dernier est allumé, et il bat pendant le tour (CSS). L'effacement des anciens
 *     paragraphes de la 3 n'est PAS repris : il allait contre « mieux voir le texte ».
 * Coupé, le corps montre la FIN de la pensée (le point allumé), comme le <pre> qu'il remplace :
 * le fondu et le bouton sont donc en HAUT. Pas d'ascenseur interne : la molette fait défiler le
 * fil, jamais un petit cadre. Le numéro est un attribut (`data-n`) : le texte du corps reste la
 * pensée seule.
 */
// Les secondes et les avis d'action changent sans que les paragraphes aient changé.
const FilDePensee = memo(function FilDePensee({ texte }: { texte: string }): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const paragraphes = useMemo(() => paragraphesDeLaPensee(texte), [texte])
  const ref = useRef<HTMLDivElement | null>(null)
  const [entier, setEntier] = useState(false)
  const [deborde, setDeborde] = useState(false)
  // Coupé : calé sur la FIN et mesuré. Déplié en entier, rien à caler ni à mesurer.
  // Bloc PLIÉ (le cas de tout l'historique) : rien à mesurer non plus. Lire `scrollHeight` y force
  // quand même la mise en page du fil ENTIER dès qu'un autre code l'a salie entre deux blocs. Mesuré
  // le 2026-10-22 (ouverture en instance cachée) : 4,6 à 5,3 s de temps
  // propre ici quand la carte du fil (état intermédiaire) la salissait, 0 après. Sans
  // cascade, le coût d'UNE mise en page (~0,8 s) passe simplement au lecteur suivant. Au dépliage,
  // l'événement `toggle` (ci-dessous) et l'observateur de taille font la mesure.
  const mesurer = useEffectEvent(() => {
    const el = ref.current
    if (!el || entier || el.closest('details')?.open === false) return
    el.scrollTop = el.scrollHeight
    setDeborde(el.scrollHeight > el.clientHeight + 1)
  })
  useLayoutEffect(() => mesurer(), [texte, entier])
  // Bloc plié, le corps n'a pas de taille : on remesure quand il en prend une (ouverture, largeur).
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observateur = new ResizeObserver(() => mesurer())
    observateur.observe(el)
    return () => observateur.disconnect()
  }, [])
  // Et au DÉPLIAGE lui-même : la mesure sautée tant que le bloc était plié se fait là, sans dépendre
  // de la façon dont l'observateur de taille signale un corps qui passe de « sans boîte » à visible.
  useEffect(() => {
    const details = ref.current?.closest('details')
    if (!details) return
    const surBascule = (): void => mesurer()
    details.addEventListener('toggle', surBascule)
    return () => details.removeEventListener('toggle', surBascule)
  }, [])
  const n = paragraphes.length
  return (
    <>
      {(deborde || entier) && (
        <button
          type="button"
          className="thinking-fil-tout"
          data-testid="thinking-block-tout-lire"
          onClick={() => setEntier((e) => !e)}
        >
          {entier
            ? t('pensee.reduire')
            : t(n > 1 ? 'pensee.toutLire.plusieurs' : 'pensee.toutLire.un', { n })}
        </button>
      )}
      <div
        ref={ref}
        className={`thinking-body thinking-body--fil${entier ? ' is-entier' : ' is-coupe'}${
          deborde && !entier ? ' is-deborde' : ''
        }`}
        data-testid="thinking-block-body"
      >
        {paragraphes.map((morceaux, i) => (
          <p
            key={i}
            className={`thinking-fil-para${i === n - 1 ? ' is-derniere' : ''}`}
            data-n={i + 1}
          >
            <span className="thinking-fil-texte">
              {morceaux.map((m, j) =>
                m.code ? (
                  <code key={j} className="thinking-fil-code">
                    {m.texte}
                  </code>
                ) : (
                  <Fragment key={j}>{m.texte}</Fragment>
                )
              )}
            </span>
          </p>
        ))}
      </div>
    </>
  )
})

/**
 * LISTE DES ÉTAPES (2026-10-17 : « un bloc avec les étapes de la task et leur
 * progression, ils ont mis ça dans claude.exe »). Une case par étape, comme claude.exe : vide à
 * faire, pleine en cours, cochée terminée (barrée). Cases en CSS, pas en glyphes : ◻ ◼ ✔ sortent en
 * émoji sous Windows et débordent de la ligne.
 */
const CLE_DU_STATUT = {
  pending: 'pensee.statut.pending',
  in_progress: 'pensee.statut.in_progress',
  completed: 'pensee.statut.completed'
} as const satisfies Record<Etape['statut'], string>

const ICONE_CHANTIER = (
  <svg viewBox="0 0 16 16" focusable="false">
    <path
      d="M8 2.5 V6 M8 6 L3.5 10 M8 6 V10 M8 6 L12.5 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="3.5" cy="12" r="1.7" fill="currentColor" />
    <circle cx="8" cy="12" r="1.7" fill="currentColor" />
    <circle cx="12.5" cy="12" r="1.7" fill="currentColor" />
  </svg>
)

/**
 * CARTE D'UN GROS CHANTIER (outil Workflow du CLI) : les phases et, pour
 * chacune, une jauge de ses agents. Vivante tant que le chantier tourne, repliée ensuite comme le
 * bloc Étapes. Les alertes restent à relire après coup : un quota atteint explique un résultat
 * partiel.
 */
function CarteDuChantier({
  chantier,
  done
}: {
  chantier: Chantier
  done: boolean
}): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const c = chantierAffiche(chantier, done)
  const enCours = c.statut === 'en-cours'
  const total = c.enAttente + c.enCours + c.finis + c.echecs
  const issue = c.statut === 'en-cours' ? '' : `${t(`pensee.chantier.${c.statut}`)} · `
  return (
    <BlocRepliable
      testid="chantier-block"
      classe="thinking-block--chantier"
      rond={
        <RondDIcone
          etats={[c.quota || c.statut === 'echec' ? 'ko' : c.statut === 'fini' ? 'ok' : 'encours']}
          testid="chantier-block-rond"
        >
          {ICONE_CHANTIER}
        </RondDIcone>
      }
      libelle={`${t('pensee.chantier')} · ${c.nom}`}
      live={enCours}
      compteurs={
        <span className="thinking-duree" data-testid="chantier-block-compte">
          {c.finis + c.echecs}/{total}
        </span>
      }
      entete={`${issue}${resumeDuChantier(c)}`}
      corps=""
      contenu={
        <div className="thinking-body chantier-corps" data-testid="chantier-block-body">
          {c.quota && (
            <p className="chantier-alerte is-quota" data-testid="chantier-quota">
              {t('pensee.chantier.quota')}
            </p>
          )}
          {c.gros && (
            <p className="chantier-alerte" data-testid="chantier-gros">
              {t('pensee.chantier.gros')}
            </p>
          )}
          <ol className="chantier-phases">
            {c.phases.map((p, i) => (
              <li key={i} className="chantier-phase" data-testid="chantier-phase">
                <span className="chantier-phase-titre" title={p.titre}>
                  {p.titre || t('pensee.chantier.sansPhase')}
                </span>
                <span className="chantier-jauge" aria-hidden="true">
                  <span data-part="finis" style={{ flexGrow: p.finis }} />
                  <span data-part="echecs" style={{ flexGrow: p.echecs }} />
                  <span data-part="encours" style={{ flexGrow: p.enCours }} />
                  <span data-part="attente" style={{ flexGrow: p.enAttente }} />
                </span>
                <span className="chantier-phase-comptes">{comptesDuChantier(p).join(' · ')}</span>
              </li>
            ))}
          </ol>
        </div>
      }
      ouvertParDefaut={enCours}
      dependances={[c.statut, c.finis, c.echecs, c.enCours]}
    />
  )
}

/** Le glissement des segments (`transition` de 0,6 s dans ChatView.css), et une image de marge. */
const DUREE_DU_GLISSEMENT_MS = 620

/**
 * RAIL À PASTILLES NUMÉROTÉES + PIED AU TEMPS (2026-10-18, /draft « des meilleures barres
 * de progression pour ce bloc », trois tours : « le 3 et 4 », « Affiner la 6 · Pastilles
 * numérotées », « Implémenter la 5 · Pied au temps »). Remplace la case et la barre de dix blocs par
 * étape : claude.exe ne donne que trois états, jamais un pourcentage, et la barre d'une
 * étape en cours ne disait rien de plus que sa couleur.
 *   - à gauche, un RAIL : vert jusqu'aux étapes finies, flux rose sur l'étape en cours, gris ensuite ;
 *     chaque étape y pose sa PASTILLE — la coche une fois finie, son numéro sinon ;
 *   - à droite, la valeur mesurée (actions et durée), inchangée ;
 *   - en PIED, une jauge dont chaque segment a la largeur du temps de son étape (`piedDesEtapes`),
 *     son numéro dessous, et le total. Une étape à faire : un segment court, en pointillés.
 */
function ListeDesEtapes({
  etapes,
  avancement,
  secondes
}: {
  etapes: readonly Etape[]
  avancement: ReadonlyMap<string, AvancementEtape>
  /** Durée MESURÉE à l'écran de chaque étape qui en a une (voir `useSecondesDesEtapes`). */
  secondes: ReadonlyMap<string, number>
}): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const pied = piedDesEtapes(etapes, avancement, secondes)
  const jauge = useRef<HTMLSpanElement>(null)
  // Avant que le navigateur ne calcule les largeurs neuves, sinon elles sautent au lieu de glisser.
  const etats = etapes.map((e) => `${e.id}:${e.statut}`).join(' ')
  useLayoutEffect(() => {
    const element = jauge.current
    if (!element) return
    element.dataset.glisse = ''
    const fin = setTimeout(() => delete element.dataset.glisse, DUREE_DU_GLISSEMENT_MS)
    return () => clearTimeout(fin)
  }, [etats])
  return (
    <>
      <ol className="thinking-body etapes-liste" data-testid="etapes-block-body">
        {etapes.map((e, i) => (
          <li
            key={e.id}
            className="etape"
            data-statut={e.statut}
            data-testid="etape"
            title={t(CLE_DU_STATUT[e.statut])}
          >
            <span className="etape-rail" aria-hidden="true">
              {e.statut === 'in_progress' && <span className="etape-flux" />}
              <span className="etape-pastille" data-testid="etape-pastille">
                {e.statut === 'completed' ? <span className="etape-coche" /> : i + 1}
              </span>
            </span>
            <span className="etape-sujet">{e.sujet || t('pensee.etape', { id: e.id })}</span>
            <span className="etape-valeur" data-testid="etape-valeur">
              {valeurDeLEtape(e, avancement.get(e.id), secondes.get(e.id) ?? null)}
            </span>
          </li>
        ))}
      </ol>
      <div className="etapes-pied" data-testid="etapes-pied">
        <span className="etapes-pied-jauge" aria-hidden="true" ref={jauge}>
          {pied.segments.map((s) => (
            <span
              key={s.id}
              className="etapes-pied-segment"
              data-statut={s.statut}
              data-testid="etapes-pied-segment"
              {...(s.part === null ? {} : { style: { flexGrow: s.part } })}
            >
              <span className="etapes-pied-barre" />
              <span className="etapes-pied-numero">{s.numero}</span>
            </span>
          ))}
        </span>
        {pied.total > 0 && (
          <span
            className="etapes-pied-total"
            data-testid="etapes-pied-total"
            title={t('pensee.tempsMesure')}
          >
            {dureeLisible(pied.total)}
          </span>
        )}
      </div>
    </>
  )
}

/** Liste cochée : l'icone du rond du bloc Étapes. */
const ICONE_ETAPES = (
  <svg viewBox="0 0 16 16" focusable="false">
    <path
      d="M2 4.2 L3.4 5.6 L5.8 3 M2 10.2 L3.4 11.6 L5.8 9 M8 4.5 H14 M8 10.5 H14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/**
 * Variante C3 (choix de l'utilisateur, 2026-09-24) : une FRISE verticale, une pastille par
 * action. Icones et pastilles sont en CSS (`::before`) : le texte du corps reste exactement les
 * lignes d'action separees par des retours a la ligne, comme l'ancien `<pre>`.
 */
const FriseDesActions = memo(function FriseDesActions({
  actions,
  testid,
  refCorps
}: {
  actions: ActionFrise[]
  testid: string
  refCorps: (el: HTMLDivElement | null) => void
}): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  return (
    <div className="thinking-body thinking-frise" ref={refCorps} data-testid={testid}>
      <div className="thinking-frise-liste">
        {actions.map((a, i) => (
          <Fragment key={i}>
            {i > 0 && '\n'}
            {a.sousActions?.length ? (
              <TacheDeLaFrise action={a} />
            ) : (
              <div
                className="thinking-frise-ligne"
                data-etat={a.etat}
                data-famille={a.famille}
                data-testid="action-frise-ligne"
                title={t(cleDeLEtat(a.etat))}
              >
                <span
                  className="thinking-frise-icone"
                  data-famille={a.famille}
                  aria-hidden="true"
                />
                {a.texte}
                <ErreurDeLAction action={a} />
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  )
})

/**
 * LE MESSAGE D'ERREUR D'UNE ACTION ROUGE, sous sa ligne (2026-10-19 : « c'est possible
 * d'avoir le message d'erreur que l'action a rencontré ? […] un truc qui coûte pas de token »). C'est
 * le texte que l'outil a RENDU, déjà reçu par l'app : aucun appel au modèle.
 */
function ErreurDeLAction({ action }: { action: ActionFrise }): React.JSX.Element | null {
  if (action.etat !== 'ko' || !action.erreur) return null
  return (
    <span className="thinking-frise-erreur" data-testid="action-frise-erreur">
      {action.erreur}
    </span>
  )
}

/**
 * UNE COMMANDE NOMMEE, DEPLIABLE « comme une orchestration » : la ligne dit ce que fait
 * la commande (sa description), le chevron ouvre la liste des commandes qu'elle enchaine. Pliee par
 * defaut ; le detail n'est rendu qu'ouvert, comme le corps de la capsule d'orchestration.
 */
/** L'état d'une ligne de la frise, en mots : l'infobulle de la ligne et de la tâche. */
function cleDeLEtat(
  etat: ActionFrise['etat']
): 'pensee.action.echec' | 'pensee.action.enCours' | 'pensee.action.reussie' {
  return etat === 'ko'
    ? 'pensee.action.echec'
    : etat === 'encours'
      ? 'pensee.action.enCours'
      : 'pensee.action.reussie'
}

function TacheDeLaFrise({ action }: { action: ActionFrise }): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const [ouvert, setOuvert] = useState(false)
  const actions = action.sousActions ?? []
  return (
    <details
      className="thinking-frise-ligne thinking-frise-tache"
      data-etat={action.etat}
      data-famille={action.famille}
      data-testid="action-frise-ligne"
      open={ouvert}
      onToggle={(event) => setOuvert(event.currentTarget.open)}
    >
      <summary
        title={t(actions.length > 1 ? 'pensee.tache.plusieurs' : 'pensee.tache.un', {
          etat: t(cleDeLEtat(action.etat)),
          n: actions.length
        })}
      >
        <span className="thinking-frise-chevron" aria-hidden="true" />
        <span className="thinking-frise-tache-nom">{action.texte}</span>
        <ErreurDeLAction action={action} />
      </summary>
      {ouvert && (
        <ul className="thinking-frise-sous-actions" data-testid="action-frise-sous-actions">
          {actions.map((commande, i) => (
            <li
              key={i}
              className="thinking-frise-sous-action"
              data-testid="action-frise-sous-action"
            >
              <span className="thinking-frise-icone" data-famille="commande" aria-hidden="true" />
              {commande}
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}

/**
 * Compteur de secondes du raisonnement. Voir `Chrono` dans thinking-block-corps.ts : mesuré à
 * l'écran pendant le tour, figé à la fin.
 *
 * Un tour RELU sans compteur en mémoire (app relancée, tour jamais vu en cours) prend la durée que
 * le tour a CONSERVÉE (`conserveMs`, écrite à la clôture par le processus principal, même mesure).
 * Le compteur vu en direct garde la priorité : le chiffre ne saute pas sous les yeux de
 * l'utilisateur à l'arrivée de la valeur conservée. Ni l'un ni l'autre : aucun chiffre inventé.
 *
 * UN TOUR RALLUMÉ RECOMPTE (2026-10-13 : « le timer du bloc raisonnement ne bouge même
 * plus »). Un tour peut être vu clos à l'écran puis repartir — son orchestration tournait encore, une
 * nouvelle bulle l'adopte. La `fin` mémorisée de cette clôture ne vaut plus : la garder figeait le
 * compteur à 15 min 9 s sous le libellé « Raisonnement » d'un tour en cours. Il reprend donc depuis le
 * DÉBUT du tour, au montage comme sous les yeux.
 *
 * LE DÉBUT, C'EST CELUI DU TOUR (2026-10-22) : quand le message porte `debutDuTour`, le
 * compteur part de là et non du montage du bloc — sinon un tour lancé pendant qu'on regardait un
 * autre fil ne comptait qu'à partir du retour sur la conversation.
 *
 * UNE PENSÉE RELAYÉE S'ARRÊTE (2026-11-04 : « le premier bloc de raisonnement a un timer
 * qui continue de grimper alors que plus rien ne s'écrit dans le bloc »). Après une orientation, la
 * suite du tour pense dans une bulle neuve ; celle du dessus reste en cours, mais sa pensée a fini à
 * `finDuRaisonnement`. Le compteur s'y fige sans toucher à la mémoire du tour : elle est PARTAGÉE
 * par `turnId` avec la bulle de relève, qui doit continuer de compter.
 *
 * UN AUTRE TOUR REPART (2026-11-10 : « un bloc raisonnement vide dans lequel y a écrit 25 mins »,
 * sur un tour vieux de 3 min). Les bulles du fil sont identifiées par leur position : d'un fil à
 * l'autre, ce bloc reste monté et reçoit le tour d'une autre conversation.
 */
function useChronoDuRaisonnement(
  turnId: string | undefined,
  done: boolean,
  conserveMs: number | undefined,
  debutDuTour: number | undefined,
  finDuRaisonnement: number | undefined
): number | null {
  const [chronoVu, setChrono] = useState<Chrono | null>(() => {
    const memorise = chronoMemorise(turnId)
    if (done) return memorise
    return { debut: memorise?.debut ?? Date.now() }
  })
  const [maintenant, setMaintenant] = useState(() => chronoVu?.fin ?? Date.now())
  // Le bloc peut recevoir le tour d'un AUTRE fil sans être remonté. Son chrono repart alors de la
  // mémoire de CE tour : garder celui du tour précédent affichait sa durée sous le tour suivant.
  // Sans mémoire, le premier battement date le début (l'heure ne se lit pas pendant le rendu). Un
  // identifiant qui ARRIVE (bulle d'attente, puis premier évènement) reste le même tour.
  const [tourCompte, setTourCompte] = useState(turnId)
  if (tourCompte !== turnId) {
    setTourCompte(turnId)
    if (tourCompte !== undefined) {
      const memorise = chronoMemorise(turnId)
      setChrono(done || !memorise ? memorise : { debut: memorise.debut })
    }
  }
  const chrono = chronoDepuisLeDebutDuTour(chronoVu, debutDuTour)
  const debut = chrono?.debut
  const fin = chrono?.fin
  const relaye = !done && finDuRaisonnement !== undefined
  useEffect(() => {
    if (done || relaye) return
    // Chaque battement retire aussi la `fin` d'une clôture démentie — tour rallumé SOUS LES YEUX,
    // bloc monté clos — ou démarre le chrono d'un bloc monté clos sans mémoire. Le premier part tout
    // de suite : un tour rallumé ne garde pas une seconde de plus son chiffre figé.
    const battre = (): void => {
      const t = Date.now()
      setChrono((c) => (c && c.fin === undefined ? c : { debut: c?.debut ?? t }))
      setMaintenant(t)
    }
    const premier = window.setTimeout(battre, 0)
    const id = window.setInterval(battre, 1000)
    return () => {
      window.clearTimeout(premier)
      window.clearInterval(id)
    }
    // `tourCompte` : un autre tour bat tout de suite, sans attendre la seconde suivante.
  }, [done, relaye, tourCompte])
  // Memorise le debut (et, tour fini, la fin) pour qu'un remontage ne reparte pas de zero.
  useEffect(() => {
    if (!turnId || debut === undefined) return
    memoriserChrono(turnId, done ? { debut, fin: fin ?? maintenant } : { debut })
  }, [turnId, debut, fin, done, maintenant])
  if (!chrono) return done && conserveMs !== undefined ? Math.floor(conserveMs / 1000) : null
  if (relaye) return secondesDuChrono({ debut: chrono.debut, fin: finDuRaisonnement }, maintenant)
  return secondesDuChrono(
    done ? { ...chrono, fin: chrono.fin ?? maintenant } : { debut: chrono.debut },
    maintenant
  )
}

/**
 * « , d'habitude 21 à 48 min » à côté du compteur d'un tour en cours. Lu UNE fois par tour, et mémorisé :
 * le battement de chaque seconde ne le recalcule pas. Rien d'assez mesuré, ou lecture en échec : rien.
 */
const DureeHabituelleDuTour = memo(function DureeHabituelleDuTour({
  turnId
}: {
  turnId: string
}): React.JSX.Element | null {
  const { t } = useTextesChatDecisions()
  const [duree, setDuree] = useState<DureeHabituelle | null>(null)
  useEffect(() => {
    let monte = true
    window.api?.dureeHabituelle?.(turnId).then(
      (lue) => monte && setDuree(lue),
      () => undefined
    )
    return () => {
      monte = false
    }
  }, [turnId])
  if (!duree) return null
  const { cle, bas, haut } = fourchetteEnMinutes(duree)
  return (
    <span
      data-testid="thinking-block-habitude"
      title={t('pensee.habitude.titre', { n: duree.tours })}
    >
      {`, ${t(cle, { bas, haut })}`}
    </span>
  )
})

/**
 * Durée de chaque étape, MESURÉE à l'écran et rafraîchie chaque seconde tant qu'une étape est en
 * cours — voir `avancerChronosDesEtapes` (« le timer est fix dans ce bloc »). Mémorisée par
 * tour, comme le chrono du raisonnement : un bloc démonté puis remonté ne repart pas de zéro.
 */
function useSecondesDesEtapes(
  turnId: string | undefined,
  etapes: readonly Etape[],
  avancement: ReadonlyMap<string, AvancementEtape>,
  done: boolean
): ReadonlyMap<string, number> {
  const [vue, setVue] = useState(() => ({
    chronos: chronosDesEtapesMemorises(turnId),
    maintenant: Date.now()
  }))
  // La bulle peut recevoir le tour d'un AUTRE fil sans être remontée, et les étapes de deux tours
  // portent les mêmes numéros (#1, #2…) : sans remise à zéro, l'étape #1 du tour suivant gardait le
  // chrono de celle du tour précédent, puis le mémorisait sous le numéro du nouveau tour. Comme pour
  // le Raisonnement, le chrono repart de la mémoire de CE tour, ou de zéro.
  const [tourCompte, setTourCompte] = useState(turnId)
  if (tourCompte !== turnId) {
    setTourCompte(turnId)
    if (tourCompte !== undefined) {
      setVue({ chronos: chronosDesEtapesMemorises(turnId), maintenant: vue.maintenant })
    }
  }
  const enCours = !done && etapes.some((e) => e.statut === 'in_progress')
  // La signature relance le battement à CHAQUE changement d'état d'une étape : son passage en
  // cours ou sa fin est daté tout de suite, pas au battement suivant.
  const signature = `${done}|${etapes.map((e) => `${e.id}:${e.statut}`).join()}`
  const battre = useEffectEvent(() => {
    const t = Date.now()
    setVue((v) => ({
      chronos: avancerChronosDesEtapes(v.chronos, etapes, avancement, t, done),
      maintenant: t
    }))
  })
  useEffect(() => {
    const premier = window.setTimeout(battre, 0)
    const id = enCours ? window.setInterval(battre, 1000) : undefined
    return () => {
      window.clearTimeout(premier)
      if (id !== undefined) window.clearInterval(id)
    }
    // `tourCompte` : un autre tour bat tout de suite, sans attendre la seconde suivante.
  }, [signature, enCours, tourCompte])
  useEffect(() => {
    if (turnId && vue.chronos.size > 0) memoriserChronosDesEtapes(turnId, vue.chronos)
  }, [turnId, vue.chronos])
  return secondesDesEtapes(etapes, vue.chronos, vue.maintenant)
}

// fix-ok: src/renderer/src/components/ThinkingBlock.tsx — un mot ajouté relançait deux fois le bilan
// de 197 avis inchangés. Isoler les actions laisse le chrono des étapes suivre leur changement d'état.
const BlocActions = memo(function BlocActions({
  frise,
  statut,
  done
}: {
  frise: ActionFrise[]
  statut: string | undefined
  done: boolean
}): React.JSX.Element {
  useTextesChatDecisions()
  const secondes = secondesDesActions(frise)
  return (
    <BlocRepliable
      testid="action-block"
      classe="thinking-block--actions"
      rond={<RondDuCompte etats={frise.map((a) => a.etat)} testid="action-block-compte" />}
      libelle="Actions"
      live={!done}
      titre={bilanDesActions(frise)}
      compteurs={
        secondes > 0 && (
          <span className="thinking-duree" data-testid="action-block-duree">
            {dureeLisible(secondes)}
          </span>
        )
      }
      legende={<LegendeDesOutils outils={frise.map((a) => ({ nom: a.outil, etat: a.etat }))} />}
      {...(!done && statut ? { entete: statutLisible(statut) } : {})}
      attente={done ? undefined : attenteEnCours(statut)}
      corps=""
      frise={frise}
      dependances={[frise]}
    />
  )
})

export function ThinkingBlock({
  text,
  done,
  status,
  statusLog,
  turnId,
  reasoningMs,
  debutDuTour,
  finDuRaisonnement
}: {
  text: string
  done: boolean
  /** Signe de vie COURANT du fournisseur : outil en cours, tâche de fond, nouvelle tentative API. */
  status?: string
  /** TOUTES les lignes de signe de vie du tour, dans l'ordre — le corps du bloc « Actions ». */
  statusLog?: string[]
  /** Identifiant du tour : garde le chrono du raisonnement si le bloc est démonté puis remonté. */
  turnId?: string
  /** Durée du raisonnement CONSERVÉE par le tour (ms) : le compteur d'un tour relu du disque. */
  reasoningMs?: number
  /** Heure de DÉBUT du tour (ms epoch), posée par le main : le zéro du chrono. */
  debutDuTour?: number
  /**
   * Heure où cette pensée est passée à une bulle suivante du même tour (orientation) :
   * le raisonnement est clos ici, même si le tour — et ses actions — continuent.
   */
  finDuRaisonnement?: number
}): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const pensee = corpsDuBloc(text)
  // MÉMORISÉ (2026-10-31) : le chrono bat chaque seconde et redessine ce composant. Tout
  // recalculer depuis le journal à chaque battement faisait de ce bloc la première source d'allocations
  // de l'interface (2 Go en 90 s pendant un tour, dont environ 1 Go ici).
  const frise = useMemo(() => actionsDuTour(statusLog, status, done), [statusLog, status, done])
  // Plie, le bloc doit quand meme dire OU en est la pensee : sa derniere ligne, en gris, comme le
  // bloc Actions montre l'action courante (demande de l'utilisateur, 2026-09-12). DEUX LIGNES
  // Tour fini, la seconde ligne garde la DERNIERE ligne de la pensee — sa conclusion.
  // Une pensee chiffree par le modele (corps vide) n'invente rien : le bloc reste sur une ligne.
  const dernierePensee = useMemo(() => derniereLigneDuRaisonnement(pensee), [pensee])
  const secondesPensee = useChronoDuRaisonnement(
    turnId,
    done,
    reasoningMs,
    debutDuTour,
    finDuRaisonnement
  )
  const penseeClose = done || finDuRaisonnement !== undefined
  const journal = useMemo(
    () => (statusLog?.length ? statusLog : status ? [status] : []),
    [statusLog, status]
  )
  const etapes = useMemo(() => etapesDuJournal(journal), [journal])
  const etapesFaites = etapes.filter((e) => e.statut === 'completed').length
  const chantiers = useMemo(() => chantiersDuJournal(journal), [journal])
  const statutAction = dernierStatutDAction(statusLog, status)
  // Sans aucune action, il n'y a pas de bloc Actions : l'attente du modèle se dit ici.
  const attenteSeule = !done && frise.length === 0 ? attenteEnCours(status) : undefined
  const avancement = useMemo(
    () => avancementDesEtapes(statusLog, status, frise),
    [statusLog, status, frise]
  )
  const secondesEtapes = useSecondesDesEtapes(turnId, etapes, avancement, done)
  // DISPOSITION « A · Côte à côte » (2026-10-17 : « centrer actions et raisonnement et en
  // dessous un bloc qui montre comment la tâche est décomposée », puis « les 2 du haut font la même
  // largeur que le bloc étapes ») : un CADRE centré ; Raisonnement et Actions se partagent sa ligne
  // du haut, Étapes prend toute sa largeur dessous. Le CSS fait le reste (ChatView.css, .tour-blocs).
  return (
    <div className="tour-blocs" data-testid="tour-blocs">
      <div className="tour-blocs-rang">
        <BlocRepliable
          testid="thinking-block"
          classe="thinking-block--raisonnement"
          rond={<RondDIcone>{ICONE_RAISONNEMENT}</RondDIcone>}
          libelle={penseeClose ? t('pensee.raisonnementTermine') : t('pensee.raisonnement')}
          live={!penseeClose}
          compteurs={
            secondesPensee !== null && (
              <span className="thinking-secondes" data-testid="thinking-block-secondes">
                {dureeLisible(secondesPensee)}
                {!penseeClose && turnId && <DureeHabituelleDuTour key={turnId} turnId={turnId} />}
              </span>
            )
          }
          {...(attenteSeule || dernierePensee
            ? { entete: attenteSeule?.phrase ?? dernierePensee }
            : {})}
          attente={attenteSeule}
          corps={pensee}
          contenu={<FilDePensee texte={pensee} />}
          dependances={[text]}
        />
        {frise.length > 0 && <BlocActions frise={frise} statut={statutAction} done={done} />}
      </div>
      {etapes.length > 0 && (
        <BlocRepliable
          testid="etapes-block"
          classe="thinking-block--etapes"
          // Le rond prend la teinte de l'avancement : vert quand tout est fait, ambre sinon.
          rond={
            <RondDIcone
              etats={etapes.map((e) => (e.statut === 'completed' ? 'ok' : 'encours'))}
              testid="etapes-block-rond"
            >
              {ICONE_ETAPES}
            </RondDIcone>
          }
          libelle={t('pensee.etapes')}
          live={!done}
          compteurs={
            <span className="thinking-duree" data-testid="etapes-block-compte">
              {etapesFaites}/{etapes.length}
            </span>
          }
          entete={resumeDesEtapes(etapes)}
          corps=""
          contenu={
            <ListeDesEtapes etapes={etapes} avancement={avancement} secondes={secondesEtapes} />
          }
          // Ouvert pendant le tour, comme la liste de claude.exe ; replié en résumé une fois fini.
          ouvertParDefaut={!done}
          dependances={[etapes.map((e) => e.statut).join()]}
        />
      )}
      {chantiers.map((chantier) => (
        <CarteDuChantier key={chantier.id} chantier={chantier} done={done} />
      ))}
    </div>
  )
}
