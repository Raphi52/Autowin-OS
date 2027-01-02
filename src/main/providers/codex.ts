import { envDesBrouillonsAPoser } from '../copies/brouillons-a-poser'
import { abortFailure } from './abort-diagnostic'
import { ProviderCallError } from './types'
import { confirmerFastResponses, droitFast, porteeRefusFast, type DroitFast } from './fast-mode'
import type {
  Message,
  PromptEnvelope,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk,
  ExecutionEvidence
} from './types'
import { executionEvidencePath } from './execution-evidence-path'
import { isShellMutation, isVerificationCommand } from './evidence-vocabulary'
import {
  appendWorkspaceMutationEvidence,
  captureWorkspaceMutationSnapshot
} from './workspace-mutation-evidence'
import { loadTokens, refreshTokens, saveTokens, type FetchLike, type Tokens } from './codex-auth'
import { joinThinking } from './thinking'
import { assertArgvWithinLimit, createStreamWatchdog, killEscalate } from './watchdog'
import { spawnSurvivable } from '../runs/survivable-spawn'
import { findNpmGlobalFile } from './npm-global-resolve'
import { planProviderLogin, spawnLoginTerminal } from './provider-login'
import {
  VARIABLE_COMPTE_CODEX,
  codexAccountEnv,
  codexEnvDeLAppel,
  gardeNpmCodex,
  recopierControlesCodex,
  withCodexAccountEnv
} from './codex-comptes'
import { armerGardesCodex } from './gardes-tour-codex'
import { commandeDuTerminal } from './tests-du-terminal'
import { suivreLesAttentes } from '../attentes/suivi-des-attentes'
import { agirPermis } from '../attentes/interrupteur-attentes'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import { ModeleMuet } from '../attentes/relancer-modele'
import { filDuLancement } from '../../../scripts/places-de-tests.mjs'
import { dossierModAutowin, gardeNpmDuDepot, materializeClaudeAttachments } from './claude'
import { armerCopieALaDemandeDuCli } from '../copies/copie-a-la-demande-app'
import {
  FICHIER_CONTROLES_DE_CONFIANCE,
  fichierHooksCodex,
  verifierControlesCodex,
  type VerdictControlesCodex
} from './hooks-des-cli'
import { autowinAppDataRoot } from '../app/app-data'
import { envDuCoffre, EXCLUSIONS_COFFRE } from './cles-du-coffre'
import { ENV_PYTHON } from './env-python'
import { fusionnerServeursMcp, serveursMcpActifs, type ServeurMcpUtilisateur } from './mcp-servers'
import { AUTOWIN_WORKSPACE_ENV } from '../../shared/app-identity'
import { dureeLisible } from '../../shared/duree-lisible'
import { ligneDErreurDAction } from '../../shared/erreur-d-action'
import { redactTrace } from '../../shared/trace-redact'
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { ProviderArtifactCandidate } from '../../shared/artifacts'
import { artifactsFromExecutionEvidence, normalizeProviderArtifacts } from './artifacts'
import { addedLineFingerprintsFromUnifiedDiff } from '../fichiers/exact-line-fingerprint'
import { existeGarde } from '../fichiers/lecture-gardee'
import { attestIsolatedVerificationEvidence } from './causal-verification-evidence'

/**
 * Adaptateur voie Codex — abonnement ChatGPT via OAuth device-code (cf. codex-auth).
 * Le chat utilise la session du CLI ou, si Autowin possède sa propre session,
 * l'API Responses avec le système dans le champ natif `instructions`.
 */
const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses'

export type CodexStructuralFailureSignature =
  | 'json-trailing-characters'
  | 'missing-supports-reasoning-summaries'
  /**
   * Quota d'abonnement épuisé — la réinitialisation est annoncée des JOURS plus tard, donc relancer
   * est inutile par nature. Mesuré le 2026-08-04 : faute de cette signature, 310 appels de sous-agents
   * ont été lancés dans un quota mort (182 en phase kaizen, 128 en build) sur 410 échecs au total.
   */
  | 'usage-limit-reached'

/** Erreur non transitoire : la relancer sans changement de provider/configuration est inutile. */
export class CodexStructuralFailure extends Error {
  readonly structuralProviderFailure = true

  constructor(
    readonly provider: 'codex',
    readonly signature: CodexStructuralFailureSignature,
    readonly causeText: string
  ) {
    super(causeText)
    this.name = 'CodexStructuralFailure'
  }
}

/**
 * Distingue un quota ÉPUISÉ d'un rate-limit PASSAGER — les deux arrivent en HTTP 429, et les confondre
 * coûte dans les deux sens : ignorer le premier fait tirer des centaines d'appels dans le vide (mesuré),
 * bloquer sur le second transformerait une attente de 20 s en panne de provider pour tout le run.
 * Le discriminant est le VOCABULAIRE du refus, pas le code HTTP.
 */
function isUsageLimit(cause: string): boolean {
  if (/retry after|try again in|rate limit exceeded/i.test(cause)) return false
  return /usage[_ ]limit|purchase more credits|hit your usage/i.test(cause)
}

export function codexStructuralFailure(error: unknown): Error {
  if (error instanceof CodexStructuralFailure) return error
  const cause = error instanceof Error ? error.message : String(error)
  const signature = /trailing characters/i.test(cause)
    ? 'json-trailing-characters'
    : /supports_reasoning_summaries/i.test(cause)
      ? 'missing-supports-reasoning-summaries'
      : isUsageLimit(cause)
        ? 'usage-limit-reached'
        : undefined
  return signature ? new CodexStructuralFailure('codex', signature, cause) : new Error(cause)
}

/** Élément d'exécution brut remonté par Codex (sous-ensemble typé utile à la preuve). */
/**
 * Que faire du travail déjà accumulé quand le watchdog coupe le CLI.
 *
 * Mesuré le 2026-08-12 (vue Agent Studio) : un appel subagent a tourné 1 286 s —
 * 21 minutes — puis s'est tu 5 minutes, et le watchdog l'a tué sur inactivité. Le seuil est sain,
 * mais l'adaptateur rejetait alors que `finalText`, `executionEvidence` et l'usage étaient DÉJÀ en
 * mémoire : 21 minutes de travail perdues, run rouge, rien de récupérable.
 *
 * Le watchdog reste souverain sur la mort du process ; il ne l'est pas sur la destruction du
 * travail. On récupère dès qu'il y a de la matière, et l'interruption est ÉCRITE dans le texte :
 * le juge doit voir un tour coupé, jamais croire à une livraison complète.
 */
export function salvageOnWatchdogTrip(
  reason: 'inactivity',
  produit: { finalText: string; executionEvidence: ExecutionEvidence[] }
):
  | { kind: 'salvaged'; result: { text: string; executionEvidence: ExecutionEvidence[] } }
  | { kind: 'failed'; error: Error } {
  const cause = reason === 'inactivity' ? 'aucune sortie' : 'durée max'
  const texte = produit.finalText.trim()
  const preuves = produit.executionEvidence
  if (!texte && preuves.length === 0) {
    return { kind: 'failed', error: new Error(`codex exec figé (${cause}) — tué par le watchdog`) }
  }
  const entete =
    `⚠️ TOUR INTERROMPU — codex exec tué par le watchdog (${cause}). Ce qui suit est le travail ` +
    `réellement produit AVANT la coupure, pas une livraison complète : traite-le comme partiel.`
  return {
    kind: 'salvaged',
    result: {
      text: texte ? `${entete}\n\n${texte}` : entete,
      executionEvidence: preuves
    }
  }
}

export interface CodexExecItem {
  id?: string
  type?: string
  query?: string
  server?: string
  tool?: string
  status?: string
  command?: string
  exit_code?: number | null
  aggregated_output?: string
  changes?: unknown
  message?: string
}

/**
 * Codex annonce `--dangerously-bypass-hook-trust` par deux éléments de type « error » au début de
 * chaque tour (sortie lue le 2026-11-06, Codex 0.166.0). L'app ne passe l'option qu'après avoir
 * vérifié les contrôles : ce n'est ni une panne ni une action. Relayé comme un outil, cet avis
 * mettait deux « error — terminé » dans le fil de chaque tour normal.
 */
// fix-ok: avis « --dangerously-bypass-hook-trust is enabled » (item.type=error) relayé comme un outil ; rouge mesuré : codex.test.ts « expected 'error — terminé\nerror — terminé' not to match ».
function estAvisDuContournementDesControles(item: { type?: string; message?: string }): boolean {
  return (
    item.type === 'error' &&
    typeof item.message === 'string' &&
    item.message.startsWith('`--dangerously-bypass-hook-trust` is enabled')
  )
}

/**
 * Le vocabulaire de classement vit dans `evidence-vocabulary.ts`, PARTAGÉ avec le provider Claude.
 *
 * Il était dupliqué ici, et les deux copies avaient divergé : la version locale ne contenait AUCUN
 * verbe git, donc `git -C "<depot>" stash push` — la commande EXACTE de l'incident fondateur du
 * 2026-08-04 — était classée `inspection` sous Codex et `mutation` sous Claude. La même tâche
 * passait le gate sous un provider et échouait sous l'autre. C'est cette duplication qui a permis
 * la dérive ; il n'en reste qu'une source.
 */
/**
 * Classe une opération Codex sans confondre une lecture avec une preuve. Une assertion PowerShell
 * est une vérification seulement si elle porte un oracle explicite : branche succès `exit 0` ET
 * branche d'échec non nulle (ou `throw`). C'est le format naturel des preuves sous Windows.
 */
