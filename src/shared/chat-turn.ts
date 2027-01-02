import type { EtapeDatee } from './etapes-du-tour'
import type { ChatArtifact } from './artifacts'
import type { ChatAttachment } from './preload-contracts'

export type ChatTurnStatus = 'streaming' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface PersistedChatTextPart {
  kind: 'text'
  text: string
  streamId?: string
  /**
   * HEURE D'APPARITION de la part (ms depuis l'époque) : celle de son premier fragment. Elle place
   * la part sur le RAIL du tour (« Implémenter 1 + 5 » : colonne d'heures à gauche du
   * fil). Absente sur les tours antérieurs : le rail n'affiche alors aucune heure, il n'en invente pas.
   */
  at?: number
}

/**
 * Une réponse REMPLACÉE par une relance, gardée à sa place : le texte qu'elle a affiché avant d'être
 * refaite. Elle ne vit PAS dans `parts` : le contenu du message, l'historique renvoyé au modèle et les
 * décisions du pilote ne doivent jamais relire une réponse qui a été remplacée. Le fil la montre
 * repliée, juste devant la part de rang `rang`.
 */
export interface PersistedReponseRemplacee {
  rang: number
  parts: PersistedChatTextPart[]
}

export interface PersistedChatActionPart {
  kind: 'action'
  /** Heure de la commande (ms depuis l'époque) — même rôle que `PersistedChatTextPart.at`. */
  at?: number
  actionId?: string
  name: string
  args?: unknown
  ok?: boolean
  data?: unknown
  /**
   * Le tour s'est clos sans que le résultat de cette action arrive (fermeture de l'app, annulation,
   * erreur) : on ne saura JAMAIS son issue. Distinct de `ok: false` (échec constaté) et de
   * `ok === undefined` seul, qui signifierait « encore en cours » — et laissait l'indicateur
   * « N action en cours » collé indéfiniment.
   */
  interrupted?: boolean
  /**
   * SIGNE DE VIE d'une action encore en cours — remplace a chaque battement, efface par le verdict.
   *
   * DEFAUT VECU le 2026-08-25 : `verify` a rejoue la suite unitaire pendant dix minutes
   * et le fil n'a affiche que « 1 action en cours », sans une ligne de plus jusqu'au plafond. Rien
   * ne distinguait, a l'oeil, une suite qui TRAVAILLE d'une suite BLOQUEE ou d'une app plantee.
   *
   * Transitoire par nature : il ne survit jamais au resultat, sinon le fil garderait un compteur
   * mort sous un verdict deja rendu.
   */
  progress?: string
  /**
   * SKILLS ET AGENTS CHOISIS pour cette tache, dans l'ordre ou le pipeline les engage — la phase
   * (ou skill) jouee et le modele qui la joue. TRANSITOIRE comme `progress` : rempli par la vue a
   * partir des evenements `orchestrate-phase` du run, jamais ecrit par le journal du tour.
   *
   * DEMANDE du 2026-09-02 : « le bloc orchestration doit pouvoir etre deplie et afficher les
   * skill/agents choisis pour la task ». Tant que le run tourne, l'action n'a aucun `data` : le fil
   * ne pouvait donc RIEN deplier et ne nommait ni la phase en cours ni l'agent qui la joue.
   */
  pipeline?: PipelineChoice[]
}

/**
 * PROMPT REELLEMENT ENVOYE a une phase du pipeline — meme enveloppe que celle deja affichee dans le
 * fil des sous-agents (`OrchStep.prompt`), remontee jusqu'a la ligne de phase du bloc orchestration.
 *
 * DEMANDE (2026-09-03) : « voir les prompts envoyes a chaque skill ». Le deplie nommait la phase et
 * le modele, mais rien ne disait ce qui leur avait ete transmis — l'information existait pourtant
 * deja, un cran plus loin, dans le panneau des sous-agents.
 *
 * Un SEUL type pour les deux endroits, volontairement : deux declarations du meme prompt finiraient
 * par divenger, et le fil afficherait alors une verite de plus que celle envoyee.
 */
export interface PipelinePrompt {
  provider: string
  model?: string
  transport: string
  system?: string
  messages: Array<{ role: string; content: string }>
  options: Record<string, unknown>
  limitation: string
}

/** Un maillon du pipeline reellement engage : la phase/skill jouee et l'agent qui la joue. */
export interface PipelineChoice {
  /** Phase du pipeline (scout/frame/build/...) ou identifiant de skill, tel que le run l'annonce. */
  phase?: string
  role?: string
  provider?: string
  model?: string
  /**
   * Le prompt REELLEMENT envoye a ce sous-agent, tel que l'enveloppe d'appel le porte. Jamais
   * reconstitue : absent quand l'etape n'a pas (encore) rendu son appel.
   */
  prompt?: string
  /**
   * Ce que l'etape a RENDU : la conclusion du sous-agent, ou — pour le controle final (`gate`) —
   * la decision et son motif, tels que l'orchestrateur les a ecrits.
   */
  outcome?: string
  /**
   * Le RAISONNEMENT du sous-agent pendant cette etape, accumule fragment par fragment pendant qu'il
   * tourne, puis complete par l'etape terminee s'il n'en est rien arrive en direct.
   *
   * DEMANDE (2026-10-13) : la ligne de vie du bloc montrait des bouts de cette reflexion
   * (« and now 1/2 could ») qu'on ne retrouvait nulle part en depliant. Transitoire comme le reste
   * de `pipeline` : jamais ecrit par le journal du tour.
   */
  raisonnement?: string
  /** La liste d'étapes que l'agent tient pendant cette phase. Transitoire, comme le raisonnement. */
  etapes?: readonly EtapeDatee[]
  /** Faux quand l'etape a echoue (ou que le controle final a refuse) : l'affichage doit le montrer. */
  ok?: boolean
  /**
   * Vrai quand l'etape a ete coupee par le bouton Stop du chat : ni reussie ni en echec, et `ok`
   * reste alors absent. Un Stop compte comme un arret voulu, pas comme une panne.
   */
  annule?: boolean
}

