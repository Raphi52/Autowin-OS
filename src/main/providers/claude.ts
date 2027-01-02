// fix-ok: cause mesurée — le hook PreToolUse (matcher Bash|PowerShell seul) ne vérifiait que git destructeur ; prod-niveau/autorite/passphrase.json passaient par Bash et Edit/Write (test rouge 3/4 : « Unexpected end of JSON input », « expected [Bash, PowerShell] to include Edit »).
import { envDesBrouillonsAPoser } from '../copies/brouillons-a-poser'
import { FluxClaude } from './claude-evenements'
import { armerCopieALaDemande } from '../copies/copie-a-la-demande-app'
import { assertArgvWithinLimit, createStreamWatchdog, killEscalate } from './watchdog'
import { contextWindowFor } from '../../shared/context-gauge'
import { verifyTimeoutMs } from '../commands/verify-command'
import { ATTENTE_MAX_MS, filDuLancement } from '../../../scripts/places-de-tests.mjs'
import { suivreLesAttentes } from '../attentes/suivi-des-attentes'
import { lireReglagesAttentes, REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import { ModeleMuet } from '../attentes/relancer-modele'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import {
  mkdir as mkdirAsync,
  mkdtemp as mkdtempAsync,
  readFile as readFileAsync,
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
import { pathToFileURL } from 'node:url'
import { balayerTemporairesOrphelins } from './temporaires-orphelins'
import { attacherEvidenceALErreur } from './evidence-portee-par-erreur'
import { OUTILS_D_EDITION, scriptHookCauseEnCours } from './cause-en-cours'
import { scriptHookTestsNonComptes } from './tests-du-terminal'
import {
  appendWorkspaceMutationEvidence,
  captureWorkspaceMutationSnapshot
} from './workspace-mutation-evidence'
import { attestIsolatedVerificationEvidence } from './causal-verification-evidence'
import {
  filDeLAppel,
  ProviderCallError,
  type Attachment,
  type Message,
  type PromptEnvelope,
  type ProviderAdapter,
  type SendOptions,
  type SendResult,
  type StreamChunk
} from './types'
import {
  claudeActiveAccountId,
  claudeCompteDuFil,
  claudeComptes,
  claudeEnvDeLAppel,
  withClaudeAccountEnv
} from './claude-accounts'
import { suivreSessionEntreComptes, type SuiviDeSession } from '../store/historique-cli-copie'
import { droitFast, type DroitFast } from './fast-mode'
import { envDuCoffre, EXCLUSIONS_COFFRE } from './cles-du-coffre'
import { ENV_PYTHON } from './env-python'
import { sonderContexte, type IssueSonde } from './claude-sonde-contexte'
import { OUTILS_ETAPES } from './claude-etapes'
import {
  ENV_CHANTIER,
  OUTIL_WORKFLOW,
  silenceMaxChantierMs,
  workflowDuTour
} from './claude-workflow'
import { sessionAvecWorkflow } from './sessions-avec-workflow'
import { abortFailure } from './abort-diagnostic'
import { advisorAccepte } from './claude-advisor'
import { cheminRegistreReservations } from '../fichiers/reservation-fichiers-app'
import { gardeEveil } from '../app/garder-eveille'
import {
  describeExitCode,
  describeProviderExit,
  isTransportExitCode
} from './provider-failure-diagnosis'

export {
  argumentsLisiblesDeLOutil,
  claudeContentArtifacts,
  claudeEvidencePath,
  claudeToolEvidenceKind,
  claudeToolResultText,
  claudeWrittenLineFingerprints,
  normalizeClaudeUsage,
  recupererCmdFermeeEnOutilNatif,
  resultatDeNotification,
  type MessageTexte
} from './claude-evenements'

/**
 * NETTOYAGE DE FIN D'APPEL — sans tenir la boucle principale.
 *
 * Mesure du journal reel `.autowin-data/autowin-os/gels.jsonl` (2026-08-31 18:45:36) : deux gels
 * IMBRIQUES et mesures DIRECTEMENT sur l'appel lui-meme, `io:disque:rmSync
 * C:/…/autowin-os-system-ajZp7B` a 1 625 ms et `io:disque:unlinkSync` a 1 624 ms, cause
 * `entree-sortie-bloquante`. Supprimer le dossier temporaire du system-prompt a donc fige la
 * fenetre 1,6 s a la fin de CHAQUE appel au CLI.
 *
 * La fin d'appel attend le nettoyage asynchrone sans bloquer la fenêtre pendant les accès disque.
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
 * `AUTOWIN_VERIFY_TIMEOUT_MS` le déplace aussi), plus une marge et l'attente d'une place de test : la commande rend toujours SON
 * verdict de plafond avant que le CLI ne coupe. Le détecteur de silence d'Autowin n'est pas en
 * cause : le CLI écrit une ligne `tool_progress` toutes les 30 s pendant l'attente. Une valeur déjà
 * posée par l'utilisateur garde le dernier mot, variable par variable.
 */
export const MARGE_DELAI_OUTIL_MCP_MS = 2 * 60_000 + ATTENTE_MAX_MS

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
 * DÉLAIS D'UNE COMMANDE DU TERMINAL. Sans réglage, le CLI bascule en arrière-plan toute commande de
 * plus de 2 min (10 min au plus si l'agent le demande). Mesuré sur 8 jours : 751 bascules, dont 61
 * commandes arrêtées avant la fin, donc à refaire, et des heures de `sleep` pour guetter les autres.
 *
 * 5 min par défaut : à 20 min, une commande figée (test bloqué, boucle, recherche sur tout le disque)
 * faisait attendre l'agent 20 min pour lire une erreur écrite tout de suite. Passé ce délai, la commande n'est
 * pas tuée : elle continue en arrière-plan, 10 min au moins (mesuré sur le CLI 2.1.358), et l'agent
 * reprend la main. 2 h au plus, sur demande (`timeout`) : la durée maximale que le CLI donne aussi à
 * une commande de fond ; `REGLE_COMMANDE_LONGUE` (mods/autowin/hooks/regles.js) dit à l'agent quand
 * la demander. Pendant l'attente, le CLI écrit un `tool_progress` toutes les 30 s, qui tient aussi le
 * détecteur de silence d'Autowin. Une valeur déjà posée par l'utilisateur garde le dernier mot.
 */
export const DELAI_COMMANDE_DEFAUT_MS = 5 * 60_000
export const DELAI_COMMANDE_MAX_MS = 2 * 60 * 60_000

export function envDelaisCommandes(env: NodeJS.ProcessEnv): Record<string, string> {
  return {
    ...(env.BASH_DEFAULT_TIMEOUT_MS
      ? {}
      : { BASH_DEFAULT_TIMEOUT_MS: String(DELAI_COMMANDE_DEFAUT_MS) }),
    ...(env.BASH_MAX_TIMEOUT_MS ? {} : { BASH_MAX_TIMEOUT_MS: String(DELAI_COMMANDE_MAX_MS) })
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
 * `--import` d'une ADRESSE file:, pas `--require` : `--require` cherche le module depuis le dossier
 * courant et lit donc son package.json. Vide ou coupé, il faisait planter tout processus node, gardes
 * des outils comprises : Bash, Edit et Write refusés, et l'agent ne pouvait plus réparer le fichier.
 *
 * Entre guillemets : l'adresse peut porter une espace. Fichier absent (pas de mod) -> rien : charger un
 * fichier manquant ferait échouer TOUT processus node de l'agent. Un NODE_OPTIONS déjà posé est conservé.
 */
export const FILET_ELECTRON_AGENT = join('runtime', 'electron-sans-fenetre-erreur.cjs')

/** Chemin lisible par un programme ordinaire (Node, Bash), qui ne sait pas ouvrir l'archive de l'app. */
const surDisque = (chemin: string): string =>
  chemin
    .split('\\')
    .join('/')
    .replace(/\/app\.asar\//, '/app.asar.unpacked/')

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
  const fichier = surDisque(join(modAutowin, FILET_ELECTRON_AGENT))
  if (!existe(fichier)) return {}
  const adresse = pathToFileURL(fichier).href
  const actuel = (env.NODE_OPTIONS ?? '').trim()
  if (actuel.includes(adresse)) return {}
  return { NODE_OPTIONS: `${actuel} --import "${adresse}"`.trim() }
}

/**
 * Fonction `npx` lue avant chaque commande Bash du CLI : un outil déjà installé part sans le vrai `npx`.
 * Par `CLAUDE_ENV_FILE`, jamais par `BASH_ENV` : avec lui, le CLI (2.1.358) refuse toute commande trop
 * longue pour Windows en un morceau, et l'agent la retape en entier.
 */
export const RACCOURCI_NPX = join('runtime', 'raccourci-npx.sh')

/** Un `CLAUDE_ENV_FILE` déjà réglé sur le poste est respecté : le CLI n'en lit qu'un. */
export function envRaccourciNpx(
  modAutowin: string | undefined,
  env: NodeJS.ProcessEnv,
  existe: (chemin: string) => boolean = existsSync
): Record<string, string> {
  if (!modAutowin || env.CLAUDE_ENV_FILE?.trim()) return {}
  const fichier = surDisque(join(modAutowin, RACCOURCI_NPX))
  return existe(fichier) ? { CLAUDE_ENV_FILE: fichier } : {}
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
  ...ENV_PYTHON,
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
    promptSuffix: blocCourant + blocAncien + `\n${consigneDeLecture}`,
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
  const id = opts?.compteImpose ?? fil?.id ?? claudeActiveAccountId()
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
/** Le dossier d'un tour de chat : celui du contrôleur, sinon celui de l'app ; rien s'il n'existe pas. */
export function dossierDuTourDeChat(opts: SendOptions): string | undefined {
  const dossier = opts.workspaceCwd ?? process.env[AUTOWIN_WORKSPACE_ENV]
  return dossier && existsSync(dossier) ? dossier : undefined
}

/**
 * Pose chez `compte` la session que cet appel reprend, dans sa version la plus récente. Le CLI la range
 * sous le dossier où il tourne : c'est donc le cwd de CE tour qui la désigne, comme au lancement.
 */
export async function amenerSessionClaude(
  compte: string,
  opts: SendOptions
): Promise<SuiviDeSession> {
  const dossiers = new Map(claudeComptes().map(({ id, env }) => [id, env.CLAUDE_CONFIG_DIR]))
  if (!opts.resumeSessionId || !dossiers.has(compte)) return 'absente'
  return suivreSessionEntreComptes({
    comptes: [...dossiers.values()],
    vers: dossiers.get(compte),
    cwd: opts.execution?.cwd ?? dossierDuTourDeChat(opts) ?? process.cwd(),
    sessionId: opts.resumeSessionId
  })
}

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
  // qui declenche la compaction est celui qui deborde.
  //
  // PLAFOND `FENETRE_COMPACTION_CLI`. Ce drapeau PRIME sur le reglage `autoCompactWindow` : a 85 %
  // de 1 M, il l'annulait et le CLI repondait « 850k tokens » a `/autocompact` au lieu de 300k.
  // Les 85 % ne jouent donc plus que pour une petite fenetre (Haiku 4.5 : 170 k).
  const fenetre = contextWindowFor(opts.model, 'claude')?.tokens
  const seuil =
    fenetre === undefined ? undefined : Math.min(Math.floor(fenetre * 0.85), FENETRE_COMPACTION_CLI)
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
      .autorite.entrees.filter(
        (e) => (e.nature === 'base' || e.nature === 'serveur') && e.classe === 'non-prod'
      )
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
  // fix-ok: branchement neuf, mesuré rouge puis vert : claude.rappels-outils.test.ts sans cette ligne → aucun rappel (sortie vide) ; 3 édits = import, appel, mise en forme (3 tests lisent cet appel dans le source).
  const rappels = dossierModsAutowin ? join(dossierModsAutowin, NOM_FICHIER_RAPPELS) : undefined
  // conv-2195 : le chemin de la déclaration est passé pour que le hook la RELISE à chaque appel SQL ;
  // la liste figée ne sert plus que de valeur de départ.
  return scriptHookGardes(
    refusReglageProd,
    refusSqlAgent,
    basesNonProdDeclarees(),
    dossierModsAutowin,
    rappels,
    cheminAutoriteProd(autowinAppDataRoot()),
    basesNonProdDuTexte
  )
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
 * 200k +59 $, 300k +85 $ (39 résumés), 400k +59 $. Passée au CLI par `autoCompactWindow` et
 * par `--autocompact`, qui prime (`appendClaudeSelectionArgs`) : les deux ensemble sont vérifiés par `/autocompact` (claude.compaction-fenetre.test.ts).
 */
export const FENETRE_COMPACTION_CLI = 300_000

/**
 * ATTENDRE ET ARRÊTER EN ARRIÈRE-PLAN (lot 5, 2026-10-31). L'aide de Bash dit « Foreground
 * `sleep` is blocked; use Monitor », même quand Monitor n'est pas chargé, et TaskStop est le seul
 * moyen propre d'arrêter une commande de fond. Sondé sur les CLI 2.1.314 et 2.1.316 avec les drapeaux
 * du chat : les deux répondent en `-p`, et coûtent +3 211 jetons par appel (13 827 → 17 038).
 *
 * PAS DANS LES TOURS DE RUN : sur 35 journaux de run en 3 jours, aucun `sleep` refusé et aucune tâche
 * de fond restée ouverte. Ce coût se paierait à chaque appel de chaque étape. Les pauses fixes
 * relevées depuis se traitent sans lui : la commande finit dans son appel (`envDelaisCommandes`), et
 * `scripts/attendre-fin.ps1` attend la vraie fin d'un travail lancé ailleurs.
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

/**
 * Depuis quand le contrôle remet les messages envoyés pendant le tour : la dernière relecture de la
 * file par la boucle du chat, sinon le lancement. Entre les deux, l'app relève les fichiers du projet,
 * parfois plusieurs minutes : un message tapé là attendait la fin du travail.
 */
export function debutDesOrientations(opts: SendOptions): number {
  return opts.orientationsDepuis ?? Date.now()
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
    // RÉSULTAT DE COMMANDE AFFICHÉ EN ENTIER jusqu'ici. Au-delà, le CLI ne rend qu'un aperçu, et l'agent
    // relance ou relit par morceaux. Sa limite d'origine (30 000) tombait juste sous la taille courante :
    // sur 143 résultats coupés en 7 jours, 125 faisaient moins de 60 Ko.
    // `BASH_MAX_OUTPUT_LENGTH` seul n'y change rien (CLI 2.1.358).
    bashOutputMaxChars: 60_000,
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
            ...(hookNpm
              ? [{ type: 'command', command: `node ${q(hookNpm)}`, onFailure: 'block' }]
              : [])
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
 * MESSAGES ARRIVÉS PENDANT UNE COMMANDE : le script des gardes, relancé à son retour, remet à l'agent
 * ce que l'utilisateur et les autres fils lui ont écrit entre-temps (`controlerAppel`).
 */
export function avecMessagesAuRetour(
  reglages: Record<string, unknown>,
  hookGarde: string
): Record<string, unknown> {
  return avecHookApresOutil(reglages, 'Bash|PowerShell|Monitor', hookGarde)
}

/** Le script d'alerte, dans le dossier du lancement ; `scripts/garde-agy-tour.mjs` l'y cherche aussi. */
export const SCRIPT_TESTS_NON_COMPTES = 'tests-non-comptes.mjs'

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
 * Copie d'un garde du dépôt, datée de MAINTENANT : lue puis réécrite, jamais `copyFile`.
 *
 * Sous Windows, `copyFile` garde la date de modification de l'original. Or l'Assistant de stockage
 * retire de `%TEMP%` les fichiers non modifiés depuis 7 jours : un garde inchangé dans le dépôt
 * depuis plus d'une semaine donnait une copie déjà périmée, effacée sous l'agent en cours, et ses
 * hooks `onFailure: 'block'` refusaient alors tous ses outils. Copie impossible → elle rejette, et
 * chaque lancement décide : Claude part sans cette garde, Codex refuse de partir.
 */
export async function copierGardeDateeDuJour(source: string, copie: string): Promise<string> {
  await writeFileAsync(copie, await readFileAsync(source))
  return copie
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
  return copierGardeDateeDuJour(source, join(dossierReglages, 'garde-npm-modules.mjs')).catch(
    () => undefined
  )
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
  return copierGardeDateeDuJour(
    source,
    join(dossierReglages, 'garde-ecriture-hors-copie.mjs')
  ).catch(() => undefined)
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
export function delaiFinApresResultatMs(env: NodeJS.ProcessEnv = process.env): number {
  return lireReglagesAttentes(env).finApresResultatMs
}

/**
 * Silence accepté d'un CLI qui garde une surveillance `Monitor` ouverte (lot 5). Le CLI la
 * clôt lui-même au plus tard à 10 min (schéma de l'outil : « Deadlines above 600000ms are capped ») :
 * passé cette minute de marge, c'est lui qui est figé, et le tour est rendu au lieu de rester ouvert.
 */
export function limiteSurveillanceMs(env: NodeJS.ProcessEnv = process.env): number {
  return lireReglagesAttentes(env).surveillanceMuetteMs
}

interface ArgumentsClaude {
  args: string[]
  argsMcp: ReturnType<typeof argumentsMcpNoeudSkill>
  modAutowin?: string
  mcpConfigDir: ReturnType<typeof ecrireConfigMcp>
}

interface ReglagesClaude {
  droit?: DroitFast
  retourStandard?: () => Promise<void>
  settingsDir?: string
  erreurReglagesFast?: ProviderCallError
  arreterCopieALaDemande: () => void
}

interface LancementClaude {
  args: string[]
  invocation: InvocationSurvivable
  journal?: StdoutJournalHandle
  spawnToken: string
  droit?: DroitFast
  envDuTour: NodeJS.ProcessEnv
  readOnlyCwd?: string
  arreterCopieALaDemande: () => void
  retirerTemporaires: () => Promise<void>
  systemInjected: boolean
}

function fermerDescripteur(journal: StdoutJournalHandle): void {
  try {
    closeSync(journal.fd)
  } catch {
    /* déjà fermé */
  }
}

function lireSortieClaude(
  child: ChildProcess,
  journal: StdoutJournalHandle | undefined,
  consumeText: (texte: string) => void,
  isComplete: () => boolean
): Promise<unknown> | undefined {
  if (!journal) {
    // Un caractère UTF-8 peut être coupé entre deux morceaux du tuyau.
    const decodeur = new StringDecoder('utf8')
    child.stdout?.on('data', (chunk: Buffer) => consumeText(decodeur.write(chunk)))
    return undefined
  }
  // L'enfant garde son descripteur. Le parent relit par chemin jusqu'à la dernière ligne.
  fermerDescripteur(journal)
  return tailJsonLines(journal.path, (line) => consumeText(`${line}\n`), {
    pollMs: 40,
    isComplete
  }).then(
    () => undefined,
    (error: unknown) => error
  )
}

function remettreMessageClaude(
  child: ChildProcess,
  message: string,
  echec: (erreur: Error) => void
): void {
  if (!child.stdin) return
  // EPIPE peut être émis après end() si le CLI est déjà mort.
  if (typeof child.stdin.on === 'function') child.stdin.on('error', echec)
  try {
    child.stdin.end(message)
  } catch (error) {
    echec(error instanceof Error ? error : new Error(String(error)))
  }
}

function erreurDeSortieClaude(
  code: number | null,
  stderrTail: string,
  journal: StdoutJournalHandle | undefined,
  erreurEntree: Error | undefined,
  usedModel: string | undefined
): Error {
  const abnormal = describeExitCode(code)
  const brut = stderrTail.trim() || (journal ? stderrTailFromJournal(journal.path) : '')
  const detail = brut
    .trim()
    .split(/[\r\n]+/)
    .filter(Boolean)
    .slice(-4)
    .join(' | ')
  return new Error(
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

async function contexteDuTour(
  sondeContexte?: Promise<IssueSonde>
): Promise<SendResult['contexte']> {
  if (!sondeContexte) return undefined
  // La sonde peut continuer à lire les fichiers du tour après la dernière réponse.
  let attente: ReturnType<typeof setTimeout> | undefined
  const issue = await Promise.race([
    sondeContexte,
    new Promise<IssueSonde>((r) => {
      attente = setTimeout(() => r({ echec: 'sonde plus lente que le tour' }), 2_000)
    })
  ])
  clearTimeout(attente)
  if ('contexte' in issue) return issue.contexte
  console.warn('[contexte] detail par categorie indisponible :', issue.echec)
  return undefined
}

/** Un chantier peut se taire plusieurs minutes. Les battements cessent à la limite
 * de silence, ou dès la fermeture, y compris si le journal rend encore des lignes. */
class DelaisClaude {
  private dernierFluxMs = Date.now()
  private battement?: ReturnType<typeof setInterval>
  private fin?: ReturnType<typeof setTimeout>
  private readonly watchdog: ReturnType<typeof createStreamWatchdog>
  private ferme = false

  constructor(
    private readonly flux: FluxClaude,
    private readonly apresResultat: () => void,
    auSilence: () => void,
    suiviCouvre: () => boolean
  ) {
    this.watchdog = createStreamWatchdog({
      inactivityMs: REGLAGES_ATTENTES.filetDuFluxMs,
      // Un chantier ou une surveillance a sa propre limite de silence : le suivi n'en juge pas.
      couvert: () => !flux.suiviEnCours && suiviCouvre(),
      onTrip: auSilence
    })
  }

  activite(): void {
    this.dernierFluxMs = Date.now()
    this.watchdog.beat()
  }

  private arreterBattement(): void {
    if (this.battement) clearInterval(this.battement)
    this.battement = undefined
  }

  tenirEnVie(): void {
    if (this.ferme) return
    // Un chantier ouvert après un résultat annule la coupure de ce résultat.
    if (this.fin) clearTimeout(this.fin)
    this.fin = undefined
    if (this.battement) return
    this.battement = setInterval(
      () => {
        if (!this.flux.suiviEnCours) return this.arreterBattement()
        const silenceMs = Date.now() - this.dernierFluxMs
        if (this.flux.couperSurveillanceExpiree(silenceMs, limiteSurveillanceMs())) return
        if (silenceMs > silenceMaxChantierMs()) return
        this.watchdog.beat()
        this.flux.battement()
      },
      Math.min(60_000, REGLAGES_ATTENTES.filetDuFluxMs / 3)
    )
    this.battement.unref?.()
  }

  armerFin(): void {
    if (this.fin || this.ferme) return
    this.fin = setTimeout(this.apresResultat, delaiFinApresResultatMs())
    this.fin.unref?.()
  }

  fermer(): void {
    this.ferme = true
    if (this.fin) clearTimeout(this.fin)
    this.arreterBattement()
    this.watchdog.dispose()
  }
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

  private argumentsDuTour(opts: SendOptions): ArgumentsClaude {
    const execution = opts.execution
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
    let mcpConfigDir: ReturnType<typeof ecrireConfigMcp>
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
    return { argsMcp, args, modAutowin, mcpConfigDir }
  }

  private ajouterOutils(
    args: string[],
    argsMcp: ReturnType<typeof argumentsMcpNoeudSkill>,
    opts: SendOptions,
    materialized: MaterializedAttachments | undefined,
    lastUser: string
  ): string | undefined {
    const execution = opts.execution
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
        // La liste d'étapes nourrit le bloc Orchestration. Absente du juge final, en lecture seule :
        // elle coûte environ 2 850 jetons de définitions par appel, et il ne déroule pas un plan.
        (write
          ? 'Read,Grep,Glob,Bash,Edit,Write,MultiEdit,' + OUTILS_ETAPES
          : 'Read,Grep,Glob,Bash') +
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
      const readOnlyWorkspace = dossierDuTourDeChat(opts)
      if (readOnlyWorkspace) {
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
    return readOnlyCwd
  }

  private async preparerReglages(
    opts: SendOptions,
    args: string[],
    modAutowin: string | undefined,
    readOnlyCwd: string | undefined
  ): Promise<ReglagesClaude> {
    const execution = opts.execution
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
    const droit = demandeFastClaude(opts)
    const fastModeRequested = Boolean(droit)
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
        hookTests = join(settingsDir, SCRIPT_TESTS_NON_COMPTES)
        await writeFileAsync(hookTests, scriptHookTestsNonComptes(), 'utf8')
      }
      const reglages = reglagesCliAutowin(
        hookGarde,
        await gardeNpmDuLancement(settingsDir, modAutowin)
      )
      // Fichier neuf à chaque -p, y compris --resume. Sans activation explicite, le CLI reste
      // en Standard et les réglages personnels sont exclus par --setting-sources "".
      const standard = avecHooksTourDuProjet(
        avecMessagesAuRetour(
          avecSignalDeCause(
            avecGardeEcriture(
              avecAvertissementDesTests(reglages, hookTests),
              await gardeEcritureDuLancement(settingsDir, modAutowin)
            ),
            await signalDeCauseDuLancement(settingsDir, execution)
          ),
          hookGarde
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
          // Une orientation plus ancienne que `depuis` appartient à un appel fini ou à une vie
          // précédente de l'app : elle ne doit pas ressurgir (`shared/orientations-en-cours.ts`).
          await writeFileAsync(
            join(settingsDir, 'reservation.json'),
            JSON.stringify({ ...reservation, depuis: debutDesOrientations(opts) }),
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
    return { droit, retourStandard, settingsDir, erreurReglagesFast, arreterCopieALaDemande }
  }

  private async preparerLancement(
    messages: Message[],
    opts: SendOptions,
    lastUser: string,
    materialized: MaterializedAttachments | undefined
  ): Promise<LancementClaude> {
    const { system, execution } = opts
    const systemInjected = typeof system === 'string' && system.length > 0
    const { args, argsMcp, modAutowin, mcpConfigDir } = this.argumentsDuTour(opts)
    const readOnlyCwd = this.ajouterOutils(args, argsMcp, opts, materialized, lastUser)
    const reglages = await this.preparerReglages(opts, args, modAutowin, readOnlyCwd)
    const { retourStandard, settingsDir, erreurReglagesFast, arreterCopieALaDemande } = reglages
    let { droit } = reglages
    // Les orphelins laisses par une fermeture ou un plantage anterieur partent AVANT qu'on en cree
    // de nouveaux. Borne a un seul passage par demarrage, cf. `balayerOrphelinsUneFois`.
    balayerOrphelinsUneFois()
    let systemPromptDir: string | undefined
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
    let invocation: InvocationSurvivable
    // Même liste de fichiers avant le lancement et à la fermeture du processus.
    const retirerTemporaires = async (): Promise<void> => {
      await nettoyerTemporairesDeLAppel({
        systemPromptDir,
        settingsDir,
        inputPath: entreePreparee,
        journalPath: journal?.path
      })
      await mcpConfigDir?.nettoyer()
      await materialized?.cleanup()
    }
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
          // Le compte imposé à cet appel, sinon celui du fil, sinon le compte actif de l'application.
          ...withClaudeAccountEnv(
            process.env,
            claudeEnvDeLAppel(opts.compteImpose, filDeLAppel(opts))
          ),
          // Nœud skill outillé : un `brain_read` rend la note ENTIÈRE (voir envSortieMcpNoeudSkill).
          ...envSortieMcpNoeudSkill(argsMcp.mcp.length > 0, process.env),
          // Outil direct (chat ou nœud skill) : pas de coupure à 60 s (voir envDelaiOutilsMcp).
          ...envDelaiOutilsMcp(argsMcp.mcp.length > 0, process.env),
          // Une commande longue finit dans son appel au lieu de passer en arrière-plan.
          ...envDelaisCommandes(process.env),
          // Aucun Electron lancé par l'agent n'ouvre sa boîte d'erreur chez l'utilisateur.
          ...envFiletElectronAgent(modAutowin, process.env),
          // `npx vitest`, `npx eslint`… partent sans les 1,5 s du vrai `npx`.
          ...envRaccourciNpx(modAutowin, process.env),
          // Tour de chantier : le CLI ne le tue pas 10 min après son tour (voir `ENV_CHANTIER`).
          ...(args.includes(OUTIL_WORKFLOW) ? ENV_CHANTIER : {}),
          // Le fil du chat, pour qu'un bureau caché ouvert par un script (ui-capture) rejoigne son
          // onglet Bureaux cachés. Pas AUTOWIN_CONVERSATION_ID : le hook des agents y lit « étape de
          // run », et livrerait alors autrement les messages des autres fils.
          ...(opts.conversationId?.trim()
            ? { AUTOWIN_FIL_DU_CHAT: opts.conversationId.trim() }
            : {}),
          ...envDesBrouillonsAPoser(opts.conversationId)
        },
        execution?.agentEnv
      )
      // Pendant les écritures ou la mise à jour, le compte du fil peut changer ou un autre
      // appel recevoir un refus. Contrôler en même temps que le choix effectif de l'environnement.
      if (retourStandard) {
        droit = demandeFastClaude(opts)
        if (!droit) await retourStandard()
      }
      opts.observePrompt?.(
        claudeTransportEnvelope(messages, opts, materialized, args, Boolean(droit))
      )
      assertArgvWithinLimit('claude CLI', args) // anti-ENAMETOOLONG : le prompt passe par stdin
      execution?.onSpawnIntent?.(spawnToken, true)
      intentPose = true
      const journalRoot = process.env.AUTOWIN_RUN_JOURNAL_ROOT
      // Un journal demandé par l'appelant doit être enregistré avant le lancement.
      const onJournal = execution?.onJournal ?? opts.onJournal
      if (process.env.AUTOWIN_DETACHED_RUNS !== '0' && journalRoot) {
        try {
          journal = await openStdoutJournalAsync(journalRoot, spawnToken)
          fdJournalOuvert = true
        } catch {
          journal = undefined // Sans suivi demandé, le tuyau direct reste utilisable.
        }
      }
      if (onJournal) {
        if (!journal) {
          throw new Error(
            'Journal survivable Claude indisponible — provider non lancé pour éviter un doublon'
          )
        }
        try {
          onJournal(spawnToken, journal.path)
        } catch (error) {
          fdJournalOuvert = false
          fermerDescripteur(journal)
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
    } catch (error) {
      arreterCopieALaDemande()
      if (journal && fdJournalOuvert) fermerDescripteur(journal)
      await retirerTemporaires()
      if (intentPose) execution?.onSpawnIntent?.(spawnToken, false)
      throw error
    }
    return {
      args,
      invocation,
      journal,
      spawnToken,
      droit,
      envDuTour,
      readOnlyCwd,
      arreterCopieALaDemande,
      retirerTemporaires,
      systemInjected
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
    const lancement = await this.preparerLancement(messages, opts, lastUser, materialized)
    // Dernière vérification sans attente entre le signal et le lancement du processus.
    if (opts.signal?.aborted) {
      lancement.arreterCopieALaDemande()
      if (lancement.journal) fermerDescripteur(lancement.journal)
      await lancement.retirerTemporaires()
      execution?.onSpawnIntent?.(lancement.spawnToken, false)
      throw abortFailure('claude CLI', opts.signal)
    }
    const {
      args,
      invocation,
      journal,
      spawnToken,
      droit,
      envDuTour,
      readOnlyCwd,
      arreterCopieALaDemande,
      systemInjected
    } = lancement
    /** Fin de la sortie d'erreur du CLI, bornee : la cause d'un exit non nul est ecrite la. */
    let stderrTail = ''
    /**
     * ÉCHEC D'ÉCRITURE DU MESSAGE SUR L'ENTRÉE DU CLI (tuyau direct).
     *
     * Un CLI mort avant d'avoir lu son message fait émettre `write EOF` / `EPIPE` à son entrée. Sans
     * écoute, cette erreur sortait du processus principal, dont le gestionnaire de plantage arrête
     * le travail en cours (`arreterLeRunEnErreur`) — mesuré : 20 sur 20. Elle
     * n'est pas avalée : le CLI qui n'a pas lu son message sort en échec (`claude -p` sans entrée
     * rend 1), et ce message d'échec la nomme. Garde : `claude.tuyau-direct.test.ts`.
     */
    let erreurEntree: Error | undefined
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
    const queue: StreamChunk[] = []
    let done = false
    let childClosed = false
    let arreterGuetSortie: (() => void) | undefined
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

    // Une interruption doit débloquer le lecteur même si le processus ne répond plus.
    const interrompre = (err: Error): void => {
      killEscalate(child, { relais: invocation.relay })
      flux.erreur ??= err
      arreterGuetSortie?.()
      delais.fermer()
      done = true
      wake()
    }
    const flux = new FluxClaude(
      {
        opts,
        droit,
        workflow: args.includes(OUTIL_WORKFLOW),
        // L'env du processus déjà lancé : relire le compte ici pourrait en rendre un autre.
        configDesEtapes: envDuTour,
        attachments: lastUserMessage?.attachments,
        dossierDuTour: execution?.cwd ?? readOnlyCwd
      },
      {
        diffuser: (morceau) => {
          queue.push(morceau)
          wake()
        },
        tenirEnVie: () => delais.tenirEnVie(),
        armerFin: () => delais.armerFin(),
        interrompre
      }
    )
    const apresResultat = (): void => {
      if (childClosed || done) return
      delais.fermer()
      killEscalate(child, { relais: invocation.relay })
      arreterGuetSortie?.()
      done = true
      wake()
    }
    const delais = new DelaisClaude(
      flux,
      apresResultat,
      () => {
        flux.fermerLesChantiers('echec')
        interrompre(new Error('claude CLI figé (aucune sortie) — tué par le watchdog'))
      },
      () => attentes.couvre()
    )
    const arreter = (erreur: Error): void => {
      flux.fermerLesChantiers('arrete')
      interrompre(erreur)
    }
    execution?.registerTermination?.((reason) => arreter(new Error(reason)))
    const surStop = (): void => arreter(abortFailure('claude CLI', opts.signal))
    opts.signal?.addEventListener('abort', surStop, { once: true })
    // Un arrêt pendant onSpawned précède l'installation de notre écouteur.
    if (opts.signal?.aborted) surStop()

    const attentes = suivreLesAttentes({
      provider: this.id,
      cle: spawnToken,
      pidCli: childPid,
      fil: filDuLancement(envDuTour ?? process.env),
      dossierDuTour: execution?.cwd ?? readOnlyCwd,
      emettre: (status) => {
        queue.push({ delta: '', status })
        wake()
      },
      relance: opts.relanceDuMuet,
      agir: (silence) => {
        if (childClosed || done) return
        if (silence.cause === 'resultat-ecrit') return apresResultat()
        const recu = flux.bilan(false)
        flux.fermerLesChantiers('echec')
        interrompre(
          new ModeleMuet({
            provider: this.id,
            silence,
            // `bilan` ne la connaît qu'au résultat, qui ne viendra pas.
            session: flux.sessionAMasquer,
            texte: recu.text,
            usage: recu.usage,
            modele: recu.model,
            pid: childPid
          })
        )
      }
    })
    const tailSettled = lireSortieClaude(
      child,
      journal,
      (texte) => {
        flux.lire(texte)
        attentes.lire(texte)
        delais.activite()
        wake()
      },
      () => childClosed
    )
    // Sortie d'ERREUR du CLI : personne ne la lisait, donc un « claude CLI exit 1 » arrivait NU a
    // l'utilisateur alors que la cause (cle invalide, /login, quota) est ecrite juste la. On garde
    // la FIN, bornee : c'est la ou est la cause, et un pave n'est pas un message d'erreur.
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-STDERR_TAIL_MAX)
    })
    const nettoyerFinDAppel = async (): Promise<void> => {
      arreterCopieALaDemande()
      // La copie de session que garde le CLI : il l'écrit lui-même, hors de la pompe qui masque sa
      // sortie, donc une valeur du coffre affichée par une commande y restait en clair. Attendu
      // avant la fin du tour : le tour suivant qui reprend la session la relit déjà masquée.
      await masquerSessionClaude({
        configDir: envDuTour?.CLAUDE_CONFIG_DIR,
        // Sans dossier donné, le CLI tourne dans celui du processus : c'est lui qui nomme la session.
        cwd: execution?.cwd ?? readOnlyCwd ?? process.cwd(),
        sessionId: flux.sessionAMasquer
      }).catch(() => 0)
      const nettoyer = lancement.retirerTemporaires
      // La sonde de contexte lit encore le prompt systeme et la config MCP : on les retire APRES
      // elle, sans faire attendre la fin du tour (elle est bornee a 15 s et tuee a l'arret).
      if (sondeContexte) {
        void sondeContexte.then(nettoyer, nettoyer).catch(() => undefined)
        return
      }
      await nettoyer()
    }
    // Sous Windows, ENOENT peut être suivi de close avant la fin des suppressions.
    // Les deux sorties doivent attendre la même promesse avant de réveiller le lecteur.
    let nettoyage: Promise<void> | undefined
    const attendreNettoyage = (): Promise<void> => (nettoyage ??= nettoyerFinDAppel())
    const libererEcoutes = (): void => {
      attentes.arreter()
      rendreEveil()
      delais.fermer()
      opts.signal?.removeEventListener('abort', surStop)
      arreterGuetSortie?.()
    }
    child.on('error', async (e) => {
      libererEcoutes()
      if (!childPid) execution?.onSpawnIntent?.(spawnToken, false)
      flux.erreur = e
      await attendreNettoyage()
      done = true
      wake()
    })
    child.once('close', async (code) => {
      childClosed = true
      libererEcoutes()
      const tailError = await tailSettled
      if (childPid) execution?.onProcess?.(childPid, false)
      // Le dernier résultat, même sans saut de ligne, peut être le seul à identifier
      // la session. Le masquage doit connaître cet identifiant avant toute reprise.
      flux.terminerLecture()
      await attendreNettoyage()
      if (tailError && !flux.erreur) {
        flux.erreur = tailError instanceof Error ? tailError : new Error(String(tailError))
      }
      flux.signalerChantiersCoupes()
      // Une déconnexion après la réponse ne l'invalide pas. Un crash reste une erreur.
      if (code !== 0 && !flux.erreur && !(isTransportExitCode(code) && flux.reponseRecue)) {
        flux.erreur = erreurDeSortieClaude(
          code,
          stderrTail,
          journal,
          erreurEntree,
          flux.modele ?? opts.model
        )
      }
      flux.erreur ??= flux.erreurSansReponse()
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

    if (!journal) {
      remettreMessageClaude(child, lastUser, (erreur) => {
        erreurEntree ??= erreur
      })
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

    const { erreur, preuves: executionEvidence } = flux
    if (erreur) {
      attacherEvidenceALErreur(erreur, executionEvidence)
      throw erreur
    }
    if (mutationBefore && execution) {
      await appendWorkspaceMutationEvidence(mutationBefore, execution.cwd, executionEvidence)
    }
    attestIsolatedVerificationEvidence(
      executionEvidence,
      execution?.causallyIsolated === true,
      execution?.learningOracles
    )
    return flux.bilan(systemInjected, await contexteDuTour(sondeContexte))
  }
}
