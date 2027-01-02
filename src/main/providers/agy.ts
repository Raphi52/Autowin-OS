/**
 * Moteur `agy` (Antigravity CLI de Google) — Gemini par l'ABONNEMENT ou le compte Google, sans clé
 * (2026-11-04). Depuis juin 2026, Gemini CLI ne sert plus que par clé ; la connexion par
 * compte passe par agy. Calqué sur Codex : un processus par tour, `-p … --output-format stream-json`.
 *
 * Format mesuré (agy 1.5.0, sans connexion) : la fin du tour est UNE ligne JSON
 * `{"event":"result","result":{"status":"ERROR"|…,"response":"…","error":"…","usage":{…}}}`.
 * Les événements intermédiaires n'ont pas pu être mesurés sans connexion : ils sont lus de façon
 * tolérante (tout champ texte connu), et c'est `result.response` qui fait foi en fin de tour.
 */
import { envDesBrouillonsAPoser } from '../copies/brouillons-a-poser'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { planProviderLogin, spawnLoginTerminal } from './provider-login'
import { joinThinking } from './thinking'
import {
  filDeLAppel,
  ProviderCallError,
  type Attachment,
  type ExecutionEvidence,
  type Message,
  type PromptEnvelope,
  type ProviderAdapter,
  type SendOptions,
  type SendResult,
  type StreamChunk,
  type Usage
} from './types'
import { envDuCoffre } from './cles-du-coffre'
import { promptDuFil } from './prompt-du-fil'
import {
  resoudreRelaisAgyAcp,
  traduireConfigMcpPourAgyAcp,
  type AgyAcpImage,
  type AgyAcpMcpServer
} from './agy-acp'
import { fusionnerServeursMcp, serveursMcpActifs, type ServeurMcpUtilisateur } from './mcp-servers'
import { killEscalate } from './watchdog'
import { armerCopieALaDemandeDuCli } from '../copies/copie-a-la-demande-app'
import { runtimeRelaisCourant, spawnSurvivable, type SurvivableRun } from '../runs/survivable-spawn'
import { AUTOWIN_WORKSPACE_ENV } from '../../shared/app-identity'
import { ligneDEtape, type StatutEtape } from '../../shared/etapes-du-tour'
import { ligneDErreurDAction } from '../../shared/erreur-d-action'
import { estMurDeQuota } from '../../shared/reprise-quota'
import { redactTrace } from '../../shared/trace-redact'
import { gardeEveil } from '../app/garder-eveille'
import { preparerGardesTour } from './gardes-tour'
import { suivreLesAttentes } from '../attentes/suivi-des-attentes'
import { ModeleMuet, type SilenceDuModele } from '../attentes/relancer-modele'
import { filDuLancement } from '../../../scripts/places-de-tests.mjs'
import { creerCoupeBoucle, erreurDeBoucle } from '../chat/coupe-boucle'
import { addedLineFingerprints, exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { artifactsFromExecutionEvidence } from './artifacts'
import { attestIsolatedVerificationEvidence } from './causal-verification-evidence'
import {
  materializeClaudeAttachments,
  NON_INTERACTIVE_ENV,
  SCRIPT_TESTS_NON_COMPTES,
  signalDeCauseDuLancement,
  type MaterializedAttachments
} from './claude'
import { attacherEvidenceALErreur } from './evidence-portee-par-erreur'
import { isShellMutation, isVerificationCommand } from './evidence-vocabulary'
import { executionEvidencePath } from './execution-evidence-path'
import { classifyProviderFailure } from './provider-failure-diagnosis'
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

export const AGY_PROVIDER_ID = 'agy'

/** Message rendu quand agy réclame une connexion : le tour échoue tout de suite, sans attendre 60 s. */
export const AGY_CONNEXION_REQUISE =
  "agy n'est pas connecté à ton compte Google — lance une fois `agy login` dans un terminal (bouton « Se connecter » du moteur) puis réessaie"

/**
 * Message rendu quand Google exige de vérifier le compte (erreur VALIDATION_REQUIRED du service).
 * Le CLI ne la remonte pas en erreur : il remplace la réponse par sa bannière et déclare SUCCESS.
 * Il dit OÙ est le lien, pas « fais-le » : l'agent qui le lit mène la vérification lui-même, seule
 * la validation sur le téléphone revient à l'utilisateur (parcours mesuré le 2026-12-13).
 */
export const AGY_VERIFICATION_REQUISE =
  'Google demande de vérifier le compte de Gemini (agy) avant de continuer : `agy -p salut` affiche le lien de vérification, qui s’ouvre dans un navigateur ; la validation se termine sur le téléphone du compte (QR code ou selfie)'

/** Bannière exacte du CLI (« ⚠ Verification Required »), seule dans la réponse. */
function estBanniereVerification(texte: string): boolean {
  return /^\s*⚠?\s*Verification Required\s*$/.test(texte)
}

/** Cet écrit est-il l'avis « quota atteint » du CLI, d'un seul tenant sur sa propre ligne ? */
function estAvisDeQuota(bloc: string): boolean {
  const ligne = bloc.trim()
  return /^⚠.*\bquota (?:reached|exceeded)\b.*$/i.test(ligne) && estMurDeQuota(ligne)
}

/**
 * LE REFUS DE QUOTA QUE LE CLI ÉCRIT COMME UNE RÉPONSE. Quota vidé en plein tour, agy ne rend pas une
 * erreur : il ajoute « ⚠ Individual quota reached. … Resets in 28m49s. » au texte et déclare SUCCESS. Pris
 * pour une réponse, ce tour passait pour fini et sa tâche était perdue.
 *
 * Le vocabulaire ne suffit pas, une réponse peut citer cette phrase. Ce qui la trahit est sa place : le
 * dernier bloc du CLI, seul sur sa ligne, et RIEN du modèle après. Une réponse du modèle est toujours
 * suivie de son étape facturée (19 sorties réelles sur 19) ; l'avis, qui n'a appelé personne, ne l'est pas.
 * L'avis est donc retenu hors du fil jusqu'à savoir ce qui le suit.
 *
 * fix-ok: agy.ts ne cherchait le quota que dans `result.error`, vide quand le CLI déclare SUCCESS.
 */
export class GuetDeQuotaAgy {
  private texteVu = false
  private avis = ''

  /** L'avis retenu, à rendre au fil : cette ligne prouve que le modèle parlait encore. */
  rendre(ligne: LigneAgy): string {
    if (!/^(?:texte|raisonnement|etape_usage|finish_texte)$/.test(ligne.kind)) return ''
    const rendu = this.avis
    this.avis = ''
    return rendu
  }

  /** Vrai si cette ligne est l'avis : elle attend la suite au lieu d'aller au fil. */
  retenir(ligne: LigneAgy): boolean {
    if (ligne.kind !== 'texte') return false
    const premier = !this.texteVu
    this.texteVu = true
    const { texte } = ligne
    const seulSurSaLigne = premier || (texte.startsWith('\n') && texte.endsWith('\n'))
    if (ligne.usage || !seulSurSaLigne || !estAvisDeQuota(texte)) return false
    this.avis = texte
    return true
  }

  /** Le refus sur lequel l'appel s'est arrêté, tel que le CLI l'a écrit. */
  refus({ response }: AgyResultat): string | undefined {
    const fin = this.texteVu ? this.avis : (response ?? '')
    return estAvisDeQuota(fin) ? fin.trim() : undefined
  }
}

/** Emplacement de l'installeur officiel ; le PATH n'est hérité qu'après redémarrage de l'app. */
export function resolveAgyBin(
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = existsSync
): string | undefined {
  const explicite = env.AUTOWIN_AGY_BIN?.trim()
  if (explicite && exists(explicite)) return explicite
  const candidats: string[] = []
  if (env.LOCALAPPDATA) candidats.push(join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'))
  for (const dossier of (env.PATH ?? env.Path ?? '').split(';')) {
    if (dossier.trim()) candidats.push(join(dossier.trim(), 'agy.exe'))
  }
  return candidats.find((c) => exists(c))
}

/**
 * LE COMPTE GOOGLE D'AGY EST-IL RELIÉ ? La réponse vient de lui : `agy login --status` sort en 0
 * s'il l'est, en 1 sinon (« Error: not signed in », mesuré sur agy 1.5.30 en 0,3 s). Même contrat
 * que `codexCliConnecte` ; le délai est borné par l'appelant (page Routage).
 */
export function agyConnecte(bin: string, spawnFn: typeof spawn = spawn): Promise<boolean> {
  return new Promise((resolve) => {
    const enfant = spawnFn(bin, ['login', '--status'], { stdio: 'ignore', windowsHide: true })
    enfant.once('error', () => resolve(false))
    enfant.once('close', (code) => resolve(code === 0))
  })
}

export interface AgyUsageBrut {
  input_tokens?: number
  output_tokens?: number
  thinking_tokens?: number
  cache_read_tokens?: number
  cache_creation_tokens?: number
}

export interface AgyResultat {
  status?: string
  modeleConfirme?: string
  code?: string
  response?: string
  error?: string
  conversation_id?: string
  usage?: AgyUsageBrut
  permission_denials?: number
}

export type LigneAgy =
  | { kind: 'texte'; texte: string; usage?: AgyUsageBrut; raisonnement?: string }
  | { kind: 'raisonnement'; texte: string; usage?: AgyUsageBrut }
  | {
      kind: 'statut'
      status: string
      statusTarget?: string
      statusDetail?: { envoye: string; retour: string }
    }
  | { kind: 'etape_usage'; usage: AgyUsageBrut }
  | { kind: 'finish_texte'; texte: string }
  | { kind: 'resultat'; resultat: AgyResultat }
  | { kind: 'connexion' }
  | { kind: 'verification' }
  | { kind: 'ignore' }

function extraireChampTexte(
  objet: Record<string, unknown> | undefined,
  cles: readonly string[]
): string | undefined {
  if (!objet) return undefined
  for (const cle of cles) {
    const val = objet[cle]
    if (typeof val === 'string' && val) return val
  }
  return undefined
}

function identifiantConversationAgySur(id: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(id) &&
    !id.includes('..') &&
    !id.startsWith('/') &&
    !id.endsWith('/')
  )
}

/** Extrait l'identifiant de trajectoire d'agy dès la première ligne JSON qui le porte (`init`, `step_update`, `result`). */
export function lireConversationIdAgy(ligne: string): string | undefined {
  const brut = ligne.trim()
  if (!brut.startsWith('{')) return undefined
  try {
    const evt = JSON.parse(brut) as Record<string, unknown>
    const candidats = [
      evt.conversation_id,
      evt.step_update && typeof evt.step_update === 'object'
        ? (evt.step_update as Record<string, unknown>).conversation_id
        : undefined,
      evt.result && typeof evt.result === 'object'
        ? (evt.result as Record<string, unknown>).conversation_id
        : undefined
    ]
    for (const c of candidats) {
      if (typeof c === 'string' && identifiantConversationAgySur(c.trim())) return c.trim()
    }
  } catch {
    /* ligne partielle ou non JSON */
  }
  return undefined
}

function cibleOutilAgy(params: Record<string, unknown> | undefined): string | undefined {
  if (!params) return undefined
  for (const cle of [
    'CommandLine',
    'Path',
    'TargetFile',
    'AbsolutePath',
    'DirectoryPath',
    'SearchPath',
    'SearchDirectory',
    'Query',
    'Pattern',
    'Url',
    'command',
    'commande',
    'path',
    'file_path',
    'query',
    'url',
    'terme',
    'question',
    'id',
    'toolSummary'
  ]) {
    const val = params[cle]
    if (typeof val === 'string' && val.trim()) return val.trim().replace(/\s+/g, ' ')
  }
  return undefined
}

function texteOutilFinish(params: Record<string, unknown> | undefined): string | undefined {
  if (!params) return undefined
  for (const cle of ['response', 'message', 'summary', 'result', 'text']) {
    const val = params[cle]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

/** Lit UNE ligne de sortie. Ligne vide, coupée ou non JSON → ignorée (jamais d'exception). */
export function lireLigneAgy(ligne: string): LigneAgy {
  const brut = ligne.trim()
  if (!brut) return { kind: 'ignore' }
  if (/^Authentication required/i.test(brut)) return { kind: 'connexion' }
  if (!brut.startsWith('{')) return { kind: 'ignore' }
  let evt: Record<string, unknown>
  try {
    evt = JSON.parse(brut) as Record<string, unknown>
  } catch {
    return { kind: 'ignore' }
  }
  if (evt.event === 'result' && evt.result && typeof evt.result === 'object') {
    const resultat = evt.result as AgyResultat
    if (typeof resultat.response === 'string' && estBanniereVerification(resultat.response)) {
      return { kind: 'verification' }
    }
    return { kind: 'resultat', resultat }
  }
  // Format réel mesuré (agy 1.5.0 / 1.5.25, connecté) : le texte arrive en
  // step_update.text_delta sur les étapes « agent_response », et les outils en step_type « tool ».
  const etape = evt.step_update as Record<string, unknown> | undefined
  if (evt.event === 'step_update' && etape && typeof etape === 'object') {
    const stepUsage =
      etape.usage && typeof etape.usage === 'object' ? (etape.usage as AgyUsageBrut) : undefined
    const pensee = extraireChampTexte(etape, ['thinking_delta', 'thought_delta', 'thinking'])
    if (etape.step_type === 'thinking' || etape.step_type === 'thought') {
      const textePensee = pensee ?? extraireChampTexte(etape, ['text_delta', 'text'])
      if (textePensee) {
        return {
          kind: 'raisonnement',
          texte: textePensee,
          ...(stepUsage ? { usage: stepUsage } : {})
        }
      }
      return { kind: 'ignore' }
    }
    if (etape.step_type === 'agent_response') {
      const d = etape.text_delta
      if (typeof d === 'string' && estBanniereVerification(d)) return { kind: 'verification' }
      if (typeof d === 'string' && d) {
        return {
          kind: 'texte',
          texte: d,
          ...(stepUsage ? { usage: stepUsage } : {}),
          ...(pensee ? { raisonnement: pensee } : {})
        }
      }
      if (pensee) {
        return {
          kind: 'raisonnement',
          texte: pensee,
          ...(stepUsage ? { usage: stepUsage } : {})
        }
      }
      if (etape.state === 'DONE' && stepUsage) {
        return { kind: 'etape_usage', usage: stepUsage }
      }
      return { kind: 'ignore' }
    }
    if (etape.step_type === 'tool') {
      const info =
        etape.tool_info && typeof etape.tool_info === 'object'
          ? (etape.tool_info as Record<string, unknown>)
          : undefined
      const nom =
        (typeof etape.tool_name === 'string' && etape.tool_name) ||
        (typeof info?.name === 'string' && info.name) ||
        'outil'
      const params =
        info?.parameters && typeof info.parameters === 'object'
          ? (info.parameters as Record<string, unknown>)
          : undefined
      if (nom === 'finish' && etape.state === 'DONE') {
        const resume = texteOutilFinish(params)
        if (resume) return { kind: 'finish_texte', texte: resume }
      }
      const cible = cibleOutilAgy(params)
      if (etape.state === 'ACTIVE') {
        const complet = cible ? `${nom} : ${cible}` : nom
        const court = complet.length > 120 ? `${complet.slice(0, 117)}...` : complet
        return {
          kind: 'statut',
          status: court,
          ...(complet !== court ? { statusTarget: complet } : {})
        }
      }
      if (etape.state === 'DONE') {
        const sec =
          typeof etape.duration_seconds === 'number' && Number.isFinite(etape.duration_seconds)
            ? ` - ${Math.max(1, Math.round(etape.duration_seconds))} s`
            : ''
        const envoye = params ? JSON.stringify(params) : ''
        const retour = typeof info?.output === 'string' ? info.output : ''
        const verbe = etape.is_error === true ? 'échoué' : 'terminé'
        return {
          kind: 'statut',
          status: `${nom} ${verbe}${sec}`,
          ...(envoye || retour ? { statusDetail: { envoye, retour } } : {})
        }
      }
      return { kind: 'ignore' }
    }
    return { kind: 'ignore' }
  }
  if (
    evt.event === 'thinking' ||
    evt.event === 'thought' ||
    evt.type === 'thinking' ||
    evt.type === 'thought'
  ) {
    const p = extraireChampTexte(evt, [
      'thinking_delta',
      'thought_delta',
      'thinking',
      'delta',
      'text',
      'data'
    ])
    if (p) return { kind: 'raisonnement', texte: p }
  }
  for (const champ of ['delta', 'text', 'content']) {
    const v = evt[champ]
    if (typeof v === 'string' && v) return { kind: 'texte', texte: v }
  }
  return { kind: 'ignore' }
}

/**
 * Dossiers `appData` où Antigravity CLI écrit `brain/<conversation_id>/.system_generated/logs/`.
 * En mode `stream-json`, agy 1.5 n'émet pas le texte du raisonnement sur stdout : il l'écrit au fil
 * du tour dans `transcript_full.jsonl` (et `transcript.jsonl`), sur les étapes `PLANNER_RESPONSE`.
 */
async function dossiersAppDataAgyParDefaut(
  env: NodeJS.ProcessEnv = process.env,
  maison: string = homedir()
): Promise<string[]> {
  const surcharge = env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR?.trim()
  if (surcharge) return isAbsolute(surcharge) ? [surcharge] : []
  const racine = join(maison, '.gemini')
  const principal = join(racine, 'antigravity-cli')
  const dossiers = [principal]
  try {
    const entrees = (await readdir(racine)).sort()
    for (const nom of entrees) {
      const candidat = join(racine, nom)
      if (candidat !== principal) dossiers.push(candidat)
    }
  } catch {
    /* dossier .gemini pas encore créé */
  }
  return dossiers
}

async function trouverFichierTranscriptAgy(
  dossiers: readonly string[],
  conversationId: string
): Promise<string | undefined> {
  if (!identifiantConversationAgySur(conversationId)) return undefined
  for (const appData of dossiers) {
    const logsDir = join(appData, 'brain', conversationId, '.system_generated', 'logs')
    for (const nom of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const fichier = join(logsDir, nom)
      try {
        const info = await stat(fichier)
        if (info.isFile()) return fichier
      } catch {
        /* absent */
      }
    }
  }
  return undefined
}

function creerLecteurTranscriptAgy(listerDossiers: () => Promise<string[]> | string[]): {
  lire: (conversationId: string, finDuTour?: boolean) => Promise<string[]>
} {
  let dossiersCaches: string[] | undefined
  let cheminCourant: string | undefined
  let offsetOctets = 0
  let premierePasse = true
  let minStepIndex = 0
  const longueursEmises = new Map<number, number>()

  return {
    async lire(conversationId: string, finDuTour = false): Promise<string[]> {
      dossiersCaches ??= await listerDossiers()
      const fichier = await trouverFichierTranscriptAgy(dossiersCaches, conversationId)
      if (!fichier) return []
      let taille = 0
      try {
        taille = (await stat(fichier)).size
      } catch {
        return []
      }
      if (fichier !== cheminCourant || taille < offsetOctets) {
        cheminCourant = fichier
        offsetOctets = 0
      }
      if (taille === offsetOctets) return []

      const aLire = taille - offsetOctets
      const tampon = Buffer.allocUnsafe(aLire)
      let lus = 0
      let descripteur
      try {
        descripteur = await open(fichier, 'r')
        const lecture = await descripteur.read(tampon, 0, aLire, offsetOctets)
        lus = lecture.bytesRead
      } catch {
        return []
      } finally {
        await descripteur?.close().catch(() => undefined)
      }
      if (lus <= 0) return []

      const tranche = tampon.subarray(0, lus)
      const dernierSaut = tranche.lastIndexOf(0x0a)
      if (dernierSaut < 0 && !finDuTour) return []
      const consommable = finDuTour ? lus : dernierSaut + 1
      offsetOctets += consommable
      const texteLu = tranche.subarray(0, consommable).toString('utf8')

      const nouvelles: string[] = []
      let ligneCompleteVue = false
      for (const ligne of texteLu.split(/\r?\n/)) {
        const brut = ligne.trim()
        if (!brut) continue
        let etape: Record<string, unknown>
        try {
          etape = JSON.parse(brut) as Record<string, unknown>
        } catch {
          continue
        }
        ligneCompleteVue = true
        const idx = typeof etape.step_index === 'number' ? etape.step_index : -1
        if (etape.type === 'USER_INPUT') {
          if (premierePasse) nouvelles.length = 0
          if (idx >= 0) minStepIndex = Math.max(minStepIndex, idx + 1)
          continue
        }
        if (idx >= 0 && idx < minStepIndex) continue
        if (etape.type !== 'PLANNER_RESPONSE' && etape.source !== 'MODEL') continue
        const pensee = typeof etape.thinking === 'string' ? etape.thinking.trim() : ''
        if (!pensee) continue
        if (idx >= 0) {
          const deja = longueursEmises.get(idx) ?? 0
          if (pensee.length <= deja) continue
          const trancheNeuve = pensee.slice(deja).trim()
          longueursEmises.set(idx, pensee.length)
          if (trancheNeuve) nouvelles.push(trancheNeuve)
        } else {
          nouvelles.push(pensee)
        }
      }
      if (ligneCompleteVue) premierePasse = false
      return nouvelles
    }
  }
}

export function normaliserUsageAgy(
  brut: AgyUsageBrut | undefined,
  derniereEtape?: AgyUsageBrut
): Usage | undefined {
  if (!brut) return undefined
  const frais = brut.input_tokens ?? 0
  const cache = brut.cache_read_tokens ?? 0
  const cacheEcrit = brut.cache_creation_tokens ?? 0
  const aDuCache = typeof brut.cache_read_tokens === 'number'
  const aDuCacheEcrit = typeof brut.cache_creation_tokens === 'number' && cacheEcrit > 0
  const derniereFrais = derniereEtape?.input_tokens
  const derniereCache = derniereEtape?.cache_read_tokens ?? 0
  const derniereEntree =
    typeof derniereFrais === 'number' ? derniereFrais + derniereCache : undefined
  return {
    inputTokens: frais + cache + cacheEcrit,
    outputTokens: brut.output_tokens ?? 0,
    ...(aDuCache ? { cacheReadTokens: cache } : {}),
    ...(aDuCacheEcrit ? { cacheCreationTokens: cacheEcrit } : {}),
    ...(derniereEntree !== undefined
      ? {
          derniereEntree,
          ...(typeof derniereEtape?.cache_read_tokens === 'number'
            ? { derniereEntreeCache: derniereCache }
            : {})
        }
      : {})
  }
}

function statutEtapeAgy(brut: unknown): StatutEtape | null {
  if (brut === 'pending') return 'pending'
  if (brut === 'in_progress') return 'in_progress'
  if (brut === 'done' || brut === 'completed') return 'completed'
  if (brut === 'skipped' || brut === 'deleted') return 'deleted'
  if (brut === 'failed') return 'pending'
  return null
}

/**
 * Traduit l'outil natif `update_steps` d'agy en lignes `Étape #<n> <état> · <titre>` du bloc
 * Étapes, en diff incrémental pour ne pas répéter les étapes inchangées.
 */
export class SuiviEtapesAgy {
  private readonly connues = new Map<string, { sujet: string; statut: StatutEtape }>()

  traiterLigne(ligneBrute: string): { consommee: boolean; lignes: string[] } {
    const brut = ligneBrute.trim()
    if (!brut.startsWith('{')) return { consommee: false, lignes: [] }
    let evt: Record<string, unknown>
    try {
      evt = JSON.parse(brut) as Record<string, unknown>
    } catch {
      return { consommee: false, lignes: [] }
    }
    if (evt.event !== 'step_update') return { consommee: false, lignes: [] }
    const etape =
      evt.step_update && typeof evt.step_update === 'object' && !Array.isArray(evt.step_update)
        ? (evt.step_update as Record<string, unknown>)
        : undefined
    if (!etape || etape.step_type !== 'tool') return { consommee: false, lignes: [] }
    const info =
      etape.tool_info && typeof etape.tool_info === 'object' && !Array.isArray(etape.tool_info)
        ? (etape.tool_info as Record<string, unknown>)
        : undefined
    const nom =
      (typeof etape.tool_name === 'string' && etape.tool_name) ||
      (typeof info?.name === 'string' && info.name) ||
      ''
    if (nom !== 'update_steps') return { consommee: false, lignes: [] }
    const params =
      info?.parameters && typeof info.parameters === 'object' && !Array.isArray(info.parameters)
        ? (info.parameters as Record<string, unknown>)
        : undefined
    const steps = Array.isArray(params?.steps) ? params.steps : undefined
    if (!steps) return { consommee: true, lignes: [] }

    const lignes: string[] = []
    const idsCourants = new Set<string>()
    steps.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const item = raw as Record<string, unknown>
      const statut = statutEtapeAgy(item.status)
      const sujet = typeof item.title === 'string' ? item.title.trim() : ''
      if (!statut || !sujet) return
      const id = String(index + 1)
      idsCourants.add(id)
      const avant = this.connues.get(id)
      if (avant && avant.statut === statut && avant.sujet === sujet) return
      if (statut === 'deleted') {
        this.connues.delete(id)
      } else {
        this.connues.set(id, { sujet, statut })
      }
      lignes.push(ligneDEtape(id, statut, sujet))
    })
    for (const [id, ancien] of [...this.connues.entries()]) {
      if (!idsCourants.has(id)) {
        this.connues.delete(id)
        lignes.push(ligneDEtape(id, 'deleted', ancien.sujet))
      }
    }
    return { consommee: true, lignes }
  }
}

export function agyToolEvidenceKind(nom: string, command?: string): ExecutionEvidence['kind'] {
  if (/^(?:run_command|command_status)$/i.test(nom)) {
    if (isVerificationCommand(command)) return 'verification'
    if (isShellMutation(command)) return 'mutation'
    return 'inspection'
  }
  if (
    /^(?:read_file|list_files|list_dir|find_in_files|grep_search|find_by_name|view_file|view_file_outline|view_code_item|search_web|read_url_content)$/i.test(
      nom
    )
  ) {
    return 'inspection'
  }
  if (
    /^(?:edit_file|write_file|replace_file_content|multi_replace_file_content|write_to_file|create_file|delete_file|notebook_edit|apply_patch)$/i.test(
      nom
    )
  ) {
    return 'mutation'
  }
  return 'other'
}

/** Empreintes exactes des lignes écrites par un outil d'édition natif d'agy. */
export function agyWrittenLineFingerprints(params: Record<string, unknown> | undefined): string[] {
  if (!params) return []
  const fingerprints: string[] = []
  const wholeContent = (value: unknown): void => {
    if (typeof value !== 'string') return
    fingerprints.push(...value.split(/\r?\n/).filter(Boolean).map(exactLineFingerprint))
  }
  wholeContent(params.Content ?? params.CodeContent ?? params.content)
  if (typeof params.Replacement === 'string') {
    fingerprints.push(
      ...addedLineFingerprints(
        typeof params.Target === 'string' ? params.Target : '',
        params.Replacement
      )
    )
  }
  if (typeof params.ReplacementContent === 'string') {
    fingerprints.push(
      ...addedLineFingerprints(
        typeof params.TargetContent === 'string' ? params.TargetContent : '',
        params.ReplacementContent
      )
    )
  }
  const listeEdits = Array.isArray(params.Edits)
    ? params.Edits
    : Array.isArray(params.ReplacementChunks)
      ? params.ReplacementChunks
      : []
  for (const edit of listeEdits) {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) continue
    const item = edit as Record<string, unknown>
    const after =
      typeof item.Replacement === 'string'
        ? item.Replacement
        : typeof item.ReplacementContent === 'string'
          ? item.ReplacementContent
          : undefined
    if (after === undefined) continue
    const before =
      typeof item.Target === 'string'
        ? item.Target
        : typeof item.TargetContent === 'string'
          ? item.TargetContent
          : ''
    fingerprints.push(...addedLineFingerprints(before, after))
  }
  return fingerprints
}