export interface PersistedChatArtifactPart {
  kind: 'artifact'
  artifact: ChatArtifact
}

/**
 * ERREUR STRUCTURÉE d'un tour. Avant, l'échec était poussé comme une part texte `⚠️ …` :
 * indistinguable d'un contenu produit par le modèle (copié, cité, relu comme une réponse), sans
 * cause exploitable ni sémantique d'alerte. La cause dit OÙ ça a cassé, pour que la reprise
 * proposée soit la bonne.
 */
export interface PersistedChatErrorPart {
  kind: 'error'
  /** `send` : l'appel n'est jamais parti. `turn` : le tour est parti et a échoué. */
  cause: 'send' | 'turn'
  message: string
}

export type PersistedChatPart =
  | PersistedChatTextPart
  | PersistedChatActionPart
  | PersistedChatArtifactPart
  | PersistedChatErrorPart

export interface ChatTurnRuntime {
  provider: string
  model?: string
  reasoningEffort?: string
  sessionId?: string
  /**
   * Ce tour a été ouvert depuis une fenêtre, donc par une personne. Absent : une règle, une tâche
   * planifiée, le scout, un autre fil, ou un tour écrit avant ce champ. Seule cette marque autorise
   * la reprise automatique après quota (`etatDeRepriseDuFil`) : un tour de règle a des
   * bornes (`chat-dispatch.ts`) que cette reprise n'a pas.
   */
  ouvertDepuisLeChat?: true
  /** Rapproche le conseil enregistré du brouillon de la fenêtre qui l'a envoyé. */
  tentativeCouncil?: string
}

export interface ChatTurnState {
  turnId: string
  status: ChatTurnStatus
  parts: PersistedChatPart[]
  runtime?: ChatTurnRuntime
  error?: string
  /**
   * Raisonnement du modèle, CONSERVÉ avec le tour — sans lui, le bloc « Réflexion » du fil est
   * vide dès qu'on recharge la conversation : la pensée n'existait que le temps du stream.
   * Borné à la FIN (c'est la partie qui conclut) pour ne pas gonfler `conversations.json`.
   */
  reasoning?: string
  /**
   * Décodage d’image de la skill look, affiché À PART du raisonnement et JAMAIS renvoyé au modèle :
   * il n’entre ni dans `parts` ni dans `flattenChatPartsForModel`. Borné comme `reasoning` :
   * seule sa FIN est gardée (`REASONING_MAX`), pour ne pas gonfler `conversations.json`.
   */
  lookDecode?: string
  /**
   * JOURNAL DES ACTIONS du tour — une ligne par signe de vie du fournisseur (`Read · src/a.ts`,
   * `Bash · npm test`…), dans l'ordre. Conservé avec le tour pour la MÊME raison que `reasoning` :
   * sans lui, le bloc « Actions » du fil se vidait dès qu'on rechargeait la conversation, alors que
   * c'est la seule trace lisible de ce que l'agent a fait quand la pensée du modèle arrive chiffrée.
   */
  actionsLog?: string[]
  /**
   * DURÉE DU RAISONNEMENT, en millisecondes : le chiffre de la capsule « Raisonnement » du fil
   * (variante R5). Même mesure que le compteur en direct — du début du tour à sa clôture
   * — pour que le chiffre ne change pas d'un rechargement à l'autre. Conservée avec le tour pour la
   * même raison que `reasoning` : sans elle, un tour relu affichait « Raisonnement terminé » sans
   * aucun compteur. Absente sur les tours antérieurs : la capsule n'invente alors aucun chiffre.
   */
  reasoningMs?: number
  /**
   * TESTS LANCÉS PAR L'AGENT DANS SON PROPRE TERMINAL, avec leur code de sortie — dans l'ordre.
   *
   * Demande (2026-10-22) : la carte du fil ne comptait comme preuve que `verify` et les
   * orchestrations. Le tour « vazy », 295/295 tests verts joués au terminal, y restait
   * « sans preuve » : l'adaptateur tenait la commande et son issue, et n'en laissait sortir que
   * deux lignes de texte (« Bash · … », « Bash terminé »). Absent sur les tours antérieurs.
   */
  testsDuTerminal?: TestDuTerminal[]
  /**
   * Les fichiers du projet que ce tour a écrits, par ses outils d'édition comme par son terminal.
   * VIDE est un fait (« rien écrit »), ABSENT veut dire qu'on ne le sait pas (tour ancien, photo du
   * dossier impossible) : la carte du fil ne dit « rien à vérifier » que sur le premier.
   */
  fichiersEcrits?: string[]
  /** Les preuves qu'aucun code de sortie ne porte (`AutresPreuves`). ABSENT = inconnu, pas « aucune ». */
  autresPreuves?: AutresPreuves
  /**
   * Réponses remplacées par une relance, gardées repliées dans le fil (`PersistedReponseRemplacee`).
   * Hors de `parts` : elles ne comptent ni dans le contenu, ni dans l'historique renvoyé au modèle.
   */
  reponsesRemplacees?: PersistedReponseRemplacee[]
}

/**
 * Un test joué par l'agent dans son terminal. Le code est celui DU TEST — jamais celui d'un
 * `| tail` ou d'un `echo` qui le suit : `src/main/providers/tests-du-terminal.ts` en décide.
 */
export interface TestDuTerminal {
  /** La commande de test, sans ses redirections ni son `timeout` : « npm run typecheck ». */
  commande: string
  codeDeSortie: number
  /**
   * Les changements de dossier qui l'ont précédé dans sa ligne, tels que lancés : « cd ../autre ».
   * Un `cd` vers le dossier du tour n'en est pas un. Absent : aucun, ou tour antérieur.
   */
  changementDeDossier?: string
  /** Heure d'arrivée du résultat (ms epoch) : range la preuve parmi les `verify` du même tour. */
  at?: number
}

