import { filtrerListeBrain, type Condenseur } from '../brain/brain-condenseur'
import { dossierDeLectureDuFil } from '../conversations/bascule-dossier-conversation'
import { avecDossierDuTour, dossierDuTourCourant } from '../chat/dossier-du-tour-courant'
import { existsSync, writeFileSync } from 'node:fs'
import { brainCorpusForWorkspace, scopeBrainRetrieval } from '../brain/brain-corpus-scope'
import { buildBrainOutcome, decideBrainQuery, type BrainQueryOutcome } from './brain-query-command'
import { demarrerBrainPerso, envDuBrainPerso, fusionnerListesBrain } from '../brain/brain-perso'
import { retrieveBrainContext } from '../brain/brain-retrieval'
import { type VerifyOutcome } from './verify-command'
import { refusAvecIssue } from '../chat/issue-de-refus'
import { rappelDesEchangesPasses } from '../consignes/rappel-conversations'
import type { VerificationAvantPublication } from '../runs/run-autoclose'
import type { AutowinOS } from '../app/os'
import type { ActiveChatTurns } from '../chat/active-chat-turns'
import type { CorbeilleDesConversations } from '../store/corbeille-conversations'
import { arreterLesTravauxDuFil } from '../gardes/arret-avant-suppression'
import type { Attachment, Message } from '../providers/types'
import type { RoleBinding } from '../profil/roles'
import { appendBrainTrace } from '../activity/brain-trace-spool'
import {
  blocMessagesPourTour,
  ecrireAUnFil,
  type ContexteFils
} from '../conversations/messages-entre-fils-app'
import type { CoordinateurDesPlans } from '../orchestration/plans-de-lots-app'
import { planTourneEncore } from '../git/git-apres-fil'
import { type TaskCreateDeps } from '../task-manager/task-create-command'
import { preparerVideoAMontrer } from './show-video-command'
import { preparerBlocAMontrer, type ReduireImage } from './montrer-bloc-command'
import { preparerReponseComposee } from './composer-reponse-command'
import type { PorteProd } from '../prod/prod-gate'
import type { GuichetProd } from '../prod/prod-guichet'
import type {
  TicketCreateRequest,
  TicketGetRequest,
  TicketUpdateRequest
} from '../ticket-providers/provider-contract'
import type { TicketItem, TicketListRequest, TicketSourceProfile } from '../../shared/tickets'
import { type AppDestination } from '../../shared/navigation'
import type { TraceStore } from '../activity/trace-store'
import type { DesktopController } from '../bureau/desktop-control'
import type {
  DemandeFermeture,
  EntreeRegistre,
  GesteElement,
  GesteTv,
  ResultatFermeture,
  ResultatGeste
} from '../bureau/hdesk-tv'
import type { AttenteArbre, ImageAvecArbre } from '../bureau/hdesk-arbre'
import type { DemandeCreationBureau, ResultatCreationBureau } from '../../shared/hdesk-gestion'
import type { ActionAgentNavigateur } from '../../shared/navigateur'
import {
  OutcomeLearningSupervisor,
  type OutcomeLearningResult
} from '../brain/outcome-learning-supervisor'
import { type IndependentLearningAttestation } from '../brain/outcome-learning-proposal'

// Le code libre du bus vit dans commands/*.ts (lot 5) ; ré-exporté pour les appelants.
export type { CommandSpec, CommandResult, AppSnapshot, PromptSnapshot, AppEvent } from './types'
import type { CommandSpec, CommandResult, AppSnapshot, PromptSnapshot, AppEvent } from './types'
import { DEFAULT_COMMAND_ANNOTATIONS } from './types'
export { ligneDeSkill, skillsInvocables } from './skills'
export {
  parseDisplayArg,
  listeEnvoyee,
  argumentAbsent,
  entierEnvoye,
  booleenEnvoye
} from './arguments'
import { parseDisplayArg } from './arguments'
export { demandeEcranReel } from './refus'
import { refusEcranReel, refusActionSansDemande, demandeEcranReel, assumeEcranReel } from './refus'
export { actionFingerprint } from './rejeu'
import {
  actionFingerprint,
  OUTILS_REFUSES_SI_REJEU_APRES_ECHEC,
  avecNoteDeRejeu,
  redactedArgs
} from './rejeu'
import type { RejeuConnu } from './rejeu'
export type { NavigateurDeLAgent, TerminalDeLAgent } from './navigateur-terminal'
import type { NavigateurDeLAgent, TerminalDeLAgent, OutilNavigateur } from './navigateur-terminal'
import { estOutilNavigateur } from './navigateur-terminal'
export {
  ORCHESTRATE_PHASES,
  isolateWatchdogPromptPaths,
  watchdogEvidenceIdentity
} from './orchestration-entrees'
export { circonstanceDePublication, restaurer } from './publication'
import type { MesureVerifiee } from './publication'

// Le catalogue vit dans commands/catalogue.ts (lot 2) ; ré-exporté pour les appelants.
export { CATALOG, TRANCHE_MESSAGE_LU } from './catalogue'
import { CATALOG } from './catalogue'

import { executerInterface } from './interface'
import { executerOrchestration } from './orchestration'
import { executerConversations } from './conversations'
import { executerApplication } from './application'
import { executerOutilsMetier } from './outils-metier'
import { executerMemoire } from './memoire'
import { executerFichiers } from './fichiers'
import { executerFils } from './fils'
import * as fichiersDuBus from './fichiers'
import * as verificationAvantPublication from './verification-avant-publication'
import * as verificationDuBus from './verification'
import * as editionIsolee from './edition-isolee'
import * as outilsBureauNavigateur from './outils-bureau-navigateur'
import * as instantanes from './instantanes'
import * as apprentissage from './apprentissage'

/**
 * Un fil touché depuis moins que ce délai est un destinataire d'`ecrire_a_un_fil`. Volontairement
 * distinct du seuil de rangement dans l'archive (`SEUIL_ARCHIVE_MS`, quelques jours) : ranger un fil
 * pour la mémoire ne doit retirer personne des messages entre fils.
 */
export const SEUIL_FIL_ACTIF_MS = 14 * 24 * 60 * 60 * 1000

export class AppCommandBus {
  /**
   * La vue d'OUVERTURE, et elle doit etre la meme que celle du renderer.
   *
   * Le renderer ouvre sur `accueil` ; laisser `chat` ici faisait diverger les deux cotes tant que
   * l'utilisateur n'avait pas navigue une premiere fois — un agent qui lisait `appState().tab`
   * croyait donc l'app sur le chat alors qu'elle affichait l'accueil. Verifie hors-modele par
   * `autowin-cdp-proof.mjs --verify-navigation`, qui compare exactement ces deux valeurs.
   */
  /** @internal */ tab: AppDestination = 'accueil'
  /** @internal */ traceStore?: TraceStore
  /** Hook de traçage (ledger) — chaque commande exécutée y laisse une ligne. */
  trace?: (name: string, args: Record<string, unknown>, ok: boolean) => void
  /** Conversation active (contexte posé par le chat) : les workflows créés s'y rattachent. */
  activeConversationId?: string
  /** Orchestrations en vol, par conversation : permet de STOPPER le sous-agent. */
  private readonly activeOrchestrations = new Map<string, AbortController>()
  /**
   * Rang d'appel des orchestrations, par conversation. L'AbortController n'est armé qu'APRÈS un
   * préambule asynchrone : deux lancements rapprochés sur la même conversation peuvent l'atteindre
   * dans l'ordre INVERSE de leur appel. Sans ce rang, le run le plus ANCIEN écrasait l'entrée du
   * plus récent, puis la supprimait dans son `finally` (la garde d'identité ne voit rien : l'entrée
   * courante est bien la sienne) → le bouton Stop du run en cours devenait un no-op silencieux.
   */
  /** @internal */ orchestrationRank = 0
  private readonly orchestrationRankByConv = new Map<string, number>()
  /** Le lancement que dédoublonne `activeOrchestrationByFingerprint`, par run. */
  private readonly empreintes = new WeakMap<AbortController, string>()

