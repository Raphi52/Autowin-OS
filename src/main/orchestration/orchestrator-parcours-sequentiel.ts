// Le parcours conserve ses preuves et ses sessions par exécution, y compris pendant une réparation.
import {
  type EtatDeBoucleDeReparation,
  deciderDuPassage,
  ligneDeLivraisonAuFrein,
  reservesLivreesAuFrein,
  traceDuPassage
} from './boucle-reparation'
import { consigneDeCorrection, correctionUtilisable } from './correction-reserves-scout'
import { randomUUID } from 'node:crypto'
import { clampAggregateForJudge, serializeEvidenceForJudge } from '../verify/evidence-digest'
import {
  noteVerdictPrecedentPourJuge,
  reservesMineuresFigees,
  verdictPanelPourMemoire
} from '../juge/memoire-juge'
import { noteDuJuge } from '../juge/note-du-juge'
import { noteChangementsPourJuge } from '../juge/changements-juge'
import { noteTestsDejaJouesPourJuge } from '../verify/tests-deja-joues'
import { etapeResultatValide } from '../../shared/resultat-valide'
import { CONTRAT_OBJECTIONS, CONTRAT_QUESTIONS_AU_BUILD, dodDuVerdict, verdictAvecObjectionsPortees, verdictPanelValide, consigneTestsDuJuge, empreintesTestsDuJuge, empreintesDesFichiers, motifsTestModifie, reservesMineuresDuScout, resultatAvecReservesDuJuge, type SortDesReserves, defautsDeLaRelectureSeule, objectionsDuJuge, resultatDeRelectureSeule, rejouerTestsDuJuge, noteDuRejeuDuJuge } from '../juge/objections-juge'
import type { RoleBinding } from '../profil/roles'
import { advisorAccepte } from '../providers/claude-advisor'
import type { EnvoiEntier } from './relais-de-quota'
import { issueDuPanel, motifPanneDesJuges, noteDesAbsents, verdictDuPanel } from './quorum'
import { evaluateClosure, plafondDurReparations, reparationsAutorisees } from '../gates/stopgate'
import { mesureBundlePerime } from '../gates/bundle-perime'
import { fichiersEditesParLeRun } from '../hooks/default-gate-hooks'
import { type IndependentLearningAttestation } from '../brain/outcome-learning-proposal'
import { agregerPhasesPourLeJuge, agregerPhasesPourLUtilisateur } from '../juge/agregat-juge'
import { type NodePhase, type PipelinePhase, isPipelinePhase } from '../skills/skill-pipeline'
import { etatDeCloture } from '../gardes/root-execution-contract'
import { isMutationTask } from './task-mutation-classifier'
import { routeSkillRequest } from '../skills/skill-routing'
import { nodeRanks, quorumForPhase, recoveriesFromGraph, type WorkflowGraph } from '../workflow/workflow-graph'
import { sortieScoutAvecCible } from '../scout/scout-cible'
import { sortieThinkAvecForme } from '../consignes/think-briefing'
import { shaHeadSurDisque } from '../git/depot-git'
import { fichiersCommitesIci } from '../git/fichiers-commites-ici'
import { ajusterNotesSurChoix, lecteurAncrageDepuisDisque, marquerDejaFait, plafonnerNotesScout, type SujetDejaFait } from '../scout/scout-plafond'
import { blocPistesDejaConnues, type FacteursChoix } from '../scout/scout-memoire'
import { sansRecopieDeLaTache } from './orchestration-context'
import { sortieFrameAvecCasLimites } from './frame-cas-limites'
import { consigneDeDecisionDuCadrage, consigneDeReprise, decisionDuCadrageRepris, issueDeRelecturePourLeCout, ligneDeDecisionDuCadrage, ligneDePanneDeRelecture, ligneDeRelecture, lireRelecture, promptDeRelecture, relectureAPasser, type IssueDeRelecture } from '../juge/relecture-froide'
import { briefArbitrage, createMidPhaseSupervision, readRouteVerdict, type DriftTrip, type RouteVerdict } from '../modeles/route-drift'
import { noterAppelCourt, ROLE_PETITES_TACHES, signalerPanneAppelCourt } from './petites-taches-trace'
import { estJugeTerminal, motifChaineApresJugeNonJouee, noeudsApresJuge, initialBudget, nextNode, readModelChoice, resolveChoice, type ModelChoice, type NodeVerdict } from '../workflow/workflow-walk'
import { phasesApresJugeHorsGraphe } from './task-regime'
import { CONSIGNE_RELECTURE_FROIDE, consigneFusionScout } from '../consignes/phase-briefs'
import { contratDeLaConversation, noteContratPourJuge } from '../conversations/conversation-task-contract'
import { hypothesesDuCadrage, noteHypothesesPourJuge } from '../../shared/cadrage-confiance'
import { convRunsRoot } from '../runs/conv-runs'
import { personaInstruction, WORKFLOW_IS_A_TOOL_INSTRUCTION } from '../../shared/persona'
import { retrieveBrainContext } from '../brain/brain-retrieval'
import { fusionnerListesBrain } from '../brain/brain-perso'
import { brainCorpusForWorkspace, scopeBrainRetrieval } from '../brain/brain-corpus-scope'
import { ECHO_MAX_BLOCK_CHARS, evictedCount, rememberedFacts, sessionMemoryBlock } from '../brain/session-memory-echo'
import { projectContextBlock } from '../consignes/context-files'
import { blocProfilUtilisateur } from '../profil/profil-utilisateur'
import { blocMemoireDeTete } from '../brain/memoire-de-tete'
import { blocLangueDeReponse } from '../profil/langue-reglage'
import type { ExecutionEvidence, PromptEnvelope, SendOptions, SendResult, SystemBlock, Message } from '../providers/types'
import { appendWorkspaceMutationEvidence, captureWorkspaceMutationSnapshot } from '../providers/workspace-mutation-evidence'
import { blocDEchange, decisionEchangeSansCause, empechementDEchange, inscrireEchangeAuJournal, lignesDeCause, questionSansCause } from '../gates/echange-sans-cause'
import { blocReponseAuJuge, examinerQuestionsDuJuge, questionsPourLeBuild, reponseInutilisable } from '../gates/echange-questions-juge'
import type { RepriseDuBuild } from '../store/reglement-de-conflit'
import { STYLE_TON } from '../consignes/response-style'
import { CONSTITUTION } from '../consignes/constitution'
import { PIPELINE_DISCIPLINE_INSTRUCTION } from './pipeline-discipline'
import { consigneBureauCache } from '../consignes/consigne-bureau-cache'
import { evidenceDeLErreur } from '../providers/evidence-portee-par-erreur'
import { classifyProviderFailure, describeFanoutFailure, explainRoleFailure, modeleDeRepliApresRefus } from '../providers/provider-failure-diagnosis'
import { CONTRAT_ETENDUE, consigneDeDecisionDEtendue, doitTrancherLEtendue, ligneDeDecisionDEtendue, objectionDEtendue } from '../gates/etendue-repetee'
import { TOURS_OUTILS_MAX, compteRenduDesOutils, demandeUnOutil, executerOutilsDuNoeud, lanceurQuiCompteLesNotes, type LanceurCommandeSkill } from '../skills/skill-node-tools'
import { demarrerServeurOutilsNoeudSkill, lecturesDirectesDuBrain, libelleAppelObserve, porteLesOutilsNatifs, type ServeurOutilsNoeudSkill } from '../skills/skill-node-mcp'
import { sharedBrainRoot } from '../brain/brain-paths'
import {
  BrainRetrievalEvent,
  GreedyTaskNode,
  JUDGE_FORMAT_CONTRACT,
  JUDGE_PHASE_CAP,
  JUDGE_TOOLSET_CONTRACT,
  OrchestrationPhase,
  OrchestrationResult,
  OrchestrationRunOptions,
  OrchestrationRuntimeSnapshot,
  OrchestrationStep,
  PhasePromptBlock,
  SessionDuBuild,
  attestJudgeApprovedLearning,
  bindingDePhaseValide,
  bindingDeRepliPourPhase,
  conclureLot,
  consigneCandidatesBrain,
  costOfTrace,
  dernierJugeLitLeTexteFinal,
  evidenceSatisfiesTask,
  vraiTestManquant,
  lireVerdictJuge,
  phaseDuLot,
  phasesApresBuildDeReparation,
  porterVersPhaseSuivante,
  sandboxForPhase,
  sansRetourReparationJuge,
  taskForPipelineContext,
  verdictDePhase,
  workspaceIsolationNotice
} from './orchestrator-contrats'
import type { Orchestrator } from './orchestrator'
import { citationIntrouvableSurDisque } from './citation-sur-disque'

type Sorties = OrchestrationResult['phaseOutputs']
type JugementPlan = OrchestrationRunOptions['jugementPlan']
type Pousser = (s: OrchestrationStep) => void

interface Demande {
  task: string
  workCwd: string
  runId: string
  runtimeSnapshot: OrchestrationRuntimeSnapshot
  collectedContext: string
  resumeOutputs: Sorties
  signal?: AbortSignal
  greedyPlan?: GreedyTaskNode[]
  conversationId?: string
  turnId?: string
  bindingOverride?: RoleBinding
  jugementPlan?: JugementPlan
  onStep?: Pousser
  onPhase?: (p: OrchestrationPhase) => void
  onDelta?: (step: 'exec' | 'judge', delta: string, note?: string, reasoning?: string) => void
  onBrainRetrieved?: (event: BrainRetrievalEvent) => void
}

export async function runInner(
  this: Orchestrator,
  task: string,
  workCwd: string,
  onStep?: (s: OrchestrationStep) => void,
  onPhase?: (p: OrchestrationPhase) => void,
  onDelta?: (step: 'exec' | 'judge', delta: string, note?: string, reasoning?: string) => void,
  signal?: AbortSignal,
  greedyPlan?: GreedyTaskNode[],
  collectedContext = '',
  runId = '',
  /** SURVIE NIVEAU 3 : acquis d'un run interrompu → ces phases sont REJOUÉES, pas refaites. */
  resumeOutputs: Sorties = [],
  conversationId?: string,
  bindingOverride?: RoleBinding,
  onBrainRetrieved?: (event: BrainRetrievalEvent) => void,
  turnId?: string,
  runtimeSnapshot?: OrchestrationRuntimeSnapshot,
  jugementPlan?: OrchestrationRunOptions['jugementPlan'],
  /** Reçoit de quoi reprendre la session du build, si elle existe encore à la fin du parcours. */
  offrirLaReprise?: (reprendre: RepriseDuBuild) => void
): Promise<OrchestrationResult> {
  if (!runtimeSnapshot) {
    throw new Error("Snapshot runtime manquant dans le coeur d'orchestration")
  }
  const parcours = await preparerParcours(this, {
    task,
    workCwd,
    onStep,
    onPhase,
    onDelta,
    signal,
    greedyPlan,
    collectedContext,
    runId,
    resumeOutputs,
    conversationId,
    bindingOverride,
    onBrainRetrieved,
    turnId,
    runtimeSnapshot,
    jugementPlan
  })
  await executerParcours(parcours)
  const dossier = preparerValidation(parcours)
  const issue = await validerAvecReparations(dossier, (phase) =>
    executePipelinePhase(parcours, phase)
  )
  signal?.throwIfAborted()
  const session = parcours.etat.sessionDuBuild
  if (session)
    offrirLaReprise?.((consigne, arret, geste) =>
      reprendreLeBuild(parcours, session, consigne, arret, geste)
    )
  return resultatDuParcours(dossier, issue)
}

/**
 * Le règlement d'un conflit ou la correction d'un rouge écrit dans la copie : contrairement à un échange, il
 * a le droit de la changer.
 */
async function reprendreLeBuild(
  p: Parcours,
  session: NonNullable<EtatExecution['sessionDuBuild']>,
  consigne: string,
  arret: AbortSignal,
  geste = 'Règlement du conflit avec la branche principale'
): Promise<{ texte: string; preuves: readonly ExecutionEvidence[] }> {
  const debut = Date.now()
  const reponse = await envoyerALaSessionDuBuild(p, session, consigne, geste, arret)
  if ('echec' in reponse) throw new Error(reponse.echec)
  const model = reponse.model ?? session.model
  p.push({
    step: 'gate',
    role: 'subagent',
    provider: reponse.provider,
    ...(model ? { model } : {}),
    detail: geste,
    text: reponse.text,
    ...(reponse.usage ? { usage: reponse.usage, costUsd: reponse.usage.costUsd } : {}),
    evidence: reponse.executionEvidence,
    durationMs: Date.now() - debut
  })
  return { texte: reponse.text ?? '', preuves: reponse.executionEvidence ?? [] }
}

interface GardeForme {
  consigneDePhase: (phase: NodePhase, withFoundation: boolean) => PhasePromptBlock
  verifierForme: (phase: NodePhase, texte: string) => string
}

interface Trajet {
  transition: Transition
  grapheBrut?: WorkflowGraph
  graphePilote?: WorkflowGraph
  execPhases: NodePhase[]
  phaseNommee?: PipelinePhase
  suitePhases: () => Generator<NodePhase>
}

interface Reprise {
  phaseOutputs: Sorties
  aggregatedEvidence: ExecutionEvidence[]
  dejaPayee: (phase: NodePhase) => boolean
  /** La session du dernier build repris du disque, s'il en avait une. */
  sessionReprise: () => SessionDuBuild | undefined
  verdictReprisDuTexteFinal: () => string | undefined
}

interface Commandes {
  lanceurQuiCompte: () => LanceurCommandeSkill | undefined
  notesDeposees: () => number
}

interface LectureBrain {
  brainContext: string
  brainQuery: string
  brainRetrievedAt: string
  navigation?: BrainRetrievalEvent['navigation']
  consigneBrainPour: (brainRead: boolean) => string
}

interface Contexte {
  phaseContext: string[]
  pousserContexte: (nom: string, texte: string) => void
  absorberLesDirectives: () => void
  analysisMission: (phase: NodePhase) => string
  contextEntriesForPhase: (phase: NodePhase) => PhasePromptBlock[]
}

type EnregistrerPhase = (
  phase: NodePhase,
  texte: string,
  preuves: ExecutionEvidence[],
  suiteDeLArbitre?: boolean
) => void

interface Parcours extends Demande, GardeForme, Trajet, Reprise, Contexte {
  orch: Orchestrator
  roles: Orchestrator['deps']['roles']
  trust: Orchestrator['deps']['trust']
  cost: ReturnType<Orchestrator['costFor']>
  registry: ReturnType<Orchestrator['registreDuRun']>
  projectContext: string
  trace: OrchestrationStep[]
  push: Pousser
  subBinding: RoleBinding
  subProvider: string
  etat: EtatExecution
  outils: Commandes
  brain: LectureBrain
  recordPhase: EnregistrerPhase
}

async function preparerParcours(orch: Orchestrator, demande: Demande): Promise<Parcours> {
  const { task, conversationId, turnId, runId, onStep, bindingOverride, runtimeSnapshot, signal } =
    demande
  signal?.throwIfAborted()
  if (conversationId || turnId) orch.costContextByRun.set(runId, { conversationId, turnId })
  const { roles, trust } = orch.deps
  const cost = orch.costFor(runId)
  // Souveraineté contexte (décision PLIER) : Autowin lit LUI-MÊME le fichier projet gagnant de la
  // chaîne de précédence et le plie dans chaque system → source unique, quel que soit le modèle.
  const projectContext =
    projectContextBlock(orch.deps.executionWorkspace) +
    blocProfilUtilisateur() +
    blocMemoireDeTete() +
    blocLangueDeReponse()
  const trace: OrchestrationStep[] = []
  const push = (s: OrchestrationStep): void => {
    trace.push(s)
    onStep?.(s)
  }
  // Tous les envois de ce parcours, chemin simple et modèles en parallèle compris.
  const registry = orch.registreDuRun(runId, push)
  const subBinding =
    bindingOverride ?? runtimeSnapshot?.roles.subagent ?? roles.getBinding('subagent')
  const subProvider = subBinding.provider
  const scout = preparerScout(orch, demande, push)
  const trajet = preparerTrajet(orch, task, push)
  const reprise = preparerReprise(demande.resumeOutputs, demande.jugementPlan, trajet.transition)
  const etat: EtatExecution = {
    phasesJouees: 0,
    debutPreuvesOrdonnees: reprise.aggregatedEvidence.length,
    lastExecText: reprise.phaseOutputs.at(-1)?.text ?? '',
    travauxNonLivres: new Set()
  }
  const outils = preparerCommandes(orch)
  const brain = await consulterBrain(orch, demande)
  const contexte = preparerContexte(
    orch,
    demande,
    brain,
    outils.lanceurQuiCompte,
    reprise.phaseOutputs
  )
  const recordPhase = creerEnregistrement(
    orch,
    demande,
    push,
    reprise.phaseOutputs,
    trajet.transition,
    etat
  )
  return {
    ...demande,
    orch,
    roles,
    trust,
    cost,
    projectContext,
    trace,
    push,
    registry,
    subBinding,
    subProvider,
    ...scout,
    ...trajet,
    ...reprise,
    ...contexte,
    etat,
    outils,
    brain,
    recordPhase
  }
}

interface EtatExecution {
  phasesJouees: number
  // Seules les preuves après la dernière reprise ou exécution parallèle sont ordonnées.
  debutPreuvesOrdonnees: number
  lastExecText: string

  prevSessionId?: string
  prevSessionSandbox?: NonNullable<SendOptions['execution']>['sandbox']
  sessionDuBuild?: { id: string; provider: string; options: SendOptions; model?: string }
  failedTasks?: string[]
  skippedTasks?: string[]
  // L'historique des échecs demeure, mais seuls les travaux encore absents bloquent la clôture.
  travauxNonLivres: Set<string>
}

function preparerScout(orch: Orchestrator, { task, runId }: Demande, push: Pousser): GardeForme {
  /**
   * LES PISTES DEJA PROPOSEES sur ce depot (`scout-memoire.ts`), lues UNE fois, avant tout scout du
   * run : une reparation du scout ne doit pas se voir interdire sa propre liste. Une memoire
   * illisible ne bloque pas le run, mais se DIT dans la trace.
   */
  let blocPistesConnues = ''
  let facteursChoix: FacteursChoix = {}
  try {
    // D'abord les CHOIX : une demande de sélection dit quelles pistes du scout précédent ont été
    // prises et lesquelles laissées (piste 7) ; le bilan suit, dans la même consigne.
    orch.deps.memoireScout?.choisir?.(orch.deps.executionWorkspace, task, runId)
    blocPistesConnues = blocPistesDejaConnues(
      orch.deps.memoireScout?.connues(orch.deps.executionWorkspace, runId, task) ?? [],
      orch.deps.memoireScout?.bilan?.(orch.deps.executionWorkspace) ?? ''
    )
    facteursChoix = orch.deps.memoireScout?.facteurs?.(orch.deps.executionWorkspace) ?? {}
  } catch (erreur) {
    push({
      step: 'gate',
      role: 'gate',
      detail: `mémoire des pistes du scout illisible (${erreur instanceof Error ? erreur.message : String(erreur)}) — le scout part sans elle`
    })
  }
  const consigneDePhase = (phase: NodePhase, withFoundation: boolean): PhasePromptBlock => {
    const consigne = orch.phasePrompt(phase, withFoundation)
    return phase === 'scout' && blocPistesConnues
      ? { ...consigne, text: `${consigne.text}\n\n${blocPistesConnues}` }
      : consigne
  }
  const lireAncrages = lecteurAncrageDepuisDisque(orch.deps.executionWorkspace)
  // « Déjà fait ? » (piste 4) : `git log` tourne DANS le dossier de travail, donc sa
  // lecture rejoint celle des fichiers, que la fin du run attend (EBUSY, voir `lecturesDeFondByRun`).
  // Pas encore revenue quand le scout finit : pas de marque, rien d'autre ne change.
  let dejaFaits: readonly SujetDejaFait[] = []
  const lireDejaFaits = orch.deps.memoireScout?.dejaFaits
  const lectureDejaFaits = lireDejaFaits
    ? Promise.resolve()
        .then(() => lireDejaFaits(orch.deps.executionWorkspace))
        .then(
          (liste) => {
            dejaFaits = liste
          },
          (erreur: unknown) =>
            push({
              step: 'gate',
              role: 'gate',
              detail: `sujets déjà traités illisibles (${erreur instanceof Error ? erreur.message : String(erreur)}) — pas de marque « déjà fait ? »`
            })
        )
    : Promise.resolve()
  orch.lecturesDeFondByRun.set(
    runId,
    Promise.all([lireAncrages.pret, lectureDejaFaits]).then(() => undefined)
  )
  // La note ajustee sur les choix reels passe AVANT le plafond : un aveu reste a 50.
  // fix-ok: le facteur des choix (piste 7) n'atteignait pas la note sans ce branchement :
  // orchestrator.scout-cible.test.ts rend 72 au lieu de 36 quand il manque.
  const garderCibleScout = (phase: NodePhase, texte: string): string =>
    phase === 'scout'
      ? sortieScoutAvecCible(
          marquerDejaFait(
            plafonnerNotesScout(ajusterNotesSurChoix(texte, facteursChoix), lireAncrages),
            dejaFaits
          )
        )
      : texte
  const garderCasLimitesFrame = (phase: NodePhase, texte: string): string =>
    phase === 'frame' ? sortieFrameAvecCasLimites(texte) : texte
  const garderFormeThink = (phase: NodePhase, texte: string): string =>
    phase === 'think' ? sortieThinkAvecForme(texte) : texte
  const verifierForme = (phase: NodePhase, texte: string): string =>
    garderCasLimitesFrame(phase, garderCibleScout(phase, garderFormeThink(phase, texte)))
  return { consigneDePhase, verifierForme }
}