/**
 * La commande réellement jouée : c'est elle que lisent le Board et la relance, jamais `commande`
 * seule. `cd ../autre && npm test` est une chaîne, donc inconnue pour la règle de couverture
 * (`preuve-du-tour.ts`) : elle ne rachète rien, rien ne la rachète, et deux dossiers gardent deux
 * clés (objection du contrôle final : `npm test` lu sans son `cd` donnait « Fait » à tort).
 *
 * fix-ok: `testDuMaillon` perdait le `cd`, et le réducteur plus bas recopiait les champs un par un.
 */
export function commandeJouee(
  test: Pick<TestDuTerminal, 'commande' | 'changementDeDossier'>
): string {
  return test.changementDeDossier
    ? `${test.changementDeDossier} && ${test.commande}`
    : test.commande
}

/**
 * Ce que le terminal a montré sans rendre un code de test : la ligne « Preuves » du fil doit pouvoir
 * dire « issue inconnue » et compter une capture après un rechargement. Hors de `testsDuTerminal`,
 * que le Board lit : une issue inconnue n'y est ni verte ni rouge.
 */
export interface AutresPreuves {
  /** Tests (ou captures) lancés dont l'issue n'a pas pu être lue. `at` : fin de l'appel au modèle. */
  sansIssue: { commande: string; at?: number }[]
  /** Commandes de capture d'écran qui ont réussi. */
  captures: string[]
}

/** Plafond des tests gardés par tour : un tour qui boucle sur ses tests ne gonfle pas le fil. */
export const TESTS_DU_TERMINAL_MAX = 100
/**
 * Longueur gardée d'une commande de test, assez grande pour la lire ENTIÈRE : 300 coupait 117
 * commandes sur les demandes refusées du 29/10 au 01/11, et une commande coupée ne peut
 * ni couvrir un rouge ni être couverte (`preuve-du-tour.ts`). Le même plafond est écrit en dur dans
 * `LIBELLE_MAX` (`tests-du-terminal.ts`), dont le code part dans un script de hook sans import.
 */
export const COMMANDE_DE_TEST_MAX = 4000

function estUnTestDuTerminal(valeur: unknown): valeur is TestDuTerminal {
  if (!valeur || typeof valeur !== 'object') return false
  const test = valeur as Record<string, unknown>
  return (
    typeof test.commande === 'string' &&
    test.commande.trim() !== '' &&
    Number.isInteger(test.codeDeSortie) &&
    (test.changementDeDossier === undefined || typeof test.changementDeDossier === 'string') &&
    (test.at === undefined || (typeof test.at === 'number' && Number.isFinite(test.at)))
  )
}

/** Validation STRICTE (fichier des conversations) : tout ou rien, comme les autres champs du tour. */
export function sontDesTestsDuTerminal(valeur: unknown): valeur is TestDuTerminal[] {
  return Array.isArray(valeur) && valeur.every(estUnTestDuTerminal)
}

/**
 * Lecture TOLÉRANTE (événement reçu d'ailleurs) : garde les entrées valides, jette le reste. Un
 * code non entier n'est pas un code de sortie : l'entrée est jetée, jamais arrondie.
 */
export function lireTestsDuTerminal(valeur: unknown): TestDuTerminal[] {
  if (!Array.isArray(valeur)) return []
  return valeur.filter(estUnTestDuTerminal).map((test) => {
    const changementDeDossier = test.changementDeDossier?.trim().slice(0, COMMANDE_DE_TEST_MAX)
    return {
      commande: test.commande.trim().slice(0, COMMANDE_DE_TEST_MAX),
      codeDeSortie: test.codeDeSortie,
      ...(changementDeDossier ? { changementDeDossier } : {}),
      ...(test.at === undefined ? {} : { at: test.at })
    }
  })
}

const estUneIssueInconnue = (valeur: unknown): valeur is { commande: string; at?: number } => {
  const test = valeur as { commande?: unknown; at?: unknown } | null
  return (
    typeof test?.commande === 'string' &&
    test.commande.trim() !== '' &&
    (test.at === undefined || (typeof test.at === 'number' && Number.isFinite(test.at)))
  )
}

/** Validation STRICTE (fichier des conversations). */
export function sontDAutresPreuves(valeur: unknown): valeur is AutresPreuves {
  const preuves = valeur as Partial<AutresPreuves> | null
  return (
    Array.isArray(preuves?.sansIssue) &&
    preuves.sansIssue.every(estUneIssueInconnue) &&
    Array.isArray(preuves.captures) &&
    preuves.captures.every((commande) => typeof commande === 'string')
  )
}

/** Lecture TOLÉRANTE et bornée. Une valeur d'une autre forme reste inconnue (`undefined`). */
export function lireAutresPreuves(valeur: unknown): AutresPreuves | undefined {
  if (!sontDAutresPreuves(valeur)) return undefined
  return {
    sansIssue: valeur.sansIssue.slice(-TESTS_DU_TERMINAL_MAX).map(({ commande, at }) => ({
      commande: commande.trim().slice(0, COMMANDE_DE_TEST_MAX),
      ...(at === undefined ? {} : { at })
    })),
    captures: valeur.captures
      .slice(-TESTS_DU_TERMINAL_MAX)
      .map((commande) => commande.trim().slice(0, COMMANDE_DE_TEST_MAX))
  }
}

/** Plafond des chemins gardés par tour : au-delà, la carte sait déjà que le tour a écrit. */
export const FICHIERS_ECRITS_MAX = 200
const CHEMIN_ECRIT_MAX = 400

/** Validation STRICTE (fichier des conversations) : tout ou rien. */
export function sontDesFichiersEcrits(valeur: unknown): valeur is string[] {
  return Array.isArray(valeur) && valeur.every((chemin) => typeof chemin === 'string')
}

/**
 * Lecture TOLÉRANTE : garde les chemins, jette le reste. Sans tableau, rend `undefined` — « on ne
 * sait pas » ne doit jamais devenir « rien écrit ».
 */
export function lireFichiersEcrits(valeur: unknown): string[] | undefined {
  if (!Array.isArray(valeur)) return undefined
  const chemins: string[] = []
  for (const brut of valeur) {
    if (typeof brut !== 'string') continue
    const chemin = brut.trim().replaceAll('\\', '/').slice(0, CHEMIN_ECRIT_MAX)
    if (chemin && !chemins.includes(chemin)) chemins.push(chemin)
  }
  return chemins.slice(0, FICHIERS_ECRITS_MAX)
}