  /** Arme le Stop pour ce run — sauf si un lancement PLUS RÉCENT a déjà pris la place. */
  /** @internal */ claimOrchestration(
    convId: string,
    rank: number,
    controller: AbortController,
    fingerprint?: string
  ): void {
    if (fingerprint) this.empreintes.set(controller, fingerprint)
    if ((this.orchestrationRankByConv.get(convId) ?? 0) > rank) return
    this.orchestrationRankByConv.set(convId, rank)
    this.activeOrchestrations.set(convId, controller)
  }
  /** Déduplique un même lancement tant que son orchestration est encore en vol. */
  /** @internal */ readonly activeOrchestrationByFingerprint = new Map<
    string,
    Promise<{ path: string; reused: boolean } | undefined>
  >()
  /** Sérialise écriture → snapshot → journal : aucune autre conversation ne peut s'intercaler. */
  /** @internal */ editFileTail: Promise<void> = Promise.resolve()

  /**
   * Abort l'orchestration (sous-agent/juge) en cours pour une conversation.
   *
   * La RAISON est obligatoire, et ce n'est pas une politesse. Mesure : un run de 28 min
   * s'est termine par « [abort] claude CLI interrompu : raison non rapportee par l'appelant », et
   * l'application ne pouvait pas dire a l'utilisateur pourquoi son travail avait ete coupe. Le motif
   * existait UNE LIGNE plus haut chez l'appelant (`os:pilotChat:cancel` passe deja 'user' au tour de
   * chat) et il etait jete ici — or c'est CE signal-la que le provider observe.
   *
   * Rendre le parametre obligatoire plutot que facultatif est delibere : un defaut par defaut se
   * reintroduit au prochain appelant, en silence.
   */
  abortOrchestration(convId: string, reason: string): boolean {
    const controller = this.activeOrchestrations.get(convId)
    if (!controller) return false
    controller.abort(reason)
    return true
  }

  /**
   * Arrête le tour et le run du fil `id` avant sa suppression par l'agent. `appelant` est
   * le fil du tour qui supprime ; sans lui, le fil actif. S'il s'agit du même fil, le tour est coupé
   * SANS être attendu : il attend lui-même la fin de cet appel.
   */
  /** @internal */ arreterAvantSuppression(
    id: string,
    appelant: string | undefined
  ): Promise<void> {
    return arreterLesTravauxDuFil(
      id,
      { couperLeRun: (fil, motif) => this.abortOrchestration(fil, motif), tours: this.toursDeChat },
      id === (appelant ?? this.activeConversationId)
    )
  }

  /** Nombre d'orchestrations en vol : la relance automatique du moteur attend qu'il tombe à zéro. */
  orchestrationsEnVol(): number {
    return this.activeOrchestrations.size
  }

  /** Fils où un run repris après un redémarrage travaille, avec leur nombre de runs. */
  private readonly travauxRepris = new Map<string, number>()

  /**
   * Un run repris après un redémarrage travaille dans ce fil SANS tour de chat ni orchestration
   * enregistrée. Non déclaré ici, il passait pour inactif : un ordre d'un autre agent y lançait un
   * second agent sur le même travail. Rend le geste qui le retire, à appeler une fois le run fini.
   */
  suivreTravailRepris(convId: string): () => void {
    this.travauxRepris.set(convId, (this.travauxRepris.get(convId) ?? 0) + 1)
    let retire = false
    return () => {
      if (retire) return
      retire = true
      const reste = (this.travauxRepris.get(convId) ?? 1) - 1
      if (reste > 0) this.travauxRepris.set(convId, reste)
      else this.travauxRepris.delete(convId)
    }
  }

  /** Un run repris après un redémarrage travaille-t-il dans ce fil ? */
  travailReprisSurLeFil(convId: string): boolean {
    return this.travauxRepris.has(convId)
  }

  /** Un agent travaille-t-il dans ce fil, par un tour de chat, un run ou un run repris ? */
  filAuTravail(convId: string): boolean {
    return (
      this.tourDeChatActif?.(convId) === true ||
      this.orchestrationEnVolSurLeFil(convId) ||
      this.travailReprisSurLeFil(convId)
    )
  }

  /** Une orchestration tourne-t-elle sur ce fil ? L'état servi aux agents dit alors « en cours », pas « bloqué ». */
  orchestrationEnVolSurLeFil(convId: string): boolean {
    return this.activeOrchestrations.has(convId)
  }

  /**
   * Un travail tourne-t-il sur ce fil : tour de chat ou publication en vol, run (orchestration),
   * ou plan de lots dont il est le chef ? Lu par la passe d'archivage, qui ne range jamais un fil
   * occupé (`persistConversations`, option `filOccupe`).
   */
  filOccupe(convId: string): boolean {
    return (
      (this.conversationsEnVol?.() ?? []).includes(convId) ||
      this.activeOrchestrations.has(convId) ||
      planTourneEncore(this.plansDeLots?.planDuFil?.(convId))
    )
  }

  /**
   * Arrête le seul run dont sort une erreur non rattrapée, désigné par le signal qui l'a lancé
   * (`ExecutionSupervisor.currentOrigin`). Son `finally` peut ne jamais tourner : sans ce retrait, son
   * contrôleur resterait au registre, Stop n'agirait plus et la même demande s'y rattacherait sans fin.
   * Une erreur étrangère à tout run, ou sortie d'un run déjà fini ou remplacé, n'arrête rien.
   */
  arreterLeRunEnErreur(origine: AbortSignal | undefined): boolean {
    if (!origine) return false
    for (const [convId, controller] of this.activeOrchestrations) {
      if (controller.signal !== origine) continue
      this.clearOrchestration(convId, controller)
      const empreinte = this.empreintes.get(controller)
      if (empreinte) this.activeOrchestrationByFingerprint.delete(empreinte)
      controller.abort('erreur non rattrapée dans ce travail (détail dans crash.log)')
      return true
    }
    return false
  }

  /**
   * Enregistre une orchestration STOPPABLE dans le MÊME registre que le chemin `commands.ts` interne,
   * pour que `abortOrchestration(convId)` puisse la couper. Utilisé par le handler IPC direct
   * `os:orchestrate` (#2) qui, sinon, ne câblait aucun AbortController → bouton annuler no-op.
   * Retourne le controller dont il faut passer `.signal` à `runTask`. Toujours appeler
   * `clearOrchestration(convId)` en `finally`.
   */
  registerOrchestration(convId: string): AbortController {
    // Coupe une orchestration précédente laissée pendante sur la même conversation avant d'en armer une.
    // Le motif est DIT : c'est precisement l'hypothese que le diagnostic suggerait a l'utilisateur
    // (« verifie qu'un second lancement n'a pas interrompu le premier ») sans pouvoir la confirmer.
    this.activeOrchestrations
      .get(convId)
      ?.abort('remplacee par un nouveau lancement sur la meme conversation')
    const controller = new AbortController()
    this.claimOrchestration(convId, ++this.orchestrationRank, controller)
    return controller
  }

  /**
   * Retire l'orchestration du registre (à appeler en finally). Ne supprime QUE si l'entrée courante
   * est bien CE controller : si un run plus récent (même conversation) l'a remplacé entre-temps, on
   * ne doit pas effacer son entrée (sinon son cancel deviendrait un no-op silencieux). (Corrector #2.)
   */
  clearOrchestration(convId: string, controller?: AbortController): void {
    if (controller && this.activeOrchestrations.get(convId) !== controller) return
    this.activeOrchestrations.delete(convId)
    this.orchestrationRankByConv.delete(convId)
  }

  setTraceStore(traceStore: TraceStore): void {
    this.traceStore = traceStore
  }

  /** Corps : `commands/apprentissage.ts` (lot 6). */
  observeOutcomeLearning(input: {
    conversationId: string
    turnId: string
    runId: string
    resultText: string
    valid: boolean
    gateBlocked: boolean
    gateReasons: string[]
    reused: boolean
    evidence: import('../providers/types').ExecutionEvidence[]
    model?: string
    role?: string
    terminalClass?: 'delivered' | 'defect' | 'external' | 'expected-negative' | 'indeterminate'
    proposalAttestations?: IndependentLearningAttestation[]
  }): Promise<OutcomeLearningResult | undefined> {
    return apprentissage.observeOutcomeLearning(this, input)
  }

