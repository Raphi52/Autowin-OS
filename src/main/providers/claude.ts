// fix-ok: cause mesurée — le hook PreToolUse (matcher Bash|PowerShell seul) ne vérifiait que git destructeur ; prod-niveau/autorite/passphrase.json passaient par Bash et Edit/Write (test rouge 3/4 : « Unexpected end of JSON input », « expected [Bash, PowerShell] to include Edit »).
import { joinThinking } from './thinking'
import { separationEntreBlocsTexte } from '../../shared/collage-blocs-texte'
import { ligneDErreurDAction } from '../../shared/erreur-d-action'
import { redactTrace } from '../../shared/trace-redact'
import { enregistrerTarifsCli } from '../activity/cli-usage-recovery'
import { armerCopieALaDemande } from '../copies/copie-a-la-demande-app'
import {
  assertArgvWithinLimit,
  createStreamWatchdog,
  killEscalate,
  SUBAGENT_INACTIVITY_MS
} from './watchdog'
import { contextWindowFor } from '../../shared/context-gauge'
import { verifyTimeoutMs } from '../commands/verify-command'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import {
  copyFile as copyFileAsync,
  mkdir as mkdirAsync,
  mkdtemp as mkdtempAsync,
  rm as rmAsync,
  stat as statAsync,
  writeFile as writeFileAsync
} from 'node:fs/promises'
import {
  openStdoutJournalAsync,
  guetterSortieCertifiee,
  tailJsonLines,
  type StdoutJournalHandle
} from '../runs/stdout-journal'
import {
  backgroundSurvivalInvocationAsync,
  type InvocationSurvivable
} from '../runs/survivable-spawn'
import { masquerSessionClaude } from '../runs/masquage-sur-disque'
import { AUTOWIN_WORKSPACE_ENV } from '../../shared/app-identity'
import { findNpmGlobalFile, npmPrefixCandidates } from './npm-global-resolve'
import { tmpdir } from 'node:os'
import { scriptHookGardes } from '../../shared/garde-git-destructeur'
import { NOM_FICHIER_RAPPELS } from '../../shared/rappels-outils'
import { basesNonProdDuTexte, refusReglageProd, refusSqlAgent } from '../prod/prod-run-guard'
import { chargerAutoriteProd, cheminAutoriteProd } from '../store/prod-autorite-store'
import { autowinAppDataRoot } from '../app/app-data'
import { fusionnerServeursMcp, serveursMcpActifs, type ServeurMcpUtilisateur } from './mcp-servers'
import { dirname, isAbsolute, join } from 'node:path'
import { executionEvidencePath } from './execution-evidence-path'
import { balayerTemporairesOrphelins } from './temporaires-orphelins'
import { attacherEvidenceALErreur } from './evidence-portee-par-erreur'
import { tacheRelanceeParAutowin } from './taches-de-fond-suivies'
import { isShellMutation, isVerificationCommand } from './evidence-vocabulary'
import { OUTILS_D_EDITION, scriptHookCauseEnCours } from './cause-en-cours'
import {
  codeDeSortieDuResultatClaude,
  scriptHookTestsNonComptes,
  testsDeLAppelShell,
  testsDuTerminal
} from './tests-du-terminal'
import {
  appendWorkspaceMutationEvidence,
  captureWorkspaceMutationSnapshot
} from './workspace-mutation-evidence'
import { attestIsolatedVerificationEvidence } from './causal-verification-evidence'
import {
  filDeLAppel,
  ProviderCallError,
  type Attachment,
  type ExecutionEvidence,
  type Message,
  type PromptEnvelope,
  type ProviderAdapter,
  type SendOptions,
  type TacheDeFondARelancer,
  type SendResult,
  type StreamChunk,
  type Usage
} from './types'
import type { ProviderArtifactCandidate } from '../../shared/artifacts'
import { addedLineFingerprints, exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { artifactsFromExecutionEvidence, normalizeProviderArtifacts } from './artifacts'
import { estCaptureDeBureauCache } from '../bureau/captures-de-bureau-cache'
import { claudeActiveAccountId, claudeCompteDuFil, withClaudeAccountEnv } from './claude-accounts'
import { droitFast, porteeRefusFast, type DroitFast } from './fast-mode'
import { envDuCoffre, EXCLUSIONS_COFFRE } from './cles-du-coffre'
import { coutDuTourDepuisCumul } from './claude-session-cost'
import { sonderContexte, type IssueSonde } from './claude-sonde-contexte'
import {
  OUTILS_ETAPES,
  SuiviDesEtapes,
  dossierDesEtapes,
  estOutilDEtapes,
  etapesSurDisque
} from './claude-etapes'
import {
  ENV_CHANTIER,
  OUTIL_WORKFLOW,
  SuiviDesChantiers,
  avisDeChantierCoupe,
  avisDeChantierPrecedent,
  avisDeFinDeChantier,
  cumulerUsage,
  silenceMaxChantierMs,
  workflowDuTour
} from './claude-workflow'
import { retenirSessionAvecWorkflow, sessionAvecWorkflow } from './sessions-avec-workflow'
import { abortFailure } from './abort-diagnostic'
import { advisorAccepte } from './claude-advisor'
import { cheminRegistreReservations } from '../fichiers/reservation-fichiers-app'
import { gardeEveil } from '../app/garder-eveille'
import { creerCoupeBoucle, erreurDeBoucle, sortieComparable } from '../chat/coupe-boucle'
import { avancementDepuisCommande } from './arene-avancement'
import {
  describeExitCode,
  describeProviderExit,
  isTransportExitCode
} from './provider-failure-diagnosis'
import { dureeLisible } from '../../shared/duree-lisible'

/**
 * NETTOYAGE DE FIN D'APPEL — sans tenir la boucle principale.
 *
 * Mesure du journal reel `.autowin-data/autowin-os/gels.jsonl` (2026-08-31 18:45:36) : deux gels
 * IMBRIQUES et mesures DIRECTEMENT sur l'appel lui-meme, `io:disque:rmSync
 * C:/…/autowin-os-system-ajZp7B` a 1 625 ms et `io:disque:unlinkSync` a 1 624 ms, cause
 * `entree-sortie-bloquante`. Supprimer le dossier temporaire du system-prompt a donc fige la
 * fenetre 1,6 s a la fin de CHAQUE appel au CLI.
 *
 * Rien n'attend ce nettoyage : il ne doit pas etre synchrone. Les variantes asynchrones font le
 * meme travail et rendent la main entre chaque acces disque.
 *
 * NON PROUVE ici : que ce seul chemin explique les gels `inconnu` de 4 s du meme journal — ceux-la
 * n'ont pas encore de nom.
 */
/*
 * LE BALAYAGE DES ORPHELINS DEJA SUR LE DISQUE — UNE SEULE FOIS PAR DEMARRAGE.
 *
 * `nettoyerTemporairesDeLAppel` couvre l'appel qui SE TERMINE, et le chemin d'erreur couvre l'appel
 * qui ne demarre pas. Aucun des deux ne couvre le cas ou le process PARENT meurt pendant qu'un CLI
 * tourne : application fermee, plantage. Ces dossiers-la ne seront JAMAIS reclames par personne.
 *
 * MESURE du 2026-09-04 sur le temp de Windows : 1 906 dossiers `autowin-os-*`, dont 14 nes le jour
 * meme, en paires `settings`/`system` — une par appel.
 *
 * UNE SEULE FOIS, et c'est le point de conception : parcourir le dossier temporaire du systeme coute
 * un `readdir` de plusieurs milliers d'entrees. Le payer a chaque appel au CLI rendrait l'hygiene
 * plus chere que la fuite qu'elle repare.
 *
 * La borne d'age (24 h, cf. `AGE_ORPHELIN_MS`) est ce qui rend le geste sur : aucun appel ne dure
 * aussi longtemps, donc un appel EN COURS — le sien, ou celui d'une seconde fenetre ouverte a cote —
 * n'est jamais touche.
 */
let orphelinsBalayes = false

export function balayerOrphelinsUneFois(): void {
  if (orphelinsBalayes) return
  orphelinsBalayes = true
  try {
    balayerTemporairesOrphelins(tmpdir())
  } catch {
    // L'hygiene n'a jamais le droit de casser un appel : un temp illisible ne dit rien de l'appel.
  }
}

export async function nettoyerTemporairesDeLAppel(cibles: {
  systemPromptDir?: string
  settingsDir?: string
  inputPath?: string
  journalPath?: string
}): Promise<void> {
  const jeter = async (chemin: string, recursif: boolean): Promise<void> => {
    try {
      await rmAsync(chemin, { force: true, ...(recursif ? { recursive: true } : {}) })
    } catch {
      /* hygiene best-effort : un temporaire deja parti ne doit jamais casser la fin d'appel */
    }
  }
  if (cibles.systemPromptDir) await jeter(cibles.systemPromptDir, true)
  if (cibles.settingsDir) await jeter(cibles.settingsDir, true)
  if (cibles.inputPath) await jeter(cibles.inputPath, false)
  if (cibles.journalPath) {
    // Journal de sortie reste VIDE = le CLI n'a rien ecrit (echec de lancement, appel avorte). Il
    // n'apporte rien a une reprise et fait croire a un run existant : mesure 3 journaux vides sur 7
    // spawns lors d'un test reel, et 20 spawns en erreur sur 114 en usage reel. On le supprime.
    try {
      if ((await statAsync(cibles.journalPath)).size === 0) await jeter(cibles.journalPath, false)
    } catch {
      /* deja absent ou inaccessible : rien a nettoyer */
    }
  }
}

/**
 * Ramène l'usage Claude à l'invariant de `Usage` : `inputTokens` = input TOTAL, cache INCLUS.
 *
 * Anthropic rend `input_tokens` = tokens NON cachés seuls, et `cache_read_input_tokens` à part — deux
 * quantités DISJOINTES (mesuré le 2026-08-04 : 486 tours réels avec `cacheRead > input`, dont input=6
 * pour cache=13 486). OpenAI fait l'inverse, son `input_tokens` inclut déjà le cache. Sans
 * normalisation ici, le même champ voulait dire deux choses selon le provider, et
 * `execution-supervisor` — qui borne le cache à l'input puis totalise `input + output` — comptait ce
 * tour de 13 492 tokens comme un tour de 6.
 *
 * Normaliser à la SOURCE plutôt que chez le consommateur : l'adaptateur est le seul endroit qui
 * connaisse la convention de son propre provider.
 */
export function normalizeClaudeUsage(
  raw: unknown,
  costUsd?: unknown,
  hasReportedCost = costUsd !== undefined
): Usage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const usage = raw as Record<string, unknown>
  const tokenCount = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  const nonCache = tokenCount(usage.input_tokens)
  const output = tokenCount(usage.output_tokens)
  const cache = tokenCount(usage.cache_read_input_tokens)
  const hasCacheCreation = Object.prototype.hasOwnProperty.call(
    usage,
    'cache_creation_input_tokens'
  )
  const cacheCreation = hasCacheCreation ? tokenCount(usage.cache_creation_input_tokens) : 0
  if (
    nonCache === undefined ||
    output === undefined ||
    cache === undefined ||
    cacheCreation === undefined
  ) {
    return undefined
  }
  const inputTokens = nonCache + cache + cacheCreation
  if (!Number.isSafeInteger(inputTokens)) return undefined
  // `cacheCreation` etait calcule puis PERDU dans le total : le consommateur ne pouvait donc pas le
  // tarifer a 1,25x. On le transporte a cote, comme la lecture de cache.
  const cacheCreationTokens = cacheCreation
  // DUREE DE VIE du cache ecrit : 1 h se facture 2x l'entree, 5 min 1,25x. Le CLI la detaille dans
  // `cache_creation` ; sans ce detail l'estimateur retombe sur 1,25x (plancher, cf. cost-estimate).
  const detailEcriture = usage.cache_creation
  const brut1h =
    detailEcriture && typeof detailEcriture === 'object' && !Array.isArray(detailEcriture)
      ? tokenCount((detailEcriture as Record<string, unknown>).ephemeral_1h_input_tokens)
      : undefined
  const cacheCreation1hTokens =
    brut1h === undefined ? undefined : Math.min(brut1h, cacheCreationTokens)
  const normalizedCost =
    typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0 ? costUsd : undefined
  if (hasReportedCost && normalizedCost === undefined) return undefined
  return {
    inputTokens,
    outputTokens: output,
    cacheReadTokens: cache,
    cacheCreationTokens,
    ...(cacheCreation1hTokens ? { cacheCreation1hTokens } : {}),
    ...(normalizedCost === undefined ? {} : { costUsd: normalizedCost })
  }
}

/**
 * Mappe un outil Claude (tool_use) vers le type de preuve d'exécution commun (mutation / vérification
 * / inspection), miroir de codex. Contrat provider-agnostique : tout exécuteur émet ce même shape.
 */
/**
 * HISTORIQUE — le shell LECTURE SEULE d'un tour de chat (RETIRÉ le 2026-08-26).
 *
 * Il a existé une constante `CHAT_READ_ONLY_SHELL` : cinq périmètres `Bash(git …:*)` qui étaient le
 * SEUL shell d'un tour de chat, sans Write ni Edit. Elle est supprimée, pas oubliée, sur décision
 * explicite de l'utilisateur (2026-08-26) : « Tout ouvrir : Bash + Write + Edit ».
 * Motivation mesurée : une édition d'une ligne exigeait une orchestration, qui répond depuis un
 * worktree ISOLÉ — donc à côté du dépôt que l'utilisateur regarde.
 *
 * Ce que ce paragraphe conserve, parce que c'est une CONNAISSANCE et non une politique :
 *  - un périmètre par préfixe ne borne QUE le verbe, jamais ses options : `git diff --output=x` et
 *    `git show --output=x` ÉCRIVENT (vérifié : un fichier de 9 octets ramené à 0) ;
 *  - la façon dont le CLI traite une commande CHAÎNÉE face à un périmètre par préfixe n'a jamais été
 *    établie ; la sonde rejouable est `scripts/probe-chat-shell-permissions.mjs` ;
 *  - `NON_INTERACTIVE_ENV` (ci-dessous) reste en vigueur et agit sur le PROCESSUS FILS, donc
 *    indépendamment de l'interprétation du CLI.
 *
 * La frontière de sécurité qui demeure fermée est celle du fond autonome (`watchdog-read-only`) :
 * son contexte d'événement n'est pas fiable et aucun humain ne le déclenche.
 */

/**
 * RETIRÉS après audit de sécurité, chacun pour une raison PROUVÉE — ne pas les remettre sans
 * réfuter la preuve correspondante.
 *
 * `git diff` / `git show` / `git log` : ces sous-commandes acceptent `--output=<chemin>`, qui ÉCRIT
 * un fichier arbitraire tout en respectant le préfixe autorisé. Vérifié sur ce dépôt :
 * `git diff --output=victim.txt HEAD HEAD` a ramené un fichier de 9 octets à **0 octet**, et
 * `git show --output=…` a créé un fichier de 9 663 octets. Le périmètre PORTAIT donc une primitive
 * de destruction : ma revendication « aucune de ces formes ne peut muter » était fausse, faute
 * d'avoir testé une seule option.
 *
 * `git ls-remote` : contacte une URL ARBITRAIRE, donc canal de sortie réseau depuis un tour qui lit
 * par ailleurs le dépôt — et déclenche l'helper d'identifiants. L'ouverture réseau est une classe de
 * risque distincte de la mutation, que la justification d'origine n'avait jamais évaluée.
 *
 * LEÇON DE MÉTHODE : un périmètre par préfixe ne borne QUE le verbe, jamais ses options. Toute
 * entrée ajoutée ici doit être justifiée option par option, pas par le verbe.
 */
/**
 * Environnement imposé au processus fils pour qu'aucune commande git n'ouvre quoi que ce soit.
 *
 * `git status --help` respecte le périmètre autorisé (il commence bien par `git status`) et
 * pourtant il n'AFFICHE pas : il LANCE un visualiseur — navigateur ou man — depuis un tour censé
 * être sans effet de bord. De même, une commande git peut ouvrir une invite d'identifiants
 * graphique et rester bloquée sans que personne ne la voie.
 *
 * Ces variables agissent sur le PROCESSUS FILS, donc elles tiennent quelle que soit la façon dont
 * le CLI interprète ses règles de permission — c'est ce qui les rend fiables ici, là où un
 * périmètre par préfixe ne borne que le verbe.
 */
/**
 * Environnement du processus agent : base, puis clés du coffre (`envDuCoffre`, sans celles qui
 * changeraient la connexion du CLI), puis variables du run (`execution.agentEnv`, ex. le fil
 * AUTOWIN_CONVERSATION_ID), puis NON_INTERACTIVE_ENV EN DERNIER — une variable du run ne peut pas
 * rouvrir un pager ou une invite d'identifiants.
 */
/**
 * PLAFOND DE SORTIE MCP DU CLI, LEVÉ POUR LES NŒUDS SKILL (2026-09-27).
 *
 * Claude Code coupe par défaut un résultat d'outil MCP à 25 000 tokens, réglable par
 * `MAX_MCP_OUTPUT_TOKENS` (documentation officielle : https://code.claude.com/docs/en/mcp).
 * Un nœud `think` qui ouvre une note avec `brain_read` la recevait donc amputée au-delà d'environ
 * 100 Ko — le dernier plafond de la chaîne, après ceux retirés côté serveur et côté app. Règle de
 * l'utilisateur : pas de budget, l'agent ouvre EN ENTIER ce qu'il juge nécessaire.
 *
 * Un million de tokens : au-dessus de la plus grosse note du Brain (809 430 octets, mesuré le
 * 2026-09-27). La vraie limite devient la fenêtre du modèle, que l'agent anticipe grâce à la taille
 * affichée dans la liste de candidates. Une valeur déjà posée par l'utilisateur garde le dernier mot.
 */
export const MCP_SORTIE_NOEUD_SKILL_TOKENS = '1000000'

export function envSortieMcpNoeudSkill(
  noeudOutille: boolean,
  env: NodeJS.ProcessEnv
): Record<string, string> {
  if (!noeudOutille || env.MAX_MCP_OUTPUT_TOKENS) return {}
  return { MAX_MCP_OUTPUT_TOKENS: MCP_SORTIE_NOEUD_SKILL_TOKENS }
}

/**
 * DÉLAI D'UN APPEL D'OUTIL DIRECT, ALIGNÉ SUR LE PLUS LONG GESTE SERVI (2026-10-11).
 *
 * MESURÉ ce jour-là (claude 2.1.296, serveur HTTP comme `skill-node-mcp.ts`, `MCP_TOOL_TIMEOUT` non
 * posé) : le CLI coupe un appel d'outil à 60,4 s (« The operation timed out ») alors que le serveur
 * répondait à 330 s ; avec `MCP_TOOL_TIMEOUT=200000`, un appel de 90 s est rendu. Or le chat sert en
 * direct `verify` et `run` (même exécution, plafond `verifyTimeoutMs`, 10 min par défaut) : coupés
 * à 60 s, ils continuaient dans Autowin pendant que le modèle recevait un échec — et pouvait les
 * relancer.
 *
 * DEUX DÉLAIS, pas un. Avec `MCP_TOOL_TIMEOUT=900000` seul, un appel de 330 s a encore été coupé à
 * 300 s : « sent no response or progress for 300s; aborting » — le délai d'INACTIVITÉ, réglé par
 * `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` (notre serveur répond en un bloc, sans progression). Avec les
 * deux variables posées, le même appel de 330 s est rendu.
 *
 * Le délai suit le plafond EFFECTIF de `verify`, relu à chaque lancement (un `reload_env` de
 * `AUTOWIN_VERIFY_TIMEOUT_MS` le déplace aussi), plus une marge : la commande rend toujours SON
 * verdict de plafond avant que le CLI ne coupe. Le détecteur de silence d'Autowin n'est pas en
 * cause : le CLI écrit une ligne `tool_progress` toutes les 30 s pendant l'attente. Une valeur déjà
 * posée par l'utilisateur garde le dernier mot, variable par variable.
 */
export const MARGE_DELAI_OUTIL_MCP_MS = 2 * 60_000

export function envDelaiOutilsMcp(
  outille: boolean,
  env: NodeJS.ProcessEnv
): Record<string, string> {
  if (!outille) return {}
  const delai = String(verifyTimeoutMs(env) + MARGE_DELAI_OUTIL_MCP_MS)
  return {
    ...(env.MCP_TOOL_TIMEOUT ? {} : { MCP_TOOL_TIMEOUT: delai }),
    ...(env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT ? {} : { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: delai })
  }
}

/**
 * FILET ELECTRON DES AGENTS (2026-10-10). Un banc Electron lancé par un agent depuis bash
 * a ouvert, SUR L'ÉCRAN DE L'UTILISATEUR, la boîte « A JavaScript error occurred in the main
 * process » (faute de syntaxe dans le script) et il est resté bloqué dessus. `NODE_OPTIONS` fait
 * charger `mods/autowin/runtime/electron-sans-fenetre-erreur.cjs` par chaque processus de l'agent :
 * dans le processus principal d'Electron, l'erreur part sur stderr avec le code 1, sans fenêtre.
 * Ailleurs, il n'a aucun effet (voir l'en-tête du fichier). Comme NON_INTERACTIVE_ENV, il agit sur le
 * PROCESSUS FILS : il tient quelle que soit la forme de la commande (enchaînée, script npm, timeout…).
 *
 * Chemin en barres OBLIQUES et entre guillemets : Node lit `\` comme un échappement dans les
 * guillemets de NODE_OPTIONS. Fichier absent (pas de mod) -> rien : un `--require` vers un fichier
 * manquant ferait échouer TOUT processus node de l'agent. Un NODE_OPTIONS déjà posé est conservé.
 */
export const FILET_ELECTRON_AGENT = join('runtime', 'electron-sans-fenetre-erreur.cjs')

export function envFiletElectronAgent(
  modAutowin: string | undefined,
  env: NodeJS.ProcessEnv,
  existe: (chemin: string) => boolean = existsSync
): Record<string, string> {
  if (!modAutowin) return {}
  // APP EMPAQUETÉE (2026-11-04) : le mod vit dans `resources/app.asar/…`. Electron lit dans
  // l'archive, donc `existsSync` répond oui, mais NODE_OPTIONS est hérité par des `node` ORDINAIRES
  // (les hooks de Claude Code) qui ne savent pas lire un asar : chaque hook plantait
  // (MODULE_NOT_FOUND) et, réglé pour bloquer, interdisait Bash/Edit/Write à l'agent. On vise la
  // copie sur disque, `app.asar.unpacked` (asarUnpack : resources/**) ; absente, aucun filet.
  const fichier = join(modAutowin, FILET_ELECTRON_AGENT)
    .split('\\')
    .join('/')
    .replace(/\/app\.asar\//, '/app.asar.unpacked/')
  if (!existe(fichier)) return {}
  const chemin = fichier
  const actuel = (env.NODE_OPTIONS ?? '').trim()
  if (actuel.includes(chemin)) return {}
  return { NODE_OPTIONS: `${actuel} --require "${chemin}"`.trim() }
}

export function environnementAgent(
  herite: NodeJS.ProcessEnv,
  agentEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  // Les clés du coffre (relu à chaque lancement) passent après l'héritage et AVANT le run : la
  // valeur du coffre l'emporte sur celle du poste, et ni l'une ni l'autre ne touche aux garde-fous.
  const base = { ...herite, ...envDuCoffre('claude') }
  return { ...base, ...(agentEnv ?? {}), ...NON_INTERACTIVE_ENV }
}

export const NON_INTERACTIVE_ENV: Record<string, string> = {
  GIT_PAGER: 'cat',
  PAGER: 'cat',
  // Jamais d'invite d'identifiants ni de fenêtre d'authentification.
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'echo',
  SSH_ASKPASS: 'echo',
  // MESURE 2026-09-01 : ces trois variables ne suffisent PAS sous Windows. L'helper
  // `credential.helper=manager` (Git Credential Manager) est un PROCESSUS SEPARE qui ouvre sa
  // propre fenetre GUI : il ignore GIT_TERMINAL_PROMPT et GIT_ASKPASS. Un `git push` d'un run a
  // donc affiche TROIS fenetres de connexion GitHub et est reste bloque, invisible dans le fil.
  // `GCM_INTERACTIVE=never` + `credential.interactive=false` forcent un ECHEC LISIBLE au lieu de
  // l'attente muette.
  GCM_INTERACTIVE: 'never',
  // `--help` retombe sur le format `man`, absent sous Windows : la commande échoue proprement
  // au lieu d'ouvrir un navigateur.
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'help.format',
  GIT_CONFIG_VALUE_0: 'man',
  GIT_CONFIG_KEY_1: 'credential.interactive',
  GIT_CONFIG_VALUE_1: 'false'
}

export function claudeToolEvidenceKind(name: string, command: string): ExecutionEvidence['kind'] {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(name)) return 'mutation'
  if (/^Bash$/i.test(name)) {
    // Ordre voulu : un test reste une vérification même s'il touche le disque au passage ; une
    // commande qui change l'état du dépôt est une MUTATION (avant, elle retombait en `inspection`,
    // et le gate devenait insatisfiable pour toute tâche mutant par commande) ; le reste est une
    // lecture. Vocabulaire partagé avec Codex — voir evidence-vocabulary.ts.
    if (isVerificationCommand(command)) return 'verification'
    if (isShellMutation(command)) return 'mutation'
    return 'inspection'
  }
  return 'inspection'
}

export function claudeEvidencePath(filePath: string, cwd: string): string {
  return executionEvidencePath(filePath, cwd)
}

/**
 * Extrait le TEXTE d'un `tool_result` Claude, dont le `content` est soit une string, soit un
 * tableau de blocs `{ type: 'text', text }`. Pur → testable. Vide si rien d'exploitable.
 */
export function claudeToolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string'
          ? (block as { text: string }).text
          : ''
      )
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/**
 * Ce qu'un outil natif a REÇU, sous la forme que le détail d'un geste affiche : la commande nue
 * pour un shell (lisible telle qu'elle a été tapée), sinon tous les arguments en JSON indenté
 * (chemin, plage de lignes, motif, texte remplacé…). Pur → testable.
 */
export function argumentsLisiblesDeLOutil(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  if (typeof input.command === 'string') return input.command
  try {
    return Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : ''
  } catch {
    return ''
  }
}