interface Transition {
  dernierVerdict: NodeVerdict
  souhaitModele?: ModelChoice
}

function preparerTrajet(orch: Orchestrator, task: string, push: Pousser): Trajet {
  const transition: Transition = { dernierVerdict: 'green' }
  // Sélection ADAPTATIVE (proportionnalité) : `classifyPhases(task)` prime si fourni — une tâche
  // triviale ne joue pas les 5 phases. Fallback `execPhases` statique (rétrocompat/tests).
  // Un workflow nommé REMPLACE ce pipeline : c'est ici que l'exécution se décide (le calcul du
  // devis, plus haut, en fait sa propre lecture — les deux doivent voir la même liste).
  const execPhases: NodePhase[] = orch.effectivePhases(task)
  const grapheBrut = orch.graphePourTache(task)
  /**
   * Le graphe tel que le MARCHEUR le voit — privé du seul retour `judge --red--> build`.
   *
   * Ce retour-là est déjà joué en aval par la boucle de réparation, qui fait plus que revenir au
   * build : elle le RENOURRIT des raisons du gate. Le laisser aussi au marcheur le jouerait DEUX
   * fois, et doublerait silencieusement le coût que le devis a provisionné.
   */
  const graphePilote: WorkflowGraph | undefined = grapheBrut
    ? sansRetourReparationJuge(grapheBrut)
    : undefined
  const PLAFOND_BIFURCATIONS = 3
  let bifurcations = 0
  /** La phase que la demande NOMME (`/scout`, « scout … »), ou rien. */
  const phaseNommee = routeSkillRequest(task)?.explicitPhase
  const bifurcationHorsGraphe = (
    graphe: WorkflowGraph,
    depuis: string,
    voulu: ModelChoice
  ): boolean => {
    if (!voulu || voulu.kind === 'stop') return false
    const cible = resolveChoice(graphe, voulu)
    if (!cible) return false
    return !graphe.edges.some((edge) => edge.from === depuis && edge.to === cible)
  }
  const suitePhases = function* (): Generator<NodePhase> {
    if (!graphePilote?.nodes?.length) {
      /**
       * SANS GRAPHE, la déviation était MORTE : `transition.souhaitModele` n'était lu que par le marcheur, et
       * une liste plate se déroulait jusqu'au bout quoi qu'il arrive. Une dérive détectée
       * mi-parcours pouvait donc être mesurée, arbitrée, tracée — et ne rien changer à la suite du
       * run. Un mécanisme qui n'agit que dans la moitié des configurations est un décor.
       */
      for (const phase of execPhases) {
        yield phase
        const voulu = transition.souhaitModele
        transition.souhaitModele = undefined // consommé : un souhait ne vaut que pour CETTE transition
        if (!voulu) continue
        if (voulu.kind === 'stop') return
        if (voulu.kind === 'phase' && isPipelinePhase(voulu.phase)) {
          /*
           * UNE PHASE NOMMEE EST UNE COMMANDE ICI AUSSI : `graphePourTache` ecartait deja
           * le graphe pour un `/scout`, mais cette branche suivait encore le `SUITE: frame` du
           * modele, et le scout demande en lecture seule finissait en build dans un autre depot.
           * Seul le retour vers la MEME phase reste permis : c'est par lui qu'un cadrage refuse
           * (`frame-cas-limites.ts`) est refait.
           */
          if (phaseNommee && voulu.phase !== phaseNommee) {
            push({
              step: 'gate',
              role: 'gate',
              detail: `SUITE: ${voulu.phase} ignorée — la phase « ${phaseNommee} » a été nommée par la demande, aucune autre ne s'enchaîne.`
            })
            continue
          }
          if (bifurcations >= PLAFOND_BIFURCATIONS) continue
          bifurcations += 1
          yield voulu.phase
        }
      }
      return
    }
    const rangs = nodeRanks(graphePilote)
    const budget = initialBudget(graphePilote, rangs)
    const parId = new Map(graphePilote.nodes.map((node) => [node.id, node]))
    let courant: string | undefined = graphePilote.entry
    // Garde-fou de dernier ressort : les budgets bornent déjà le run, ce plafond n'existe que pour
    // qu'un graphe corrompu (arête vers un nœud absent, budget incohérent) ne fige pas le process.
    for (let pas = 0; pas < 200 && courant && parId.has(courant); pas++) {
      const node = parId.get(courant)!
      /**
       * Le juge TERMINAL du canevas est le gate final exécuté juste après cette marche. Le jouer
       * ici aussi ferait deux appels identiques (constaté sur le run réel), dont le
       * premier avait en plus le sandbox d'une phase de mutation. Un juge INTERMÉDIAIRE, lui,
       * garde son comportement de routage.
       *
       * La condition était « aucune arête sortante » — et elle ne s'est JAMAIS déclenchée : un
       * profil exprime « sur rouge, retourne au build » PAR une arête sortante, donc aucun des
       * sept profils livrés n'a de juge sans sortie. Le marcheur consommait alors le budget de
       * retour, puis la boucle de réparation relisait le MÊME `maxTraversals` comme s'il était
       * intact : 5 à 7 passages `build` mesurés là où le profil en annonce 2 ou 3, et un devis qui
       * sous-provisionnait d'autant. `estJugeTerminal` porte la définition juste — plus aucune
       * arête qui AVANCE — et la mesure vit dans `workflow-walk.recovery-budget.test.ts`.
       */
      if (estJugeTerminal(graphePilote, courant, rangs)) {
        return
      }
      yield node.phase
      let voulu = transition.souhaitModele
      transition.souhaitModele = undefined // consommé : un souhait ne vaut que pour CETTE transition
      // Une bifurcation HORS graphe se décompte, et au-delà du plafond on l'IGNORE : le graphe
      // reprend la main plutôt que le run continue de payer une déviation qui se répète.
      if (bifurcationHorsGraphe(graphePilote, courant, voulu)) {
        if (bifurcations >= PLAFOND_BIFURCATIONS) voulu = undefined
        else bifurcations += 1
      }
      const suivant = nextNode(
        graphePilote,
        courant,
        transition.dernierVerdict,
        budget,
        rangs,
        voulu
      )
      if (!suivant) return
      courant = suivant.to
    }
  }
  return { transition, grapheBrut, graphePilote, execPhases, suitePhases, phaseNommee }
}

/** Une file par phase. Chaque visite consomme au plus un texte et rétablit son propre verdict. */
export function preparerReprise(
  resumeOutputs: Sorties,
  jugementPlan: JugementPlan,
  transition: Transition
): Reprise {
  const aggregatedEvidence: ExecutionEvidence[] = []
  // SURVIE NIVEAU 3 : on repart de l'acquis persisté (phases déjà terminées avant le kill).
  // Une phase dont le livrable est VIDE n'est PAS un acquis : la sauter perdrait le travail
  // (constaté en réel — un run interrompu avait persisté `frame` avec 0 caractère). On ne reprend
  // donc que les phases porteuses de contenu ; les autres seront rejouées normalement.
  // Un ancien avis ne peut ni valider un lot ni remplacer la relecture du plan entier.
  const usableResume = resumeOutputs.filter(
    (output) => output.text.trim().length > 0 && (!jugementPlan || phaseDuLot(output.phase))
  )
  const phaseOutputs = [...usableResume]
  for (const output of usableResume) {
    aggregatedEvidence.push(...(output.executionEvidence ?? []))
  }
  const acquisRepris = new Map<NodePhase, Sorties>()
  let sessionReprise: SessionDuBuild | undefined
  for (const output of usableResume) {
    const file = acquisRepris.get(output.phase) ?? []
    file.push(output)
    acquisRepris.set(output.phase, file)
  }
  /** Consomme et rend le texte d'une occurrence déjà payée, dans son ordre réel. */
  const takePaidPhase = (phase: NodePhase): string | undefined => {
    const acquis = acquisRepris.get(phase)?.shift()
    if (!acquis) return undefined
    if (phase === 'build') sessionReprise = acquis.session
    transition.dernierVerdict = verdictDePhase(phase, acquis.text)
    return acquis.text
  }
  /** `true` = occurrence déjà payée, donc aucun appel provider à rejouer. */
  const dejaPayee = (phase: NodePhase): boolean => takePaidPhase(phase) !== undefined
  const jugeReprisLitLeTexteFinal = dernierJugeLitLeTexteFinal(usableResume)
  /**
   * Le verdict repris du contrôle final : celui du DERNIER juge enregistré, et seulement s'il a lu le
   * texte final (`dernierJugeLitLeTexteFinal`). Les juges restants sont tous consommés : un verdict
   * intermédiaire ne doit être rejoué ni maintenant ni après la prochaine réparation.
   */
  const verdictReprisDuTexteFinal = (): string | undefined => {
    const repris: string[] = []
    let texte = takePaidPhase('judge')
    while (texte !== undefined) {
      repris.push(texte)
      texte = takePaidPhase('judge')
    }
    return jugeReprisLitLeTexteFinal ? repris.at(-1) : undefined
  }
  return {
    phaseOutputs,
    aggregatedEvidence,
    dejaPayee,
    sessionReprise: () => sessionReprise,
    verdictReprisDuTexteFinal
  }
}

function preparerCommandes(orch: Orchestrator): Commandes {
  /**
   * LES NOTES QUE LE RUN DEPOSE AU BRAIN : chaque `remember` confirme d'un noeud, par
   * outil natif comme par repli texte, passe par CE lanceur. Le compte sort du run
   * (`notesBrainDeposees`) pour que la bulle dise « N notes en revue », pas « aucune leçon ».
   */
  let notesBrainDeposees = 0
  const lanceurQuiCompte = (): LanceurCommandeSkill | undefined => {
    const lanceur = orch.deps.skillCommands?.()
    return lanceur && lanceurQuiCompteLesNotes(lanceur, () => (notesBrainDeposees += 1))
  }
  return { lanceurQuiCompte, notesDeposees: () => notesBrainDeposees }
}

/** Ce qui se garde sur disque : le reste des options se recalcule à la reprise (`restaurerLaSession`). */
const aGarder = ({
  id,
  provider,
  model,
  options: { reasoningEffort }
}: NonNullable<EtatExecution['sessionDuBuild']>): SessionDuBuild => ({
  id,
  provider,
  ...(model ? { model } : {}),
  ...(reasoningEffort ? { reasoningEffort } : {})
})

/** Un build repris du disque rend aussi la session de son agent, prête à régler un conflit. */
function restaurerLaSession(p: Parcours): void {
  const { orch, task, workCwd, runId, signal, registry, etat } = p
  const gardee = p.sessionReprise()
  if (!gardee || !registry.honoursSessionResume(gardee.provider)) {
    etat.sessionDuBuild = undefined
    return
  }
  const { id, provider, model, reasoningEffort } = gardee
  const { parts, systemBlocks } = consignesEtape(p, 'build', false)
  etat.sessionDuBuild = {
    id,
    provider,
    ...(model ? { model } : {}),
    options: {
      system: parts.map((part) => part.text).join(''),
      systemBlocks,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      execution: orch.executionOptions(
        workCwd,
        sandboxForPhase(task, 'build'),
        runId,
        'build',
        provider,
        false,
        model
      ),
      signal
    }
  }
}

function creerEnregistrement(
  orch: Orchestrator,
  demande: Demande,
  push: Pousser,
  phaseOutputs: Sorties,
  transition: Transition,
  etat: EtatExecution
): EnregistrerPhase {
  const { task, workCwd, runId, conversationId, turnId, bindingOverride, runtimeSnapshot } = demande
  /** Enregistre une phase terminée ET notifie l'appelant pour qu'il persiste l'acquis. */
  const recordPhase = (
    phase: NodePhase,
    texte: string,
    executionEvidence: ExecutionEvidence[] = [],
    /** `true` quand la ligne `SUITE:` finale vient de l'arbitre de dérive, pas du modèle. */
    suiteDeLArbitre = false
  ): void => {
    transition.dernierVerdict = verdictDePhase(phase, texte)
    // Le souhait du modèle pour la suite, s'il s'est prononcé. Il PRIME sur le graphe : un workflow
    // est un outil, et l'agent qui vient de travailler sait mieux que le plan si l'étape prévue a
    // encore un sens. Silence = le graphe décide, ce qui reste le cas courant.
    const souhaitModele = readModelChoice(texte)
    transition.souhaitModele = souhaitModele
    // SAUF `think` : il redige un briefing, il ne choisit pas la suite. L'invitation « LE WORKFLOW
    // EST UN OUTIL » lui est donnee comme a tout noeud, et un `SUITE: fin` de sa part a coupe
    // un fil avant 2 etapes sur 3. Ignore ICI, le seul point par lequel passent tous les chemins.
    // fix-ok: l'arbitre de derive ecrit sa decision par la MEME ligne `SUITE:` (bloc « [dérive] »),
    // son arret apres `think` etait donc ignore aussi — orchestrator.greedy.test.ts rouge (2/2) avant.
    if (phase === 'think' && souhaitModele && !suiteDeLArbitre) {
      const ecrit =
        souhaitModele.kind === 'stop'
          ? 'fin'
          : souhaitModele.kind === 'phase'
            ? souhaitModele.phase
            : souhaitModele.id
      push({
        step: 'gate',
        role: 'gate',
        detail: `SUITE: ${ecrit} ignorée — le briefing \`think\` ne choisit pas la suite du run.`
      })
      transition.souhaitModele = undefined
    }
    // Les pistes de CE scout rejoignent la memoire des suivants (`scout-memoire.ts`). Une ecriture
    // ratee ne casse pas le run, mais se dit : un scout suivant refera alors ce travail.
    if (phase === 'scout' && orch.deps.memoireScout) {
      try {
        orch.deps.memoireScout.noter(orch.deps.executionWorkspace, texte, runId)
      } catch (erreur) {
        push({
          step: 'gate',
          role: 'gate',
          detail: `pistes du scout non mémorisées (${erreur instanceof Error ? erreur.message : String(erreur)})`
        })
      }
    }
    const alreadyAttributed = new Set(
      phaseOutputs.flatMap((output) => (output.agentToken ? [output.agentToken] : []))
    )
    const attributableAgents = orch
      .agentsOf(runId)
      .filter(
        (agent) =>
          agent.phase === phase &&
          agent.fanOut === false &&
          agent.active === false &&
          !alreadyAttributed.has(agent.token)
      )
    const agentToken = attributableAgents.length === 1 ? attributableAgents[0].token : undefined
    // Le commit du code que `think` vient de lire : une reprise ne réutilise son briefing que si
    // les fichiers qu'il cite n'ont pas changé depuis (`think-briefing.ts`, `sansThinkPerime`).
    // Une phase reprise ne repasse pas ici (`dejaPayee`) : elle garde le commit de SON briefing.
    const codeSha = phase === 'think' ? shaHeadSurDisque(workCwd) : ''
    const session = phase === 'build' ? etat.sessionDuBuild : undefined
    phaseOutputs.push({
      phase,
      text: texte,
      ...(agentToken ? { agentToken } : {}),
      ...(session ? { session: aGarder(session) } : {}),
      ...(codeSha ? { codeSha } : {}),
      ...(executionEvidence.length > 0 ? { executionEvidence: [...executionEvidence] } : {})
    })
    try {
      orch.deps.onPhaseCompleted?.({
        runId,
        task,
        conversationId,
        turnId,
        bindingOverride,
        runtimeSnapshot,
        phaseOutputs: [...phaseOutputs],
        executionQuote: orch.deps.currentExecutionQuote?.(),
        usage: orch.deps.currentExecutionUsage?.(),
        agents: orch.agentsOf(runId)
      })
    } catch {
      /* best-effort : une panne de persistance ne casse jamais le run en cours */
    }
  }
  return recordPhase
}

async function consulterBrain(
  orch: Orchestrator,
  { task, onBrainRetrieved }: Demande
): Promise<LectureBrain> {
  // RAG Brain : 1×/run, on récupère du cerveau la LISTE des notes pertinentes pour la
  // tâche (titre, chemin, taille) et on l'injecte en tête de contexte. Plus d'extraits coupés à
  // 2 000 caractères (2026-09-27) : chaque sous-agent ouvre EN ENTIER les notes qu'il juge
  // nécessaires. Dégrade à '' si le serveur est absent.
  const brainCorpus = brainCorpusForWorkspace(orch.deps.executionWorkspace)
  /*
   * BRAIN PERSO (2026-10-28, demande utilisateur : « étends le Brain perso au contexte
   * des travaux lancés en arrière-plan »). Interrogé EN MÊME TEMPS que celui de l'équipe : le run
   * n'attend pas plus longtemps. Aucun filtre de dépôt (ses notes ne sont rangées par aucun
   * projet), mêmes règles sinon : sources signées seules, jamais `inbox/`. Ses chemins arrivent
   * préfixés `perso:`, ce que le `brain_read` des phases reconnaît pour ouvrir le bon Brain.
   */
  let envPerso: NodeJS.ProcessEnv | undefined
  try {
    envPerso = orch.deps.brainPerso?.()
  } catch {
    // Réglage perso illisible : le run part avec le seul Brain d'équipe.
    envPerso = undefined
  }
  const brainPersoEnCours = envPerso
    ? (orch.deps.retrieveBrain ?? retrieveBrainContext)(task, {
        env: envPerso,
        mode: 'candidates'
      }).catch(() => undefined)
    : undefined
  const brain =
    brainCorpus?.length === 0
      ? { context: '', status: 'empty' as const }
      : await (orch.deps.retrieveBrain ?? retrieveBrainContext)(task, {
          corpus: brainCorpus,
          mode: 'candidates'
        })
  const brainPerso = await brainPersoEnCours
  if (brainPerso?.status === 'unavailable' && brainPerso.unavailableReason === 'network') {
    try {
      orch.deps.persoInjoignable?.()
    } catch {
      // Relancer le serveur perso est un confort : jamais une cause d'échec du run.
    }
  }
  const brainRetrievedAt = new Date().toISOString()
  const scopedBrain = scopeBrainRetrieval(brain, brainCorpus)
  const persoScoped = brainPerso ? scopeBrainRetrieval(brainPerso, undefined) : undefined
  const listePerso = persoScoped?.status === 'found' ? persoScoped.context.trim() : ''
  const brainContext = listePerso
    ? fusionnerListesBrain(scopedBrain.context, listePerso)
    : scopedBrain.context
  /**
   * NOTIFIÉ ICI, à l'endroit où l'appel a EU LIEU — et non trente lignes plus bas comme avant.
   *
   * Tant qu'il n'y avait qu'un appel Brain par run, la position de cette notification n'avait
   * aucune importance. Depuis que l'empreinte du dépôt se déclare elle aussi, elle en a une : la
   * différer faisait sortir les deux appels dans l'ordre INVERSE de leur exécution, et une
   * chronologie qui inverse deux évènements ne vaut pas mieux que celle qui en oublie un.
   */
  const brainQuery = scopedBrain.navigation?.query || task
  try {
    onBrainRetrieved?.({
      timestamp: brainRetrievedAt,
      // Le canal transporte DEUX appels par run : chacun se nomme, plutot que de laisser le
      // premier se reconnaitre a sa seule position dans la liste.
      kind: 'automatic',
      query: brainQuery,
      found: brainContext.length > 0,
      // Le statut est celui de l'équipe, sauf quand des notes perso ont été servies.
      status: listePerso ? 'found' : scopedBrain.status,
      injectedChars: brainContext.length,
      navigation: scopedBrain.navigation
    })
  } catch {
    // L'observabilité Brain ne doit jamais faire échouer le run.
  }
  const consigneBrainPour = (brainRead: boolean): string =>
    consigneCandidatesBrain(
      scopedBrain.navigation?.root,
      listePerso
        ? { racine: persoScoped?.navigation?.root ?? envPerso?.AUTOWIN_BRAIN_ROOT }
        : undefined,
      { brainRead }
    )
  return {
    brainContext,
    brainQuery,
    brainRetrievedAt,
    navigation: scopedBrain.navigation,
    consigneBrainPour
  }
}

