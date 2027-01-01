import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import type { RunEntry } from './ChatView'
import { STEP_META, phaseLabel, type OrchStep, type ScopedLiveRun } from './chat-view-model'
import { WorkflowCloseIcon, RunTrashIcon } from './chat-view-icons'
import { StepThread } from './ChatView.parts'
// Conflit resolu le 2026-09-15 (salvage) : le candidat importait AUSSI `RunProgress`, retire de
// main depuis (le composant n'existe plus, seuls son CSS et son test subsistent). On ne garde donc
// que `libelleRun`, qui rend le sujet d'un run lisible a l'affichage.
import { libelleRun } from './run-label'
import { RunInspector } from './RunInspector'
import { Markdown } from './Markdown'
import { runOuvertARelire } from './run-ouvert-a-jour'
import { PASTILLE_DE_FICHE, corpsDeLaFiche, runDeLaFiche } from './fiches-du-fil'
import type { FicheDeDemande } from '../../../shared/fiche-de-demande'
import { useTextesChatDecisions } from '../textes-ecrans/chat-decisions'
import { jouerEntreeCadre } from '../entree-cascade'
import { arreterGlissement, glisserPanneau } from '../glissement-panneau'

/**
 * Les objets du panneau, chacun sur son onglet : le graphe, les RUN.md, les journaux des modeles,
 * les fichiers modifies ET l'arborescence editable, reunis sur un seul onglet (« Files »).
 */
export type PanelTab = 'graph' | 'runs' | 'logs' | 'code'

const PANEL_TABS: ReadonlyArray<readonly [PanelTab, string]> = [
  ['graph', 'Graph'],
  ['runs', 'Runs'],
  ['logs', 'Logs'],
  ['code', 'Files']
]

/** Onglets du détail d'un RUN. `trace` = fil des sous-agents, `runmd` = fichier produit. */
export type RunDetailTab = 'trace' | 'runmd' | 'livrable'

/**
 * Ce que le clic sur une carte de run produit : d'abord une attente (`pending`), puis SOIT le
 * contenu du RUN.md, SOIT un echec de lecture (`error`). L'echec ne passe plus par `content` :
 * il s'affichait alors comme si la pile d'erreur ETAIT le run.
 */
export type OpenRunState = {
  path: string
  content: string
  pending?: boolean
  error?: string
  /** Date de modification du RUN.md lue au dernier chargement : la relecture se déclenche dessus. */
  mtime?: number
  /**
   * Sortie ENTIÈRE des étapes (`livrable.md` voisin du RUN.md), quand elle existe : le fil des
   * sous-agents coupe chaque étape à 4 000 caractères.
   */
  livrable?: string
}

import { SourceControlPane } from './SourceControlPane'
import { BilanDeCloture } from './BilanDeCloture'
import { MessagesEntreFils } from './MessagesEntreFils'
import { WorkflowExecutionGraph, type ExecutionNodeSelection } from './WorkflowExecutionGraph'
import { ModelActivityLogPane } from './ModelActivityLogPane'
import type { Msg } from './chat-view-types'
import type { InspectTurnTarget } from '../observatory-focus'
// `.lisere-dessus` vit dans cette feuille (voir ViewPage.css) : import explicite, pas d'heritage
// implicite d'une autre vue.
import './ViewPage.css'
import './fiches-du-fil.css'
import { Spinner } from './Spinner'

const CLE_STATUT_DE_FICHE = {
  prouve: 'workflows.fiches.statut.prouve',
  refuse: 'workflows.fiches.statut.refuse',
  'en-cours': 'workflows.fiches.statut.en-cours',
  'sans-preuve': 'workflows.fiches.statut.sans-preuve'
} as const

/** Jour et heure de la dernière écriture d'une fiche, dans la langue du poste. */
const dateDeFiche = (ms: number): string =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })

const RUN_DOT: Record<string, string> = {
  green: 'st-ok',
  open: 'st-warn',
  red: 'st-err',
  'degraded-closed': 'st-violet',
  // Coupé par Stop, quota ou panne : ni échec ni succès (piste 4).
  interrupted: 'st-warn'
}

// L'effort de raisonnement en clair. « max » et « ultra » se disent pareil dans les deux langues.
const EFFORT_FR = {
  low: 'workflows.effort.low',
  medium: 'workflows.effort.medium',
  high: 'workflows.effort.high',
  xhigh: 'workflows.effort.xhigh'
} as const
const estEffortTraduit = (effort: string): effort is keyof typeof EFFORT_FR =>
  Object.hasOwn(EFFORT_FR, effort)

