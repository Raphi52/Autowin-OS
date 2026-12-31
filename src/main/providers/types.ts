import type { ContexteStatique } from '../../shared/contexte-detaille'
import type { ChatArtifact } from '../../shared/artifacts'
import type { Bascule, Cible } from './bascule-auto'

/**
 * Contrat d'adaptateur provider — l'interface interne STABLE d'Autowin OS.
 *
 * Toute voie modèle (Claude via claude-bridge, Codex via OAuth device-code, et
 * tout futur provider) implémente `ProviderAdapter`. Le reste de l'app ne parle
 * JAMAIS à un provider directement : il passe par cette interface + le routeur.
 * C'est la garde « adaptateur souverain » du framing (l'API non documentée d'un
 * provider ne fuit jamais au-delà de son implémentation d'adaptateur).
 */

/** Rôle d'un message dans une conversation. `system` = injection kit (SOUL). */
export type Role = 'system' | 'user' | 'assistant'

export interface Attachment {
  name: string
  mimeType: string
  size: number
  kind: 'text' | 'image' | 'file'
  /** UTF-8 pour `text`, base64 sans préfixe data URL pour `image` et `file`. */
  content: string
  /**
   * Absent = jointe au message COURANT. `message-precedent` = rejointe d'office depuis un tour
   * antérieur (`agent-pilot.ts`). Champ STRUCTURÉ : un suffixe dans `name` ne suffisait pas
   * (tour 1bf1ae63-adb7-47be-ba4e-5c65c5593851 — une capture, « tes deux captures »).
   */
  provenance?: 'message-precedent'
}

export interface Message {
  role: Role
  content: string
  attachments?: Attachment[]
}

export type FastModeTransport = 'codex-exec' | 'codex-responses' | 'claude-print'

/** Un signal de la voie réellement appelée, sans identifiant de compte ni texte du serveur. */
export interface FastModeDenied {
  transport: FastModeTransport
  model: string
  reason: string
}