/** Lignes dont l'outil d'édition revendique directement l'écriture ; jamais le stdout d'un shell. */
export function claudeWrittenLineFingerprints(
  input: Record<string, unknown> | undefined
): string[] {
  if (!input) return []
  const fingerprints: string[] = []
  const wholeContent = (value: unknown): void => {
    if (typeof value !== 'string') return
    fingerprints.push(...value.split(/\r?\n/).filter(Boolean).map(exactLineFingerprint))
  }
  wholeContent(input.content)
  if (typeof input.new_string === 'string') {
    fingerprints.push(
      ...addedLineFingerprints(
        typeof input.old_string === 'string' ? input.old_string : '',
        input.new_string
      )
    )
  }
  if (typeof input.new_source === 'string') {
    fingerprints.push(
      ...addedLineFingerprints(
        typeof input.old_source === 'string' ? input.old_source : '',
        input.new_source
      )
    )
  }
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (
        edit &&
        typeof edit === 'object' &&
        typeof (edit as { new_string?: unknown }).new_string === 'string'
      ) {
        const change = edit as { old_string?: unknown; new_string: string }
        fingerprints.push(
          ...addedLineFingerprints(
            typeof change.old_string === 'string' ? change.old_string : '',
            change.new_string
          )
        )
      }
    }
  }
  return fingerprints
}

/**
 * Un bloc image/document sans nom n'est PAS forcément « généré » : quand il arrive
 * d'un résultat d'outil (capture d'écran, lecture de fichier, analyse), le nommer
 * « généré » est un mensonge d'affichage. On dérive donc le libellé de l'outil réel,
 * et « généré » ne reste que pour une sortie directe du modèle (aucun outil).
 */
function untitledArtifactName(blockType?: string, tool?: string, sourcePath?: string): string {
  // Le fichier lu (`Read`) a un nom : c'est lui qu'on montre. « image-Read » ne faisait que
  // répéter le libellé « Image · Read » de la capsule, juste à côté.
  const fichier = sourcePath?.split(/[\\/]/).pop()?.trim()
  if (fichier) return fichier
  const isImage = blockType === 'image'
  const base = isImage ? 'image' : 'document'
  if (!tool) return isImage ? 'image-générée' : 'document-généré'
  if (/observe|capture|screenshot/i.test(tool)) return 'capture-écran'
  return base + '-' + tool
}

/** Images/documents structurés éventuellement remontés par Claude ou un résultat d'outil. */
export function claudeContentArtifacts(
  content: unknown,
  tool?: string,
  /** Fichier que l'outil a lu (`file_path` de `Read`), quand il y en a un. */
  sourcePath?: string
): ProviderArtifactCandidate[] {
  if (!Array.isArray(content)) return []
  const artifacts: ProviderArtifactCandidate[] = []
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') continue
    const block = entry as {
      type?: string
      name?: string
      filename?: string
      source?: { type?: string; media_type?: string; data?: string }
      file?: { name?: string; media_type?: string; data?: string }
    }
    if (
      (block.type === 'image' || block.type === 'document' || block.type === 'file') &&
      block.source?.type === 'base64' &&
      typeof block.source.data === 'string'
    ) {
      artifacts.push({
        name: block.name ?? block.filename ?? untitledArtifactName(block.type, tool, sourcePath),
        mimeType:
          block.source.media_type ??
          (block.type === 'image' ? 'image/png' : 'application/octet-stream'),
        encoding: 'base64',
        content: block.source.data,
        tool
      })
    } else if (block.file && typeof block.file.data === 'string') {
      artifacts.push({
        name: block.file.name ?? untitledArtifactName('file', tool, sourcePath),
        mimeType: block.file.media_type ?? 'application/octet-stream',
        encoding: 'base64',
        content: block.file.data,
        tool
      })
    }
  }
  return artifacts
}

export interface MaterializedAttachments {
  dir: string
  paths: string[]
  promptSuffix: string
  /**
   * ASYNCHRONE, et c'est le point. Mesure du journal `gels.jsonl` (2026-08-31 18:45:36) :
   * `io:disque:rmSync` a tenu la fenetre 1 625 ms, cause `entree-sortie-bloquante`. Ce nettoyage
   * s'execute a la fin de CHAQUE appel au CLI, et un dossier d'images pese bien plus qu'un fichier
   * de prompt. Rien ne l'attend : il ne doit pas figer l'interface.
   * Garde : `claude.nettoyage-non-bloquant.test.ts`.
   */
  cleanup: () => Promise<void>
}

/**
 * Extension a garantir sur le fichier ecrit, deduite du TYPE reel.
 *
 * Un fichier dont le nom ne finit pas par une extension reconnue est lu en OCTETS par l'outil Read,
 * pas en image. Mesure du 2026-08-27 : une piece jointe nommee « capture.png (miniature) » — le
 * libelle ajoute APRES l'extension — revenait au modele en JPEG brut, et il repondait, a juste
 * titre, qu'aucune image ne lui etait parvenue. Le libelle appartient au PROMPT, jamais au nom de
 * fichier ; le nom de fichier appartient au type.
 */
export function extensionPourType(mimeType: string, nom: string): string {
  const parType: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'application/pdf': '.pdf'
  }
  const attendue = parType[(mimeType ?? '').toLowerCase()]
  if (attendue) return attendue
  const dernier = /[.]([A-Za-z0-9]{1,6})$/.exec(nom)
  return dernier ? '.' + dernier[1].toLowerCase() : ''
}

/** Nom de fichier PROPRE : sans libelle entre parentheses, avec l'extension du type reel. */
export function nomDeFichierPourPieceJointe(nom: string, mimeType: string): string {
  const ext = extensionPourType(mimeType, nom)
  const sansLibelles = nom.replace(/[ ]*[(][^)]*[)]/g, '').trim()
  // On retire l'extension EXISTANTE, quelle qu'elle soit : une miniature jpeg portant un nom en
  // .png donnerait sinon « x.png.jpg » — lisible, mais qui affiche encore le type faux au modele.
  const base = ext ? sansLibelles.replace(/[.][A-Za-z0-9]{1,6}$/, '') : sansLibelles
  const propre = base.replace(/[ .]+$/, '')
  return (propre || 'fichier') + ext
}

/**
 * LE DOSSIER DES PIÈCES JOINTES D'UN FIL GARDE SON NOM D'UN TOUR À L'AUTRE.
 *
 * Le CLI recopie chaque `--add-dir` dans la section « Environment » de son prompt système (sonde du
 * 2026-11-08 sur le CLI réel : le dossier ajouté y est listé). Un nom tiré au hasard à chaque appel
 * changeait donc le système de chaque tour avec pièce jointe, et faisait relire toute la conversation
 * hors cache. Or un fil qui a reçu une pièce jointe la rejoint à ses tours suivants (provenance
 * `message-precedent`) : chacun de ces tours la payait (session 5595d443, le 2026-11-08 : deux tours
 * consécutifs, deux noms de dossier).
 * Le nom dérive du fil ; deux appels du même fil en même temps (question à côté) ne se marchent pas
 * dessus, chacun préfixe ses fichiers et ne retire qu'eux. Le dossier vide reste : le retirer ouvrirait
 * une course avec l'appel voisin qui y écrit, et le balayage des orphelins le prend après 24 h.
 */
export function dossierDesPiecesJointesDuFil(fil: string): string {
  const empreinte = createHash('sha256').update(fil).digest('hex').slice(0, 16)
  return join(tmpdir(), `autowin-os-attachments-fil-${empreinte}`)
}

/**
 * Le `--add-dir` des pièces jointes d'un TOUR DE CHAT : celui du fil, déclaré à CHAQUE tour, même
 * sans pièce jointe. Sinon le dossier apparaît dans le prompt système au premier tour qui en porte une
 * et fait relire toute la conversation hors cache. Sans fil
 * connu, le dossier de l'appel seul, comme avant. Un dossier impossible à créer n'est pas déclaré.
 */
export function dossierDesPiecesJointesDuTourDeChat(
  materialized: Pick<MaterializedAttachments, 'dir'> | undefined,
  fil: string | undefined
): string[] {
  if (!fil) return materialized ? ['--add-dir', materialized.dir] : []
  const dossier = dossierDesPiecesJointesDuFil(fil)
  try {
    mkdirSync(dossier, { recursive: true })
  } catch {
    return materialized ? ['--add-dir', materialized.dir] : []
  }
  return ['--add-dir', dossier]
}

export function materializeClaudeAttachments(
  attachments: Attachment[],
  /** La consigne de fin de liste : elle nomme l'outil de lecture, qui dépend du moteur. */
  consigneDeLecture = 'Utilise Read uniquement pour consulter ces fichiers si nécessaire.',
  /** Le fil de l'appel : son dossier garde le même nom à chaque tour (voir ci-dessus). */
  fil?: string
): MaterializedAttachments {
  const dossierDuFil = fil ? dossierDesPiecesJointesDuFil(fil) : undefined
  if (dossierDuFil) mkdirSync(dossierDuFil, { recursive: true })
  const dir = dossierDuFil ?? mkdtempSync(join(tmpdir(), 'autowin-os-attachments-'))
  const prefixeDeLAppel = dossierDuFil ? `${randomUUID().slice(0, 8)}-` : ''
  const paths = attachments.map((attachment, index) => {
    const safeName =
      Array.from(attachment.name.replace(/[\\/:*?"<>|]/g, '_'), (character) =>
        character.charCodeAt(0) <= 31 ? '_' : character
      )
        .join('')
        .replace(/^\.+/, '') || 'fichier'
    const prefixe = attachment.provenance === 'message-precedent' ? 'tour-precedent-' : ''
    const path = join(
      dir,
      `${prefixeDeLAppel}${index + 1}-${prefixe}${nomDeFichierPourPieceJointe(safeName, attachment.mimeType ?? '')}`
    )
    const data =
      attachment.kind === 'text' ? attachment.content : Buffer.from(attachment.content, 'base64')
    writeFileSync(path, data)
    return path
  })
  /*
   * DEUX LISTES, CHACUNE COMPTEE — jamais une liste plate.
   *
   * Vecu, tour 1bf1ae63-adb7-47be-ba4e-5c65c5593851 (2026-10-10) : UNE capture jointe,
   * mais un seul titre « PIÈCES JOINTES FOURNIES PAR L'UTILISATEUR » sur deux `image.png` (la sienne
   * et celle de son premier message, rejointe d'office). Le modele a repondu « Je regarde tes deux
   * captures » avant de les ouvrir : la provenance ne tenait qu'a un suffixe entre parentheses.
   * fix-ok: tour 1bf1ae63-adb7-47be-ba4e-5c65c5593851 — cause mesuree dans la session
   * Claude eceabf8f (ligne 205, 08:24:53Z) : le prompt listait `1-image.png` et `2-image.png
   * (jointe a un message precedent)` sous UN seul titre ; test rouge 2/2 puis vert 48/48.
   */
  const ligne = (index: number): string => `- ${paths[index]} — ${attachments[index]?.name ?? ''}`
  const courantes = attachments.flatMap((a, i) => (a.provenance === 'message-precedent' ? [] : [i]))
  const anciennes = attachments.flatMap((a, i) => (a.provenance === 'message-precedent' ? [i] : []))
  const blocCourant =
    courantes.length > 0
      ? `\n\nPIÈCES JOINTES DE TON MESSAGE CI-DESSUS (${courantes.length}) :\n${courantes.map(ligne).join('\n')}`
      : '\n\nTon message ci-dessus n’a AUCUNE pièce jointe.'
  const blocAncien =
    anciennes.length > 0
      ? `\n\nRAPPEL — PIÈCES JOINTES D’UN TOUR ANTÉRIEUR de cette conversation (${anciennes.length}), déjà envoyées plus tôt : elles ne font PAS partie du message ci-dessus, ne les compte pas avec lui :\n${anciennes.map(ligne).join('\n')}`
      : ''
  return {
    dir,
    paths,
    promptSuffix:
      blocCourant +
      blocAncien +
      `\n${consigneDeLecture}`,
    cleanup: () =>
      (dossierDuFil
        ? Promise.all(paths.map((p) => rmAsync(p, { force: true }))).then(() => undefined)
        : rmAsync(dir, { recursive: true, force: true })
      ).catch(() => {
        /* hygiene best-effort : un temporaire deja parti ne doit pas casser la fin d'appel */
      })
  }
}

/**
 * Résout le binaire natif `claude.exe` (ou `claude`) SANS passer par le shim
 * shell — indispensable pour spawner avec `shell:false` (args séparés → aucune
 * injection d'arguments possible, et --system-prompt à espaces/accents intact).
 */
export function resolveClaudeBin(explicit?: string): string {
  if (explicit) return explicit
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const found = findClaudeExecutable()
  if (found) dernierClaudeTrouve = found
  return found ?? 'claude'
}

/** Dernier `claude.exe` resolu dans ce processus — secours si une resolution ulterieure echoue. */
let dernierClaudeTrouve: string | undefined

export interface BinaireLancableDeps {
  platform?: string
  /** Binaire DESIGNE (option `bin` ou `CLAUDE_BIN`) : choix de l'operateur, jamais re-resolu. */
  designe?: boolean
  rechercher?: () => string | undefined
  dernierConnu?: () => string | undefined
  existe?: (chemin: string) => boolean
  candidats?: () => string[]
  attendre?: (ms: number) => Promise<void>
}

/**
 * Binaire que le relais survivable Windows peut REELLEMENT lancer.
 *
 * Le runner passe l'executable a CreateProcessW en `lpApplicationName`, qui ne cherche JAMAIS dans le
 * PATH : le repli nu `claude` y echoue a coup sur, en « Le fichier specifie est introuvable » (reproduit
 * le 2026-09-25, `-ExecutableB64` decode = « claude »). Plutot que de lancer un echec certain, on
 * re-resout (dernier binaire connu, puis quelques essais espaces) ; sinon on echoue en NOMMANT les
 * dossiers cherches — la prochaine occurrence s'explique d'elle-meme.
 */
export async function binaireClaudeLancable(
  bin: string,
  deps: BinaireLancableDeps = {}
): Promise<string> {
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32' || deps.designe || isAbsolute(bin)) return bin
  const existe = deps.existe ?? existsSync
  const connu = (deps.dernierConnu ?? ((): string | undefined => dernierClaudeTrouve))()
  if (connu && existe(connu)) return connu
  const rechercher = deps.rechercher ?? ((): string | undefined => findClaudeExecutable())
  const attendre =
    deps.attendre ?? ((ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)))
  for (const ms of [0, 250, 1000, 3000]) {
    if (ms) await attendre(ms)
    const trouve = rechercher()
    if (trouve) {
      dernierClaudeTrouve = trouve
      return trouve
    }
  }
  const cherches = (deps.candidats ?? ((): string[] => npmPrefixCandidates()))()
  throw new Error(
    `CLI claude introuvable : aucun claude.exe sous ${cherches.slice(0, 6).join(' ; ') || '(aucun dossier candidat)'}. ` +
      'Installe-le (npm i -g @anthropic-ai/claude-code) ou désigne-le via CLAUDE_BIN.'
  )
}

/**
 * `claude update` en cours, lance par l'app elle-meme (`claude-cli-update.ts`). Sur une install npm,
 * la mise a jour SUPPRIME puis recree tout le paquet (mesure du 2026-09-25 : ~3 s sans `claude.exe`).
 * Un tour lance dans cette fenetre echoue en « fichier introuvable » ; il attend donc la fin.
 */
let miseAJourClaudeCli: Promise<unknown> | undefined
/** Plafond d'attente : une mise a jour qui traine ne doit pas retenir un tour indefiniment. */
const ATTENTE_MISE_A_JOUR_MAX_MS = 180_000

export function signalerMiseAJourClaudeCli(enCours: Promise<unknown>): void {
  const suivie = enCours.then(
    () => undefined,
    () => undefined
  )
  miseAJourClaudeCli = suivie
  void suivie.then(() => {
    if (miseAJourClaudeCli === suivie) miseAJourClaudeCli = undefined
  })
}

async function attendreMiseAJourClaudeCli(): Promise<void> {
  const enCours = miseAJourClaudeCli
  if (!enCours) return
  let minuteur: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    enCours,
    new Promise<void>((resolve) => (minuteur = setTimeout(resolve, ATTENTE_MISE_A_JOUR_MAX_MS)))
  ])
  clearTimeout(minuteur)
}

/** Sous-chemin du binaire natif dans le paquet npm `@anthropic-ai/claude-code`. */
const CLAUDE_PACKAGE_BIN = join('node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')

/** Taille max conservee de la sortie d'erreur du CLI (fin de flux) — assez pour la cause, pas un dump. */
const STDERR_TAIL_MAX = 800

/**
 * Cause d'echec quand le CLI n'ecrit PAS dans un pipe : en mode journal sa sortie d'erreur part dans
 * un FICHIER (`<journal>.stderr.log` avec le relais Windows, sinon melangee au journal lui-meme).
 * Sans cette lecture `child.stderr` est nul et le message d'echec reste nu — c'est le chemin qu'emprunte
 * l'application. Les lignes JSON du journal sont la sortie normale : on les ecarte.
 */
export function stderrTailFromJournal(
  journalPath: string,
  read: (chemin: string) => string = (chemin) => readFileSync(chemin, 'utf8')
): string {
  const lire = (chemin: string): string => {
    try {
      return read(chemin)
    } catch {
      return ''
    }
  }
  const diagnostic = lire(`${journalPath}.stderr.log`).trim()
  if (diagnostic) return diagnostic.slice(-STDERR_TAIL_MAX)
  const nonJson = lire(journalPath)
    .split(/[\r\n]+/)
    .filter((ligne) => ligne.trim() && !ligne.trimStart().startsWith('{'))
    .join('\n')
    .trim()
  return nonJson.slice(-STDERR_TAIL_MAX)
}

export interface ClaudeBinLookupDeps {
  platform?: string
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
}

/**
 * Cherche le binaire NATIF `claude.exe` : préfixe npm par défaut d'abord, puis chaque dossier du PATH
 * — soit un `claude.exe` posé là, soit le paquet npm installé sous ce préfixe (`findNpmGlobalFile`).
 *
 * Pourquoi : REPRODUIT le 2026-07-29, le PATH n'expose QUE des shims (`claude.cmd`, `claude.ps1`,
 * `claude` sans extension). Le repli `spawn('claude', …, { shell: false })` échoue en
 * `spawn claude ENOENT` — CreateProcess n'ajoute que `.exe`, il n'exécute pas un `.cmd`. Un poste dont
 * le préfixe npm n'est pas exactement le dossier npm de `%APPDATA%` tombait dans ce repli mort.
 * `shell: true`
 * est EXCLU : `shell: false` est ce qui garantit l'absence d'injection d'arguments et un
 * `--system-prompt` à espaces/accents intact.
 *
 * Rend `undefined` si rien n'est trouvé — l'appelant garde son repli `'claude'`, correct sur un poste
 * où un vrai `claude.exe` est dans le PATH (Unix, ou install non-npm).
 *
 * SÉCURITÉ : ce chemin est spawné avec le prompt système ET le contenu de la conversation. Le PATH
 * étant hérité (un CLI enfant ou un script peut l'avoir modifié), `npm-global-resolve` refuse les
 * entrées non absolues, les racines de volume, le cwd et `%TEMP%`, et n'élit un `claude.exe` posé à
 * plat que dans un dossier portant un `node_modules/` (signature d'un vrai préfixe `npm -g`). Sans
 * cela, un tiers écrivant dans un dossier du PATH — ou un dépôt cloné, via une entrée `.` — se
 * ferait livrer tous les prompts.
 */
export function findClaudeExecutable(deps: ClaudeBinLookupDeps = {}): string | undefined {
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') return undefined
  return findNpmGlobalFile(CLAUDE_PACKAGE_BIN, {
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.exists ? { exists: deps.exists } : {}),
    directNames: ['claude.exe']
  })
}

/**
 * Adaptateur voie Claude — SOUVERAIN (aucune dépendance externe).
 *
 * Spawne le CLI officiel `claude -p` (abonnement, JAMAIS de replay du token OAuth
 * Anthropic — sanctionné HTTP 400 depuis 2026-06-15 ; la voie couverte par
 * l'abonnement est le CLI). Injection système via `--system-prompt` (REMPLACE le
 * prompt Claude Code par défaut → souverain + ~3× moins cher que --append) et
 * consigne LÉGITIME de style/discipline (le modèle refuse à raison une "consigne
 * secrète" d'allure injectée — l'injection se fait par contenu légitime).
 * Sortie parsée en `--output-format stream-json --verbose`.
 */
export interface ClaudeAdapterOptions {
  /** Binaire claude (défaut: 'claude' résolu via PATH). */
  bin?: string
}

/** Les seules valeurs de `--effort` que le CLI Claude accepte (mesure du 2026-09-01 sur 2.1.251). */
const EFFORTS_CLI_CLAUDE = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

function actif(valeur?: string): boolean {
  return Boolean(valeur && !/^(0|false|off|no)$/i.test(valeur))
}

function regionFable(env: NodeJS.ProcessEnv): string | undefined {
  return env.VERTEX_REGION_CLAUDE_FABLE_5_2 || env.CLOUD_ML_REGION
}

/**
 * Correctif minimal de Claude Code 2.1 pour demander Fast par `-p --settings` (depuis 2.1.205).
 * https://code.claude.com/docs/en/fast-mode et https://code.claude.com/docs/en/env-vars
 * Identifiants exacts uniquement : un alias peut changer de cible. Le CLI décide des droits,
 * des crédits et de l'activation propre à Fable. Jamais de commande /fast qui changerait de modèle.
 */
export function versionMinimaleFastClaude(
  modele: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): number | undefined {
  if (
    actif(env.CLAUDE_CODE_DISABLE_FAST_MODE) ||
    actif(env.CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK) ||
    actif(env.CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS)
  )
    return undefined
  if (
    ['BEDROCK', 'FOUNDRY', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'MANTLE'].some((voie) =>
      actif(env[`CLAUDE_CODE_USE_${voie}`])
    )
  )
    return undefined
  if (actif(env.CLAUDE_CODE_USE_VERTEX)) {
    // https://code.claude.com/docs/en/google-vertex-ai — la région du modèle prime.
    return modele === 'claude-fable-5-2' && ['global', 'us', 'eu'].includes(regionFable(env) ?? '')
      ? 322
      : undefined
  }
  if (modele === 'claude-opus-5') return 219
  if (modele === 'claude-opus-5-5') return 280
  if (modele === 'claude-fable-5-2') return 321
  return undefined
}

export function compteFastClaude(opts?: SendOptions): string | undefined {
  const fil = opts && claudeCompteDuFil(filDeLAppel(opts))
  const id = fil?.id ?? claudeActiveAccountId()
  // Une connexion imposée par l'environnement peut masquer celle du profil sélectionné.
  if (!id || EXCLUSIONS_COFFRE.claude.some((nom) => nom in process.env)) return
  const env = opts?.execution?.agentEnv
  if (
    env &&
    Object.keys(env).some((cle) =>
      /^(?:CLAUDE_CONFIG_DIR|CLAUDE_CODE_USE_|ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN|VERTEX_REGION_|CLOUD_ML_REGION|GOOGLE_CLOUD_PROJECT|GOOGLE_APPLICATION_CREDENTIALS)/i.test(
        cle
      )
    )
  )
    return
  if (!actif(process.env.CLAUDE_CODE_USE_VERTEX)) return id
  const { ANTHROPIC_VERTEX_PROJECT_ID: projet } = process.env
  return JSON.stringify([id, 'vertex', regionFable(process.env), projet])
}

export function droitFastClaude(opts: SendOptions): DroitFast | undefined {
  const env = opts.execution?.agentEnv
    ? { ...process.env, ...opts.execution.agentEnv }
    : process.env
  if (versionMinimaleFastClaude(opts.model, env) === undefined) return
  return droitFast('claude-print', compteFastClaude(opts), opts.model)
}

function demandeFastClaude(opts: SendOptions): DroitFast | undefined {
  return opts.fastMode === true ? droitFastClaude(opts) : undefined
}

// https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage
// Seuls les codes documentés passent aux écrans. « model_not_allowed » est propre au modèle,
// « preference » s'applique à l'organisation. Une pause pour limite de débit ne retire rien.
function signalerRefusClaude(
  droit: DroitFast,
  opts: SendOptions,
  evenement: Record<string, unknown>
): void {
  const raison = evenement.fast_mode_disabled_reason
  if (evenement.fast_mode_state === 'cooldown') return
  if (evenement.type === 'system' && (!raison || raison === 'pending')) return
  if (typeof raison !== 'string' || !raison) {
    if (evenement.fast_mode_state === 'off') droit.refuser(opts, 'off')
  } else if (['free', 'preference', 'extra_usage_disabled'].includes(raison)) {
    droit.refuser(opts, raison, 'compte')
  } else {
    const codes = [
      'network_error',
      'not_first_party',
      'disabled_by_env',
      'model_not_allowed',
      'sdk_opt_in_required',
      'pending'
    ]
    droit.refuser(opts, codes.includes(raison) ? raison : 'unknown')
  }
}

/**
 * https://code.claude.com/docs/en/agent-sdk/typescript#sdkcontrolinitializeresponse
 * https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/query.py
 * Le contrôle initialize précède le premier tour. Aucun message utilisateur, outil, /fast ni
 * session enregistrée. Sans opt-in éphémère, le CLI répondrait seulement sdk_opt_in_required.
 * Exiger « on » pour le modèle demandé couvre aussi l'activation préalable propre à Fable.
 */
export function sonderFastClaude(model: string): Promise<boolean> {
  const requestId = randomUUID()
  const demande = {
    type: 'control_request',
    request_id: requestId,
    request: { subtype: 'initialize' }
  }
  const args = [
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--tools',
    '',
    '--model',
    model,
    '--settings',
    JSON.stringify({ fastMode: true })
  ]
  return new Promise<boolean>((resolve) => {
    const enfant = execFile(
      resolveClaudeBin(),
      args,
      {
        windowsHide: true,
        timeout: 5000,
        env: withClaudeAccountEnv(process.env)
      },
      (erreur, sortie) => {
        if (erreur) return resolve(false)
        for (const ligne of sortie.split('\n')) {
          if (!ligne.trim()) continue
          let message
          try {
            message = JSON.parse(ligne)
          } catch {
            return resolve(false)
          }
          const controle = message?.response
          if (message?.type !== 'control_response' || controle?.request_id !== requestId) continue
          const etat = controle.response
          return resolve(
            controle.subtype === 'success' &&
              etat?.fast_mode_state === 'on' &&
              !etat.fast_mode_disabled_reason
          )
        }
        resolve(false)
      }
    )
    enfant.stdin?.on('error', () => resolve(false))
    enfant.stdin?.end(JSON.stringify(demande) + '\n')
  })
}