  /**
   * SKILL `save` INTÉGRÉE AU WORKFLOW (demande utilisateur du 14/08) : après un run VERT dont la
   * publication Git est acquise, l'app propose la mise à jour de l'EMPREINTE du dépôt — dans une
   * conversation VISIBLE, jamais en tâche muette. Câblé tardivement depuis index.ts (le runtime des
   * conversations n'existe pas encore quand le bus est construit), même motif que les fermetures
   * Tickets ci-dessous. Absent → aucun save, jamais d'erreur.
   */
  onRunVertPublie?: (resume: { task: string; publishedCommitSha: string }) => void

  /**
   * La corbeille des conversations, câblée depuis index.ts. Absente -> supprimer un fil est REFUSÉ :
   * jamais d'effacement définitif à la place d'une mise en corbeille.
   */
  corbeille?: Pick<CorbeilleDesConversations, 'jeter' | 'jeterLot'>

  /**
   * Redemarrage REEL de l'application, cable tardivement depuis index.ts (le bus ne connait ni
   * Electron ni le lanceur dev). Absent -> `restart_app` annonce l'indisponibilite au lieu de
   * promettre une relance qui n'arrivera pas.
   */
  redemarrerApp?: () => void

  /**
   * Conversations dont un tour de chat est EN VOL, câblé depuis index.ts. Absent -> `restart_app`
   * ne voit que les orchestrations et garde son redémarrage immédiat.
   */
  conversationsEnVol?: () => string[]

  /**
   * Les tours de chat en vol, câblés depuis index.ts : `remove_conversation(s)` les coupe avant de
   * supprimer, comme le fait l'écran (`arret-avant-suppression.ts`). Absent -> seul le
   * run du fil est coupé.
   */
  toursDeChat?: Pick<ActiveChatTurns, 'abort' | 'abortAndWait'>

  /**
   * FILE DE REDÉMARRAGE (`relance-auto-moteur.ts`, `mettreEnFile`) : relance au prochain repos, après
   * préavis. Rend `false` si la file n'existe pas (version installée, relance auto désactivée).
   * Conv-304, tour 48eb0f5b-a0df-4028-876a-557d9c7e88eb : sans elle, `restart_app` coupait
   * et l'agent a renvoyé le choix à l'utilisateur au lieu de redémarrer.
   */
  redemarrerAuRepos?: (demande: { cause: string; avantRelance?: () => void }) => boolean

  /**
   * Relance qui attend un repos pour charger du code déjà écrit ; `null` ou absent : l'app est à jour,
   * ou cette instance n'a pas de file. Lu par `snapshotForPrompt` (`appEnRetard`).
   */
  relanceEnAttente?: () => { demarreLe: number; attendDepuis: number } | null

  /** La fermeture interdit aussi le premier lancement d'un plan. */
  fermetureEngagee?: () => boolean

  /**
   * Fermeture d'un bureau caché (`bureau_cache_fermer`), câblée tardivement depuis index.ts sur
   * `fermerHdesk` : le bus ne connaît pas le chemin des scripts de l'app installée. Absent ->
   * l'outil annonce l'indisponibilité au lieu de prétendre avoir fermé.
   */
  fermerBureauCache?: (demande: DemandeFermeture) => Promise<ResultatFermeture>

  /**
   * Outils `bureau_cache_lancer / observer / agir`, câblés depuis index.ts sur
   * `creerBureau`, le processus de capture et `agirHdesk`. `ficheBureauCache` lit la fiche du
   * registre : observer et agir refusent un bureau sans fiche ou d'un autre fil. Absents -> l'outil
   * annonce l'indisponibilité.
   */
  lancerBureauCache?: (demande: DemandeCreationBureau) => Promise<ResultatCreationBureau>
  /**
   * L'image, et l'arbre d'accessibilité en texte quand il a pu être lu (hdesk-arbre.ts) ; `racine` = ne
   * lire qu'une zone de l'arbre ; `attente` = attendre un élément, un texte ou une fenêtre avant la capture.
   */
  observerBureauCache?: (
    id: string,
    racine?: string,
    attente?: AttenteArbre
  ) => Promise<ImageAvecArbre>
  /** Réduit une image trop lourde pour le fil (`montrer_bloc`). Absent -> l'outil la refuse. */
  reduireImage?: ReduireImage
  agirBureauCache?: (geste: GesteTv | GesteElement) => Promise<ResultatGeste>
  ficheBureauCache?: (id: string) => EntreeRegistre | undefined

  /**
   * Outils `navigateur_*` (lot 4/5), câblés depuis index.ts sur
   * `gestionnaireNavigateur()` : redemandé à CHAQUE appel, la fenêtre principale rouverte en porte
   * un neuf. Absent, ou `null` (fenêtre fermée) -> l'outil annonce l'indisponibilité.
   */
  navigateur?: () => NavigateurDeLAgent | null

  /**
   * Outil `terminal_lire` (lot 3/3), câblé depuis index.ts sur `gestionnaireTerminal()`.
   * Absent, ou `null` -> l'outil annonce l'indisponibilité.
   */
  terminal?: () => TerminalDeLAgent | null

  /**
   * Lance un VRAI tour dans une conversation NOMMEE, cable tardivement depuis index.ts sur la
   * meme capacite que les taches planifiees (`runPrompt`). Absent -> `chat_send` refuse la
   * destination au lieu de faire croire qu'un fil a recu le message.
   */
  lancerDansConversation?: (
    conversationId: string,
    prompt: string,
    /** Choix imposé à ce tour, effort compris. Sinon le chat résout le modèle du fil. */
    binding?: RoleBinding,
    /** Images jointes au message (`chat/images-jointes-par-chemin.ts`). */
    images?: readonly Attachment[]
  ) => Promise<{ ok: boolean; turnId?: string; error?: string }>

  /** Existence REELLE d'une conversation, cablee depuis index.ts. */
  conversationExiste?: (conversationId: string) => boolean

  /**
   * Un tour de chat tourne-t-il REELLEMENT dans cette conversation ? Cable tardivement depuis
   * index.ts sur `activeChatTurns`, la meme autorite que la sonde du renderer. Absent -> aucune
   * conversation n'est declaree en vol (fail-closed : on ne PROMET pas une vie qu'on ne sait pas
   * verifier).
   */
  tourDeChatActif?: (conversationId: string) => boolean

  /** L'app contrôle-t-elle ou envoie-t-elle le travail de ce fil, son tour fini ? Câblé tardivement. */
  publicationEnVol?: (conversationId: string) => boolean

  /**
   * Coordinateur des plans de lots, câblé tardivement depuis index.ts. Absent -> refus.
   * `lancerParOrdre` : l'ordre d'un chef vers un lot bloqué vaut relance du lot.
   */
  plansDeLots?: Pick<CoordinateurDesPlans, 'outil' | 'lancerParOrdre'> &
    Partial<
      Pick<
        CoordinateurDesPlans,
        | 'plans'
        | 'planDuFil'
        | 'lancerApresDemarrage'
        | 'reprendreApresRedemarrage'
        | 'noterControleDesLots'
        | 'filsEnControleFinal'
      >
    >

  /**
   * Le Task Manager (stockage, minuteur, rafraîchissement de l'écran), câblé TARDIVEMENT depuis
   * index.ts : le minuteur n'existe qu'après la construction du bus. Absent -> `task_create` refuse.
   */
  taskManager?: TaskCreateDeps

  /**
   * Condensé des notes lues par `brain_read` (`brain-condenseur.ts`), câblé depuis
   * index.ts. Absent -> la note part entière, comme avant.
   */
  condenseurBrain?: Condenseur