export interface PreuveOutilAgyExtrait {
  preuve: ExecutionEvidence
  tests?: Array<{ commande: string; codeDeSortie: number; changementDeDossier?: string }>
  nom: string
  params?: Record<string, unknown>
  enErreur: boolean
  sortie: string
}

/**
 * Extrait une `ExecutionEvidence` structurée (et les tests lus au terminal) depuis une ligne
 * `step_update` d'outil terminé d'agy. Partagé entre le flux en direct et la reprise après
 * redémarrage (`run-reattach.ts`).
 */
export function extrairePreuveOutilAgy(
  ligneBrute: string,
  dossierDuTour?: string,
  at?: number
): PreuveOutilAgyExtrait | undefined {
  const brut = ligneBrute.trim()
  if (!brut.startsWith('{')) return undefined
  let evt: Record<string, unknown>
  try {
    evt = JSON.parse(brut) as Record<string, unknown>
  } catch {
    return undefined
  }
  if (evt.event !== 'step_update') return undefined
  const etape =
    evt.step_update && typeof evt.step_update === 'object' && !Array.isArray(evt.step_update)
      ? (evt.step_update as Record<string, unknown>)
      : undefined
  if (!etape || etape.step_type !== 'tool' || etape.state !== 'DONE') return undefined
  const info =
    etape.tool_info && typeof etape.tool_info === 'object' && !Array.isArray(etape.tool_info)
      ? (etape.tool_info as Record<string, unknown>)
      : undefined
  const nom =
    (typeof etape.tool_name === 'string' && etape.tool_name) ||
    (typeof info?.name === 'string' && info.name) ||
    ''
  if (!nom || nom === 'finish' || nom === 'update_steps') return undefined
  const params =
    info?.parameters && typeof info.parameters === 'object' && !Array.isArray(info.parameters)
      ? (info.parameters as Record<string, unknown>)
      : undefined
  const str = (valeur: unknown): string | undefined =>
    typeof valeur === 'string' && valeur.trim() ? valeur.trim() : undefined
  const command = str(params?.CommandLine) ?? str(params?.command)
  const estRecherche = /^(?:grep_search|find_by_name|find_in_files|list_dir|list_files)$/i.test(nom)
  const filePath = !estRecherche
    ? (str(params?.Path) ??
      str(params?.TargetFile) ??
      str(params?.AbsolutePath) ??
      str(params?.path) ??
      str(params?.file_path))
    : undefined
  const searchPath = estRecherche
    ? (str(params?.SearchPath) ??
      str(params?.SearchDirectory) ??
      str(params?.DirectoryPath) ??
      str(params?.Path))
    : undefined
  const pattern = estRecherche
    ? (str(params?.Query) ?? str(params?.Pattern) ?? str(params?.query) ?? str(params?.pattern))
    : undefined
  const sortieEntiere = typeof info?.output === 'string' ? info.output : ''
  const output = sortieEntiere ? sortieEntiere.slice(-20_000) : undefined
  const codeSortieBrut =
    typeof info?.exit_code === 'number' && Number.isInteger(info.exit_code)
      ? info.exit_code
      : undefined
  const enErreur = etape.is_error === true || (codeSortieBrut !== undefined && codeSortieBrut !== 0)
  const estShell = nom === 'run_command' && Boolean(command)
  const enFond = params?.IsDaemon === true
  const codeSortiePourTests =
    codeSortieBrut ?? codeDeSortieDuResultatClaude(enErreur, sortieEntiere)
  const champsTests =
    estShell && command
      ? testsDeLAppelShell(
          command,
          { codeDeSortie: codeSortiePourTests, sortie: sortieEntiere },
          {
            enFond,
            ...(at === undefined ? {} : { at }),
            ...(dossierDuTour === undefined ? {} : { dossierDuTour })
          }
        )
      : undefined
  const tests =
    estShell && command && !enFond
      ? testsDuTerminal(
          command,
          { codeDeSortie: codeSortiePourTests, sortie: sortieEntiere },
          dossierDuTour
        )
      : undefined
  const fingerprints = filePath ? agyWrittenLineFingerprints(params) : []
  const cible = command ?? filePath ?? searchPath ?? ''
  const preuve: ExecutionEvidence = {
    type: nom,
    kind: agyToolEvidenceKind(nom, command),
    status: enErreur ? 'failed' : 'completed',
    ok: !enErreur,
    summary: cible ? `${nom} ${cible}` : nom,
    ...(filePath
      ? {
          path: filePath,
          paths: [executionEvidencePath(filePath, dossierDuTour)],
          ...(fingerprints.length > 0 ? { writtenLineFingerprints: fingerprints } : {})
        }
      : command
        ? { command, ...(codeSortieBrut !== undefined ? { exitCode: codeSortieBrut } : {}) }
        : {}),
    ...(output ? { stdout: output, outputChars: sortieEntiere.length } : {}),
    ...(searchPath ? { searchPath } : {}),
    ...(pattern ? { pattern } : {}),
    ...(champsTests ?? {})
  }
  return {
    preuve,
    ...(tests && tests.length > 0 ? { tests } : {}),
    nom,
    params,
    enErreur,
    sortie: sortieEntiere
  }
}