/** Ajoute au spawn les choix Agents réellement supportés par le CLI installé. */
export function appendClaudeSelectionArgs(args: string[], opts: SendOptions): void {
  if (opts.model) args.push('--model', opts.model)
  // ADVISOR : seulement sur un accord de la table de la doc. Hors table, le CLI tourne
  // sans advisor (advisor classé sous le principal) ou s'arrête au lancement (Haiku 4.5 comme
  // advisor, entre autres) — un cas de chaque mesuré sur 2.1.308, `claude-advisor.ts`. Ici il ne
  // part pas, et l'orchestrateur dit pourquoi dans le run.
  const advisorModel = opts.claude?.advisorModel
  if (advisorModel && advisorAccepte(opts.model, advisorModel).accepte) {
    args.push('--advisor', advisorModel)
  }
  if (Number.isFinite(opts.maxBudgetUsd) && (opts.maxBudgetUsd as number) > 0) {
    args.push('--max-budget-usd', String(opts.maxBudgetUsd))
  }
  // Le CLI n'accepte QUE ces cinq valeurs ; toute autre (`auto`, `none`) est rejetee avec un
  // « Warning: Unknown --effort value » sur la sortie, puis silencieusement remplacee par le defaut.
  // On ne l'envoie donc que si elle est reellement supportee — sinon on laisse le CLI decider.
  if (opts.reasoningEffort && EFFORTS_CLI_CLAUDE.has(opts.reasoningEffort)) {
    args.push('--effort', opts.reasoningEffort)
  }
  // SEUIL DE COMPACTAGE ALIGNE SUR LA VRAIE FENETRE (demande utilisateur du 2026-09-05).
  //
  // `--autocompact <auto|tokens>` regle le volume a partir duquel le CLI resume la conversation
  // pour la faire tenir. Laisse sur `auto`, il visait un seuil que ce depot n'a jamais dit : Opus
  // et Sonnet portent 1 M depuis le 2026-03-13. La valeur vient de CONTEXT_WINDOWS, seule table
  // sourcee du depot — jamais un nombre reecrit ici, sinon les deux divergent au prochain modele
  // publie et l'app compacterait sur une taille qu'elle n'affiche plus. Un modele absent de la
  // table, ou dont le seuil tomberait sous le plancher de 100 k accepte par le CLI, garde `auto` :
  // on ne force pas un seuil sur une fenetre qu'on ne connait pas.
  //
  // 85 % ET NON 100 %. Le seuil valait la fenetre ENTIERE : le CLI n'aurait donc resume qu'une
  // fois la place deja epuisee — or produire un resume demande justement de la place, et le tour
  // qui declenche la compaction est celui qui deborde. On garde la meme marge que le palier
  // `critique` de la jauge (`SEUIL_CRITIQUE = 0.85`, `shared/context-gauge.ts`) : ce que l'ecran
  // appelle « critique » est exactement le moment ou le CLI compacte, au lieu de deux reglages
  // qui divergent.
  const fenetre = contextWindowFor(opts.model, 'claude')?.tokens
  const seuil = fenetre === undefined ? undefined : Math.floor(fenetre * 0.85)
  if (seuil !== undefined && seuil >= 100_000) args.push('--autocompact', String(seuil))
}

export function claudeTransportEnvelope(
  messages: Message[],
  opts: SendOptions,
  materialized: MaterializedAttachments | undefined,
  args: string[],
  fastModeRequested = Boolean(demandeFastClaude(opts)) && args.includes('--settings')
): PromptEnvelope {
  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user')
  return {
    provider: 'claude',
    model: opts.model,
    transport: 'claude CLI spawn argv',
    system: opts.system,
    messages: [
      {
        role: 'user',
        content: `${lastUserMessage?.content ?? ''}${materialized?.promptSuffix ?? ''}`,
        attachments: lastUserMessage?.attachments
      }
    ],
    options: { argv: [...args], fastModeRequested },
    limitation:
      'Arguments exacts remis au CLI Claude. Les ajouts internes du CLI et la requête Anthropic finale ne sont pas exposés.' +
      (fastModeRequested && opts.model === 'claude-fable-5-2'
        ? ' Sur Anthropic, Fast exige aussi une activation préalable avec /fast sur Fable 5.2.'
        : '')
  }
}

/**
 * MODS D'AUTOWIN (2026-10-02) — `mods/autowin`, chargé à chaque appel par `--plugin-dir`.
 *
 * Ils agissent sur ce que le modèle lit et exécute, au moment où il en a besoin : app graphique
 * redirigée vers le bureau caché du run, compte à rebours de tokens retiré, règle du bureau caché
 * dans la description du shell (voir mods/autowin/hooks/regles.js).
 *
 * Mesuré le 2026-10-02 (CLI 2.1.287) : un mod passé par `--plugin-dir` se charge MALGRÉ `-p`,
 * `--setting-sources ''` et `--disable-slash-commands` — le CLI le liste `…@inline` dans son
 * événement `init`. On ne PASSE que le dossier d'Autowin (un mod a tous les droits du CLI), mais
 * le CLI n'en charge pas que lui : il y ajoute ses mods intégrés (`…@builtin`).
 *
 * Mesuré le 2026-11-05 : le CLI ajoute ses mods intégrés (`cc-plugin-…@builtin`). L'un
 * d'eux, le garde `cc-plugin-sec-default`, se charge sur un poste à réglages administrateur OU avec
 * une connexion Team/Enterprise (le compte principal `~/.claude` ici, pas `compte-3`) et saute le
 * mod 2 (`prompt.attachment`) d'un mod installé : 315 des 3 795 journaux de `run-stdout/` portaient
 * « its prompt.attachment hook was skipped ».
 * Décision de l'utilisateur : le poste porte désormais le réglage administrateur
 * `C:\Program Files\ClaudeCode\managed-settings.json` (scripts/mod-autowin-admin.mjs), qui active
 * `autowin-mods@autowin` depuis `mods/autowin/.claude-plugin/marketplace.json`, chargé SUR PLACE et
 * placé avant le garde (`prependPlugins`) : debug « hooks module autowin-mods@autowin loaded … tier
 * prepend », plus aucun « hook was skipped ». Le CLI ignore alors ce `--plugin-dir` (« --plugin-dir
 * copy of "autowin-mods" ignored: plugin is locked by managed settings ») : on le passe quand même,
 * c'est lui qui charge le mod sur un poste sans ce réglage. Ce réglage vaut pour TOUTES les sessions
 * Claude Code du poste : les mods 2 et 3 ne changent rien hors d'Autowin (hooks/register.js).
 *
 * Le dossier est fixé au démarrage (`definirDossierModsAutowin`, index.ts). Non fixé ou absent du
 * disque : aucun argument, le run part comme avant.
 */
let dossierModsAutowin: string | undefined

export function definirDossierModsAutowin(dossier: string | undefined): void {
  dossierModsAutowin = dossier
}

export function argumentsModsAutowin(
  dossier: string | undefined = dossierModsAutowin,
  existe: (chemin: string) => boolean = existsSync
): string[] {
  if (!dossier || !existe(join(dossier, '.claude-plugin', 'plugin.json'))) return []
  // fix-ok: claude.ts edite 5 fois pour construire le branchement (import, fonction pure, argument, commentaire) ; mesure : sans cet argument le CLI ne liste pas autowin-mods@inline dans init.plugins
  return ['--plugin-dir', dossier]
}

/**
 * MOD PROPRE AU RUN (2026-11-02) — `<copie du run>/.autowin/mod-run`.
 *
 * `mods/autowin` est cherché depuis `__dirname`, donc toujours dans le dépôt PRINCIPAL : un mod
 * écrit par un run dans sa copie de travail n'était jamais relu. Ce second dossier l'est, aux
 * étapes SUIVANTES du même run (le CLI relit `--plugin-dir` à chaque appel). Seulement quand le
 * dossier appartient au run seul (`causallyIsolated`) : un mod a tous les droits du CLI, il ne doit
 * jamais fuir vers un autre fil. Sa promotion vers `mods/autowin` passe par le contrôle
 * `creerPromotionModHandler` (hooks/default-gate-hooks.ts).
 */
export const DOSSIER_MOD_RUN = join('.autowin', 'mod-run')

export function argumentsModDuRun(
  execution: { cwd: string; causallyIsolated?: boolean } | undefined,
  existe: (chemin: string) => boolean = existsSync
): string[] {
  if (!execution?.causallyIsolated) return []
  const dossier = join(execution.cwd, DOSSIER_MOD_RUN)
  return existe(join(dossier, '.claude-plugin', 'plugin.json')) ? ['--plugin-dir', dossier] : []
}

/**
 * Les arguments MCP d'un appel — la SEULE decision de ce fichier sur les outils d'un noeud skill.
 *
 * Extraite en fonction PURE parce que la garantie qu'elle porte est une ABSENCE : « une phase du
 * pipeline ne recoit aucun serveur MCP ». Une absence ne se prouve pas en lisant la sortie d'un run,
 * et `describePrompt` ne rend pas l'argv. Sans ce point d'extraction, le test aurait du RECOPIER la
 * construction des arguments — il aurait alors verifie son propre miroir, pas le code qui tourne.
 *
 * `send` l'appelle et ne decide rien d'autre : c'est ce qui fait du test une preuve sur le chemin de
 * production plutot que sur une reconstitution.
 */
/**
 * Reglages PROPRES a Autowin passes au CLI par `--settings` : memoire ramenee au projet courant,
 * et hook PreToolUse(Bash|PowerShell) du garde de lancement graphique.
 *
 * La commande du hook COMMENCE par le nom nu `node`. Mesure 2026-09-13 (CLI 2.1.270, Windows) :
 * `"C:/.../node.exe" "script"` ne s'executait jamais — le shell du hook lit une chaine entre
 * guillemets en tete comme une valeur, pas comme un programme — et le garde restait muet. Et
 * l'outil shell du CLI s'appelle `PowerShell` sur ce poste, pas `Bash` : le matcher couvre les deux.
 */
/**
 * Bases déclarées `non-prod` dans la liste d'autorité : les SEULES qu'un agent peut viser depuis son
 * terminal. Liste illisible -> aucune : tout client SQL est alors refusé.
 */
function basesNonProdDeclarees(): string[] {
  try {
    return chargerAutoriteProd(autowinAppDataRoot())
      .autorite.entrees.filter((e) => (e.nature === 'base' || e.nature === 'serveur') && e.classe === 'non-prod')
      .map((e) => (e.nature === 'serveur' ? `serveur:${e.nom}` : e.nom))
  } catch {
    return []
  }
}

/**
 * Le script de garde COURANT, tel qu'écrit au lancement d'un agent — et réécrit au démarrage de l'app
 * chez les agents déjà lancés (`rafraichirGardesDesAgents`, Un fil du 2026-10-01) : une seule source.
 */
export function scriptDesGardesCourant(): string {
  // Le mod chargé par les runs est protégé de leurs écritures (garde-mod-autowin.ts, plan-387b99e7).
  // Ses rappels au bon moment (shared/rappels-outils.ts) sont relus à chaque appel
  // d'outil : un run ne peut pas les faire taire, puisqu'il n'écrit pas dans ce dossier.
  // fix-ok: branchement neuf, mesuré rouge puis vert : claude.rappels-outils.test.ts sans cette ligne → aucun rappel (sortie vide) ; 3 édits = import, appel, remise sur une ligne (3 tests lisent cet appel dans le source).
  const rappels = dossierModsAutowin ? join(dossierModsAutowin, NOM_FICHIER_RAPPELS) : undefined
  // conv-2195 : le chemin de la déclaration est passé pour que le hook la RELISE à chaque appel SQL ;
  // la liste figée ne sert plus que de valeur de départ.
  return scriptHookGardes(refusReglageProd, refusSqlAgent, basesNonProdDeclarees(), dossierModsAutowin, rappels, cheminAutoriteProd(autowinAppDataRoot()), basesNonProdDuTexte)
}

/**
 * Dossier du MOD Autowin (`mods/autowin`, Un fil du 2026-10-02), passé au CLI par `--plugin-dir`.
 * Cherché en REMONTANT depuis chaque point de départ, parce que `__dirname` varie selon le morceau du
 * bundle (`out/main` ou `out/main/chunks`). Le mod doit rester dans le dépôt Autowin : il appelle
 * `../../scripts/hdesk-lancer.ps1`. Introuvable -> `undefined`, et le run part sans mod.
 */
export function dossierModAutowin(
  departs: readonly (string | undefined)[],
  existe: (chemin: string) => boolean = existsSync
): string | undefined {
  for (const depart of departs) {
    let d = depart
    for (let i = 0; d && i < 6; i++) {
      const candidat = join(d, 'mods', 'autowin')
      if (existe(join(candidat, '.claude-plugin', 'plugin.json'))) return candidat
      const parent = join(d, '..')
      if (parent === d) break
      d = parent
    }
  }
  return undefined
}

/**
 * `hookNpm` : `scripts/garde-npm-modules.mjs` du dépôt (2026-10-05). Refuse un `npm install`/`ci`/…
 * qui réécrirait le `node_modules` d'un Electron en cours d'exécution : un tel install a échoué en
 * EBUSY au milieu et laissé l'app sans dépendances. Les agents tournent avec `--setting-sources ''` :
 * le `.claude/settings.json` du dépôt, qui porte le même garde, ne les atteint pas.
 */
/**
 * FENÊTRE DE COMPACTION des agents (2026-10-19 : « réduit le coût d'un long fil »).
 * Au-delà, le CLI résume le fil et repart de ce résumé. Sans elle, le CLI 2.1.302 prend « 1m tokens
 * (default for this model) » pour Opus 5.5 : un fil grossit jusqu'au million, et CHAQUE appel le
 * relit en entier depuis le cache. Mesure sur une semaine (172 sessions Opus 5.5) : 1,44 milliard de
 * jetons relus, dont 78 % par des appels déjà au-delà de 200k. Simulation sur ces sessions, prix
 * déduits de cost.jsonl et coût des résumés compris : 150k fait PERDRE (1 134 résumés par semaine),
 * 200k +59 $, 300k +85 $ (39 résumés), 400k +59 $. Clé lue par le CLI : `autoCompactWindow`,
 * vérifiée « from settings » par `/autocompact` (claude.compaction-fenetre.test.ts).
 */
export const FENETRE_COMPACTION_CLI = 300_000

/**
 * ATTENDRE ET ARRÊTER EN ARRIÈRE-PLAN (lot 5, 2026-10-31). L'aide de Bash dit « Foreground
 * `sleep` is blocked; use Monitor », même quand Monitor n'est pas chargé, et TaskStop est le seul
 * moyen propre d'arrêter une commande de fond. Sondé sur les CLI 2.1.314 et 2.1.316 avec les drapeaux
 * du chat : les deux répondent en `-p`, et coûtent +3 211 jetons par appel (13 827 → 17 038).
 *
 * PAS DANS LES TOURS DE RUN : sur 35 journaux de run en 3 jours, aucun `sleep` refusé et aucune tâche
 * de fond restée ouverte. Ce coût se paierait à chaque appel de chaque étape, pour rien de mesuré.
 * Le suivi plus bas ne dépend pas du chemin : les y ajouter tiendrait en une ligne.
 */
export const OUTILS_ARRIERE_PLAN = 'Monitor,TaskStop'

/**
 * LES OUTILS NATIFS D'UN TOUR DE CHAT, écrits UNE fois (lot 1/3) : le `--tools` du tour et
 * celui de la question à côté (`question-a-cote.ts`) doivent rester IDENTIQUES. Le cache de l'API
 * commence par les outils : une liste qui diffère d'un seul nom fait réécrire tout le fil, soit dix
 * fois le prix sur un fil de 148 000 jetons (mesure dans `question-a-cote.ts`).
 */
/**
 * RECHERCHE D'OUTILS (2026-11-03) : sans `ToolSearch` dans `--tools`, le CLI charge TOUTES
 * les définitions MCP d'avance (doc « Configure tool search »). Avec lui, seuls leurs noms partent et
 * chaque définition se charge à la demande. Mesuré sur le CLI 2.1.317 avec 40 outils MCP : 15 236
 * jetons écrits sans lui, 6 015 avec ; l'outil différé reste appelable.
 */
export const OUTIL_RECHERCHE_OUTILS = 'ToolSearch'

export const OUTILS_TOUR_DE_CHAT =
  'Read,Grep,Glob,Bash,Write,Edit,MultiEdit,WebFetch,WebSearch,' +
  OUTILS_ETAPES +
  ',' +
  OUTILS_ARRIERE_PLAN +
  ',' +
  OUTIL_RECHERCHE_OUTILS

/**
 * Ce que le hook des agents lit à côté de son script pour la RÉSERVATION DES FICHIERS :
 * le fil qui écrit, et le registre unique partagé par tous les agents. Fil du chat
 * (`conversationId`), sinon celui du run (`AUTOWIN_CONVERSATION_ID`). Sans fil connu, rien : le hook
 * ne réserve ni ne refuse aucun fichier.
 */
export function confReservationFichiers(
  opts: SendOptions,
  racineDonnees: string
): { fil: string; registre: string } | undefined {
  const fil = filDeLAppel(opts)
  return fil ? { fil, registre: cheminRegistreReservations(racineDonnees) } : undefined
}

/** Événements de hook du projet repris malgré `--setting-sources ""` : début et fin de tour seulement. */
const EVENEMENTS_TOUR_PROJET = ['UserPromptSubmit', 'Stop'] as const

/**
 * Les hooks de début et de fin de tour du `.claude/settings.json` du projet. Le CLI part sans les
 * réglages du projet : ces hooks ne jouaient jamais (dans un dépôt client : temps Claude jamais compté). Le reste
 * du fichier reste ignoré ; absent ou illisible → `{}`.
 */
export function hooksTourDuProjet(cwd: string | undefined): Record<string, unknown[]> {
  if (!cwd) return {}
  try {
    const reglages = JSON.parse(readFileSync(join(cwd, '.claude', 'settings.json'), 'utf8')) as {
      hooks?: Record<string, unknown>
    }
    const repris: Record<string, unknown[]> = {}
    for (const evenement of EVENEMENTS_TOUR_PROJET) {
      const groupes = reglages.hooks?.[evenement]
      if (Array.isArray(groupes) && groupes.length > 0) repris[evenement] = groupes
    }
    return repris
  } catch {
    return {}
  }
}

/** Ajoute aux réglages d'Autowin les hooks de tour du projet ; ses gardes `PreToolUse` restent seules. */
export function avecHooksTourDuProjet(
  reglages: Record<string, unknown>,
  cwd: string | undefined
): Record<string, unknown> {
  const hooks = reglages.hooks as Record<string, unknown>
  return { ...reglages, hooks: { ...hooksTourDuProjet(cwd), ...hooks } }
}

export function reglagesCliAutowin(hookGarde: string, hookNpm?: string): Record<string, unknown> {
  const q = (v: string): string => `"${v.split('\\').join('/')}"`
  return {
    autoMemoryDirectory: '',
    autoCompactWindow: FENETRE_COMPACTION_CLI,
    // BOÎTE DE RÉCEPTION NATIVE FERMÉE (2026-10-24). Depuis le CLI 2.1.234 sous Windows,
    // toute session ouvre une boîte où les AUTRES sessions Claude Code du poste peuvent écrire.
    // MESURÉ sur le CLI 2.1.309 (banc D:/tmp/sonde-boite/experience.sh) : un agent réglé comme un
    // agent de run a reçu et recopié le message d'une session qui contourne aussi les permissions,
    // et la sortie enregistrée par Autowin n'en garde qu'une trace vide, sans contenu ni expéditeur
    // — un canal caché à l'app. `refuse` jette chaque message sans le livrer ; posé par `--settings`,
    // il prime sur les réglages de l'utilisateur. Le statut de la session n'en montre rien : la
    // preuve est le banc rejoué. Source : https://code.claude.com/docs/en/cross-session-messaging
    crossSessionInbound: 'refuse',
    // GROS CHANTIERS : le CLI conseille moins de 10 agents par défaut, et
    // même moins de 5 sur une offre Pro. Posé ici, dans les réglages d'Autowin, jamais dans le
    // settings.json de l'utilisateur. Ce n'est qu'un conseil au modèle : sans effet tant que l'outil
    // n'est pas chargé (`demandeUnChantier`). https://code.claude.com/docs/en/workflows.md
    workflowSizeGuideline: 'unrestricted',
    hooks: {
      PreToolUse: [
        {
          // Edit/Write/MultiEdit/NotebookEdit : les réglages de la protection de prod (faille 2).
          // Monitor exécute une commande shell (lot 5) : mêmes gardes que Bash. Mesuré sur
          // le CLI 2.1.316 : un appel Monitor déclenche les hooks sous `Monitor` PUIS sous `Bash`, et
          // tant qu'il restait dans le second groupe, une garde en panne laissait passer la commande.
          matcher: 'Bash|PowerShell|Monitor|Edit|Write|MultiEdit|NotebookEdit',
          hooks: [
            // ÉCHEC FERMÉ (CLI ≥ 2.1.295) : une garde qui plante, ne démarre pas ou dépasse son
            // délai REFUSE la commande. Sans lui, mesuré le 2026-10-13 sur le CLI 2.1.296 : un script
            // de garde qui lève une exception sort en code 1, « erreur non bloquante », et la
            // commande passait. Un CLI plus ancien ignore la clé (mesuré 2.1.275/2.1.280 : la garde
            // tourne et refuse toujours). Banc : `claude.garde-onfailure.test.ts`.
            { type: 'command', command: `node ${q(hookGarde)}`, onFailure: 'block' },
            // Même échec fermé pour le garde npm. Ses erreurs INTERNES (JSON illisible, sonde) restent
            // à sa charge : il les attrape et laisse passer. `onFailure` ne joue que si le script ne
            // peut pas tourner (absent, erreur de syntaxe, exception au chargement, délai dépassé).
            ...(hookNpm ? [{ type: 'command', command: `node ${q(hookNpm)}`, onFailure: 'block' }] : [])
          ]
        },
        {
          // Les AUTRES outils, pour le seul détecteur de boucle : matchers DISJOINTS du
          // premier, sinon un appel shell passerait deux fois et compterait double.
          matcher: 'Read|Grep|Glob|WebFetch|WebSearch|Task|Agent|mcp__.*',
          hooks: [{ type: 'command', command: `node ${q(hookGarde)}` }]
        }
      ]
    }
  }
}

/**
 * Un hook de plus APRÈS un outil, À LA SUITE de ceux déjà posés : deux hooks de ce genre vivent dans
 * les mêmes réglages, et réécrire la clé `PostToolUse` effacerait celui d'avant. Sans
 * `onFailure` : un hook après outil en panne ne doit rien bloquer, l'outil a déjà tourné.
 */
function avecHookApresOutil(
  reglages: Record<string, unknown>,
  matcher: string,
  script: string
): Record<string, unknown> {
  const groupe = {
    matcher,
    hooks: [{ type: 'command', command: `node "${script.split('\\').join('/')}"` }]
  }
  const hooks = reglages.hooks as Record<string, unknown[] | undefined>
  return {
    ...reglages,
    hooks: {
      ...hooks,
      PostToolUse: [...(hooks.PostToolUse ?? []), groupe],
      PostToolUseFailure: [...(hooks.PostToolUseFailure ?? []), groupe]
    }
  }
}

/**
 * AVERTISSEMENT DES TESTS NON COMPTÉS (2026-10-28) : un hook APRÈS chaque commande Bash
 * dit à l'agent qu'un test qu'il vient de lancer ne comptera pas sur le Board (script :
 * `scriptHookTestsNonComptes`). PostToolUse ET PostToolUseFailure : une ligne qui rend un code non
 * nul passe par le second (`npx vitest … | grep FAIL` sans résultat). Tours de CHAT seulement
 * (`hookTests` absent ailleurs) : le Board ne compte que leurs tests, un agent de run relancerait
 * pour rien.
 */
export function avecAvertissementDesTests(
  reglages: Record<string, unknown>,
  hookTests: string | undefined
): Record<string, unknown> {
  return hookTests ? avecHookApresOutil(reglages, 'Bash', hookTests) : reglages
}

/**
 * SIGNAL DE CAUSE (2026-10-31) : un hook APRÈS chaque outil d'édition prévient l'agent, à
 * la 3e modification d'un fichier sans cause vérifiée, que le contrôle final le refusera (script :
 * `scriptHookCauseEnCours`). PostToolUse ET PostToolUseFailure, car une édition en échec compte aussi
 * au contrôle final. Agents de run seulement : c'est eux que ce contrôle juge.
 */
export function avecSignalDeCause(
  reglages: Record<string, unknown>,
  hookCause: string | undefined
): Record<string, unknown> {
  return hookCause ? avecHookApresOutil(reglages, OUTILS_D_EDITION, hookCause) : reglages
}

/** Même fichier pour les échecs du terminal Codex et les éditions des deux moteurs. */
export function etatDeCauseDuRun(
  execution: NonNullable<SendOptions['execution']>
): string | undefined {
  const run = execution.agentEnv?.AUTOWIN_HDESK_ID?.trim() ?? ''
  return /^[A-Za-z0-9_-]{1,120}$/.test(run)
    ? join(autowinAppDataRoot(), 'cause-en-cours', `${run}.json`)
    : undefined
}

/**
 * Le script du signal de cause pour UN lancement, dans son dossier de réglages (nettoyé avec lui).
 * Seulement pour un agent qui peut écrire : `send` reconnaît un agent de run à `execution`, et les
 * lancements en lecture seule n'ont aucune édition à compter. Pas de `opts.conversationId` ici :
 * l'orchestrateur ne le passe pas (mesuré), et un run porte son fil dans `agentEnv`.
 *
 * L'ÉTAT, lui, vit au niveau du RUN (`cause-en-cours/<run>.json` du dossier de données) : le dossier
 * de réglages meurt avec chaque lancement, et le jeton écrit par un agent était oublié du suivant. Le
 * run se reconnaît à `AUTOWIN_HDESK_ID`, seul identifiant dérivé du run que l'orchestrateur passe à
 * l'adaptateur. Sans lui, l'état reste à côté du script.
 *
 * Écriture impossible → `undefined`, sans lever : dans `send`, une exception retirerait TOUS les
 * réglages du lancement, gardes comprises, pour un simple avertissement perdu.
 */