/**
 * Nœuds qui parlent du DÉPÔT plutôt que d'un sous-agent : y descendre ouvre Source control, qui
 * était jusqu'ici un onglet à part qu'il fallait penser à aller chercher.
 *
 * La CLÔTURE n'en fait plus partie (demande du 2026-10-13) : elle ouvrait la liste des fichiers de
 * la conversation, celle de l'onglet Files, au lieu de dire ce que le run a donné. Elle ouvre
 * désormais son bilan (`BilanDeCloture`).
 */
function selectionParleDuDepot(selection: ExecutionNodeSelection | null): boolean {
  return selection?.kind === 'git' || selection?.kind === 'workspace'
}

export type WorkflowsPanelProps = {
  /**
   * Depot de la CONVERSATION (meme valeur que le badge de branche du chat). La vue « Workspace »
   * lisait un depot memorise dans le navigateur, sans lien avec le fil : elle annoncait CONTOSO-V3 sur
   * une conversation ouverte sur AutoWinOS. Un panneau qui nomme un autre depot que celui ou le
   * travail se fait ment sur ce que « Push » et « Cloture auto » vont toucher.
   */
  depotConversation?: string
  runsPaneWidth: number
  beginRunsResize: (event: React.PointerEvent<HTMLDivElement>) => void
  setShowRuns: (value: boolean) => void
  /**
   * Le panneau se FERME : il glisse vers la droite, puis `onFermee` permet a ChatView de le demonter
   * (« je veux une animation d'ouverture fermeture pour le paneau de droite »).
   */
  fermeture?: boolean
  onFermee?: () => void
  activeId: string | null
  send: (prompt: string) => void
  isActive: boolean
  requestLabel: string | undefined
  liveGraphActive: boolean
  visibleLiveRuns: [string, ScopedLiveRun<OrchStep>][]
  runs: RunEntry[]
  /**
   * Les RUN.md LÉGERS du fil, une fiche par demande : listés au-dessus des runs, ils se
   * déplient comme eux, sans bouton de suppression (un fil supprimé emporte ses fiches).
   */
  fiches?: readonly FicheDeDemande[]
  openRun: OpenRunState | null
  viewRun: (r: RunEntry) => void
  /**
   * Relit EN SILENCE le run déplié quand son RUN.md a changé sur disque : ni état « Ouverture… »,
   * ni changement d'onglet. Appelé par le panneau, une fois par nouvelle version du fichier.
   */
  relireRunOuvert: (r: RunEntry) => void
  setOpenRun: (value: OpenRunState | null) => void
  setOpenTrace: (value: OrchStep[] | null) => void
  requestDeleteRun: (run: RunEntry) => void
  openTrace: OrchStep[] | null
  runDetailTab: RunDetailTab
  setRunDetailTab: (tab: RunDetailTab) => void
  liveRunCardRef: React.RefObject<HTMLDivElement | null>
  /** Messages du fil : source des LOGS (trace de ce que les modèles ont fait). */
  messages: readonly Msg[]
  /**
   * Onglet IMPOSE de l'exterieur — clic sur l'indicateur « action en cours » d'un message. Le fil
   * des sous-agents vit dans Runs : ouvrir le panneau sur Graph obligerait a un clic de plus pour
   * atteindre exactement ce que l'utilisateur vient de demander. Le `jeton` change a chaque
   * demande, pour que deux demandes identiques d'affilee rouvrent bien l'onglet.
   */
  ongletDemande?: { tab: PanelTab; jeton: number }
  /** Ouvre un tour dans l'Observatory : lien « version complète » du déroulé du bilan. */
  onInspectTurn?: (target: InspectTurnTarget) => void
}

/**
 * PANNEAU DROIT : TROIS OBJETS, UN PAR ONGLET — Graph, Runs, Logs.
 *
 * Histoire, parce qu'elle explique la forme actuelle. Le panneau a d'abord porte QUATRE onglets
 * (Sous-agents, Run, Graphe, Source control) : quatre projections de la MÊME execution qu'il
 * fallait corréler de tête. Le graphe les a remplacées — il EST la navigation du DÉTAIL, et ce
 * qu'on ouvre dessous DÉCOULE du nœud sur lequel on descend. Cela reste vrai.
 *
 * Ce que le 2026-09-01 a rétabli est d'un autre ordre : les trois objets que le panneau empilait
 * dans une seule colonne à faire défiler — le graphe, les RUN.md, la trace des modèles — ont
 * retrouvé un onglet chacun. Ce ne sont PAS quatre projections d'une même exécution, mais trois
 * choses distinctes ; les séparer ne rend donc rien à corréler de tête.
 */