  constructor(
    /** @internal */ readonly os: AutowinOS,
    /** @internal */ readonly broadcast: (e: AppEvent) => void,
    /** @internal */ readonly onChat?: (
      provider: string | undefined,
      role: string | undefined,
      msg: string
    ) => Promise<string>,
    private readonly isCommandEnabled: (name: string) => boolean = () => true,
    private readonly retrieveBrain: typeof retrieveBrainContext = retrieveBrainContext,
    /**
     * Sources Tickets configurées, relues à CHAQUE appel : le modèle nomme au plus un `sourceId`,
     * jamais un profil. Défaut vide → `ticket_create` refusera en disant de configurer une source.
     */
    /** @internal */ readonly listTicketSources: () => readonly TicketSourceProfile[] = () => [],
    /** Créateur réel, câblé depuis index.ts. Absent → la commande annonce l'indisponibilité. */
    /** @internal */ readonly createTicket?: (request: TicketCreateRequest) => Promise<TicketItem>,
    /** Lecture réelle des tickets, câblée depuis index.ts. Absente → la commande annonce l'indisponibilité. */
    /** @internal */ readonly listTickets?: (
      request: TicketListRequest
    ) => Promise<{ items: TicketItem[]; hasMore: boolean; cursor?: string }>,
    /** Lecture d'UNE fiche par id, câblée depuis index.ts. */
    /** @internal */ readonly getTicket?: (request: TicketGetRequest) => Promise<TicketItem>,
    /** Controle Windows local, reserve aux commandes explicites du chat. */
    /** @internal */ readonly desktop?: DesktopController,
    /** Retour réel vers une fiche existante, câblé depuis index.ts. */
    /** @internal */ readonly updateTicket?: (request: TicketUpdateRequest) => Promise<TicketItem>,
    /**
     * Chemin de `sqlcmd`, résolu au démarrage. Absent → `sql_query` annonce l'indisponibilité au lieu
     * de tenter un binaire inexistant.
     *
     * Ajouté EN DERNIER lors de la fusion de `main` : les paramètres de ce constructeur sont
     * positionnels, donc l'insérer avant `desktop`/`updateTicket` aurait décalé tous les sites d'appel
     * de l'amont — mes valeurs auraient pris la place des leurs, sans que le typage s'en plaigne
     * forcément.
     */
    private readonly sqlcmdPath?: string,
    /** Ledger causal des leçons de run. Dernier paramètre pour préserver les appels positionnels. */
    /** @internal */ readonly outcomeLearning?: OutcomeLearningSupervisor,
    /**
     * LE POINT DE PASSAGE DE PRODUCTION (`prod-gate.ts`). Absent → rien ne change : les gardes
     * historiques s'appliquent seules. Présent → il décide, AVANT toute connexion, si la cible exige
     * une autorisation saisie par l'utilisateur.
     *
     * Ajouté en DERNIER, comme `sqlcmdPath` avant lui et pour la même raison : les paramètres de ce
     * constructeur sont positionnels, l'insérer plus haut décalerait silencieusement les appels.
     */
    /** @internal */ readonly porteProd?: PorteProd,
    /**
     * LE GUICHET (`prod-guichet.ts`) : au refus de la porte, il ouvre l'écran de saisie chez
     * l'utilisateur et attend le jeton, puis le geste est rejoué. Absent → le refus part tel quel.
     * Positionnel lui aussi, donc ajouté APRÈS `porteProd`.
     */
    /** @internal */ readonly guichetProd?: GuichetProd
  ) {}

  /**
   * Le signal d'arret du TOUR DE CHAT en cours sur une conversation, cable depuis `index.ts`.
   *
   * Propriete assignable plutot que parametre du constructeur : celui-ci est POSITIONNEL, et son
   * propre commentaire (cf. `sqlcmdPath`) rappelle qu'y inserer un argument decale silencieusement
   * tous les sites d'appel de l'amont.
   *
   * Non cable -> `undefined` -> comportement d'avant, a l'identique : la commande n'est bornee que
   * par son horloge. C'est ce qui rend ce branchement sur : il ne peut rien casser par son absence.
   */
  signalDuTour?: (conversationId: string) => AbortSignal | undefined

  /**
   * Chemin de `sqlcmd`, choisi AU MOMENT DE L'APPEL et non au demarrage.
   *
   * DEFAUT VECU (2026-09-02) : `sqlcmd` etait absent du poste, donc `sql_query` repondait
   * « non localise sur ce poste ». Installe puis ajoute au PATH utilisateur, il restait INVISIBLE :
   * une modification du PATH ne se propage jamais aux processus deja lances, et le redemarrage passe
   * par le lanceur, qui herite de l'ancien environnement. Le chemin resolu une seule fois au
   * demarrage etait donc DEFINITIVEMENT vide pour toute la vie du process.
   *
   * `AUTOWIN_SQLCMD_BIN` (rechargeable a chaud, cf. `env-reload.ts`) permet de DESIGNER le binaire
   * sans redemarrer — meme motif que `CODEX_BIN`. L'existence du fichier
   * est verifiee : un reglage qui pointe a cote doit laisser la main a la resolution par le PATH,
   * jamais faire echouer l'appel sur un binaire fantome.
   */
  /** @internal */ cheminSqlcmd(): string | undefined {
    const designe = process.env.AUTOWIN_SQLCMD_BIN?.trim()
    if (designe && existsSync(designe)) return designe
    return this.sqlcmdPath
  }

  /**
   * Prépare l'index du rappel AVANT le tour. `rappelPourDemande` est synchrone : il ne doit pas construire lui-même
   * l'index (plusieurs secondes sur le fil principal). La construction se fait par tranches ; le tour attend ici,
   * l'interface reste libre. Une fois prêt, cet appel ne coûte rien.
   */
  prechaufferRappel(): Promise<void> {
    return this.os.conversations.prechaufferIndex()
  }

  /**
   * Les echanges passes que la demande suppose connus, prets a etre injectes dans le tour.
   *
   * Passe par le bus plutot que d'exposer le store : l'appelant (`agent-pilot`) n'a pas a connaitre
   * la forme des conversations pour poser une question aussi simple que « de quoi parle-t-on ».
   */
  rappelPourDemande(demande: string | undefined, conversationCouranteId?: string): string {
    try {
      // Le fournisseur de la conversation COURANTE borne le rappel : on ne rappelle que ce qui a
      // deja ete servi par lui. Inconnu -> aucun rappel (voir `rappelDesEchangesPasses`).
      const courante = conversationCouranteId
        ? this.os.conversations.get(conversationCouranteId)
        : undefined
      return rappelDesEchangesPasses(
        this.os.conversations,
        demande,
        conversationCouranteId,
        courante?.provider,
        courante?.projectPath ?? undefined
      )
    } catch {
      // Un rappel est un CONFORT : s'il echoue, le tour doit partir quand meme. L'inverse ferait
      // dependre chaque message d'une commodite.
      return ''
    }
  }

  catalog(): CommandSpec[] {
    return CATALOG.filter((command) => this.isCommandEnabled(command.name)).map((command) => ({
      ...command,
      annotations:
        command.annotations ??
        (command.name === 'get_state'
          ? { ...DEFAULT_COMMAND_ANNOTATIONS, readOnlyHint: true, idempotentHint: true }
          : DEFAULT_COMMAND_ANNOTATIONS)
    }))
  }

  /** Corps : `commands/instantanes.ts` (lot 6). */
  snapshot(jalon?: (nom: string) => void): Promise<AppSnapshot> {
    return instantanes.snapshot(this, jalon)
  }

  /** Corps : `commands/instantanes.ts` (lot 6). */
  /** @internal */ jalonne<T>(
    jalon: ((nom: string) => void) | undefined,
    nom: string,
    lecture: () => T
  ): T {
    return instantanes.jalonne<T>(jalon, nom, lecture)
  }

  /*
   * LA CONSIGNE SE DIT UNE FOIS PAR TRAVAIL, PAS A CHAQUE TOUR.
   *
   * Defaut vecu le 2026-09-04 (« je passe ma vie a /salvage »). Ce champ etait pose des que la file
   * n'etait pas vide, donc REPETE a chaque tour, dans chaque conversation, tant que l'utilisateur
   * n'avait pas tout trie. Ce n'etait meme plus lui qui decidait d'ecrire `/salvage` : l'application
   * le lui remettait sous le nez indefiniment. Une consigne qui revient sans fin n'est plus une
   * consigne, c'est un bruit de fond — et on finit par la lire en diagonale, ce que le commentaire
   * d'origine redoutait deja pour une regle permanente.
   *
   * La consigne parle donc au moment ou elle APPREND quelque chose : un travail JAMAIS annonce. Un
   * travail deja presente et laisse de cote est une decision prise, on ne la redemande pas. Un
   * travail NOUVEAU rouvre la bouche, pour lui et pour ceux qui l'accompagnent — l'apercu reste
   * complet, car trier un travail sans voir ses voisins est ce qui produisait les balayages
   * partiels.
   *
   * La memoire est volontairement EN MEMOIRE : au redemarrage, l'application redit une fois ce qui
   * reste. Se taire pour toujours serait le defaut inverse, et le pire des deux.
   */
  /** @internal */ readonly travauxDejaAnnonces = new Set<string>()