function preparerContexte(
  orch: Orchestrator,
  { task, conversationId, collectedContext }: Demande,
  { brainContext, consigneBrainPour }: LectureBrain,
  lanceurQuiCompte: () => LanceurCommandeSkill | undefined,
  usableResume: Sorties
): Contexte {
  const memoryEcho = sessionMemoryBlock(
    rememberedFacts(conversationId, orch.deps.executionWorkspace),
    ECHO_MAX_BLOCK_CHARS,
    evictedCount(conversationId, orch.deps.executionWorkspace)
  )
  let causalMemory = ''
  if (conversationId && orch.deps.causalMemoryFor) {
    try {
      causalMemory = orch.deps.causalMemoryFor(conversationId).slice(0, 3_000)
    } catch {
      // Une vue dérivée de la mémoire ne doit jamais empêcher le run courant.
    }
  }
  // #1 carte du code (repo-map) RÉFUTÉE par mesure A/B (2026-07-22) : injecter un rapport de graphe (28k) à
  // chaque phase coûtait +206k tokens (ON 573k vs OFF 367k) SANS réduire la lecture agentique du
  // sous-agent → contre-productif (piège du soft-steer saturé). Levier retiré. Cf. harnais
  // scripts/measure-orchestration-tokens.mjs pour re-mesurer une éventuelle version micro.
  const taskBody = taskForPipelineContext(task)
  const taskContext = `TÂCHE: ${taskBody}`
  const phaseContextNames = new Map<string, string>()
  const contexteNomme = (name: string, text: string): string => {
    phaseContextNames.set(text, name)
    return text
  }
  const phaseContext: string[] = [
    ...(memoryEcho ? [contexteNomme('memoryEcho', memoryEcho)] : []),
    ...(causalMemory ? [contexteNomme('causalMemory', causalMemory)] : []),
    ...(brainContext
      ? [
          contexteNomme('brainContext', brainContext),
          contexteNomme('brainPriorite', consigneBrainPour(false))
        ]
      : []),
    contexteNomme('tache', taskContext),
    ...(collectedContext ? [contexteNomme('collectedContext', sansRecopieDeLaTache(collectedContext, task))] : [])
  ]
  /**
   * Une demande de mutation reste le BUT du workflow, pas la mission immédiate des phases amont.
   *
   * Le dire seulement dans le system prompt ne suffisait pas en réel : le message user
   * `TÂCHE: ajoute ...` dominait et scout/frame tentaient le patch avant d'afficher un faux
   * « bloqué — Edit absent ». On rend donc la hiérarchie explicite au même niveau que le besoin.
   */
  const analysisMission = (phase: NodePhase): string => {
    if (phase !== 'scout' && phase !== 'frame' && phase !== 'terrain') return ''
    return [
      `MISSION ACTIVE — ${phase.toUpperCase()} UNIQUEMENT : produis le livrable textuel de cette phase en lecture seule.`,
      `Le BESOIN GLOBAL ci-dessous décrit le résultat final du workflow ; ses verbes de mutation sont réservés à BUILD. N'essaie pas d'écrire ni de préparer un patch, et ne signale pas le fait de ne rien écrire comme un blocage : tu as Edit/Write, ta phase ne s'en sert pas (conv-1582).`
    ].join(' ')
  }
  // La liste nommée et le message envoyé sont issus des mêmes entrées.
  const contextEntriesForPhase = (phase: NodePhase): Array<{ name: string; text: string }> => {
    const mission = analysisMission(phase)
    // Un nœud skill a `brain_read` dès qu'un lanceur lui est servi : l'outil natif et la boucle texte
    // partagent ce lanceur (`lanceurDuNoeud`, `lanceurOutils`). Une phase du pipeline n'en a jamais.
    const brainRead = !isPipelinePhase(phase) && lanceurQuiCompte() !== undefined
    const entries = phaseContext.map((entry) => {
      const name = phaseContextNames.get(entry) ?? 'non nommé'
      if (mission && entry === taskContext) {
        return { name, text: `BESOIN GLOBAL (contexte, pas une action immédiate) : ${taskBody}` }
      }
      return { name, text: name === 'brainPriorite' ? consigneBrainPour(brainRead) : entry }
    })
    return mission ? [{ name: 'missionAnalyse', text: mission }, ...entries] : entries
  }

  const pousserContexte = (name: string, text: string): void => {
    phaseContext.push(contexteNomme(name, text))
  }
  // Réinjecte l'acquis d'un run repris pour que la phase suivante l'ait dans son contexte.
  for (const output of usableResume) {
    pousserContexte(
      `acquisPhase:${output.phase}`,
      `[phase ${output.phase}] ${porterVersPhaseSuivante(output.text)}`
    )
  }
  const absorberLesDirectives = (): void => {
    if (!conversationId) return
    const directives = orch.deps.drainDirectives?.(conversationId) ?? []
    for (const directive of directives) {
      pousserContexte(
        'directiveUtilisateur',
        `DIRECTIVE UTILISATEUR ARRIVEE PENDANT LE RUN — PRIORITAIRE, elle CORRIGE le cadre : ${directive}`
      )
    }
  }
  return {
    phaseContext,
    pousserContexte,
    absorberLesDirectives,
    analysisMission,
    contextEntriesForPhase
  }
}

async function executerParcours(p: Parcours): Promise<void> {
  const { suitePhases, jugementPlan, etat, signal } = p
  let relectureFaite = false
  for (const phase of suitePhases()) {
    if (jugementPlan === 'lot' && !phaseDuLot(phase)) continue
    const avant = etat.phasesJouees
    await executePipelinePhase(p, phase)
    signal?.throwIfAborted()
    if (phase === 'frame' && !relectureFaite) {
      relectureFaite = await relireLeCadrage(p, etat.phasesJouees > avant)
    }
  }
}

async function executePipelinePhase(p: Parcours, phase: NodePhase): Promise<void> {
  const {
    orch,
    signal,
    etat,
    dejaPayee,
    absorberLesDirectives,
    aggregatedEvidence,
    greedyPlan,
    bindingOverride,
    task,
    runtimeSnapshot
  } = p
  signal?.throwIfAborted()
  // SURVIE NIVEAU 3 : phase déjà terminée avant l'interruption → on ne la refait pas. Compté par
  // occurrence : une visite ULTÉRIEURE du même nœud, via une arête de retour, doit bien s'exécuter.
  if (dejaPayee(phase)) {
    if (phase === 'build') restaurerLaSession(p)
    return
  }
  etat.phasesJouees += 1
  // Un build en parallèle ne laisse aucune session à questionner : jamais celle d'un build d'avant.
  if (phase === 'build') etat.sessionDuBuild = undefined
  absorberLesDirectives()
  const evidenceStart = aggregatedEvidence.length
  if (phase === 'build' && greedyPlan && greedyPlan.length >= 2) {
    await executerSousTaches(p, greedyPlan, evidenceStart)
    return
  }
  const membresDeLaPhase = bindingOverride
    ? []
    : orch.resolvePhaseFanOut(phase, task, runtimeSnapshot)
  /**
   * Une brique SKILL réglée sur UN agent — le modèle choisi dans le canevas d'Agent Studio — n'est
   * pas un panel. Le chemin panel ne sert ni les outils natifs ni la boucle d'outils d'un nœud
   * skill : choisir un modèle sur `think` lui retirait donc brain_query et remember sans un mot.
   * Elle joue le chemin simple, sur le binding de son agent.
   */
  const agentPropreDuNoeudSkill =
    !isPipelinePhase(phase) && membresDeLaPhase.length === 1 ? membresDeLaPhase[0] : undefined
  const fanMembers = agentPropreDuNoeudSkill ? [] : membresDeLaPhase
  if (fanMembers.length) {
    await executerGroupe(p, phase, fanMembers, evidenceStart)
    return
  }
  await executerEtapeSimple(p, phase, agentPropreDuNoeudSkill, evidenceStart)
}

// L'acquis transmis et celui qui sera rejoué doivent porter les mêmes contrôles de forme.
function enregistrerAcquis(
  p: Parcours,
  phase: NodePhase,
  evidenceStart: number,
  texte: string,
  arbitrage?: { suiteArbitree: boolean; extrait?: string }
): string {
  const { verifierForme, aggregatedEvidence, recordPhase, pousserContexte } = p
  const sortie = verifierForme(phase, texte)
  recordPhase(phase, sortie, aggregatedEvidence.slice(evidenceStart), arbitrage?.suiteArbitree)
  const carried = porterVersPhaseSuivante(sortie)
  pousserContexte(
    arbitrage ? `deriveArbitrage:${phase}` : `acquisPhase:${phase}`,
    `[phase ${phase}] ${carried}` +
      (arbitrage?.extrait ? `\nExtrait fautif : ${arbitrage.extrait}` : '')
  )
  return sortie
}

async function executerSousTaches(
  p: Parcours,
  greedyPlan: GreedyTaskNode[],
  evidenceStart: number
): Promise<void> {
  const {
    orch,
    task,
    workCwd,
    runId,
    phaseContext,
    push,
    onPhase,
    onDelta,
    signal,
    bindingOverride,
    runtimeSnapshot,
    aggregatedEvidence,
    etat
  } = p
  const { travauxNonLivres } = etat
  const phase = 'build'
  const greedy = await orch.runGreedyBuildPhase(
    task,
    greedyPlan,
    workCwd,
    runId,
    phaseContext.join('\n\n'),
    true,
    phase,
    push,
    onPhase,
    onDelta,
    signal,
    bindingOverride,
    runtimeSnapshot
  )
  aggregatedEvidence.push(...greedy.evidence)
  etat.debutPreuvesOrdonnees = aggregatedEvidence.length // sous-tâches parallèles : ordre inconnu
  etat.lastExecText = greedy.aggregate
  enregistrerAcquis(p, phase, evidenceStart, greedy.aggregate)
  // Plusieurs phases peuvent réutiliser le même DAG. Une phase suivante réussie ne doit pas
  // effacer les échecs/skips déjà observés (sinon un Terrain rouge disparaît après Build).
  etat.failedTasks = [...new Set([...(etat.failedTasks ?? []), ...greedy.failed])]
  etat.skippedTasks = [...new Set([...(etat.skippedTasks ?? []), ...greedy.skipped])]
  // Reussi CETTE passe = present au plan, ni en echec ni saute. Une sous-tache reparee sort donc
  // du registre, et le gate peut rendre la main.
  const enAttenteCettePasse = new Set([...greedy.failed, ...greedy.skipped])
  for (const noeud of greedyPlan) {
    if (enAttenteCettePasse.has(noeud.id)) travauxNonLivres.add(noeud.id)
    else travauxNonLivres.delete(noeud.id)
  }
  etat.prevSessionId = undefined
}

interface SortieMembre {
  member: RoleBinding
  text: string
  ok: boolean
  cause?: string
  session?: { id: string; options: SendOptions }
}

interface Groupe {
  phase: NodePhase
  fanMembers: RoleBinding[]
  fanContextBlocks: SystemBlock[]
  fanMessages: Message[]
  fanSystemBlocks: SystemBlock[]
  fanSystem: string
  sandbox: ReturnType<typeof sandboxForPhase>
}

function preparerGroupe(p: Parcours, phase: NodePhase, fanMembers: RoleBinding[]): Groupe {
  // Un groupe repart toujours du contexte complet, même après une étape en session.
  const { phaseMessages, userBlocks } = messagesEtape(p, phase, false)
  const { parts, systemBlocks } = consignesEtape(p, phase, false)
  return {
    phase,
    fanMembers,
    fanContextBlocks: userBlocks,
    fanMessages: phaseMessages,
    fanSystemBlocks: systemBlocks,
    fanSystem: parts.map((bloc) => bloc.text).join(''),
    sandbox: sandboxForPhase(p.task, phase)
  }
}

interface RequeteMembre {
  opts: SendOptions
  startedAt: number
  execution: NonNullable<OrchestrationStep['execution']>
  prompt: () => PromptEnvelope
}

function preparerMembre(
  p: Parcours,
  groupe: Groupe,
  member: RoleBinding,
  rang: number
): RequeteMembre {
  const { orch, workCwd, runId, signal, registry, onPhase } = p
  const { phase, fanMembers, fanContextBlocks, fanMessages, fanSystemBlocks, fanSystem, sandbox } =
    groupe
  // L'identité prend la persona quand il y en a une, sinon le modèle. Le rang n'est ajouté
  // QUE s'il lève une ambiguïté réelle : trois membres sur le même modèle portaient
  // jusqu'ici le MÊME agentId et se télescopaient dans le suivi comme dans l'UI ; deux
  // modèles distincts, eux, n'ont jamais eu besoin d'un suffixe.
  const signatureMembre = member.persona ?? member.model ?? member.provider
  const homonymes = fanMembers.filter(
    (autre) => (autre.persona ?? autre.model ?? autre.provider) === signatureMembre
  ).length
  const identite =
    homonymes > 1 ? `${phase}:${signatureMembre}:${rang + 1}` : `${phase}:${signatureMembre}`
  const execution = {
    phase,
    agentId: identite,
    taskId: identite,
    groupId: `${phase}:fanout`,
    dependencyIds: [] as string[],
    attemptId: randomUUID()
  }
  // La persona s'ajoute AU PROMPT de ce membre-là. Un prompt commun à tous rendrait le
  // fan-out inutile : N fois le même avis, pour N fois le prix.
  const personaBloc = personaInstruction(member.persona)
  const membreSystemBlocks = personaBloc
    ? [...fanSystemBlocks, { name: 'persona', chars: personaBloc.length }]
    : fanSystemBlocks
  // LE PROMPT DU MEMBRE (2026-10-13) : ce chemin n'annonçait AUCUNE enveloppe, ni au départ
  // ni à la fin. Un membre en éventail (`frame:probleme`…) n'écrivait donc jamais son prompt
  // dans la trace : sa fiche du graphe ne montrait que son retour.
  // Même construction que les autres chemins : décrite avant l'appel, précisée par
  // `observePrompt` quand le fournisseur la voit partir.
  let enveloppeMembre: PromptEnvelope
  const opts: SendOptions = {
    system: fanSystem + personaBloc,
    systemBlocks: membreSystemBlocks,
    contextBlocks: fanContextBlocks,
    model: member.model,
    reasoningEffort: member.reasoningEffort,
    execution: orch.executionOptions(
      workCwd,
      sandbox,
      runId,
      phase,
      member.provider,
      fanMembers.length > 1,
      member.model
    ),
    signal,
    observePrompt: (observed) => {
      observed.systemBlocks = membreSystemBlocks
      observed.contextBlocks = fanContextBlocks
      enveloppeMembre = observed
    }
  }
  enveloppeMembre = registry.describePrompt(member.provider, fanMessages, opts, member.model)
  enveloppeMembre.systemBlocks = membreSystemBlocks
  enveloppeMembre.contextBlocks = fanContextBlocks
  const startedAt = performance.now()
  onPhase?.({
    step: 'exec',
    provider: member.provider,
    role: 'subagent',
    model: member.model,
    reasoningEffort: member.reasoningEffort,
    phase,
    prompt: enveloppeMembre,
    execution
  })
  return { opts, startedAt, execution, prompt: () => enveloppeMembre }
}

async function executerMembre(
  p: Parcours,
  groupe: Groupe,
  member: RoleBinding,
  rang: number
): Promise<SortieMembre> {
  const { registry, onDelta, cost, push, aggregatedEvidence, signal } = p
  const { phase, fanMembers, fanMessages } = groupe
  const { opts, startedAt, execution, prompt } = preparerMembre(p, groupe, member, rang)
  const supervision = createMidPhaseSupervision({
    forward: (delta) => onDelta?.('exec', delta)
  })
  try {
    signal?.throwIfAborted()
    const res = await registry.send(member.provider, fanMessages, opts, (c) => {
      supervision.onDelta(c.delta)
      if (c.reasoning) onDelta?.('exec', '', undefined, c.reasoning)
      // LE BATTEMENT D'OUTIL, comme sur le chemin du binding du rôle. Ce chemin
      // le jetait : une étape à modèle attitré — build sur le poste de l'utilisateur —
      // restait 46 à 53 min sans une ligne d'activité au fil (conv-1069/1070/1077,
      // mesuré). Plusieurs membres battent en parallèle sur la MÊME ligne :
      // chacun la signe de son modèle, sinon on ne sait plus qui fait quoi.
      if (c.status) {
        onDelta?.(
          'exec',
          '',
          fanMembers.length > 1 ? `${member.model ?? member.provider} · ${c.status}` : c.status
        )
      }
    })
    const derive = supervision.trip()
    if (derive) {
      onDelta?.(
        'exec',
        `\n[dérive] membre ${member.model ?? member.provider} : ${derive.detail} — signalé, rien n'a été interrompu\n`
      )
    }
    imputerCout(cost, res, 'subagent', member.provider, res.model ?? member.model)
    push({
      step: 'exec',
      provider: res.provider ?? member.provider,
      role: 'subagent',
      model: res.model ?? member.model,
      text: res.text,
      thinking: res.thinking,
      tokens: res.usage ? res.usage.inputTokens + res.usage.outputTokens : undefined,
      costUsd: res.usage?.costUsd,
      usage: res.usage,
      prompt: prompt(),
      status: 'completed',
      durationMs: performance.now() - startedAt,
      evidence: res.executionEvidence,
      artifacts: res.artifacts,
      detail: `phase ${phase} · modèle ${member.model ?? member.provider}`,
      execution
    })
    aggregatedEvidence.push(...(res.executionEvidence ?? []))
    const { observePrompt: _observeMembre, ...optionsDuMembre } = opts
    return {
      member,
      text: res.text,
      ok: true as const,
      cause: undefined,
      session:
        res.sessionId && !aChangeDeFournisseur(registry, member.provider, res)
          ? { id: res.sessionId, options: optionsDuMembre }
          : undefined
    }
  } catch (error) {
    push({
      step: 'exec',
      provider: member.provider,
      role: 'subagent',
      model: member.model,
      text: '',
      status: 'failed',
      evidence: evidenceDeLErreur(error),
      error: error instanceof Error ? error.message : String(error),
      durationMs: performance.now() - startedAt,
      detail: `phase ${phase} · modèle ${member.model ?? member.provider}`,
      execution
    })
    return {
      member,
      text: '',
      ok: false as const,
      // La cause est CONSERVEE : c'est elle qui manquait a l'utilisateur (2026-07-29).
      cause: error instanceof Error ? error.message : String(error),
      session: undefined
    }
  } finally {
    supervision.dispose()
  }
}