export function WorkflowsPanel(props: WorkflowsPanelProps): React.JSX.Element {
  const { t } = useTextesChatDecisions()
  const {
    runsPaneWidth,
    beginRunsResize,
    setShowRuns,
    activeId,
    send,
    isActive,
    requestLabel,
    liveGraphActive,
    visibleLiveRuns,
    runs,
    fiches = [],
    openRun,
    viewRun,
    relireRunOuvert,
    setOpenRun,
    depotConversation,
    setOpenTrace,
    requestDeleteRun,
    openTrace,
    runDetailTab,
    setRunDetailTab,
    liveRunCardRef,
    messages,
    ongletDemande,
    onInspectTurn,
    fermeture = false,
    onFermee
  } = props

  const [selection, setSelection] = useState<ExecutionNodeSelection | null>(null)

  /**
   * LE RUN.md DÉPLIÉ SE RELIT SEUL quand son fichier a bougé (voir `run-ouvert-a-jour.ts`).
   *
   * La clé `chemin@date` n'est demandée qu'UNE fois : pendant que la relecture est en vol, la liste
   * peut être rechargée plusieurs fois avec la même date, et chaque rendu du parent recrée
   * `relireRunOuvert`. Sans cette clé, chacun de ces rendus relancerait la même lecture.
   */
  const derniereRelecture = useRef<string | null>(null)
  /**
   * L'OUVERTURE DU PANNEAU DESSINE SES BORDS (2026-10-16 : « quand j'ouvre le panneau
   * detail je veux l'animation des border ») : le panneau n'est monte qu'a l'ouverture (`showRuns`,
   * ChatView), donc son montage EST l'ouverture. Effet de mise en page : le cadre est marque avant la
   * premiere peinture, il n'apparait pas une image tout dessine. Le theme decide s'il l'anime.
   */
  const panneau = useRef<HTMLElement>(null)
  useLayoutEffect(() => (panneau.current ? jouerEntreeCadre(panneau.current) : undefined), [])
  /**
   * ET IL GLISSE (2026-10-16 : « je veux une animation d'ouverture fermeture pour le
   * paneau de droite ») : depuis le bord droit au montage, vers lui a la fermeture, puis ChatView le
   * demonte (`onFermee`). Une reouverture pendant la fermeture repart de la ou il en est
   * (glissement-panneau.ts). `onFermee` est lu au moment de conclure, pas fige au clic.
   */
  const surFermee = useRef(onFermee)
  useLayoutEffect(() => {
    surFermee.current = onFermee
  })
  const glissementMonte = useRef(false)
  useLayoutEffect(() => {
    const p = panneau.current
    if (!p) return
    const conclure = (): void => surFermee.current?.()
    const depuisDehors = !glissementMonte.current
    glissementMonte.current = true
    const glisse = glisserPanneau(p, fermeture ? 'fermeture' : 'ouverture', {
      depuisDehors,
      ...(fermeture ? { surFin: conclure } : {})
    })
    if (fermeture && !glisse) conclure()
  }, [fermeture])
  // Demontage, ou double effet du mode strict : le glissement s'arrete, et le prochain montage
  // repart de hors champ.
  useLayoutEffect(() => {
    const p = panneau.current
    return () => {
      glissementMonte.current = false
      if (p) arreterGlissement(p)
    }
  }, [])
  const aRelire = runOuvertARelire(openRun, runs)
  const cleRelecture = aRelire ? `${aRelire.path}@${aRelire.mtime}` : null
  useEffect(() => {
    if (!aRelire || !cleRelecture || derniereRelecture.current === cleRelecture) return
    derniereRelecture.current = cleRelecture
    relireRunOuvert(aRelire)
  }, [aRelire, cleRelecture, relireRunOuvert])

  const jeton = ongletDemande?.jeton
  const tabDemande = ongletDemande?.tab
  /**
   * L'onglet AFFICHÉ est DÉRIVÉ, il n'est plus recopié par un effet.
   *
   * Avant : un `useEffect` appelait `setPanelTab(tabDemande)` à chaque nouveau jeton. React 19 le
   * refuse (règle react-hooks/set-state-in-effect) parce qu'un `setState` synchrone dans un effet
   * provoque un SECOND rendu en cascade : le panneau s'affichait donc une fois sur l'ancien onglet,
   * puis une fois sur le bon — un clignotement, et une passe de rendu payée pour rien.
   *
   * Maintenant : le choix de l'utilisateur est mémorisé AVEC le jeton en vigueur au moment du clic.
   * Tant que le jeton n'a pas bougé, c'est son choix qui gagne ; dès qu'un jeton PLUS RÉCENT arrive,
   * la demande gagne. Même comportement observable, sans effet et sans second rendu.
   */
  const [choixOnglet, setChoixOnglet] = useState<{
    tab: PanelTab
    jeton: number | undefined
  } | null>(null)
  const panelTab: PanelTab =
    choixOnglet && choixOnglet.jeton === jeton
      ? choixOnglet.tab
      : (tabDemande ?? choixOnglet?.tab ?? 'graph')
  const setPanelTab = (tab: PanelTab): void => setChoixOnglet({ tab, jeton })

  const depot = selectionParleDuDepot(selection)
  const clotureChoisie = selection?.kind === 'closure' ? selection.closure : undefined
  /**
   * Le lien « Ouvrir le RUN.md » du bilan : il déplie CE run dans l'onglet Runs, sur son RUN.md.
   * La sélection du graphe est relâchée d'abord, sinon l'onglet Runs empilerait au-dessus les fils
   * de sous-agents de la conversation, sans rapport avec le fichier demandé.
   */
  const [runADefiler, setRunADefiler] = useState<string | null>(null)
  const ouvrirRunMd = (run: RunEntry): void => {
    setSelection(null)
    setRunADefiler(run.path)
    viewRun(run)
    // `viewRun` pose l'onglet « trace » au départ, de façon synchrone : on le remplace ensuite.
    setRunDetailTab('runmd')
    setPanelTab('runs')
  }
  // Appariement par TOUR : c'est le seul lien RÉEL entre le graphe et le fil relu
  // (`scopedRunsFromTimeline` pose `runPath = turn.id`). On n'invente aucune correspondance par
  // `runId` : le `run-<n>` du graphe est éphémère et ne désigne aucun RUN.md sur disque.
  const filsDuTour =
    selection && !depot && selection.turnId
      ? visibleLiveRuns.filter(([, run]) => !run.runPath || run.runPath === selection.turnId)
      : []
  // SANS selection, l'accueil de l'onglet Graph ne garde que les fils EN COURS.
  //
  // Il les empilait TOUS sous le graphe : on relisait la meme execution deux fois, une fois en
  // graphe, une fois en liste. Les tours TERMINES s'ouvrent desormais en descendant sur leur noeud
  // — c'est le role du graphe. Les fils VIVANTS restent, eux, a l'accueil : leur carte porte le
  // bouton Stop de l'orchestration en cours, et l'enfouir derriere un clic serait une perte de
  // fonction, pas une simplification.
  const fils = depot
    ? []
    : selection
      ? filsDuTour.length > 0
        ? filsDuTour
        : visibleLiveRuns
      : visibleLiveRuns.filter(([, run]) => run.status === 'running')
  const filsHorsTour = Boolean(selection) && fils.length > 0 && filsDuTour.length === 0
  /**
   * LE FIL DES SOUS-AGENTS VIT DANS L'ONGLET RUNS — demande utilisateur repetee (2026-09-01).
   *
   * Il etait rendu SOUS le graphe, dans l'onglet Graph : on lisait la meme execution deux fois,
   * une fois en graphe, une fois en fil, et l'onglet Runs ne portait que les RUN.md. Le fil est
   * desormais dans Runs, a cote des RUN.md auxquels il appartient ; le graphe redevient une pure
   * navigation. Descendre sur un noeud d'agent BASCULE donc sur Runs, se deselectionner revient
   * au graphe. Un noeud de DEPOT reste, lui, sur le graphe : Source control s'ouvre dessous.
   */
  const choisirNoeud = (suivant: ExecutionNodeSelection | null): void => {
    setSelection(suivant)
    /**
     * DESCENDRE SUR UN BLOC OUVRE SON DETAIL, SUR PLACE (2026-09-04).
     *
     * L'auto-bascule vers Runs faisait DISPARAITRE le graphe ET son panneau de detail au clic :
     * l'utilisateur cliquait un bloc et se retrouvait devant une autre section, sans le detail
     * du bloc choisi. Le fil des sous-agents RESTE dans Runs (demande du 2026-09-01) et un noeud
     * d'AGENT y bascule toujours : le fil EST son detail. Tous les autres blocs (injection, appel
     * d'outil, devis, cloture, depot...) restent sur le graphe, ou leur panneau de detail s'ouvre
     * sous l'arbre — c'est la seule vue qui les detaille.
     */
    // Un nœud d'AGENT ne bascule PLUS vers Runs (demande du 2026-09-23) : son détail — prompt
    // envoyé et retour de l'étape — s'ouvre sous le graphe, même sans RUN.md.
    if (!suivant) setPanelTab('graph')
  }

  return (
    <>
      <div
        className="runs-pane-resizer"
        role="separator"
        aria-label={t('workflows.redimensionner')}
        aria-orientation="vertical"
        onPointerDown={beginRunsResize}
      />
      <aside
        ref={panneau}
        className="lisere-dessus runs-pane fade-in"
        style={{ width: `${runsPaneWidth}px` }}
      >
        {/* UNE SEULE BARRE. Le titre « Runs » doublonnait le bouton qui ouvre ce panneau et la
            barre d'onglets juste dessous : trois rangees pour nommer la meme chose. Les onglets
            SONT desormais le titre, les actions restent a droite. */}
        <div className="workflow-panel-head">
          <div
            className="workflow-section-tabs"
            role="tablist"
            aria-label={t('workflows.sections')}
          >
            {PANEL_TABS.map(([id, libelle]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={panelTab === id}
                className={`workflow-section-tab${panelTab === id ? ' is-active' : ''}`}
                onClick={() => setPanelTab(id)}
              >
                <span className="workflow-section-label">{libelle}</span>
              </button>
            ))}
          </div>
          {/* Plus de bouton « Rafraîchir » (demande du 2026-09-26) : la liste des runs suit les
              événements d'orchestration et de fin de tour, le graphe chaque écriture de trace,
              l'onglet Files ses propres événements. Tout se met à jour seul. */}
          <div className="workflow-panel-actions">
            <button
              className="workflow-panel-action workflow-panel-close"
              onClick={() => setShowRuns(false)}
              title={t('workflows.fermer')}
              aria-label={t('workflows.fermer')}
            >
              <WorkflowCloseIcon />
            </button>
          </div>
        </div>
        {panelTab === 'graph' && (
          <>
            {/* LA NAVIGATION. Plus un onglet parmi quatre : le point d'entrée unique du panneau. */}
            <WorkflowExecutionGraph
              conversationId={activeId ?? undefined}
              active={isActive}
              requestLabel={requestLabel}
              live={liveGraphActive}
              onSelect={choisirNoeud}
            />
            {/* Pas de sélecteur de portée : ce panneau ne montre QUE la conversation courante.
            Le cadrage « tous » y affichait des compteurs globaux sous une conversation qui n'en
            porte que deux — on ne s'y retrouvait plus. Le global relève de l'Observatory. */}
            {/* Le detail garde `grow`, donc il prenait la moitie de la hauteur MEME vide — le graphe
            s'en trouvait tasse sur le haut du panneau. `data-detail-vide` le fait retomber a sa
            taille naturelle (zero) quand il n'a rien a montrer, et le graphe recupere tout. */}
            <div
              className="scroll-y col grow workflow-panel-detail"
              data-workflow-detail={
                depot ? 'source-control' : clotureChoisie ? 'bilan-run' : 'accueil'
              }
              data-detail-vide={depot || clotureChoisie ? undefined : 'true'}
              style={{ gap: 'var(--s2)', minHeight: 0 }}
            >
              {depot && (
                <SourceControlPane
                  conversationId={activeId ?? undefined}
                  depotConversation={depotConversation}
                  onSendPrompt={send}
                />
              )}
              {clotureChoisie && (
                <BilanDeCloture
                  conversationId={activeId ?? undefined}
                  closure={clotureChoisie}
                  verdictEventIds={selection?.verdictEventIds}
                  gantt={selection?.gantt}
                  runId={selection?.runId}
                  runs={runs}
                  onOuvrirRunMd={ouvrirRunMd}
                  {...(onInspectTurn && activeId && selection?.turnId
                    ? {
                        onVoirDansObservatory: () =>
                          onInspectTurn({ conversationId: activeId, turnId: selection.turnId! })
                      }
                    : {})}
                />
              )}
            </div>
          </>
        )}
        {/* ONGLET FILES : arborescence editable du projet + fichiers modifies (diff colore). */}
        {panelTab === 'code' && (
          <div
            className="col grow workflow-panel-detail"
            data-workflow-detail="source-control"
            style={{ gap: 'var(--s2)', minHeight: 0 }}
          >
            <SourceControlPane
              conversationId={activeId ?? undefined}
              depotConversation={depotConversation}
              onSendPrompt={send}
            />
          </div>
        )}
        {panelTab === 'runs' && (
          <div
            className="scroll-y col grow workflow-panel-detail"
            data-workflow-detail={selection && !depot ? 'subagents' : 'runs'}
            style={{ gap: 'var(--s2)', minHeight: 0 }}
          >
            {/* MESSAGES ENTRE FILS (2026-10-25 : « ranges ce bloc dans Détails > Runs ») :
                ce que les agents des autres fils du même dépôt ont écrit à CE fil, et l'inverse.
                Ils étaient au-dessus de la zone de saisie ; en tête de l'onglet, ils restent
                visibles même quand la liste des RUN.md est longue. */}
            <MessagesEntreFils conversationId={activeId} />
            {/* SECTION SOUS-AGENTS : le fil d'une orchestration, en cours ou TERMINÉE. */}
            {selection && !depot && fils.length === 0 && (
              <div
                className="c-faint"
                style={{ fontSize: 'calc(12px * var(--taille-texte, 1))', padding: 'var(--s2)' }}
              >
                {activeId ? t('workflows.aucunFilEtape') : t('workflows.selectionneFil')}
              </div>
            )}
            {filsHorsTour && (
              <div
                className="c-faint"
                style={{ fontSize: 'calc(11px * var(--taille-texte, 1))', padding: '0 var(--s2)' }}
              >
                {t('workflows.horsTour')}
              </div>
            )}
            {fils.map(([runKey, liveRun]) => (
              <div
                key={runKey}
                ref={liveRun.convId === activeId ? liveRunCardRef : undefined}
                className={`card live-run stripe stripe-accent fade-in`}
                data-live-run-conversation-id={liveRun.convId}
              >
                <details className="live-run-fold" open={liveRun.status === 'running'}>
                  <summary
                    className="row"
                    style={{ justifyContent: 'space-between', cursor: 'pointer' }}
                    title={t('workflows.replierSousAgent')}
                  >
                    <span className="row gap2" style={{ minWidth: 0 }}>
                      {liveRun.status === 'running' ? (
                        <Spinner />
                      ) : (
                        <span
                          className={`status-dot ${liveRun.status === 'green' ? 'st-ok' : 'st-err'}`}
                        />
                      )}
                      <span className="run-subject live-subject" title={liveRun.task}>
                        {liveRun.task}
                      </span>
                    </span>
                  </summary>
                  <div style={{ marginTop: 'var(--s2)' }}>
                    <StepThread steps={liveRun.steps} />
                    {liveRun.status === 'running' &&
                      (() => {
                        const phase = liveRun.phase
                        const meta = phase ? STEP_META[phase.step] : undefined
                        const label = phase ? phaseLabel(phase) : t('workflows.sousAgent')
                        // Modèle réel (ex "cc/claude-opus-4-8" → "claude-opus-4-8") + effort en clair.
                        const shortModel = phase?.model?.split('/').pop()
                        const eff =
                          phase?.reasoningEffort &&
                          phase.reasoningEffort !== 'none' &&
                          phase.reasoningEffort !== 'auto'
                            ? estEffortTraduit(phase.reasoningEffort)
                              ? t(EFFORT_FR[phase.reasoningEffort])
                              : phase.reasoningEffort
                            : undefined
                        const detail = shortModel
                          ? `${shortModel}${eff ? ` · ${eff}` : ''}`
                          : phase?.provider
                        return (
                          <div className="subagent-step live-subagent-step">
                            <div
                              className="row gap2"
                              style={{
                                justifyContent: 'space-between',
                                fontSize: 'calc(11px * var(--taille-texte, 1))'
                              }}
                            >
                              <span className="c-faint">
                                <Spinner /> <Glyphe>{meta?.icon ?? ''}</Glyphe> {label}
                                {detail && <span className="mono c-accent"> {detail}</span>}
                              </span>
                              <span className="row gap2">
                                <span className="badge">{t('workflows.enCours')}</span>
                                <button
                                  className="btn btn-sm btn-danger"
                                  // Le libellé « <Glyphe>⏹ Stop</Glyphe> » se dit pareil en anglais.
                                  title={t('workflows.stopperTitre')}
                                  onClick={(event) => {
                                    // Sans ce retour, un échec d'annulation laissait le run affiché
                                    // « en cours » sans explication : l'utilisateur croit avoir stoppé
                                    // le sous-agent alors qu'il tourne toujours. Le composant est
                                    // sans état → on reporte l'échec sur le bouton lui-même (libellé
                                    // + title), visible et sans introduire de store local.
                                    const button = event.currentTarget
                                    void window.api
                                      .cancelOrchestration(liveRun.convId)
                                      .catch((error: unknown) => {
                                        button.textContent = t('workflows.stopEchoue')
                                        button.title = t('workflows.annulationImpossible', {
                                          erreur:
                                            error instanceof Error ? error.message : String(error)
                                        })
                                      })
                                  }}
                                >
                                  <Glyphe>⏹ Stop</Glyphe>
                                </button>
                              </span>
                            </div>
                            {/*
                            Activité courante, AVANT le texte : quand un outil tourne quinze
                            minutes, c'est la seule chose qui distingue « travaille » de « mort ».
                            Le texte du livrable, lui, peut rester vide tout ce temps.
                          */}
                            {liveRun.note && (
                              <div className="subagent-live-note" title={t('workflows.activite')}>
                                {liveRun.note}
                              </div>
                            )}
                            {liveRun.liveText && (
                              <pre className="subagent-live-text">{liveRun.liveText}</pre>
                            )}
                          </div>
                        )
                      })()}
                  </div>
                </details>
              </div>
            ))}
            {/* FICHES DE DEMANDE : le RUN.md léger que l'app écrit pour chaque demande. */}
            {fiches.length > 0 && (
              <div className="col fiches-du-fil" data-testid="fiches-du-fil">
                <span className="fiches-du-fil-titre">{t('workflows.fiches.titre')}</span>
                {fiches.map((f) => {
                  const isOpen = openRun?.path === f.chemin
                  return (
                    <div key={f.chemin} className="col" style={{ gap: 0 }}>
                      <button
                        type="button"
                        className="card run-row"
                        aria-expanded={isOpen}
                        data-statut={f.statut}
                        data-testid="fiche-du-fil"
                        onClick={() => {
                          if (isOpen) {
                            setOpenRun(null)
                            setOpenTrace(null)
                          } else {
                            viewRun(runDeLaFiche(f))
                          }
                        }}
                      >
                        <div className="row" style={{ justifyContent: 'space-between' }}>
                          <div className="row gap2" style={{ minWidth: 0 }}>
                            <span className={`status-dot ${PASTILLE_DE_FICHE[f.statut]}`} />
                            <span className="run-subject" title={f.titre}>
                              {f.titre || t('workflows.fiches.sansTitre')}
                            </span>
                          </div>
                          <span className="badge">{t(CLE_STATUT_DE_FICHE[f.statut])}</span>
                        </div>
                        <div className="row c-faint fiche-du-fil-meta">
                          <span className="tnum">
                            {t('workflows.fiches.demandes', { n: f.demandes })}
                          </span>
                          {f.conversationId !== activeId && (
                            <span>
                              {t('workflows.fiches.autreFil', { conv: f.conversationId })}
                            </span>
                          )}
                          <span className="tnum">{dateDeFiche(f.maj)}</span>
                        </div>
                      </button>
                      {isOpen && (
                        <div className="run-detail-box fade-in" data-testid="fiche-detail">
                          {openRun?.error ? (
                            <div className="run-detail-error" data-testid="run-detail-error">
                              {t('workflows.lectureImpossible', { erreur: openRun.error })}
                            </div>
                          ) : openRun?.pending ? (
                            <div className="c-faint" data-testid="run-detail-loading">
                              {t('workflows.ouverture')}
                            </div>
                          ) : (
                            openRun && <Markdown text={corpsDeLaFiche(openRun.content)} />
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
                {runs.length > 0 && (
                  <span className="fiches-du-fil-titre">{t('workflows.runs.titre')}</span>
                )}
              </div>
            )}
            {/* SECTION RUN : les RUN.md eux-mêmes (statut, DoD, journal, défauts). */}
            {runs.length === 0 && fiches.length === 0 && (
              <div
                className="c-faint"
                style={{ fontSize: 'calc(12px * var(--taille-texte, 1))', padding: 'var(--s2)' }}
              >
                {activeId ? t('workflows.aucunRunMd') : t('workflows.selectionneRunMd')}
              </div>
            )}
            {runs.map((r) => {
              const pct =
                r.summary.dodTotal > 0
                  ? Math.round((r.summary.dodChecked / r.summary.dodTotal) * 100)
                  : 0
              const isOpen = openRun?.path === r.path
              return (
                <div
                  key={r.path}
                  className="col"
                  style={{ gap: 0 }}
                  // Ouvert depuis le bilan d'une clôture : la carte peut être loin dans la liste.
                  // Défilement UNE fois, puis la demande retombe (pas à chaque rendu).
                  ref={
                    r.path === runADefiler
                      ? (element) => {
                          if (!element) return
                          element.scrollIntoView?.({ block: 'start' })
                          setRunADefiler(null)
                        }
                      : undefined
                  }
                >
                  <div className="run-card-shell">
                    {/* `aria-expanded` et `data-statut` : le run DEPLIE et son statut se lisent
                        sans deviner (lecteur d'ecran), et le theme les habille. */}
                    <button
                      className="card run-row"
                      aria-expanded={isOpen}
                      data-statut={r.summary.status}
                      onClick={() => {
                        if (isOpen) {
                          setOpenRun(null)
                          setOpenTrace(null)
                        } else {
                          viewRun(r)
                        }
                      }}
                    >
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <div className="row gap2" style={{ minWidth: 0 }}>
                          <span className={`status-dot ${RUN_DOT[r.summary.status] ?? ''}`} />
                          <span className="run-subject" title={r.subject}>
                            {libelleRun(r.subject)}
                          </span>
                        </div>
                        <span className="badge">{r.summary.status}</span>
                      </div>
                      <div className="row" style={{ marginTop: 6, gap: 'var(--s2)' }}>
                        <div className="meter grow">
                          {/* Hors vert, la couleur se regle par le theme (`--run-jauge`) ; sans
                              reglage, l'accent comme avant. Le style en ligne battait toute feuille
                              de theme. Un run vert garde le vert du theme. */}
                          <span
                            style={{
                              width: `${pct}%`,
                              background:
                                r.summary.status === 'green'
                                  ? 'var(--ok)'
                                  : 'var(--run-jauge, var(--accent))'
                            }}
                          />
                        </div>
                        <span
                          className="c-faint tnum"
                          style={{ fontSize: 'calc(10px * var(--taille-texte, 1))' }}
                        >
                          {r.summary.dodChecked}/{r.summary.dodTotal}
                        </span>
                        <span
                          className="c-faint tnum"
                          style={{ fontSize: 'calc(10px * var(--taille-texte, 1))' }}
                        >
                          {t('workflows.compteurs', {
                            journal: r.summary.journalEvents,
                            defauts: r.summary.defauts
                          })}
                        </span>
                      </div>
                    </button>
                    {activeId && (
                      <button
                        type="button"
                        className="run-delete-button"
                        aria-label={t('workflows.supprimerRunAria', { sujet: r.subject })}
                        // `'attaché'` est la valeur que pose le principal : elle se compare en français.
                        title={
                          r.session === 'attaché'
                            ? t('workflows.detacherRun')
                            : t('workflows.supprimerRun')
                        }
                        onClick={() => requestDeleteRun(r)}
                      >
                        <RunTrashIcon />
                      </button>
                    )}
                  </div>
                  {isOpen && (
                    <div className="run-detail-box fade-in">
                      {(openTrace || openRun?.livrable) && (
                        <div className="run-detail-tabs">
                          {openTrace && (
                            <button
                              type="button"
                              className={`run-detail-tab${runDetailTab === 'trace' ? ' is-active' : ''}`}
                              onClick={() => setRunDetailTab('trace')}
                            >
                              {t('workflows.onglet.trace')}
                            </button>
                          )}
                          {openRun && (
                            <button
                              type="button"
                              className={`run-detail-tab${runDetailTab === 'runmd' ? ' is-active' : ''}`}
                              onClick={() => setRunDetailTab('runmd')}
                            >
                              RUN.md
                            </button>
                          )}
                          {/* Le fil coupe chaque étape à 4 000 caractères ; la sortie
                              entière, écrite à côté du RUN.md, se lit ici. */}
                          {openRun?.livrable && (
                            <button
                              type="button"
                              className={`run-detail-tab${runDetailTab === 'livrable' ? ' is-active' : ''}`}
                              onClick={() => setRunDetailTab('livrable')}
                            >
                              {t('workflows.onglet.livrable')}
                            </button>
                          )}
                        </div>
                      )}
                      {openTrace && (runDetailTab === 'trace' || !openRun) ? (
                        <StepThread steps={openTrace} />
                      ) : runDetailTab === 'livrable' && openRun?.livrable ? (
                        <div className="run-detail-livrable" data-testid="run-detail-livrable">
                          <Markdown text={openRun.livrable} />
                        </div>
                      ) : openRun?.error ? (
                        <div className="run-detail-error" data-testid="run-detail-error">
                          {t('workflows.lectureImpossible', { erreur: openRun.error })}
                        </div>
                      ) : openRun?.pending ? (
                        <div className="c-faint" data-testid="run-detail-loading">
                          {t('workflows.ouverture')}
                        </div>
                      ) : (
                        openRun && <RunInspector content={openRun.content} summary={r.summary} />
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {panelTab === 'logs' && (
          <div className="col grow" style={{ minHeight: 0 }}>
            <ModelActivityLogPane
              conversationId={activeId}
              messages={messages}
              live={liveGraphActive}
            />
          </div>
        )}
      </aside>
    </>
  )
}