function suffixeImagesAcp(images: readonly Attachment[]): string {
  if (images.length === 0) return ''
  const courantes = images.filter((a) => a.provenance !== 'message-precedent')
  const anciennes = images.filter((a) => a.provenance === 'message-precedent')
  const blocCourant =
    courantes.length > 0
      ? `\n\nPIÈCES JOINTES IMAGE DE TON MESSAGE CI-DESSUS (${courantes.length}) : ${courantes.map((a) => a.name).join(', ')}.`
      : '\n\nTon message ci-dessus n’a AUCUNE nouvelle image jointe.'
  const blocAncien =
    anciennes.length > 0
      ? `\n\nRAPPEL — IMAGES D’UN TOUR ANTÉRIEUR (${anciennes.length}), déjà envoyées plus tôt : ${anciennes.map((a) => a.name).join(', ')} — elles ne font PAS partie du message ci-dessus.`
      : ''
  return blocCourant + blocAncien
}

function estErreurConnexion(r: AgyResultat): boolean {
  return /authenticat|log ?in|sign ?in/i.test(r.error ?? '')
}

type SpawnLike = typeof spawn

export interface AgyTransportResolution {
  model: string | undefined
  effort: string | undefined
}

const EFFORTS_CLI_AGY = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const transportsParModele = new Map<string, Partial<Record<string, string>>>()