export async function signalDeCauseDuLancement(
  dossierReglages: string,
  execution: SendOptions['execution']
): Promise<string | undefined> {
  if (!execution || execution.sandbox === 'read-only') return undefined
  const script = join(dossierReglages, 'cause-en-cours.mjs')
  try {
    const etatDuRun = etatDeCauseDuRun(execution)
    if (etatDuRun) await mkdirAsync(dirname(etatDuRun), { recursive: true })
    await writeFileAsync(script, scriptHookCauseEnCours(execution.cwd, etatDuRun), 'utf8')
    return script
  } catch {
    return undefined
  }
}

/** Le garde npm du dépôt, à côté du mod (`<dépôt>/mods/autowin` → `<dépôt>/scripts`). Absent → `undefined`. */
export function gardeNpmDuDepot(
  modAutowin: string | undefined,
  existe: (chemin: string) => boolean = existsSync
): string | undefined {
  if (!modAutowin) return undefined
  const script = join(modAutowin, '..', '..', 'scripts', 'garde-npm-modules.mjs')
  return existe(script) ? script : undefined
}

/**
 * Le garde npm que le hook d'UN lancement d'agent exécutera : une COPIE dans son dossier de réglages,
 * comme la garde principale, nettoyée avec lui.
 *
 * Pourquoi pas le fichier du dépôt : le hook porte `onFailure: 'block'`, et `node` relit le script à
 * CHAQUE appel d'outil. Pointé sur `<dépôt>/scripts`, un garde laissé en erreur de syntaxe par une
 * édition refusait toutes les commandes et éditions de TOUS les agents en cours, y compris celle qui
 * l'aurait réparé (mesuré le 2026-10-13, CLI 2.1.296 : `claude.garde-onfailure.test.ts`). La copie fige
 * le garde au lancement. En contrepartie, un correctif du garde ne vaut que pour les agents lancés
 * après (`rafraichirGardesDesAgents` ne rafraîchit que la garde principale).
 *
 * Le script se copie tel quel : il n'importe que des modules `node:`. Asynchrone pour ne pas figer la
 * fenêtre (`claude.reglages-non-bloquants.test.ts`). Copie impossible → `undefined` : le lancement
 * part sans garde npm, comme quand le dépôt n'en a pas, plutôt que sans aucun réglage.
 */
export async function gardeNpmDuLancement(
  dossierReglages: string,
  modAutowin: string | undefined
): Promise<string | undefined> {
  const source = gardeNpmDuDepot(modAutowin)
  if (!source) return undefined
  const copie = join(dossierReglages, 'garde-npm-modules.mjs')
  try {
    await copyFileAsync(source, copie)
    return copie
  } catch {
    return undefined
  }
}

/**
 * GARDE D'ÉCRITURE HORS COPIE (`scripts/garde-ecriture-hors-copie.mjs`) : un fil qui travaille dans
 * sa copie n'écrit pas dans le dossier partagé d'où tourne l'app. Ajoutée au groupe shell + édition
 * des réglages, après la garde principale et la garde npm, avec le même échec fermé.
 * fix-ok: un 3e argument de `reglagesCliAutowin` cassait claude.garde-onfailure.test.ts:223, et
 * l'habillage posé sous `avecAvertissementDesTests` cassait claude.tests-non-comptes.test.ts:215
 * (mesurés : tous deux figent cet appel dans la source) ; d'où cet habillage, posé autour.
 */
export function avecGardeEcriture(
  reglages: Record<string, unknown>,
  hookEcriture: string | undefined
): Record<string, unknown> {
  if (!hookEcriture) return reglages
  type Groupe = { matcher?: string; hooks?: unknown[] }
  const hooks = reglages.hooks as Record<string, unknown> & { PreToolUse?: Groupe[] }
  const garde = {
    type: 'command',
    command: `node "${hookEcriture.split('\\').join('/')}"`,
    onFailure: 'block'
  }
  const estShellEtEdition = (g: Groupe): boolean => {
    const noms = (g.matcher ?? '').split('|')
    return noms.includes('Bash') && noms.includes('Write')
  }
  return {
    ...reglages,
    hooks: {
      ...hooks,
      PreToolUse: (hooks.PreToolUse ?? []).map((g) =>
        estShellEtEdition(g) ? { ...g, hooks: [...(g.hooks ?? []), garde] } : g
      )
    }
  }
}

/** La garde d'écriture hors copie du dépôt, à côté de la garde npm. Absente → `undefined`. */
export function gardeEcritureDuDepot(
  modAutowin: string | undefined,
  existe: (chemin: string) => boolean = existsSync
): string | undefined {
  if (!modAutowin) return undefined
  const script = join(modAutowin, '..', '..', 'scripts', 'garde-ecriture-hors-copie.mjs')
  return existe(script) ? script : undefined
}

/**
 * La garde d'écriture qu'exécutera le hook d'UN lancement : une copie figée dans son dossier de
 * réglages, pour la même raison que la garde npm (`gardeNpmDuLancement`) — un script du dépôt en
 * erreur de syntaxe refuserait tous les outils de tous les agents en cours. Le script n'importe que
 * des modules `node:` : il se copie seul. Copie impossible → `undefined`, lancement sans elle.
 */
export async function gardeEcritureDuLancement(
  dossierReglages: string,
  modAutowin: string | undefined
): Promise<string | undefined> {
  const source = gardeEcritureDuDepot(modAutowin)
  if (!source) return undefined
  const copie = join(dossierReglages, 'garde-ecriture-hors-copie.mjs')
  try {
    await copyFileAsync(source, copie)
    return copie
  } catch {
    return undefined
  }
}

export function argumentsMcpNoeudSkill(
  opts: SendOptions,
  // Serveurs MCP déclarés par l'utilisateur dans Autowin : fusionnés ici, seul point
  // commun au chat et aux noeuds skill. `--strict-mcp-config` reste : rien n'est hérité du poste.
  serveursUtilisateur: readonly ServeurMcpUtilisateur[] = serveursMcpActifs()
): {
  /** `--strict-mcp-config`, ou rien s'il est retire pour cet appel. */
  strict: string[]
  /** `--mcp-config <config>`, ou rien. */
  mcp: string[]
  /** Les noms a FUSIONNER dans l'unique `--allowedTools` de la branche. */
  autorises: string[]
} {
  const noeud = opts.skillNodeTools
  // `--strict-mcp-config` est pose PARTOUT sauf pour un noeud skill dont l'heritage est demande.
  // C'est lui qui prive les huit phases du pipeline de tout serveur externe (verifie hors-modele :
  // sans `--mcp-config`, le CLI rend « outil absent »). Une étape de lot ne reçoit que le serveur
  // d'Autowin, sans ceux de l'utilisateur (`sansServeursUtilisateur`).
  const strict = noeud?.inheritMachineMcp === true ? [] : ['--strict-mcp-config']
  if (!noeud) return { strict, mcp: [], autorises: [] }
  const fusion = fusionnerServeursMcp(
    noeud.mcpConfig,
    noeud.sansServeursUtilisateur ? [] : serveursUtilisateur
  )
  return {
    strict,
    mcp: ['--mcp-config', fusion.config],
    autorises: [...noeud.allowedTools, ...fusion.autorises]
  }
}

/**
 * Ecrit la configuration MCP dans un FICHIER temporaire et rend son chemin.
 *
 * POURQUOI PAS DIRECTEMENT DANS L'ARGV. La configuration porte le jeton du serveur d'outils. Sous
 * Windows, la ligne de commande d'un process est lisible par tout process de la MEME session sans
 * elevation (`Get-CimInstance Win32_Process | Select CommandLine`) : le jeton etait donc offert a
 * n'importe quel logiciel deja present sur le poste pendant toute la duree de l'appel. Et l'argv est
 * lui-meme trace, donc le secret atterrissait aussi dans un fichier durable.
 *
 * `--mcp-config` accepte « JSON files or strings » (aide du CLI) : le fichier est donc la MEME
 * capacite, sans le canal de fuite. C'est aussi le motif que ce fichier applique deja pour les
 * settings et le prompt systeme — un secret transite par le disque borne, jamais par argv.
 *
 * Rend `undefined` si l'ecriture echoue : l'appelant retombe alors sur la chaine inline (capacite
 * preservee, fuite signalee) plutot que de perdre l'outillage du noeud.
 */
export function ecrireConfigMcp(
  config: string
): { chemin: string; nettoyer: () => Promise<void> } | undefined {
  try {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-os-mcp-'))
    const chemin = join(dossier, 'mcp.json')
    writeFileSync(chemin, config, 'utf8')
    return {
      chemin,
      nettoyer: () =>
        // Meme raison que pour les pieces jointes : jamais de suppression synchrone en fin d'appel.
        rmAsync(dossier, { recursive: true, force: true }).catch(() => {
          /* hygiene best-effort */
        })
    }
  } catch {
    return undefined
  }
}

/**
 * APRES SON EVENT `result`, LE CLI N'A PLUS RIEN A DIRE — combien de temps on attend qu'il sorte.
 *
 * Mesure, tour `b60bf535-44e5-47e8-b43a-e3260ddc74ef` (promptCalls ts
 * 2026-10-10T12:00:20.721Z, iteration 0) : rejet « claude CLI figé (aucune sortie) — tué par le
 * watchdog » apres 600 464 ms. Le journal `run-stdout/f7fbf3a2-…` finit pourtant par un `result`
 * `success` (0,95 USD, commande valide) ecrit 300 s pile avant le kill, sans `.exit.json` : le
 * processus n'est jamais sorti. La fin d'appel n'etait decidee que sur `close` ; la reponse complete
 * a ete jetee, l'appel compte « non chiffre », le travail refait de zero. Meme signature le meme jour
 * sur `44f0ca6a`, `3841b95d`. Ce que fait Autowin : la reponse est terminale des `result` ; passe ce
 * delai, on arrete le processus et on la rend. 30 s = 7x le maximum mesure (4,1 s sur 173 journaux,
 * mediane 0,9 s).
 *
 * POURQUOI LE CLI RESTE EN VIE APRES `result` — hypothese mesuree le 2026-10-10, pas une preuve : sur
 * les 6 journaux `run-stdout/` du poste qui ont un `result` mais aucun `.exit.json`, 4 ont plus de
 * `task_started` que de `task_notification` (une commande de fond encore ouverte). Le CLI attend
 * cette tache pour traiter sa notification (5 journaux sur 302 finissent par un 2e `result`
 * `origin.kind` = `task-notification`). La tuer ici a un effet DIFFERE : a la reprise suivante, le CLI
 * signale « Background shell command didn't finish before the previous session ended » et emet un
 * `result` a 0 tour AVANT la demande — : tue au tour f7d4bc2d-…, panne au tour 1d809770-…
 * (voir `resultatDeNotification`).
 */
/**
 * Ce `result` a-t-il ete produit par le CLI pour traiter une NOTIFICATION de tache de fond, et non
 * pour repondre a la demande ? Le CLI le dit lui-meme : `origin.kind` = `task-notification`
 * (absent des `result` ordinaires — mesure sur 302 journaux `run-stdout/` le 2026-10-10).
 */
export function resultatDeNotification(o: Record<string, unknown>): boolean {
  const origine = o['origin']
  return (
    typeof origine === 'object' &&
    origine !== null &&
    (origine as { kind?: unknown }).kind === 'task-notification'
  )
}

export function delaiFinApresResultatMs(env: NodeJS.ProcessEnv = process.env): number {
  const brut = Number(env.AUTOWIN_CLAUDE_FIN_APRES_RESULTAT_MS)
  return Number.isFinite(brut) && brut > 0 ? brut : 30_000
}

/**
 * Silence accepté d'un CLI qui garde une surveillance `Monitor` ouverte (lot 5). Le CLI la
 * clôt lui-même au plus tard à 10 min (schéma de l'outil : « Deadlines above 600000ms are capped ») :
 * passé cette minute de marge, c'est lui qui est figé, et le tour est rendu au lieu de rester ouvert.
 */
export function limiteSurveillanceMs(env: NodeJS.ProcessEnv = process.env): number {
  const brut = Number(env.AUTOWIN_CLAUDE_LIMITE_SURVEILLANCE_MS)
  return Number.isFinite(brut) && brut > 0 ? brut : 11 * 60_000
}

export class ClaudeCliAdapter implements ProviderAdapter {
  readonly id = 'claude'
  // B — Claude EST un exécuteur outillé (Claude Code). Quand `opts.execution` est fourni, on lance
  // le CLI avec les outils activés + un mode permission autonome, et on remonte l'executionEvidence.
  readonly supportsExecution = true
  /** Vrai : `send` pousse `--resume <id>` au CLI (voir plus bas). Le seul adaptateur dans ce cas. */
  readonly honoursSessionResume = true
  private readonly explicitBin: string | undefined

  constructor(opts: ClaudeAdapterOptions = {}) {
    this.explicitBin = opts.bin
  }

  /**
   * Resolu a CHAQUE lancement, jamais fige a la construction : l'adaptateur vit toute la session, et
   * un `claude.exe` absent a ce moment-la (mise a jour npm en cours au demarrage, 2026-09-25) figeait
   * le repli nu `claude` — que CreateProcess ne sait pas lancer — jusqu'au redemarrage de l'app.
   */
  private get bin(): string {
    return resolveClaudeBin(this.explicitBin)
  }

  /** L'auth vit dans le CLI (abonnement déjà loggé) — on vérifie qu'il répond. */
  async auth(): Promise<boolean> {
    return await new Promise((resolve) => {
      const p = spawn(this.bin, ['--version'], { shell: false, windowsHide: true })
      p.on('error', () => resolve(false))
      p.on('close', (code) => resolve(code === 0))
    })
  }

  describePrompt(messages: Message[], opts: SendOptions, model?: string): PromptEnvelope {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')
    return {
      provider: this.id,
      model: model ?? opts.model,
      transport: 'claude CLI · -p + --system-prompt[-file]',
      system: opts.system,
      systemBlocks: opts.systemBlocks,
      contextBlocks: opts.contextBlocks,
      messages: lastUser ? [lastUser] : [],
      options: {
        toolsDisabled: true,
        /**
         * LU depuis les options, plus annonce en dur.
         *
         * Ce champ valait `true` inconditionnellement — vrai tant que le drapeau etait pose sur tous
         * les appels. Il ne l'est plus : un noeud skill en heritage part SANS `--strict-mcp-config`.
         * Laisse en dur, ce champ aurait affirme le contraire de ce qui est envoye, et c'est la
         * regle que ce fichier s'impose ailleurs : une observabilite qui MENT sur ce qui a ete
         * envoye est pire qu'une absente.
         */
        strictMcpConfig: opts.skillNodeTools?.inheritMachineMcp !== true,
        /** Les outils du noeud skill, s'il y en a — sinon le champ est absent, pas `false`. */
        ...(opts.skillNodeTools
          ? {
              skillNodeTools: opts.skillNodeTools.allowedTools,
              /**
               * Le JETON NE SORT PAS D'ICI. La version precedente copiait `mcpConfig` entier dans
               * l'enveloppe — or `index.ts` persiste ces options dans la trace causale sur disque,
               * donc le jeton du serveur se retrouvait EN CLAIR dans un artefact durable (verifie).
               * On annonce que le canal MCP est actif, jamais son secret : le
               * champ utile a l'observabilite est « y a-t-il des outils, lesquels », pas la creance.
               */
              mcpActif: true,
              inheritMachineMcp: opts.skillNodeTools.inheritMachineMcp === true
            }
          : {}),
        resumed: Boolean(opts.resumeSessionId),
        fastModeRequested: Boolean(demandeFastClaude({ ...opts, model: model ?? opts.model })),
        effort: opts.reasoningEffort
      },
      limitation:
        'Exact à l’entrée du CLI Claude. Les ajouts dynamiques internes du CLI et la requête Anthropic finale ne sont pas exposés.'
    }
  }