/** Options d'un tour d'envoi. */
export interface SendOptions {
  /** Modèle exact choisi dans Agents. */
  model?: string
  /** Variante Gemini résolue pour un siège du conseil. Indépendante du profil d’outils. */
  modeleAgyExige?: string
  /**
   * Le fil (conversation) au nom duquel cet appel ÉDITE des fichiers. Le hook des agents s'en sert
   * pour réserver les fichiers édités et refuser ceux qu'un autre fil tient (
   * `shared/reservation-fichiers.ts`). Un run le porte déjà dans `execution.agentEnv`.
   */
  conversationId?: string
  /** Dernière relecture de la file des messages de l'utilisateur (`debutDesOrientations`). */
  orientationsDepuis?: number
  /**
   * LE COMPTE DE CET APPEL SEUL (son identifiant dans le magasin du fournisseur). Il passe devant le
   * compte du fil et le compte actif, sans modifier ni l'un ni l'autre : l'appel suivant repart sur le
   * compte choisi dès qu'il a de nouveau du quota. Posé par le registre quand un compte est vide, et par
   * l'appelant qui rejoue un relais (`ProviderCallError.basculeVers`).
   */
  compteImpose?: string
  /**
   * Chaque changement de compte ou de modèle décidé pour cet appel, relais confié à l'appelant compris
   * (`ProviderCallError.basculeVers`). Le poser engage à rejouer ce relais : un appelant qui ne le pose
   * pas garde son compte presque vide jusqu'au vrai refus, au lieu d'échouer avant.
   */
  onBascule?: (bascule: Bascule) => void
  /**
   * Les comptes et modèles qui ont déjà refusé CETTE réponse. Le registre les y note et ne les rappelle
   * plus ; l'appelant qui rejoue un relais redonne le même ensemble. Sans lui, un compte dont la jauge se
   * dit encore libre serait reproposé à chaque relais, à la place d'un compte jamais appelé.
   */
  ciblesRefusees?: Set<string>
  /**
   * Cet appel a déjà eu lieu, et fini sur un compte vide pendant que l'app était fermée. Le registre traite
   * ce refus comme s'il venait de le recevoir, sans rappeler personne : mur, cible suivante, puis relais
   * confié à l'appelant (`ProviderCallError.basculeVers`).
   */
  appelCoupe?: AppelCoupe
  /** Cet appel relance, dans `resumeSessionId`, un modèle devenu muet (`attentes/relancer-modele.ts`). */
  relanceDuMuet?: boolean
  /** Plafond dur transmis au provider quand son transport sait l'appliquer avant la depense. */
  maxBudgetUsd?: number
  /**
   * Surface d'outils imposee par le controleur pour les tours automatiques sensibles. `sans-outil` :
   * le modele ne lit que ce qu'on lui envoie. `lecture-seule` : il peut en plus OUVRIR des fichiers
   * (ses pieces jointes), sans commande ni ecriture. Sans ce profil, un appel sans `execution` est
   * un tour de chat, donc outille sur Claude.
   */
  toolProfile?: 'watchdog-read-only' | 'sans-outil' | 'lecture-seule'
  /**
   * Relayer le texte de la réponse EN DIRECT, morceau par morceau, dans `StreamChunk.apercu`. Pour
   * un appel qui affiche la réponse pendant qu'elle s'écrit (fil en page React) ; la réponse
   * elle-même (`delta`, `text`) ne change pas. Un adaptateur qui ne sait pas le faire l'ignore.
   */
  texteEnDirect?: boolean
  /**
   * Dossier de travail de CE tour, resolu depuis la conversation courante (`dossierDeTravailDuTour`).
   * Passe en argument et jamais lu dans `process.env` : la variable globale est figee au demarrage et
   * serait partagee par les tours paralleles.
   */
  workspaceCwd?: string
  /**
   * Outils Brain d'un nœud SKILL, à poser sur le canal NATIF de l'adaptateur.
   *
   * INTENTION EXPLICITE, jamais déduite. La présence d'un bloc `execution` ne dit PAS qu'on sert un
   * nœud skill : les huit phases du pipeline en portent un aussi, et elles doivent rester SANS aucun
   * outil externe (contrainte posée par l'utilisateur, vérifiée hors-modèle le 2026-08-20 — sans
   * `--mcp-config`, le CLI rend bien « outil absent »). Un adaptateur qui déduirait l'intention
   * ouvrirait donc les outils aux huit phases par accident.
   *
   * Le CONTENU est calculé par le serveur d'outils (`skill-node-mcp`), jamais écrit à la main ici :
   * la forme exacte de la configuration et les noms exposés sont sa responsabilité. Cette option ne
   * fait que les TRANSPORTER jusqu'au canal du provider — même règle que `system` (cf. plus bas) :
   * l'équivalence est au niveau CONTENU, pas protocole.
   */
  skillNodeTools?: {
    /** La configuration MCP, déjà sérialisée par le serveur d'outils. */
    mcpConfig: string
    /** Les noms tels que le CLI les expose (`mcp__autowin__…`), pour l'autorisation d'usage. */
    allowedTools: string[]
    /**
     * Hériter EN PLUS des serveurs MCP configurés sur la machine (décision utilisateur du
     * 2026-08-20). Conséquence assumée et à tracer : la surface d'outils d'un nœud devient
     * machine-dépendante. Le refus runtime du lanceur reste donc la barrière AUTORITAIRE sur
     * `orchestrate` — la fermeture du catalogue, elle, ne tient plus.
     */
    inheritMachineMcp?: boolean
    /**
     * Ne servir QUE le serveur d'Autowin, sans les serveurs MCP déclarés par l'utilisateur : une
     * étape de lot reçoit le seul outil pour écrire au chef (`orchestration/outils-du-lot.ts`).
     */
    sansServeursUtilisateur?: boolean
  }
  /** Niveau d'effort choisi dans Agents, si le provider le supporte. */
  reasoningEffort?: string
  /** Demande pour ce seul appel, après vérification du modèle. Absent = Standard. */
  fastMode?: boolean
  /** Le catalogue retire déjà le droit. Permet de prévenir les écrans, même sur succès en Standard. */
  onFastModeDenied?: (denial: FastModeDenied) => void
  /**
   * Bloc système à injecter (le kit condensé SOUL.md). Le routeur le fournit ;
   * chaque adaptateur est responsable de le poser sur SON canal natif
   * (request["system"] concaténé pour Claude-bridge, champ `instructions` pour
   * Codex) — l'équivalence est au niveau CONTENU, pas protocole.
   */
  system?: string
  /** F6 — décomposition observable du `system` (passthrough, jamais transmis au provider). */
  systemBlocks?: SystemBlock[]
  /**
   * Décomposition observable du contexte poussé côté USER (mémoire de session, mémoire causale,
   * empreinte du dépôt, savoir Brain, contexte collecté…). Même parti pris que `systemBlocks` :
   * passthrough pur, jamais transmis au provider.
   *
   * Pourquoi séparément (2026-08-31) : ces blocs-là sont concaténés dans le MESSAGE utilisateur,
   * pas dans le `system`. Ils étaient donc les seules injections d'Autowin sans aucun nom nulle
   * part — l'Observatory les affichait fondus dans le message de l'utilisateur, impossibles à
   * distinguer de ce que l'humain avait réellement écrit.
   */
  contextBlocks?: SystemBlock[]
  /** Reprise d'une session existante (cache-friendly) si l'adaptateur le gère. */
  resumeSessionId?: string
  /** Signal d'annulation coopératif. */
  signal?: AbortSignal
  /** Identité stable d'un tour, réutilisée par tous ses retries pour l'idempotence. */
  requestId?: string
  /** Observation du payload final, juste avant spawn/fetch. Jamais transmis au provider. */
  observePrompt?: (prompt: PromptEnvelope) => void
  /**
   * Journal survivable d'un appel DIRECT (chat). Distinct de `execution.onJournal` : ajouter un bloc
   * `execution` au chat ferait basculer le registre vers un exécuteur outillé et changerait le
   * provider demandé. Le contrôleur de conversation persiste ce lien AVANT le spawn pour pouvoir
   * réinjecter, après redémarrage, le résultat déjà payé au lieu de relancer le même appel.
   * `appele` : le compte et le modèle réellement appelés, relais compris. Le registre l'ajoute, lui seul
   * le sait.
   */
  onJournal?: (
    token: string,
    journalPath: string,
    appele?: Pick<Cible, 'compte' | 'modele'>
  ) => void
  /**
   * Options que seul le CLI Claude comprend, lues par le seul `providers/claude.ts` (
   * plan « Autowin héberge n'importe quel modèle ») : un autre moteur n'a pas à les connaître.
   * `skillNodeTools` reste commun : Codex le lit aussi (`codex.ts`, `optionsMcpCodex`).
   */
  claude?: {
    /**
     * Modèle ADVISOR (Claude Code `--advisor`) : un modèle plus fort que l'agent consulte aux moments
     * qui décident. Posé par l'étape (`phaseModel[étape].advisorModel`). Ne part que si l'accord avec
     * `model` est dans la table de la doc (`claude-advisor.ts`) : hors table, le CLI tournerait sans
     * advisor ou s'arrêterait au lancement, selon le cas.
     */
    advisorModel?: string
    /**
     * L'APPELANT sait relancer une commande shell que le CLI a coupée en fin de tour.
     *
     * Le CLI `-p` arrête les tâches de fond à la fin du tour : leur résultat était
     * perdu et l'utilisateur devait relancer lui-même. Seul le tour de CHAT sait rouvrir un tour de
     * reprise dans la même conversation ; ce drapeau le dit. Absent, le provider garde l'avertissement
     * « relance la demande » : il ne promet jamais une reprise que personne ne fera.
     */
    relancerTachesDeFond?: boolean
    /**
     * Mesurer le contexte PAR CATEGORIE pendant l'appel (panneau « Contexte » du chat).
     * Seul le tour de chat le demande : une phase de pipeline n'a pas d'ecran a renseigner. Un provider
     * qui ne sait pas mesurer ignore le drapeau — le panneau garde alors la jauge simple.
     */
    mesurerContexte?: boolean
  }
  /** Mode agentique local, réservé à l'étape d'exécution d'une orchestration. */
  execution?: {
    cwd: string
    sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
    /**
     * LA PHASE QUI APPELLE — nommée ici plutôt que devinée là-bas.
     *
     * L'orchestrateur connaît déjà la phase à chaque envoi (`executionOptions(..., phase, ...)`)
     * mais ne la transmettait qu'à des callbacks d'observation : un adaptateur ne pouvait pas la
     * lire. La fixture d'orchestration en a besoin pour répondre selon le rôle — et la seule autre
     * voie serait de deviner d'après le texte du prompt, exactement le défaut qui a fait échouer
     * quatre sondes cette semaine. Purement informatif : aucun adaptateur de production ne le lit.
     */
    phaseAppelante?: string
    /**
     * Plafond total de l'appel orchestré, dérivé du devis actif. Les adaptateurs et le registre
     * l'utilisent à la place de leur garde locale afin qu'un agent actif ne soit pas tué avant la
     * durée promise par le run. L'abort du superviseur reste la borne autoritaire du run entier.
     */
    providerTimeoutMs?: number
    /**
     * Variables posées dans l'environnement du PROCESSUS de l'agent. Porte AUTOWIN_CONVERSATION_ID
     * (le fil du run) : scripts/hdesk-lancer.ps1 le lit pour relier un bureau caché à la petite TV
     * de ce fil sans que l'agent recopie l'identifiant (2026-09-14).
     */
    agentEnv?: Record<string, string>
    /** Vrai uniquement quand ce cwd appartient exclusivement à ce run/conversation. */
    causallyIsolated?: boolean
    /** Fichiers surveillés présents dans la copie isolée, à attribuer exactement. */
    causalWatchPaths?: string[]
    /** Oracles et couverture déclarés par l'opérateur, figés avant toute mutation du run. */
    learningOracles?: TrustedLearningOracle[]
    /** Lease interne du processus CLI ; jamais transmis au fournisseur. */
    onProcess?: (pid: number, active: boolean) => void
    /** Route d'exécution réellement retenue après fallback (ex. Gemini demandé → Codex). */
    onExecutorResolved?: (provider: string) => void
    /**
     * L'appel vient d'être ADMIS : son agent compte comme actif dès cet instant, dans la même section
     * synchrone que la réservation. Sans lui, l'adaptateur attendait (instantané du dépôt, mise à jour
     * du CLI) avant `onSpawnIntent`, et toute sauvegarde d'un agent voisin pendant cette attente voyait
     * un appel réservé SANS agent — refusée (« liens de reservation incoherents »).
     */
    onReservation?: (reservationId: string) => void
    /** Barrière durable posée avant spawn, levée seulement après enregistrement du PID enfant. */
    onSpawnIntent?: (token: string, active: boolean, reservationId?: string) => void
    /** La réservation est réglée en mémoire ; son agent devient historique au prochain checkpoint. */
    onReservationSettled?: (reservationId: string) => void
    /** Remplace atomiquement l'intention par le lease du PID créé. */
    onSpawned?: (token: string, pid: number) => void
    /**
     * Enregistre la fermeture forte propre à l'adaptateur. Le registre l'invoque seulement si le
     * provider ignore l'abort au-delà de la grâce de drainage du watchdog de coordination.
     */
    registerTermination?: (terminate: (reason: string) => void) => void
    /**
     * Journal de sortie du CLI lancé, quand le provider en ouvre un.
     *
     * C'est le chaînon qui manquait pour se RATTACHER : le processus survit à la mort de l'app et
     * continue d'écrire, mais sans ce chemin l'app qui revient ne sait pas où lire. L'état persisté
     * du run le porte, et une instance ultérieure reprend la lecture à l'offset atteint — au lieu de
     * relancer un travail déjà fait, ou de demander un clic.
     */
    onJournal?: (token: string, journalPath: string) => void
  }
}

