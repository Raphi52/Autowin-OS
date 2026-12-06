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
import type { ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { planProviderLogin, spawnLoginTerminal } from './provider-login'
import { joinThinking } from './thinking'
import type { Message, ProviderAdapter, SendOptions, SendResult, StreamChunk, Usage } from './types'
import { envDuCoffre } from './cles-du-coffre'
import { promptDuFil } from './prompt-du-fil'
import { resoudreRelaisAgyAcp, traduireConfigMcpPourAgyAcp, type AgyAcpMcpServer } from './agy-acp'
import { fusionnerServeursMcp, serveursMcpActifs, type ServeurMcpUtilisateur } from './mcp-servers'
import { killEscalate } from './watchdog'
import { armerCopieALaDemandeDuCli } from '../copies/copie-a-la-demande-app'
import { runtimeRelaisCourant, spawnSurvivable, type SurvivableRun } from '../runs/survivable-spawn'
import { AUTOWIN_WORKSPACE_ENV } from '../../shared/app-identity'

export const AGY_PROVIDER_ID = 'agy'

/** Message rendu quand agy réclame une connexion : le tour échoue tout de suite, sans attendre 60 s. */
export const AGY_CONNEXION_REQUISE =
  "agy n'est pas connecté à ton compte Google — lance une fois agy dans un terminal (bouton « Se connecter » du moteur) puis réessaie"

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

export interface AgyUsageBrut {
  input_tokens?: number
  output_tokens?: number
  thinking_tokens?: number
  cache_read_tokens?: number
}

export interface AgyResultat {
  status?: string
  response?: string
  error?: string
  conversation_id?: string
  usage?: AgyUsageBrut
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
    'SearchPath',
    'Query',
    'Pattern',
    'Url'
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
    return { kind: 'resultat', resultat: evt.result as AgyResultat }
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
  const aDuCache = typeof brut.cache_read_tokens === 'number'
  const derniereFrais = derniereEtape?.input_tokens
  const derniereCache = derniereEtape?.cache_read_tokens ?? 0
  const derniereEntree =
    typeof derniereFrais === 'number' ? derniereFrais + derniereCache : undefined
  return {
    inputTokens: frais + cache,
    outputTokens: brut.output_tokens ?? 0,
    ...(aDuCache ? { cacheReadTokens: cache } : {}),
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

export class AgyAdapter implements ProviderAdapter {
  readonly id = AGY_PROVIDER_ID
  readonly supportsExecution = true
  readonly honoursSessionResume = false

  constructor(
    private readonly deps: {
      bin?: () => string | undefined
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

  /** Programme présent = prêt ; une session expirée se voit au premier tour (message de connexion). */
  async auth(): Promise<boolean> {
    return this.bin() !== undefined
  }

  /** agy n'est pas sur le PATH de l'app : on lui passe son chemin résolu. */
  startLogin(): void {
    spawnLoginTerminal(planProviderLogin(AGY_PROVIDER_ID, this.bin()).command)
  }

  async *send(
    messages: Message[],
    opts: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const bin = this.bin()
    if (!bin) throw new Error('agy introuvable — installe Antigravity CLI (agy.exe absent)')
    const selection = resoudreSelectionAgy(opts.model, opts.reasoningEffort)
    const model = selection.model
    const fil = opts.conversationId?.trim()
    const cwd =
      opts.execution?.cwd ??
      opts.workspaceCwd?.trim() ??
      process.env[AUTOWIN_WORKSPACE_ENV]?.trim() ??
      undefined
    // Un tour de chat outillé (hors surveillance / lecture seule / sans outil) et un run reçoivent
    // `--dangerously-skip-permissions` : sans lui, agy lancé en mode caché (`windowsHide: true`)
    // reste en `request-review` et son bac à sable AppContainer échoue en 0xC0000142 sur run_command.
    const outille =
      Boolean(opts.execution?.cwd) ||
      Boolean(
        fil &&
        opts.toolProfile !== 'watchdog-read-only' &&
        opts.toolProfile !== 'lecture-seule' &&
        opts.toolProfile !== 'sans-outil'
      )
    // Le fil part par stdin (une ligne NDJSON), jamais en argument : un long fil dépassait la
    // limite de 32 767 caractères de la ligne de commande Windows → spawn ENAMETOOLONG
    // (2026-11-04). `-p=` vide + --input-format stream-json : accepté par agy 1.5.0.
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '-p=']
    if (model) args.push('--model', model)
    if (selection.effort) args.push('--effort', selection.effort)
    if (outille) args.push('--dangerously-skip-permissions')
    // LA COPIE DU FIL S'OUVRE À SA PREMIÈRE ÉCRITURE : le contrôle personnel d'agy (`hooks-des-cli.ts`)
    // trouve la conf de ce lancement par son environnement. agy laisse son contrôle attendre l'ouverture.
    const copieALaDemande = await armerCopieALaDemandeDuCli({
      conversationId: opts.conversationId,
      cwd,
      attenteLongue: true
    })
    const relaisAcp = (this.deps.acpRelais ?? (() => resoudreRelaisAgyAcp(__dirname)))()
    const mcp =
      relaisAcp && opts.skillNodeTools
        ? optionsMcpAgy(opts.skillNodeTools, (this.deps.serveursMcp ?? serveursMcpActifs)())
        : undefined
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
          prompt: promptDuFil(messages, opts.system),
          ...(mcp ? { mcpServers: mcp.mcpServers, outilsMcpAutorises: mcp.outilsMcpAutorises } : {})
        }) + '\n'
      : JSON.stringify({
          event: 'user',
          message: { role: 'user', content: promptDuFil(messages, opts.system) }
        }) + '\n'
    // Clés du coffre, sans celles qui feraient quitter à agy la connexion par compte Google.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...envDuCoffre('agy'),
      ...(fil ? { AUTOWIN_CONVERSATION_ID: fil } : {}),
      ...opts.execution?.agentEnv,
      ...copieALaDemande.env,
      ...(relaisAcp ? { ELECTRON_RUN_AS_NODE: '1' } : {})
    }
    if (opts.signal?.aborted) {
      copieALaDemande.arreter()
      throw new Error('agy : tour interrompu')
    }

    const onJournal = opts.execution?.onJournal ?? opts.onJournal
    const spawnToken = randomUUID()
    let enfant: ChildProcess
    let runSurvivable: SurvivableRun | undefined
    let childPid: number | undefined
    if (this.deps.spawnFn) {
      enfant = this.deps.spawnFn(commandeBin, commandeArgs, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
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
        copieALaDemande.arreter()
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

    const file: LigneAgy[] = []
    let reveil: (() => void) | undefined
    let fini = false
    let enfantFerme = false
    let resultatRecu = false
    let arretDemande = false
    let motifTerminaison: string | undefined
    let reste = ''
    let conversationIdAgy: string | undefined
    let raisonnementDirectVu = false

    const arreter = (): void => {
      if (arretDemande) return
      arretDemande = true
      try {
        if (runSurvivable) killEscalate(enfant)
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

    const pousser = (l: LigneAgy): void => {
      if (l.kind === 'raisonnement' || (l.kind === 'texte' && Boolean(l.raisonnement))) {
        raisonnementDirectVu = true
      }
      file.push(l)
      reveil?.()
    }
    const traiterLigneBrute = (ligneBrute: string): void => {
      if (!conversationIdAgy) conversationIdAgy = lireConversationIdAgy(ligneBrute)
      pousser(lireLigneAgy(ligneBrute))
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
        const l = file.shift()
        if (!l) {
          for (const chunk of await drainerTranscript(fini)) yield chunk
          if ((fini || opts.signal?.aborted || motifTerminaison) && file.length === 0) break
          if (file.length > 0) continue
          await new Promise<void>((r) => (reveil = r))
          reveil = undefined
          continue
        }
        if (l.kind === 'connexion') throw new Error(AGY_CONNEXION_REQUISE)
        if (l.kind === 'ignore') {
          for (const chunk of await drainerTranscript(false)) yield chunk
          continue
        }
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
          yield { delta: l.texte }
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
          yield {
            delta: '',
            status: l.status,
            ...(l.statusTarget ? { statusTarget: l.statusTarget } : {}),
            ...(l.statusDetail ? { statusDetail: l.statusDetail } : {})
          }
          continue
        }
        if (l.kind === 'resultat') {
          const r = l.resultat
          if (r.status && r.status !== 'SUCCESS') {
            throw new Error(
              estErreurConnexion(r)
                ? AGY_CONNEXION_REQUISE
                : `agy : ${r.error || r.status || 'échec sans détail'}`
            )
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
          if (final.length > texte.length && final.startsWith(texte))
            yield { delta: final.slice(texte.length) }
          const usage = normaliserUsageAgy(r.usage, derniereEtapeUsage)
          const thinking = joinThinking(reasoningFragments)
          resultatRecu = true
          return {
            text: final,
            provider: this.id,
            sessionId: r.conversation_id || conversationIdAgy || undefined,
            systemInjected: Boolean(opts.system),
            usage,
            ...(thinking ? { thinking } : {}),
            model: model ?? 'default'
          }
        }
      }
      if (motifTerminaison) throw new Error(motifTerminaison)
      if (opts.signal?.aborted) throw new Error('agy : tour interrompu')
      throw new Error('agy : le programme s’est arrêté sans rendre de résultat')
    } finally {
      clearInterval(sondeTranscript)
      opts.signal?.removeEventListener('abort', arreter)
      // En mode survivable, ne pas tuer un relais qui vient de rendre son résultat : il écrit sa
      // preuve `.exit.json` et se ferme tout seul dès la sortie d'agy.
      if (!resultatRecu || opts.signal?.aborted || !runSurvivable) arreter()
      runSurvivable?.release()
      copieALaDemande.arreter()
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