  async *send(
    messages: Message[],
    opts: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    if (opts.signal?.aborted) throw abortFailure('claude CLI', opts.signal)
    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')
    const materialized = lastUserMessage?.attachments?.length
      ? materializeClaudeAttachments(lastUserMessage.attachments, undefined, filDeLAppel(opts))
      : undefined
    const lastUser = `${lastUserMessage?.content ?? ''}${materialized?.promptSuffix ?? ''}`
    const system = opts.system
    const systemInjected = typeof system === 'string' && system.length > 0

    const execution = opts.execution
    let mutationBefore: Awaited<ReturnType<typeof captureWorkspaceMutationSnapshot>> | undefined
    try {
      mutationBefore =
        execution?.causallyIsolated && execution.sandbox !== 'read-only'
          ? await captureWorkspaceMutationSnapshot(execution.cwd, execution.causalWatchPaths)
          : undefined
      if (opts.signal?.aborted) throw abortFailure('claude CLI', opts.signal)
    } catch (error) {
      // Une annulation peut arriver pendant la capture asynchrone du workspace, avant que le
      // process CLI (et donc son handler `close`) n'existe. Nettoyer ici les pièces jointes déjà
      // matérialisées évite de laisser un dossier temporaire à chaque tentative interrompue.
      await materialized?.cleanup()
      throw error
    }
    // Autowin = SOURCE UNIQUE : on lance le CLI « nu ». `--setting-sources ""` → aucun CLAUDE.md
    // utilisateur/projet, ni skills, ni hooks CC, ni MCP hérités → zéro doublon avec les consignes
    // qu'Autowin injecte (--system-prompt). L'enforcement vit alors dans le HookBus interne d'Autowin.
    // Le PROMPT n'est PLUS passé en argv (`-p <prompt>`) : une longue conversation dépassait la limite
    // de ligne de commande Windows (~32 ko) → `spawn ENAMETOOLONG`, tout le run cassait. Claude Code lit
    // le prompt sur STDIN quand `-p` n'a pas de valeur positionnelle → on l'y écrit (cf. child.stdin plus bas).
    /**
     * OUTILS D'UN NŒUD SKILL — posés sur le canal NATIF du CLI, et sur AUCUN autre appel.
     *
     * L'intention est LUE, jamais déduite (`opts.skillNodeTools`) : les huit phases du pipeline
     * passent par ce même `send()` avec un bloc `execution`, et doivent rester privées de tout outil
     * externe. Déduire l'intention depuis `execution` les outillerait toutes par accident.
     *
     * `--strict-mcp-config` reste posé PARTOUT AILLEURS — c'est lui qui garantit qu'une phase de
     * pipeline ne voit aucun serveur MCP (vérifié hors-modèle : sans `--mcp-config`, le CLI rend
     * « outil absent »). Il n'est retiré que pour un nœud skill dont l'héritage est demandé, et
     * seulement pour cet appel.
     */
    const argsMcp = argumentsMcpNoeudSkill(opts)
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      // Sans ce drapeau, le CLI n'emet le raisonnement qu'en BLOCS COMPLETS, dans l'evenement
      // `assistant` : le bloc « Reflexion » restait donc vide pendant toute la reflexion puis se
      // remplissait d'un coup, apres coup. Avec `--include-partial-messages`, les `thinking_delta`
      // arrivent au fil de l'eau et le bloc s'ecrit EN TEMPS REEL (comme kimi).
      '--include-partial-messages',
      /*
       * PENSEE EN CLAIR, sinon le bloc « Raisonnement » reste VIDE (constat utilisateur 2026-09-12).
       *
       * Mesure hors-modele du 2026-09-12 sur le CLI 2.1.269, modele opus-5 : sans ce drapeau le flux
       * porte `content_block_start {type:'thinking', thinking:''}`, UN `thinking_delta` vide puis un
       * `signature_delta` (l'enveloppe chiffree). Le texte n'est jamais transmis — il n'y avait donc
       * rien a « recuperer » cote rendu. Avec `--thinking-display summarized` : 14 `thinking_delta`
       * NON vides sur la meme question. Cause amont : depuis Opus 4.7 l'API met `thinking.display`
       * a `omitted` par defaut.
       * Source : https://github.com/anthropics/claude-code/issues/31326
       */
      '--thinking-display',
      'summarized',
      // Retiré UNIQUEMENT pour un nœud skill en héritage : voir `argumentsMcpNoeudSkill`.
      ...argsMcp.strict,
      '--setting-sources',
      '',
      // Les slash-commands et skills du CLI ne servent JAMAIS ici : Autowin pilote par prompt et
      // injecte lui-meme ses consignes de phase (blocs `skill:*` du system prompt). Mesure du
      // 2026-07-28 : le CLI en declarait 45 et 18 malgre `--setting-sources ''`, qui ne les couvre
      // pas. Elles etaient donc payees a chaque appel sans jamais etre utilisees.
      '--disable-slash-commands',
      // Les mods d'Autowin, et eux seuls (voir `argumentsModsAutowin`).
      ...argumentsModsAutowin()
    ]
    // Mod Autowin : redirection des apps graphiques vers le bureau caché et règles posées
    // dans la description des outils terminal. Chargé même avec `--setting-sources ""` (mesuré
    // 2026-10-02, CLI 2.1.287, `-p`).
    const modAutowin = dossierModAutowin([
      typeof __dirname === 'string' ? __dirname : undefined,
      process.env[AUTOWIN_WORKSPACE_ENV],
      process.cwd()
    ])
    if (modAutowin) args.push('--plugin-dir', modAutowin)
    // Mod écrit par le run lui-même, relu par ses étapes suivantes (voir `argumentsModDuRun`).
    args.push(...argumentsModDuRun(execution))
    let mcpConfigDir: { chemin: string; nettoyer: () => Promise<void> } | undefined
    if (argsMcp.mcp.length > 0) {
      /**
       * `--mcp-config` déclare le serveur, `--allowedTools` autorise l'USAGE : les deux, sinon
       * l'outil est annoncé et refusé à l'appel (ou l'inverse) sans que rien ne le signale.
       *
       * Les noms MCP ne vont PAS dans `--tools` : ce drapeau restreint les outils du jeu INTÉGRÉ,
       * et y mêler un nom `mcp__…` n'a pas de sens. Mesuré : `--mcp-config` + `--allowedTools`
       * suffisent, l'outil est appelé pour de vrai (témoin non devinable rendu par le CLI).
       */
      /**
       * Le jeton passe par un FICHIER, pas par argv (cf. `ecrireConfigMcp`). Si l'ecriture echoue on
       * garde la chaine inline : l'outillage du noeud vaut mieux que sa perte, et le repli est ICI,
       * visible, plutot que silencieux.
       */
      mcpConfigDir = ecrireConfigMcp(argsMcp.mcp[1]!)
      args.push('--mcp-config', mcpConfigDir?.chemin ?? argsMcp.mcp[1]!)
    }
    /**
     * Les noms MCP sont FUSIONNES dans l'unique `--allowedTools` de la branche, jamais pousses dans
     * un SECOND drapeau : deux occurrences du meme drapeau laissent le CLI arbitrer lequel gagne, et
     * si c'est la derniere, les outils MCP seraient DECLARES par `--mcp-config` puis refuses a
     * l'usage — precisement le defaut « annonce et inutilisable » que ce chantier corrige.
     */
    const outilsMcpAutorises = argsMcp.autorises
    /**
     * LE WEB EST UNE CAPACITÉ DE BASE, sur TOUS les chemins d'agent.
     *
     * Décision explicite de l'utilisateur (2026-08-13) : « je veux que les agents soient florissants,
     * expansifs, grandissants, libres ». Avant, aucune branche ne chargeait d'outil web — donc aucun
     * agent d'Autowin ne pouvait lire une page, même en le demandant. Un agent qui ne peut pas aller
     * voir un changelog, une documentation ou une note de version doit deviner : il inventait au lieu
     * de lire, ce qui est exactement le défaut que l'on cherche à supprimer.
     *
     * Ce n'est PAS un oubli à refermer. Si un futur lecteur veut retirer ces deux outils, la question à
     * poser est « qu'est-ce que l'utilisateur a demandé », et la réponse est : de les ouvrir.
     *
     * Ce que cela n'ouvre pas : ni écriture, ni shell. Le web ajoute la LECTURE du monde extérieur, il
     * ne change aucun autre périmètre.
     */
    const OUTILS_WEB = 'WebFetch,WebSearch'
    /**
     * `--allowedTools` veut des arguments SÉPARÉS, pas une chaîne à virgules.
     *
     * MESURÉ en A/B sur le CLI réel : avec `--allowedTools WebFetch,WebSearch`, une demande de
     * récupération de page PEND jusqu'au délai maximum (code 124) ; avec `--allowedTools WebFetch
     * WebSearch`, elle rend la bonne réponse en quelques secondes. `--tools`, lui, attend bien la
     * forme à virgules — c'est sa forme documentée.
     *
     * Sans cette distinction, le web serait DÉCLARÉ et inutilisable sur les chemins qui passaient la
     * même chaîne aux deux drapeaux : annoncé dans les arguments, jamais autorisé à l'usage.
     */
    const autorises = (liste: string): string[] => liste.split(',')
    // Cwd du spawn : celui de l'execution, ou le workspace en lecture seule pour un tour de chat.
    let readOnlyCwd: string | undefined
    if (execution) {
      // B — mode exécuteur : outils activés + permission autonome, dans le cwd borné. A (générique) :
      // read-only ⇒ pas d'écriture/Bash-mutation ; workspace-write/danger ⇒ édition + Bash.
      const write = execution.sandbox !== 'read-only'
      /**
       * LE SHELL EST UNE CAPACITE DE BASE DE TOUTE EXECUTION, l'ECRITURE non.
       *
       * Avant : `read-only` retirait Bash EN MEME TEMPS que Write/Edit. Les deux choses n'ont rien a
       * voir. « read-only » veut dire « ne modifie pas le depot » ; `npm test`, `git status`, `node
       * script.mjs` ne le modifient pas — ce sont des LECTURES qui rendent un code de sortie, c'est
       * a dire la seule preuve hors-modele que ce depot accepte.
       *
       * Mesure, tour `20f856a2-8dd5-4e78-b98b-f7c7319afd12` : la phase `judge` a rendu
       * « Bash is disabled for this session, in subagents as well as here », a ferme ses objections
       * « par lecture », et a ecrit dans le meme souffle « aucun test n'a ete lance ». Un juge sans
       * shell ne peut structurellement pas faire son metier : il note du texte.
       *
       * Demande utilisateur (saisie du 2026-09-02, ts 1788376585435) : « tu dois pouvoir faire ca
       * partout pour tout en toute circonstances ».
       *
       * Write, Edit, MultiEdit suivent `execution.sandbox` : depuis le 2026-09-04, `sandboxForPhase`
       * rend `danger-full-access` a TOUTES les phases (demande de l'utilisateur). La lecture seule de
       * scout, frame, terrain et d'une etape `judge` de la chaine n'est qu'un contrat de consigne
       * (phase-briefs.ts), aucun outil ne l'impose. Le juge du controle final, lui, part
       * en `read-only` (orchestrator-parcours-sequentiel.ts et -glouton.ts), comme une sous-tache
       * parallele d'un build qui ne modifie rien : sans Write/Edit. Le fond autonome
       * (`watchdog-read-only`) garde sa frontiere fermee : son contexte d'evenement n'est pas fiable.
       * fix-ok: ce commentaire disait le juge sans outil de lecture seule ; mesure : les
       * appels du juge final passent `'read-only'` (orchestrator.execution.test.ts le verrouille).
       */
      const tools =
        (write ? 'Read,Grep,Glob,Bash,Edit,Write,MultiEdit' : 'Read,Grep,Glob,Bash') +
        ',' +
        OUTILS_WEB
      // `--tools` EN PLUS de `--allowedTools` : mesure du 2026-07-28 sur les journaux reels — 34
      // outils etaient DECLARES alors que 3 seulement etaient autorises en read-only. La doc du CLI
      // les distingue : `--tools` = « the list of available tools from the built-in set » (restreint
      // ce qui est CHARGE, donc paye dans le contexte), `--allowedTools` = « tool names to allow »
      // (autorise l'usage). On passe la MEME liste aux deux : rien de fonctionnel ne change, seules
      // les definitions inutiles disparaissent du prompt.
      args.push(
        '--permission-mode',
        'bypassPermissions',
        '--add-dir',
        execution.cwd,
        '--tools',
        tools,
        '--allowedTools',
        ...autorises(tools),
        ...outilsMcpAutorises
      )
    } else if (opts.toolProfile === 'sans-outil') {
      // fix-ok: claude.sans-outil.test.ts rouge sur a41081d6 : un appel sans `execution` chargeait Bash, Write et Edit en bypassPermissions. Une relecture a froid ne doit voir que son prompt.
      args.push('--tools', '')
    } else if (opts.toolProfile === 'lecture-seule') {
      // Ouvrir ses pièces jointes, rien d'autre : la ligne compréhension doit voir la capture, et
      // elle partait avant avec Bash, Write et Edit en `bypassPermissions`. Ni dossier de travail
      // (`readOnlyCwd` reste vide), ni droits élargis : `Read` est seul chargé et seul autorisé.
      args.push(
        ...(materialized ? ['--add-dir', materialized.dir] : []),
        '--tools',
        'Read',
        '--allowedTools',
        'Read'
      )
    } else {
      /**
       * fix-ok: une piece jointe DESARMAIT le tour de chat (cause mesuree, 2026-09-17).
       *
       * Il existait ici une branche `else if (materialized)` qui, des qu'une piece jointe etait
       * materialisee, remplacait TOUTE la branche chat : outils reduits a `Read,WebFetch,WebSearch`
       * et — surtout — aucun `--add-dir`, donc `readOnlyCwd` restait `undefined` et le CLI repartait
       * dans le cwd du PROCESSUS Autowin. Or `agent-pilot` remonte les pieces jointes du fil ENTIER
       * depuis le 2026-08-27 : une seule image jointe au premier message desarmait donc TOUS les
       * tours suivants de la conversation.
       *
       * Mesure, turnId 5bd288bc-7617-4ab7-9810-3acfbed17c23 : argv
       * `--tools Read,WebFetch,WebSearch`, lectures parties de `D:\AutoWinOS` alors que la
       * conversation etait rangee sur `D:\ContosoV3Desktop`, et quatre demandes d'ecriture refusees
       * d'affilee (saisies ts 1789639857023, 1789639927623, 1789640030803, 1789640116782).
       *
       * Les pieces jointes n'ont plus besoin d'une branche a elles : elles vivent dans un dossier
       * temporaire, ouvert en lecture par un `--add-dir` supplementaire ci-dessous.
       */
      /**
       * TOUR DE CHAT : PLEINEMENT OUTILLE (lecture + shell + ecriture).
       *
       * DECISION UTILISATEUR du 2026-08-26 : « Tout ouvrir : Bash + Write + Edit ».
       * L'historique ci-dessous explique d'ou l'on vient ; il ne decrit plus la politique en vigueur.
       * Mesure qui a motive l'ouverture : une correction d'une ligne dans `home-decor-scene.ts` a
       * exige une orchestration complete, qui repond depuis un worktree ISOLE — donc a cote du depot
       * que l'utilisateur regarde — et plusieurs tours ont ete depenses a expliquer un refus.
       *
       * La frontiere de securite qui RESTE fermee est celle du fond autonome
       * (`watchdog-read-only`, juste en dessous) : son contexte d'evenement n'est pas fiable, aucun
       * humain ne le declenche. Le tour de chat, lui, est une demande DIRECTE de l'utilisateur.
       *
       * HISTORIQUE — lecture seule du workspace, au lieu d'etre AVEUGLE.
       *
       * Avant, le chat partait avec `--disallowedTools '*'` : l'agent ne pouvait rien lire, donc
       * toute question factuelle (« que fait ce fichier ? ») exigeait une ORCHESTRATION complete.
       * Mesure du 2026-07-28 : 38,68 $ pour un travail qu'une lecture de deux fichiers
       * aurait couvert. Le gate conversationnel livre le meme jour autorise la reponse directe —
       * encore faut-il que l'agent ait de quoi la fonder.
       *
       * STRICTEMENT lecture : ni Write/Edit, ni Bash (qui rouvrirait les effets de bord par `cat`,
       * `rm`, `git`…). `--tools` restreint ce qui est CHARGE, `--allowedTools` ce qui est AUTORISE :
       * les deux, sinon on paie 34 definitions pour 3 outils utiles.
       */
      // DOSSIER DU TOUR : la valeur PASSEE par le controleur prime sur la variable de process.
      // Celle-ci est globale et figee au demarrage ; deux tours paralleles ranges dans deux projets
      // differents doivent travailler chacun dans le sien.
      const readOnlyWorkspace = opts.workspaceCwd ?? process.env[AUTOWIN_WORKSPACE_ENV]
      if (readOnlyWorkspace && existsSync(readOnlyWorkspace)) {
        readOnlyCwd = readOnlyWorkspace
        if (opts.toolProfile === 'watchdog-read-only') {
          // Frontiere de securite du fond autonome : le contexte de l'evenement est non fiable.
          // Aucun Bash, meme prefixe, car le traitement des commandes chainees par Claude CLI n'est
          // pas etabli. Le prompt systeme n'est qu'une consigne ; cette liste est la capacite reelle.
          args.push(
            '--add-dir',
            readOnlyWorkspace,
            ...(materialized ? ['--add-dir', materialized.dir] : []),
            '--tools',
            'Read,Grep,Glob,' + OUTILS_WEB,
            '--allowedTools',
            'Read',
            'Grep',
            'Glob',
            'WebFetch',
            'WebSearch',
            ...outilsMcpAutorises
          )
        } else {
          args.push(
            // INTÉGRATION du 2026-08-27 (copie isolée run-f2f7fec8c587-1, 0734729) : `bypassPermissions`
            // sur le TOUR DE CHAT, assumé explicitement par l'utilisateur. Sans lui, Bash/Write/Edit
            // étaient DÉCLARÉS mais retombaient sur une demande d'autorisation — donc échouaient en
            // mode non interactif. La frontière qui reste fermée est `watchdog-read-only` ci-dessus.
            '--permission-mode',
            'bypassPermissions',
            '--add-dir',
            readOnlyWorkspace,
            ...dossierDesPiecesJointesDuTourDeChat(materialized, filDeLAppel(opts)),
            // ÉTAPES DU TOUR (2026-10-17) : la liste de tâches de claude.exe, relayée
            // dans le fil par `claude-etapes.ts`. Coût mesuré : +2 850 jetons de prompt par appel.
            '--tools',
            OUTILS_TOUR_DE_CHAT,
            '--allowedTools',
            'Read',
            'Grep',
            'Glob',
            'WebFetch',
            'WebSearch',
            // Bash, Write et Edit sont autorisés NUS depuis le 2026-08-26 : le périmètre par préfixe
            // ne bornait que le verbe, jamais ses options, et il forçait une orchestration pour la
            // moindre édition — orchestration qui répond depuis un worktree isolé, donc à côté.
            'Bash',
            'Write',
            'Edit',
            'MultiEdit',
            ...autorises(OUTILS_ETAPES),
            ...autorises(OUTILS_ARRIERE_PLAN),
            ...autorises(OUTIL_RECHERCHE_OUTILS),
            ...outilsMcpAutorises
          )
          // GROS CHANTIERS : `Workflow` s'ajoute à la liste du tour
          // quand l'utilisateur le demande : sa définition pèse 8 242 jetons par
          // appel (`claude-workflow.ts`). `OUTILS_TOUR_DE_CHAT` reste sans lui, pour que les tours
          // ordinaires et la question à côté gardent le même début de prompt, donc le même cache.
          // Une session qui l'a reçu le GARDE : le retirer ferait relire la conversation entière.
          if (workflowDuTour(lastUser, sessionAvecWorkflow(opts.resumeSessionId))) {
            args[args.lastIndexOf('--tools') + 1] += `,${OUTIL_WORKFLOW}`
            args.push(OUTIL_WORKFLOW) // Suite de `--allowedTools`, le dernier drapeau posé.
          }
        }
      } else {
        // Aucun workspace resolu : plus rien a LIRE sur le disque, mais ce n'est pas une raison de
        // rendre l'agent totalement aveugle. Il garde le web, donc il peut encore fonder une reponse
        // au lieu de la deviner. Avant, `--disallowedTools '*'` le laissait sans aucun moyen.
        // La MEME valeur aux deux drapeaux, comme dans les autres branches : `--tools` charge,
        // `--allowedTools` autorise, et une asymetrie entre les deux laisse un outil declare mais
        // refuse (ou l'inverse) sans que rien ne le signale.
        // Sans workspace, il reste le web — et les pieces jointes, qui vivent dans un dossier
        // temporaire a nous : `Read` n'est charge que si elles existent reellement.
        const outilsSansWorkspace = materialized ? 'Read,' + OUTILS_WEB : OUTILS_WEB
        args.push(
          ...(materialized ? ['--add-dir', materialized.dir] : []),
          '--tools',
          outilsSansWorkspace,
          '--allowedTools',
          ...autorises(outilsSansWorkspace),
          ...outilsMcpAutorises
        )
      }
    }
    /**
     * MEMOIRE AUTO du CLI — on la ramene au PROJET COURANT.
     *
     * Mesure du 2026-07-28 : `~/.claude/settings.json` de l'utilisateur porte
     * `autoMemoryDirectory: "~/.claude/projects/C--Code-Contoso/memory"` (552 Ko de fiches), chargee a
     * CHAQUE appel — la memoire d'un AUTRE projet que celui sur lequel Autowin travaille. Cout
     * mesure sur un appel minimal : 10 272 tokens contre 1 072 sans, soit ~9 200 tokens par appel.
     *
     * `--setting-sources ''` ne la couvre pas (ce n'est pas une source de reglages au sens du flag).
     * On passe donc un settings PROPRE a Autowin ou `autoMemoryDirectory` est vide, ce qui ramene le
     * CLI au dossier de memoire du projet COURANT (verifie empiriquement : la valeur vide reinitialise
     * au defaut, elle ne desactive pas). Deux consequences voulues : plus aucune fiche hors-sujet, et
     * si l'utilisateur cree une memoire POUR ce projet, elle sera bien prise en compte.
     *
     * Le fichier vit dans un dossier temporaire nettoye a la fermeture du process : on ne modifie
     * JAMAIS le settings.json de l'utilisateur, qui reste son kit.
     */
    let droit = demandeFastClaude(opts)
    let fastModeRequested = Boolean(droit)
    let retourStandard: (() => Promise<void>) | undefined
    let settingsDir: string | undefined
    let erreurReglagesFast: ProviderCallError | undefined
    /** Arrêt du guet de la copie à la demande de ce lancement (`armerCopieALaDemande`). */
    let arreterCopieALaDemande: () => void = () => undefined
    try {
      /*
       * ECRITURES ASYNCHRONES. Ce dossier est cree a CHAQUE appel Claude. En synchrone, la moindre
       * lenteur du disque figeait toute la fenetre : `gels.jsonl` 2026-10-11 14:12, 99 121 ms en
       * `writeFileSync …/garde-git-destructeur.mjs` (deja 1 831 ms le 2026-10-02), pendant qu'un
       * `pip install torch` saturait les disques. Garde : `claude.reglages-non-bloquants.test.ts`.
       */
      settingsDir = await mkdtempAsync(join(tmpdir(), 'autowin-os-settings-'))
      const settingsFile = join(settingsDir, 'settings.json')
      // GARDE EFFACEMENT DE TRAVAIL : un hook PreToolUse sur Bash refuse les commandes
      // qui detruisent l'arbre de travail entier (git reset --hard & co).
      // Le script vit dans le MEME dossier temporaire, nettoye avec lui.
      const hookGarde = join(settingsDir, 'garde-git-destructeur.mjs')
      await writeFileAsync(hookGarde, scriptDesGardesCourant(), 'utf8')
      // Tests non comptés : tours de chat seulement, voir `avecAvertissementDesTests`.
      let hookTests: string | undefined
      if (opts.conversationId?.trim()) {
        hookTests = join(settingsDir, 'tests-non-comptes.mjs')
        await writeFileAsync(hookTests, scriptHookTestsNonComptes(), 'utf8')
      }
      const reglages = reglagesCliAutowin(
        hookGarde,
        await gardeNpmDuLancement(settingsDir, modAutowin)
      )
      // Fichier neuf à chaque -p, y compris --resume. Sans activation explicite, le CLI reste
      // en Standard et les réglages personnels sont exclus par --setting-sources "".
      const standard = avecHooksTourDuProjet(
        avecSignalDeCause(
          avecGardeEcriture(
            avecAvertissementDesTests(reglages, hookTests),
            await gardeEcritureDuLancement(settingsDir, modAutowin)
          ),
          await signalDeCauseDuLancement(settingsDir, execution)
        ),
        execution?.cwd ?? readOnlyCwd
      )
      await writeFileAsync(
        settingsFile,
        JSON.stringify(fastModeRequested ? { ...standard, fastMode: true } : standard),
        'utf8'
      )
      if (fastModeRequested)
        retourStandard = () => writeFileAsync(settingsFile, JSON.stringify(standard), 'utf8')
      args.push('--settings', settingsFile)
      // RÉSERVATION DES FICHIERS : le fil qui écrit, lu par le hook à côté de son script.
      // Son propre filet : un échec ici ne doit pas retirer les autres gardes du lancement.
      const reservation = confReservationFichiers(opts, autowinAppDataRoot())
      if (reservation) {
        try {
          // `depuis` : début de CET appel. Le contrôle ne remet que les orientations déposées
          // depuis (`shared/orientations-en-cours.ts`) : une plus ancienne appartient à
          // un appel fini ou à une vie précédente de l'app, elle ne doit pas ressurgir.
          await writeFileAsync(
            join(settingsDir, 'reservation.json'),
            JSON.stringify({ ...reservation, depuis: Date.now() }),
            'utf8'
          )
        } catch {
          // Sans ce fichier, le hook ne réserve rien pour ce lancement : comportement d'avant.
        }
      }
      // LA COPIE DU FIL S'OUVRE À SA PREMIÈRE ÉCRITURE (`copies/copie-a-la-demande-app.ts`) : pour un
      // tour parti sans copie dans le dépôt partagé, la conf du contrôle et le guet de l'app.
      arreterCopieALaDemande = await armerCopieALaDemande({
        dossier: settingsDir,
        conversationId: opts.conversationId,
        cwd: execution?.cwd ?? readOnlyCwd
      })
    } catch (error) {
      // Le repli sans réglages reste possible en Standard. Fast exige ce fichier. Propager
      // l'échec via le nettoyage commun d'avant lancement, y compris pour les pièces jointes.
      if (fastModeRequested) {
        erreurReglagesFast = new ProviderCallError(
          `Réglages Fast de Claude indisponibles : ${error}`,
          {
            retryable: false
          }
        )
      }
      const dossierPartiel = settingsDir
      settingsDir = undefined
      await nettoyerTemporairesDeLAppel({ settingsDir: dossierPartiel })
    }
    // Les orphelins laisses par une fermeture ou un plantage anterieur partent AVANT qu'on en cree
    // de nouveaux. Borne a un seul passage par demarrage, cf. `balayerOrphelinsUneFois`.
    balayerOrphelinsUneFois()
    let systemPromptDir: string | undefined
    /** Fin de la sortie d'erreur du CLI, bornee : la cause d'un exit non nul est ecrite la. */
    let stderrTail = ''
    /**
     * ÉCHEC D'ÉCRITURE DU MESSAGE SUR L'ENTRÉE DU CLI (tuyau direct).
     *
     * Un CLI mort avant d'avoir lu son message fait émettre `write EOF` / `EPIPE` à son entrée. Sans
     * écoute, cette erreur sortait du processus principal, dont le gestionnaire de plantage arrête
     * TOUTES les orchestrations (`index.ts`, `abortAllOrchestrations`) — mesuré : 20 sur 20. Elle
     * n'est pas avalée : le CLI qui n'a pas lu son message sort en échec (`claude -p` sans entrée
     * rend 1), et ce message d'échec la nomme. Garde : `claude.tuyau-direct.test.ts`.
     */
    let erreurEntree: Error | undefined
    const spawnToken = randomUUID()
    let intentPose = false
    /**
     * ENVIRONNEMENT DU TOUR, calculé AVANT l'invocation pour que le relais Windows le reçoive.
     *
     * Le relais repartait de `process.env` entier, fusionné APRÈS `withClaudeAccountEnv` : un
     * `CLAUDE_CONFIG_DIR` hérité du processus écrasait le compte actif — le tour tournait sous une
     * autre identité et un autre quota (`claude.lancement.test.ts`).
     * `withClaudeAccountEnv` POSE le dossier du compte actif, ou le RETIRE pour le compte par défaut.
     */
    let envDuTour: NodeJS.ProcessEnv
    let journal: StdoutJournalHandle | undefined
    /** Vrai tant que le descripteur du journal est à nous : il ne se ferme qu'une fois. */
    let fdJournalOuvert = false
    /** Message écrit sur le disque pour le relais : à retirer si l'appel s'arrête avant le lancement. */
    let entreePreparee: string | undefined
    let invocation:
      | InvocationSurvivable
      | {
          bin: string
          args: string[]
          relay: boolean
          env: undefined
          inputPath: undefined
          completionPath: string
        }
    /**
     * MENAGE DES SORTIES PAR EXCEPTION *AVANT* LE LANCEMENT.
     *
     * Le CLI n'est lance qu'a la fin de ce bloc, et tout ce qui le precede peut lever : l'ecriture
     * du prompt systeme, la garde anti-ligne-de-commande-trop-longue, le journal survivable
     * indisponible, l'echec de `onJournal`, le Stop. Aucune de ces sorties ne passe par `close` ni
     * par `error` : sans ce bloc, les temporaires deja crees (reglages, prompt systeme, config MCP
     * qui porte un jeton) restaient dans %TEMP%.
     * Le prompt systeme s'ecrivait juste AVANT ce bloc, en synchrone : un echec a cet endroit
     * abandonnait tout ce qui precede.
     * Gardes : `claude.nettoyage-sur-exception-avant-spawn.test.ts`, `claude.prompt-systeme.test.ts`.
     */
    try {
      if (erreurReglagesFast) throw erreurReglagesFast
      if (systemInjected && system!.length > 4_000) {
        // Asynchrone, comme les reglages juste au-dessus : ce fichier s'ecrit a CHAQUE appel, et une
        // ecriture synchrone tient la fenetre pendant toute lenteur du disque (99 s mesurees sur le
        // dossier voisin, voir le bloc des reglages).
        systemPromptDir = await mkdtempAsync(join(tmpdir(), 'autowin-os-system-'))
        const systemPromptFile = join(systemPromptDir, 'system.md')
        await writeFileAsync(systemPromptFile, system!, 'utf8')
        args.push('--system-prompt-file', systemPromptFile)
      } else if (systemInjected) {
        args.push('--system-prompt', system!)
      }
      if (opts.resumeSessionId) {
        args.push('--resume', opts.resumeSessionId)
        // PROMPT SYSTEME FIGE A LA REPRISE. Par defaut (`--system-prompt-snapshot on`), le CLI
        // enregistre le prompt systeme au PREMIER tour et le renvoie tel quel a chaque `--resume`,
        // en ignorant le texte qu'on lui repasse. Mesure du 2026-09-22 (CLI 2.1.280) : premier tour
        // « reponds ANANAS », reprise avec « reponds MANGUE » -> ANANAS ; avec `off` -> MANGUE.
        // Une conversation commencee avant une retouche de la constitution ou du pilotage ne la
        // voyait donc jamais. Cout : le prompt Autowin est stable d'un tour a l'autre (
        // 1 prompt distinct sur 7 tours), donc le cache reste valide ; il ne se reconstruit qu'au
        // tour qui suit une vraie retouche — c'est exactement le but.
        if (systemInjected) args.push('--system-prompt-snapshot', 'off')
      }
      appendClaudeSelectionArgs(args, opts)

      // Un `claude update` en cours retire le binaire quelques secondes : on attend qu'il revienne.
      await attendreMiseAJourClaudeCli()
      envDuTour = environnementAgent(
        {
          // Le compte choisi pour le fil prime sur le compte actif de l'application.
          ...withClaudeAccountEnv(process.env, claudeCompteDuFil(filDeLAppel(opts))?.env),
          // Nœud skill outillé : un `brain_read` rend la note ENTIÈRE (voir envSortieMcpNoeudSkill).
          ...envSortieMcpNoeudSkill(argsMcp.mcp.length > 0, process.env),
          // Outil direct (chat ou nœud skill) : pas de coupure à 60 s (voir envDelaiOutilsMcp).
          ...envDelaiOutilsMcp(argsMcp.mcp.length > 0, process.env),
          // Aucun Electron lancé par l'agent n'ouvre sa boîte d'erreur chez l'utilisateur.
          ...envFiletElectronAgent(modAutowin, process.env),
          // Tour de chantier : le CLI ne le tue pas 10 min après son tour (voir `ENV_CHANTIER`).
          ...(args.includes(OUTIL_WORKFLOW) ? ENV_CHANTIER : {}),
          // Le fil du chat, pour qu'un bureau caché ouvert par un script (ui-capture) rejoigne son
          // onglet Bureaux cachés. Pas AUTOWIN_CONVERSATION_ID : le hook des agents y lit « étape de
          // run », et livrerait alors autrement les messages des autres fils.
          ...(opts.conversationId?.trim()
            ? { AUTOWIN_FIL_DU_CHAT: opts.conversationId.trim() }
            : {})
        },
        execution?.agentEnv
      )
      // Pendant les écritures ou la mise à jour, le compte du fil peut changer ou un autre
      // appel recevoir un refus. Contrôler en même temps que le choix effectif de l'environnement.
      if (retourStandard) {
        droit = demandeFastClaude(opts)
        if (!droit) {
          await retourStandard()
          fastModeRequested = false
        }
      }
      opts.observePrompt?.(
        claudeTransportEnvelope(messages, opts, materialized, args, fastModeRequested)
      )
      assertArgvWithinLimit('claude CLI', args) // anti-ENAMETOOLONG : le prompt passe par stdin
      execution?.onSpawnIntent?.(spawnToken, true)
      intentPose = true
      /**
       * Survie niveau 2 (opt-in `AUTOWIN_DETACHED_RUNS=1` + racine de journaux fournie) : le CLI est
       * spawné DÉTACHÉ et sa sortie va dans un FICHIER au lieu d'un pipe → il continue de produire même
       * si l'app se ferme, et tout est relisible au redémarrage. Sans le flag : pipe, comportement
       * historique strictement inchangé (rétrocompat).
       */
      const journalRoot = process.env.AUTOWIN_RUN_JOURNAL_ROOT
      // ACTIVÉ PAR DÉFAUT dès que l'app fournit une racine de journaux (les tests, qui n'en fournissent
      // pas, restent sur le pipe). Survie prouvée en réel : parent tué → l'enfant détaché continue
      // d'écrire dans le journal. Porte de sortie : AUTOWIN_DETACHED_RUNS=0 → pipe historique.
      if (process.env.AUTOWIN_DETACHED_RUNS !== '0' && journalRoot) {
        try {
          // Asynchrone : un `openSync` ici a figé la fenêtre 9,9 s (gels.jsonl 2026-10-11 14:15)
          // pendant que le disque saturait. Voir `openStdoutJournalAsync`.
          journal = await openStdoutJournalAsync(journalRoot, spawnToken)
          fdJournalOuvert = true
        } catch {
          journal = undefined // journal impossible → on retombe sur le pipe plutôt que d'échouer
        }
      }
      const onJournal = execution?.onJournal ?? opts.onJournal
      if (onJournal) {
        if (!journal) {
          throw new Error(
            'Journal survivable Claude indisponible — provider non lancé pour éviter un doublon'
          )
        }
        try {
          onJournal(spawnToken, journal.path)
        } catch (error) {
          try {
            fdJournalOuvert = false
            closeSync(journal.fd)
          } catch {
            /* déjà fermé */
          }
          await rmAsync(journal.path, { force: true }).catch(() => {})
          throw error
        }
      }
      invocation = journal
        ? // Asynchrone : l'écriture synchrone du `.stdin` a figé la fenêtre 1,7 s (gels.jsonl
          // 2026-10-11 14:13). Voir `backgroundSurvivalInvocationAsync`.
          await backgroundSurvivalInvocationAsync(
            // Le relais Windows ne cherche pas dans le PATH : jamais de nom nu (voir binaireClaudeLancable).
            await binaireClaudeLancable(this.bin, {
              designe: Boolean(this.explicitBin || process.env.CLAUDE_BIN)
            }),
            args,
            journalRoot!,
            journal.path,
            lastUser,
            undefined,
            undefined,
            // Le relais transmet CET environnement au CLI, jamais le `process.env` d'Autowin.
            envDuTour
          )
        : {
            bin: this.bin,
            args,
            relay: false,
            env: undefined,
            inputPath: undefined,
            completionPath: ''
          }
      entreePreparee = invocation.inputPath
      /**
       * STOP RELU JUSTE AVANT LE LANCEMENT (`claude.lancement.test.ts`).
       *
       * L'écoute du Stop n'est posée qu'après le lancement, et un signal DÉJÀ levé ne redéclenche
       * pas `abort`. Un Stop cliqué pendant la préparation (réglages, journal, binaire, jusqu'à 180 s
       * d'attente d'une mise à jour du CLI) était donc perdu : le CLI, outillé en écriture, faisait
       * son tour en entier, et l'appelant l'attendait jusqu'à son plafond de silence de 45 min.
       */
      if (opts.signal?.aborted) throw abortFailure('claude CLI', opts.signal)
    } catch (error) {
      arreterCopieALaDemande()
      if (journal && fdJournalOuvert) {
        fdJournalOuvert = false
        try {
          closeSync(journal.fd)
        } catch {
          /* déjà fermé */
        }
      }
      // Point de menage unique de ce chemin : idempotent, asynchrone (jamais de retour au
      // synchrone, qui figeait la fenetre 1,6 s), tolerant a un temporaire deja parti.
      await nettoyerTemporairesDeLAppel({
        systemPromptDir,
        settingsDir,
        inputPath: entreePreparee,
        journalPath: journal?.path
      })
      await mcpConfigDir?.nettoyer()
      await materialized?.cleanup()
      if (intentPose) execution?.onSpawnIntent?.(spawnToken, false)
      throw error
    }
    const rendreEveil = gardeEveil.prendre()
    const child = spawn(invocation.bin, invocation.args, {
      shell: false,
      windowsHide: true,
      cwd: execution?.cwd ?? readOnlyCwd,
      // Toujours un env EXPLICITE : sans lui le fils hérite du nôtre et peut ouvrir un pager, un
      // navigateur d'aide ou une invite d'identifiants. Voir NON_INTERACTIVE_ENV.
      // Relais Windows : son env est `envDuTour` + son propre drapeau de lancement, qu'il retire
      // avant de lancer le CLI. Il n'est donc plus fusionné par-dessus le compte actif.
      env: invocation.env ?? envDuTour,
      ...(journal
        ? {
            detached: true,
            stdio: invocation.relay
              ? ('ignore' as const)
              : (['pipe', journal.fd, journal.fd] as const)
          }
        : {})
    })
    // `unref` n'existe que sur un vrai ChildProcess (doubles de test / stubs peuvent l'omettre).
    if (journal && typeof child.unref === 'function') child.unref() // l'app peut mourir sans emporter le CLI
    /*
     * LE DETAIL DU CONTEXTE, MESURE EN PARALLELE DU TOUR (panneau « Contexte »).
     *
     * Memes arguments, meme dossier, meme environnement que le tour : la sonde voit le meme prompt
     * systeme, les memes outils et le meme serveur MCP. Lancee MAINTENANT et pas apres : le serveur
     * d'outils du chat ferme a la fin de l'appel, et la sonde (~1,1 s) a fini bien avant le tour.
     * Les temporaires qu'elle lit (prompt systeme, config MCP) ne partent qu'apres elle.
     */
    const sondeContexte: Promise<IssueSonde> | undefined = opts.claude?.mesurerContexte
      ? binaireClaudeLancable(this.bin, {
          designe: Boolean(this.explicitBin || process.env.CLAUDE_BIN)
        }).then(
          (bin) =>
            sonderContexte({
              bin,
              argsDuTour: args,
              cwd: execution?.cwd ?? readOnlyCwd,
              env: envDuTour,
              signal: opts.signal,
              delaiMs: 15_000
            }),
          (error: unknown): IssueSonde => ({ echec: (error as Error).message })
        )
      : undefined
    const childPid = child.pid
    if (childPid) {
      if (execution?.onSpawned) execution.onSpawned(spawnToken, childPid)
      else {
        execution?.onProcess?.(childPid, true)
        execution?.onSpawnIntent?.(spawnToken, false)
      }
    }
    let buffer = ''
    let text = ''
    // Texte de CHAQUE message assistant reel, avec sa position dans `text` : sert a retrouver la
    // derniere tentative quand le CLI abandonne sur un appel d'outil illisible (voir
    // `recupererCmdFermeeEnOutilNatif`).
    const textesMessages: MessageTexte[] = []
    // Texte d'un message que le CLI FABRIQUE (`<synthetic>`), retenu jusqu'au `result` : quand ce
    // `result` est en erreur, il porte le MÊME texte, qui devient l'erreur du tour. Diffusé tout de
    // suite, il s'affichait deux fois — comme réponse puis comme erreur.
    let texteSynthetiqueRetenu = ''
    const diffuserTexteSynthetique = (): void => {
      const retenu = texteSynthetiqueRetenu
      texteSynthetiqueRetenu = ''
      if (!retenu) return
      const separation = separationEntreBlocsTexte(text, retenu)
      text += separation + retenu
      queue.push({ delta: separation + retenu })
    }
    // Surcharge API : derniere tentative annoncee par le CLI + presence d'un event `result`. Les deux
    // servent a distinguer un tour REELLEMENT vide d'un tour mort sur retries epuises.
    let lastRetry: { attempt: number; maxRetries: number; status: string } | null = null
    let resultSeen = false
    const reasoningFragments: string[] = []
    // Vrai des qu'un `thinking_delta` partiel a ete recu : le bloc complet qui suit est alors un
    // DOUBLON du flux deja affiche, et ne doit etre ni re-pousse ni re-persiste.
    let partialThinkingSeen = false
    // Un seul avis de coupure par tour, même si le filtre coupe plusieurs réponses.
    let coupureParLeFiltreSignalee = false
    let resolvedModel: string | undefined
    let sessionId: string | undefined
    let usage: SendResult['usage']
    /*
     * OCCUPATION DE LA FENETRE — l'entree du DERNIER message assistant du flux, pas le cumul.
     *
     * L'evenement `result` du CLI porte l'usage AGREGE de tout le tour : le prefixe y est compte
     * autant de fois qu'il y a eu d'appels. Chaque message `assistant`, lui, porte l'usage de SON
     * appel. On garde donc le dernier vu : c'est exactement ce que le modele avait en fenetre au
     * moment de repondre.
     */
    let derniereEntree: number | undefined
    let derniereEntreeCache: number | undefined
    const executionEvidence: ExecutionEvidence[] = []
    const artifactCandidates: ProviderArtifactCandidate[] = []
    const inputImageFingerprints = new Set(
      (lastUserMessage?.attachments ?? [])
        .filter((attachment) => attachment.kind === 'image')
        .map((attachment) => base64Fingerprint(attachment.content))
    )
    const collectArtifacts = (content: unknown, tool?: string, sourcePath?: string): void => {
      // Capture d'un bureau caché ouverte par `Read` : le modèle la voit, l'onglet Bureaux cachés
      // montre le bureau en direct ; le fil ne la recopie pas.
      if (tool === 'Read' && estCaptureDeBureauCache(sourcePath)) return
      const nouveaux = claudeContentArtifacts(content, tool, sourcePath).filter(
        (artifact) =>
          !artifact.mimeType?.startsWith('image/') ||
          artifact.encoding !== 'base64' ||
          artifact.content === undefined ||
          !inputImageFingerprints.has(base64Fingerprint(artifact.content))
      )
      if (!nouveaux.length) return
      artifactCandidates.push(...nouveaux)
      /**
       * UNE IMAGE SE VOIT LA OU ELLE A ETE LUE, pas apres la conclusion du tour.
       *
       * Mesure du 2026-09-10 : les artefacts n'etaient rendus qu'avec le `SendResult`,
       * donc APRES tout le texte deja diffuse en direct — les captures et les fichiers lus par
       * `Read` s'empilaient sous le bloc de cloture (« ✅ Fait »), a l'envers de l'ordre reel du
       * raisonnement. Le canal existait deja (`StreamChunk.artifacts`) mais personne ne l'emettait.
       * On le pousse donc DES la lecture : l'ordre du fil redevient l'ordre des faits. Les memes
       * artefacts restent dans le resultat final (identifiant deterministe), le consommateur
       * dedoublonne dessus.
       */
      const streamed = normalizeProviderArtifacts(nouveaux, {
        provider: this.id,
        model: resolvedModel,
        workspaceRoot: execution?.cwd
      })
      if (!streamed.length) return
      queue.push({ delta: '', artifacts: streamed })
      wake()
    }
    /** Gros chantiers de cet appel (outil `Workflow` du CLI) : voir `claude-workflow.ts`. */
    const suiviChantiers = new SuiviDesChantiers()
    /** Taches de fond lancees et pas terminees (id -> commande lisible, vue arretee ?). Voir `task_started`. */
    const tachesDeFond = new Map<
      string,
      {
        commande: string
        arretee: boolean
        /** `task_type` du CLI : seul `local_bash` est une commande shell. */
        type: string
        /** Appel d'outil qui l'a lancee : la commande EXACTE y vit, jamais dans `description`. */
        toolUseId: string
        /** Lancee en ARRIERE-PLAN : son resultat n'atteint pas le modele si le tour finit avant. */
        enFond: boolean
        /** Jamais vue `task_started` ICI : lancee par un tour PRECEDENT, signalee a la reprise. */
        precedente?: boolean
      }
    >()
    /**
     * Appels `Bash` du tour (id -> commande exacte, demandee en arriere-plan ?).
     *
     * Mesure du 2026-10-09 (`run-stdout/790829d2-….stdout.jsonl` l.2287-2307) : `task_started` porte
     * `description` = la PHRASE du modele (« Run app settings test and workspace check in
     * background ») et `tool_use_id`. La commande executable n'existe QUE dans `input.command` de cet
     * appel. Relancer `description` executait `bash -c "Run app settings test…"`.
     */
    const appelsShell = new Map<string, { commande: string; enFond: boolean }>()
    /** Commandes shell coupees que l'appelant relancera (voir `SendOptions.claude.relancerTachesDeFond`). */
    const tachesDeFondARelancer: TacheDeFondARelancer[] = []
    const coupeBoucle = creerCoupeBoucle()
    const entreesOutils = new Map<string, unknown>()
    /** Le message du modèle qui a demandé chaque appel : des appels parallèles comptent un essai. */
    const messagesOutils = new Map<string, string>()
    /**
     * UNE SURVEILLANCE `Monitor` N'EST PAS UNE COMMANDE DE FOND (lot 5, 2026-10-31).
     *
     * Mesuré sur le CLI 2.1.314 : elle arrive en `task_type: local_bash`, `is_backgrounded: true`,
     * comme un Bash de fond ; seul l'appel d'outil la distingue. Mais après son `result` le CLI reste
     * en vie et rouvre un tour à CHAQUE ligne (une ligne 45 s plus tard a bien été lue). Elle tient
     * donc le processus ouvert, n'est jamais relancée, et n'est jamais annoncée perdue : à sa fin,
     * échéance comprise (`status: stopped`), le CLI prévient lui-même le modèle.
     */
    const appelsMonitor = new Set<string>()
    const surveillances = new Set<string>()
    /**
     * ARRÊTÉE PAR LE MODÈLE = FINIE (lot 5). `TaskStop` donne une `task_notification`
     * `stopped`, le MÊME mot que la coupure de fin de tour : seul l'appel distingue les deux, et sans
     * lui la commande repartait au tour suivant par `tachesDeFondARelancer`. L'appel échoué (« No task
     * found », `is_error`) n'arrête rien : la tâche reste suivie.
     */
    const appelsArret = new Map<string, string>()
    const arretsDemandes = new Set<string>()
    const pendingTools = new Map<
      string,
      {
        name: string
        command: string
        filePath: string
        /** Dossier et motif d'une recherche (Grep/Glob) : ce qu'elle a fouillé, pas un fichier touché. */
        searchPath: string
        pattern: string
        writtenLineFingerprints: string[]
        /** Heure de depart : la ligne de FIN d'action porte sa duree (frise C3 du bloc Actions). */
        startedAt: number
        /** Arguments ENTIERS de l'appel, tels que le detail du geste les montre (`statusDetail`). */
        envoye: string
      }
    >()
    const queue: StreamChunk[] = []
    let done = false
    let childClosed = false
    let arreterGuetSortie: (() => void) | undefined
    let errored: Error | null = null
    let resolveWait: (() => void) | null = null