async function executerGroupe(
  p: Parcours,
  phase: NodePhase,
  fanMembers: RoleBinding[],
  evidenceStart: number
): Promise<void> {
  const { etat, onDelta, aggregatedEvidence, push, registry, signal } = p
  const groupe = preparerGroupe(p, phase, fanMembers)
  const runMember = (member: RoleBinding, rang: number): Promise<SortieMembre> =>
    executerMembre(p, groupe, member, rang)
  const memberOutputs = await Promise.all(fanMembers.map(runMember))
  // Membres parallèles dans la même copie : l'ordre de leurs preuves n'est pas celui de leurs actes.
  if (fanMembers.length > 1) etat.debutPreuvesOrdonnees = aggregatedEvidence.length
  // SYNTHÈSE par l'orchestrateur (le rôle le + capable) : union dédupliquée, PAS de re-décision.
  // Un modèle en échec (ok=false / texte vide) ne pollue pas la synthèse (filtré).
  signal?.throwIfAborted()
  let good = memberOutputs.filter((o) => o.ok && o.text.trim())
  if (good.length === 0) {
    // fix-ok: tour 4dfe2821 — refus « safeguards flagged » du seul membre claude-opus-5, fan-out sans repli -> tour rouge
    // REPLI APRÈS REFUS (tour 4dfe2821-f6da-4cd9-8cb8-7afba10d3df4) : le seul membre
    // build a été refusé par le filtre de sécurité du modèle et le tour a fini rouge sans rien
    // tenter. Relancer le MÊME modèle échoue pareil : on rejoue UNE fois sur le modèle voisin.
    const refuse = memberOutputs.find(
      (o) => !o.ok && classifyProviderFailure(o.cause ?? '') === 'refused'
    )
    const repli = refuse ? modeleDeRepliApresRefus(refuse.member.model) : undefined
    if (refuse && repli && !fanMembers.some((m) => m.model === repli)) {
      onDelta?.(
        'exec',
        `\n[repli] ${refuse.member.model} a refusé le message — nouvel essai sur ${repli}\n`
      )
      const rescue = await runMember({ ...refuse.member, model: repli }, fanMembers.length)
      memberOutputs.push(rescue)
      good = [rescue].filter((o) => o.ok && o.text.trim())
    }
  }
  if (good.length === 0) {
    // Tous les modèles du fan-out ont échoué → échec de phase EXPLICITE (jamais une synthèse
    // fantôme sur du vide qui se propagerait comme un résultat valide). Aligne le comportement
    // sur le chemin mono-modèle (une exec en échec propage l'erreur).
    // Les causes etaient DEJA connues ici et etaient jetees en remontant : « aucun modele n'a
    // produit de sortie » ne disait pas que le role etait binde sur un provider non connecte.
    const causes = memberOutputs
      .filter((o) => !o.ok)
      .map((o) => ({
        provider: o.member.provider,
        ...(o.member.model ? { model: o.member.model } : {}),
        message: o.cause ?? 'échec sans message'
      }))
    const explained = describeFanoutFailure(phase, 'subagent', causes)
    push({
      step: 'exec',
      role: 'subagent',
      text: '',
      status: 'failed',
      error: explained,
      detail: `phase ${phase} : les ${fanMembers.length} modèles du fan-out ont échoué`,
      durationMs: 0
    })
    throw new Error(explained)
  }
  if (good.length === 1) {
    etat.prevSessionId = undefined
    /*
     * fix-ok: (run-ec2036c0932d-1) — 7 refus « sans cause » sur 7 partis en
     * réparation complète : « aucune session du build à reprendre ». Le profil « feature »
     * pose un agent composé (`persona: minimal`) sur build : les 18 builds sont passés ici
     * (bloc `persona` dans prompt-observability/conv-1146.jsonl), et ce chemin ne gardait pas
     * la session. Un membre UNIQUE est le build lui-même ; plusieurs membres n'en ont aucune.
     */
    const sessionSolo = good[0].session
    if (
      phase === 'build' &&
      fanMembers.length === 1 &&
      sessionSolo &&
      registry.honoursSessionResume(good[0].member.provider)
    ) {
      etat.sessionDuBuild = {
        id: sessionSolo.id,
        provider: good[0].member.provider,
        options: sessionSolo.options,
        ...(good[0].member.model ? { model: good[0].member.model } : {})
      }
    }
    // Après la session : l'étape enregistrée la garde pour une reprise.
    etat.lastExecText = enregistrerAcquis(p, phase, evidenceStart, good[0].text)
    return
  }
  const synth = await synthetiserGroupe(p, phase, good)
  etat.lastExecText = synth.text

  enregistrerAcquis(p, phase, evidenceStart, synth.text)
  etat.prevSessionId = undefined // fan-out : pas de session linéaire à chaîner
}

async function synthetiserGroupe(
  p: Parcours,
  phase: NodePhase,
  good: SortieMembre[]
): Promise<SendResult> {
  const {
    orch,
    bindingOverride,
    runtimeSnapshot,
    roles,
    projectContext,
    workCwd,
    runId,
    signal,
    registry,
    onPhase,
    onDelta,
    cost,
    push
  } = p
  const orchBinding =
    bindingOverride ?? runtimeSnapshot?.roles.orchestrator ?? roles.getBinding('orchestrator')
  const labelled = good
    .map(
      (o, i) =>
        `### Proposition ${i + 1} (modèle ${o.member.model ?? o.member.provider})\n${o.text}`
    )
    .join('\n\n')
  const synthParts = [
    { name: 'constitution', text: CONSTITUTION },
    { name: 'style', text: STYLE_TON },
    { name: 'projectContext', text: projectContext }
  ]
  let synthEnvelopePhase: PromptEnvelope | undefined
  const synthPhaseBlocks = synthParts
    .filter((p) => p.text)
    .map((p) => ({ name: p.name, chars: p.text.length }))
  const synthOptions: SendOptions = {
    observePrompt: (observed) => {
      observed.systemBlocks = synthPhaseBlocks
      synthEnvelopePhase = observed
    },
    system: synthParts.map((p) => p.text).join(''),
    systemBlocks: synthPhaseBlocks,
    model: orchBinding.model,
    reasoningEffort: orchBinding.reasoningEffort,
    execution: orch.executionOptions(
      workCwd,
      'read-only',
      runId,
      phase,
      orchBinding.provider,
      false,
      orchBinding.model
    ),
    signal
  }
  const synthMessages = [
    {
      role: 'user' as const,
      // Un panel scout se fusionne selon le contrat du scout (`consigneFusionScout`).
      content:
        phase === 'scout'
          ? consigneFusionScout(good.length, labelled)
          : `Phase « ${phase} » exécutée par ${good.length} modèle(s) indépendant(s). Fusionne leurs sorties en UNE seule : ` +
            `UNION DÉDUPLIQUÉE — conserve tous les angles/idées/questions distincts, supprime uniquement les redites. ` +
            `NE hiérarchise pas, NE tranche pas au-delà du regroupement (agréger ≠ re-décider).\n\n${labelled}`
    }
  ]
  const synthStartedAt = performance.now()
  const synthExecution = {
    phase,
    agentId: `${phase}:synthesis`,
    taskId: `${phase}:synthesis`,
    groupId: `${phase}:synthesis`,
    dependencyIds: good.map(({ member }) => `${phase}:${member.model ?? member.provider}`),
    attemptId: randomUUID()
  }
  synthEnvelopePhase = registry.describePrompt(
    orchBinding.provider,
    synthMessages,
    synthOptions,
    orchBinding.model
  )
  synthEnvelopePhase.systemBlocks = synthPhaseBlocks
  onPhase?.({
    step: 'exec',
    provider: orchBinding.provider,
    role: 'orchestrator',
    model: orchBinding.model,
    reasoningEffort: orchBinding.reasoningEffort,
    phase,
    // Fusion multi-modeles d'une phase : elle n'annoncait aucune enveloppe, le deplie
    // « prompt envoye » restait vide (saisie ts=1789550244094).
    prompt: synthEnvelopePhase,
    execution: synthExecution
  })
  const synth = await orch.sendWithRoleContext(
    `synthèse ${phase}`,
    'orchestrator',
    orchBinding.provider,
    orchBinding.model,
    () =>
      registry.send(orchBinding.provider, synthMessages, synthOptions, (c) =>
        onDelta?.('exec', c.delta)
      ),
    signal
  )
  imputerCout(cost, synth, 'orchestrator', orchBinding.provider, synth.model ?? orchBinding.model)
  push({
    step: 'exec',
    provider: synth.provider ?? orchBinding.provider,
    role: 'orchestrator',
    model: synth.model ?? orchBinding.model,
    text: synth.text,
    tokens: synth.usage ? synth.usage.inputTokens + synth.usage.outputTokens : undefined,
    costUsd: synth.usage?.costUsd,
    usage: synth.usage,
    status: 'completed',
    durationMs: performance.now() - synthStartedAt,
    detail: `synthèse ${phase} (${good.length} modèles)`,
    execution: synthExecution
  })
  return synth
}

function imputerCout(
  cost: Parcours['cost'],
  res: Pick<SendResult, 'usage' | 'provider'>,
  role: 'orchestrator' | 'subagent' | 'judge',
  provider: string,
  model?: string
): void {
  if (!res.usage) return
  cost.add({
    provider: res.provider ?? provider,
    role,
    model,
    inputTokens: res.usage.inputTokens,
    outputTokens: res.usage.outputTokens,
    cacheReadTokens: res.usage.cacheReadTokens,
    cacheCreationTokens: res.usage.cacheCreationTokens,
    costUsd: res.usage.costUsd
  })
}

interface EtapeSimple {
  phase: NodePhase
  agentPropreDuNoeudSkill?: RoleBinding
  jugeDedie: boolean
  phaseSandbox: ReturnType<typeof sandboxForPhase>
  etapeSkill: boolean
  sansSessionReprise: boolean
  userBlocks: SystemBlock[]
  phaseMessages: Message[]
  roleDeLaPhase: 'judge' | 'subagent'
  providerDeLaPhase: string
  phaseBinding: ReturnType<Orchestrator['resolveEtape']>
  parts: PhasePromptBlock[]
  systemBlocks: SystemBlock[]
}

function messagesEtape(
  { phaseContext, analysisMission, contextEntriesForPhase }: Contexte,
  phase: NodePhase,
  resuming: boolean
): Pick<EtapeSimple, 'phaseMessages' | 'userBlocks'> {
  // Même en reprise, seul le dernier cadrage fait foi.
  const framed = phaseContext.filter((entry) => entry.startsWith('[phase frame]')).at(-1) ?? ''
  const userEntries = resuming
    ? [
        { name: 'missionAnalyse', text: analysisMission(phase) },
        {
          name: 'repriseSession',
          text: `Phase suivante du pipeline : ${phase}. Continue À PARTIR de l'état de la session (tâche, connaissance Brain et acquis des phases précédentes déjà connus — ne les redemande pas). Applique la consigne de phase et enrichis le livrable existant.`
        },
        {
          name: 'rappelCadrage',
          text: framed ? `RAPPEL DU CADRAGE — c'est LA référence du livrable :\n${framed}` : ''
        }
      ].filter((entry) => entry.text)
    : contextEntriesForPhase(phase)
  const userContent = userEntries.map((entry) => entry.text).join('\n\n')
  const userBlocks = userEntries.map((entry) => ({
    name: entry.name,
    chars: entry.text.length
  }))
  const phaseMessages = [{ role: 'user' as const, content: userContent }]
  return { phaseMessages, userBlocks }
}

function consignesEtape(
  { consigneDePhase, runId, workCwd, orch, grapheBrut, projectContext }: Parcours,
  phase: NodePhase,
  resuming: boolean
): Pick<EtapeSimple, 'parts' | 'systemBlocks'> {
  // Le préfixe stable précède la partie variable. Une session connaît déjà le projet.
  const parts = resuming
    ? [
        { name: 'style', text: STYLE_TON },
        // VARIABLE par phase.
        consigneDePhase(phase, false),
        // VARIABLE par sandbox.
        // VARIABLE par run : le bureau caché réservé à CE run.
        { name: 'bureauCache', text: consigneBureauCache(runId) },
        {
          name: 'workspaceIsolation',
          text: workspaceIsolationNotice(workCwd, orch.deps.executionWorkspace)
        }
      ]
    : [
        { name: 'constitution', text: CONSTITUTION },
        { name: 'discipline', text: PIPELINE_DISCIPLINE_INSTRUCTION },
        { name: 'style', text: STYLE_TON },
        // Le droit de dévier n'est dit QUE si un graphe pilote : sinon la consigne parlerait
        // d'étapes qui n'existent pas, et inviterait à sortir d'un chemin qu'on ne suit pas.
        // Constant pour la durée du run.
        { name: 'workflowTool', text: grapheBrut ? WORKFLOW_IS_A_TOOL_INSTRUCTION : '' },
        // Constant par workspace.
        { name: 'projectContext', text: projectContext },
        // VARIABLE par phase.
        consigneDePhase(phase, true),
        // VARIABLE par sandbox — le plus volatile, donc en dernier.
        // VARIABLE par run : le bureau caché réservé à CE run.
        { name: 'bureauCache', text: consigneBureauCache(runId) },
        {
          name: 'workspaceIsolation',
          text: workspaceIsolationNotice(workCwd, orch.deps.executionWorkspace)
        }
      ]
  const systemBlocks = parts
    .filter((p) => p.text)
    .map((p) => ({ name: p.name, chars: p.text.length }))
  return { parts, systemBlocks }
}

function preparerEtapeSimple(
  p: Parcours,
  phase: NodePhase,
  agentPropreDuNoeudSkill?: RoleBinding
): EtapeSimple {
  const {
    orch,
    bindingOverride,
    task,
    etat,
    roles,
    runtimeSnapshot,
    registry,
    subBinding,
    onDelta
  } = p
  // Un nœud `judge` répond au rôle JUDGE — sinon l'exécutant s'évalue avec son propre modèle, ce
  // qui n'est pas une vérification. `bindingOverride` reste autoritaire : un binding figé pour le
  // run prime sur tous les rôles (même règle qu'au chemin décomposé et qu'au gate final).
  const jugeDedie = phase === 'judge' && !bindingOverride
  const phaseSandbox = sandboxForPhase(task, phase)
  if (etat.prevSessionId && etat.prevSessionSandbox !== phaseSandbox) {
    etat.prevSessionId = undefined
    etat.prevSessionSandbox = undefined
  }
  // Et il ne REPREND PAS la session de l'exécution : son provider peut différer, où cette session
  // n'existe pas. Reprendre y aurait remplacé tout le contexte par « acquis déjà connus, ne les
  // redemande pas » — le juge aurait jugé à l'aveugle. Il reçoit donc le contexte complet.
  // Même règle pour une brique skill sur son propre agent : son fournisseur peut
  // différer de celui qui a ouvert la session.
  // Et pour TOUTE étape skill (learn, git…) : elle reçoit ses outils natifs et les serveurs du
  // poste, qu'une phase du pipeline n'a pas, et sa consigne dans le système. Liste d'outils et
  // système diffèrent donc de la session reprise, et le modèle relisait toute la conversation au
  // prix plein : 4 reprises sur 4 le 2026-11-08 (1,10 $), sans jamais servir la mémoire de relecture.
  const etapeSkill = !isPipelinePhase(phase)
  const sansSessionReprise = jugeDedie || etapeSkill || Boolean(agentPropreDuNoeudSkill)
  const resuming = Boolean(etat.prevSessionId) && !sansSessionReprise

  const roleDeLaPhase = jugeDedie ? 'judge' : 'subagent'
  // L'instantané est VALIDÉ contre les providers réellement enregistrés : il ne doit pas survivre
  // à la disparition de sa cible. Et sa divergence avec la configuration courante est ANNONCÉE
  // ici, avant l'appel — jusqu'ici on ne l'apprenait qu'en lisant l'erreur, une fois la phase
  // cassée, et il fallait fouiller cinq fichiers de configuration pour comprendre.
  const choix = jugeDedie
    ? bindingDePhaseValide(
        bindingDeRepliPourPhase(phase, roles, runtimeSnapshot),
        roles.getBinding(roleDeLaPhase),
        registry.ids()
      )
    : { binding: agentPropreDuNoeudSkill ?? subBinding }
  const bindingDeLaPhase = choix.binding
  const providerDeLaPhase = bindingDeLaPhase.provider
  if (choix.note) onDelta?.('exec', `[binding] Phase ${phase} — ${choix.note}\n`)
  // L'effort suit l'effort par défaut de l'étape quand il hérite du rôle (roles.ts,
  // effortParDefautDeLEtape) ; un binding figé pour le run ou un juge dédié part tel quel. L'agent
  // propre d'une brique skill aussi : `resolvePhaseFanOut` lui a déjà donné son effort.
  const phaseBinding = orch.resolveEtape(
    bindingDeLaPhase,
    phase,
    task,
    jugeDedie || Boolean(bindingOverride) || Boolean(agentPropreDuNoeudSkill)
  )
  // Un advisor réglé mais refusé par la table du CLI ne part pas (claude.ts) : on dit pourquoi,
  // sinon le réglage disparaîtrait sans un mot.
  if (phaseBinding.advisorModel && providerDeLaPhase === 'claude') {
    const accord = advisorAccepte(phaseBinding.model, phaseBinding.advisorModel)
    if (!accord.accepte)
      onDelta?.('exec', `[advisor] Phase ${phase} — non transmis : ${accord.raison}\n`)
  }

  return {
    phase,
    agentPropreDuNoeudSkill,
    jugeDedie,
    phaseSandbox,
    etapeSkill,
    sansSessionReprise,
    ...messagesEtape(p, phase, resuming),
    roleDeLaPhase,
    providerDeLaPhase,
    phaseBinding,
    ...consignesEtape(p, phase, resuming)
  }
}

async function ouvrirOutils(
  { outils, push }: Parcours,
  { phase, providerDeLaPhase }: EtapeSimple
): Promise<ServeurOutilsNoeudSkill | undefined> {
  const { lanceurQuiCompte } = outils
  const lanceurDuNoeud = isPipelinePhase(phase) ? undefined : lanceurQuiCompte()
  if (!lanceurDuNoeud) return
  if (!porteLesOutilsNatifs(providerDeLaPhase)) {
    push({
      step: 'exec',
      role: 'subagent',
      detail: `outils natifs indisponibles sur ${providerDeLaPhase} pour ${phase} — repli sur le protocole texte`
    })
    return
  }
  try {
    return await demarrerServeurOutilsNoeudSkill(lanceurDuNoeud, {
      observer: (appel) =>
        push({
          step: 'exec',
          role: 'subagent',
          /**
           * L'ISSUE METIER est dite, pas seulement le transport. Mesure du 2026-08-20
           * Cette ligne affichait `remember : ok` pendant que le Brain refusait
           * l'ecriture (`stored: false`). Un artefact de preuve qui annonce « ok » sur un
           * no-op est pire qu'une absence de trace. Depuis le 2026-09-27, la ligne porte aussi
           * la note ouverte et la longueur lue (`libelleAppelObserve`).
           */
          detail: libelleAppelObserve(appel, phase)
        })
    })
  } catch (error) {
    push({
      step: 'exec',
      role: 'subagent',
      detail: `outils natifs indisponibles pour ${phase} : ${
        error instanceof Error ? error.message : String(error)
      } — repli sur le protocole texte`
    })
    return undefined
  }
}

async function executerEtapeSimple(
  p: Parcours,
  phase: NodePhase,
  agent: RoleBinding | undefined,
  evidenceStart: number
): Promise<void> {
  const { signal, push } = p
  const etape = preparerEtapeSimple(p, phase, agent)
  const serveurOutils = await ouvrirOutils(p, etape)
  let motif = 'echec de la phase'
  let texteDePhase: string
  let derive: DriftTrip | undefined
  try {
    signal?.throwIfAborted()
    if (serveurOutils) {
      push({
        step: 'exec',
        role: 'subagent',
        detail: `outils natifs servis a ${phase} : ${serveurOutils.nomsExposes().join(', ')}`
      })
      push({
        step: 'exec',
        role: 'subagent',
        detail: `heritage MCP machine ACTIF pour ${phase} : la surface d'outils de ce noeud depend de la configuration du poste, en plus des deux commandes du bus`
      })
    }
    const requete = preparerRequete(p, etape, serveurOutils)
    const reponse = await envoyerEtape(p, etape, requete)
    consignerReponse(p, etape, requete, reponse)
    signal?.throwIfAborted()
    derive = reponse.derive
    texteDePhase = await poursuivreAvecOutils(p, etape, requete.subOptions, reponse.phaseRes.text)
    signal?.throwIfAborted()
    motif = 'fin de phase'
  } finally {
    if (serveurOutils) {
      await serveurOutils.arreter()
      push({
        step: 'exec',
        role: 'subagent',
        detail: `outils natifs fermes pour ${phase} (${motif})`
      })
    }
  }
  signal?.throwIfAborted()
  const arbitrage = await arbitrerDerive(p, phase, texteDePhase, derive)
  enregistrerAcquis(p, phase, evidenceStart, arbitrage.texteDePhase, arbitrage)
}