/** Le fil au nom duquel part un appel : celui du chat, sinon celui du run. Sans fil connu, rien. */
export function filDeLAppel(opts: SendOptions): string | undefined {
  return (
    opts.conversationId?.trim() ||
    opts.execution?.agentEnv?.AUTOWIN_CONVERSATION_ID?.trim() ||
    undefined
  )
}

/** Enveloppe observable réellement remise à l'adaptateur, avant transport provider. */
/** F6 — un bloc nommé composant le `system` injecté (skill/discipline/style/capacités/contexte). */
export interface SystemBlock {
  name: string
  chars: number
}

export interface PromptEnvelope {
  provider: string
  model?: string
  transport: string
  system?: string
  /** F6 — décomposition du `system` en blocs nommés, pour auditer ce qui a été injecté. */
  systemBlocks?: SystemBlock[]
  /** Décomposition du contexte poussé côté user en blocs nommés (cf. `SendOptions.contextBlocks`). */
  contextBlocks?: SystemBlock[]
  messages: Message[]
  options: Record<string, unknown>
  limitation: string
}

/** Fragment de réponse streamée. */
export interface StreamChunk {
  /** Texte incrémental de la RÉPONSE (ce que l'utilisateur lit). */
  delta: string
  /**
   * Raisonnement incrémental du modèle (blocs `thinking`), à afficher EN DIRECT pendant qu'il
   * réfléchit. Distinct de `delta` : ne fait pas partie de la réponse et n'est jamais persisté
   * dans le message — sans quoi l'utilisateur attend devant un écran figé (mesuré : 6 à 13 s
   * de réflexion avant le premier mot avec un gros modèle).
   */
  reasoning?: string
  /** Un élément entier peut porter l'en-tête d'une observation. Un fragment isolé ne suffit pas. */
  paragrapheComplet?: true
  /**
   * Texte de la RÉPONSE en avant-première, morceau par morceau, seulement sur demande
   * (`SendOptions.texteEnDirect`). Jamais persisté ni compté : la réponse arrive aussi, en entier,
   * par `delta` — l'un OU l'autre se lit, jamais les deux.
   */
  apercu?: string
  /**
   * Libellé d'ÉTAT transitoire du flux — surcharge API en cours de retente, battement d'un outil
   * long, tâche de fond démarrée ou terminée. À relayer EN DIRECT et JAMAIS à persister : ce n'est
   * ni de la réponse (`delta`) ni du raisonnement (`reasoning`), et l'écrire dans `thinking` faisait
   * afficher « Raisonnement : API 529 overloaded » après coup (mesuré le 2026-08-21 : sur 155 étapes
   * réelles, l'UNIQUE champ non vide ne portait que ce bruit).
   *
   * Le producteur existe depuis `claude.ts` (retentes, `tool_progress`, `task_started`) ; la
   * déclaration manquait, ce qui rendait le typecheck rouge sur origin/main.
   */
  status?: string
  /**
   * CIBLE ENTIÈRE de l'appel outil quand `status` a dû la couper pour tenir sur UNE ligne.
   *
   * `status` est un libellé d'ÉCRAN : l'en-tête « Réflexion » n'accepte qu'une ligne, d'où la coupure
   * à 120 signes dans `claude.ts`. Ce même libellé finissait recopié dans le journal de tour (via
   * `provider-status`), qui n'y trouvait donc plus qu'un moignon — mesuré, chemin coupé
   * en plein milieu. Ce champ porte la trace COMPLÈTE à côté du libellé, sans rallonger l'affichage.
   * Absent quand la cible tient déjà en entier dans `status`.
   */
  statusTarget?: string
  /**
   * CE QUE L'OUTIL A REÇU ET RENDU, joint à la ligne de FIN d'un outil natif (« Bash terminé - 13 s »).
   *
   * Le panneau Détails ne montrait d'un geste du chat direct que son nom, son issue et sa durée
   * (« Le détail de ce geste n'est pas enregistré », signalé le 2026-10-15) : la trace était écrite
   * depuis le seul libellé, alors que l'adaptateur tenait la commande et sa sortie au même instant.
   * `envoye` = les arguments de l'appel, `retour` = le texte rendu par l'outil. Jamais persisté par
   * le journal de tour : seule la trace causale le garde, bornée et rédigée.
   */
  statusDetail?: { envoye: string; retour: string }
  /**
   * TESTS JOUÉS PAR L'AGENT DANS SON TERMINAL et leur code de sortie, lus au résultat d'un `Bash`
   * (`tests-du-terminal.ts`). Fragment SANS texte : le pilote le relaie au tour, jamais au fil lu.
   */
  testsDuTerminal?: Array<{ commande: string; codeDeSortie: number; changementDeDossier?: string }>
  /**
   * RÉPONSE COUPÉE PAR LE FILTRE DE SÉCURITÉ DU FOURNISSEUR, en DONNÉE. L'avis lisible
   * part dans `delta` ; ce champ porte la catégorie et l'explication du fournisseur pour que le
   * pilote l'écrive au journal du tour, où la rétrospective et le kaizen la lisent. Joint à CHAQUE
   * coupure, même quand l'avis n'est pas répété.
   */
  coupureFiltre?: { categorie?: string; explication?: string }
  /**
   * OCCUPATION DE LA FENÊTRE EN COURS DE TOUR : l'entrée de l'appel qui vient de répondre, ou la
   * partie fixe du contexte dès que la sonde l'a mesurée. Sans elle, le panneau « Contexte » ne
   * changeait qu'à la fin du tour : pendant un tour de vingt minutes, il montrait l'heure et les
   * chiffres du tour d'avant. Fragment SANS texte, relayé à l'écran, jamais persisté.
   */
  occupation?: {
    derniereEntree?: number
    derniereEntreeCache?: number
    model?: string
    contexte?: ContexteStatique
  }
  /** Artefacts structurés disponibles avant la fin du flux, si le supplier les émet ainsi. */
  artifacts?: ChatArtifact[]
}