    const wake = (): void => {
      resolveWait?.()
      resolveWait = null
    }
    // Le détail du contexte part à l'écran DÈS que la sonde répond (quelques secondes) : il ne
    // change plus jusqu'à la fin du tour, et l'attendre laissait celui du tour d'avant affiché.
    // Le résultat final le porte aussi, pour le fil qui ne regardait pas.
    void sondeContexte?.then((issue) => {
      if (done || !('contexte' in issue)) return
      queue.push({ delta: '', occupation: { contexte: issue.contexte } })
      wake()
    })

    // Anti-blocage : le pump ne dépend plus du seul event `close` (qui peut ne JAMAIS tirer sur un
    // zombie). Un watchdog inactivité + cap total FORCE le réglage du generator (done+errored+wake)
    // et tue le process en escalade SIGTERM→SIGKILL. L'abort utilisateur passe par le même chemin.
    const forceSettle = (err: Error): void => {
      if (!errored) errored = err
      arreterGuetSortie?.()
      arreterBattementDuChantier()
      done = true
      wake()
    }
    /** Le tour s'arrête sans que le CLI ait pu fermer ses chantiers : la carte doit le dire. */
    const fermerLesChantiers = (statut: 'echec' | 'arrete'): void => {
      for (const ligne of suiviChantiers.clore(statut, Date.now()))
        queue.push({ delta: '', status: ligne })
    }
    execution?.registerTermination?.((reason) => {
      fermerLesChantiers('arrete')
      killEscalate(child)
      forceSettle(new Error(reason))
    })
    // Un seul détecteur : le SILENCE. Le cap de durée totale a été supprimé le 2026-09-20 (voir
    // `watchdog.ts`) — il tuait des tours vivants, pas des tours figés.
    const watchdog = createStreamWatchdog({
      inactivityMs: SUBAGENT_INACTIVITY_MS,
      onTrip: () => {
        fermerLesChantiers('echec')
        killEscalate(child)
        forceSettle(new Error('claude CLI figé (aucune sortie) — tué par le watchdog'))
      }
    })
    /*
     * LE SILENCE D'UN CHANTIER N'EST PAS UN CLI FIGÉ.
     *
     * Mesuré sur le CLI 2.1.314 : pendant qu'un agent attend un outil, le flux se tait entièrement
     * (167 s sans une ligne sur un chantier de 176 s, aucun `tool_progress` ni `task_progress`). Deux
     * gardes le prendraient pour un tour mort : le détecteur ci-dessus à 5 min, et le veilleur du
     * tour à 20 min (`run-pilot-chat.ts`), qui ne voit que les événements du fil.
     *
     * Tant qu'un chantier est ouvert, on les réarme donc nous-mêmes, et le fil reçoit l'état courant.
     * Pas sans fin : au-delà de `silenceMaxChantierMs`, plus de battement, et le détecteur ordinaire
     * coupe un CLI réellement figé. Le CLI surveille lui-même ses agents figés, pas lui-même.
     */
    let dernierFluxMs = Date.now()
    let battementDuChantier: ReturnType<typeof setInterval> | undefined
    function arreterBattementDuChantier(): void {
      if (battementDuChantier) clearInterval(battementDuChantier)
      battementDuChantier = undefined
    }
    const tenirLeChantierEnVie = (): void => {
      // Un chantier qui s'ouvre après un `result` annule la coupure programmée par ce `result`.
      if (finApresResultat) clearTimeout(finApresResultat)
      finApresResultat = undefined
      if (battementDuChantier) return
      battementDuChantier = setInterval(
        () => {
          if (!suiviChantiers.ouvert() && surveillances.size === 0)
            return arreterBattementDuChantier()
          const silenceMs = Date.now() - dernierFluxMs
          // Même silence pour une surveillance qui attend sa ligne (lot 5), bornée plus
          // court : le CLI la clôt seul à 10 min. Au-delà, il est figé et la réponse est rendue.
          if (surveillances.size > 0 && silenceMs > limiteSurveillanceMs()) {
            surveillances.clear()
            queue.push({ delta: '', status: 'surveillance sans fin - arretee par Autowin' })
            if (resultSeen && !suiviChantiers.attendUnResultat()) armerFinApresResultat()
            wake()
            return
          }
          if (silenceMs > silenceMaxChantierMs()) return
          watchdog.beat()
          for (const ligne of suiviChantiers.battement(Date.now()))
            queue.push({ delta: '', status: ligne })
          wake()
        },
        Math.min(60_000, SUBAGENT_INACTIVITY_MS / 3)
      )
      battementDuChantier.unref?.()
    }
    const surStop = (): void => {
      fermerLesChantiers('arrete')
      killEscalate(child)
      forceSettle(abortFailure('claude CLI', opts.signal))
    }
    /*
     * ÉCOUTE RETIRÉE À LA FIN DU PROCESSUS : elle restait accrochée au signal pour
     * toujours, si bien qu'un Stop levé APRÈS le tour tuait encore ce fils terminé et retenait sa
     * fermeture en mémoire. Un Stop levé entre la vérification d'avant lancement et cette ligne
     * (rappel `onSpawned` d'un appelant) est rattrapé tout de suite : un signal déjà levé ne
     * redéclenche jamais `abort`.
     */
    opts.signal?.addEventListener('abort', surStop, { once: true })
    const retirerEcouteStop = (): void => opts.signal?.removeEventListener('abort', surStop)
    if (opts.signal?.aborted) surStop()
    // Voir `delaiFinApresResultatMs` : un CLI encore en vie apres son `result` est arrete et sa
    // reponse RENDUE (ou son erreur terminale levee), au lieu d'attendre le detecteur de silence.
    let finApresResultat: ReturnType<typeof setTimeout> | undefined
    const armerFinApresResultat = (): void => {
      if (finApresResultat || childClosed) return
      finApresResultat = setTimeout(() => {
        if (childClosed || done) return
        watchdog.dispose()
        killEscalate(child)
        arreterGuetSortie?.()
        done = true
        wake()
      }, delaiFinApresResultatMs())
      finApresResultat.unref?.()
    }

    /*
     * Le resume d'une commande de fond. Toutes commencent par `cd "$(pwd)" && `, qui n'apprend rien
     * et mange la place : ce prefixe-la saute. La commande, elle, est rendue ENTIERE — demande
     * explicite de l'utilisateur du 2026-09-01 : « met pas de nb max de caracteres par ligne, jveux
     * tout voir ». Une troncature cachait justement le verbe utile des commandes longues.
     */
    const resumerCommandeDeFond = (brut: string): string => {
      const sansCd = brut.replace(/^cd\s+"?\$\(pwd\)"?\s*&&\s*/i, '').trim()
      // Meme raison : une commande sur plusieurs lignes est rendue ENTIERE, pas reduite a sa
      // premiere ligne. L'affichage la replie (`white-space: pre-wrap`), il ne la coupe pas.
      return sansCd
    }

    /*
     * ÉTAPES DU TOUR (claude-etapes.ts) : la liste vit par session dans le dossier du COMPTE du
     * tour. La session est celle qu'annonce l'événement `init` (une branche peut en ouvrir une
     * neuve), sinon celle qu'on reprend.
     */
    let sessionDesEtapes = opts.resumeSessionId
    const configDesEtapes = withClaudeAccountEnv(
      process.env,
      claudeCompteDuFil(filDeLAppel(opts))?.env
    )
    const suiviEtapes = new SuiviDesEtapes(() =>
      sessionDesEtapes ? etapesSurDisque(dossierDesEtapes(sessionDesEtapes, configDesEtapes)) : []
    )