function preparerRequete(
  p: Parcours,
  etape: EtapeSimple,
  serveurOutils?: ServeurOutilsNoeudSkill
): Requete {
  const { orch, workCwd, runId, signal, registry, onPhase, etat } = p
  const {
    phase,
    providerDeLaPhase,
    phaseBinding,
    phaseMessages,
    roleDeLaPhase,
    phaseSandbox,
    parts,
    systemBlocks,
    userBlocks,
    sansSessionReprise
  } = etape
  let execPrompt: PromptEnvelope
  const subOptions: SendOptions = {
    system: parts.map((p) => p.text).join(''),
    systemBlocks,
    contextBlocks: userBlocks,
    model: phaseBinding.model,
    reasoningEffort: phaseBinding.reasoningEffort,
    ...(phaseBinding.advisorModel ? { claude: { advisorModel: phaseBinding.advisorModel } } : {}),
    // Pas la session de l'exécution pour un juge dédié : elle n'existe pas chez son provider, et
    // la lui passer l'enverrait reprendre un fil inconnu. `resuming` est déjà faux — cohérence.
    resumeSessionId: sansSessionReprise ? undefined : etat.prevSessionId,
    execution: orch.executionOptions(
      workCwd,
      // B3 — une tâche NON-mutation (cadrage/analyse) n'a aucune raison d'écrire : sandbox
      // read-only → pas d'effet de bord (ex. RUN.md fantôme dans Audit/). Mutation → full access.
      phaseSandbox,
      runId,
      phase,
      providerDeLaPhase,
      false,
      phaseBinding.model
    ),
    signal,
    /**
     * INTENTION EXPLICITE. On ne laisse pas l'adaptateur deduire « noeud skill » depuis la
     * presence d'un bloc `execution` : les huit phases du pipeline en portent un aussi, et elles
     * seraient toutes outillees par accident.
     */
    ...(serveurOutils
      ? {
          skillNodeTools: {
            mcpConfig: serveurOutils.configMcp(),
            allowedTools: serveurOutils.nomsExposes(),
            /**
             * Heriter des serveurs MCP de la machine EN PLUS des notres — decision explicite de
             * l'utilisateur (2026-08-20), le cout lui ayant ete dit : la surface d'outils d'un
             * noeud devient machine-dependante. D'ou le refus runtime du lanceur comme barriere
             * AUTORITAIRE sur `orchestrate`, et la journalisation des outils reellement servis.
             */
            inheritMachineMcp: true
          }
        }
      : {}),
    observePrompt: (observed) => {
      observed.systemBlocks = systemBlocks
      observed.contextBlocks = userBlocks
      execPrompt = observed
    }
  }
  execPrompt = registry.describePrompt(
    providerDeLaPhase,
    phaseMessages,
    subOptions,
    phaseBinding.model
  )
  execPrompt.systemBlocks = systemBlocks
  execPrompt.contextBlocks = userBlocks
  const execution = {
    phase,
    agentId: `${phase}:subagent`,
    taskId: `${phase}:exec`,
    groupId: `${phase}:sequential`,
    dependencyIds: [] as string[],
    attemptId: randomUUID()
  }
  onPhase?.({
    step: 'exec',
    provider: providerDeLaPhase,
    role: roleDeLaPhase,
    model: phaseBinding.model,
    reasoningEffort: phaseBinding.reasoningEffort,
    phase,
    prompt: execPrompt,
    execution
  })
  const phaseStartedAt = performance.now()
  // L'adaptateur peut préciser la requête réellement envoyée après la notification initiale.
  return { subOptions, execution, phaseStartedAt, prompt: () => execPrompt }
}

interface Requete {
  subOptions: SendOptions
  execution: NonNullable<OrchestrationStep['execution']>
  phaseStartedAt: number
  prompt: () => PromptEnvelope
}

interface ReponseEtape {
  phaseRes: SendResult
  modeleDeLaPhase?: string
  derive?: DriftTrip
}

async function envoyerEtape(
  p: Parcours,
  etape: EtapeSimple,
  requete: Requete
): Promise<ReponseEtape> {
  const { orch, onDelta, registry, signal, push, roles } = p
  const { phase, phaseBinding, phaseMessages, providerDeLaPhase, roleDeLaPhase } = etape
  const { subOptions, execution, phaseStartedAt, prompt } = requete
  signal?.throwIfAborted()
  const supervision = createMidPhaseSupervision({
    forward: (delta) => onDelta?.('exec', delta)
  })
  let phaseRes
  // Modèle qui a VRAIMENT répondu : celui du binding, ou son voisin après un refus du filtre.
  let modeleDeLaPhase = phaseBinding.model
  // La session reprise n'existe que chez le compte qui l'a ouverte : relayée ailleurs, l'étape raconte
  // tout le contexte au lieu de supposer l'acquis connu.
  const sansSession = (options: SendOptions): EnvoiEntier => {
    const { phaseMessages: messages, userBlocks } = messagesEtape(p, phase, false)
    const { parts, systemBlocks } = consignesEtape(p, phase, false)
    return {
      messages,
      opts: {
        ...options,
        system: parts.map(({ text }) => text).join(''),
        systemBlocks,
        contextBlocks: userBlocks,
        observePrompt: (observed) => {
          options.observePrompt?.(observed)
          observed.systemBlocks = systemBlocks
          observed.contextBlocks = userBlocks
        }
      }
    }
  }
  // Surcharge API transitoire (529/503) : on rejoue la MÊME phase au lieu de perdre le run
  // (incident ak-9d3fa074346ba9da). Le réessai est annoncé dans le flux, jamais silencieux.
  const envoyer = (options: SendOptions): Promise<SendResult> =>
    orch.sendSurvivingOverload(
      () =>
        registry.send(
          providerDeLaPhase,
          phaseMessages,
          options,
          (c) => {
            supervision.onDelta(c.delta)
            if (c.reasoning) onDelta?.('exec', '', undefined, c.reasoning)
            if (c.status) onDelta?.('exec', '', c.status)
          },
          () => sansSession(options)
        ),
      (note) => onDelta?.('exec', `\n${note}\n`),
      signal
    )
  try {
    try {
      phaseRes = await envoyer(subOptions)
    } catch (error) {
      signal?.throwIfAborted()
      const cause = error instanceof Error ? error.message : String(error)
      const repli =
        classifyProviderFailure(cause) === 'refused'
          ? modeleDeRepliApresRefus(subOptions.model)
          : undefined
      if (!repli || repli === subOptions.model) throw error
      push({
        step: 'exec',
        provider: providerDeLaPhase,
        role: roleDeLaPhase,
        model: subOptions.model,
        text: '',
        prompt: prompt(),
        status: 'failed',
        evidence: evidenceDeLErreur(error),
        error: explainRoleFailure(
          `Phase ${phase}`,
          roleDeLaPhase,
          { provider: providerDeLaPhase, model: subOptions.model, message: cause },
          roles.getBinding(roleDeLaPhase).provider
        ),
        durationMs: performance.now() - phaseStartedAt,
        execution
      })
      onDelta?.(
        'exec',
        `\n[repli] ${subOptions.model} a refusé le message — nouvel essai sur ${repli}\n`
      )
      modeleDeLaPhase = repli
      phaseRes = await envoyer({ ...subOptions, model: repli })
    }
    return { phaseRes, modeleDeLaPhase, derive: supervision.trip() }
  } catch (error) {
    const explained = explainRoleFailure(
      `Phase ${phase}`,
      roleDeLaPhase,
      {
        provider: providerDeLaPhase,
        ...(modeleDeLaPhase ? { model: modeleDeLaPhase } : {}),
        message: error instanceof Error ? error.message : String(error)
      },
      roles.getBinding(roleDeLaPhase).provider
    )
    push({
      step: 'exec',
      provider: providerDeLaPhase,
      role: roleDeLaPhase,
      text: '',
      prompt: prompt(),
      status: 'failed',
      evidence: evidenceDeLErreur(error),
      error: explained,
      durationMs: performance.now() - phaseStartedAt,
      execution
    })
    signal?.throwIfAborted()
    throw new Error(explained, { cause: error })
  } finally {
    supervision.dispose()
  }
}

/** Relayée vers un autre fournisseur, l'étape y a ouvert une session que le sien ne saurait pas reprendre. */
function aChangeDeFournisseur(
  registry: Parcours['registry'],
  demande: string,
  { provider }: Pick<SendResult, 'provider'>
): boolean {
  return provider !== demande && registry.ids().includes(provider)
}

function consignerReponse(
  p: Parcours,
  etape: EtapeSimple,
  requete: Requete,
  reponse: ReponseEtape
): void {
  const { registry, cost, push, aggregatedEvidence, etat, execPhases, subProvider } = p
  const { phase, etapeSkill, jugeDedie, agentPropreDuNoeudSkill, providerDeLaPhase, phaseSandbox } =
    etape
  const { subOptions, phaseStartedAt, execution, prompt } = requete
  const { phaseRes, modeleDeLaPhase } = reponse
  const sessionReprenable =
    registry.honoursSessionResume(providerDeLaPhase) &&
    !aChangeDeFournisseur(registry, providerDeLaPhase, phaseRes)
  // La brique skill sur son propre agent COUPE la chaîne, comme un panel : sa session est peut-être
  // chez un autre fournisseur, et la phase suivante reçoit alors le contexte complet.
  // Une étape skill sur l'agent du run laisse la chaîne de l'exécution intacte, session ET droits :
  // sa session n'a ni les outils ni le système d'une phase du pipeline, la suivante n'y gagnerait rien.
  const chaineIntacte = etapeSkill && !agentPropreDuNoeudSkill
  etat.prevSessionId =
    jugeDedie || chaineIntacte
      ? etat.prevSessionId
      : agentPropreDuNoeudSkill
        ? undefined
        : sessionReprenable
          ? (phaseRes.sessionId ?? etat.prevSessionId)
          : undefined
  if (!chaineIntacte) etat.prevSessionSandbox = etat.prevSessionId ? phaseSandbox : undefined
  if (phase === 'build' && phaseRes.sessionId && sessionReprenable) {
    const { observePrompt: _observe, ...optionsDuBuild } = subOptions
    etat.sessionDuBuild = {
      id: phaseRes.sessionId,
      provider: providerDeLaPhase,
      options: optionsDuBuild,
      model: modeleDeLaPhase
    }
  }
  imputerCout(cost, phaseRes, 'subagent', subProvider, phaseRes.model ?? modeleDeLaPhase)
  push({
    step: 'exec',
    provider: phaseRes.provider ?? subProvider,
    role: 'subagent',
    model: phaseRes.model ?? modeleDeLaPhase,
    text: phaseRes.text,
    thinking: phaseRes.thinking,
    tokens: phaseRes.usage ? phaseRes.usage.inputTokens + phaseRes.usage.outputTokens : undefined,
    costUsd: phaseRes.usage?.costUsd,
    usage: phaseRes.usage,
    prompt: prompt(),
    status: 'completed',
    durationMs: performance.now() - phaseStartedAt,
    evidence: phaseRes.executionEvidence,
    artifacts: phaseRes.artifacts,
    detail: execPhases.length > 1 ? `phase ${phase}` : undefined,
    execution
  })
  aggregatedEvidence.push(...(phaseRes.executionEvidence ?? []))
  // Lectures DIRECTES du Brain (Read d'une note, Grep sous sa racine) : sans ces lignes, la trace
  // ne montrait que les `brain_read` et taisait les notes lues comme fichiers (mesure 2026-09-27).
  for (const detail of lecturesDirectesDuBrain(
    phaseRes.executionEvidence,
    sharedBrainRoot(),
    phase
  )) {
    push({ step: 'exec', role: 'subagent', detail })
  }
  etat.lastExecText = phaseRes.text
}

async function poursuivreAvecOutils(
  p: Parcours,
  etape: EtapeSimple,
  subOptions: SendOptions,
  texteDePhase: string
): Promise<string> {
  const {
    registry,
    cost,
    push,
    signal,
    outils: { lanceurQuiCompte }
  } = p
  const { phase, providerDeLaPhase, phaseMessages, phaseBinding } = etape
  const lanceurOutils = isPipelinePhase(phase) ? undefined : lanceurQuiCompte()
  if (lanceurOutils) {
    for (let tour = 0; tour < TOURS_OUTILS_MAX; tour++) {
      signal?.throwIfAborted()
      if (!demandeUnOutil(texteDePhase)) break
      const appels = await executerOutilsDuNoeud(texteDePhase, lanceurOutils)
      if (appels.length === 0) break
      for (const appel of appels) {
        const etat = appel.refuse ? 'refuse' : appel.ok ? 'ok' : 'echec'
        push({
          step: 'exec',
          role: 'subagent',
          detail: `outil ${appel.name} (${phase}) : ${etat}`
        })
      }
      const compteRendu = compteRenduDesOutils(appels)
      if (!compteRendu) break
      try {
        /**
         * `observePrompt` est RETIRE pour ce tour : il ecrase `execPrompt`, et la trace du run
         * aurait alors montre le prompt du tour d'outil a la place de celui de la phase. Une
         * observabilite qui ment sur ce qui a ete envoye est pire qu'une absente.
         */
        const { observePrompt: _ignore, ...optionsOutil } = subOptions
        const rappel = [
          phaseMessages.map((m) => m.content).join('\n\n'),
          `TA REPONSE PRECEDENTE :\n${texteDePhase}`,
          compteRendu
        ].join('\n\n')
        signal?.throwIfAborted()
        const suivant = await registry.send(
          providerDeLaPhase,
          [{ role: 'user', content: rappel }],
          optionsOutil
        )
        imputerCout(
          cost,
          suivant,
          'subagent',
          providerDeLaPhase,
          suivant.model ?? phaseBinding.model
        )
        if (!suivant.text?.trim()) break
        texteDePhase = suivant.text
      } catch {
        signal?.throwIfAborted()
        // Le tour d'outil supplementaire est un BONUS : son echec laisse le livrable precedent
        // intact plutot que de perdre la phase.
        break
      }
    }
  }
  return texteDePhase
}

async function arbitrerDerive(
  p: Parcours,
  phase: NodePhase,
  texteDePhase: string,
  derive?: DriftTrip
): Promise<{ texteDePhase: string; suiteArbitree: boolean; extrait?: string }> {
  const { orch, task, subBinding, registry, cost, signal, onDelta } = p
  // La ligne `SUITE:` ajoutee plus bas est celle de l'ARBITRE : `recordPhase` doit la distinguer
  // de celle du modele, qu'il ignore pour `think`.
  let suiteArbitree = false
  if (derive) {
    const constat = `dérive détectée (${derive.signal}) — ${derive.detail}`
    onDelta?.(
      'exec',
      `\n[dérive] ${constat}. La phase \`${phase}\` est allée au bout, rien n'a été interrompu — arbitrage de la suite…\n`
    )
    let verdict: RouteVerdict = { kind: 'continuer' }
    // Le brief est compose UNE fois : le declarer en le recalculant ferait de l'inventaire une
    // seconde evaluation, qui pourrait annoncer une taille differente de celle envoyee.
    const briefDeLArbitrage = briefArbitrage(derive, phase, task)
    try {
      // Une ligne à rendre, sans outil : le modèle des sous-agents du parcours.
      const arbitreBinding = subBinding
      const arbitre = await orch.sendWithRoleContext(
        `arbitrage dérive ${phase}`,
        ROLE_PETITES_TACHES,
        arbitreBinding.provider,
        arbitreBinding.model,
        () =>
          registry.send(
            arbitreBinding.provider,
            [{ role: 'user', content: 'Tranche maintenant.' }],
            {
              system: briefDeLArbitrage,
              // Une seule injection ici, mais elle doit se NOMMER : sans bloc declare, un system
              // non vide se lisait comme « rien d'inventorie » au lieu de « un brief d'arbitrage ».
              systemBlocks: [{ name: 'briefArbitrage', chars: briefDeLArbitrage.length }],
              model: arbitreBinding.model,
              reasoningEffort: arbitreBinding.reasoningEffort,
              // L'annulation UTILISATEUR est honorée pendant l'arbitrage aussi : sans ce signal
              // il tournait jusqu'à son terme au moment précis où l'utilisateur veut couper.
              ...(signal ? { signal } : {})
            }
          ),
        signal
      )
      verdict = readRouteVerdict(arbitre.text)
      noterAppelCourt(cost, {
        appel: 'arbitrageDerive',
        binding: arbitreBinding,
        res: arbitre,
        issue: verdict?.kind === 'phase' ? `phase : ${verdict.phase}` : (verdict?.kind ?? '')
      })
    } catch (error) {
      signal?.throwIfAborted()
      // Arbitre injoignable : on ne bifurque pas sur une décision qu'on n'a pas. Le plan reprend.
      signalerPanneAppelCourt('arbitrageDerive', error)
      verdict = { kind: 'continuer' }
    }
    /**
     * La bifurcation passe par le mécanisme de déviation qui existe DÉJÀ : `recordPhase()` lit une
     * ligne `SUITE:` en fin de sortie (`readModelChoice`) et le marcheur l'honore, même vers une
     * phase que le graphe n'enchaînait pas. Aucune seconde plomberie de routage à maintenir.
     */
    const suite =
      verdict?.kind === 'phase'
        ? `\nSUITE: ${verdict.phase}`
        : verdict?.kind === 'stop'
          ? `\nSUITE: fin`
          : ''
    const decision =
      verdict?.kind === 'phase'
        ? `route reprise en \`${verdict.phase}\``
        : verdict?.kind === 'stop'
          ? 'plus rien à jouer sur cette demande'
          : 'le plan prévu reprend'
    onDelta?.('exec', `[dérive] ${decision}\n`)
    texteDePhase = `${p.etat.lastExecText}\n\n[dérive] ${constat} — ${decision}.${suite}`
    suiteArbitree = suite !== ''
  }
  return { texteDePhase, suiteArbitree, extrait: derive?.extrait }
}

function dernierCadrage({ phaseOutputs }: Parcours): string {
  return phaseOutputs.filter((sortie) => sortie.phase === 'frame').at(-1)?.text ?? ''
}

async function reprendreLeCadrage(p: Parcours, ecarts: readonly string[]): Promise<void> {
  const { phaseContext, pousserContexte, etat, onDelta, push, signal } = p
  const retirerDuContexte = (entree: string): void => {
    const rang = phaseContext.indexOf(entree)
    if (rang >= 0) phaseContext.splice(rang, 1)
  }
  onDelta?.(
    'exec',
    `\n[relecture à froid] ${ecarts.length} écart(s) avec la demande : le cadrage repart une fois.\n`
  )
  const consigne = consigneDeReprise(ecarts)
  const remplaces = phaseContext.filter((entree) => entree.startsWith('[phase frame]'))
  pousserContexte('relectureFroide', consigne)
  // Comme une réparation : une session reprise ne recevrait ni la consigne ni le contexte complet.
  etat.prevSessionId = undefined
  try {
    await executePipelinePhase(p, 'frame')
  } catch (error) {
    if (signal?.aborted) throw error
    retirerDuContexte(consigne)
    const motif = error instanceof Error ? error.message : String(error)
    push({
      step: 'gate',
      role: 'gate',
      detail: `Le cadrage repris est en panne, le run garde le premier : ${motif.slice(0, 300)}`
    })
    return
  }
  // Le build ne lit plus ni l'ordre de refaire le cadrage, ni la version remplacée.
  retirerDuContexte(consigne)
  remplaces.forEach(retirerDuContexte)
  // Aucune pause : une question laissée dans le bilan est tranchée par sa réponse recommandée.
  const decision = decisionDuCadrageRepris(dernierCadrage(p))
  if (!decision) return
  pousserContexte('decisionCadrage', consigneDeDecisionDuCadrage(decision))
  etat.prevSessionId = undefined
  push({ step: 'gate', role: 'gate', detail: ligneDeDecisionDuCadrage(decision) })
}

async function relireLeCadrage(p: Parcours, cadrageJoue: boolean): Promise<boolean> {
  const {
    orch,
    task,
    grapheBrut,
    execPhases,
    transition,
    signal,
    subBinding,
    registry,
    cost,
    push
  } = p
  const cadrage = dernierCadrage(p)
  const aPasser = relectureAPasser({
    dejaFaite: false,
    buildPrevu: (grapheBrut?.nodes.map((node) => node.phase) ?? execPhases).includes('build'),
    cadrageJoue,
    arretDemande: transition.souhaitModele?.kind === 'stop',
    annule: signal?.aborted === true,
    critique: orch.difficulteDuRun(task) === 'critical',
    cadrage
  })
  if (!aPasser) return false
  let issue: IssueDeRelecture
  try {
    const relecteur = subBinding
    const reponse = await orch.sendWithRoleContext(
      'relecture à froid du cadrage',
      ROLE_PETITES_TACHES,
      relecteur.provider,
      relecteur.model,
      () =>
        registry.send(
          relecteur.provider,
          [{ role: 'user', content: promptDeRelecture(task, cadrage) }],
          {
            system: CONSIGNE_RELECTURE_FROIDE,
            systemBlocks: [{ name: 'relectureFroide', chars: CONSIGNE_RELECTURE_FROIDE.length }],
            model: relecteur.model,
            reasoningEffort: relecteur.reasoningEffort,
            toolProfile: 'sans-outil',
            ...(signal ? { signal } : {})
          }
        ),
      signal
    )
    issue = lireRelecture(reponse.text)
    noterAppelCourt(cost, {
      appel: 'relectureFroide',
      binding: relecteur,
      res: reponse,
      issue: issueDeRelecturePourLeCout(issue)
    })
    push({
      step: 'gate',
      role: 'gate',
      detail: ligneDeRelecture(issue, reponse.usage?.costUsd)
    })
  } catch (error) {
    signal?.throwIfAborted()
    signalerPanneAppelCourt('relectureFroide', error)
    push({ step: 'gate', role: 'gate', detail: ligneDePanneDeRelecture(error) })
    return true
  }
  if (issue.kind === 'ecarts' && !signal?.aborted) await reprendreLeCadrage(p, issue.ecarts)
  return true
}