/**
 * Plafond du raisonnement conservé par tour, et SEULE borne du fil (direct, tour enregistré, ligne de
 * phase) : celle du fournisseur (`THINKING_CAP`, src/main/providers/thinking.ts). À 4 000, le début
 * d'une pensée sortait du bloc pendant qu'on la lisait (2026-10-28 : « le petit 1
 * commence a disparaitre »).
 */
export const REASONING_MAX = 20_000

/**
 * Plafonds du journal d'actions, les MÊMES en direct et dans le tour enregistré.
 * (2026-10-28) : 500 lignes de 300 caractères, coupées sans le dire — sur un long tour, les premières
 * actions sortaient du bloc pendant qu'on le lisait. Les bornes ne protègent plus que d'un tour
 * démesuré, et toute coupe est ÉCRITE dans le journal (`bornerJournalDActions`).
 */
export const ACTIONS_LOG_MAX = 2_000
export const ACTIONS_LINE_MAX = 4_000

const MARQUE_LIGNES_OMISES = /^… (\d+) lignes plus anciennes non gardées/

/** Une ligne du journal, entière ; au-delà de la borne, la coupe est dite. */
export function bornerLigneDAction(ligne: string): string {
  const propre = ligne.trim()
  if (propre.length <= ACTIONS_LINE_MAX) return propre
  return `${propre.slice(0, ACTIONS_LINE_MAX)}… [${propre.length - ACTIONS_LINE_MAX} caractères coupés]`
}

/**
 * Garde les `ACTIONS_LOG_MAX` dernières lignes et, s'il en manque, une ligne de TÊTE qui dit combien.
 * Re-borner un journal déjà borné cumule le compte : une seule marque, jamais une pile.
 */
export function bornerJournalDActions(lignes: readonly string[]): string[] {
  const marque = lignes[0] ? MARQUE_LIGNES_OMISES.exec(lignes[0]) : null
  const dejaOmises = marque ? Number(marque[1]) : 0
  const corps = marque ? lignes.slice(1) : lignes
  if (corps.length <= ACTIONS_LOG_MAX) return [...lignes]
  const omises = dejaOmises + corps.length - ACTIONS_LOG_MAX
  return [
    `… ${omises} lignes plus anciennes non gardées (journal borné à ${ACTIONS_LOG_MAX} lignes)`,
    ...corps.slice(-ACTIONS_LOG_MAX)
  ]
}

/** Vrai pour la ligne de tête posée par `bornerJournalDActions`. */
export function estMarqueDeLignesOmises(ligne: string): boolean {
  return MARQUE_LIGNES_OMISES.test(ligne)
}

/**
 * Le battement d'outil ENTIER : `Outil · <cible complete>` quand le libelle a ete coupe.
 *
 * Le fournisseur coupe la cible a 120 caracteres pour l'affichage et garde l'entiere dans
 * `statusTarget` (providers/claude.ts). Juger une commande sur son moignon est faux dans les deux
 * sens : rejoue sur les 134 commandes Bash, `R=...; DEST=...; for d in ...` passait pour
 * une lecture PURE alors que son `cp` / `rm -r` tombait apres la coupure. Seule la forme
 * `Outil · cible` est reconstruite ; le battement « Bash en cours - 2 min - ... » reste tel quel.
 *
 * PARTAGÉ depuis le 2026-10-28 : le journal du bloc Actions (direct ET tour enregistré) garde
 * lui aussi la ligne entière — en dépliant une action, on lisait jusque-là la commande amputée.
 */
export function statutComplet(status: string | undefined, statusTarget?: string): string {
  const texte = status ?? ''
  if (!statusTarget) return texte
  const outil = /^(\w+) · /.exec(texte)
  return outil ? `${outil[1]} · ${statusTarget}` : texte
}

/** La cible entière qu'un `provider-status` porte dans `data.target` (agent-pilot.ts), sinon rien. */
export function cibleEntiereDe(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined
  const cible = (data as { target?: unknown }).target
  return typeof cible === 'string' && cible ? cible : undefined
}