export function codexExecutionEvidenceKind(item: CodexExecItem): ExecutionEvidence['kind'] {
  const command = item.command ?? ''
  if (item.type === 'file_change' || isShellMutation(command)) return 'mutation'
  if (item.type !== 'command_execution') return 'other'
  const powershellAssertion =
    /\bif\s*\(/i.test(command) &&
    /\bexit\s+0\b/i.test(command) &&
    /(?:\bexit\s+[1-9]\d*\b|\bthrow\b)/i.test(command)
  // Sans l'enveloppe du shell : `"C:\…\powershell.exe" -Command 'npx vitest run'` cachait le test.
  const lancee = commandeDuTerminal(command)
  return isVerificationCommand(command) || isVerificationCommand(lancee) || powershellAssertion
    ? 'verification'
    : 'inspection'
}

/**
 * Extrait les champs STRUCTURÉS d'une preuve d'exécution (pour un rendu lisible inline dans le Chat :
 * diff pour un file_change, stdout/exit pour une commande). Bornés pour ne pas gonfler le payload.
 * Pur → testable isolément.
 */
export function structuredEvidenceFields(
  item: CodexExecItem,
  executionCwd?: string
): {
  command?: string
  exitCode?: number
  stdout?: string
  diff?: string
  path?: string
  paths?: string[]
  writtenLineFingerprints?: string[]
} {
  if (item.type === 'command_execution') {
    return {
      command: item.command,
      // `null` = commande coupée sans code de sortie : gardé tel quel, il rend tout le point de reprise invalide.
      exitCode: item.exit_code ?? undefined,
      stdout: (item.aggregated_output ?? '').slice(-20_000)
    }
  }
  if (item.type === 'file_change') {
    // Deux formes reelles, et une seule etait traitee. Le provider emet un TABLEAU
    // `[{ path, kind }]` ; `Object.keys` d'un tableau rend ses INDICES, d'ou les `path: "0"` et
    // `"0, 1"` mesures sur toutes les traces de production du 2026-08-18. Le vrai chemin etait
    // pourtant la, dans l'element. Une preuve de mutation non rattachable a un fichier prive tout
    // controle de cloture de la seule question qui compte : QUOI a ete modifie.
    const brutes: string[] = Array.isArray(item.changes)
      ? (item.changes as Array<unknown>)
          .map((change) =>
            change && typeof change === 'object'
              ? (change as { path?: unknown }).path
              : typeof change === 'string'
                ? change
                : undefined
          )
          .filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
      : item.changes && typeof item.changes === 'object'
        ? Object.keys(item.changes as Record<string, unknown>)
        : []
    const paths = brutes.map((path) => executionEvidencePath(path, executionCwd))
    return {
      diff: (typeof item.changes === 'string'
        ? item.changes
        : JSON.stringify(item.changes ?? {}, null, 2)
      ).slice(0, 20_000),
      // fix-ok: joindre deux chemins créait un troisième fichier lors du contrôle des retouches.
      // Le libellé de la liste est construit uniquement à l'affichage.
      path: paths.length === 1 ? paths[0] : undefined,
      paths: paths.length ? paths : undefined,
      ...(typeof item.changes === 'string'
        ? {
            writtenLineFingerprints: addedLineFingerprintsFromUnifiedDiff(item.changes)
          }
        : {})
    }
  }
  return {}
}

/**
 * Transforme un événement outil Codex en preuves, aussi bien pendant le stream qu'après un crash.
 * Garder cette projection unique évite qu'une reprise accepte le texte terminal mais perde les
 * mutations/vérifications qui ouvrent le gate.
 */
export function codexExecutionEvidenceFromItem(
  item: CodexExecItem,
  executionCwd?: string
): ExecutionEvidence[] {
  if (
    !item.type ||
    item.type === 'agent_message' ||
    item.type === 'reasoning' ||
    estAvisDuContournementDesControles(item)
  )
    return []
  const command = item.command ?? ''
  const ok =
    item.type === 'file_change'
      ? item.status !== 'failed'
      : item.type === 'command_execution'
        ? item.exit_code === 0 && item.status !== 'failed'
        : item.status !== 'failed'
  const kind = codexExecutionEvidenceKind(item)
  const summary =
    item.type === 'command_execution'
      ? `${item.command ?? ''}\nexit=${item.exit_code ?? 'unknown'}\n${item.aggregated_output ?? ''}`
      : JSON.stringify(item.changes ?? item)
  const evidence: ExecutionEvidence[] = [
    {
      type: item.type,
      kind,
      status: item.status ?? 'completed',
      ok,
      summary: summary.slice(-4_000),
      ...structuredEvidenceFields(item, executionCwd)
    }
  ]
  const embeddedVerification =
    kind === 'mutation' &&
    /\b(ReadAllText|ReadAllBytes|Get-Content|Test-Path)\b[\s\S]*\b(if|throw|Compare-Object)\b/i.test(
      command
    )
  if (embeddedVerification) {
    evidence.push({
      type: item.type,
      kind: 'verification',
      status: item.status ?? 'completed',
      ok,
      summary: summary.slice(-4_000)
    })
  }
  return evidence
}

export interface CodexExecSpec {
  executable: string
  args: string[]
  cwd: string
}

/** Sous-chemin de l'entrypoint Node du paquet npm `@openai/codex`. */
export const CODEX_PACKAGE_ENTRY = join('node_modules', '@openai', 'codex', 'bin', 'codex.js')

/**
 * Sous Windows, le wrapper `codex.js` relance le binaire natif sans `windowsHide` : chaque fan-out
 * recrée alors un `conhost.exe` visible. On résout le même binaire que le wrapper afin de le lancer
 * directement avec les drapeaux du runner survivable.
 */
export function codexNativeBinaryFromEntrypoint(
  entrypoint: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  exists: (path: string) => boolean = existsSync
): string | undefined {
  if (platform !== 'win32') return undefined
  const target =
    arch === 'x64'
      ? { packageName: '@openai/codex-win32-x64', triple: 'x86_64-pc-windows-msvc' }
      : arch === 'arm64'
        ? { packageName: '@openai/codex-win32-arm64', triple: 'aarch64-pc-windows-msvc' }
        : undefined
  if (!target) return undefined

  const packageRoot = dirname(dirname(entrypoint))
  const nativeFrom = (vendorRoot: string): string =>
    join(vendorRoot, target.triple, 'bin', 'codex.exe')
  const conventional = nativeFrom(
    join(packageRoot, 'node_modules', ...target.packageName.split('/'), 'vendor')
  )
  if (exists(conventional)) return conventional

  try {
    const packageJson = createRequire(entrypoint).resolve(`${target.packageName}/package.json`)
    const resolved = nativeFrom(join(dirname(packageJson), 'vendor'))
    if (exists(resolved)) return resolved
  } catch {
    // Installation sans dépendance native résoluble : le wrapper produira son erreur habituelle.
  }

  const bundled = nativeFrom(join(packageRoot, 'vendor'))
  return exists(bundled) ? bundled : undefined
}

/**
 * Environnement du processus Codex : hérité, puis les clés du coffre (sans celles qui feraient passer
 * `codex exec` en facturation à la clé, voir `EXCLUSIONS_COFFRE`), puis les variables du run
 * (`execution.agentEnv`, ex. le fil AUTOWIN_CONVERSATION_ID), puis Python en UTF-8 (`ENV_PYTHON`).
 * Coffre vide et sans variable de run, rien d'autre ne change dans l'héritage.
 */
export function environnementCodex(
  base: NodeJS.ProcessEnv,
  agentEnv?: Record<string, string>,
  envDuCompte?: Record<string, string>
): NodeJS.ProcessEnv {
  // Le compte ChatGPT de l'appel d'abord (son `CODEX_HOME`, l'actif par défaut) : une clé du coffre ou
  // l'env d'agent passe devant.
  return {
    ...withCodexAccountEnv(base, envDuCompte),
    ...envDuCoffre('codex'),
    ...(agentEnv ?? {}),
    ...ENV_PYTHON
  }
}

export function codexExecSpec(
  cwd: string,
  model: string,
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access',
  reasoningEffort?: string,
  appData = process.env.APPDATA,
  entrypointExists: (path: string) => boolean = existsSync,
  // Souveraineté contexte : Autowin plie LUI-MÊME le fichier projet (AGENTS.md…) dans le system.
  // On coupe donc l'auto-load AGENTS.md du CLI Codex (`project_doc_max_bytes=0`) → source UNIQUE,
  // pas de double-chargement. Switch explicite (défaut ON) ; le repasser à false rendrait la main au CLI.
  suppressProjectDoc = true,
  /**
   * Options de ce seul appel : images jointes, outils Autowin servis (`optionsMcpCodex`), et la
   * relecture des contrôles personnels levée quand `verifierControlesCodex` les a tous reconnus.
   */
  extras: {
    images?: readonly string[]
    config?: readonly string[]
    controlesVerifies?: VerdictControlesCodex
    fastMode?: boolean
    /** Garde la session sur le disque, pour pouvoir la reprendre si le modèle se tait. */
    garderLaSession?: boolean
    /** Reprend cette session au lieu d'en ouvrir une. */
    reprendre?: string
  } = {}
): CodexExecSpec {
  const controles = extras.controlesVerifies
  const commonArgs = [
    'exec',
    '--json',
    ...(extras.garderLaSession ? [] : ['--ephemeral']),
    // Un fil de chat peut travailler dans un dossier hors git, que `codex exec` refuse sinon.
    '--skip-git-repo-check',
    /*
     * L'ÉQUIVALENT DE `--strict-mcp-config` CHEZ CLAUDE. Sans lui, l'agent charge les plugins du poste.
     * Mesuré le 2026-10-31 : pour écrire un simple fichier, `gpt-6-luna` a ouvert
     * `cua_repl`, le Computer Use de l'application Codex, qui pilote le VRAI écran de l'utilisateur.
     * La session du CLI, elle, reste lue : cette option n'écarte que `config.toml`.
     */
    '--ignore-user-config',
    /*
     * La validation des contrôles personnels vit dans ce `config.toml` écarté : sans cette option, la
     * garde npm de `hooks.json` ne tourne pas, et rien ne le signale (mesuré le 2026-11-06, Codex
     * 0.166.0). Elle fait tourner TOUS les contrôles activés sans relecture : jamais sans vérification.
     */
    ...(controles?.contourner ? ['--dangerously-bypass-hook-trust'] : []),
    // --ignore-user-config ne vise que le compte actif. Exclure le profil des sources de projet
    // pour cet appel en conservant la politique habituelle des dossiers sans décision de confiance.
    // Sinon « untrusted » exige une confirmation même pour écrire un fichier ordinaire en chat.
    // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/loader/mod.rs#L1110-L1144
    // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/config/mod.rs#L3992-L4004
    // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/protocol/src/protocol.rs#L1090-L1099
    ...(controles?.profilAIsoler
      ? [
          '-c',
          `projects={${JSON.stringify(controles.profilAIsoler)}={trust_level="untrusted"}}`,
          '-c',
          'approval_policy="on-request"'
        ]
      : []),
    // Sans `config.toml`, plus aucune commande ne passe sous Windows, même une lecture (mesuré le
    // 2026-10-31) : ce réglage vivait dans la configuration du poste.
    '-c',
    'windows.sandbox="unelevated"',
    '--sandbox',
    sandbox,
    '--cd',
    cwd,
    '--model',
    model,
    // Une par `--image` : l'option accepte plusieurs valeurs et avalerait sinon le `-` final.
    ...(extras.images ?? []).flatMap((image) => ['--image', image]),
    ...(extras.config ?? []),
    ...(suppressProjectDoc ? ['-c', 'project_doc_max_bytes=0'] : []),
    /*
     * RECHERCHE WEB VIVE — la consigne injectee dans CHAQUE phase promet WebFetch/WebSearch « sur
     * toutes les branches ». Cote Codex, c'etait faux : rien n'activait l'outil, donc une branche
     * Codex devinait la ou une branche Claude allait lire.
     *
     * Mesure du 2026-09-09 sur le binaire installe (codex-cli 0.151.0) : `--search` — la voie
     * suggeree par le reperage — est REFUSEE par ce sous-programme (« unexpected argument '--search'
     * found ») ; c'est une option de `codex`, pas de `codex exec`. La cle de configuration, elle,
     * est acceptee. On passe donc par elle.
     */
    '-c',
    'tools.web_search=true',
    ...(reasoningEffort ? ['-c', `model_reasoning_effort="${reasoningEffort}"`] : []),
    // https://learn.chatgpt.com/docs/config-file/config-reference — le CLI traduit fast en priority.
    // --ephemeral et --ignore-user-config : sans demande, le prochain exec repart en Standard.
    ...(extras.fastMode === true ? ['-c', 'service_tier="fast"'] : []),
    // Après `--sandbox` et `--cd` : `codex exec resume` ne les connaît pas (codex-cli 0.180.0).
    ...(extras.reprendre ? ['resume', extras.reprendre] : []),
    '-'
  ]
  const launcher = codexLauncher(appData, entrypointExists)
  return { executable: launcher.executable, cwd, args: [...launcher.prefixArgs, ...commonArgs] }
}

/** Le CLI n'est pas installé : cas NORMAL sur un poste sans ChatGPT, distinct d'un CLI en panne. */
export class CodexCliIntrouvable extends Error {}

/** Au-delà, Windows refuse de lancer un programme sans le préfixe long (`CreateProcess`). */
const LONGUEUR_MAX_CHEMIN_WINDOWS = 259

/**
 * Le compagnon de `codex.exe`, par lequel passent TOUS les outils du modèle.
 *
 * Mesuré le 2026-10-31 avec le Node de winget : `codex.exe` à 248 caractères se lance,
 * `codex-code-mode-host.exe` à 264 rend ENOENT. Le modèle répondait, mais sans aucun outil, et une
 * jonction vers un chemin court n'y change rien : le CLI la résout. Mieux vaut refuser ce poste en
 * donnant le geste que proposer un agent qui ne peut rien faire.
 */
function assertCompagnonLancable(binaire: string, platform: NodeJS.Platform): void {
  const compagnon = join(dirname(binaire), 'codex-code-mode-host.exe')
  if (platform !== 'win32' || compagnon.length <= LONGUEUR_MAX_CHEMIN_WINDOWS) return
  throw new CodexCliIntrouvable(
    `Codex CLI installé dans un dossier trop long pour Windows (${compagnon.length} caractères, ${LONGUEUR_MAX_CHEMIN_WINDOWS} au plus) : ses outils ne démarreraient pas. Installe-le à l'emplacement standard : npm i -g --prefix "%APPDATA%\\npm" @openai/codex`
  )
}

/**
 * OÙ EST LE CLI CODEX ? — résolution UNIQUE, partagée par `codex exec` (ci-dessus) et par le listing
 * des modèles (`codex-model-source.ts`). Avant le 2026-10-31, le listing avait sa propre
 * copie qui ne cherchait que sous `%APPDATA%\npm` : sur ce poste le CLI vit dans le préfixe npm du
 * Node de winget, donc `codex exec` le trouvait et le catalogue, lui, restait vide.
 */
export function codexLauncher(
  appData = process.env.APPDATA,
  // Rejouée à chaque relevé de modèles et de quotas : jusqu'à 37 s de fenêtre figée sur un disque saturé.
  entrypointExists: (path: string) => boolean = existeGarde,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  // L'environnement se passe en paramètre : un test qui réécrit process.env.PATH casse ses voisins du worker.
  environnement: NodeJS.ProcessEnv = process.env
): { executable: string; prefixArgs: string[] } {
  const explicitBinary = environnement.CODEX_BIN
  if (explicitBinary) return { executable: explicitBinary, prefixArgs: [] }
  // Le prefixe npm n'est PAS toujours celui de %APPDATA% (npm prefix configure, pnpm, volta, install
  // machine) : chercher aussi dans le PATH. Un chemin en dur unique faisait echouer le fan-out scout
  // avec « Codex CLI introuvable » (observe le 2026-07-29) alors que le CLI etait bien installe.
  const env: NodeJS.ProcessEnv = { ...environnement }
  if (appData) env.APPDATA = appData
  else delete env.APPDATA
  const entrypoint = findNpmGlobalFile(CODEX_PACKAGE_ENTRY, { env, exists: entrypointExists })
  if (!entrypoint) {
    throw new CodexCliIntrouvable(
      `Codex CLI introuvable : ni sous le dossier npm de %APPDATA%, ni dans le PATH (${CODEX_PACKAGE_ENTRY}). Definis CODEX_BIN pour le designer explicitement.`
    )
  }
  const nativeBinary = codexNativeBinaryFromEntrypoint(entrypoint, platform, arch, entrypointExists)
  if (nativeBinary) {
    assertCompagnonLancable(nativeBinary, platform)
    return { executable: nativeBinary, prefixArgs: [] }
  }
  return { executable: 'node', prefixArgs: [entrypoint] }
}

/**
 * QUEL CODEX AUTHENTIFIER ? Celui que les tours lancent (`codexLauncher`) : le binaire natif, ou à
 * défaut le raccourci `codex.cmd` que npm pose à la racine du même préfixe
 * (`<préfixe>\node_modules\@openai\codex\bin\codex.js` → `<préfixe>\codex.cmd`). `undefined` = rien
 * de lançable : « Se reconnecter » installe alors Codex avant la connexion (`planProviderLogin`).
 */
export function binaireCodexPourConnexion(
  lanceur: () => { executable: string; prefixArgs: string[] } = codexLauncher,
  exists: (path: string) => boolean = existsSync
): string | undefined {
  let resolu: { executable: string; prefixArgs: string[] }
  try {
    resolu = lanceur()
  } catch {
    return undefined
  }
  if (resolu.prefixArgs.length === 0) return resolu.executable
  const prefixe = dirname(dirname(dirname(dirname(dirname(resolu.prefixArgs[0])))))
  const raccourci = join(prefixe, 'codex.cmd')
  return exists(raccourci) ? raccourci : undefined
}

/**
 * LE CLI A-T-IL UNE SESSION ? La réponse vient de lui (`codex login status` : code 0 et « Logged in
 * using ChatGPT », mesuré le 2026-10-31), jamais d'une lecture de son fichier de jetons.
 */
export function codexCliConnecte(spawnFn: typeof spawn = spawn): Promise<boolean> {
  let lanceur: ReturnType<typeof codexLauncher>
  try {
    lanceur = codexLauncher()
  } catch {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    const child = spawnFn(lanceur.executable, [...lanceur.prefixArgs, 'login', 'status'], {
      stdio: 'ignore',
      windowsHide: true,
      // La session du compte ChatGPT actif, celle que les tours utiliseront.
      env: withCodexAccountEnv(process.env)
    })
    child.once('error', () => resolve(false))
    child.once('close', (code) => resolve(code === 0))
  })
}