/**
 * Mémorise le mapping `(modèle groupé, effort) -> id exact annoncé par agy models`
 * afin que l'adaptateur transmette l'identifiant réel attendu par le CLI.
 */
export function enregistrerTransportsAgy(
  modeles: ReadonlyArray<{ model: string; transportByEffort?: Partial<Record<string, string>> }>
): void {
  for (const modele of modeles) {
    if (modele.transportByEffort && Object.keys(modele.transportByEffort).length > 0) {
      transportsParModele.set(modele.model, { ...modele.transportByEffort })
    }
  }
}

export function resoudreSelectionAgy(
  model: string | undefined,
  reasoningEffort: string | undefined
): AgyTransportResolution {
  const effort =
    reasoningEffort && EFFORTS_CLI_AGY.has(reasoningEffort) ? reasoningEffort : undefined
  if (!model || model === 'default') return { model: undefined, effort }
  const transports = transportsParModele.get(model)
  if (transports) {
    const cible =
      (reasoningEffort && transports[reasoningEffort]) ??
      transports.high ??
      transports.medium ??
      Object.values(transports).find((v): v is string => typeof v === 'string')
    if (cible) return { model: cible, effort: undefined }
  }
  return { model, effort }
}

/**
 * Traduit `SendOptions.skillNodeTools` (serveur interne Autowin + serveurs MCP actifs de
 * l'utilisateur, sauf `sansServeursUtilisateur`) vers le format ACP transmis sur stdin au relais.
 * Le jeton `X-Autowin-Token` ne touche jamais `argv` ni le journal stdout.
 */