interface IssueValidation {
  valid: boolean
  gate: ReturnType<typeof evaluateClosure>
  learningAttestations: IndependentLearningAttestation[]
  /** Refusé par les contrôles locaux, AVANT tout juge (échange « sans cause »). */
  refusAvantJuge?: true
  /** Refus du juge fait UNIQUEMENT de questions au build (échange de l'étape 2). */
  questionsDuJuge?: string[]
}

interface Avis {
  lastJudgeText: string
  lastJudgeMemoire: string
  texteDejaJuge: string
  dernierVerdictLu?: OrchestrationResult['verdictDuJuge']
  reservesDuJuge: string[]
  defautsDeLaRelecture: string[]
  sortDesReserves: SortDesReserves
  panneDesJuges?: string
}

interface Agregat {
  text: string
  /** Le même agrégat sans les versions remplacées, pour l'utilisateur. */
  rendu: string
  executionEvidence: ExecutionEvidence[]
}

interface Dossier {
  p: Parcours
  avis: Avis
  judgeBinding: RoleBinding
  judgeProvider: string
  blocsDEchange: string[]
  questionsPoseesDuRun: string[]
  echangesDuRun: number
  buildExec: () => Agregat
  exec: Agregat
  cheminDuLivrableEntierDuRun: () => string | undefined
}

function preparerValidation(p: Parcours): Dossier {
  const {
    orch,
    runId,
    phaseOutputs,
    aggregatedEvidence,
    etat,
    roles,
    runtimeSnapshot,
    bindingOverride
  } = p
  // J1 — le juge (et le résultat) reçoivent l'AGRÉGAT de toutes les phases, jamais la seule
  // dernière : sinon un livrable produit en frame/terrain devient invisible si clean dérive.
  // Recalculable : une phase de réparation (B5) ajoute à phaseOutputs, l'agrégat suit.
  // La marque de coupe nomme la copie entiere. Un chemin illisible (identifiant de run
  // refuse) retombe sur la marque d'avant plutot que de casser le jugement.
  const cheminDuLivrableEntierDuRun = (): string | undefined => {
    try {
      return orch.deps.cheminDuLivrableEntier?.(runId)
    } catch {
      return undefined
    }
  }
  /** Réponses du build aux refus « sans cause », ajoutées APRÈS l'agrégat (hors coupe par étape). */
  const blocsDEchange: string[] = []
  const avecEchanges = (texte: string): string =>
    blocsDEchange.length ? `${texte}\n\n${blocsDEchange.join('\n\n')}` : texte
  const buildExec = (): Agregat => ({
    // #3 — chaque bloc de phase est borné avant agrégation pour le juge (l'agrégat n'est plus la
    // concaténation des sorties COMPLÈTES). Sortie intégrale = phaseOutputs.
    text: avecEchanges(
      phaseOutputs.length > 1
        ? agregerPhasesPourLeJuge(
            phaseOutputs,
            JUDGE_PHASE_CAP,
            undefined,
            cheminDuLivrableEntierDuRun()
          )
        : etat.lastExecText
    ),
    rendu:
      phaseOutputs.length > 1
        ? agregerPhasesPourLUtilisateur(
            phaseOutputs,
            JUDGE_PHASE_CAP,
            undefined,
            cheminDuLivrableEntierDuRun()
          )
        : etat.lastExecText,

    executionEvidence: aggregatedEvidence
  })
  const avis: Avis = {
    lastJudgeText: '',
    lastJudgeMemoire: '',
    texteDejaJuge: '',
    reservesDuJuge: [],
    defautsDeLaRelecture: [],
    sortDesReserves: 'non-corrigees'
  }
  // 2. Un JUGE (autre rôle → potentiellement autre modèle) évalue le résultat.
  const judgeBinding = bindingOverride ?? runtimeSnapshot?.roles.judge ?? roles.getBinding('judge')
  const judgeProvider = judgeBinding.provider
  const questionsPoseesDuRun: string[] = []
  return {
    p,
    avis,
    judgeBinding,
    judgeProvider,
    blocsDEchange,
    questionsPoseesDuRun,
    echangesDuRun: 0,
    buildExec,
    exec: buildExec(),
    cheminDuLivrableEntierDuRun
  }
}

function texteRendu({ p, exec, avis }: Dossier): string {
  return p.phaseOutputs.length > 0
    ? exec.rendu
    : resultatDeRelectureSeule(avis.lastJudgeText, avis.defautsDeLaRelecture)
}

function pousserReservesDuJuge({ p: { push }, avis: { reservesDuJuge } }: Dossier): void {
  if (reservesDuJuge.length === 0) return
  push({
    step: 'gate',
    role: 'gate',
    detail: `Réserves mineures du juge (${reservesDuJuge.length}) : seules, elles ne refusent pas un /scout nommé.`
  })
}

async function judgeAndGate(d: Dossier): Promise<IssueValidation> {
  const { signal, jugementPlan, push, onPhase, verdictReprisDuTexteFinal } = d.p
  signal?.throwIfAborted()
  d.avis.reservesDuJuge = []
  d.avis.panneDesJuges = undefined
  const { evidenceOk, preGate } = await controlerPreuves(d)
  signal?.throwIfAborted()
  if (jugementPlan === 'lot') return conclureLot(preGate, push, onPhase)
  if (preGate.blocked) {
    onPhase?.({ step: 'gate' })
    push({
      step: 'gate',
      role: 'gate',
      detail: `Arrêté au contrôle final : ${preGate.reasons.join('; ')}`
    })
    return { valid: false, gate: preGate, learningAttestations: [], refusAvantJuge: true }
  }

  // Un juge terminal peut avoir fini dans son CLI détaché après la mort d'Electron. Le
  // rattachement l'ajoute alors aux acquis APRÈS les éventuels juges intermédiaires du graphe.
  // Consommer ici l'occurrence restante évite de payer/rejouer exactement le même verdict — mais
  // seulement si elle a jugé le texte final, pas un texte dépassé.
  const resumedJudgeText = verdictReprisDuTexteFinal()
  if (resumedJudgeText !== undefined) return reprendreVerdict(d, evidenceOk, resumedJudgeText)
  const requete = preparerJugement(d)
  signal?.throwIfAborted()
  const reponse =
    requete.judgeMembers.length >= 2
      ? await consulterPanel(d, requete)
      : await consulterJuge(d, requete)
  signal?.throwIfAborted()
  return validerVerdict(d, evidenceOk, requete, reponse)
}

async function controlerPreuves({
  p,
  exec
}: Dossier): Promise<{ evidenceOk: boolean; preGate: IssueValidation['gate'] }> {
  const {
    orch,
    task,
    workCwd,
    phaseOutputs,
    jugementPlan,
    etat: { travauxNonLivres }
  } = p
  const evidenceOk = evidenceSatisfiesTask(task, exec.executionEvidence)
  const testManquant = vraiTestManquant(task, exec.executionEvidence)
  const hookOutcome = await orch.hooks.run('pre-green', {
    task,
    cwd: workCwd,
    verifyCmd: orch.resolveVerifyCmd(workCwd),
    requireProof: isMutationTask(task),
    evidenceOkCount: (exec.executionEvidence ?? []).filter((e) => e.ok).length,
    evidence: exec.executionEvidence,
    output: exec.text,
    editsByFile: fichiersEditesParLeRun(exec.executionEvidence, workCwd),
    fichiersTouchesAvantLeRun: orch.fichiersSalesAuDemarrage
  })
  const cloture = etatDeCloture(
    task,
    phaseOutputs,
    evidenceOk,
    isMutationTask(task),
    workCwd,
    await fichiersCommitesIci(workCwd)
  )
  // Un profil limité au juge ne laisse rien à contrôler une fois la relecture reportée.
  if (jugementPlan === 'lot' && phaseOutputs.length === 0) {
    cloture.dod.push({ label: 'Travail du lot à contrôler', checked: false })
  }
  /*
   * Le travail NON LIVRE compte a CHAQUE sortie de cloture, pas seulement a la derniere.
   * Un juge externe a compte le 2026-08-22 : six sites `evaluateClosure` dans ce fichier, DEUX
   * cables. Le pre-gate et le juge repris d'un CLI detache retournent tous deux en avance, donc
   * une sous-tache en echec les traversait et le run se rendait « succeeded ». Bloquer au
   * pre-gate est en prime moins cher : cela coupe AVANT de payer le juge.
   */
  const preGate = evaluateClosure({
    // fix-ok: tour 8641812d-6401-4129-a6b0-13a64228e0bc (activity 04:27:22.132Z) — un hook
    // bloquant forcait `red`, donc le refus s'ouvrait sur « Échec déjà déclaré » alors que le run
    // n'avait rien declare : seul le fix-gate bloquait, et il porte deja sa raison (meme defaut
    // que 11f829ad au gate final). Sans raison du hook, on garde `red` pour ne pas bloquer muet.
    // Un test absent n'est pas un échec déclaré : il a son propre motif, qu'un passage de build lève.
    // Les autres causes d'un `cloture.status` rouge restent bloquantes par leur case de `dod`.
    status:
      hookOutcome.blocked && hookOutcome.reasons.length === 0
        ? 'red'
        : testManquant
          ? 'green'
          : jugementPlan === 'lot' && !evidenceOk
            ? 'red'
            : cloture.status,
    vraiTestManquant: testManquant,
    dod: cloture.dod.map((check) => ({ ...check, hasContent: true })),
    travauxNonLivres: [...travauxNonLivres]
  })
  if (hookOutcome.blocked) {
    preGate.blocked = true
    preGate.reasons.push(...hookOutcome.reasons)
  }
  return { evidenceOk, preGate }
}

// Le résultat remis à l'utilisateur peut être une relecture avec réserves. La calibration,
// elle, ne doit jamais confondre une telle réponse avec un vote favorable.
function consignerVerdict(
  { p, avis, judgeProvider }: Dossier,
  evidenceOk: boolean,
  verdictDuJuge: boolean,
  texte: string,
  memoirePanel = ''
): boolean {
  const { jugementPlan, phaseNommee, phaseOutputs, trust, runId, conversationId } = p
  // Sur un `/scout` nommé, des MINEUR seuls sont des réserves, corrigées une fois après le gate
  // (`corrigerLesReserves`), pas un refus qui relance scout + juge. Un MAJEUR, et tout autre run, gardent le blocage.
  const reserves = evidenceOk ? reservesMineuresDuScout(phaseNommee, texte) : []
  // Piste 5 : une relecture seule qui nomme ses objections est LIVRÉE — son verdict
  // est la réponse. Le vote du juge, lui, reste `red` dans la calibration ci-dessous.
  // Pour le plan, une relecture rendue avec des défauts reste un refus de clôture.
  const defautsRelus =
    jugementPlan !== 'final' && evidenceOk && !verdictDuJuge
      ? defautsDeLaRelectureSeule(phaseNommee, phaseOutputs.length, texte)
      : []
  const ok = evidenceOk && (verdictDuJuge || reserves.length > 0 || defautsRelus.length > 0)
  avis.reservesDuJuge = verdictDuJuge ? [] : reserves
  avis.defautsDeLaRelecture = defautsRelus
  avis.lastJudgeText = texte.trim()
  avis.lastJudgeMemoire = memoirePanel.trim() || avis.lastJudgeText
  const note = noteDuJuge(avis.lastJudgeText)
  avis.dernierVerdictLu =
    note === undefined ? { valide: verdictDuJuge } : { valide: verdictDuJuge, note }
  trust.record({
    judgeModel: judgeProvider,
    verdict: evidenceOk && verdictDuJuge ? 'green' : 'red',
    runId,
    conversationId: conversationId
  })
  return ok
}

function reprendreVerdict(
  d: Dossier,
  evidenceOk: boolean,
  resumedJudgeText: string
): IssueValidation {
  const { p, avis, judgeProvider, judgeBinding, exec } = d
  const {
    runId,
    workCwd,
    onPhase,
    push,
    etat: { travauxNonLivres }
  } = p
  const verdictDuJuge = lireVerdictJuge(verdictAvecObjectionsPortees(resumedJudgeText))
  const ok = consignerVerdict(d, evidenceOk, verdictDuJuge, resumedJudgeText)
  avis.texteDejaJuge = exec.text
  const { lastJudgeText, reservesDuJuge, defautsDeLaRelecture } = avis
  push({
    step: 'judge',
    provider: judgeProvider,
    role: 'judge',
    model: judgeBinding.model,
    text: lastJudgeText,
    detail: ok
      ? reservesDuJuge.length > 0
        ? 'verdict repris · validé avec réserves mineures'
        : defautsDeLaRelecture.length > 0
          ? 'verdict repris · relecture livrée, défauts relevés dans le travail relu'
          : 'verdict repris · validé'
      : 'verdict repris · défaut',
    status: 'completed',
    execution: {
      phase: 'judge',
      agentId: 'judge:recovered',
      taskId: 'judge:recovered',
      groupId: 'judge:recovered',
      dependencyIds: []
    }
  })
  onPhase?.({ step: 'gate' })
  const recoveredGate = evaluateClosure({
    // Le refus est porte par la DoD du verdict ; `red` y ajoutait un faux « Échec déjà déclaré ».
    status: 'green',
    dod: dodDuVerdict(ok, resumedJudgeText),
    // Meme raison qu'au pre-gate : un verdict REPRIS ne rend pas livre ce qui n'a pas ete livre.
    travauxNonLivres: [...travauxNonLivres]
  })
  push({
    step: 'gate',
    role: 'gate',
    detail: recoveredGate.blocked
      ? `BLOQUÉ: ${recoveredGate.reasons.join('; ')}`
      : 'clôture autorisée'
  })
  pousserReservesDuJuge(d)
  return {
    valid: ok,
    gate: recoveredGate,
    learningAttestations: attestJudgeApprovedLearning(
      exec.text,
      ok,
      runId,
      judgeProvider,
      judgeBinding.model,
      workCwd,
      resumedJudgeText
    )
  }
}

function messageDuJuge({ p, avis, exec }: Dossier): Message[] {
  const {
    task,
    conversationId,
    phaseOutputs,
    collectedContext,
    workCwd,
    aggregatedEvidence,
    etat: { debutPreuvesOrdonnees }
  } = p
  const { texteDejaJuge, lastJudgeMemoire } = avis
  const noteContrat = conversationId
    ? (noteContratPourJuge(task, contratDeLaConversation(conversationId, convRunsRoot())) ?? '')
    : ''
  /*
   * SUPPOSITIONS DU CADRAGE : un livrable peut etre impeccable et reposer sur une affirmation que
   * le cadrage avait lui-meme marquee NON VERIFIEE. Sans ce rappel, le juge validait en silence —
   * rien dans son prompt ne nommait ce sur quoi le travail repose. Meme source que le bloc montre
   * a l'utilisateur : la section `## Confiance` du livrable de FRAME, aucune nouvelle donnee.
   */
  // Note : elle ne sert QUE la branche avec phases. La branche « juge seul » exige
  // `phaseOutputs.length === 0`, donc aucun cadrage a lire et une note toujours vide — l'y
  // injecter aurait ete une ligne qui fait semblant d'agir.
  const noteHypotheses = noteHypothesesPourJuge(
    hypothesesDuCadrage(dernierCadrage(p), {
      citationIntrouvable: (chemin, ligne) => citationIntrouvableSurDisque(workCwd, chemin, ligne)
    })
  )
  const jugeSeul = phaseOutputs.length === 0 && !exec.text.trim()
  /*
   * LE FIL DE LA CONVERSATION, POUR LE JUGE SEUL. Les phases le reçoivent (`phaseContext`,
   * `collectedContext`) ; le juge seul, UNIQUE agent du run, ne recevait que la TÂCHE nue.
   * fix-ok: run « judge-projet-ameliore-boucle-objectif-muwn6zvy » — « Judge le Projet »
   * dans un fil consacré à PaperTrading2 mais rangé dans D:\Chirurgien\AssistantChirurgien : la
   * trace du juge contient 0 mention de PaperTrading, seul le CLAUDE.md du dossier (« # Projet :
   * assistant patients… ») nommait un projet. Il a jugé le dossier, et la chaîne a suivi.
   */
  const filPourJugeSeul =
    jugeSeul && collectedContext.trim()
      ? `${sansRecopieDeLaTache(collectedContext, task).trim()}\n` +
        `[FIN DU FIL — « le projet », « ça » dans la TÂCHE renvoient à CE fil. S'il désigne un autre ` +
        `dossier que ton dossier de travail, inspecte celui qu'il désigne ou dis l'écart, au lieu de juger le mauvais.]\n`
      : ''
  const judgePrompt = jugeSeul
    ? `Tu es un juge outillé en lecture seule, et tu es le SEUL agent de ce run : AUCUNE phase d’exécution ` +
      `n’a tourné avant toi, il n’existe donc ni livrable agrégé ni preuve d’outil préalable — ce n’est pas un défaut. ` +
      `Inspecte TOI-MÊME le workspace avec tes outils de lecture et fonde ton verdict sur ce que tu as réellement lu ; ` +
      `n’affirme rien que ton inspection n’établit pas.\n` +
      `IMPORTANT (in-app Autowin OS) : n'exige jamais de RUN.md physique, d'empreinte SHA-256 ni de chemin kit.\n` +
      filPourJugeSeul +
      noteContrat +
      `TÂCHE: ${task}\n` +
      `Réponds STRICTEMENT par "VALIDE" ou "DEFAUT: <raison courte>".
Puis, APRÈS cette première ligne (sans jamais la modifier), complète pour l'utilisateur :
SCORE: <entier 0-100 — conformité du livrable au besoin, preuves à l'appui>
${CONTRAT_OBJECTIONS}`
    : `Tu es un juge outillé en lecture seule. Inspecte réellement le workspace et confronte au moins une preuve d'outil ci-dessous. ` +
      `Une affirmation sans preuve d'exécution observable est un défaut.\n` +
      `IMPORTANT (in-app Autowin OS) : le livrable est le TEXTE agrégé ci-dessous, PAS un fichier ` +
      `RUN.md sur disque (Autowin le gère). N'exige jamais de RUN.md physique, d'empreinte SHA-256 ` +
      `ni de chemin kit ; juge la SUBSTANCE du livrable et les preuves d'outil réellement observées.\n` +
      JUDGE_FORMAT_CONTRACT +
      JUDGE_TOOLSET_CONTRACT +
      noteContrat +
      noteHypotheses +
      // A partir du 2e passage, `lastJudgeMemoire` est encore le verdict PRECEDENT.
      noteVerdictPrecedentPourJuge(lastJudgeMemoire) +
      // À partir du 2e passage, le juge reçoit aussi les lignes changées depuis le texte déjà jugé.
      noteChangementsPourJuge(texteDejaJuge, exec.text) +
      // piste 4 : les tests joués sur le code actuel ne sont pas à relancer.
      noteTestsDejaJouesPourJuge(aggregatedEvidence.slice(debutPreuvesOrdonnees)) +
      `TÂCHE: ${task}\nRÉPONSE (livrable agrégé de TOUTES les phases) : ${clampAggregateForJudge(exec.text)}\n` +
      `PREUVES OUTILS OBSERVÉES: ${serializeEvidenceForJudge(exec.executionEvidence)}\n` +
      `Réponds STRICTEMENT par "VALIDE" ou "DEFAUT: <raison courte>".
Puis, APRÈS cette première ligne (sans jamais la modifier), complète pour l'utilisateur :
SCORE: <entier 0-100 — conformité du livrable au besoin, preuves à l'appui>
${CONTRAT_OBJECTIONS}
${CONTRAT_ETENDUE}
${CONTRAT_QUESTIONS_AU_BUILD}`
  avis.texteDejaJuge = exec.text
  return [{ role: 'user' as const, content: judgePrompt }]
}