/** Ce que Claude Code laisse à un serveur MCP pour démarrer. */
const DEMARRAGE_SERVEUR_MCP_S = 30

/**
 * LES OUTILS AUTOWIN SUR LE CANAL DU CLI CODEX — l'équivalent de `--mcp-config` chez Claude.
 *
 * `skillNodeTools.mcpConfig` est écrit au format de Claude ; il est traduit ici en options `-c`. Le
 * jeton du serveur ne passe JAMAIS sur la ligne de commande, lisible par tout processus du poste :
 * il part dans l'environnement de cet appel, et le CLI l'y relit par `env_http_headers`.
 * `default_tools_approval_mode` : sans lui, `codex exec` n'a personne à qui demander l'accord et
 * chaque appel d'outil serait annulé (mesuré le 2026-10-31).
 *
 * Les serveurs déclarés par l'utilisateur dans les réglages s'y ajoutent, comme chez Claude et agy.
 * Leurs variables suivent le même chemin que le jeton, sous leur propre nom (`env_vars`), le seul que
 * Codex sache transmettre : un serveur dont une variable changerait celles de Codex est donc écarté,
 * et `ecartes` dit pourquoi.
 */
export function optionsMcpCodex(
  outils: NonNullable<SendOptions['skillNodeTools']>,
  serveursUtilisateur: readonly ServeurMcpUtilisateur[] = serveursMcpActifs(),
  envDuPoste: NodeJS.ProcessEnv = process.env
): {
  config: string[]
  env: Record<string, string>
  ecartes: string[]
} {
  const config: string[] = []
  const env: Record<string, string> = {}
  const ecartes: string[] = []
  const servis = (outils.sansServeursUtilisateur ? [] : serveursUtilisateur).filter((s) => {
    if (!s.actif) return false
    const genante = Object.entries(s.env).find(
      ([nom, valeur]) =>
        /^(?:CODEX|OPENAI)_/i.test(nom) || (env[nom] ?? envDuPoste[nom] ?? valeur) !== valeur
    )
    if (genante) {
      ecartes.push(
        `Serveur d’outils « ${s.nom} » non branché : sa variable ${genante[0]} changerait celle de ChatGPT.`
      )
      return false
    }
    Object.assign(env, s.env)
    return true
  })
  if (servis.length > 0) {
    // Sans ce délai, Codex n'attend les serveurs qu'une seconde : un serveur qui en met quatre à
    // démarrer est absent du tour, sans un mot (mesuré sur 0.177.4). `uvx` en met souvent plus.
    config.push('-c', `mcp_optional_startup_grace_ms=${DEMARRAGE_SERVEUR_MCP_S * 1000}`)
  }
  const { mcpServers } = JSON.parse(fusionnerServeursMcp(outils.mcpConfig, servis).config) as {
    mcpServers: Record<
      string,
      | { url: string; headers?: Record<string, string> }
      | { command: string; args: string[]; env: Record<string, string> }
    >
  }
  for (const [nom, serveur] of Object.entries(mcpServers)) {
    config.push('-c', `mcp_servers.${nom}.default_tools_approval_mode="approve"`)
    if ('command' in serveur) {
      config.push('-c', `mcp_servers.${nom}.command=${JSON.stringify(serveur.command)}`)
      config.push('-c', `mcp_servers.${nom}.args=${JSON.stringify(serveur.args)}`)
      config.push('-c', `mcp_servers.${nom}.env_vars=${JSON.stringify(Object.keys(serveur.env))}`)
      config.push('-c', `mcp_servers.${nom}.startup_timeout_sec=${DEMARRAGE_SERVEUR_MCP_S}`)
      continue
    }
    config.push('-c', `mcp_servers.${nom}.url=${JSON.stringify(serveur.url)}`)
    const enTetes = Object.entries(serveur.headers ?? {}).map(([enTete, valeur], rang) => {
      const variable = `AUTOWIN_MCP_${nom.toUpperCase()}_${rang}`
      env[variable] = valeur
      return `${JSON.stringify(enTete)}=${JSON.stringify(variable)}`
    })
    if (enTetes.length > 0) {
      config.push('-c', `mcp_servers.${nom}.env_http_headers={${enTetes.join(',')}}`)
    }
  }
  return { config, env, ecartes }
}