export function optionsMcpAgy(
  outils: NonNullable<SendOptions['skillNodeTools']>,
  serveursUtilisateur: readonly ServeurMcpUtilisateur[] = serveursMcpActifs()
): { mcpServers: AgyAcpMcpServer[]; outilsMcpAutorises: string[] } {
  const fusion = fusionnerServeursMcp(
    outils.mcpConfig,
    outils.sansServeursUtilisateur ? [] : serveursUtilisateur
  )
  return {
    mcpServers: traduireConfigMcpPourAgyAcp(fusion.config),
    outilsMcpAutorises: [...outils.allowedTools, ...fusion.autorises]
  }
}

/**
 * Prépare le dossier temporaire des gardes du tour pour `scripts/garde-agy-tour.mjs` :
 * le script généré par `scriptDesGardesCourant()`, la `reservation.json` du fil, les scripts de tour du
 * projet, et les alertes que Claude reçoit après un outil : tests non comptés (tour de chat) et
 * retouches sans cause (agent de run).
 * Une panne d'écriture n'empêche jamais le tour de partir.
 */
async function armerGardesTourAgy(
  opts: SendOptions,
  cwd: string | undefined
): Promise<{ env: Record<string, string>; nettoyer: () => Promise<void> }> {
  try {
    const { dossier, script, nettoyer } = await preparerGardesTour(opts, 'agy', cwd)
    if (opts.conversationId?.trim())
      // Une alerte perdue ne retire pas les protections du tour.
      await writeFile(
        join(dossier, SCRIPT_TESTS_NON_COMPTES),
        scriptHookTestsNonComptes(),
        'utf8'
      ).catch((erreur) => console.warn('[gardes] alerte des tests non comptés perdue', erreur))
    await signalDeCauseDuLancement(dossier, opts.execution)
    return { env: { AUTOWIN_AGY_GARDES_SCRIPT: script }, nettoyer }
  } catch {
    return { env: {}, nettoyer: async () => undefined }
  }
}

/**
 * Le compte Gemini actif, injecté par `index.ts` (ce module ne peut pas lire `agy-comptes.ts`, qui
 * l'importe). Non configuré, il ne rend rien : agy garde le comportement d'un compte unique.
 */
let compteActif: () => { id: string; nom: string } | undefined = () => undefined

export function configureCompteAgyActif(
  provider: () => { id: string; nom: string } | undefined
): void {
  compteActif = provider
}

export function compteAgyActif(): { id: string; nom: string } | undefined {
  try {
    return compteActif()
  } catch {
    return undefined // jamais casser un appel Gemini à cause du magasin de comptes
  }
}

export class AgyAdapter implements ProviderAdapter {
  readonly id = AGY_PROVIDER_ID
  readonly supportsExecution = true
  /** `agy acp --stdio` honore `session/resume` et le CLI natif `--resume` en conservant le cache KV. */
  readonly honoursSessionResume = true

  constructor(
    private readonly deps: {
      bin?: () => string | undefined
      /** Le compte Google d'agy est-il relié ? Défaut : `agy login --status`. */
      session?: (bin: string) => Promise<boolean>
      spawnFn?: SpawnLike
      spawnSurvivableFn?: typeof spawnSurvivable
      appDataDirs?: () => Promise<string[]> | string[]
      acpRelais?: () => string | undefined
      nodeBin?: () => string
      serveursMcp?: () => readonly ServeurMcpUtilisateur[]
    } = {}
  ) {}

  private bin(): string | undefined {
    return (this.deps.bin ?? resolveAgyBin)()
  }

  /**
   * Prêt = programme présent ET compte Google relié, d'après agy lui-même. La seule présence
   * affichait Gemini prêt alors qu'agy répondait « not logged into Antigravity » à chaque appel.
   */
  async auth(): Promise<boolean> {
    const bin = this.bin()
    return bin !== undefined && (this.deps.session ?? agyConnecte)(bin)
  }

  /** agy n'est pas sur le PATH de l'app : on lui passe son chemin résolu. */
  startLogin(): void {
    spawnLoginTerminal(planProviderLogin(AGY_PROVIDER_ID, this.bin()).command)
  }

  describePrompt(messages: Message[], opts: SendOptions, model?: string): PromptEnvelope {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')
    const relaisAcp = (this.deps.acpRelais ?? (() => resoudreRelaisAgyAcp(__dirname)))()
    return {
      provider: this.id,
      model: model ?? opts.model,
      transport: relaisAcp
        ? 'agy acp --stdio · _meta.antigravity.systemPrompt.append'
        : 'agy CLI · --input-format stream-json',
      system: opts.system,
      systemBlocks: opts.systemBlocks,
      contextBlocks: opts.contextBlocks,
      messages: lastUser ? [lastUser] : messages,
      options: {
        ...(opts.skillNodeTools
          ? {
              skillNodeTools: opts.skillNodeTools.allowedTools,
              mcpActif: true
            }
          : {}),
        resumed: Boolean(opts.resumeSessionId),
        effort: opts.reasoningEffort,
        toolProfile: opts.toolProfile
      },
      limitation:
        'Exact à l’entrée d’agy. Les ajouts internes du CLI Antigravity et la requête finale ne sont pas exposés.'
    }
  }