function preparerJugement(d: Dossier): RequeteJuge {
  const { p, judgeBinding, judgeProvider } = d
  const {
    orch,
    projectContext,
    workCwd,
    runId,
    signal,
    registry,
    bindingOverride,
    jugementPlan,
    runtimeSnapshot,
    onPhase
  } = p
  const judgeMessages = messageDuJuge(d)
  let judgeEnvelope: PromptEnvelope
  // A2 — le juge charge le SKILL.md judge du kit ; F6 — blocs nommés pour l'observabilité.
  const judgeParts = [
    orch.phasePrompt('judge', true),
    { name: 'style', text: STYLE_TON },
    { name: 'projectContext', text: projectContext }
  ]
  const judgeBlocks = judgeParts
    .filter((p) => p.text)
    .map((p) => ({ name: p.name, chars: p.text.length }))
  const judgeOptions: SendOptions = {
    system: judgeParts.map((p) => p.text).join(''),
    systemBlocks: judgeBlocks,
    model: judgeBinding.model,
    reasoningEffort: judgeBinding.reasoningEffort,
    execution: orch.executionOptions(
      workCwd,
      'read-only',
      runId,
      'judge',
      judgeProvider,
      false,
      judgeBinding.model
    ),
    signal,
    observePrompt: (observed) => {
      observed.systemBlocks = judgeBlocks
      judgeEnvelope = observed
    }
  }
  judgeEnvelope = registry.describePrompt(
    judgeProvider,
    judgeMessages,
    judgeOptions,
    judgeBinding.model
  )
  judgeEnvelope.systemBlocks = judgeBlocks
  const judgeMembers =
    bindingOverride || jugementPlan === 'final' ? [] : orch.resolveJudgeFanOut(runtimeSnapshot)
  const singleJudgeExecution = {
    phase: 'judge' as const,
    agentId: 'judge:single',
    taskId: 'judge:single',
    groupId: 'judge:single',
    dependencyIds: [] as string[],
    attemptId: randomUUID()
  }
  if (judgeMembers.length < 2) {
    onPhase?.({
      step: 'judge',
      phase: 'judge',
      provider: judgeProvider,
      role: 'judge',
      model: judgeBinding.model,
      reasoningEffort: judgeBinding.reasoningEffort,
      execution: singleJudgeExecution
    })
  }
  const judgeStartedAt = performance.now()
  return {
    judgeMessages,
    judgeOptions,
    judgeMembers,
    singleJudgeExecution,
    judgeStartedAt,
    enveloppe: () => judgeEnvelope
  }
}

interface RequeteJuge {
  judgeMessages: Message[]
  judgeOptions: SendOptions
  judgeMembers: RoleBinding[]
  singleJudgeExecution: NonNullable<OrchestrationStep['execution']>
  judgeStartedAt: number
  enveloppe: () => PromptEnvelope
}

interface Vote {
  ok: boolean
  responded: boolean
  text: string
}
type ReponseJuge = {
  verdict: Pick<SendResult, 'text' | 'model' | 'usage'> & { provider?: string }
  memoirePanel: string
}

async function voter(
  { p }: Dossier,
  { judgeOptions, judgeMessages }: RequeteJuge,
  member: RoleBinding
): Promise<Vote> {
  const { orch, workCwd, runId, onPhase, registry, onDelta, push, cost } = p
  const execution = {
    phase: 'judge' as const,
    agentId: `judge:${member.model ?? member.provider}`,
    taskId: `judge:${member.model ?? member.provider}`,
    groupId: 'judge:fanout',
    dependencyIds: [] as string[],
    attemptId: randomUUID()
  }
  const opts: SendOptions = {
    ...judgeOptions,
    model: member.model,
    reasoningEffort: member.reasoningEffort,
    execution: orch.executionOptions(
      workCwd,
      'read-only',
      runId,
      'judge',
      member.provider,
      true,
      member.model
    )
  }
  const startedAt = performance.now()
  onPhase?.({
    step: 'judge',
    phase: 'judge',
    provider: member.provider,
    role: 'judge',
    model: member.model,
    reasoningEffort: member.reasoningEffort,
    execution
  })
  try {
    const r = await orch.sendWithRoleContext(
      'jugement (panel)',
      'judge',
      member.provider,
      member.model,
      () => registry.send(member.provider, judgeMessages, opts, (c) => onDelta?.('judge', c.delta)),
      p.signal
    )
    imputerCout(cost, r, 'judge', member.provider, r.model ?? member.model)
    // Une réponse vide n'est pas un refus du juge : elle suit le chemin d'une panne.
    if (!r.text.trim()) throw new Error('le juge a rendu une réponse vide')
    // Un membre qui valide EN LISTANT des écarts vote DEFAUT : ses objections rejoignent
    // alors le verdict agrégé, donc le feedback de la réparation.
    const votesValide = lireVerdictJuge(verdictAvecObjectionsPortees(r.text))
    push({
      step: 'judge',
      provider: r.provider ?? member.provider,
      role: 'judge',
      model: r.model ?? member.model,
      text: r.text.trim(),
      tokens: r.usage ? r.usage.inputTokens + r.usage.outputTokens : undefined,
      costUsd: r.usage?.costUsd,
      usage: r.usage,
      detail: votesValide ? 'vote: VALIDE' : 'vote: DEFAUT',
      status: 'completed',
      durationMs: performance.now() - startedAt,
      execution
    })
    return { ok: votesValide, responded: true, text: r.text.trim() }
  } catch (error) {
    push({
      step: 'judge',
      provider: member.provider,
      role: 'judge',
      model: member.model,
      text: '',
      status: 'failed',
      evidence: evidenceDeLErreur(error),
      error: error instanceof Error ? error.message : String(error),
      durationMs: performance.now() - startedAt,
      execution
    })
    // Crashé : ne vote PAS. Il reste un juge prévu, donc un absent nommé.
    return { ok: false, responded: false, text: '' }
  }
}

async function consulterPanel(d: Dossier, requete: RequeteJuge): Promise<ReponseJuge> {
  const { orch, push, signal } = d.p
  const { judgeMembers } = requete
  const interrogerLesJuges = (membres: RoleBinding[]): Promise<Vote>[] =>
    membres.map((member) => voter(d, requete, member))
  const premiersVotes = await Promise.all(interrogerLesJuges(judgeMembers))
  // UNE relance du seul membre en panne, dans ce passage : `skills/judge/SKILL.md:62`.
  const aRappeler = signal?.aborted
    ? []
    : judgeMembers.filter((_, rang) => !premiersVotes[rang]?.responded)
  const results = [...premiersVotes, ...(await Promise.all(interrogerLesJuges(aRappeler)))]
  // Le seuil se calcule sur les juges PRÉVUS (renversement voulu, voir `quorum.ts`).
  // fix-ok: seuil borné aux répondants : test M1 rejoué sur a41081d6, vert à 1 VALIDE sur 3 juges prévus, absents jamais nommés.
  const responders = results.filter((r) => r.responded)
  const valideVotes = responders.filter((r) => r.ok).length
  const graphQuorum = orch.workflowDuRun()?.graph
    ? quorumForPhase(orch.workflowDuRun()!.graph!, 'judge')
    : undefined
  const issuePanel = issueDuPanel({
    prevus: judgeMembers.length,
    valides: valideVotes,
    refus: responders.length - valideVotes,
    ...(graphQuorum === undefined ? {} : { quorumDuGraphe: graphQuorum })
  })
  const reasons = responders.filter((r) => !r.ok && r.text).map((r) => r.text)
  d.avis.panneDesJuges = motifPanneDesJuges(issuePanel)
  const absentsNommes = noteDesAbsents(issuePanel)
  if (absentsNommes) push({ step: 'gate', role: 'gate', detail: absentsNommes })
  // Verdict AGRÉGÉ synthétique consommé par le gate ci-dessous. usage=undefined → le coût,
  // déjà ajouté par juge ci-dessus, n'est pas re-compté.
  const memoirePanel = verdictPanelPourMemoire(
    responders.map((r) => r.text),
    ''
  )
  const verdict = {
    text: verdictDuPanel(issuePanel, {
      // Quorum atteint : les objections des membres RESTENT dans le verdict (
      // tour 6ba33167-9b16-4dbb-8a5f-fd40207ed80e) au lieu d'etre reduites au mot VALIDE.
      verdictValide: verdictPanelValide(responders.map((r) => ({ text: r.text, ok: r.ok }))),
      raisons: reasons
    })
  }
  return { verdict, memoirePanel }
}

async function consulterJuge(
  { p, judgeProvider, judgeBinding }: Dossier,
  requete: RequeteJuge
): Promise<ReponseJuge> {
  const { orch, registry, onDelta, push, cost } = p
  const { judgeOptions, judgeMessages, judgeStartedAt, singleJudgeExecution } = requete
  let verdict: SendResult
  try {
    verdict = await orch.sendWithRoleContext(
      'verdict',
      'judge',
      judgeProvider,
      judgeOptions.model,
      () =>
        registry.send(judgeProvider, judgeMessages, judgeOptions, (c) =>
          onDelta?.('judge', c.delta)
        ),
      p.signal
    )
  } catch (error) {
    push({
      step: 'judge',
      provider: judgeProvider,
      role: 'judge',
      model: judgeBinding.model,
      text: '',
      prompt: requete.enveloppe(),
      status: 'failed',
      evidence: evidenceDeLErreur(error),
      error: error instanceof Error ? error.message : String(error),
      durationMs: performance.now() - judgeStartedAt,
      execution: singleJudgeExecution
    })
    p.signal?.throwIfAborted()
    throw error
  }
  imputerCout(cost, verdict, 'judge', judgeProvider, verdict.model ?? judgeBinding.model)
  return { verdict, memoirePanel: '' }
}

async function validerVerdict(
  d: Dossier,
  evidenceOk: boolean,
  requete: RequeteJuge,
  { verdict, memoirePanel }: ReponseJuge
): Promise<IssueValidation> {
  const { p, judgeProvider, judgeBinding, exec, questionsPoseesDuRun } = d
  const {
    workCwd,
    runId,
    push,
    onPhase,
    signal,
    etat: { travauxNonLivres }
  } = p
  const { judgeMembers, singleJudgeExecution, judgeStartedAt } = requete
  // Un reproche dont le propre `TEST:` du juge passe déjà dans la copie du run ne bloque plus.
  const rejeuDuJuge = await rejouerTestsDuJuge(verdict.text, workCwd)
  const noteDuRejeu = noteDuRejeuDuJuge(rejeuDuJuge.rejeux)
  if (noteDuRejeu) push({ step: 'gate', role: 'gate', detail: noteDuRejeu })
  if (rejeuDuJuge.texte !== verdict.text) verdict = { ...verdict, text: rejeuDuJuge.texte }
  signal?.throwIfAborted()
  const verdictDuJuge = lireVerdictJuge(verdictAvecObjectionsPortees(verdict.text))
  // Relayé, le juge n'est pas celui du réglage : sa calibration et ses leçons portent le vrai nom.
  const auteur = verdict.provider ?? judgeProvider
  const ok = consignerVerdict(
    { ...d, judgeProvider: auteur },
    evidenceOk,
    verdictDuJuge,
    verdict.text,
    memoirePanel
  )
  const { reservesDuJuge, defautsDeLaRelecture } = d.avis
  const examenDesQuestions = examinerQuestionsDuJuge({
    verdict: verdict.text,
    refusDuJuge: evidenceOk && !ok,
    objectionsBloquantes: objectionsDuJuge(verdict.text).length,
    travauxNonLivres: travauxNonLivres.size,
    panel: judgeMembers.length >= 2,
    dejaPosees: questionsPoseesDuRun
  })
  push({
    step: 'judge',
    provider: judgeMembers.length >= 2 ? undefined : auteur,
    role: judgeMembers.length >= 2 ? 'orchestrator' : 'judge',
    model: judgeMembers.length >= 2 ? undefined : (verdict.model ?? judgeBinding.model),
    text: verdict.text.trim(),
    tokens: verdict.usage ? verdict.usage.inputTokens + verdict.usage.outputTokens : undefined,
    costUsd: verdict.usage?.costUsd,
    usage: verdict.usage,
    detail: ok
      ? reservesDuJuge.length > 0
        ? 'validé avec réserves mineures'
        : defautsDeLaRelecture.length > 0
          ? 'relecture livrée, défauts relevés dans le travail relu'
          : 'validé'
      : 'défaut',
    prompt: judgeMembers.length >= 2 ? undefined : requete.enveloppe(),
    status: 'completed',
    durationMs: performance.now() - judgeStartedAt,
    execution:
      judgeMembers.length >= 2
        ? {
            phase: 'judge',
            agentId: 'judge:quorum',
            taskId: 'judge:quorum',
            groupId: 'judge:quorum',
            dependencyIds: judgeMembers.map((member) => `judge:${member.model ?? member.provider}`)
          }
        : singleJudgeExecution
  })

  // Gate final après verdict : le juge reste nécessaire, mais seulement sur un candidat ayant
  // déjà franchi le pré-gate local. Le juge est read-only, le signal local n'a donc pas changé.
  onPhase?.({ step: 'gate' })
  const g = evaluateClosure({
    // fix-ok: tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb — pre-gate deja passe, donc `red` ne
    // venait que du juge : il doublait chaque refus d'un faux « Échec déjà déclaré » (reparations 1-9).
    // Le refus reste bloquant : dodDuVerdict(false) rend toujours au moins une case non cochee.
    status: 'green',
    // fix-ok: tour 24e29815 — une case DoD muette cachait les objections du juge a la reparation et figeait le refus
    // Une question redevenue bloquante (trop longue, répétée, au-delà de 3) est NOMMÉE ici.
    dod: [...dodDuVerdict(ok, verdict.text), ...examenDesQuestions.dod],
    // Une sous-tache en echec ou sautee est du travail ANNONCE et non livre : elle bloque, et la
    // boucle de reparation ci-dessous s'en saisit comme de n'importe quel refus du gate.
    travauxNonLivres: [...travauxNonLivres]
  })
  push({
    step: 'gate',
    role: 'gate',
    detail: g.blocked ? `BLOQUÉ: ${g.reasons.join('; ')}` : 'clôture autorisée'
  })
  for (const note of examenDesQuestions.notes) push({ step: 'gate', role: 'gate', detail: note })
  pousserReservesDuJuge(d)
  return {
    valid: ok,
    gate: g,
    ...(examenDesQuestions.aPoser.length > 0 ? { questionsDuJuge: examenDesQuestions.aPoser } : {}),
    learningAttestations: attestJudgeApprovedLearning(
      exec.text,
      ok,
      runId,
      judgeMembers.length >= 2 ? 'judge-panel' : auteur,
      judgeMembers.length >= 2 ? undefined : (verdict.model ?? judgeBinding.model),
      workCwd,
      verdict.text
    )
  }
}

type ExecuterPhase = (phase: NodePhase) => Promise<void>

interface BudgetReparation {
  graphRecoveries?: number
  enforceSpend: boolean
  politique: ReturnType<typeof reparationsAutorisees>
  PLAFOND_DUR: number
  jusquAuVert: boolean
}

type Limites = Pick<
  NonNullable<OrchestrationResult['quote']>['limits'],
  'spendEnforcement' | 'maxRecoveries'
>

/** Même devis pour le droit de réparer et son plafond. Un graphe sans retour garde la priorité. */
export function budgetReparation(
  task: string,
  grapheBrut: WorkflowGraph | undefined,
  limites: Limites | undefined,
  bornee: boolean
): BudgetReparation {
  const graphRecoveries = grapheBrut ? recoveriesFromGraph(grapheBrut) : undefined
  const enforceSpend = limites?.spendEnforcement === 'blocking'
  const politique = reparationsAutorisees({
    mutation: isMutationTask(task),
    budgetBloquant: enforceSpend,
    ...(grapheBrut
      ? { retoursDuGraphe: graphRecoveries ?? 0 }
      : { retoursDuDevis: limites?.maxRecoveries ?? 1 })
  })
  const PLAFOND_DUR = plafondDurReparations(politique.reparations)
  const jusquAuVert = politique.reparations > 0 && !bornee
  return { graphRecoveries, enforceSpend, politique, PLAFOND_DUR, jusquAuVert }
}

/**
 * Reprend la session qui a écrit le build. Une panne est RENDUE, avec le rôle et sa cause ; un arrêt
 * demandé remonte. Le registre ne relaie pas une session reprise : aucun second agent ne répond.
 */
async function envoyerALaSessionDuBuild(
  p: Parcours,
  session: NonNullable<EtatExecution['sessionDuBuild']>,
  question: string,
  etiquette: string,
  arret?: AbortSignal
): Promise<SendResult | { echec: string }> {
  const { registry, conversationId, runId, roles, cost } = p
  const signal = arret ?? p.signal
  let reponse: SendResult
  try {
    reponse = await registry.send(session.provider, [{ role: 'user', content: question }], {
      ...session.options,
      resumeSessionId: session.id,
      ...(session.model ? { model: session.model } : {}),
      ...(arret
        ? {
            signal: session.options.signal
              ? AbortSignal.any([session.options.signal, arret])
              : arret
          }
        : {})
    })
  } catch (erreur) {
    signal?.throwIfAborted()
    if (conversationId) inscrireEchangeAuJournal({ fil: conversationId, runId, question })
    // La panne nomme le rôle et son binding, comme tout autre appel de modèle : sans ça, la trace
    // disait « panne pendant la réponse (spawn … ENOENT) » sans dire qui avait échoué (garde
    // `provider-failure-diagnosis.test.ts`, rouge sur main depuis l'ajout de cet échange — salvage).
    // La cause brute reste en tête, entre parenthèses : c'est elle que la trace et ses tests lisent.
    const message = erreur instanceof Error ? erreur.message : String(erreur)
    const explique = explainRoleFailure(
      etiquette,
      'subagent',
      {
        provider: session.provider,
        ...(session.model ? { model: session.model } : {}),
        message
      },
      roles.getBinding('subagent').provider
    )
    return { echec: `panne pendant la réponse (${message}) — ${explique}` }
  }
  imputerCout(cost, reponse, 'subagent', session.provider, reponse.model ?? session.model)
  if (conversationId)
    inscrireEchangeAuJournal({
      fil: conversationId,
      runId,
      question,
      reponse: reponse.text ?? ''
    })
  return reponse
}

async function interrogerLeBuild(
  { p }: Dossier,
  session: NonNullable<EtatExecution['sessionDuBuild']>,
  question: string
): Promise<{ reponse: string } | { echec: string }> {
  const { workCwd, aggregatedEvidence, signal } = p
  // Aucun mode lecture seule n'existe (`sandboxForPhase`) : « ne rien modifier » tient par
  // l'empreinte de la copie, prise avant et après la réponse.
  const avant = await captureWorkspaceMutationSnapshot(workCwd)
  signal?.throwIfAborted()
  const reponse = await envoyerALaSessionDuBuild(p, session, question, 'Échange avant réparation')
  if ('echec' in reponse) return { echec: `refus maintenu : ${reponse.echec}` }
  const delta: ExecutionEvidence[] = []
  await appendWorkspaceMutationEvidence(avant, workCwd, delta)
  const mutationsDeLaReponse = (reponse.executionEvidence ?? []).filter(
    (e) => e.kind === 'mutation'
  )
  if (mutationsDeLaReponse.length > 0 || delta.length > 0) {
    // La modification est réelle : elle rejoint les preuves du run, la réparation la verra.
    aggregatedEvidence.push(
      ...(mutationsDeLaReponse.length > 0 ? (reponse.executionEvidence ?? []) : delta)
    )
    return { echec: 'annulé : la réponse a modifié la copie de travail' }
  }
  return { reponse: reponse.text ?? '' }
}

function echangeMaintenu(push: Pousser, n: number, raison: string): false {
  push({ step: 'gate', role: 'gate', detail: `Échange ${n} — ${raison} — réparation normale.` })
  return false
}

async function echangerAvantReparation(d: Dossier, motifs: readonly string[]): Promise<boolean> {
  const {
    p: { push, etat },
    blocsDEchange,
    buildExec,
    echangesDuRun
  } = d
  const session = etat.sessionDuBuild
  const decision = decisionEchangeSansCause({
    motifs,
    echangesDuRun,
    sessionDuBuild: Boolean(session)
  })
  if (!decision.tenter || !session) {
    if (!decision.tenter && decision.motif)
      push({ step: 'gate', role: 'gate', detail: decision.motif })
    return false
  }
  const n = ++d.echangesDuRun
  push({
    step: 'gate',
    role: 'gate',
    detail: `Échange ${n} — tenté : refus « sans cause » seul sur ${decision.fichiers.join(', ')} — question à la session du build, sans réparation.`
  })
  const issue = await interrogerLeBuild(d, session, questionSansCause(decision.fichiers))
  if ('echec' in issue) return echangeMaintenu(push, n, issue.echec)
  const lignes = lignesDeCause(issue.reponse)
  if (lignes.length === 0)
    return echangeMaintenu(push, n, 'refus maintenu : la réponse ne donne aucune ligne de cause')
  blocsDEchange.push(blocDEchange(n, lignes))
  d.exec = buildExec()
  return true
}