export type ChatTurnEvent =
  /** `at` : heure du fragment ; seul celui qui OUVRE une part la date (`PersistedChatTextPart.at`). */
  | { kind: 'delta'; streamId: string; text: string; at?: number }
  /** Raisonnement du modèle : s'accumule dans le tour, n'entre JAMAIS dans la réponse (`parts`). */
  | { kind: 'reasoning'; text: string }
  /**
   * Décodage d’image de la skill look : le raisonnement émis APRÈS le chargement de `look`, dans le même
   * tour. S’accumule dans `lookDecode`, jamais dans la réponse ni renvoyé au modèle. Statut INCHANGÉ.
   */
  | { kind: 'look-decode'; text: string }
  /** Journal des actions du tour, écrit EN UNE FOIS à la clôture (comme `reasoning`). */
  | { kind: 'actions-log'; lines: string[] }
  /** Durée du raisonnement (début du tour -> clôture), écrite EN UNE FOIS à la clôture. */
  | { kind: 'reasoning-duration'; ms: number }
  /**
   * Tests joués par l'agent dans son terminal, écrits DÈS leur résultat (pas à la clôture) : un tour
   * qui plante après ses tests garde quand même leur preuve. `at` date chacun d'eux.
   */
  | {
      kind: 'tests-du-terminal'
      tests: TestDuTerminal[]
      at?: number
      /** Relevé en fin d'appel au modèle ; listes vides comprises, qui disent « rien d'autre ». */
      autresPreuves?: AutresPreuves
    }
  /** Les fichiers qu'un appel au modèle vient d'écrire ; une liste vide se garde aussi. */
  | { kind: 'fichiers-ecrits'; chemins: string[] }
  /**
   * Retire le texte d'un flux. `conclusionSeule` : seulement son DERNIER passage, celui qui suit le
   * dernier geste (action, image) — voir `rangsEffacesParLeReset`. `remplacee` : une relance refait
   * cette réponse ; le texte retiré se garde replié dans le fil (`reponsesRemplacees`).
   */
  | { kind: 'stream-reset'; streamId: string; conclusionSeule?: true; remplacee?: true }
  | { kind: 'resumed' }
  | {
      kind: 'command'
      actionId: string
      name: string
      args?: unknown
      /** Heure de la commande : date l'action qu'elle crée (`PersistedChatActionPart.at`). */
      at?: number
      /**
       * `actionId` d'une action de meme nom qui avait ECHOUE plus tot dans le tour et que celle-ci
       * retente. Absent sur les anciens evenements et sur les actions qui ne rattrapent rien : tout
       * lecteur doit rester tolerant a son absence.
       */
      repriseProbableDe?: string
    }
  | {
      kind: 'result'
      actionId: string
      name: string
      ok?: boolean
      data?: unknown
      /** `actionId` de l'action EN ECHEC que cette reussite rattrape (meme nom, meme cible). */
      retryOf?: string
      /** Payload brut durable, reserve a la reprise du modele et jamais projete dans la vue. */
      attachments?: ChatAttachment[]
    }
  /** Battement d'avancement d'une action en cours : ne resout rien, ne cree rien. */
  | { kind: 'progress'; actionId: string; text: string }
  | { kind: 'artifact'; artifact: ChatArtifact }
  | { kind: 'done'; sessionId?: string }
  /**
   * Echec du tour.
   *
   * `transient` marque un echec qui ne raconte AUCUN travail : un refus de reprise TEMPORAIRE au
   * demarrage (un appel provider encore actif, l'appel se regle seul). Mesure du 2026-09-07
   * (journal des conversations a 07:48:19Z) : ces refus ont ecrit dans 11 conversations
   * vieilles de plusieurs jours, ce qui a bouge leur date de derniere touche -- elles sont
   * remontees en tete de liste et repassees en pastille « termine, non lu ». L'utilisateur a vu sa
   * liste repeinte par un evenement qui n'a rien produit. Le drapeau existe pour que le magasin
   * garde la date d'origine (cf. `applyTurnEvent`).
   */
  | { kind: 'failed'; error: string; transient?: true }
  | { kind: 'cancelled' }
  | { kind: 'interrupted' }

const SENSITIVE_KEY = /(?:password|passwd|secret|token|api[-_]?key|authorization|cookie)/i
const MAX_DEPTH = 6
const MAX_KEYS = 80
const MAX_ARRAY = 80
/** Exporte pour qu'un lecteur du fil sache DIRE qu'une valeur y a ete coupee. */
export const MAX_STRING = 12_000

export function sanitizePersistedValue(value: unknown): unknown {
  const seen = new WeakSet<object>()

  const visit = (current: unknown, depth: number, key?: string): unknown => {
    if (key && SENSITIVE_KEY.test(key)) return '[masqué]'
    if (typeof current === 'string')
      return current.length > MAX_STRING ? `${current.slice(0, MAX_STRING)}…` : current
    if (
      current === null ||
      typeof current === 'number' ||
      typeof current === 'boolean' ||
      current === undefined
    )
      return current
    if (typeof current !== 'object') return String(current)
    if (depth >= MAX_DEPTH) return '[profondeur limitée]'
    if (seen.has(current)) return '[référence circulaire]'
    seen.add(current)
    if (Array.isArray(current))
      return current.slice(0, MAX_ARRAY).map((item) => visit(item, depth + 1))

    const output: Record<string, unknown> = {}
    for (const [entryKey, entryValue] of Object.entries(current).slice(0, MAX_KEYS))
      output[entryKey] = visit(entryValue, depth + 1, entryKey)
    return output
  }

  return visit(value, 0)
}

export function createChatTurn(turnId: string, runtime?: ChatTurnRuntime): ChatTurnState {
  return { turnId, status: 'streaming', parts: [], ...(runtime ? { runtime } : {}) }
}

/**
 * JAMAIS DE BULLE VIDE — y compris sur un tour ANNULE ou INTERROMPU.
 *
 * Constate (message 5) : l'utilisateur commence une phrase, se corrige, le tour est
 * annule — et il ne reste RIEN a lire. La regle « jamais de bulle vide » existait deja, mais seulement
 * sur les chemins ou le modele avait parle ; une annulation precoce y echappait.
 *
 * Un tour clos sans un mot est indistinguable d'une panne : l'utilisateur ne sait pas s'il a interrompu
 * quelque chose, ni si du travail a ete perdu. Le mot est ajoute UNIQUEMENT si rien d'autre n'existe —
 * un tour qui a deja parle garde sa reponse intacte.
 */
// Tour caea20e6-d64b-436a-9af7-6912bdd13943 (saisie ts 1790162049307) : « annulé » sans
// auteur a ete lu comme « réponse bizarre ». `cancelled` n'est pose que par un Stop (chat-turn-arret.ts) :
// le dire, et dire quoi faire.
export const MOT_ANNULE =
  'Tour arrêté (bouton Stop) avant toute réponse — rien n’a été exécuté. Renvoie ton message si l’arrêt était involontaire.'
const MOT_INTERROMPU =
  'Tour interrompu avant sa conclusion — le travail lancé a pu ne pas rendre son résultat.'

function avecMotSiVide(parts: PersistedChatPart[], mot: string): PersistedChatPart[] {
  return parts.length > 0 ? parts : [{ kind: 'text', text: mot }]
}

/**
 * L'heure d'un événement ne sert QUE s'il ouvre une part (`reduceChatTurn` la pose sur la part
 * créée). Un delta qui prolonge la part en cours la retire donc avant d'être écrit dans le journal
 * de la conversation : sinon chaque fragment de texte y porterait une heure que rien ne lira.
 */
export function sansHeureInutile(
  parts: readonly PersistedChatPart[],
  event: ChatTurnEvent
): ChatTurnEvent {
  if (event.kind === 'delta' && event.at !== undefined) {
    const previous = parts.at(-1)
    if (previous?.kind === 'text' && previous.streamId === event.streamId) {
      const { at: _inutile, ...sansHeure } = event
      return sansHeure
    }
  }
  if (event.kind === 'command' && event.at !== undefined) {
    if (parts.some((part) => part.kind === 'action' && part.actionId === event.actionId)) {
      const { at: _inutile, ...sansHeure } = event
      return sansHeure
    }
  }
  return event
}