  async *send(
    messages: Message[],
    opts: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const bin = this.bin()
    if (!bin) throw new Error('agy introuvable — installe Antigravity CLI (agy.exe absent)')
    if (opts.signal?.aborted) throw new Error('agy : tour interrompu')
    // agy n'a qu'une session pour tout le poste : partir sur un autre compte changerait le compte actif
    // de l'utilisateur. On refuse, au lieu de vider en silence un compte qui n'est pas celui demandé.
    if (opts.compteImpose && opts.compteImpose !== compteAgyActif()?.id) {
      throw new ProviderCallError(
        `agy : le compte Gemini « ${opts.compteImpose} » n'est pas le compte actif, et agy ne sait pas en changer pour un seul appel.`,
        { retryable: false }
      )
    }
    const selection = resoudreSelectionAgy(opts.model, opts.reasoningEffort)
    const model = selection.model
    const modeleExige = opts.modeleAgyExige
    const modeleRefuse = (usage?: Usage): ProviderCallError =>
      new ProviderCallError('agy : sélection du modèle refusée ou non confirmée', {
        code: 'modele-refuse',
        retryable: false,
        usage
      })
    // Avant confirmation, une panne n'est pas imputable au modèle demandé.
    const modeleSurErreur = modeleExige ? undefined : (model ?? 'default')
    const fil = filDeLAppel(opts)
    const cwd =
      opts.execution?.cwd ??
      opts.workspaceCwd?.trim() ??
      process.env[AUTOWIN_WORKSPACE_ENV]?.trim() ??
      undefined
    const sansOutil = opts.toolProfile === 'sans-outil'
    const lectureSeule =
      !sansOutil &&
      (opts.execution?.sandbox === 'read-only' ||
        opts.toolProfile === 'watchdog-read-only' ||
        opts.toolProfile === 'lecture-seule')
    // Un tour de chat outillé (hors surveillance / lecture seule / sans outil) et un run en
    // écriture reçoivent `--dangerously-skip-permissions` : sans lui, agy lancé en mode caché
    // (`windowsHide: true`) reste en `request-review` et son bac à sable AppContainer échoue en
    // 0xC0000142 sur run_command.
    const outille = !sansOutil && !lectureSeule && (Boolean(opts.execution?.cwd) || Boolean(fil))
    const resumeSessionId = opts.resumeSessionId?.trim() || undefined
    const relaisAcp = (this.deps.acpRelais ?? (() => resoudreRelaisAgyAcp(__dirname)))()
    if (modeleExige && (!relaisAcp || model !== modeleExige)) throw modeleRefuse()

    // Pièces jointes non-texte du dernier message : images natives en ACP (`{ type: 'image' }`) +
    // fichiers binaires (ou repli non-ACP) matérialisés dans un dossier passé par `--add-dir`.
    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')
    const piecesNonTexte = (lastUserMessage?.attachments ?? []).filter((a) => a.kind !== 'text')
    const imagesJointes = relaisAcp
      ? piecesNonTexte.filter(
          (a) => a.kind === 'image' && Boolean(a.content) && Boolean(a.mimeType)
        )
      : []
    const imagesAcp: AgyAcpImage[] = imagesJointes.map((a) => ({
      data: a.content,
      mimeType: a.mimeType
    }))
    const fichiersAMaterialiser = relaisAcp
      ? piecesNonTexte.filter((a) => a.kind !== 'image')
      : piecesNonTexte
    const materialized: MaterializedAttachments | undefined = fichiersAMaterialiser.length
      ? materializeClaudeAttachments(
          fichiersAMaterialiser,
          'Utilise read_file uniquement pour consulter ces fichiers si nécessaire.',
          fil
        )
      : undefined
    const addDirs = materialized ? [materialized.dir] : []

    let mutationBefore: Awaited<ReturnType<typeof captureWorkspaceMutationSnapshot>> | undefined
    try {
      mutationBefore =
        opts.execution?.causallyIsolated && opts.execution.sandbox !== 'read-only'
          ? await captureWorkspaceMutationSnapshot(
              opts.execution.cwd,
              opts.execution.causalWatchPaths
            )
          : undefined
      if (opts.signal?.aborted) throw new Error('agy : tour interrompu')
    } catch (erreur) {
      await materialized?.cleanup()
      throw erreur
    }

    // Le fil part par stdin (une ligne NDJSON), jamais en argument : un long fil dépassait la
    // limite de 32 767 caractères de la ligne de commande Windows → spawn ENAMETOOLONG.
    // `-p=` vide + --input-format stream-json : accepté par agy 1.5.0+.
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '-p=']
    if (model) args.push('--model', model)
    if (selection.effort) args.push('--effort', selection.effort)
    if (outille) args.push('--dangerously-skip-permissions')
    if (resumeSessionId) args.push('--resume', resumeSessionId)
    for (const dir of addDirs) args.push('--add-dir', dir)
    // LA COPIE DU FIL S'OUVRE À SA PREMIÈRE ÉCRITURE : le contrôle personnel d'agy (`hooks-des-cli.ts`)
    // trouve la conf de ce lancement par son environnement. agy laisse son contrôle attendre l'ouverture.
    const copieALaDemande = await armerCopieALaDemandeDuCli({
      conversationId: opts.conversationId,
      cwd,
      attenteLongue: true
    })
    const gardesTour = await armerGardesTourAgy(opts, cwd)
    const mcp =
      relaisAcp && opts.skillNodeTools
        ? optionsMcpAgy(opts.skillNodeTools, (this.deps.serveursMcp ?? serveursMcpActifs)())
        : undefined
    const promptBase =
      relaisAcp || resumeSessionId ? promptDuFil(messages) : promptDuFil(messages, opts.system)
    const promptFinal = `${promptBase}${suffixeImagesAcp(imagesJointes)}${materialized?.promptSuffix ?? ''}`
    // En dev, éviter `electron.exe` qui verrouille node_modules/electron au redémarrage ;
    // dans l'app installée, `runtimeRelaisCourant` garde l'exe de l'app (capable de lire app.asar).
    const commandeBin = relaisAcp ? (this.deps.nodeBin ?? (() => runtimeRelaisCourant()))() : bin
    const commandeArgs = relaisAcp ? [relaisAcp] : args
    const entreeJson = relaisAcp
      ? JSON.stringify({
          bin,
          cwd,
          model,
          effort: selection.effort,
          outille,
          prompt: promptFinal,
          ...(!resumeSessionId && opts.system ? { system: opts.system } : {}),
          ...(resumeSessionId ? { resumeSessionId } : {}),
          ...(lectureSeule ? { outilsLectureSeule: true } : {}),
          ...(sansOutil ? { refuserTousOutils: true } : {}),
          ...(modeleExige ? { exigerModele: true } : {}),
          ...(addDirs.length > 0 ? { addDirs } : {}),
          ...(imagesAcp.length > 0 ? { images: imagesAcp } : {}),
          ...(mcp ? { mcpServers: mcp.mcpServers, outilsMcpAutorises: mcp.outilsMcpAutorises } : {})
        }) + '\n'
      : JSON.stringify({
          event: 'user',
          message: { role: 'user', content: promptFinal }
        }) + '\n'
    // Clés du coffre, sans celles qui feraient quitter à agy la connexion par compte Google.
    // Comme Claude : `AUTOWIN_FIL_DU_CHAT` pour un tour de chat (pas `AUTOWIN_CONVERSATION_ID`,
    // réservé aux étapes de run via `agentEnv` : sinon les gardes désactivent les orientations en
    // direct), `NON_INTERACTIVE_ENV` pour couper toute fenêtre git/SSH, et `AUTOWIN_AGY_GARDES_SCRIPT`
    // pour le pont de gardes du tour (`scripts/garde-agy-tour.mjs`).
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...envDuCoffre('agy'),
      ...(opts.conversationId?.trim() ? { AUTOWIN_FIL_DU_CHAT: opts.conversationId.trim() } : {}),
      ...envDesBrouillonsAPoser(opts.conversationId),
      ...opts.execution?.agentEnv,
      ...NON_INTERACTIVE_ENV,
      ...copieALaDemande.env,
      ...gardesTour.env,
      ...(relaisAcp ? { ELECTRON_RUN_AS_NODE: '1' } : {})
    }
    // Ne pas hériter d'un `AUTOWIN_CONVERSATION_ID` du processus parent dans un tour de chat :
    // seul `agentEnv` d'un run pose cette variable (sinon le script de gardes coupe les
    // orientations utilisateur en direct).
    if (opts.conversationId?.trim() && !opts.execution?.agentEnv?.AUTOWIN_CONVERSATION_ID) {
      delete env.AUTOWIN_CONVERSATION_ID
    }
    if (opts.signal?.aborted) {
      copieALaDemande.arreter()
      await gardesTour.nettoyer()
      await materialized?.cleanup()
      throw new Error('agy : tour interrompu')
    }

    opts.observePrompt?.(this.describePrompt(messages, opts, model))
    const libererEveil = gardeEveil.prendre()
    const onJournal = opts.execution?.onJournal ?? opts.onJournal
    const spawnToken = randomUUID()
    let enfant: ChildProcess
    let runSurvivable: SurvivableRun | undefined
    let childPid: number | undefined
    if (this.deps.spawnFn) {
      try {
        enfant = this.deps.spawnFn(commandeBin, commandeArgs, {
          cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        })
      } catch (erreur) {
        libererEveil()
        copieALaDemande.arreter()
        await gardesTour.nettoyer()
        await materialized?.cleanup()
        throw erreur
      }
      enfant.stdin?.on('error', () => {
        /* agy mort avant d'avoir lu : son événement close signale la fin */
      })
      enfant.stdin?.end(entreeJson)
    } else {
      // Couche commune survivable : sortie vers un journal disque et processus détaché, pour que
      // le tour Gemini survive à un redémarrage d'Autowin OS et reparte tout seul à l'ouverture.
      opts.execution?.onSpawnIntent?.(spawnToken, true)
      try {
        runSurvivable = (this.deps.spawnSurvivableFn ?? spawnSurvivable)({
          bin: commandeBin,
          args: commandeArgs,
          cwd,
          env,
          runId: spawnToken,
          stdin: entreeJson,
          onJournalPrepared: onJournal
            ? (journalPath) => onJournal(spawnToken, journalPath)
            : undefined
        })
      } catch (erreur) {
        opts.execution?.onSpawnIntent?.(spawnToken, false)
        libererEveil()
        copieALaDemande.arreter()
        await gardesTour.nettoyer()
        await materialized?.cleanup()
        throw erreur
      }
      enfant = runSurvivable.child
      childPid = enfant.pid
      if (childPid) {
        if (opts.execution?.onSpawned) opts.execution.onSpawned(spawnToken, childPid)
        else {
          opts.execution?.onProcess?.(childPid, true)
          opts.execution?.onSpawnIntent?.(spawnToken, false)
        }
      } else {
        opts.execution?.onSpawnIntent?.(spawnToken, false)
      }
    }

    const file: Array<{ brute: string; lue: LigneAgy }> = []
    let reveil: (() => void) | undefined
    let fini = false
    let enfantFerme = false
    let resultatRecu = false
    let arretDemande = false
    let motifTerminaison: string | undefined
    let silence: SilenceDuModele | undefined
    let reste = ''
    let stderrTail = ''
    let conversationIdAgy: string | undefined
    let raisonnementDirectVu = false

    const arreter = (): void => {
      if (arretDemande) return
      arretDemande = true
      try {
        if (runSurvivable) killEscalate(enfant, { relais: runSurvivable.relais })
        else enfant.kill()
      } catch {
        /* déjà mort */
      }
      reveil?.()
    }
    opts.signal?.addEventListener('abort', arreter, { once: true })
    opts.execution?.registerTermination?.((raison) => {
      motifTerminaison = raison
      arreter()
    })

    const lignesDAttente: string[] = []
    const attentes = suivreLesAttentes({
      provider: this.id,
      cle: spawnToken,
      pidCli: enfant.pid,
      fil: opts.conversationId?.trim() || filDuLancement(env),
      emettre: (ligne) => {
        lignesDAttente.push(ligne)
        reveil?.()
      },
      relance: opts.relanceDuMuet,
      agir: (constat) => {
        silence = constat
        reveil?.()
      }
    })
    const pousser = (brute: string, l: LigneAgy): void => {
      if (l.kind === 'raisonnement' || (l.kind === 'texte' && Boolean(l.raisonnement))) {
        raisonnementDirectVu = true
      }
      file.push({ brute, lue: l })
      reveil?.()
    }
    const traiterLigneBrute = (ligneBrute: string): void => {
      if (!conversationIdAgy) conversationIdAgy = lireConversationIdAgy(ligneBrute)
      attentes.lireLigne(ligneBrute)
      pousser(ligneBrute, lireLigneAgy(ligneBrute))
    }
    const terminer = (): void => {
      if (fini) return
      if (reste) traiterLigneBrute(reste)
      reste = ''
      fini = true
      reveil?.()
    }
    const cloreProcessus = (): void => {
      if (enfantFerme) return
      enfantFerme = true
      if (childPid) opts.execution?.onProcess?.(childPid, false)
      reveil?.()
    }

    if (runSurvivable) {
      enfant.on('close', cloreProcessus)
      enfant.on('error', cloreProcessus)
      // `fini` ne tombe qu'après le drain complet du journal par `tail` : sinon les dernières
      // lignes (dont l'événement `result`) pourraient être manquées à la fermeture du relais.
      void runSurvivable
        .tail(traiterLigneBrute, { isComplete: () => enfantFerme, signal: opts.signal })
        .catch(() => undefined)
        .finally(terminer)
    } else {
      enfant.stdout?.setEncoding('utf8')
      enfant.stdout?.on('data', (morceau: string) => {
        reste += morceau
        const lignes = reste.split(/\r?\n/)
        reste = lignes.pop() ?? ''
        for (const l of lignes) traiterLigneBrute(l)
      })
      enfant.stderr?.setEncoding('utf8')
      enfant.stderr?.on('data', (morceau: string) => {
        stderrTail = (stderrTail + morceau).slice(-800)
      })
      enfant.on('close', terminer)
      enfant.on('error', terminer)
    }

    const lecteurTranscript = creerLecteurTranscriptAgy(
      this.deps.appDataDirs ?? (() => dossiersAppDataAgyParDefaut())
    )
    const sondeTranscript = setInterval(() => reveil?.(), 400)
    sondeTranscript.unref?.()

    let texte = ''
    let texteFinish = ''
    let derniereEtapeUsage: AgyUsageBrut | undefined
    let aEmisDuRaisonnement = false
    const reasoningFragments: string[] = []
    const executionEvidence: ExecutionEvidence[] = []
    const suiviEtapes = new SuiviEtapesAgy()
    const coupeBoucle = creerCoupeBoucle()
    const guetDeQuota = new GuetDeQuotaAgy()

    const drainerTranscript = async (finDuTour = false): Promise<StreamChunk[]> => {
      if (raisonnementDirectVu || !conversationIdAgy) return []
      const pensees = await lecteurTranscript.lire(conversationIdAgy, finDuTour)
      const morceaux: StreamChunk[] = []
      for (const p of pensees) {
        reasoningFragments.push(p)
        const texteRaisonnement = aEmisDuRaisonnement ? `\n\n${p}` : p
        aEmisDuRaisonnement = true
        morceaux.push({ delta: '', reasoning: texteRaisonnement })
      }
      return morceaux
    }

    try {
      for (;;) {
        while (lignesDAttente.length > 0) yield { delta: '', status: lignesDAttente.shift()! }
        const entreeFile = file.shift()
        if (!entreeFile) {
          for (const chunk of await drainerTranscript(fini)) yield chunk
          if ((fini || opts.signal?.aborted || motifTerminaison || silence) && file.length === 0)
            break
          if (file.length > 0) continue
          await new Promise<void>((r) => (reveil = r))
          reveil = undefined
          continue
        }
        const { brute: ligneBrute, lue: l } = entreeFile
        const etapes = suiviEtapes.traiterLigne(ligneBrute)
        if (etapes.consommee) {
          for (const chunk of await drainerTranscript(false)) yield chunk
          for (const ligneEtape of etapes.lignes) yield { delta: '', status: ligneEtape }
          continue
        }
        if (l.kind === 'connexion' || l.kind === 'verification') {
          throw new ProviderCallError(
            l.kind === 'connexion' ? AGY_CONNEXION_REQUISE : AGY_VERIFICATION_REQUISE,
            {
              code: 'auth',
              retryable: false,
              resolvedModel: modeleSurErreur
            }
          )
        }
        if (l.kind === 'ignore') {
          for (const chunk of await drainerTranscript(false)) yield chunk
          continue
        }
        const avisRendu = guetDeQuota.rendre(l)
        if (avisRendu) {
          texte += avisRendu
          yield { delta: avisRendu, ...(opts.texteEnDirect ? { apercu: avisRendu } : {}) }
        }
        if (guetDeQuota.retenir(l)) continue
        if (l.kind === 'raisonnement') {
          raisonnementDirectVu = true
          aEmisDuRaisonnement = true
          if (l.usage) derniereEtapeUsage = l.usage
          reasoningFragments.push(l.texte)
          yield { delta: '', reasoning: l.texte }
          continue
        }
        if (l.kind === 'texte') {
          if (l.raisonnement) {
            raisonnementDirectVu = true
            aEmisDuRaisonnement = true
            reasoningFragments.push(l.raisonnement)
            yield { delta: '', reasoning: l.raisonnement }
          } else {
            for (const chunk of await drainerTranscript(false)) yield chunk
          }
          texte += l.texte
          if (l.usage) derniereEtapeUsage = l.usage
          yield { delta: l.texte, ...(opts.texteEnDirect ? { apercu: l.texte } : {}) }
          continue
        }
        if (l.kind === 'etape_usage') {
          for (const chunk of await drainerTranscript(false)) yield chunk
          derniereEtapeUsage = l.usage
          continue
        }
        if (l.kind === 'finish_texte') {
          for (const chunk of await drainerTranscript(false)) yield chunk
          texteFinish = l.texte
          continue
        }
        if (l.kind === 'statut') {
          for (const chunk of await drainerTranscript(false)) yield chunk
          const preuveInfo = extrairePreuveOutilAgy(ligneBrute, cwd, Date.now())
          yield {
            delta: '',
            status: l.status,
            ...(l.statusTarget ? { statusTarget: l.statusTarget } : {}),
            ...(l.statusDetail ? { statusDetail: l.statusDetail } : {})
          }
          if (preuveInfo) {
            executionEvidence.push(preuveInfo.preuve)
            if (preuveInfo.tests && preuveInfo.tests.length > 0) {
              yield { delta: '', testsDuTerminal: preuveInfo.tests }
            }
            if (preuveInfo.enErreur) {
              const ligneErr = ligneDErreurDAction(
                preuveInfo.nom,
                String(redactTrace(preuveInfo.sortie))
              )
              if (ligneErr) yield { delta: '', status: ligneErr }
            }
            const motifBoucle = coupeBoucle.observer(
              preuveInfo.nom,
              preuveInfo.params,
              preuveInfo.enErreur,
              preuveInfo.sortie
            )
            if (motifBoucle) {
              yield { delta: '', status: motifBoucle }
              arreter()
              throw erreurDeBoucle(motifBoucle)
            }
          }
          continue
        }
        if (l.kind === 'resultat') {
          const r = l.resultat
          if (
            modeleExige &&
            (r.code === 'modele-refuse' ||
              ((!r.status || r.status === 'SUCCESS') && r.modeleConfirme !== modeleExige))
          ) {
            throw modeleRefuse(normaliserUsageAgy(r.usage, derniereEtapeUsage))
          }
          const refusDeQuota = guetDeQuota.refus(r)
          if (refusDeQuota) {
            throw new ProviderCallError(`agy : ${refusDeQuota}`, {
              retryable: false,
              usage: normaliserUsageAgy(r.usage, derniereEtapeUsage),
              resolvedModel: modeleSurErreur
            })
          }
          if (r.status && r.status !== 'SUCCESS') {
            const usageErreur = normaliserUsageAgy(r.usage, derniereEtapeUsage)
            const msgErreur = estErreurConnexion(r)
              ? AGY_CONNEXION_REQUISE
              : `agy : ${r.error || r.status || 'échec sans détail'}`
            const sessionPerdue = /failed to read session|session .*not found/i.test(r.error ?? '')
            const nonRejouable =
              estErreurConnexion(r) ||
              estMurDeQuota(r.error) ||
              classifyProviderFailure(r.error ?? '') === 'refused'
            const retryable = sessionPerdue
              ? true
              : nonRejouable
                ? false
                : (usageErreur?.inputTokens ?? 0) === 0 && (usageErreur?.outputTokens ?? 0) === 0
            throw new ProviderCallError(msgErreur, {
              code: estErreurConnexion(r)
                ? 'auth'
                : sessionPerdue
                  ? 'session-introuvable'
                  : undefined,
              retryable,
              usage: usageErreur,
              resolvedModel: modeleSurErreur
            })
          }
          if (
            r.conversation_id &&
            !conversationIdAgy &&
            identifiantConversationAgySur(r.conversation_id)
          ) {
            conversationIdAgy = r.conversation_id
          }
          for (const chunk of await drainerTranscript(true)) yield chunk
          if (
            (r.usage?.thinking_tokens ?? 0) > 0 &&
            reasoningFragments.length === 0 &&
            conversationIdAgy &&
            !fini
          ) {
            await Promise.race([
              new Promise<void>((res) => {
                enfant.once('close', () => res())
              }),
              new Promise<void>((res) => setTimeout(res, 250))
            ])
            for (const chunk of await drainerTranscript(true)) yield chunk
          }
          const reponseFinale =
            typeof r.response === 'string' && r.response.length > 0 ? r.response : ''
          const final = reponseFinale || texte || texteFinish
          if (final.length > texte.length && final.startsWith(texte)) {
            const deltaFinal = final.slice(texte.length)
            yield { delta: deltaFinal, ...(opts.texteEnDirect ? { apercu: deltaFinal } : {}) }
          }
          if (mutationBefore && opts.execution) {
            await appendWorkspaceMutationEvidence(
              mutationBefore,
              opts.execution.cwd,
              executionEvidence
            )
          }
          attestIsolatedVerificationEvidence(
            executionEvidence,
            opts.execution?.causallyIsolated === true,
            opts.execution?.learningOracles
          )
          const artifacts = artifactsFromExecutionEvidence(executionEvidence, {
            provider: this.id,
            model: model ?? 'default',
            workspaceRoot: cwd
          })
          const usage = normaliserUsageAgy(r.usage, derniereEtapeUsage)
          const thinking = joinThinking(reasoningFragments)
          resultatRecu = true
          return {
            text: final,
            provider: this.id,
            sessionId: r.conversation_id || conversationIdAgy || undefined,
            systemInjected: Boolean(opts.system),
            usage,
            ...(executionEvidence.length > 0 ? { executionEvidence } : {}),
            ...(artifacts.length > 0 ? { artifacts } : {}),
            ...(thinking ? { thinking } : {}),
            model: modeleExige ? r.modeleConfirme : (model ?? 'default')
          }
        }
      }
      if (motifTerminaison) throw new Error(motifTerminaison)
      if (opts.signal?.aborted) throw new Error('agy : tour interrompu')
      if (silence) {
        throw new ModeleMuet({
          provider: this.id,
          silence,
          session: conversationIdAgy ?? resumeSessionId,
          texte: texte || texteFinish,
          usage: normaliserUsageAgy(derniereEtapeUsage, derniereEtapeUsage),
          modele: modeleSurErreur,
          pid: enfant.pid
        })
      }
      const detailStderr = stderrTail
        .trim()
        .split(/[\r\n]+/)
        .filter(Boolean)
        .slice(-3)
        .join(' | ')
      throw new Error(
        'agy : le programme s’est arrêté sans rendre de résultat' +
          (detailStderr ? ` — ${detailStderr}` : '')
      )
    } catch (erreur) {
      if (executionEvidence.length > 0) attacherEvidenceALErreur(erreur, executionEvidence)
      throw erreur
    } finally {
      attentes.arreter()
      libererEveil()
      clearInterval(sondeTranscript)
      opts.signal?.removeEventListener('abort', arreter)
      // En mode survivable, ne pas tuer un relais qui vient de rendre son résultat : il écrit sa
      // preuve `.exit.json` et se ferme tout seul dès la sortie d'agy.
      if (!resultatRecu || opts.signal?.aborted || !runSurvivable) arreter()
      runSurvivable?.release()
      copieALaDemande.arreter()
      void gardesTour.nettoyer()
      void materialized?.cleanup()
    }
  }
}

/** Entrée du catalogue : le modèle par défaut d'agy, proposé seulement si le programme est présent. */
export function modelesAgy(resoudre: () => string | undefined = resolveAgyBin): Array<{
  id: string
  provider: string
  model: string
  label: string
  reasoningEfforts: Array<'none'>
  defaultReasoningEffort: 'none'
  dynamicallyLoaded: boolean
}> {
  if (!resoudre()) return []
  return [
    {
      id: `${AGY_PROVIDER_ID}/default`,
      provider: AGY_PROVIDER_ID,
      model: 'default',
      label: 'Gemini (agy, abonnement Google)',
      reasoningEfforts: ['none'],
      defaultReasoningEffort: 'none',
      dynamicallyLoaded: true
    }
  ]
}