async function echangerQuestionsDuJuge(d: Dossier, questions: readonly string[]): Promise<boolean> {
  const {
    p: { push, etat },
    blocsDEchange,
    buildExec,
    questionsPoseesDuRun,
    echangesDuRun
  } = d
  const session = etat.sessionDuBuild
  const empechement = empechementDEchange({ echangesDuRun, sessionDuBuild: Boolean(session) })
  if (empechement || !session) {
    if (empechement) push({ step: 'gate', role: 'gate', detail: empechement })
    return false
  }
  const n = ++d.echangesDuRun
  questionsPoseesDuRun.push(...questions)
  push({
    step: 'gate',
    role: 'gate',
    detail: `Échange ${n} — tenté : ${questions.length} question(s) du juge — question à la session du build, sans réparation.`
  })
  const issue = await interrogerLeBuild(d, session, questionsPourLeBuild(questions))
  if ('echec' in issue) return echangeMaintenu(push, n, issue.echec)
  const inutilisable = reponseInutilisable(issue.reponse)
  if (inutilisable) return echangeMaintenu(push, n, `refus maintenu : ${inutilisable}`)
  blocsDEchange.push(blocReponseAuJuge(n, questions, issue.reponse))
  d.exec = buildExec()
  return true
}

async function validerAvecEchanges(d: Dossier): Promise<IssueValidation> {
  const { push, signal } = d.p
  let r = await judgeAndGate(d)
  signal?.throwIfAborted()
  // Refus « sans cause » seul : une question au build, puis contrôle + juge dans CE passage.
  if (r.refusAvantJuge && (await echangerAvantReparation(d, r.gate.reasons))) {
    r = await judgeAndGate(d)
    signal?.throwIfAborted()
    push({
      step: 'gate',
      role: 'gate',
      detail: r.refusAvantJuge
        ? `Échange ${d.echangesDuRun} — refus maintenu : le contrôle refuse encore (${r.gate.reasons.join('; ')}) — réparation normale.`
        : `Échange ${d.echangesDuRun} — refus levé : la réponse du build nomme la cause ; le juge a statué sans nouveau build.`
    })
  }
  // Refus du juge fait UNIQUEMENT de questions (étape 2) : la réponse du build, puis le juge
  // rejuge dans CE passage. Un seul échange par refus : un nouveau refus va en réparation.
  if (r.questionsDuJuge && (await echangerQuestionsDuJuge(d, r.questionsDuJuge))) {
    const n = d.echangesDuRun
    r = await judgeAndGate(d)
    signal?.throwIfAborted()
    push({
      step: 'gate',
      role: 'gate',
      detail:
        r.valid && !r.gate.blocked
          ? `Échange ${n} — refus levé : le juge a validé après la réponse du build, sans nouveau build.`
          : `Échange ${n} — refus maintenu : ${r.refusAvantJuge ? 'le contrôle' : 'le juge'} refuse encore après la réponse du build — réparation normale.`
    })
  }
  return r
}

async function reparer(
  d: Dossier,
  executePipelinePhase: ExecuterPhase,
  budget: BudgetReparation,
  empreintesProtegees: Record<string, string | null>,
  attempt: number,
  gate: IssueValidation['gate']
): Promise<'interrompue' | 'reprise' | 'executee'> {
  const {
    p,
    avis: { lastJudgeText }
  } = d
  const { etat, phaseNommee, push, pousserContexte, workCwd, grapheBrut, signal } = p
  const { PLAFOND_DUR, jusquAuVert } = budget
  if (phaseNommee === 'judge') {
    push({
      step: 'gate',
      role: 'gate',
      detail:
        'aucune réparation : la demande nomme le juge seul, son verdict est la réponse — aucune autre phase ne se joue.'
    })
    return 'interrompue'
  }
  const phaseDeReparation: NodePhase = phaseNommee ?? 'build'
  // Une reprise n'est pas une primitive parallèle au graphe : elle REJOUE le vrai nœud (build,
  // ou la phase nommée), donc son panel, sa synthèse, sa concurrence et sa télémétrie.
  pousserContexte(
    `reparation:${attempt}`,
    `[RÉPARATION ${attempt}] Le gate a bloqué : ${gate.reasons.join('; ')}. Objections du juge : ${lastJudgeText || '(verdict vide)'}.${consigneTestsDuJuge(lastJudgeText)} Corrige le livrable et fournis une PREUVE d'outil (test rouge→vert / exit-code).`
  )
  // LE PASSAGE SE NOMME DANS LA TRACE : sans cette ligne, un run mort par epuisement ne
  // permet pas de compter ses rejeus apres coup (objection du juge).
  const ligneDuPassage = traceDuPassage(attempt, PLAFOND_DUR, jusquAuVert, phaseDeReparation)
  if (ligneDuPassage) push({ step: 'gate', role: 'gate', detail: ligneDuPassage })
  // Le nouveau passage doit recevoir le contexte complet, pas reprendre une session linéaire
  // qui ne contient ni le verdict du juge ni, dans le cas d'un panel, les autres membres.
  etat.prevSessionId = undefined
  const phasesJoueesAvantLePassage = etat.phasesJouees
  // Une réparation ne peut retirer un test protégé par un passage précédent.
  for (const [cle, empreinte] of Object.entries(empreintesTestsDuJuge(lastJudgeText, workCwd))) {
    if (empreintesProtegees[cle] == null) empreintesProtegees[cle] = empreinte
  }
  try {
    await executePipelinePhase(phaseDeReparation)
    // Le graphe reste la source de vérité après un rouge : le build de réparation est suivi de
    // toutes les étapes dessinées avant le nouveau juge (notamment clean), pas d'un raccourci
    // codé en dur build → judge. Une phase nommée n'a pas de graphe (`graphePourTache`) : elle
    // est seule rejouée.
    for (const phase of grapheBrut ? phasesApresBuildDeReparation(grapheBrut) : []) {
      await executePipelinePhase(phase)
    }
  } catch (erreur) {
    signal?.throwIfAborted()
    const motif = `Réparation ${attempt} interrompue (${
      erreur instanceof Error ? erreur.message : String(erreur)
    }) — le verdict et les objections du dernier passage restent ci-dessous.`
    gate.reasons.push(motif)
    push({ step: 'gate', role: 'gate', detail: motif })
    return 'interrompue'
  }
  d.exec = d.buildExec()
  if (etat.phasesJouees === phasesJoueesAvantLePassage) {
    push({
      step: 'gate',
      role: 'gate',
      detail: `Réparation ${attempt} déjà payée avant l’interruption : reprise de ses étapes, texte inchangé — aucun nouveau juge.`
    })
    return 'reprise'
  }
  return 'executee'
}

interface SuiviReparation {
  progres: EtatDeBoucleDeReparation
  etendueTranchee: boolean
  etenduePrecedente?: string
}

function deciderSuite(
  { p: { pousserContexte, push }, avis }: Dossier,
  budget: BudgetReparation,
  suivi: SuiviReparation,
  attempt: number,
  r: IssueValidation,
  verdictDuPassagePrecedent: string
): string | undefined {
  const { jusquAuVert, PLAFOND_DUR, politique } = budget
  const { lastJudgeText, lastJudgeMemoire, panneDesJuges } = avis
  const { gate } = r
  // Un refus avant jugement ne doit pas compter une deuxième fois le verdict précédent.
  if (!r.refusAvantJuge) {
    const etendueCourante = objectionDEtendue(lastJudgeText)
    const trancher = doitTrancherLEtendue({
      jusquAuVert,
      dejaTranchee: suivi.etendueTranchee,
      courante: etendueCourante,
      precedente: suivi.etenduePrecedente
    })
    suivi.etenduePrecedente = etendueCourante
    if (trancher && etendueCourante) {
      suivi.etendueTranchee = true
      pousserContexte('decisionEtendue', consigneDeDecisionDEtendue(etendueCourante))
      push({ step: 'gate', role: 'gate', detail: ligneDeDecisionDEtendue(etendueCourante) })
    }
  }
  const passage = deciderDuPassage({
    attempt,
    reparationsAccordees: politique.reparations,
    plafondDur: PLAFOND_DUR,
    motifPlafond: politique.motif,
    motifsCourants: gate.reasons,
    etat: suivi.progres,
    // Seule la note rendue DANS ce passage compte : un refus avant le juge laisse
    // `lastJudgeText` sur le verdict précédent.
    noteDuJuge: r.refusAvantJuge ? undefined : noteDuJuge(lastJudgeText),
    bundlePerime: mesureBundlePerime(process.cwd()),
    jusquAuVert,
    ...(panneDesJuges ? { panneDesJuges } : {}),
    // fix-ok: la boucle juge-réparation relançait un passage quand le juge rendait VALIDE avec les MÊMES réserves MINEUR (107 passages sur 109 après validation) ; arrêt décidé par le code, jamais par le juge
    // Un refus avant le juge laisse `lastJudgeMemoire` sur le verdict précédent : le comparer à
    // lui-même arrêtait la boucle en accusant un juge qui n'avait pas répondu.
    reservesMineuresFigees:
      !r.refusAvantJuge &&
      reservesMineuresFigees(attempt, lastJudgeMemoire, verdictDuPassagePrecedent)
  })
  suivi.progres = passage.etatSuivant
  return passage.arret
}

function conclureAuFrein(
  { avis, p: { push } }: Dossier,
  r: IssueValidation,
  arret: string
): IssueValidation {
  const { gate } = r
  const { lastJudgeText } = avis
  // Au frein du refus répété, des remarques mineures seules ne jettent pas le travail : il est
  // livré avec ses réserves (`reservesLivreesAuFrein`). Le refus doit venir du verdict SEUL.
  const refusDuVerdict = evaluateClosure({
    status: 'green',
    dod: dodDuVerdict(false, lastJudgeText),
    travauxNonLivres: []
  }).reasons
  const reservesAuFrein = reservesLivreesAuFrein({
    arret,
    verdictDuPassage: r.refusAvantJuge ? undefined : lastJudgeText,
    refusDuVerdictSeul:
      gate.reasons.length === refusDuVerdict.length &&
      gate.reasons.every((motif, i) => motif === refusDuVerdict[i])
  })
  if (reservesAuFrein.length > 0) {
    avis.reservesDuJuge = reservesAuFrein
    avis.sortDesReserves = 'au-frein'
    push({ step: 'gate', role: 'gate', detail: ligneDeLivraisonAuFrein(reservesAuFrein) })
    return { ...r, valid: true, gate: { blocked: false, reasons: [] } }
  }
  gate.reasons.push(arret)
  push({ step: 'gate', role: 'gate', detail: arret })
  return r
}

/**
 * Le scout reprend sa liste avec les remarques mineures du juge, une fois et sans nouveau juge
 * (`correction-reserves-scout.ts`). Une panne ou une sortie sans liste garde la version relue, ses
 * remarques écrites dessous : une correction ratée ne doit rien faire perdre.
 */
async function corrigerLesReserves(
  d: Dossier,
  executePipelinePhase: ExecuterPhase
): Promise<void> {
  const { p, avis } = d
  const { etat, phaseOutputs, push, pousserContexte, signal } = p
  const { reservesDuJuge } = avis
  if (reservesDuJuge.length === 0) return
  const listeRelue = texteRendu(d)
  const dernierTexte = etat.lastExecText
  const sortiesRelues = phaseOutputs.length
  const garderLaListeRelue = (raison: string): void => {
    phaseOutputs.splice(sortiesRelues)
    etat.lastExecText = dernierTexte
    d.exec = d.buildExec()
    push({
      step: 'gate',
      role: 'gate',
      detail: `Correction des remarques mineures abandonnée (${raison}) : la liste relue est gardée, les remarques sont écrites dessous.`
    })
  }
  pousserContexte('correctionReserves', consigneDeCorrection(reservesDuJuge))
  push({
    step: 'gate',
    role: 'gate',
    detail: `Correction des remarques mineures du juge (${reservesDuJuge.length}) : un passage de scout, sans nouvelle relecture.`
  })
  // Session neuve, comme une réparation : l'ancienne ne contient pas l'avis du juge.
  etat.prevSessionId = undefined
  const passagesAvant = etat.phasesJouees
  try {
    // Après une coupure, un passage déjà payé se consomme sans être rejoué : il a répondu à d'autres
    // remarques que celles-ci. On avance donc jusqu'au premier passage réellement joué.
    while (etat.phasesJouees === passagesAvant) await executePipelinePhase('scout')
  } catch (erreur) {
    signal?.throwIfAborted()
    garderLaListeRelue(erreur instanceof Error ? erreur.message : String(erreur))
    return
  }
  signal?.throwIfAborted()
  d.exec = d.buildExec()
  if (!correctionUtilisable(listeRelue, etat.lastExecText)) {
    garderLaListeRelue('le scout n’a pas rendu sa liste')
    return
  }
  avis.sortDesReserves = 'corrigees'
}

async function controlerEtPoursuivre(
  d: Dossier,
  executePipelinePhase: ExecuterPhase,
  budget: BudgetReparation,
  r: IssueValidation,
  empreintesProtegees: Record<string, string | null>
): Promise<IssueValidation> {
  const {
    p: { signal, graphePilote, task, push },
    avis
  } = d
  let valid = r.valid
  let gate = r.gate
  const actuelles = empreintesDesFichiers(Object.keys(empreintesProtegees))
  const motifsTest = motifsTestModifie(empreintesProtegees, actuelles)
  if (motifsTest.length > 0) {
    valid = false
    gate = { ...gate, blocked: true, reasons: [...gate.reasons, ...motifsTest] }
    for (const motif of motifsTest) push({ step: 'gate', role: 'gate', detail: motif })
  }
  if (!gate.blocked) {
    // Avant les étapes d'après le juge : elles lisent, et l'utilisateur reçoit, la liste corrigée.
    if (budget.politique.reparations > 0) await corrigerLesReserves(d, executePipelinePhase)
    const apresGate: NodePhase[] = graphePilote
      ? noeudsApresJuge(graphePilote)
          .map((id) => graphePilote.nodes.find((n) => n.id === id)?.phase)
          .filter((phase): phase is NodePhase => phase !== undefined)
      : phasesApresJugeHorsGraphe(task)
    // Un silence n'est pas une explication : quand la chaine ne se joue pas, la trace DIT laquelle
    // des deux causes a mordu (verdict non vert / aucun noeud learn declare).
    const motifSansChaine = motifChaineApresJugeNonJouee({
      noeudsDeclares: apresGate,
      gateBloque: false
    })
    if (motifSansChaine) push({ step: 'gate', role: 'gate', detail: motifSansChaine })
    // Piste 3 : le résultat validé part AVANT learn/salvage — voir shared/resultat-valide.ts.
    if (apresGate.length > 0) {
      push(
        etapeResultatValide(
          resultatAvecReservesDuJuge(texteRendu(d), avis.reservesDuJuge, avis.sortDesReserves)
        )
      )
    }
    for (const phaseApresGate of apresGate) {
      try {
        await executePipelinePhase(phaseApresGate)
      } catch (erreur) {
        signal?.throwIfAborted()
        push({
          step: 'exec',
          role: 'subagent',
          detail: `${phaseApresGate} impossible (${
            erreur instanceof Error ? erreur.message : String(erreur)
          }) — le verdict du run n'en est pas affecte`
        })
      }
    }
  }
  return { ...r, valid, gate }
}

async function validerAvecReparations(
  d: Dossier,
  executePipelinePhase: ExecuterPhase
): Promise<IssueValidation> {
  const { jugementPlan, push, graphePilote, signal } = d.p
  const budget = budgetReparation(
    d.p.task,
    d.p.grapheBrut,
    d.p.orch.deps.currentExecutionQuote?.()?.limits,
    process.env.AUTOWIN_REPARATION_BORNEE === '1'
  )
  if (budget.politique.motif) push({ step: 'gate', role: 'gate', detail: budget.politique.motif })
  const { PLAFOND_DUR, jusquAuVert, graphRecoveries, enforceSpend } = budget
  const suivi: SuiviReparation = {
    progres: { motifsPrecedents: [], refusIdentiquesConsecutifs: 0 },
    etendueTranchee: false
  }
  const empreintesProtegees: Record<string, string | null> = {}
  // Dans un plan, le coordinateur reçoit le premier résultat, sans échange ni capitalisation.
  let issue: IssueValidation | undefined
  if (jugementPlan) {
    const { valid, gate } = await judgeAndGate(d)
    issue = { valid, gate, learningAttestations: [] }
  } else {
    for (let attempt = 0; attempt <= PLAFOND_DUR || jusquAuVert; attempt++) {
      signal?.throwIfAborted()
      if (issue) {
        const action = await reparer(
          d,
          executePipelinePhase,
          budget,
          empreintesProtegees,
          attempt,
          issue.gate
        )
        if (action === 'interrompue') break
        if (action === 'reprise') continue
      }
      const precedent = attempt > 0 ? d.avis.lastJudgeMemoire : ''
      const examen = await validerAvecEchanges(d)
      signal?.throwIfAborted()
      issue = await controlerEtPoursuivre(
        d,
        executePipelinePhase,
        budget,
        examen,
        empreintesProtegees
      )
      if (!issue.gate.blocked) break
      const arret = deciderSuite(d, budget, suivi, attempt, issue, precedent)
      if (arret) {
        issue = conclureAuFrein(d, issue, arret)
        break
      }
    }
  }
  if (!issue) throw new Error('Aucun contrôle de clôture exécuté')
  const { gate } = issue
  if (gate.blocked && !jugementPlan) {
    const motifBloque = motifChaineApresJugeNonJouee({
      noeudsDeclares: graphePilote ? noeudsApresJuge(graphePilote) : [],
      gateBloque: true
    })
    if (motifBloque) push({ step: 'gate', role: 'gate', detail: motifBloque })
  }
  if (gate.blocked && enforceSpend && (graphRecoveries ?? 0) > 0) {
    gate.reasons.push(
      'Reprise automatique desactivee : une strategie nouvelle doit etre fournie avant un nouvel appel.'
    )
  }
  return issue
}

function resultatDuParcours(
  d: Dossier,
  { valid, gate, learningAttestations }: IssueValidation
): OrchestrationResult {
  const { p, avis, cheminDuLivrableEntierDuRun } = d
  const {
    orch,
    task,
    phaseOutputs,
    trace,
    etat: { failedTasks, skippedTasks },
    brain: { brainQuery, brainRetrievedAt, navigation, brainContext }
  } = p
  const { reservesDuJuge, sortDesReserves, lastJudgeText, dernierVerdictLu, defautsDeLaRelecture } =
    avis
  const notesBrainDeposees = p.outils.notesDeposees()
  return {
    task,
    // Les MINEUR gardés sur un `/scout` nommé suivent le résultat rendu (vide sinon).
    result: resultatAvecReservesDuJuge(
      texteRendu(d),
      valid && !gate.blocked ? reservesDuJuge : [],
      sortDesReserves
    ),
    valid,
    gateBlocked: gate.blocked,
    gateReasons: gate.reasons,
    phaseOutputs,
    // Le verdict SORT du run : sans ce champ il mourait dans `lastJudgeText` et n'atteignait
    // jamais le RUN.md, donc jamais la mémoire inter-runs.
    ...(lastJudgeText.trim() ? { judgeText: lastJudgeText.trim() } : {}),
    ...(lastJudgeText.trim() && dernierVerdictLu
      ? {
          verdictDuJuge: {
            ...dernierVerdictLu,
            // Le vote compte une remarque mineure comme un refus. Sans ce repère, le chat annonçait
            // « refusée » sous un VALIDE livré. Un DEFAUT écrit par le juge reste dit « refusée ».
            ...(reservesDuJuge.length > 0 && lireVerdictJuge(lastJudgeText)
              ? { avecReserves: true as const }
              : {})
          }
        }
      : {}),
    ...(valid && !gate.blocked && defautsDeLaRelecture.length > 0
      ? { defautsDuTravailRelu: [...defautsDeLaRelecture] }
      : {}),
    // Seulement si une étape a écrit quelque chose — un fichier vide n'est pas écrit.
    ...(phaseOutputs.some((sortie) => sortie.text.trim()) && cheminDuLivrableEntierDuRun()
      ? { livrableEntier: cheminDuLivrableEntierDuRun() }
      : {}),
    ...(learningAttestations.length ? { learningAttestations } : {}),
    ...(notesBrainDeposees > 0 ? { notesBrainDeposees } : {}),
    brainQuery,
    brainRetrievedAt,
    brainNavigation: navigation,
    brainInjectedChars: brainContext.length,
    costUsd: costOfTrace(trace),
    quote: orch.deps.currentExecutionQuote?.(),
    trace,
    failedTasks,
    skippedTasks
  }
}