/**
 * Consommation réelle d'un tour, NORMALISÉE par l'adaptateur — pas la sémantique brute du provider.
 *
 * L'INVARIANT, car les providers ne s'accordent pas et un consommateur ne peut pas deviner : mesuré le
 * 2026-08-04 sur le journal réel, codex rend `cacheRead <= input` (1 048 cas, 0 exception : le cache est
 * un sous-ensemble de l'input) tandis que claude rend `cacheRead > input` (486 cas, 0 exception : les
 * deux sont disjoints). `execution-supervisor` n'en supposait qu'une, donc comptait un tour claude de
 * 13 492 tokens comme un tour de 6.
 *
 * Chaque adaptateur DOIT donc rendre :
 *   - `inputTokens`      : l'input TOTAL du tour, cache INCLUS ;
 *   - `cacheReadTokens`  : la part de cet input relue depuis le cache, donc toujours ≤ `inputTokens`.
 */
export interface Usage {
  /** Input total du tour, cache inclus. */
  inputTokens: number
  outputTokens: number
  /** Sous-ensemble de `inputTokens` relu depuis le cache — jamais une quantité qui s'y ajoute. */
  cacheReadTokens?: number
  /**
   * Sous-ensemble de `inputTokens` ÉCRIT dans le cache — jamais un ajout. Distinct de la lecture
   * parce qu'il se facture 1,25× le tarif d'entrée là où la lecture se facture 0,1× : fondu dans
   * l'entrée, il était sous-facturé de 25 % sans que rien ne le signale.
   */
  cacheCreationTokens?: number
  /**
   * Part de `cacheCreationTokens` écrite pour 1 HEURE (`cache_creation.ephemeral_1h_input_tokens`
   * chez Claude) — sous-ensemble, jamais un ajout. Facturée 2× l'entrée au lieu de 1,25×.
   */
  cacheCreation1hTokens?: number
  /**
   * OCCUPATION DE LA FENETRE au DERNIER appel du tour, cache inclus — a ne pas confondre avec
   * `inputTokens`, qui est le CUMUL de tous les appels du tour.
   *
   * Un tour d'agent enchaine N appels au modele, et chacun renvoie tout le prefixe. Le cumul est
   * la bonne quantite pour la DEPENSE et la pire pour la FENETRE : mesure du 2026-09-04
   * Un tour de ~14 appels a rendu 2 181 502 tokens d'entree pour une fenetre de 1 M,
   * donc une jauge collee a 100 % alors que l'occupation reelle tenait sous 25 %.
   * Absent quand le provider ne sait pas isoler son dernier appel : le consommateur se replie
   * alors sur `inputTokens`, en sachant que c'est un majorant.
   */
  derniereEntree?: number
  /** Part de `derniereEntree` relue depuis le cache — sous-ensemble, jamais un ajout. */
  derniereEntreeCache?: number
  costUsd?: number
}