    /** Vrai pendant le traitement du `result` qui clôt un chantier (voir plus bas). */
    let resultatDeChantier = false
    /** Un `result` vient de clore un tour du CLI : le texte suivant commence un autre message. */
    let tourDuCliClos = false
    const chantiersSignales = new Set<string>()
    const handleEvent = (o: Record<string, unknown>): void => {
      const t = o['type']
      // https://code.claude.com/docs/en/agent-sdk/typescript#sdksystemmessage
      // Le motif peut n'être émis qu'à l'initialisation. « pending » attend encore le contrôle.
      if (droit && t === 'system' && o.subtype === 'init' && o.fast_mode_state === 'off')
        signalerRefusClaude(droit, opts, o)
      if (t === 'system' && o['subtype'] === 'init' && typeof o['session_id'] === 'string') {
        sessionDesEtapes = o['session_id'] as string
        // La session garde `Workflow` aux tours suivants (`workflowDuTour`, claude-workflow.ts).
        if (args.includes(OUTIL_WORKFLOW)) retenirSessionAvecWorkflow(sessionDesEtapes)
      }
      // GROS CHANTIER : relayé au fil par les mêmes lignes de statut que les étapes du tour. Sa tâche
      // et celles de ses agents ne passent pas par le suivi des tâches de fond plus bas, qui les
      // annoncerait perdues à la fin du tour.
      const chantier = suiviChantiers.recevoir(o, Date.now())
      for (const ligne of chantier.lignes) queue.push({ delta: '', status: ligne })
      if (suiviChantiers.ouvert()) tenirLeChantierEnVie()
      if (chantier.absorbe) return
      if (t === 'system' && o['subtype'] === 'api_retry') {
        // Surcharge API (529) : le CLI retente en backoff exponentiel jusqu'a 10 fois, soit 2-3 min
        // pendant lesquelles il n'emet RIEN d'autre. Sans ce relais, l'UI reste sur un spinner muet
        // et l'utilisateur conclut a un agent fige (constate le 2026-08-05 dans run-stdout/).
        const attempt = Number(o['attempt'] ?? 0)
        const maxRetries = Number(o['max_retries'] ?? 0)
        const delayMs = Number(o['retry_delay_ms'] ?? 0)
        const status = o['error_status'] ? ` ${String(o['error_status'])}` : ''
        lastRetry = { attempt, maxRetries, status: String(o['error_status'] ?? o['error'] ?? '') }
        const note =
          `API${status} ${String(o['error'] ?? 'indisponible')} — nouvelle tentative ` +
          `${attempt}/${maxRetries}${delayMs ? ` dans ${(delayMs / 1000).toFixed(1)}s` : ''}`
        // Relayee en DIRECT seulement : une surcharge API n'est pas du raisonnement, et la persister
        // dans `thinking` faisait afficher « Raisonnement : API 529 overloaded » apres coup (mesure le
        // 2026-08-21 : sur 155 etapes reelles, l'UNIQUE champ non vide ne contenait que ce bruit).
        queue.push({ delta: '', status: note })
        return
      }
      if (t === 'tool_progress') {
        // Un outil long (suite de tests, build) n'emet RIEN pendant des minutes : le CLI comble ce
        // silence par un battement toutes les 30 s. Sans ce relais, la carte du fil restait sur
        // « 1 action en cours » et l'utilisateur concluait a un blocage (vecu le 2026-08-22 sur
        // run-f173a3f73600-1 : `npx vitest run`, 15 min, flux VIVANT mais invisible).
        // Relaye en DIRECT seulement, jamais persiste : un battement n'est pas du raisonnement.
        const elapsed = Number(o['elapsed_time_seconds'])
        if (!Number.isFinite(elapsed) || elapsed <= 0) return
        const outil =
          typeof o['tool_name'] === 'string' && o['tool_name'] ? o['tool_name'] : 'outil'
        /*
         * NOMMER CE QUI TOURNE — « Bash en cours - 9 min » ne dit RIEN de ce que la machine fait.
         * Mesure du 2026-09-04 : 9 minutes de battements nus sur un `vitest run` de six
         * suites, l'utilisateur ne pouvait pas savoir si c'etait une suite de tests ou une boucle
         * folle. La commande EXISTE deja cote Autowin — elle a ete captee au `tool_use` dans
         * `pendingTools` — elle n'etait simplement jamais relue ici.
         */
        const idProgress = typeof o['tool_use_id'] === 'string' ? o['tool_use_id'] : ''
        let cibleBattement = idProgress ? (pendingTools.get(idProgress)?.command ?? '') : ''
        if (!cibleBattement) {
          // Le CLI n'attache pas toujours l'id : on retombe sur le DERNIER appel encore ouvert qui
          // porte ce nom d'outil — c'est celui dont on attend le resultat.
          for (const call of pendingTools.values()) {
            if (call.name === outil && call.command) cibleBattement = call.command
          }
        }
        const cibleLisible = resumerCommandeDeFond(cibleBattement)
        /*
         * UN BANC D'ARENE LANCE SES N BRAS DANS UNE SEULE COMMANDE (`lance.sh` : une sous-shell par
         * bras, puis `wait`). Sans cette relecture, le battement repete « Bash en cours - 2 min »
         * pendant tout le banc et l'utilisateur ne sait pas OU il en est (2026-09-08 :
         * « ca fait 10 mins que le bloc reflexion est vide »). L'avancement existe deja sur disque.
         */
        const avancement = cibleBattement ? avancementDepuisCommande(cibleBattement) : null
        const detail = [cibleLisible, avancement].filter(Boolean).join(' - ')
        queue.push({
          delta: '',
          status: detail
            ? `${outil} en cours - ${dureeLisible(elapsed)} - ${detail}`
            : `${outil} en cours - ${dureeLisible(elapsed)}`,
          statusTarget: cibleLisible || undefined
        })
        return
      }
      if (
        t === 'system' &&
        (o['subtype'] === 'task_started' || o['subtype'] === 'task_notification')
      ) {
        /*
         * UNE TACHE DE FOND EST MUETTE — meme defaut que le battement d'outil juste au-dessus, un cran
         * plus loin. Quand le sous-agent lance sa commande EN ARRIERE-PLAN, le CLI n'emet AUCUN
         * `tool_progress` : seulement `task_started`, puis `task_notification` a la toute fin.
         *
         * Mesure du 2026-08-22, run signale par l'utilisateur (« ca reste bloque visuellement sur cette
         * etape pendant tres longtemps ») : la queue du journal ne contenait que `thinking_tokens`,
         * `task_started` et `task_notification`, zero `tool_progress`. Le flux etait VIVANT — +17 Ko en
         * 40 s, mesure directe — et la carte figee. La commande etait `vitest run` sur toute la suite,
         * ~9 min ce jour-la. Aucun des deux evenements n'etait lu nulle part dans le depot.
         *
         * Relaye en DIRECT seulement, jamais persiste : un battement n'est pas du raisonnement.
         */
        const demarre = o['subtype'] === 'task_started'
        const brut = String((demarre ? o['description'] : o['summary']) ?? '').trim()
        const commande = resumerCommandeDeFond(brut)
        // fix-ok: un fil turnId 6dbf5a57-e142-46ca-bdf7-2ba66fc76dc9 — le CLI -p ARRETE les taches de fond a la fin du tour
        // (`task_notification` status `stopped`, 263 ms avant `done`) ; le modele avait promis leur
        // resultat. On garde les taches ouvertes/arretees pour le dire dans la reponse au `result`.
        const idTache = String(o['task_id'] ?? commande ?? '')
        /*
         * RELANCEE PAR AUTOWIN = PAS PERDUE. fix-ok: tours dcb537d2-ed5a-4646-806d-880ef76df295
         * → bdfe38d3-5ba5-4693-bad2-f70b39bc845e — le CLI repris signalait `bmaye5d39` « stopped »
         * (journal 354008f8 l.1) alors qu'Autowin la faisait tourner (lot 6cb0f6b4) : l'avis disait
         * « son résultat est perdu » et le modele a relance un doublon. C'est la copie du CLI qui
         * s'est arretee ; celle d'Autowin rend son resultat par un tour de reprise.
         */
        if (!demarre && !tachesDeFond.has(idTache) && tacheRelanceeParAutowin(idTache)) {
          queue.push({
            delta: '',
            status: `tache de fond d'un tour precedent - suivie par Autowin, resultat a venir dans le fil`
          })
          return
        }
        // `tool_use_id` est sur les DEUX événements (mesuré, CLI 2.1.314).
        const surveillance = appelsMonitor.has(String(o['tool_use_id'] ?? ''))
        if (surveillance) {
          if (demarre) {
            surveillances.add(idTache)
            tenirLeChantierEnVie()
          } else surveillances.delete(idTache)
        } else if (demarre) {
          const toolUseId = String(o['tool_use_id'] ?? '')
          tachesDeFond.set(idTache, {
            // `description` sert a l'AFFICHAGE seulement : c'est une phrase, meme pour `local_bash`.
            commande: commande || 'commande sans description',
            arretee: false,
            type: String(o['task_type'] ?? ''),
            toolUseId,
            // Le CLI le dit (`is_backgrounded`) ; a defaut, l'appel `Bash` le demandait.
            enFond:
              o['is_backgrounded'] === true ||
              (o['is_backgrounded'] === undefined && appelsShell.get(toolUseId)?.enFond === true)
          })
        } else {
          const st = String(o['status'] ?? '').toLowerCase()
          if (st === 'completed' || st === 'failed' || arretsDemandes.has(idTache))
            tachesDeFond.delete(idTache)
          else {
            const connue = tachesDeFond.get(idTache)
            tachesDeFond.set(idTache, {
              commande: commande || connue?.commande || 'commande sans description',
              arretee: true,
              type: connue?.type ?? '',
              toolUseId: connue?.toolUseId ?? '',
              enFond: connue?.enFond ?? false,
              // Inconnue de ce processus : le CLI repris signale une tache du tour d'AVANT
              // (`bd74t04oh` lancee au tour f7d4bc2d-…, signalee au tour 1d809770-…).
              ...(connue ? {} : { precedente: true })
            })
          }
        }
        if (demarre) {
          queue.push({
            delta: '',
            status: commande ? `tache de fond en cours - ${commande}` : 'tache de fond en cours'
          })
          return
        }
        const statut = String(o['status'] ?? '').toLowerCase()
        // On NOMME l'echec au lieu de rendre le meme libelle qu'une reussite : une tache de fond qui
        // rate en silence est exactement ce que ce relais existe pour supprimer. Un arrêt VOULU
        // (`TaskStop`, échéance d'une surveillance) n'en est pas un : `stopped` s'y lirait en rouge.
        const arretVoulu = statut === 'stopped' && (surveillance || arretsDemandes.has(idTache))
        const issue =
          statut === 'completed' || arretVoulu
            ? 'terminee'
            : statut === 'failed'
              ? 'en echec'
              : statut || 'terminee'
        queue.push({
          delta: '',
          status: commande ? `tache de fond ${issue} - ${commande}` : `tache de fond ${issue}`
        })
        return
      }
      if (t === 'stream_event') {
        // Raisonnement INCREMENTAL : la seule source temps reel. `text_delta` ne nourrit jamais la
        // reponse ici — elle reste prise sur l'evenement `assistant`, sans quoi elle serait comptee
        // deux fois ; sur demande (`texteEnDirect`), il part seulement en apercu, plus bas.
        const ev = o['event'] as
          | {
              type?: string
              delta?: {
                type?: string
                thinking?: string
                text?: string
                stop_reason?: string
                stop_details?: { category?: unknown; explanation?: unknown }
              }
            }
          | undefined
        const delta = ev?.delta
        /*
         * REPONSE COUPEE PAR LE FILTRE DE SECURITE DU FOURNISSEUR = AVIS VISIBLE.
         * fix-ok: cause mesuree — `message_delta` porte `stop_reason: "refusal"` (aeaf1921 l.637) et le relais l'ignorait.
         * Tours bdcc5891-038a-4f8f-95d7-e2877328d0bb et a1ddde24-e8a1-4487-9604-44daeff499cd — l'API
         * a rendu `stop_reason: "refusal"` (categorie `cyber`, journaux run-stdout f433315a-… l.1551
         * et aeaf1921-… l.637) ; le CLI renvoie alors au modele un message synthetique et le laisse
         * reprendre. Autowin ne lisait pas ce signal : l'utilisateur a vu l'agent s'arreter puis
         * refuser sans savoir pourquoi, et le modele lui a donne d'autres raisons (« je ne peux pas
         * depuis ce PC », puis la morale) que la vraie. On ne relance rien et on ne contourne rien :
         * on DIT ce qui s'est passe, une fois, a l'endroit de la coupure.
         *
         * ET ON LE GARDE EN DONNEE (2e passe). L'avis n'etait qu'un texte : le journal du
         * tour, que lisent la retrospective et le kaizen, n'en gardait aucune trace, et le diagnostic
         * a du fouiller `run-stdout/` pour retrouver la coupure. `coupureFiltre` porte la categorie
         * et l'explication du fournisseur, jointe a CHAQUE coupure meme quand l'avis n'est pas repete.
         * fix-ok: cause mesuree — le journal du tour a1ddde24 ne contient aucun evenement de coupure, seulement reasoning-step/provider-status.
         */
        if (ev?.type === 'message_delta' && delta?.stop_reason === 'refusal') {
          const categorieDuFournisseur =
            typeof delta.stop_details?.category === 'string'
              ? delta.stop_details.category.trim()
              : ''
          const explicationDuFournisseur =
            typeof delta.stop_details?.explanation === 'string'
              ? delta.stop_details.explanation.trim().slice(0, 500)
              : ''
          const coupureFiltre = {
            ...(categorieDuFournisseur ? { categorie: categorieDuFournisseur } : {}),
            ...(explicationDuFournisseur ? { explication: explicationDuFournisseur } : {})
          }
          if (coupureParLeFiltreSignalee) {
            queue.push({ delta: '', coupureFiltre })
            return
          }
          coupureParLeFiltreSignalee = true
          const categorie = categorieDuFournisseur ? ` (catégorie : ${categorieDuFournisseur})` : ''
          const avis =
            `⚠️ Le filtre de sécurité d'Anthropic (le fournisseur du modèle IA) a coupé une partie de cette réponse${categorie}. ` +
            "Ce n'est ni un choix d'Autowin ni une panne : la partie coupée n'est pas affichée, et les actions qu'elle allait lancer n'ont pas été exécutées."
          const separation = text && !/\n[ \t]*$/u.test(text) ? '\n\n' : ''
          text += separation + avis
          queue.push({ delta: separation + avis, coupureFiltre })
          return
        }
        if (
          ev?.type === 'content_block_delta' &&
          delta?.type === 'thinking_delta' &&
          delta.thinking
        ) {
          partialThinkingSeen = true
          reasoningFragments.push(delta.thinking)
          queue.push({ delta: '', reasoning: delta.thinking })
        }
        // Une page affichee pendant qu'elle s'ecrit (fil en page React) : chaque morceau du
        // texte, en apercu seulement. La reponse, elle, arrive toujours par l'evenement `assistant`.
        if (
          opts.texteEnDirect &&
          ev?.type === 'content_block_delta' &&
          delta?.type === 'text_delta' &&
          delta.text
        ) {
          queue.push({ delta: '', apercu: delta.text })
        }
        return
      }
      // fix-ok: tour 1d809770-55bc-42b8-896d-ffab2d2270b0 — un `result` de notification emis AVANT la demande etait pris pour sa fin
      if (t === 'result' && !resultSeen && resultatDeNotification(o)) {
        /*
         * CE `result` NE REPOND PAS A LA DEMANDE. A la reprise d'une session (`--resume`) dont une
         * commande de fond avait ete coupee, le CLI traite d'abord cette notification et emet un
         * `result` a 0 tour (`origin.kind` = `task-notification`), PUIS seulement il joue notre
         * demande. Journal `run-stdout/c4cf11ed-…` l.1-3, : pris pour la fin du tour, il
         * armait la coupure de 30 s — CLI tue en plein travail, tour affiche « termine » a 0 token,
         * et son cumul (0,3023 USD, celui du 1er tour) facture au tour. On l'ignore en entier :
         * ni fin, ni texte, ni cout, ni avis. Les `result` de notification APRES la reponse (5 sur
         * 302 journaux mesures le 2026-10-10) arrivent quand `resultSeen` est deja vrai : inchanges.
         *
         * SAUF son cumul, qui n'est pas le cout de ce tour mais son POINT DE DEPART : le CLI repart
         * du cumul qu'il avait enregistre, parfois PLUS BAS que celui deja compte (CLI coupe avant
         * d'avoir enregistre son dernier tour). Sans ce point de depart, le `result` du vrai tour
         * etait compare au cumul deja compte : un fil le 17/10, 19,22 USD factures pour un tour
         * a 0,96 (journal run-stdout/52247101-… l.3 et l.743). On le pose comme reference, sans
         * rien facturer.
         */
        if (typeof o['total_cost_usd'] === 'number') {
          coutDuTourDepuisCumul(
            typeof o['session_id'] === 'string' ? (o['session_id'] as string) : sessionId,
            o['total_cost_usd'] as number
          )
        }
        return
      }
      if (t === 'result') {
        resultSeen = true
        tourDuCliClos = true
        // Ce que le CLI vient de facturer, modèle par modèle : ce prix tarifera les appels coupés
        // avant la grille recopiée à la main (`activity/cli-usage-recovery.ts`).
        // Même sans confirmation de vitesse, ne jamais apprendre le prix d'une demande Fast.
        // Après --resume, modelUsage seul peut mêler les vitesses de plusieurs tours.
        const vitesse = (o.usage as { speed?: unknown } | undefined)?.speed
        if (droit) signalerRefusClaude(droit, opts, o)
        if (
          !fastModeRequested &&
          (vitesse === undefined || vitesse === 'standard') &&
          (o.fast_mode_state === undefined || o.fast_mode_state === 'off')
        ) {
          enregistrerTarifsCli(opts.resumeSessionId ? { ...o, modelUsage: undefined } : o)
        }
        resultatDeChantier = suiviChantiers.resultatRecu(o)
        // Le premier `result` d'un chantier ne clôt rien. Mesuré : il arrive après la fin du chantier
        // (182,8 s sur 182,8), parfois 2,9 s avant le second, et ce qui les sépare peut durer si
        // le modèle travaille encore. La coupure ne s'arme donc qu'au dernier. Même règle pour une
        // surveillance ouverte : la couper à 30 s perdrait toute ligne plus tardive (lot 5).
        if (!suiviChantiers.attendUnResultat() && surveillances.size === 0) armerFinApresResultat()
      }
      if (t === 'assistant') {
        const msg = o['message'] as
          | {
              id?: string
              model?: string
              content?: Array<{
                type: string
                text?: string
                thinking?: string
                id?: string
                name?: string
                input?: Record<string, unknown>
                source?: { type?: string; media_type?: string; data?: string }
                file?: { name?: string; media_type?: string; data?: string }
              }>
            }
          | undefined
        // modèle RÉEL rapporté par Claude. `<synthetic>` est le message que le CLI FABRIQUE lui-même
        // (texte d'erreur, 0 token) : l'adopter effaçait le vrai modèle, appel du tour
        // 3e00e0a5-5602-46e9-adb3-0d9c7a162b21, resolvedModel « <synthetic> » pour 0,37 USD facturés.
        if (msg?.model && msg.model !== '<synthetic>') resolvedModel = msg.model
        const usageAppel = normalizeClaudeUsage((msg as { usage?: unknown } | undefined)?.usage)
        if (usageAppel) {
          // Un appel répond en plusieurs messages (un par bloc), tous avec le même usage : seul un
          // appel NOUVEAU part à l'écran.
          const nouvelAppel = usageAppel.inputTokens !== derniereEntree
          derniereEntree = usageAppel.inputTokens
          derniereEntreeCache = usageAppel.cacheReadTokens
          if (nouvelAppel && derniereEntree > 0) {
            queue.push({
              delta: '',
              occupation: {
                derniereEntree,
                ...(derniereEntreeCache === undefined ? {} : { derniereEntreeCache }),
                ...(resolvedModel ? { model: resolvedModel } : {})
              }
            })
          }
        }
        collectArtifacts(msg?.content)
        for (const part of msg?.content ?? []) {
          if (part.type === 'text' && part.text && msg?.model === '<synthetic>') {
            texteSynthetiqueRetenu += (texteSynthetiqueRetenu ? '\n\n' : '') + part.text
          } else if (part.type === 'text' && part.text) {
            /*
             * SÉPARATION DES BLOCS RECOLLÉS — voir `shared/collage-blocs-texte.ts` pour la mesure.
             * Sans elle, un bloc qui finit par une phrase et un bloc suivant qui OUVRE une fence
             * donnaient « …branchée.```html-render » : plus une ouverture de bloc pour CommonMark,
             * donc du HTML brut dans le fil (signalé par l'utilisateur, 2026-09-03).
             * Le MÊME séparateur part dans `text` (le brut relu en aval) et dans le delta diffusé :
             * une divergence entre les deux rejouerait le collage sur l'un des deux chemins.
             */
            // Une surveillance rouvre un tour à chaque événement : la règle étroite ci-dessus les
            // soudait (mesuré, « ATTENTERECU TARD-LIGNE », lot 5).
            const separation =
              tourDuCliClos && text && !text.endsWith('\n')
                ? '\n\n'
                : separationEntreBlocsTexte(text, part.text)
            tourDuCliClos = false
            const id = msg?.id ?? ''
            const dernier = textesMessages[textesMessages.length - 1]
            if (dernier && dernier.id === id) dernier.texte += separation + part.text
            else textesMessages.push({ id, debut: text.length, texte: part.text })
            text += separation + part.text
            queue.push({ delta: separation + part.text })
          } else if (part.type === 'thinking' && part.thinking) {
            // Deja diffuse morceau par morceau via `stream_event` : le bloc complet est un doublon.
            if (partialThinkingSeen) continue
            // Raisonnement CONSERVÉ pour l'observation post-mortem ET streamé en direct : c'est la
            // seule chose qui se passe pendant les secondes d'attente avant le premier mot.
            reasoningFragments.push(part.thinking)
            queue.push({ delta: '', reasoning: part.thinking })
          } else if (part.type === 'tool_use' && part.id && part.name) {
            // Un outil d'ÉTAPES n'est pas une action du bloc Actions : il nourrit le bloc Étapes,
            // par ses propres lignes (claude-etapes.ts), et ne prouve rien du travail livré.
            if (estOutilDEtapes(part.name)) {
              for (const ligne of suiviEtapes.appel(part.id, part.name, part.input))
                queue.push({ delta: '', status: ligne })
              continue
            }
            // B — mémorise l'appel outil ; la preuve (ok/échec) arrive dans le tool_result associé.
            entreesOutils.set(part.id, part.input)
            if (msg?.id) messagesOutils.set(part.id, msg.id)
            const filePath = String(part.input?.file_path ?? '')
            const command = String(part.input?.command ?? filePath)
            const recherche = /^(Grep|Glob)$/i.test(part.name)
            if (part.name === 'Bash' && typeof part.input?.command === 'string')
              appelsShell.set(part.id, {
                commande: part.input.command,
                enFond: part.input.run_in_background === true
              })
            if (part.name === 'Monitor') appelsMonitor.add(part.id)
            if (part.name === 'TaskStop') {
              // `shell_id` : ancien nom du champ, encore au schéma de l'outil (CLI 2.1.316).
              const visee = String(part.input?.task_id ?? part.input?.shell_id ?? '')
              appelsArret.set(part.id, visee)
              arretsDemandes.add(visee)
            }
            pendingTools.set(part.id, {
              name: part.name,
              command,
              filePath,
              searchPath: recherche ? String(part.input?.path ?? '') : '',
              pattern: recherche ? String(part.input?.pattern ?? '') : '',
              writtenLineFingerprints: claudeWrittenLineFingerprints(part.input),
              startedAt: Date.now(),
              envoye: argumentsLisiblesDeLOutil(part.input)
            })
            /*
             * SIGNE DE VIE PAR APPEL D'OUTIL — relaye en DIRECT, jamais persiste (meme regle que le
             * battement `tool_progress` ci-dessus, qui ne couvre QUE les outils LONGS : le CLI ne
             * l'emet qu'apres 30 s de silence, donc jamais pour une rafale de lectures rapides).
             *
             * Mesure du 2026-08-31, run : 52 appels d'outils TOUS reussis (26 Read, 23 Grep,
             * 3 Glob) en 223 659 ms, et ZERO texte produit — donc 224 s d'ecran muet. L'utilisateur
             * a stoppe a 3 min 43 et les 52 resultats ont ete jetes (run rouge, livrable vide).
             * `causal-trace/conv-9.jsonl` porte un seul trou de 224 s sans evenement, puis les 52
             * enregistrements d'un coup en 12 ms a la fin.
             *
             * L'asymetrie corrigee ici : la boucle SAVAIT que le sous-agent vivait — `consumeText`
             * nourrit `watchdog.beat()` a chaque ligne de stdout, celles-ci comprises — et s'en
             * servait pour le laisser tourner sans jamais le dire a l'utilisateur.
             */
            const cibleEntiere = filePath || command || (appelsArret.get(part.id) ?? '')
            const cible = cibleEntiere.slice(0, 120)
            // UNE SEULE LIGNE : ce libelle s'affiche dans l'en-tete du bloc « Reflexion » et dans son
            // corps deplie, ou chaque signe de vie occupe UNE ligne. Des retours a la ligne dans le
            // texte y inseraient des lignes vides et casseraient l'en-tete (constat du 2026-09-01).
            // La coupure reste donc, mais elle ne decide plus de ce que la TRACE garde : `statusTarget`
            // emporte la cible entiere quand le libelle l'a rognee (moignons mesures).
            queue.push({
              delta: '',
              status: `${part.name}${cible ? ` · ${cible}` : ''}`,
              ...(cible.length < cibleEntiere.length ? { statusTarget: cibleEntiere } : {})
            })
          }
        }
      } else if (t === 'user') {
        // tool_result : apparie l'appel outil → executionEvidence (shape commun à tous les exécuteurs).
        const msg = o['message'] as
          | {
              content?: Array<{
                type: string
                tool_use_id?: string
                is_error?: boolean
                content?: unknown
              }>
            }
          | undefined
        // Le résultat STRUCTURÉ (`tool_use_result`) est porté par l'événement, pas par la part : il
        // n'est attribuable sans ambiguïté que si l'événement ne porte qu'un seul résultat.
        const resultatsDuMessage = (msg?.content ?? []).filter((p) => p.type === 'tool_result')
        const resultatStructure = resultatsDuMessage.length === 1 ? o['tool_use_result'] : undefined
        for (const part of msg?.content ?? []) {
          if (part.type !== 'tool_result' || !part.tool_use_id) continue
          // Une commande de PREMIER plan recoit ici son vrai resultat, meme coupee (« Exit code 137 »,
          // `bcdda33b-….stdout.jsonl` l.1753) : le modele l'a lu, rien a signaler ni a relancer.
          for (const [id, tache] of tachesDeFond)
            if (!tache.enFond && tache.toolUseId === part.tool_use_id) tachesDeFond.delete(id)
          const tacheVisee = appelsArret.get(part.tool_use_id)
          if (tacheVisee !== undefined) {
            appelsArret.delete(part.tool_use_id)
            if (part.is_error === true) arretsDemandes.delete(tacheVisee)
            else tachesDeFond.delete(tacheVisee)
          }
          const lignesEtapes = suiviEtapes.resultat(
            part.tool_use_id,
            part.is_error === true,
            resultatStructure,
            claudeToolResultText(part.content)
          )
          if (lignesEtapes) {
            for (const ligne of lignesEtapes) queue.push({ delta: '', status: ligne })
            continue
          }
          const call = pendingTools.get(part.tool_use_id)
          if (!call) continue
          pendingTools.delete(part.tool_use_id)
          // FIN D'ACTION (frise C3, 2026-09-24) : le bloc Actions ne recoit que du texte ; cette ligne
          // lui dit si l'action a REUSSI ou ECHOUE, et combien de temps elle a pris. Elle ne cree pas
          // de ligne : `thinking-block-corps.ts` la replie sur la ligne de son outil.
          const dureeOutil = dureeLisible((Date.now() - call.startedAt) / 1000)
          // Contenu réel du résultat d'outil (stdout / retour d'édition), pour un rendu inline lisible.
          const outputEntier = claudeToolResultText(part.content)
          queue.push({
            delta: '',
            status: `${call.name} ${part.is_error ? 'échoué' : 'terminé'} - ${dureeOutil}`,
            // Le détail du geste voyage avec sa ligne de fin : c'est elle qui l'écrit dans la trace.
            statusDetail: { envoye: call.envoye, retour: outputEntier }
          })
          // ACTION ROUGE : son message d'erreur la suit dans le journal d'actions, que le fil
          // sauvegarde et dessine sous la ligne rouge — aucun appel au modèle. Masqué
          // comme la trace (`redactTrace`) : une sortie en échec peut recopier un secret.
          const ligneErreur = part.is_error
            ? ligneDErreurDAction(call.name, String(redactTrace(outputEntier)))
            : undefined
          if (ligneErreur) queue.push({ delta: '', status: ligneErreur })
          // COUPE-CIRCUIT (coupe-boucle.ts) : même appel / même résultat en série, ou échecs d'affilée.
          const motifBoucle = coupeBoucle.observer(
            call.name,
            entreesOutils.get(part.tool_use_id),
            part.is_error === true,
            sortieComparable(part.content),
            messagesOutils.get(part.tool_use_id)
          )
          entreesOutils.delete(part.tool_use_id)
          messagesOutils.delete(part.tool_use_id)
          if (motifBoucle) {
            queue.push({ delta: '', status: motifBoucle })
            killEscalate(child)
            forceSettle(erreurDeBoucle(motifBoucle))
          }
          // TESTS DU TERMINAL : la commande et son issue sont tenues ICI et nulle part
          // ailleurs — le fil n'en recevait que les deux lignes de texte ci-dessus. Une commande en
          // FOND rend la main avant la fin : son « succès » n'est pas celui du test, on l'écarte.
          const appelShell = appelsShell.get(part.tool_use_id)
          const issueDuShell = {
            codeDeSortie: codeDeSortieDuResultatClaude(part.is_error === true, outputEntier),
            sortie: outputEntier
          }
          const dossierDuTour = execution?.cwd ?? readOnlyCwd
          if (call.name === 'Bash' && appelShell && !appelShell.enFond) {
            const tests = testsDuTerminal(appelShell.commande, issueDuShell, dossierDuTour)
            if (tests.length > 0) queue.push({ delta: '', testsDuTerminal: tests })
          }
          const output = outputEntier.slice(-20_000)
          collectArtifacts(part.content, call.name, call.filePath)
          const isFile = Boolean(call.filePath)
          executionEvidence.push({
            type: call.name,
            kind: claudeToolEvidenceKind(call.name, call.command),
            status: part.is_error ? 'failed' : 'completed',
            ok: part.is_error !== true,
            summary: `${call.name} ${call.command}`.trim(),
            // Champs STRUCTURÉS (parité avec Codex) : chemin pour une édition, commande + stdout sinon.
            ...(isFile
              ? {
                  path: call.filePath,
                  paths: [claudeEvidencePath(call.filePath, execution?.cwd ?? process.cwd())],
                  ...(call.writtenLineFingerprints.length > 0
                    ? { writtenLineFingerprints: call.writtenLineFingerprints }
                    : {})
                }
              : call.command
                ? { command: call.command }
                : {}),
            ...(output ? { stdout: output, outputChars: outputEntier.length } : {}),
            ...(call.searchPath ? { searchPath: call.searchPath } : {}),
            ...(call.pattern ? { pattern: call.pattern } : {}),
            ...(call.name === 'Bash' && appelShell
              ? testsDeLAppelShell(appelShell.commande, issueDuShell, {
                  enFond: appelShell.enFond,
                  at: Date.now(),
                  ...(dossierDuTour === undefined ? {} : { dossierDuTour })
                })
              : {})
          })
        }
      } else if (t === 'result') {
        if (o['is_error'] === true) texteSynthetiqueRetenu = ''
        else diffuserTexteSynthetique()
        if (typeof o['result'] === 'string' && !text) text = o['result'] as string
        if (resultatDeChantier) {
          /*
           * LE DERNIER `result` EST LA RÉPONSE DU TOUR. Le texte accumulé
           * commence par « c'est lancé en arrière-plan », qui ne dit plus rien une fois le chantier
           * fini. La récupération d'un `<cmd>` s'appuie sur des positions dans ce texte : elles ne
           * valent plus. Un chantier mal fini se dit ici, quoi que le modèle ait écrit.
           */
          if (typeof o['result'] === 'string' && o['result'].trim()) {
            text = o['result'] as string
            textesMessages.length = 0
          }
          for (const chantierFini of suiviChantiers.instantanes()) {
            if (chantierFini.statut === 'en-cours' || chantiersSignales.has(chantierFini.id))
              continue
            chantiersSignales.add(chantierFini.id)
            const avis = avisDeFinDeChantier(chantierFini)
            if (!avis) continue
            text += avis
            queue.push({ delta: avis })
          }
        }
        // Un chantier coupé à un tour précédent, et pas relancé ici : ses agents finis restent
        // repris du cache, ce n'est pas une tâche de fond perdue.
        for (const nom of suiviChantiers.chantiersCoupes()) {
          const avis = avisDeChantierPrecedent(nom)
          text += avis
          queue.push({ delta: avis })
        }
        if (tachesDeFond.size > 0) {
          /*
           * RELANCEE PAR L'APPELANT, PAS PERDUE. Quand le tour de chat sait relancer une commande
           * shell (`relancerTachesDeFond`), elle part dans `tachesDeFondARelancer` et la reponse
           * dit qu'elle REVIENDRA. Le reste (agent, surveillance, commande vide) garde l'avis
           * historique : aucune phrase n'est jamais executee comme une commande.
           *
           * Relancable = commande SHELL, lancee en ARRIERE-PLAN, dont l'appel `Bash` est connu, dans
           * le dossier du tour. Sans dossier connu, rien ne part dans celui de l'app (`process.cwd()`).
           */
          const cwdDuTour = execution?.cwd ?? readOnlyCwd
          for (const [id, tache] of tachesDeFond) {
            const appel = appelsShell.get(tache.toolUseId)
            if (!opts.claude?.relancerTachesDeFond || !cwdDuTour) continue
            if (tache.type !== 'local_bash' || !tache.enFond || !appel?.commande.trim()) continue
            tachesDeFondARelancer.push({ id, commande: appel.commande, cwd: cwdDuTour })
            tachesDeFond.delete(id)
          }
          if (tachesDeFondARelancer.length > 0) {
            const note = `\n\n🔁 Tâche de fond reprise par Autowin hors de ce tour : ${tachesDeFondARelancer
              .map((x) => `\`${x.commande}\``)
              .join(', ')}. Son résultat reviendra dans ce fil, dans un tour de reprise automatique.`
            text += note
            queue.push({ delta: note })
          }
        }
        if (tachesDeFond.size > 0) {
          // fix-ok: le message disait « arrêtée » meme pour une tache sans notification `stopped` (objection juge, tour 6dbf5a57-e142-46ca-bdf7-2ba66fc76dc9)
          const lister = (arretee: boolean, precedente = false): string =>
            [...tachesDeFond.values()]
              .filter((x) => x.arretee === arretee && Boolean(x.precedente) === precedente)
              .map((x) => `\`${x.commande}\``)
              .join(', ')
          const arretees = lister(true)
          const ouvertes = lister(false)
          /*
           * TACHE D'UN TOUR PRECEDENT, tour 1d809770-55bc-42b8-896d-ffab2d2270b0 : la
           * reponse au « go » s'ouvrait sur « Tâche de fond arrêtée à la fin de ce tour », alors que
           * ce tour n'avait rien lance en fond (la commande venait du tour f7d4bc2d-…). Et « relance
           * la demande » ne la referait pas : ce n'est pas cette demande qui l'avait lancee.
           */
          // fix-ok: tour 1d809770-55bc-42b8-896d-ffab2d2270b0 — tache du tour precedent annoncee « arretee a la fin de ce tour »
          const precedentes = lister(true, true)
          const parties = [
            arretees ? `Tâche de fond arrêtée à la fin de ce tour : ${arretees}.` : '',
            ouvertes ? `Tâche de fond pas terminée à la fin de ce tour : ${ouvertes}.` : ''
          ].filter(Boolean)
          const avisCeTour = parties.length
            ? `\n\n⚠️ ${parties.join('\n⚠️ ')} Son résultat ne reviendra pas tout seul — relance la demande pour la refaire.`
            : ''
          const avisPrecedent = precedentes
            ? `\n\n⚠️ Une commande de fond lancée à un tour précédent a été arrêtée avant d'avoir fini (${precedentes}) : son résultat est perdu.`
            : ''
          const avis = `${avisPrecedent}${avisCeTour}`
          tachesDeFond.clear()
          text += avis
          queue.push({ delta: avis })
        }
        if (typeof o['session_id'] === 'string') sessionId = o['session_id'] as string
        // Tokens/coût RÉELS du tour (le result event du CLI les porte).
        const hasReportedCost = Object.prototype.hasOwnProperty.call(o, 'total_cost_usd')
        /*
         * `total_cost_usd` est le CUMUL DE LA SESSION, pas le coût de ce tour — et toutes nos
         * sessions sont reprises (`--resume`). Écrit tel quel, il était ADDITIONNÉ aux tours
         * précédents par l'indicateur de coût : 9 320 $ affichés pour 4 428 $ réels sur les 661
         * conversations du poste (mesure 2026-09-20). On retire donc ce qui a déjà été compté sur
         * la MÊME session. Voir `claude-session-cost.ts` pour la preuve.
         */
        const cumulRapporte = o['total_cost_usd']
        const coutDuTour =
          typeof cumulRapporte === 'number'
            ? coutDuTourDepuisCumul(
                typeof o['session_id'] === 'string' ? (o['session_id'] as string) : sessionId,
                cumulRapporte
              )
            : cumulRapporte
        const normalizedUsage = normalizeClaudeUsage(o['usage'], coutDuTour, hasReportedCost)
        if (normalizedUsage)
          usage = {
            // Deux `result` dans un appel (chantier, tâche de fond) : le coût de chacun est déjà
            // dé-cumulé, le tour vaut leur somme. Avant, le second effaçait le premier.
            ...cumulerUsage(usage, normalizedUsage),
            // AUCUN REPLI SUR LE CUMUL. Le champ pretendait « dire d'ou il vient » — il ne le
            // disait pas : une occupation reellement mesuree et un majorant recopie du cumul
            // sortaient d'ici sous la MEME forme, donc plus rien en aval ne pouvait les separer.
            // Consequence mesuree le 2026-09-05 sur les 244 enregistrements `chat-usage` du jour :
            // 81 occupations distinctes du cumul (mesure sure), 156 identiques — impossible de
            // dire lesquelles etaient un repli. Le champ etant toujours rempli, `replicumul`
            // (`shared/occupation-fenetre.ts`) ne valait JAMAIS vrai et les garde-fous poses en
            // aval ne pouvaient pas se declencher.
            //
            // Quand aucun message assistant n'a porte d'usage, on n'ecrit donc RIEN : la jauge
            // disparait au lieu d'afficher un nombre qui n'est pas une occupation. Meme regle que
            // `context-gauge.ts` et `chat/run-pilot-chat.ts` — « une jauge fausse est pire qu'une
            // jauge absente, elle est crue ». Choix tranche par l'utilisateur le 2026-09-05.
            ...(derniereEntree === undefined ? {} : { derniereEntree }),
            ...(derniereEntreeCache === undefined ? {} : { derniereEntreeCache })
          }
        const resultFailed = o['is_error'] === true
        if (resultFailed) {
          const code = typeof o['subtype'] === 'string' ? o['subtype'] : 'provider-result-error'
          const reported = String(o['result'] ?? '').trim()
          const cost = normalizedUsage?.costUsd
          const detail =
            reported || (cost === undefined ? code : `${code} · ${cost.toFixed(4)} USD`)
          // Un event `result` est deja la decision terminale du CLI (qui gere ses propres retries).
          // Le rejouer au niveau AgentPilot repaie le meme prompt et contourne la borne provider.
          //
          // SAUF le plantage transitoire QUI N'A RIEN COUTE. Mesure, tour
          // `fa92ae4e-2126-40bf-9a21-e7133ebdd962` : apres 4 iterations payees (≈1,06 USD, 917 k
          // tokens), l'iteration 4 meurt en `error_during_execution` en 1,9 s pour 0 token et
          // 0 USD. Ce n'est pas une decision du CLI sur le fond, c'est sa propre execution qui a
          // casse — et le tour ENTIER etait jete, l'utilisateur devant retaper la demande
          // (saisie ts 1789562253947, « /kaizen cette erreur et reprend »). Rien n'ayant ete
          // facture, le rejouer ne « repaie » rien et ne contourne aucune borne ; AgentPilot le
          // borne de toute facon a 2 tentatives, et reprend la session CLI en cours.
          const recuperee =
            normalizedUsage &&
            (o['terminal_reason'] === 'malformed_tool_use_exhausted' ||
              /tool call could not be parsed/i.test(reported))
              ? recupererCmdFermeeEnOutilNatif(textesMessages)
              : null
          if (recuperee) {
            // La commande etait COMPLETE : on la rend refermee, sans les tentatives jetees par le
            // CLI ni son message d'erreur synthetique. Le chemin normal du pilote l'execute.
            const avant = text.slice(0, recuperee.debut).trimEnd()
            text = avant ? `${avant}\n\n${recuperee.texte}` : recuperee.texte
            return
          }
          const rienConsomme =
            !normalizedUsage ||
            ((normalizedUsage.costUsd ?? 0) === 0 &&
              (normalizedUsage.inputTokens ?? 0) === 0 &&
              (normalizedUsage.outputTokens ?? 0) === 0)
          // Un compte peut refuser Fast avant le premier jeton, sans nommer le mode dans le texte.
          const refusFast =
            fastModeRequested &&
            (o.api_error_status === 401 ||
              o.api_error_status === 403 ||
              /fast[_ ]mode/i.test(reported) ||
              Boolean(o.fast_mode_disabled_reason))
          if (
            droit &&
            /fast[_ ]mode/i.test(reported) &&
            !/temporar|cooldown|rate limit|try again/i.test(reported) &&
            /disabled|not allowed|not enabled|forbidden|denied/i.test(reported)
          )
            droit.refuser(opts, 'fast_mode_denied', porteeRefusFast(reported))
          errored = new ProviderCallError(`Claude a interrompu l'appel : ${detail}`, {
            code,
            retryable: code === 'error_during_execution' && rienConsomme && !refusFast,
            usage: normalizedUsage,
            resolvedModel
          })
        } else if (!normalizedUsage) {
          errored = new Error('claude result usage invalide ou incomplet')
        }
      }
    }

    /** Consomme du texte brut du CLI : découpe en lignes complètes puis parse chaque event. */
    const consumeText = (text: string): void => {
      buffer += text
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        try {
          handleEvent(JSON.parse(line) as Record<string, unknown>)
        } catch {
          /* ligne non-JSON (bruit) — ignorée */
        }
      }
      dernierFluxMs = Date.now()
      watchdog.beat() // activité observée → réarme le timer d'inactivité
      wake()
    }

    let tailSettled: Promise<unknown> | undefined
    if (journal) {
      // Mode DÉTACHÉ : la sortie est dans un FICHIER (elle survit à la mort de l'app) et on la SUIT.
      // Le fd parent est fermé (l'enfant garde le sien) ; le tail lit par chemin.
      try {
        fdJournalOuvert = false
        closeSync(journal.fd)
      } catch {
        /* déjà fermé */
      }
      tailSettled = tailJsonLines(journal.path, (line) => consumeText(`${line}\n`), {
        // 40ms : le streaming passe par un poll de fichier (et non un pipe instantané) — granularité
        // assez fine pour que le chat reste fluide, sans brûler du CPU.
        pollMs: 40,
        isComplete: () => childClosed
      }).then(
        () => undefined,
        (error: unknown) => error
      )
    } else {
      // Décodeur À ÉTAT : un caractère coupé entre deux morceaux du tuyau attend sa suite au lieu
      // de devenir « �� » (`claude.tuyau-direct.test.ts`). Le mode journal a la
      // même garantie dans `readChunkFromAsync`.
      const decodeur = new StringDecoder('utf8')
      child.stdout?.on('data', (chunk: Buffer) => consumeText(decodeur.write(chunk)))
    }
    // Sortie d'ERREUR du CLI : personne ne la lisait, donc un « claude CLI exit 1 » arrivait NU a
    // l'utilisateur alors que la cause (cle invalide, /login, quota) est ecrite juste la. On garde
    // la FIN, bornee : c'est la ou est la cause, et un pave n'est pas un message d'erreur.
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-STDERR_TAIL_MAX)
    })
    /**
     * POINT DE NETTOYAGE UNIQUE, idempotent et ASYNCHRONE.
     *
     * Il etait branche sur le seul `close`. Un appel qui sort par `error` (spawn ENOENT, binaire
     * absent) ne nettoyait donc rien : mesure du 2026-09-04 dans %TEMP%, 39 `autowin-os-system-*`
     * et 39 `autowin-os-settings-*` orphelins, appaires un couple par appel avorte.
     * Un point unique plutot qu'un appel par branche : une 6e sortie ajoutee demain ne refuira pas.
     * Garde : `claude.nettoyage-sur-echec-spawn.test.ts`.
     */
    let nettoyageFait = false
    const nettoyerFinDAppel = async (): Promise<void> => {
      if (nettoyageFait) return
      nettoyageFait = true
      arreterCopieALaDemande()
      // La copie de session que garde le CLI : il l'écrit lui-même, hors de la pompe qui masque sa
      // sortie, donc une valeur du coffre affichée par une commande y restait en clair. Attendu
      // avant la fin du tour : le tour suivant qui reprend la session la relit déjà masquée.
      await masquerSessionClaude({
        configDir: envDuTour?.CLAUDE_CONFIG_DIR,
        // Sans dossier donné, le CLI tourne dans celui du processus : c'est lui qui nomme la session.
        cwd: execution?.cwd ?? readOnlyCwd ?? process.cwd(),
        sessionId: sessionId ?? sessionDesEtapes
      }).catch(() => 0)
      const nettoyer = async (): Promise<void> => {
        await nettoyerTemporairesDeLAppel({
          systemPromptDir,
          settingsDir,
          inputPath: invocation.inputPath,
          journalPath: journal?.path
        })
        // Le fichier de config MCP porte le jeton : il ne survit pas a l'appel qui l'a justifie.
        await mcpConfigDir?.nettoyer()
        await materialized?.cleanup()
      }
      // La sonde de contexte lit encore le prompt systeme et la config MCP : on les retire APRES
      // elle, sans faire attendre la fin du tour (elle est bornee a 15 s et tuee a l'arret).
      if (sondeContexte) {
        void sondeContexte.then(nettoyer, nettoyer).catch(() => undefined)
        return
      }
      await nettoyer()
    }
    child.on('error', async (e) => {
      rendreEveil()
      if (finApresResultat) clearTimeout(finApresResultat)
      retirerEcouteStop()
      arreterGuetSortie?.()
      arreterBattementDuChantier()
      watchdog.dispose()
      if (!childPid) execution?.onSpawnIntent?.(spawnToken, false)
      /*
       * UN APPEL QUI N'A JAMAIS DEMARRE LAISSAIT SES TEMPORAIRES DERRIERE LUI.
       *
       * Tout le nettoyage vivait dans `close`. Or Node n'emet PAS `close` quand le processus ne peut
       * pas etre lance du tout (binaire introuvable, droits) : `error` est alors la seule sortie. Les
       * dossiers du system prompt et des reglages, crees AVANT le spawn, restaient donc orphelins.
       *
       * MESURE du 2026-09-04 dans le dossier temporaire de l'installation : 39 `autowin-os-system-*`
       * et 39 `autowin-os-settings-*` abandonnes, apparies UN POUR UN — la signature exacte d'un
       * couple perdu par appel avorte — le plus recent date du jour meme.
       *
       * Le nettoyage part sans etre attendu, et c'est delibere : ce point de sortie doit rendre la
       * main tout de suite (`wake()`), et la version bloquante figeait la fenetre 1,6 s. Un echec de
       * suppression est avale comme dans `close` — perdre un dossier temporaire ne doit jamais
       * masquer l'erreur de lancement, qui est la vraie information pour l'utilisateur.
       */
      void nettoyerTemporairesDeLAppel({
        systemPromptDir,
        settingsDir,
        inputPath: invocation.inputPath,
        journalPath: journal?.path
      }).catch(() => undefined)
      void mcpConfigDir?.nettoyer().catch(() => undefined)
      void materialized?.cleanup().catch(() => undefined)
      errored = e
      await nettoyerFinDAppel()
      done = true
      wake()
    })
    child.once('close', async (code) => {
      childClosed = true
      rendreEveil()
      if (finApresResultat) clearTimeout(finApresResultat)
      retirerEcouteStop()
      arreterGuetSortie?.()
      arreterBattementDuChantier()
      const tailError = await tailSettled
      watchdog.dispose()
      if (childPid) execution?.onProcess?.(childPid, false)
      // Meme hygiene que le system prompt : un dossier temporaire par appel ne doit pas s'accumuler
      // (c'est exactement la fuite disque constatee ce jour sur run-stdout/). Tout passe par le
      // nettoyage ASYNCHRONE : la version synchrone figeait la fenetre 1,6 s a chaque appel.
      await nettoyerFinDAppel()
      // Flush du reliquat : un dernier event JSON sans '\n' terminal ne serait
      // jamais parsé (result/session_id perdus silencieusement) — on le traite ici.
      const rest = buffer.trim()
      if (rest) {
        try {
          handleEvent(JSON.parse(rest) as Record<string, unknown>)
        } catch {
          /* reliquat non-JSON — ignoré */
        }
        buffer = ''
      }
      // CLI sorti sans `result` : rien d'autre ne portera ce texte, il reste le seul diagnostic.
      diffuserTexteSynthetique()
      if (tailError && !errored) {
        errored = tailError instanceof Error ? tailError : new Error(String(tailError))
      }
      // CLI sorti sans la réponse d'un chantier (mesuré : il sort en code 0 après en avoir tué un) :
      // sans cet avis, « c'est lancé en arrière-plan » restait la réponse du tour, comme si le
      // travail continuait quelque part.
      const coupes = suiviChantiers.chantiersSansReponse()
      if (coupes.length > 0) {
        fermerLesChantiers('echec')
        const avis = errored ? '' : coupes.map(avisDeChantierCoupe).join('')
        if (avis) {
          text += avis
          queue.push({ delta: avis })
        }
      }
      if (code !== 0 && !errored) {
        // Un NTSTATUS decimal brut (« exit 1073807364 ») ne dit rien : on nomme le statut systeme
        // quand il est connu, pour que le diagnostic de role puisse conseiller un relancement.
        // Incident ak-a3cb0ebf2e4bc217 : un code de TERMINAISON/DECONNEXION arrive APRES l'event
        // `result`. La reponse est deja la ; la jeter transformait un transport coupe en echec dur.
        // On n'absout QUE ce cas precis — reponse deja produite ET code de transport. Un crash du
        // CLI (violation d'acces) ou un exit 1 restent des echecs, sinon on masquerait un vrai bug.
        const transportApresReponse =
          isTransportExitCode(code) && resultSeen && text.trim().length > 0
        if (!transportApresReponse) {
          const abnormal = describeExitCode(code)
          const brut = stderrTail.trim() || (journal ? stderrTailFromJournal(journal.path) : '')
          const detail = brut
            .trim()
            .split(/[\r\n]+/)
            .filter(Boolean)
            .slice(-4)
            .join(' | ')
          const usedModel = resolvedModel ?? opts.model
          errored = new Error(
            `claude CLI exit ${code}${abnormal ? ` (${abnormal})` : ''} — ` +
              describeProviderExit({
                provider: 'claude',
                ...(usedModel ? { model: usedModel } : {}),
                code
              }) +
              (detail ? ` — sortie du CLI : ${detail}` : '') +
              (erreurEntree ? ` — message non remis au CLI : ${erreurEntree.message}` : '')
          )
        }
      }
      // Retries epuises sans reponse : le CLI sort en 0 sans event `result`, donc le tour passait
      // pour un succes VIDE et l'UI ne quittait jamais l'etat « reflexion ». C'est un ECHEC, nomme.
      if (!errored && !resultSeen && !text && lastRetry) {
        errored = new Error(
          `API Claude surchargée (${lastRetry.status || '529'}) — abandon après ` +
            `${lastRetry.attempt}/${lastRetry.maxRetries} tentatives, aucune réponse. Réessayez.`
        )
      }
      done = true
      wake()
    })

    if (journal && invocation.relay) {
      // Sous Windows, le relais DETACHE peut avoir certifie la sortie dans `.exit.json` sans que
      // Node livre l'event `close` au parent (observe en reel sur un Judge : resultat VALIDE ecrit,
      // relais termine, run reste `active` jusqu'au watchdog). La preuve atomique du relais est plus
      // forte que cet event volatil : on la convertit en la meme cloture locale, apres installation
      // du listener et avec `once` pour ignorer un event tardif du processus.
      // Lecture ASYNCHRONE : la version synchrone gelait la fenetre a chaque lenteur du disque
      // (voir `guetterSortieCertifiee`).
      arreterGuetSortie = guetterSortieCertifiee(journal.path, (exitCode) => {
        if (!childClosed) child.emit('close', exitCode)
      })
    }

    // Prompt remis sur STDIN (et non en argv) → aucune limite de longueur de ligne de commande.
    if (!journal && child.stdin) {
      // Écoute posée AVANT l'écriture : l'erreur d'un CLI déjà mort arrive après coup, en événement
      // (voir `erreurEntree`). `on` manque à certains doubles de test, jamais à un vrai processus.
      if (typeof child.stdin.on === 'function') {
        child.stdin.on('error', (error: Error) => {
          erreurEntree ??= error
        })
      }
      try {
        child.stdin.end(lastUser)
      } catch (error) {
        erreurEntree ??= error instanceof Error ? error : new Error(String(error))
      }
    }

    // pompe : yield les chunks au fil de l'eau
    while (!done || queue.length > 0) {
      if (queue.length > 0) {
        yield queue.shift()!
        continue
      }
      if (done) break
      await new Promise<void>((r) => (resolveWait = r))
    }

    if (errored) {
      // Les actions deja observees sont la SEULE trace de ce que l'agent a fait avant de casser, et
      // c'est le moment ou on en a le plus besoin. Sans cet accrochage elles partent avec le `throw`.
      attacherEvidenceALErreur(errored, executionEvidence)
      throw errored
    }
    if (mutationBefore && execution) {
      await appendWorkspaceMutationEvidence(mutationBefore, execution.cwd, executionEvidence)
    }
    attestIsolatedVerificationEvidence(
      executionEvidence,
      execution?.causallyIsolated === true,
      execution?.learningOracles
    )
    const inlineArtifacts = normalizeProviderArtifacts(artifactCandidates, {
      provider: this.id,
      model: resolvedModel,
      workspaceRoot: execution?.cwd
    })
    const fileArtifacts = artifactsFromExecutionEvidence(executionEvidence, {
      provider: this.id,
      model: resolvedModel,
      workspaceRoot: execution?.cwd
    })
    const artifacts = [...inlineArtifacts, ...fileArtifacts].filter(
      (artifact, index, all) => all.findIndex((candidate) => candidate.id === artifact.id) === index
    )
    /*
     * Le detail est presque toujours deja la (sonde ~1,1 s, tour bien plus long). Un tour plus court
     * que la sonde l'attend au plus 2 s : au-dela, le panneau garde la mesure precedente plutot que
     * de retarder la fin du tour.
     */
    let contexte: SendResult['contexte']
    if (sondeContexte) {
      let attente: ReturnType<typeof setTimeout> | undefined
      const issue = await Promise.race([
        sondeContexte,
        new Promise<IssueSonde>((r) => {
          attente = setTimeout(() => r({ echec: 'sonde plus lente que le tour' }), 2_000)
        })
      ])
      clearTimeout(attente)
      if ('contexte' in issue) contexte = issue.contexte
      else console.warn('[contexte] detail par categorie indisponible :', issue.echec)
    }
    return {
      text,
      provider: this.id,
      sessionId,
      systemInjected,
      usage,
      ...(contexte ? { contexte } : {}),
      executionEvidence: executionEvidence.length ? executionEvidence : undefined,
      thinking: joinThinking(reasoningFragments),
      model: resolvedModel,
      artifacts: artifacts.length ? artifacts : undefined,
      ...(tachesDeFondARelancer.length ? { tachesDeFondARelancer } : {})
    }
  }
}
/** Texte d'un message assistant reel et sa position de depart dans le texte cumule de l'appel. */
export interface MessageTexte {
  id: string
  debut: number
  texte: string
}