/**
 * Les RANGS des parts qu'un `stream-reset` retire — LA définition unique, que suivent le réducteur,
 * la coupure des consignes enregistrées (`conversations.ts`) et celle du direct (`ChatView.tsx`).
 *
 * Sans `conclusionSeule` : tout le texte du flux. Avec : seulement son dernier passage, en remontant
 * depuis sa dernière part de texte jusqu'au premier geste (action, image, autre flux). Mesure du
 * 2026-10-31 (tour 79a873fa) : une relance « tu promets un compte-rendu » effaçait le
 * flux ENTIER d'un appel de 3 h — 30 blocs, 8 384 caractères de récit du travail — alors que le
 * modèle ne refaisait que sa conclusion.
 */
export function rangsEffacesParLeReset(
  parts: readonly { kind: string; streamId?: string }[],
  event: { streamId: string; conclusionSeule?: true }
): number[] {
  const duFlux = (part: { kind: string; streamId?: string } | undefined): boolean =>
    part?.kind === 'text' && part.streamId === event.streamId
  if (!event.conclusionSeule) return parts.flatMap((part, rang) => (duFlux(part) ? [rang] : []))
  let rang = parts.length - 1
  while (rang >= 0 && !duFlux(parts[rang])) rang -= 1
  const rangs: number[] = []
  for (; rang >= 0 && duFlux(parts[rang]); rang -= 1) rangs.unshift(rang)
  return rangs
}

/**
 * UNE RELANCE GARDE LA RÉPONSE QU'ELLE REMPLACE, repliée à sa place.
 *
 * Le texte retiré de `parts` (comme avant) ne disparaît plus du fil : il se pose ici avec son rang, et
 * le rendu le montre replié, juste devant la part qui le suivait. Les réponses déjà gardées reculent
 * d'autant de parts retirées qui les précèdent, pour rester à leur place.
 */
function garderLaReponseRemplacee(
  state: ChatTurnState,
  rangs: readonly number[]
): PersistedReponseRemplacee[] {
  const deplacees = (state.reponsesRemplacees ?? []).map((reponse) => ({
    ...reponse,
    rang: reponse.rang - rangs.filter((rang) => rang < reponse.rang).length
  }))
  const parts = rangs.flatMap((rang) => {
    const part = state.parts[rang]
    return part?.kind === 'text' ? [part] : []
  })
  const premier = rangs[0]
  if (premier === undefined || parts.length === 0) return deplacees
  return [...deplacees, { rang: premier, parts }]
}