/**
 * Echec TERMINAL rapporte par un provider apres avoir quand meme consomme un appel.
 *
 * Un simple `Error` perdait les compteurs du `result` Claude et la boucle de chat relancait le meme
 * prompt : le coupe-circuit `--max-budget-usd` coutait alors deux fois sa borne et l'occurrence
 * affichait une reservation theorique de 500 000 tokens. Ce contrat transporte la consommation
 * reelle jusqu'au superviseur et dit explicitement si repayer une tentative est autorise.
 */
/** Un appel fini sur un quota épuisé sans que l'app l'entende, relu dans sa sortie. */
export interface AppelCoupe extends Pick<Cible, 'fournisseur' | 'modele'> {
  /** Absent d'un ancien enregistrement : le compte choisi du fil, sinon l'actif. */
  compte?: string
  /** L'erreur que l'appel aurait levée en direct, avec son coût et ses gestes. */
  erreur: Error
  /** Quand il a fini : l'heure de retour citée par le refus se compte de là, pas du redémarrage. */
  finiA: number
  /** Modèle muet seulement : ce que le fil montre déjà du texte de l'appel. */
  affiche?: string
}

export class ProviderCallError extends Error {
  readonly code?: string
  readonly retryable: boolean
  /** Le registre y ajoute ce qu'ont coûté les comptes déjà essayés pour le même appel. */
  usage?: Usage
  readonly resolvedModel?: string
  /**
   * LE RELAIS QUE L'APPELANT DOIT REJOUER : ce compte est vide, cette cible ne l'est pas. Le registre ne
   * peut pas le jouer lui-même quand du texte est déjà affiché (il serait doublé), quand le fournisseur
   * change, ou quand la session ne suit pas : seul l'appelant sait renvoyer le fil entier. À rejouer avec
   * `compteImpose: basculeVers.compte` et `model: basculeVers.modele`.
   */
  basculeVers?: Cible