/**
 * LE CONTRAT D'EXÉCUTION D'UN APPEL SANS RUN : un tour de chat, ou un test de connexion.
 *
 * Un tour de chat travaille dans le dossier de son fil, avec les mêmes droits que Claude dans le chat
 * et qu'une phase de run qui modifie du code (`orchestrator.ts`). `workspace-write` n'est pas une
 * option sous Windows : mesuré le 2026-10-31, il refuse TOUTE commande (« cannot enforce split
 * writable root sets »). Tout appel sans fil (le bouton « Tester »), comme un tour de surveillance,
 * reste en lecture seule : il n'a rien à écrire.
 */
export function contratHorsRun(opts: SendOptions): NonNullable<SendOptions['execution']> {
  const fil = opts.conversationId?.trim()
  return {
    cwd: opts.workspaceCwd?.trim() || process.env[AUTOWIN_WORKSPACE_ENV]?.trim() || process.cwd(),
    sandbox:
      fil && opts.toolProfile !== 'watchdog-read-only' && opts.toolProfile !== 'lecture-seule'
        ? 'danger-full-access'
        : 'read-only',
    ...(fil ? { agentEnv: { AUTOWIN_CONVERSATION_ID: fil } } : {})
  }
}

function actionCodex(
  item: CodexExecItem,
  cwd: string
): { outil: string; cible?: string } | undefined {
  if (item.type === 'command_execution') {
    // Le CLI préfixe chaque commande Windows du chemin complet de PowerShell.
    // Seule la ligne du chat perd ce préfixe, la preuve garde la commande brute.
    const commande = item.command?.trim() ?? ''
    const ps =
      /^(?:"(?:[^"]*[\\/])?(?:powershell|pwsh)\.exe"|(?:powershell|pwsh)(?:\.exe)?) (?:-NoProfile )?-(?:Command|c) (.+)$/is.exec(
        commande
      )
    if (!ps) return { outil: 'Terminal', cible: commande }
    return { outil: 'PowerShell', cible: ps[1]!.replace(/^(['"])(.*)\1$/s, '$2') }
  }
  if (item.type === 'file_change')
    return { outil: 'apply_patch', cible: structuredEvidenceFields(item, cwd).path }
  if (item.type === 'web_search') return { outil: 'WebSearch', cible: item.query }
  // Le nom complet permet au pilote d'écarter les outils qui ont déjà leur carte.
  if (item.type === 'mcp_tool_call' && item.server && item.tool)
    return { outil: `mcp__${item.server}__${item.tool}` }
  return undefined
}

/** Un départ puis une fin comme chez Claude. Seule la fin constitue une preuve. */
function suiviActionsCodex(cwd: string, emettre?: (chunk: StreamChunk) => void) {
  const ouvertes = new Map<string, { outil: string; debut: number; annoncee: boolean }>()
  const annoncer = (outil: string, cible: string): void => {
    const entiere = String(redactTrace(cible)).trim()
    const courte = entiere.slice(0, 120).replace(/[\r\n]+/g, ' ')
    emettre?.({
      delta: '',
      status: courte ? `${outil} · ${courte}` : outil,
      ...(entiere !== courte ? { statusTarget: entiere } : {})
    })
  }
  return (item: CodexExecItem, ok?: boolean): void => {
    const id = item.id
    const depart = id ? ouvertes.get(id) : undefined
    if (ok === undefined) {
      if (!id || depart) return
      const action = actionCodex(item, cwd)
      if (!action) return
      // Le journal associe une fin à son outil. Deux commandes simultanées
      // peuvent finir dans l'ordre inverse, voire avec une durée identique.
      const occupes = new Set(Array.from(ouvertes.values(), (a) => a.outil))
      let outil = action.outil
      for (let n = 2; occupes.has(outil); n++) outil = `${action.outil}_${n}`
      // Le CLI ne livre parfois la requête web qu'avec le résultat.
      const annoncee = item.type !== 'web_search' || Boolean(action.cible)
      ouvertes.set(id, { outil, debut: Date.now(), annoncee })
      if (annoncee) annoncer(outil, action.cible ?? '')
      return
    }

    const issue = ok ? 'terminé' : 'échoué'
    if (!id || !depart) {
      // Ancien flux sans départ : une seule ligne, sans inventer de durée.
      const action = actionCodex(item, cwd)
      if (!action) return
      const cible = String(redactTrace(action.cible ?? '')).replace(/[\r\n]+/g, ' ')
      emettre?.({ delta: '', status: `${action.outil} ${issue}${cible ? ` - ${cible}` : ''}` })
      return
    }
    ouvertes.delete(id)
    if (!depart.annoncee) annoncer(depart.outil, item.query ?? '')
    const duree = dureeLisible((Date.now() - depart.debut) / 1000)
    emettre?.({ delta: '', status: `${depart.outil} ${issue} - ${duree}` })
    if (!ok && item.aggregated_output) {
      const erreur = ligneDErreurDAction(depart.outil, String(redactTrace(item.aggregated_output)))
      if (erreur) emettre?.({ delta: '', status: erreur })
    }
  }
}

function estTourDeChat(opts: SendOptions): boolean {
  return Boolean(opts.conversationId?.trim()) && !opts.execution
}

function demanderResume(opts: SendOptions): boolean {
  return estTourDeChat(opts) && opts.reasoningEffort !== 'none'
}

async function runCodexExec(
  messages: Message[],
  opts: SendOptions,
  model: string,
  // Relais LIVE de la progression. Sans lui, l'adaptateur absorbait tout le grain fin du CLI et ne
  // rendait la main qu'a la fin : la carte du fil restait muette pendant TOUT l'appel (2026-08-22).
  onProgress?: (chunk: StreamChunk) => void
): Promise<SendResult> {
  if (opts.signal?.aborted) throw abortFailure('codex exec', opts.signal)
  const execution = opts.execution ?? contratHorsRun(opts)
  // Les pièces jointes du dernier message, comme chez Claude : les images partent par `--image`, le
  // reste se lit depuis son chemin. Sans ça, un chat par le CLI les perdait sans le dire.
  const dernierMessage = [...messages].reverse().find((message) => message.role === 'user')
  const pieces = dernierMessage?.attachments?.length
    ? materializeClaudeAttachments(
        dernierMessage.attachments,
        'Les images sont jointes à ce message ; ouvre les autres fichiers depuis ces chemins si nécessaire.'
      )
    : undefined
  const images = pieces?.paths.filter(
    (_chemin, rang) => dernierMessage?.attachments?.[rang]?.kind === 'image'
  )
  try {
    return await executerCodex(messages, opts, execution, model, pieces, images, onProgress)
  } finally {
    await pieces?.cleanup()
  }
}

async function executerCodex(
  messages: Message[],
  opts: SendOptions,
  execution: NonNullable<SendOptions['execution']>,
  model: string,
  pieces: ReturnType<typeof materializeClaudeAttachments> | undefined,
  images: readonly string[] | undefined,
  onProgress?: (chunk: StreamChunk) => void
): Promise<SendResult> {
  const mcp = opts.skillNodeTools ? optionsMcpCodex(opts.skillNodeTools) : undefined
  for (const avis of mcp?.ecartes ?? []) onProgress?.({ delta: '', reasoning: `⚠️ ${avis}` })
  const mutationBefore =
    execution.causallyIsolated && execution.sandbox !== 'read-only'
      ? await captureWorkspaceMutationSnapshot(execution.cwd, execution.causalWatchPaths)
      : undefined
  if (opts.signal?.aborted) throw abortFailure('codex exec', opts.signal)
  // Vérifier le fichier du compte qui part réellement, même si le compte actif change entre deux attentes.
  const envDuCompte = codexEnvDeLAppel(opts.compteImpose)
  const env = environnementCodex(process.env, { ...execution.agentEnv, ...mcp?.env }, envDuCompte)
  // Seul le compte actif voit ses contrôles remis à jour (démarrage, bascule). Un compte imposé qui n'a
  // jamais été actif depuis leur dernier changement serait refusé par `verifierControlesCodex`.
  if (envDuCompte) recopierControlesCodex(envDuCompte[VARIABLE_COMPTE_CODEX])
  const npm =
    gardeNpmCodex() ??
    gardeNpmDuDepot(dossierModAutowin([typeof __dirname === 'string' ? __dirname : undefined]))
  const verifier = (): { script: string; controles: VerdictControlesCodex } => {
    const controles = verifierControlesCodex({
      fichierHooks: fichierHooksCodex(env),
      script: npm,
      cwd: execution.cwd,
      lectureSeule: execution.sandbox === 'read-only',
      // La liste de confiance reste propre au poste, hors du dépôt.
      controlesDeConfiance: join(autowinAppDataRoot(), FICHIER_CONTROLES_DE_CONFIANCE)
    })
    if (controles.contourner && npm) return { script: npm, controles }
    throw new ProviderCallError(
      `Lancement de Codex refusé — ${controles.avertissement ?? 'protections indisponibles'}.`,
      { retryable: false }
    )
  }
  // Le découpage d’une tâche peut appeler Bash en lecture seule, sans identifiant de conversation.
  const { script: scriptVerifie } = verifier()
  const copieALaDemande =
    execution.sandbox !== 'read-only'
      ? await armerCopieALaDemandeDuCli({ conversationId: opts.conversationId, cwd: execution.cwd })
      : undefined
  // Hors run, `opts` ne porte pas le contrat (`estTourDeChat` s'y fie) : le passer explicitement.
  const gardes = await armerGardesCodex({ ...opts, execution }, scriptVerifie).catch((erreur) => {
    copieALaDemande?.arreter()
    throw erreur
  })
  let arreterVeille: (() => void) | undefined
  let arreterAttentes: (() => void) | undefined
  return await new Promise<SendResult>((resolvePromise, reject) => {
    if (opts.signal?.aborted) throw abortFailure('codex exec', opts.signal)
    // fix-ok: un contrôle inconnu ajouté pendant la préparation échappe à la première vérification.
    const { controles } = verifier()
    const droit = opts.fastMode === true ? droitFastCodex(model, opts, 'codex-exec') : undefined
    const garderLaSession = agirPermis()
    const reprendre = opts.relanceDuMuet ? opts.resumeSessionId : undefined
    const spec = codexExecSpec(
      execution.cwd,
      model,
      execution.sandbox,
      opts.reasoningEffort,
      undefined,
      undefined,
      undefined,
      {
        images,
        // https://learn.chatgpt.com/docs/config-file/config-reference#model_reasoning_summary
        // L'effort seul laisse le résumé à « none » sur le modèle du chat.
        config: [
          ...(mcp?.config ?? []),
          ...(demanderResume(opts) ? ['-c', 'model_reasoning_summary="detailed"'] : []),
          ...gardes.config
        ],
        controlesVerifies: controles,
        fastMode: Boolean(droit),
        garderLaSession,
        reprendre
      }
    )
    const prompt = [
      // La session reprise porte déjà les consignes.
      reprendre ? undefined : opts.system,
      ...messages.filter((message) => message.role !== 'system').map((m) => m.content),
      pieces?.promptSuffix.trim()
    ]
      .filter(Boolean)
      .join('\n\n')
    opts.observePrompt?.({
      provider: 'codex',
      model,
      transport: `Codex CLI exec JSONL · ${execution.sandbox}`,
      system: opts.system,
      messages: messages.filter((message) => message.role !== 'system'),
      options: {
        argv: spec.args[0] === 'exec' ? spec.args : spec.args.slice(1),
        fastModeRequested: Boolean(droit),
        cwd: spec.cwd,
        sandbox: execution.sandbox
      },
      limitation:
        'Arguments exacts remis au CLI Codex ; ses instructions internes ne sont pas exposées.'
    })
    assertArgvWithinLimit('codex exec', spec.args) // le prompt part sur stdin ; garde anti-régression
    const spawnToken = randomUUID()
    execution.onSpawnIntent?.(spawnToken, true)
    // Lancement par la couche COMMUNE : sortie vers un journal fichier, processus detache. Avant,
    // codex lancait en pipes non detaches — son travail mourait avec l'app, contrairement a claude.
    const run = spawnSurvivable({
      bin: spec.executable,
      args: spec.args,
      cwd: spec.cwd,
      runId: spawnToken,
      stdin: prompt,
      // Le fil du run (AUTOWIN_CONVERSATION_ID) : hdesk-lancer.ps1 le lit pour la petite TV.
      env: {
        ...env,
        ...(opts.conversationId?.trim() ? { AUTOWIN_FIL_DU_CHAT: opts.conversationId.trim() } : {}),
        ...envDesBrouillonsAPoser(opts.conversationId),
        ...copieALaDemande?.env
      },
      onJournalPrepared:
        (execution.onJournal ?? opts.onJournal)
          ? (journalPath) => (execution.onJournal ?? opts.onJournal)?.(spawnToken, journalPath)
          : undefined
    })
    const child = run.child
    const arreterCli = (): void => killEscalate(child, { relais: run.relais })
    let coupe = false
    arreterVeille = gardes.surveillerCoupe((erreur) => {
      if (erreur) reject(erreur)
      else coupe = true
      arreterCli()
    })
    const childPid = child.pid
    if (childPid) {
      if (execution.onSpawned) execution.onSpawned(spawnToken, childPid)
      else {
        execution.onProcess?.(childPid, true)
        execution.onSpawnIntent?.(spawnToken, false)
      }
    }
    let stderr = ''
    let lastStructuredError = ''
    let finalText = ''
    const reasoningFragments: string[] = []
    const chat = estTourDeChat(opts)
    const suivreAction = chat ? suiviActionsCodex(spec.cwd, onProgress) : undefined
    let paragrapheCommence = false
    // Le chat concatène les fragments tels quels. Chaque élément du CLI est déjà
    // un paragraphe entier, contrairement aux fragments de texte de Responses.
    const relayerParagraphe = (texte: string): void => {
      if (!texte.trim()) return
      onProgress?.({
        delta: '',
        reasoning: paragrapheCommence && chat ? `\n\n${texte}` : texte,
        ...(chat ? { paragrapheComplet: true } : {})
      })
      paragrapheCommence = true
    }
    let sessionId: string | undefined
    let closed = false
    let tourEchoue = false
    let usage: SendResult['usage']
    const executionEvidence: ExecutionEvidence[] = []
    /** Rend la réponse reçue ; seul le premier appel compte, une promesse ne se règle qu'une fois. */
    const conclure = async (): Promise<void> => {
      if (!finalText.trim()) {
        reject(new Error('codex exec terminé sans message final'))
        return
      }
      if (mutationBefore) {
        await appendWorkspaceMutationEvidence(mutationBefore, spec.cwd, executionEvidence)
      }
      attestIsolatedVerificationEvidence(
        executionEvidence,
        execution.causallyIsolated === true,
        execution.learningOracles
      )
      const artifacts = artifactsFromExecutionEvidence(executionEvidence, {
        provider: 'codex',
        model,
        workspaceRoot: spec.cwd
      })
      resolvePromise({
        text: finalText,
        provider: 'codex',
        sessionId,
        systemInjected: Boolean(opts.system),
        usage,
        executionEvidence,
        thinking: joinThinking(reasoningFragments),
        artifacts: artifacts.length ? artifacts : undefined
      })
    }
    // Anti-blocage : watchdog inactivité + cap total → kill en escalade + REJET (idempotent) même si
    // l'event `close` ne tire jamais (zombie). Remplace l'ancien kill-total-30min sans filet de rejet.
    // Plus de cap de durée totale (supprimé le 2026-09-20, voir `watchdog.ts`) : seul le SILENCE
    // prolongé tue le process.
    const watchdog = createStreamWatchdog({
      inactivityMs: REGLAGES_ATTENTES.filetDuFluxMs,
      couvert: () => attentes.couvre(),
      onTrip: (reason) => {
        arreterCli()
        // Ne pas jeter ce qui a déjà été produit : mesuré le 2026-08-12, un appel de
        // 21 minutes a été tué après 5 min de silence, emportant texte, preuves et usage déjà
        // accumulés. Le watchdog reste souverain sur la MORT du process, pas sur la destruction
        // du travail.
        const issue = salvageOnWatchdogTrip(reason, { finalText, executionEvidence })
        if (issue.kind === 'failed') {
          reject(issue.error)
          return
        }
        resolvePromise({
          ...issue.result,
          provider: 'codex',
          sessionId,
          systemInjected: Boolean(opts.system),
          usage,
          thinking: joinThinking(reasoningFragments)
        })
      }
    })
    execution.registerTermination?.((reason) => {
      arreterCli()
      reject(new Error(reason))
    })
    opts.signal?.addEventListener('abort', () => {
      arreterCli()
      // La RAISON de l'abort vient du superviseur (« budget duree depasse », « Budget USD
      // depasse », …) et le tampon porte le dernier evenement d'erreur du provider. Les jeter
      // laissait l'utilisateur — et l'agent — devant « annulé » sans cause (mesure du 2026-08-18).
      reject(
        abortFailure('codex exec', opts.signal, {
          lastStructuredError,
          stderr
        })
      )
    })
    // La couche commune livre des lignes COMPLÈTES (elle garde en tampon une ligne partielle) :
    // le découpage manuel disparaît, le traitement par ligne reste identique.
    const attentes = suivreLesAttentes({
      provider: 'codex',
      cle: spawnToken,
      pidCli: childPid,
      fil: opts.conversationId?.trim() || filDuLancement(env),
      dossierDuTour: spec.cwd,
      emettre: (status) => onProgress?.({ delta: '', status }),
      relance: opts.relanceDuMuet,
      agir: (silence) => {
        if (closed) return
        arreterCli()
        if (silence.cause === 'resultat-ecrit') {
          if (tourEchoue) reject(codexStructuralFailure(new Error(lastStructuredError)))
          else void conclure().catch(reject)
          return
        }
        const muet = new ModeleMuet({
          provider: 'codex',
          silence,
          session: garderLaSession ? sessionId : undefined,
          texte: finalText,
          usage,
          modele: model,
          preuves: executionEvidence,
          pid: childPid
        })
        reject(muet)
      }
    })
    arreterAttentes = () => attentes.arreter()
    const handleLine = (line: string): void => {
      watchdog.beat() // activité → réarme l'inactivité
      attentes.lireLigne(line)
      {
        try {
          const event = JSON.parse(line) as Record<string, unknown>
          const eventStatus = typeof event.status === 'string' ? event.status : undefined
          if (/error|fail/i.test(String(event.type ?? '')) || eventStatus === 'failed') {
            lastStructuredError = JSON.stringify(event).slice(-4_000)
          }
          if (event.type === 'thread.started' && typeof event.thread_id === 'string')
            sessionId = event.thread_id
          tourEchoue = event.type === 'turn.failed'
          const item = event.item as (CodexExecItem & { text?: string; phase?: string }) | undefined
          if (event.type === 'item.started' && item) suivreAction?.(item)
          if (event.type === 'item.completed') {
            // Le CLI marque les messages d'avancement « commentary ». Seuls les anciens
            // messages sans phase doivent attendre le suivant pour savoir s'ils sont finaux.
            // https://github.com/openai/codex/blob/main/codex-rs/exec/src/event_processor_with_jsonl_output.rs
            if (item?.type === 'agent_message' && item.text) {
              if (finalText) relayerParagraphe(finalText)
              if (chat && item.phase === 'commentary') {
                relayerParagraphe(item.text)
                finalText = ''
              } else finalText = item.text
            } else if (item?.type === 'reasoning') {
              if (item.text) {
                reasoningFragments.push(item.text)
                // La liseuse est en texte simple. Seuls les titres Markdown sur leur
                // propre ligne perdent leurs marqueurs, jamais une expression « 2 ** 3 ».
                relayerParagraphe(
                  chat ? item.text.replace(/^\*\*([^*\r\n]+)\*\*$/gm, '$1') : item.text
                )
              }
            } else if (item?.type && !estAvisDuContournementDesControles(item)) {
              const itemEvidence = codexExecutionEvidenceFromItem(item, spec.cwd)
              executionEvidence.push(...itemEvidence)
              if (
                item.type === 'command_execution' &&
                item.command &&
                typeof item.exit_code === 'number'
              ) {
                try {
                  const tests = gardes.terminal(
                    item.command,
                    item.exit_code,
                    item.aggregated_output ?? ''
                  )
                  if (tests.length) onProgress?.({ delta: '', testsDuTerminal: tests })
                } catch (erreur) {
                  onProgress?.({
                    delta: '',
                    reasoning: `⚠️ Suivi des tests Codex indisponible : ${String(erreur)}`
                  })
                }
              }
              const ok = itemEvidence.every((entry) => entry.ok)
              if (!ok) lastStructuredError = JSON.stringify(event).slice(-4_000)
              if (suivreAction) suivreAction(item, ok)
              else {
                // Les cartes d'exécution n'ont qu'un fil de progression.
                const libelle = item.command?.trim() || item.type
                onProgress?.({ delta: '', reasoning: `${libelle} — ${ok ? 'terminé' : 'échec'}` })
              }
            }
          }
          if (event.type === 'turn.completed') {
            const measured = event.usage as
              | { input_tokens?: number; output_tokens?: number; cached_input_tokens?: number }
              | undefined
            if (measured) {
              usage = {
                inputTokens: measured.input_tokens ?? 0,
                outputTokens: measured.output_tokens ?? 0,
                cacheReadTokens: measured.cached_input_tokens
              }
            }
          }
        } catch {
          // Ligne non JSON : le journal melange stdout et stderr, donc c'est ICI qu'arrive le
          // diagnostic fatal du CLI. On la conserve, sinon un echec deviendrait muet.
          stderr += `${line}\n`
        }
      }
    }
    const tailSettled = run
      .tail(handleLine, { isComplete: () => closed, signal: opts.signal })
      .then(
        () => undefined,
        (error: unknown) => error
      )
    child.on('error', (error) => {
      watchdog.dispose()
      if (!childPid) execution.onSpawnIntent?.(spawnToken, false)
      reject(error)
    })
    child.on('close', async (code, signal) => {
      closed = true // le tail draine ce qui reste puis s'arrête
      const tailError = await tailSettled
      run.release()
      watchdog.dispose()
      if (childPid) execution.onProcess?.(childPid, false)
      if (tailError) {
        reject(codexStructuralFailure(tailError))
        return
      }
      if (coupe) {
        // La consigne est toujours en attente. Laisser le pilote reprendre avec le niveau demandé.
        resolvePromise({
          text: '',
          provider: 'codex',
          systemInjected: Boolean(opts.system),
          usage,
          executionEvidence
        })
        return
      }
      if (code !== 0) {
        const diagnostic = lastStructuredError || stderr.trim().slice(-800) || 'diagnostic-absent'
        const termination = [
          `exit-code=${code ?? 'null'}`,
          `signal=${signal ?? 'none'}`,
          `last-event=${lastStructuredError || 'none'}`,
          `stderr=${stderr.trim().slice(-800) || 'none'}`,
          `diagnostic=${diagnostic}`
        ].join('\n')
        const echec = codexStructuralFailure(new Error(`codex exec échec\n${termination}`))
        // Conserver la classification existante d'un quota épuisé.
        if (
          !(echec instanceof CodexStructuralFailure) &&
          signalerRefusCodex(droit, opts, diagnostic)
        ) {
          reject(new ProviderCallError(echec.message, { retryable: false }))
          return
        }
        reject(echec)
        return
      }
      await conclure()
    })
    // La couche commune remet le prompt par pipe, ou par fichier éphémère avec le relais Windows.
  }).finally(async () => {
    arreterAttentes?.()
    arreterVeille?.()
    copieALaDemande?.arreter()
    await gardes.nettoyer()
  })
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

/**
 * Efforts RÉELLEMENT acceptés par l'endpoint /responses codex — VÉRIFIÉ EN LIVE (2026-07-24) :
 * low/medium/high/xhigh/max → 200 ; minimal & ultra → 400 ; none → omettre `reasoning`.
 */
export const CODEX_VALID_EFFORTS: ReadonlySet<string> = new Set([
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
])

/**
 * Clampe l'effort d'Autowin vers le set accepté par la Responses API codex (cf. CODEX_VALID_EFFORTS).
 * `minimal`→`low` et `ultra`→`max` (les deux seuls rejetés en 400 ; on prend le voisin valide le plus
 * proche pour préserver l'intention). `none`/absent → undefined (on omet `reasoning`).
 */
export function codexApiEffort(effort: string | undefined): string | undefined {
  if (!effort || effort === 'none') return undefined
  if (effort === 'minimal') return 'low'
  if (effort === 'ultra') return 'max'
  return CODEX_VALID_EFFORTS.has(effort) ? effort : 'high'
}

/*
 * DEUX GROUPES, CHACUN COMPTE — meme regle que `materializeClaudeAttachments` (claude.ts).
 *
 * `agent-pilot.ts` remet a TOUS les modeles la meme liste : pieces du message courant, puis pieces
 * d'un tour anterieur rejointes d'office (`provenance: 'message-precedent'`). Ici chaque image
 * part en `input_image` NU (ni nom, ni provenance) : sans texte qui les separe, une image ancienne
 * est indiscernable de celle du message — le double comptage (tour
 * 1bf1ae63-adb7-47be-ba4e-5c65c5593851, « tes deux captures » pour une seule) en pire.
 * Sans piece ancienne, le contenu reste strictement celui d'avant.
 */
function codexContent(message: Message): Array<Record<string, string>> {
  const content: Array<Record<string, string>> = [{ type: 'input_text', text: message.content }]
  const toutes = message.attachments ?? []
  const anciennes = toutes.filter((a) => a.provenance === 'message-precedent')
  if (anciennes.length === 0) return pousserPiecesCodex(content, toutes)
  const courantes = toutes.filter((a) => a.provenance !== 'message-precedent')
  content.push({
    type: 'input_text',
    text:
      courantes.length > 0
        ? `PIÈCES JOINTES DE TON MESSAGE CI-DESSUS (${courantes.length}) :`
        : 'Ton message ci-dessus n’a AUCUNE pièce jointe.'
  })
  pousserPiecesCodex(content, courantes)
  content.push({
    type: 'input_text',
    text: `RAPPEL — PIÈCES JOINTES D’UN TOUR ANTÉRIEUR de cette conversation (${anciennes.length}), déjà envoyées plus tôt : elles ne font PAS partie du message ci-dessus, ne les compte pas avec lui :`
  })
  return pousserPiecesCodex(content, anciennes)
}

function pousserPiecesCodex(
  content: Array<Record<string, string>>,
  attachments: NonNullable<Message['attachments']>
): Array<Record<string, string>> {
  for (const attachment of attachments) {
    if (attachment.kind === 'text') {
      content.push({
        type: 'input_text',
        text: `<fichier nom="${escapeAttribute(attachment.name)}">\n${attachment.content}\n</fichier>`
      })
    } else if (attachment.kind === 'image') {
      content.push({
        type: 'input_image',
        image_url: `data:${attachment.mimeType || 'application/octet-stream'};base64,${attachment.content}`
      })
    } else {
      content.push({
        type: 'input_file',
        filename: attachment.name,
        file_data: `data:${attachment.mimeType || 'application/octet-stream'};base64,${attachment.content}`
      })
    }
  }
  return content
}

/** Extrait `chatgpt_account_id` du claim JWT de l'access_token (header exigé par le backend). */
function accountIdFromJwt(token: string): string | undefined {
  try {
    const parts = token.split('.')
    if (parts.length < 2) return undefined
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
    const claims = JSON.parse(Buffer.from(pad, 'base64').toString('utf8')) as Record<
      string,
      unknown
    >
    const auth = claims['https://api.openai.com/auth'] as
      { chatgpt_account_id?: string } | undefined
    return auth?.chatgpt_account_id
  } catch {
    return undefined
  }
}

// Les deux connexions sont indépendantes. La date et l'identité du fichier permettent de
// périmer un relevé dès le changement de session, sans jamais lire le contenu d'auth.json.
export function compteFastCodex(
  voie: 'codex-exec' | 'codex-responses',
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  // Une clé imposée à exec peut remplacer la session dont app-server a vérifié les droits.
  if (voie === 'codex-exec' && EXCLUSIONS_COFFRE.codex.some((nom) => nom in env)) return
  const dossier =
    voie === 'codex-exec'
      ? env.CODEX_HOME?.trim() || join(homedir(), '.codex')
      : autowinAppDataRoot()
  const fichier = join(dossier, 'auth.json')
  try {
    const info = statSync(fichier, { throwIfNoEntry: false })
    return info?.isFile()
      ? `${fichier}:${info.ino}:${info.size}:${info.ctimeMs}:${info.mtimeMs}`
      : undefined
  } catch {
    // Un profil illisible n'autorise rien, sans casser le catalogue ni l'envoi Standard.
    return undefined
  }
}

function voieChatCodex(): 'codex-exec' | 'codex-responses' {
  return existsSync(join(autowinAppDataRoot(), 'auth.json')) ? 'codex-responses' : 'codex-exec'
}

export function droitFastCodex(
  model: string | undefined,
  opts: SendOptions,
  voie: 'codex-exec' | 'codex-responses' = opts.execution || opts.compteImpose
    ? 'codex-exec'
    : voieChatCodex()
): ReturnType<typeof droitFast> {
  // Le droit Fast se relève par session : celle du compte ChatGPT de cet appel.
  const env = {
    ...withCodexAccountEnv(process.env, codexEnvDeLAppel(opts.compteImpose)),
    ...opts.execution?.agentEnv
  }
  return droitFast(voie, compteFastCodex(voie, env), model)
}

function signalerRefusCodex(
  droit: DroitFast | undefined,
  opts: SendOptions,
  message: string
): boolean {
  if (!droit) return false
  const texte = message.replaceAll('_', ' ')
  if (
    !/service tier|fast mode|priority (?:tier|processing)/i.test(texte) ||
    /temporar|cooldown|rate limit|try again|overload/i.test(texte) ||
    !/not (?:available|supported|allowed|enabled|permitted)|unavailable|unsupported|disabled|forbidden|denied/i.test(
      texte
    )
  )
    return false
  droit.refuser(opts, 'service_tier_denied', porteeRefusFast(texte))
  return true
}

export interface CodexAdapterOptions {
  fetchFn?: FetchLike
  /** Fournit/rafraîchit les tokens ; défaut = store Autowin OS. */
  loadTokensFn?: () => Tokens | null
  /** La session du CLI ; défaut = `codex login status`. */
  cliConnecteFn?: () => Promise<boolean>
  model?: string
}

export class CodexAdapter implements ProviderAdapter {
  readonly id = 'codex'
  readonly supportsExecution = true
  private readonly fetchFn: FetchLike
  private readonly loadTokensFn: () => Tokens | null
  private readonly cliConnecteFn: () => Promise<boolean>
  private readonly model: string

  constructor(opts: CodexAdapterOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch
    this.loadTokensFn = opts.loadTokensFn ?? (() => loadTokens())
    this.cliConnecteFn = opts.cliConnecteFn ?? (() => codexCliConnecte())
    // gpt-5.6-terra : modèle réel accepté par Codex/compte ChatGPT (vérifié live ;
    // gpt-5-codex renvoie « model not supported »). Suffixe -terra = vrai variant.
    this.model = opts.model ?? 'gpt-5.6-terra'
  }

  async auth(): Promise<boolean> {
    return this.loadTokensFn() !== null || this.cliConnecteFn()
  }

  /** « Se reconnecter » : le Codex que les tours lancent, ou son installation s'il manque. */
  /**
   * Sans dossier visé, la connexion vise le compte ChatGPT ACTIF : sinon « Se reconnecter », sur un
   * second compte, écraserait la session du compte par défaut sans le dire.
   */
  startLogin(configDir?: string): void {
    const cible = configDir ?? codexAccountEnv()[VARIABLE_COMPTE_CODEX]
    spawnLoginTerminal(planProviderLogin(this.id, binaireCodexPourConnexion(), cible).command)
  }

  describePrompt(messages: Message[], opts: SendOptions, model?: string): PromptEnvelope {
    const responses = !opts.execution && !this.parLeCli(opts)
    const voie = responses ? 'codex-responses' : 'codex-exec'
    const cible = model ?? opts.model ?? this.model
    return {
      provider: this.id,
      model: cible,
      transport: responses
        ? 'Codex Responses API · instructions + input'
        : 'Codex CLI exec · système + fil',
      system: opts.system,
      systemBlocks: opts.systemBlocks,
      contextBlocks: opts.contextBlocks,
      messages: messages.filter((message) => message.role !== 'system'),
      options: {
        store: false,
        stream: true,
        effort: opts.reasoningEffort,
        fastModeRequested: opts.fastMode === true && Boolean(droitFastCodex(cible, opts, voie))
      },
      limitation:
        'Corps applicatif capturé avant sérialisation. Les instructions internes du service Codex ne sont pas exposées.'
    }
  }

  /**
   * Un tour de chat passe-t-il par le CLI ? Le jeton propre à Autowin n'est rattaché à aucun compte du
   * magasin : seul le CLI sait partir sur un compte imposé.
   */
  private parLeCli(opts: SendOptions): boolean {
    return !opts.execution && (Boolean(opts.compteImpose) || this.loadTokensFn() === null)
  }

  private async accessToken(): Promise<string> {
    let tok = this.loadTokensFn()
    if (!tok) throw new Error('codex non authentifié — lance `codex login`')
    // rafraîchit si proche de l'expiration (marge 5 min)
    if (tok.expiresInSec && Date.now() - tok.obtainedAt > (tok.expiresInSec - 300) * 1000) {
      tok = await refreshTokens(tok, this.fetchFn)
      saveTokens(tok)
    }
    return tok.accessToken
  }

  async *send(
    messages: Message[],
    opts: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    /*
     * LE CHAT PASSE PAR LE CLI CONNECTÉ DÈS QU'AUTOWIN N'A PAS SON PROPRE JETON (2026-10-31).
     *
     * Le jeton d'Autowin venait de `npm run codex:login`, supprimé le 2026-09-04 : sur un poste neuf,
     * tout tour de chat ChatGPT mourait sur « non authentifié » alors que `codex login status` répondait
     * « Logged in using ChatGPT ». L'appel HTTP direct ne porte d'ailleurs aucun outil : ni lecture,
     * ni écriture, ni commande. `codex exec` les a tous, et gère sa session lui-même.
     * Un jeton déjà présent garde son chemin d'origine.
     */
    const parLeCli = this.parLeCli(opts)
    if (parLeCli || opts.execution) {
      // Pompe : le grain fin du CLI sort AU FIL DE L'EAU, le texte final ferme le flux. Même forme
      // que l'adaptateur Claude ; avant, un unique `yield` après l'attente rendait le sous-agent
      // muet du début à la fin.
      const queue: StreamChunk[] = []
      let resolveWait: (() => void) | undefined
      let done = false
      const reveiller = (): void => {
        resolveWait?.()
        resolveWait = undefined
      }
      const running = runCodexExec(messages, opts, opts.model ?? this.model, (chunk) => {
        queue.push(chunk)
        reveiller()
      })
      // Rattaché TOUT DE SUITE : une promesse rejetée pendant que la pompe attend serait un rejet
      // non géré. L'erreur est relancée plus bas, à l'await.
      const settled = running.then(
        () => undefined,
        () => undefined
      )
      void settled.then(() => {
        done = true
        reveiller()
      })
      while (!done || queue.length > 0) {
        if (queue.length > 0) {
          yield queue.shift()!
          continue
        }
        await new Promise<void>((r) => (resolveWait = r))
      }
      const result = await running
      yield { delta: result.text }
      // `--ephemeral` : ce fil n'existe plus côté CLI. Rendre son identifiant ferait croire au pilote
      // que l'historique y vit, et le tour suivant partirait sans lui.
      return parLeCli ? { ...result, sessionId: undefined } : result
    }
    const system = opts.system
    const systemInjected = typeof system === 'string' && system.length > 0
    // L'identité de la session doit rester la même pendant la lecture et tout renouvellement.
    const avantLecture = compteFastCodex('codex-responses')
    const token = await this.accessToken()

    // Responses API : `instructions` = système natif ; `input` = historique (role=system ignoré).
    const input = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: codexContent(m) }))

    // fix-ok: contrat live (auxiliary_client.py:748) — chatgpt.com/backend-api/codex
    // exige store:false + les headers originator/User-Agent/ChatGPT-Account-ID (sinon 400/403
    // Cloudflare). L'account-id est extrait du claim JWT chatgpt_account_id.
    // L'effort DOIT être clampé au set Responses (low|medium|high) : un effort maison (ultra/xhigh/max)
    // envoyé brut fait échouer la requête en HTTP 400.
    const apiEffort = codexApiEffort(opts.reasoningEffort)
    const compte = avantLecture === compteFastCodex('codex-responses') ? avantLecture : undefined
    const accord = droitFast('codex-responses', compte, opts.model ?? this.model)
    const droit = opts.fastMode === true ? accord : undefined
    const body = {
      model: opts.model ?? this.model,
      instructions: systemInjected ? system : undefined,
      input,
      store: false,
      stream: true,
      // https://developers.openai.com/api/docs/guides/fast-mode — le service peut rétrograder
      // la demande. Seule la réponse ferait foi sur le palier effectivement facturé.
      ...(droit ? { service_tier: 'priority' } : {}),
      // https://developers.openai.com/api/docs/guides/reasoning#reasoning-summaries
      reasoning: demanderResume(opts)
        ? { effort: apiEffort, summary: 'auto' }
        : apiEffort
          ? { effort: apiEffort }
          : undefined
    }
    const serializedBody = JSON.stringify(body)
    opts.observePrompt?.({
      provider: this.id,
      model: body.model,
      transport: 'Codex Responses API fetch body',
      system: body.instructions,
      messages: [{ role: 'user', content: serializedBody }],
      options: { body, fastModeRequested: Boolean(droit) },
      limitation:
        'Corps JSON exact remis a fetch. Les instructions internes du service Codex ne sont pas exposees.'
    })

    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
      originator: 'codex_cli_rs',
      'User-Agent': 'codex_cli_rs/0.0.0 (autowin-os)'
    }
    const acct = accountIdFromJwt(token)
    if (acct) headers['ChatGPT-Account-ID'] = acct

    const res = await this.fetchFn(CODEX_RESPONSES_URL, {
      method: 'POST',
      headers,
      body: serializedBody,
      signal: opts.signal
    })
    if (!res.ok || !res.body) {
      // Surface le CORPS du 4xx (l'API y nomme la raison exacte) — sinon le status seul est aveugle.
      const detail = await res.text().catch(() => '')
      const echec = codexStructuralFailure(
        new Error(`codex responses HTTP ${res.status}${detail ? ` — ${detail.slice(0, 600)}` : ''}`)
      )
      const refus = signalerRefusCodex(droit, opts, detail)
      if (
        droit &&
        (refus || [400, 403].includes(res.status)) &&
        !(echec instanceof CodexStructuralFailure)
      )
        throw new ProviderCallError(echec.message, { retryable: false })
      throw echec
    }

    // https://developers.openai.com/api/reference/resources/responses/streaming-events
    // Les événements de fin répètent le texte des fragments. Chaque partie du résumé
    // n'est affichée qu'une fois, même si sa fin arrive seule ou complète un fragment.
    const resumes = new Map<string, string>()
    const partieDuResume = (
      id: string,
      index: number,
      valeur: string,
      complet: boolean
    ): string => {
      const cle = `${id}:${index}`
      const avant = resumes.get(cle) ?? ''
      if (complet && !valeur.startsWith(avant)) return ''
      const ajout = complet ? valeur.slice(avant.length) : valeur
      if (!ajout) return ''
      const separateur = !avant && resumes.size ? '\n\n' : ''
      resumes.set(cle, avant + ajout)
      return separateur + ajout
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    let usage: SendResult['usage']
    const artifactCandidates: ProviderArtifactCandidate[] = []

    const parseLine = (raw: string): StreamChunk | null => {
      const line = raw.trim()
      if (!line.startsWith('data:')) return null
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return null
      try {
        const ev = JSON.parse(payload) as {
          type?: string
          delta?: string
          item_id?: string
          summary_index?: number
          text?: string
          message?: string
          error?: { message?: string }
          response?: {
            id?: string
            model?: string
            service_tier?: string
            error?: { message?: string }
            usage?: {
              input_tokens?: number
              output_tokens?: number
              input_tokens_details?: { cached_tokens?: number }
            }
          }
          item?: {
            type?: string
            result?: string
            id?: string
            summary?: Array<{ type?: string; text?: string }>
            content?: Array<{
              type?: string
              image_url?: string
              file_data?: string
              filename?: string
              mime_type?: string
            }>
          }
        }
        // https://developers.openai.com/api/reference/resources/responses/streaming-events
        // Le service peut refuser après l'ouverture du flux HTTP 200. Un tel événement
        // ne doit ni produire un succès vide, ni déclencher une nouvelle dépense.
        if (ev.type === 'response.failed' || ev.type === 'error') {
          const detail = ev.response?.error?.message ?? ev.error?.message ?? ev.message ?? ev.type
          signalerRefusCodex(droit, opts, JSON.stringify(ev.response?.error ?? ev.error ?? ev))
          throw new ProviderCallError(`Codex Responses : ${String(detail).slice(0, 600)}`, {
            retryable: false
          })
        }
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
          text += ev.delta
          return { delta: ev.delta }
        }
        if (
          ev.type === 'response.reasoning_summary_text.delta' ||
          ev.type === 'response.reasoning_summary_text.done'
        ) {
          const complet = ev.type === 'response.reasoning_summary_text.done'
          const valeur = complet ? ev.text : ev.delta
          if (typeof valeur !== 'string') return null
          const reasoning = partieDuResume(ev.item_id ?? '', ev.summary_index ?? 0, valeur, complet)
          return reasoning ? { delta: '', reasoning } : null
        }
        if (ev.type === 'response.completed') {
          // https://developers.openai.com/api/docs/guides/fast-mode — le palier retourné
          // peut différer de la demande. Un appel déjà autorisé ne peut pas rétablir un
          // droit retiré entre son départ et sa réponse par un refus concurrent.
          const palier = ev.response?.service_tier
          if (
            !accord &&
            compte &&
            (palier === 'priority' || palier === 'fast') &&
            ev.response?.model === body.model &&
            compteFastCodex('codex-responses') === compte
          )
            confirmerFastResponses(compte, body.model)
          const measured = ev.response?.usage
          if (
            measured &&
            (measured.input_tokens !== undefined || measured.output_tokens !== undefined)
          ) {
            usage = {
              inputTokens: measured.input_tokens ?? 0,
              outputTokens: measured.output_tokens ?? 0,
              cacheReadTokens: measured.input_tokens_details?.cached_tokens
            }
          }
        }
        if (ev.type === 'response.output_item.done' && ev.item) {
          if (ev.item.type === 'reasoning') {
            const id = ev.item.id ?? ''
            const reasoning = (ev.item.summary ?? [])
              .map((part, index) =>
                part.type === 'summary_text' && typeof part.text === 'string'
                  ? partieDuResume(id, index, part.text, true)
                  : ''
              )
              .join('')
            return reasoning ? { delta: '', reasoning } : null
          }
          if (ev.item.type === 'image_generation_call' && typeof ev.item.result === 'string') {
            artifactCandidates.push({
              id: ev.item.id,
              name: `${ev.item.id ?? 'image'}-generated.png`,
              mimeType: 'image/png',
              encoding: 'base64',
              content: ev.item.result
            })
          }
          for (const part of ev.item.content ?? []) {
            if (part.type === 'output_image' && part.image_url?.startsWith('data:')) {
              const match = /^data:([^;,]+);base64,(.+)$/s.exec(part.image_url)
              if (match)
                artifactCandidates.push({
                  name: 'image-generated',
                  mimeType: match[1],
                  encoding: 'base64',
                  content: match[2]
                })
            } else if (part.type === 'output_file' && part.file_data?.startsWith('data:')) {
              const match = /^data:([^;,]+);base64,(.+)$/s.exec(part.file_data)
              if (match)
                artifactCandidates.push({
                  name: part.filename ?? 'fichier-généré',
                  mimeType: part.mime_type ?? match[1],
                  encoding: 'base64',
                  content: match[2]
                })
            }
          }
        }
      } catch (error) {
        if (error instanceof ProviderCallError) throw error
        /* event non-JSON — ignoré */
      }
      return null
    }

    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        const chunk = parseLine(line)
        if (chunk) yield chunk
      }
    }
    // Flush du reliquat : dernier `data: {...}` (delta ou response.completed) sans '\n'.
    if (buffer.trim()) {
      const chunk = parseLine(buffer)
      if (chunk) yield chunk
    }

    const artifacts = normalizeProviderArtifacts(artifactCandidates, {
      provider: this.id,
      model: opts.model ?? this.model
    })
    return {
      text,
      provider: this.id,
      systemInjected,
      thinking: joinThinking([[...resumes.values()].join('\n\n')]),
      usage,
      artifacts: artifacts.length ? artifacts : undefined
    }
  }
}
import { randomUUID } from 'node:crypto'