const FERMETURES_OUTIL_NATIF = /^(?:\s*<\/(?:parameter|invoke|function_calls|antml:[a-z_]+)>)+\s*$/

/**
 * `<cmd>` REFERME PAR LA SYNTAXE DES OUTILS NATIFS, appel du tour
 * 3e00e0a5-5602-46e9-adb3-0d9c7a162b21 (2026-10-09), recidive flux 1848f898 le meme jour.
 *
 * fix-ok: le modele ecrit `<cmd>{json complet}` puis `</parameter></invoke>` au lieu de `</cmd>` ;
 * l'API y lit un appel d'outil natif casse, le CLI retente une fois a l'identique puis abandonne
 * (`malformed_tool_use_exhausted`) et le tour entier etait jete. `agent-pilot.normaliserFermeturesCmd`
 * repare deja cette fermeture quand elle arrive en texte ; ici elle n'y arrivait jamais.
 *
 * Recuperation STRICTE, sinon l'echec reste : la DERNIERE tentative doit etre faite de texte, d'UN
 * `<cmd>` dont l'objet JSON est equilibre, parsable et nomme, puis UNIQUEMENT de fermetures natives.
 * Les tentatives precedentes (meme signature, jetees par la retentative du CLI) sont ecartees : on
 * rend `debut` = debut de la premiere d'entre elles, pour ne jamais executer deux fois la commande.
 */
export function recupererCmdFermeeEnOutilNatif(
  messages: readonly MessageTexte[]
): { debut: number; texte: string } | null {
  const derniere = messages[messages.length - 1]
  if (!derniere) return null
  const ouverture = derniere.texte.indexOf('<cmd>')
  if (ouverture < 0 || derniere.texte.indexOf('<cmd>', ouverture + 5) >= 0) return null
  let j = ouverture + 5
  while (j < derniere.texte.length && /\s/.test(derniere.texte[j])) j++
  if (derniere.texte[j] !== '{') return null
  const fin = finObjetJsonTexte(derniere.texte, j)
  if (fin < 0) return null
  const json = derniere.texte.slice(j, fin)
  try {
    const parsed = JSON.parse(json) as { name?: unknown }
    if (typeof parsed.name !== 'string' || !parsed.name.trim()) return null
  } catch {
    return null
  }
  if (!FERMETURES_OUTIL_NATIF.test(derniere.texte.slice(fin))) return null
  const signature = (m: MessageTexte): boolean =>
    m.texte.includes('<cmd>') && /<\/(?:parameter|invoke)>/.test(m.texte)
  let premiere = messages.length - 1
  while (premiere > 0 && signature(messages[premiere - 1])) premiere--
  return {
    debut: messages[premiere].debut,
    texte: `${derniere.texte.slice(0, ouverture)}<cmd>${json}</cmd>`
  }
}

function finObjetJsonTexte(raw: string, debut: number): number {
  let profondeur = 0
  let dansChaine = false
  for (let k = debut; k < raw.length; k++) {
    const c = raw[k]
    if (dansChaine) {
      if (c === '\\') k++
      else if (c === '"') dansChaine = false
    } else if (c === '"') dansChaine = true
    else if (c === '{') profondeur++
    else if (c === '}' && --profondeur === 0) return k + 1
  }
  return -1
}

function base64Fingerprint(content: string): string {
  return createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex')
}