export function reduceChatTurn(state: ChatTurnState, event: ChatTurnEvent): ChatTurnState {
  if (event.kind === 'resumed') return { ...state, status: 'streaming', error: undefined }

  if (event.kind === 'reasoning') {
    if (!event.text) return state
    // Le statut est INCHANGÉ : penser n'est ni parler ni terminer. Un tour déjà clos qui reçoit son
    // raisonnement (émis à la clôture) doit rester clos.
    return { ...state, reasoning: `${state.reasoning ?? ''}${event.text}`.slice(-REASONING_MAX) }
  }

  if (event.kind === 'look-decode') {
    // fix-ok: cause mesurée — sans ce cas, le réducteur tombait dans son retour final et passait le tour
    // en « interrupted » (test rouge : statut 'interrupted' au lieu de 'streaming', lookDecode absent).
    // Statut INCHANGÉ, comme `reasoning` : décoder une image est penser, pas répondre. Le texte n'est
    // jamais écrit dans `parts` : c'est ce qui le tient hors de ce que l'app renvoie au modèle.
    if (!event.text) return state
    return { ...state, lookDecode: `${state.lookDecode ?? ''}${event.text}`.slice(-REASONING_MAX) }
  }

  if (event.kind === 'actions-log') {
    // Statut INCHANGÉ, comme pour `reasoning` : agir n'est ni parler ni terminer, et ce journal
    // arrive à la clôture — un tour déjà clos qui le reçoit doit rester clos.
    const lignes = event.lines.map(bornerLigneDAction).filter((ligne) => ligne !== '')
    if (lignes.length === 0) return state
    return { ...state, actionsLog: bornerJournalDActions(lignes) }
  }

  if (event.kind === 'reasoning-duration') {
    // Statut INCHANGÉ, comme `reasoning` et `actions-log` : la durée arrive à la clôture, un tour
    // déjà clos qui la reçoit reste clos. Une valeur qui n'est pas une durée est ignorée.
    if (!Number.isFinite(event.ms) || event.ms < 0) return state
    return { ...state, reasoningMs: Math.round(event.ms) }
  }

  if (event.kind === 'tests-du-terminal') {
    // Statut INCHANGÉ : un test joué n'est ni une réponse ni une clôture.
    const recus = lireTestsDuTerminal(event.tests).map(({ at: atDuTest, ...test }) => {
      const at = event.at ?? atDuTest
      return { ...test, ...(at === undefined ? {} : { at }) }
    })
    const autres = lireAutresPreuves(event.autresPreuves)
    if (recus.length === 0 && !autres) return state
    return {
      ...state,
      ...(recus.length > 0
        ? {
            testsDuTerminal: [...(state.testsDuTerminal ?? []), ...recus].slice(
              -TESTS_DU_TERMINAL_MAX
            )
          }
        : {}),
      ...(autres
        ? {
            autresPreuves: lireAutresPreuves({
              sansIssue: [
                ...(state.autresPreuves?.sansIssue ?? []),
                ...autres.sansIssue.map(({ commande }) => ({
                  commande,
                  ...(event.at === undefined ? {} : { at: event.at })
                }))
              ],
              captures: [...(state.autresPreuves?.captures ?? []), ...autres.captures]
            })
          }
        : {})
    }
  }

  if (event.kind === 'fichiers-ecrits') {
    // Statut INCHANGÉ. Les appels d'un même tour se cumulent ; une liste vide pose le fait.
    const recus = lireFichiersEcrits(event.chemins)
    if (!recus) return state
    return {
      ...state,
      fichiersEcrits: lireFichiersEcrits([...(state.fichiersEcrits ?? []), ...recus])
    }
  }

  if (event.kind === 'delta') {
    if (!event.text) return state
    const parts = state.parts.slice()
    const previous = parts.at(-1)
    if (previous?.kind === 'text' && previous.streamId === event.streamId)
      parts[parts.length - 1] = { ...previous, text: previous.text + event.text }
    else
      parts.push({
        kind: 'text',
        streamId: event.streamId,
        text: event.text,
        ...(event.at === undefined ? {} : { at: event.at })
      })
    // Un texte TARDIF ne rouvre pas un tour clos : seul `resumed` le rouvre. Sinon une ligne émise
    // en parallèle du modèle (« Compréhension », lectures-du-tour.ts) après un échec rapide laissait
    // le tour `streaming` pour toujours, et le fil gardait un spinner fantôme (conv-2808).
    return { ...state, parts }
  }

  if (event.kind === 'stream-reset') {
    const rangs = rangsEffacesParLeReset(state.parts, event)
    const effaces = new Set(rangs)
    const parts = state.parts.filter((_part, rang) => !effaces.has(rang))
    if (!event.remplacee) return { ...state, parts }
    const gardees = garderLaReponseRemplacee(state, rangs)
    return gardees.length ? { ...state, parts, reponsesRemplacees: gardees } : { ...state, parts }
  }

  if (event.kind === 'command') {
    /**
     * `actionId` est l'IDENTITE de l'action : deux parts ne peuvent pas la partager. Une commande
     * RE-EMISE (reprise d'un tour dont l'action n'etait pas resolue) doit donc retrouver sa part,
     * pas en ajouter une seconde — le fil montrait sinon DEUX blocs pour une seule action, l'un
     * muet et l'autre portant l'issue (capture du 2026-09-04). On garde le PLUS RICHE : l'issue et
     * les details deja recus survivent, seuls les arguments manquants sont completes.
     */
    const existant = state.parts.findIndex(
      (part) => part.kind === 'action' && part.actionId === event.actionId
    )
    const nouvelleAction = {
      kind: 'action' as const,
      actionId: event.actionId,
      name: event.name,
      ...(event.args === undefined ? {} : { args: sanitizePersistedValue(event.args) }),
      // Une commande RE-EMISE garde l'heure de sa part existante (`...precedent` ci-dessous).
      ...(event.at === undefined ? {} : { at: event.at })
    }
    if (existant < 0) return { ...state, parts: [...state.parts, nouvelleAction] }
    const parts = state.parts.slice()
    const precedent = parts[existant] as PersistedChatActionPart
    parts[existant] = { ...nouvelleAction, ...precedent, name: event.name }
    return { ...state, parts }
  }

  if (event.kind === 'progress') {
    const parts = state.parts.slice()
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const part = parts[index]
      if (part.kind !== 'action' || part.actionId !== event.actionId) continue
      // Une action DEJA close ne redevient pas vivante parce qu'un battement arrive en retard :
      // la course est reelle (le tampon est vide par intervalle, le verdict par la fin du process).
      if (part.ok !== undefined || part.interrupted) break
      parts[index] = { ...part, progress: event.text }
      break
    }
    return { ...state, parts }
  }

  if (event.kind === 'result') {
    const parts = state.parts.slice()
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const part = parts[index]
      if (part.kind !== 'action' || part.actionId !== event.actionId) continue
      // `progress` est retire explicitement : le verdict REMPLACE le signe de vie, il ne cohabite
      // pas avec lui.
      const { progress: _vivant, ...sansSigneDeVie } = part
      parts[index] = {
        ...sansSigneDeVie,
        ok: event.ok,
        ...(event.data === undefined ? {} : { data: sanitizePersistedValue(event.data) })
      }
      break
    }
    return { ...state, parts }
  }

  if (event.kind === 'artifact') {
    const existing = state.parts.findIndex(
      (part) => part.kind === 'artifact' && part.artifact.id === event.artifact.id
    )
    if (existing < 0)
      return {
        ...state,
        parts: [...state.parts, { kind: 'artifact', artifact: event.artifact }]
      }
    const parts = state.parts.slice()
    parts[existing] = { kind: 'artifact', artifact: event.artifact }
    return { ...state, parts }
  }

  if (event.kind === 'done')
    return {
      ...state,
      status: 'completed',
      ...(event.sessionId
        ? {
            runtime: {
              provider: state.runtime?.provider ?? 'unknown',
              ...state.runtime,
              sessionId: event.sessionId
            }
          }
        : {})
    }
  if (event.kind === 'failed')
    return {
      ...state,
      status: 'failed',
      error: event.error,
      parts: state.parts
        // Le mot du Stop n'est pas une réponse : un échec qui suit l'annulation (coupure du veilleur
        // d'inactivité) le retire, sa cause s'affiche dans le bloc d'erreur.
        .filter((part) => !(part.kind === 'text' && part.text === MOT_ANNULE))
        .map((part) =>
          part.kind === 'action' && part.ok === undefined ? { ...part, ok: false } : part
        )
    }
  if (event.kind === 'cancelled')
    return { ...state, status: 'cancelled', parts: avecMotSiVide(state.parts, MOT_ANNULE) }
  // INTERROMPU : le tour est clos sans que les actions en vol puissent aboutir. Les laisser en
  // `ok === undefined` les ferait lire « encore en cours » par toutes les surfaces (fil, graphe) —
  // c'est exactement l'état zombie d'un run tué par la fermeture de l'app. `interrupted` dit la
  // vérité : l'issue ne viendra jamais, sans la maquiller en échec constaté (`ok: false`).
  return {
    ...state,
    status: 'interrupted',
    parts: avecMotSiVide(state.parts, MOT_INTERROMPU).map((part) =>
      part.kind === 'action' && part.ok === undefined && !part.interrupted
        ? { ...part, interrupted: true }
        : part
    )
  }
}