  constructor(
    message: string,
    details: { code?: string; retryable?: boolean; usage?: Usage; resolvedModel?: string } = {}
  ) {
    super(message)
    this.name = 'ProviderCallError'
    this.code = details.code
    this.retryable = details.retryable ?? true
    this.usage = details.usage
    this.resolvedModel = details.resolvedModel
  }
}

export interface ExecutionEvidence {
  type: string
  kind: 'mutation' | 'verification' | 'inspection' | 'other'
  status: string
  ok: boolean
  /** Oracle explicitement classé stable par le producteur de preuve ; absent = non publiable seul. */
  oracleStable?: boolean
  /** Hash de la déclaration opérateur qui atteste commande + couverture. */
  oracleAttestation?: string
  summary: string
  /** Commande exécutée (command_execution) — affichée telle quelle dans le Chat. */
  command?: string
  /** Code de sortie de la commande (command_execution). */
  exitCode?: number
  /** Sortie brute agrégée (stdout+stderr) — pour affichage lisible inline, plus large que `summary`. */
  stdout?: string
  /**
   * Longueur ENTIÈRE du résultat de l'outil, quand `stdout` n'en garde qu'une fin : c'est ce que
   * l'agent a réellement reçu (mesure de lecture du Brain, 2026-09-27).
   */
  outputChars?: number
  /** Dossier FOUILLÉ par une recherche (Grep/Glob) — jamais un fichier touché, donc hors `path`. */
  searchPath?: string
  /** Motif d'une recherche (Grep/Glob). */
  pattern?: string
  /**
   * Tests joués par cette commande shell et LEUR code de sortie (`tests-du-terminal.ts`), le fait que
   * lit la garde de preuve de fin de tour. Porté par la trace plutôt que par un fragment du flux :
   * après un redémarrage, le flux a disparu avec le processus, la trace se relit dans le journal.
   * `at` : heure d'arrivée, absente d'une trace relue (le journal n'en garde aucune).
   *
   * fix-ok: `changementDeDossier` voyage à côté du libellé : sans lui, `cd ../autre && npm test` se
   * lisait `npm test` et effaçait un rouge du projet courant (reproduit par le contrôle final).
   */
  testsLus?: Array<{
    commande: string
    codeDeSortie: number
    changementDeDossier?: string
    at?: number
  }>
  /** Tests lancés qui ne comptent pas : code de sortie illisible, ou lancés en arrière-plan. */
  testsNonComptes?: string[]
  /** Diff / changements d'un file_change, prêt à afficher. */
  diff?: string
  /** Chemin(s) du fichier touché (file_change). */
  path?: string
  /** Chemins structurés exacts, utilisés pour l'attribution causale par conversation. */
  paths?: string[]
  /** Empreintes exactes rapportées par l'outil, bornées ; aucun contenu de fichier n'est transporté. */
  writtenLineFingerprints?: string[]
  /** Empreintes exactes par chemin quand une preuve couvre plusieurs fichiers. */
  writtenLineFingerprintsByPath?: Record<string, string[]>
  /** Workspace où la mutation a réellement eu lieu (base ou worktree isolé). */
  workspaceRoot?: string
  /** Empreinte du diff Git juste après la mutation, indexée par chemin normalisé. */
  pathFingerprints?: Record<string, string>
  /** Empreinte avant mutation ; `null` signifie que le chemin était Git-clean. */
  pathBaseFingerprints?: Record<string, string | null>
  /** Génération filesystem après mutation, pour détecter une réécriture externe à l'identique. */
  pathGenerationMarkers?: Record<string, string>
  /** Génération filesystem avant mutation ; complète le hash de base pour chaîner causalement. */
  pathBaseGenerationMarkers?: Record<string, string | null>
}