  /** Corps : `commands/instantanes.ts` (lot 6). */
  /** @internal */ travauxNonAnnonces(
    travaux: Array<{ agentId: string; date: string; fichiers: string[] }>
  ): Array<{ agentId: string; date: string; fichiers: string[] }> {
    return instantanes.travauxNonAnnonces(this, travaux)
  }

  /** Corps : `commands/instantanes.ts` (lot 6). */
  snapshotForPrompt(
    jalon?: (nom: string) => void,
    conversationId?: string
  ): Promise<PromptSnapshot> {
    return instantanes.snapshotForPrompt(this, jalon, conversationId)
  }

  /**
   * REGISTRE DES APPELS DU TOUR — contre le rejeu à l'identique.
   *
   * Mesure du 2026-09-09 sur les 331 fichiers de `causal-trace` : 761 appels d'outils ont été
   * ré-émis avec des arguments STRICTEMENT identiques dans la même conversation, sur 112
   * conversations (une sur trois). Écart médian entre l'appel et son rejeu : 1 à 2 appels — donc
   * du rejeu immédiat, pas de l'oubli lointain. La constitution l'interdit déjà en prose
   * (« ne jamais re-tenter à l'identique en aveugle ») ; la prose n'a pas suffi, d'où ce registre.
   *
   * Il ne BLOQUE pas par défaut, et c'est délibéré : `desktop_observe` réémis après une édition est
   * LÉGITIME (l'écran a changé), et un cache aveugle casserait la boucle « j'édite → je regarde ».
   * On se contente donc de faire SAVOIR au modèle qu'il rejoue. Une seule famille est refusée :
   * l'édition déjà REFUSÉE puis renvoyée telle quelle — là le rejeu ne peut rien produire d'autre
   * que le même refus (38 rejeux d'`Edit` et 22 d'`edit_file` mesurés, écart médian 1, 100 % dans
   * le même tour).
   *
   * La portée est le TOUR, pas la conversation : au tour suivant l'utilisateur a parlé, le monde a
   * pu changer, et refaire le même appel redevient légitime.
   */
  private registreDuTour?: { turnId: string; appels: Map<string, RejeuConnu> }

  /** Tours dont la capture d'ecran reel a deja ete refusee une fois (voir `refusEcranReel`). */
  private tourEcranReelRefuse?: string

  /** Idem pour `desktop_act` : compteur distinct, une observation n'arme pas un clic. */
  private tourActionReelleRefusee?: string

  /** Vrai si ce tour a deja recu le refus : on ne facture pas la friction deux fois. */
  private ecranReelDejaRefuse(turnId?: string): boolean {
    const cle = turnId ?? 'sans-tour'
    if (this.tourEcranReelRefuse === cle) return true
    this.tourEcranReelRefuse = cle
    return false
  }

  /** Enregistre l'appel et rend ce qu'on savait déjà de lui, ou `undefined` si c'est un premier. */
  private noterAppelDuTour(turnId: string, empreinte: string): RejeuConnu | undefined {
    if (this.registreDuTour?.turnId !== turnId) {
      this.registreDuTour = { turnId, appels: new Map() }
    }
    const connu = this.registreDuTour.appels.get(empreinte)
    if (connu) {
      connu.occurrences += 1
      return connu
    }
    this.registreDuTour.appels.set(empreinte, { occurrences: 1, refuse: false })
    return undefined
  }

  /** Referme l'appel : c'est l'issue qui décide si un rejeu ultérieur sera refusé. */
  private cloreAppelDuTour(turnId: string, empreinte: string, ok: boolean): void {
    if (this.registreDuTour?.turnId !== turnId) return
    const connu = this.registreDuTour.appels.get(empreinte)
    if (connu) connu.refuse = !ok
  }

  /** Exécute une commande nommée, mute l'app, diffuse le changement. */
  /**
   * LE DOSSIER DE TRAVAIL DE CE TOUR — celui range sur la conversation, sinon le dossier global.
   *
   * Toutes les commandes qui touchent au disque passent par ici (`run`, `read_file`, `list_files`,
   * `find_in_files`, `create_file`, `move_file`, `delete_file`, `edit_file`, `verify`, Brain...).
   * Avant le 2026-09-16 elles lisaient `os.executionWorkspace`, fige au demarrage de l'app : une
   * conversation rangee sur un projet voyait son chat partir dans le bon dossier (corrige le
   * 2026-09-08) mais ses commandes agir dans un AUTRE — `delete_file` supprimait le fichier du
   * mauvais depot. Hors de tout tour (appel IPC direct), le repli est le dossier global : le
   * comportement d'avant, a l'identique.
   */
  /** @internal */ get workspaceDuTour(): string {
    return dossierDuTourCourant() ?? this.os.executionWorkspace
  }

  /**
   * Le dossier range sur la conversation quand il designe un dossier REEL, sinon le dossier global.
   * Meme regle que le tour de chat (`dossierDeLectureDuFil`) : un libelle de categorie ou un
   * dossier disparu ne pilote rien. Lecture defensive : plusieurs tests montent un `os` partiel.
   */
  private dossierRangeSur(conversationId?: string): string {
    const range = conversationId
      ? this.os.conversations?.get?.(conversationId)?.projectPath
      : undefined
    return dossierDeLectureDuFil(range, this.os.executionWorkspace)
  }

  /**
   * Les fils vus par `ecrire_a_un_fil`. Actif = connu ET touché depuis moins de
   * `SEUIL_FIL_ACTIF_MS` ; lu dans les résumés (fils rangés dans l'archive compris), sans charger d'archive.
   * Le dossier d'un fil suit la même règle que son tour (`dossierRangeSur`).
   */
  /** @internal */ contexteDesFils(maintenant = Date.now()): ContexteFils {
    const actifs = new Map<string, true>()
    for (const c of this.os.conversations?.listResumes?.() ?? []) {
      if (typeof c.updatedAt === 'number' && maintenant - c.updatedAt < SEUIL_FIL_ACTIF_MS)
        actifs.set(c.id, true)
    }
    // Le chef d'un lot, lu dans les plans : un lot peut travailler dans un autre dépôt que son chef.
    const chefDuLot = (fil: string): string | undefined => {
      const p = this.plansDeLots?.planDuFil?.(fil)
      return p?.role === 'enfant' ? p.plan.chef : undefined
    }
    return {
      estActif: (fil) => actifs.has(fil),
      filsActifs: () => [...actifs.keys()],
      dossierDe: (fil) => (actifs.has(fil) ? this.dossierRangeSur(fil) : undefined),
      lienDePlan: (x, y) => chefDuLot(y) === x || chefDuLot(x) === y,
      estLeChefDe: (chef, lot) => chefDuLot(lot) === chef
    }
  }

  /**
   * Un message écrit par l'APP au nom du fil `de` (compte rendu d'un lot au fil chef) :
   * mêmes règles que `ecrire_a_un_fil` (même dépôt, bornes, doublon), sans tour lancé.
   */
  ecrireDepuisLeFil(de: string, a: string, texte: string): void {
    ecrireAUnFil({ destinataire: a, texte, nature: 'info' }, { fil: de }, this.contexteDesFils())
    this.broadcast({ type: 'refresh', scope: 'messages-fils' })
  }

  /** Le fil répond-il en page React (`Conversation.uiGenerative`, interrupteur de la saisie) ? */
  pageReactDuFil(conversationId: string): boolean {
    return this.os.conversations?.get?.(conversationId)?.uiGenerative === true
  }