/**
 * Retire une ANNONCE D'INTENTION en tete, quand le resultat suit juste apres.
 *
 * Mesure le 2026-08-16 : dernier defaut refuse par le juge d'experience. L'agent ecrit « Je dois
 * d'abord lire le contenu de src/shared pour donner un nombre verifie. » PUIS donne le nombre. Une
 * fois le resultat la, cette phrase n'apporte rien — elle raconte une intention deja depassee.
 *
 * Le prompt l'interdit deja en toutes lettres (« n'annonce jamais un lancement avant son resultat »)
 * et n'a pas suffi — comme pour les cinq gardes precedentes. Une relance mecanique couterait un appel
 * modele pour un defaut purement cosmetique : on nettoie donc a l'AFFICHAGE, sans depense.
 *
 * Etroit par construction : SEULE la premiere ligne, SEULEMENT si du texte la suit, et seulement si
 * elle annonce au futur. Un refus (« je ne peux pas ») ou une explication ne sont jamais touches.
 */
const ANNONCE_EN_TETE = /^\s*je (?:dois|vais|commence par|cible|proc\u00e8de)\b[^\n]*\n/i

function retirerAnnonceEnTete(texte: string): string {
  if (!ANNONCE_EN_TETE.test(texte)) return texte
  const reste = texte.replace(ANNONCE_EN_TETE, '').trim()
  // Si l'annonce etait TOUT le message, on la garde : mieux vaut une intention qu'une bulle vide.
  return reste ? reste : texte
}

/**
 * Le texte LU par l'utilisateur — les etiquettes d'action n'y sont qu'un DERNIER RECOURS.
 *
 * MESURE le 2026-08-15 sur 39 conversations de sonde : 36 commencaient par « [a execute ... ] », y
 * compris quand la reponse en dessous etait parfaitement redigee. Verdict de l'utilisateur : « c'est
 * pas du tout l'experience utilisateur que je veux offrir ».
 *
 * Les supprimer purement ferait revenir un defaut plus ancien et PIRE : la bulle VIDE d'un tour qui
 * n'a fait qu'agir. D'ou un couple de garanties indissociable — aucune etiquette quand
 * une vraie reponse existe, jamais de bulle vide quand elle n'existe pas.
 *
 * Les ERREURS et les actions ECHOUEES restent toujours visibles : un echec n'est pas du bruit
 * technique, c'est le fait le plus important du tour. Seules les actions REUSSIES s'effacent.
 */
/** Plafond par resultat d'action dans l'historique du modele. */
const CAP_RESULTAT_MODELE = 1200

/**
 * L'HISTORIQUE AMNESIQUE — ce que le MODELE doit voir de ses propres actions.
 *
 * DEFAUT MESURE le 2026-08-26 : `flattenChatParts` reduit une action REUSSIE a l'etiquette
 * `[a execute verify]` et JETTE son resultat. Au tour suivant, le modele ne voit ni code de sortie,
 * ni resume, ni preuve de ce qu'il a lui-meme fait — alors il relance l'action pour rien. Seuls les
 * echecs gardaient une trace, et encore : juste `(echec)`.
 *
 * POURQUOI UNE FONCTION SEPAREE plutot qu'un correctif de `flattenChatParts` : cette derniere
 * alimente aussi le rendu (`message.content`). Y verser le resultat brut ferait deborder la sortie
 * verbeuse dans l'interface. L'affichage veut une etiquette courte, le modele veut la PREUVE : deux
 * besoins opposes, deux fonctions. Un test verrouille que l'affichage reste inchange.
 *
 * BORNE PAR RESULTAT, pas par total : rejouer 50 000 caracteres a chaque tour couterait plus cher
 * que la relance qu'on evite. Ce qui est coupe est DIT (« … ») — une troncature muette ferait lire
 * un extrait comme s'il etait le tout.
 */
export function flattenChatPartsForModel(parts: PersistedChatPart[]): string {
  const lignes: string[] = []
  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text) lignes.push(part.text)
      continue
    }
    if (part.kind === 'artifact') {
      lignes.push(`[artefact ${part.artifact.name}]`)
      continue
    }
    if (part.kind === 'error') {
      lignes.push(`⚠️ ${part.message}`)
      continue
    }
    // Une action dont l'issue n'arrivera JAMAIS ne doit pas passer pour un succes muet.
    if (part.interrupted) {
      lignes.push(`[${part.name} : interrompu, issue inconnue]`)
      continue
    }
    const issue = part.ok === false ? 'échec' : 'ok'
    const resultat = resumerResultat(part.data)
    lignes.push(resultat ? `[${part.name} : ${issue}] ${resultat}` : `[${part.name} : ${issue}]`)
  }
  return lignes.filter(Boolean).join('\n')
}

/** Le resultat d'une action, rendu lisible et BORNE. Rend '' quand il n'y a rien a dire. */
function resumerResultat(data: unknown): string {
  if (data === undefined || data === null) return ''
  const texte = typeof data === 'string' ? data : safeStringify(data)
  if (!texte) return ''
  return texte.length > CAP_RESULTAT_MODELE ? `${texte.slice(0, CAP_RESULTAT_MODELE)}…` : texte
}

/** `JSON.stringify` ne doit jamais faire echouer un tour : un cycle rend une chaine vide. */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

export function flattenChatParts(parts: PersistedChatPart[]): string {
  const lisible: string[] = []
  const etiquettes: string[] = []
  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text) lisible.push(part.text)
      continue
    }
    if (part.kind === 'artifact') {
      lisible.push(`[artefact ${part.artifact.name}]`)
      continue
    }
    if (part.kind === 'error') {
      lisible.push(`⚠️ ${part.message}`)
      continue
    }
    const etiquette = `[a exécuté ${part.name}${part.ok === false ? ' (échec)' : ''}]`
    if (part.ok === false) lisible.push(etiquette)
    else etiquettes.push(etiquette)
  }
  const texte = retirerAnnonceEnTete(lisible.filter(Boolean).join('\n'))
  return texte || etiquettes.join('\n')
}