export interface TrustedLearningOracle {
  command: string
  covers: string[]
  attestedFiles: string[]
  attestation: string
  /**
   * La couverture vient des ARGUMENTS de la commande, pas de `covers`.
   *
   * Une seule forme le justifie aujourd'hui : `vitest related <chemins>` joue precisement les tests
   * qui IMPORTENT les fichiers qu'on lui nomme. Sa couverture est donc PROUVEE par construction --
   * on confronte ses arguments aux chemins reellement mutes -- au lieu d'etre declaree dans une liste
   * qu'il faudrait croire. C'est un oracle plus fort que les autres, pas un assouplissement : si UN
   * SEUL chemin mute manque aux arguments, l'attestation est refusee.
   */
  couvreSesArguments?: boolean
}

/** Résultat final d'un tour, après consommation du stream. */
export interface SendResult {
  /** Texte complet assemblé. */
  text: string
  /** Identité du provider ayant répondu (traçabilité / log de tour). */
  provider: string
  /** Id de session à réutiliser pour un `resume` ultérieur, si fourni. */
  sessionId?: string
  /** Le bloc système a-t-il bien été injecté sur ce tour (preuve d'injection). */
  systemInjected: boolean
  /** Tokens/coût réels du tour (undefined si le provider ne les remonte pas). */
  usage?: Usage
  /** Traces bornées observées par le runner local, jamais inventées depuis le texte final. */
  executionEvidence?: ExecutionEvidence[]
  /** Raisonnement/thinking du modèle (blocs reasoning/thinking du stream), conservé pour observation. */
  thinking?: string
  /** Modèle RÉELLEMENT utilisé, tel que rapporté par le provider (peut différer du demandé sur reroute). */
  model?: string
  /** Images/fichiers produits pendant ce tour, normalisés indépendamment du supplier. */
  artifacts?: ChatArtifact[]
  /**
   * Commandes shell coupées en fin de tour, que l'appelant a promis de relancer
   * (`SendOptions.relancerTachesDeFond`). Seules les tâches `local_bash` à commande non vide y
   * figurent : un agent ou une surveillance n'a qu'une DESCRIPTION, jamais exécutable.
   */
  tachesDeFondARelancer?: TacheDeFondARelancer[]
  /** Partie FIXE du contexte mesuree par le CLI (`SendOptions.mesurerContexte`), sans les messages. */
  contexte?: ContexteStatique
}