  /**
   * Bloc « messages d'autres fils » remis en tête du tour de `conversationId`. Un
   * CONFORT, comme `rappelPourDemande` : une panne rend '' et le tour part quand même.
   */
  messagesDesFilsPourTour(conversationId?: string): string {
    const bloc = blocMessagesPourTour(conversationId)
    if (bloc) this.broadcast({ type: 'refresh', scope: 'messages-fils' })
    return bloc
  }

  async exec(
    name: string,
    args: Record<string, unknown> = {},
    conversationId?: string,
    bindingOverride?: RoleBinding,
    turnId?: string,
    /** Signe de vie d'une commande LONGUE, relaye tel quel au fil (voir `verify-battement`). */
    onProgress?: (text: string) => void
  ): Promise<CommandResult> {
    // Le dossier est POSE pour la duree de cet appel (et de ses `await`), jamais dans un champ
    // partage : deux tours paralleles ranges dans deux projets se voleraient le dossier.
    return avecDossierDuTour(this.dossierRangeSur(conversationId), () =>
      this.execDansLeDossierDuTour(name, args, conversationId, bindingOverride, turnId, onProgress)
    )
  }

  private async execDansLeDossierDuTour(
    name: string,
    args: Record<string, unknown> = {},
    conversationId?: string,
    bindingOverride?: RoleBinding,
    turnId?: string,
    onProgress?: (text: string) => void
  ): Promise<CommandResult> {
    // Voir `registreDuTour` : l'empreinte porte le TOUR, pas la conversation — au tour suivant
    // l'utilisateur a parlé et le même appel redevient légitime. Sans `turnId`, pas de registre :
    // on ne sait pas de quel tour relève l'appel, et deviner reviendrait à bloquer au hasard.
    const empreinteDuTour = turnId
      ? actionFingerprint(name, args, { conversationId: turnId })
      : undefined
    const dejaVu =
      empreinteDuTour && turnId ? this.noterAppelDuTour(turnId, empreinteDuTour) : undefined
    if (dejaVu?.refuse && OUTILS_REFUSES_SI_REJEU_APRES_ECHEC.has(name)) {
      const refus =
        `Appel REFUSÉ : tu viens d'émettre exactement ce même \`${name}\` dans ce tour et il a ` +
        'échoué. Le renvoyer à l’identique produira le même échec. Relis le fichier — son contenu ' +
        'a peut-être changé — puis change d’approche au lieu de rejouer.'
      this.trace?.(name, redactedArgs(name, args), false)
      return { ok: false, error: refus }
    }
    const noterIssue = (ok: boolean): void => {
      if (empreinteDuTour && turnId) this.cloreAppelDuTour(turnId, empreinteDuTour, ok)
    }
    try {
      const specification = CATALOG.find((command) => command.name === name)
      if (!specification) throw new Error(refusAvecIssue('commande-inconnue', name))
      if (!this.isCommandEnabled(name)) throw new Error(refusAvecIssue('capacite-desactivee', name))
      if (name === 'desktop_observe') {
        // Voir `refusEcranReel` : refus du PREMIER appel du tour seulement, porte de sortie exposee.
        if (!assumeEcranReel(args) && !this.ecranReelDejaRefuse(turnId)) {
          this.trace?.(name, redactedArgs(name, args), false)
          noterIssue(false)
          return { ok: false, error: refusEcranReel }
        }
        if (!this.desktop) throw new Error('Controle desktop indisponible')
        const observed = await this.desktop.observe({ display: parseDisplayArg(args.display) })
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(true)
        return {
          ok: true,
          data: avecNoteDeRejeu(observed.data, dejaVu, name),
          attachments: [observed.attachment]
        }
      }
      if (name === 'show_video') {
        // La carte part par `artifacts` (le fil), jamais par `attachments` (le modèle IA).
        const video = await preparerVideoAMontrer(args, this.workspaceDuTour)
        if (!video.ok) throw new Error(`show_video refusé : ${video.raison}`)
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(true)
        return { ok: true, data: video.resume, artifacts: [video.artifact] }
      }
      if (name === 'montrer_bloc') {
        // Le bloc part par `blocs` (le texte du fil), jamais par `data` (le modèle IA).
        const bloc = preparerBlocAMontrer(args, this.workspaceDuTour, undefined, this.reduireImage)
        if (!bloc.ok) throw new Error(`montrer_bloc refusé : ${bloc.raison}`)
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(true)
        return { ok: true, data: bloc.resume, blocs: [bloc.bloc] }
      }
      if (name === 'composer_reponse') {
        // Même pose que `montrer_bloc` : la page part dans le fil, son résumé seul vers le modèle IA.
        const page = preparerReponseComposee(args)
        if (!page.ok) throw new Error(`composer_reponse refusé : ${page.raison}`)
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(true)
        return { ok: true, data: page.resume, blocs: [page.bloc] }
      }
      if (name === 'desktop_act') {
        // kaizen, tour 78a0d7d3-6a84-4d86-a3a7-fd1b5cc1393f : un clic sur la barre des taches
        // de l'utilisateur est passe sans aucune garde (decision « confirm » jamais bloquante). Meme
        // friction d'un appel que `refusEcranReel`, porte de sortie `ecran_utilisateur: true`.
        // Le drapeau pose d'office au PREMIER appel ne compte pas (meme tour : le modele l'a ajoute
        // seul, sans demande) : le premier geste du tour est toujours refuse, le drapeau ne vaut
        // qu'apres avoir lu le refus qui nomme le bureau cache.
        // Kaizen (saisie ts 1790278416518) : le drapeau seul restait un contournement au 2e
        // appel. Agir sur l'ecran reel exige desormais que le DERNIER message de l'utilisateur parle
        // de son ecran ; le modele ne peut plus s'y autoriser lui-meme. Dans le tour 78a0d7d3 le
        // message etait « fais le toi stp » : le clic aurait ete refuse.
        // Lu AVANT le premier refus : c'est lui qui dit si la porte de sortie
        // `ecran_utilisateur: true` existe vraiment — voir `refusActionSansDemande`.
        const dernierMessage = [
          ...(this.os.conversations?.get?.(conversationId ?? '')?.messages ?? [])
        ]
          .reverse()
          .find((m) => m.role === 'user')?.content
        const demande = demandeEcranReel(dernierMessage)
        const cle = turnId ?? 'sans-tour'
        if (this.tourActionReelleRefusee !== cle) {
          this.tourActionReelleRefusee = cle
          this.trace?.(name, redactedArgs(name, args), false)
          noterIssue(false)
          return {
            ok: false,
            error: demande
              ? refusEcranReel.replace('`desktop_observe` regarde', '`desktop_act` agit sur') +
                ' Pour cliquer ou taper dans le bureau cache : `powershell -NoProfile -File scripts/hdesk-act.ps1 -InstanceId <id> -X <x> -Y <y> [-Texte "..."] [-Entree]`.'
              : refusActionSansDemande
          }
        }
        if (!demande) {
          this.trace?.(name, redactedArgs(name, args), false)
          noterIssue(false)
          return { ok: false, error: refusActionSansDemande }
        }
      }
      if (
        name === 'bureau_cache_lancer' ||
        name === 'bureau_cache_observer' ||
        name === 'bureau_cache_agir'
      ) {
        const r = await this.outilBureauCache(name, args, conversationId)
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(r.data.ok)
        return { ok: true, data: r.data, ...(r.attachments ? { attachments: r.attachments } : {}) }
      }
      if (estOutilNavigateur(name)) {
        const r = await this.outilNavigateur(name, args, conversationId)
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(r.data.ok)
        return { ok: true, data: r.data, ...(r.attachments ? { attachments: r.attachments } : {}) }
      }
      if (name === 'terminal_lire') {
        const lecture = this.outilTerminalLire(args, conversationId)
        this.trace?.(name, redactedArgs(name, args), true)
        noterIssue(lecture.ok)
        return { ok: true, data: lecture }
      }
      const data = await this.run(name, args, conversationId, bindingOverride, turnId, onProgress)
      this.trace?.(name, redactedArgs(name, args), true)
      noterIssue(true)
      return { ok: true, data: avecNoteDeRejeu(data, dejaVu, name) }
    } catch (e) {
      this.trace?.(name, redactedArgs(name, args), false)
      noterIssue(false)
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Corps : `commands/outils-bureau-navigateur.ts` (lot 6). */
  private outilBureauCache(
    name: 'bureau_cache_lancer' | 'bureau_cache_observer' | 'bureau_cache_agir',
    a: Record<string, unknown>,
    conversationId?: string
  ): Promise<{
    data: Record<string, unknown> & { ok: boolean }
    attachments?: NonNullable<Message['attachments']>
  }> {
    return outilsBureauNavigateur.outilBureauCache(this, name, a, conversationId)
  }

  /** Corps : `commands/outils-bureau-navigateur.ts` (lot 6). */
  private outilNavigateur(
    name: OutilNavigateur,
    a: Record<string, unknown>,
    conversationId?: string
  ): Promise<{
    data: Record<string, unknown> & { ok: boolean }
    attachments?: NonNullable<Message['attachments']>
  }> {
    return outilsBureauNavigateur.outilNavigateur(this, name, a, conversationId)
  }

  /** Corps : `commands/outils-bureau-navigateur.ts` (lot 6). */
  private outilTerminalLire(
    a: Record<string, unknown>,
    conversationId?: string
  ): Record<string, unknown> & { ok: boolean } {
    return outilsBureauNavigateur.outilTerminalLire(this, a, conversationId)
  }

  /** Corps : `commands/outils-bureau-navigateur.ts` (lot 6). */
  /** @internal */ actionNavigateur(a: Record<string, unknown>): ActionAgentNavigateur | string {
    return outilsBureauNavigateur.actionNavigateur(a)
  }

  private async run(
    name: string,
    a: Record<string, unknown>,
    conversationId?: string,
    bindingOverride?: RoleBinding,
    turnId?: string,
    onProgress?: (text: string) => void
  ): Promise<unknown> {
    switch (name) {
      // Chaque groupe de cas vit dans son module commands/<groupe>.ts (lot 2).
      case 'desktop_act':
      case 'navigate':
      case 'ask':
      case 'chat_send':
        return executerInterface(this, name, a, conversationId)
      case 'orchestrate':
        return executerOrchestration(
          this,
          name,
          a,
          conversationId,
          bindingOverride,
          turnId,
          onProgress
        )
      case 'create_conversation':
      case 'projet_creer':
      case 'classer_conversation':
      case 'retrospective':
      case 'conversation_search':
      case 'conversation_read':
      case 'rename_conversation':
      case 'remove_conversation':
      case 'remove_conversations':
      case 'attach_run':
      case 'load_graph':
      case 'marquer_travail_trie':
      case 'confirmer_verdict_juge':
      case 'marquer_travaux_tries':
        return executerConversations(this, name, a, conversationId)
      case 'get_state':
      case 'run':
      case 'restart_app':
      case 'bureau_cache_fermer':
      case 'reload_env':
      case 'coffre_ranger_presse_papier':
      case 'coffre_generer_mot_de_passe':
        return executerApplication(this, name, a, conversationId, onProgress)
      case 'verify':
      case 'brain_query':
      case 'profil_ajouter':
      case 'profil_retirer':
      case 'grow_bilan':
      case 'signaler_gene':
      case 'workflows':
      case 'brain_graph':
      case 'brain_read':
      case 'skill_charger':
      case 'ticket_create':
      case 'task_create':
      case 'task_update':
      case 'task_delete':
      case 'task_list':
      case 'sql_query':
      case 'declarer_hors_production':
      case 'ticket_get':
      case 'ticket_update':
      case 'ticket_search':
        return executerOutilsMetier(this, name, a, conversationId, turnId, onProgress)
      case 'remember':
        return executerMemoire(this, name, a, conversationId, bindingOverride, turnId)
      case 'read_file':
      case 'list_files':
      case 'find_in_files':
      case 'edit_file':
      case 'create_file':
      case 'move_file':
      case 'delete_file':
      case 'run_status':
      case 'proprietaire_fichier':
        return executerFichiers(this, name, a, conversationId, turnId)
      case 'ecrire_a_un_fil':
      case 'lire_mes_messages':
      case 'arreter_un_fil':
      case 'plan_de_lots':
        return executerFils(this, name, a, conversationId, turnId)
      default:
        throw new Error(`commande inconnue: ${name}`)
    }
  }

  /** Corps : `commands/edition-isolee.ts` (lot 6). */
  /** @internal */ identiteDeBureau(
    famille: string,
    conversationId: string | undefined,
    cible: string | undefined
  ): Promise<string> {
    return editionIsolee.identiteDeBureau(this, famille, conversationId, cible)
  }

  /** Corps : `commands/edition-isolee.ts` (lot 6). */
  /** @internal */ withIsolatedMutation<T>(
    command: 'edit_file',
    conversationId: string | undefined,
    action: (workspaceRoot: string) => T | Promise<T>,
    /** Fichier vise par la tache : c'est lui qui donne au bureau une IDENTITE stable. */
    cible?: string,
    /** Octets du fichier AVANT l'edition, lus APRES l'action — socle de la baseline. */
    lireOctetsAvant?: () => Buffer | undefined
  ): Promise<T> {
    return editionIsolee.withIsolatedMutation<T>(
      this,
      command,
      conversationId,
      action,
      cible,
      lireOctetsAvant
    )
  }

  /** Ecriture de fichier, remplacable par un test pour prouver la branche « non restaure ». */
  /** @internal */ ecrireFichier: (chemin: string, contenu: Buffer) => void = writeFileSync

  /** Corps : `commands/verification-avant-publication.ts` (lot 6). */
  verifierAvantPublication(
    repo: string,
    fichiers: readonly string[],
    /** Les fils dont le travail entre : des lots de plan ne jouent que leurs tests ciblés. */
    fils?: readonly string[],
    arret?: AbortSignal
  ): Promise<VerificationAvantPublication> {
    return verificationAvantPublication.verifierAvantPublication(this, repo, fichiers, fils, arret)
  }

  /** Corps : `commands/verification-avant-publication.ts` (lot 6). */
  /** @internal */ mesurerAvecRapport(
    workspaceRoot: string,
    cible: readonly string[],
    /** Binaires du dépôt mesuré (voir `spawnVerify`) ; défaut : ceux du dossier du tour. */
    binDir?: string | readonly string[],
    /** Signal d'arrêt du tour : le Stop de l'utilisateur tue la mesure en cours. */
    signal?: AbortSignal,
    plafond?: verificationDuBus.PlafondParSilence,
    /** Contrôle d'arrière-plan : il n'est coupé que si la suite n'écrit plus rien. */
    tantQuElleAvance?: boolean
  ): Promise<MesureVerifiee> {
    return verificationAvantPublication.mesurerAvecRapport(
      this,
      workspaceRoot,
      cible,
      binDir,
      signal,
      plafond,
      tantQuElleAvance
    )
  }

  /** Corps : `commands/verification-avant-publication.ts` (lot 6). */
  /** @internal */ baselineAvantEdition(
    absolu: string,
    octetsAvant: Buffer,
    rejouer: () => Promise<MesureVerifiee>,
    commandeAttendue: string
  ): Promise<MesureVerifiee | undefined> {
    return verificationAvantPublication.baselineAvantEdition(
      this,
      absolu,
      octetsAvant,
      rejouer,
      commandeAttendue
    )
  }

  /** Corps : `commands/edition-isolee.ts` (lot 6). */
  /** @internal */ runEditFile(
    input: { path: unknown; oldText: unknown; newText: unknown },
    workspaceRoot: string,
    /** Reçoit les octets du fichier AVANT l'écriture — socle de la baseline différentielle. */
    avantEdition?: (octets: Buffer) => void
  ): {
    allowed: boolean
    reason?: string
    path?: string
    diff?: string
  } {
    return editionIsolee.runEditFile(this, input, workspaceRoot, avantEdition)
  }

  /** Corps : `commands/fichiers.ts` (lot 6). */
  /** @internal */ runTracedFileCommand<R extends { allowed: boolean }>(
    rawPaths: unknown[],
    run: () => R,
    conversationId?: string,
    turnId?: string
  ): Promise<R> {
    return fichiersDuBus.runTracedFileCommand<R>(this, rawPaths, run, conversationId, turnId)
  }

  /** Corps : `commands/fichiers.ts` (lot 6). */
  /** @internal */ runCreateFile(input: { path: unknown; content: unknown }): {
    allowed: boolean
    reason?: string
    path?: string
    octets?: number
  } {
    return fichiersDuBus.runCreateFile(this, input)
  }

  /** Corps : `commands/fichiers.ts` (lot 6). */
  /** @internal */ runMoveFile(input: { from: unknown; to: unknown }): {
    allowed: boolean
    reason?: string
    from?: string
    to?: string
  } {
    return fichiersDuBus.runMoveFile(this, input)
  }

  /** Corps : `commands/fichiers.ts` (lot 6). */
  /** @internal */ runDeleteFile(input: { path: unknown }): {
    allowed: boolean
    reason?: string
    path?: string
  } {
    return fichiersDuBus.runDeleteFile(this, input)
  }

  /** Corps : `commands/fichiers.ts` (lot 6). */
  /** @internal */ runWorktreeStatus(
    agentId: unknown
  ): Promise<{ allowed: boolean; reason?: string; status?: unknown; conflit?: unknown }> {
    return fichiersDuBus.runWorktreeStatus(this, agentId)
  }

  /** Corps : `commands/edition-isolee.ts` (lot 6). */
  /** @internal */ runTracedEditFile(
    input: { path: unknown; oldText: unknown; newText: unknown },
    conversationId?: string,
    turnId?: string
  ): Promise<{ allowed: boolean; reason?: string; path?: string; diff?: string }> {
    return editionIsolee.runTracedEditFile(this, input, conversationId, turnId)
  }

  /**
   * Interrogation du Brain a la demande. Lecture seule : aucun effet de bord possible.
   * `retrieveBrainContext` degrade deja proprement (pas de token, serveur absent, timeout 5s → ''),
   * et `buildBrainOutcome` distingue « rien trouve » d'une panne — l'agent ne doit pas transformer un
   * silence en reponse negative.
   */
  /** @internal */ async runBrainQuery(
    question: unknown,
    conversationId?: string,
    turnId?: string,
    /** `true` : la liste complète, sans le filtre du petit modèle. */
    entier?: unknown
  ): Promise<BrainQueryOutcome & { allowed: boolean; reason?: string }> {
    const decision = decideBrainQuery(question)
    if (!decision.allowed) {
      return {
        allowed: false,
        reason: decision.reason,
        found: false,
        query: '',
        knowledge: '',
        status: 'not-requested'
      }
    }
    const corpus = brainCorpusForWorkspace(this.workspaceDuTour)
    // DEUX BRAINS (2026-10-28) : celui de l'équipe et, s'il est réglé, le Brain perso,
    // interrogés EN MÊME TEMPS. Le perso n'a pas de filtre de dépôt : ses notes ne sont rangées
    // par aucun projet.
    const envPerso = envDuBrainPerso()
    const [brain, perso] = await Promise.all([
      corpus?.length === 0
        ? { context: '', status: 'empty' as const }
        : // La LISTE des notes candidates (titre, chemin, taille) : l'agent ouvre ensuite en entier,
          // avec `brain_read`, celles qu'il juge nécessaires — aucune borne de taille ni de nombre.
          this.retrieveBrain(decision.query, { corpus, mode: 'candidates' }),
      envPerso
        ? this.retrieveBrain(decision.query, { env: envPerso, mode: 'candidates' })
        : undefined
    ])
    // Serveur perso éteint : on le démarre en fond ; la question suivante le trouvera debout.
    if (perso?.status === 'unavailable' && perso.unavailableReason === 'network') {
      void demarrerBrainPerso().then(
        (r) => r && console.log('[brain-perso]', r.status, '—', r.detail)
      )
    }
    // MEME PORTEE que la voie poussee : le contexte, le statut et la navigation sont projetés ensemble.
    const scoped = scopeBrainRetrieval(brain, corpus)
    // Même règle pour le perso : seules les sources SIGNÉES comptent, et jamais `inbox/` — sans
    // filtre de dépôt (`undefined`), ses notes n'appartiennent à aucun projet.
    const persoScoped = perso ? scopeBrainRetrieval(perso, undefined) : undefined
    const persoTrouve = persoScoped?.status === 'found' && persoScoped.context.trim().length > 0
    const outcome = persoTrouve
      ? buildBrainOutcome(
          decision.query,
          fusionnerListesBrain(scoped.context, persoScoped.context),
          'found'
        )
      : buildBrainOutcome(decision.query, scoped.context, scoped.status, scoped.unavailableReason)
    if (envPerso && perso && !persoTrouve && perso.status !== 'empty') {
      // Le Brain perso n'a pas répondu : le DIRE, sinon son silence passe pour « rien de perso ».
      const avis = `Brain perso indisponible (${perso.unavailableReason ?? perso.status}) — ses notes n’ont pas été cherchées`
      outcome.note = outcome.note ? `${outcome.note} · ${avis}` : avis
    }
    if (persoTrouve && scoped.status !== 'found' && scoped.status !== 'empty') {
      outcome.note = `Brain d’équipe indisponible (${scoped.unavailableReason ?? scoped.status}) — seules les notes perso sont listées`
    }
    // Filtre du petit modèle AVANT la trace : `injectedChars` mesure ce qui est
    // réellement servi au modèle principal, donc l'économie se relit dans le spool Brain.
    const servi = await filtrerListeBrain(outcome, { entier }, this.condenseurBrain, conversationId)
    if (conversationId) {
      appendBrainTrace({
        timestamp: new Date().toISOString(),
        conversationId,
        ...(turnId ? { turnId } : {}),
        kind: 'query',
        query: decision.query,
        found: servi.found,
        status: scoped.status,
        injectedChars: servi.knowledge.length,
        navigation: scoped.navigation
      })
    }
    return { allowed: true, ...servi }
  }

  /** Corps : `commands/verification.ts` (lot 6). */
  /** @internal */ runVerify(
    onProgress?: (text: string) => void,
    cible?: string,
    conversationId?: string,
    type?: string
  ): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
    return verificationDuBus.runVerify(this, onProgress, cible, conversationId, type)
  }

  /** Corps : `commands/verification.ts` (lot 6). */
  /** @internal */ bureauDeVerification(
    conversationId?: string,
    onProgress?: (text: string) => void
  ): Promise<string | undefined> {
    return verificationDuBus.bureauDeVerification(this, conversationId, onProgress)
  }

  /** Corps : `commands/verification.ts` (lot 6). */
  /** @internal */ runVerifyAt(
    workspaceRoot: string | undefined,
    onProgress?: (text: string) => void,
    cible?: string,
    /** Signal d'arret du tour : le Stop de l'utilisateur tue la verification en cours. */
    signal?: AbortSignal
  ): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
    return verificationDuBus.runVerifyAt(this, workspaceRoot, onProgress, cible, signal)
  }

  /** Corps : `commands/verification.ts` (lot 6). */
  /** @internal */ fichiersNonCommites(cwd: string): Promise<string[]> {
    return verificationDuBus.fichiersNonCommites(cwd)
  }

  /** Corps : `commands/verification.ts` (lot 6). */
  /** @internal */ runRelatedVerifyAt(
    workspaceRoot: string | undefined,
    paths: readonly string[],
    signal?: AbortSignal
  ): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
    return verificationDuBus.runRelatedVerifyAt(this, workspaceRoot, paths, signal)
  }

  /** Corps : `commands/verification.ts` (lot 6). */
  /** @internal */ spawnVerify(
    argv: string[],
    cwd: string,
    label: string,
    onProgress?: (text: string) => void,
    signal?: AbortSignal,
    /** Dossiers des binaires à mettre en tête du PATH, dans l'ordre ; défaut : celui du dossier du tour. */
    binDir?: string | readonly string[],
    plafondMs?: number | verificationDuBus.PlafondParSilence
  ): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
    return verificationDuBus.spawnVerify(
      this,
      argv,
      cwd,
      label,
      onProgress,
      signal,
      binDir,
      plafondMs
    )
  }
}