/** Une commande shell que le CLI a arrêtée à la fin du tour, telle qu'il l'avait lancée. */
export interface TacheDeFondARelancer {
  /** `task_id` du CLI : une tâche signalée deux fois n'est relancée qu'une fois. */
  id: string
  /** Commande shell, sans le préfixe `cd "$(pwd)" &&` du CLI (le dossier est porté par `cwd`). */
  commande: string
  /** Dossier où le CLI tournait : la commande y est relancée. */
  cwd: string
}

/**
 * Un adaptateur provider. Contrat minimal : identité, auth, envoi streamé, reprise.
 * `send` est un async-generator : il yield des `StreamChunk` puis retourne un
 * `SendResult` final (via la valeur de retour du generator).
 */
export interface ProviderAdapter {
  /** Identifiant stable, ex. 'claude' | 'codex'. */
  readonly id: string
  /** Le provider possède un vrai runner local (terminal/fichiers), pas seulement du chat. */
  readonly supportsExecution?: boolean
  /**
   * L'adaptateur REPREND réellement une session passée via `resumeSessionId`.
   *
   * À déclarer `true` UNIQUEMENT si `send` transmet l'identifiant au provider. Rendre un `sessionId`
   * ne suffit pas : `codex` rend son `thread_id` sans savoir le reprendre. L'appelant qui élide
   * l'historique en s'appuyant sur une reprise doit consulter CETTE capacité, jamais la seule
   * présence d'un `sessionId` — sinon il ampute le fil au profit d'une session qui n'existe pas.
   */
  readonly honoursSessionResume?: boolean

  /**
   * S'assure que l'adaptateur est authentifié (OAuth abonnement, PAS clé API).
   * Retourne true si prêt à servir des complétions.
   */
  auth(): Promise<boolean>
  /**
   * Ouvre, si disponible, le flux de connexion interactif officiel du provider. `configDir` : le
   * dossier de session d'un compte visé (multi-comptes ChatGPT), sinon le compte actif.
   */
  startLogin?(configDir?: string): void

  /**
   * Envoie une conversation et streame la réponse.
   * @returns un async generator qui yield des chunks et RETOURNE le SendResult final.
   */
  send(messages: Message[], opts?: SendOptions): AsyncGenerator<StreamChunk, SendResult, void>
  describePrompt?(messages: Message[], opts: SendOptions, model?: string): PromptEnvelope
}
