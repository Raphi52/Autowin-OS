import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { lancerSondeCodex } from './codex-sonde-hors-fil'
import { createInterface } from 'node:readline'
import { codexLauncher } from './codex'
import { withCodexAccountEnv } from './codex-comptes'
import { killEscalate } from './watchdog'

/*
 * CATALOGUE DES MODÈLES CHATGPT — rétabli le 2026-10-31 (« ajoute les modèles de ChatGPT
 * à Autowin OS et branche tout ce qu'il faut »), après son retrait du 2026-09-04 (db73f84d).
 *
 * La source est le protocole officiel `codex app-server` (`model/list`) du CLI installé et connecté :
 * c'est le catalogue RÉEL du compte, jamais une liste figée. Mesuré le 2026-10-31 : le CLI 0.151
 * rendait terra/luna 5.6 ; le 0.166 ajoute `gpt-6-luna` (défaut). La liste dépend donc aussi de la
 * version du CLI, pas seulement du compte.
 */

export interface CodexAppServerModel {
  id: string
  model: string
  displayName: string
  hidden: boolean
  isDefault: boolean
  defaultReasoningEffort: string
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>
  /** Deux représentations observées dans model/list avec Codex 0.177.4. */
  additionalSpeedTiers?: string[]
  serviceTiers?: Array<{ id: string; name?: string; description?: string }>
}

type SpawnCodex = (
  command: string,
  args: string[],
  options: { stdio: ['pipe', 'pipe', 'pipe']; windowsHide: boolean; env?: NodeJS.ProcessEnv }
) => ChildProcessWithoutNullStreams

export interface CodexModelSourceOptions {
  /** Une liste seule peut venir du catalogue embarqué, même après un 401. */
  onCompteVerifie?: () => void
  spawnFn?: SpawnCodex
  /**
   * L'env du CLI. Par défaut celui du compte ChatGPT actif (`CODEX_HOME`) : le catalogue et le
   * quota sont ceux de l'abonnement en cours. La sonde d'identité y pose le dossier du compte lu.
   */
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  codexBin?: string
  appData?: string
  platform?: NodeJS.Platform
  /** Injectable pour le test : sinon `process.arch`, qui decide du triplet du binaire natif. */
  arch?: string
  /** Injectable pour le test : présence d'un fichier sur le disque. */
  exists?: (path: string) => boolean
}

function commandSpec(options: CodexModelSourceOptions): { command: string; args: string[] } {
  const configured = options.codexBin ?? process.env.CODEX_BIN
  if (configured) return { command: configured, args: ['app-server'] }
  // MÊME résolution que `codex exec` : binaire NATIF d'abord (le wrapper `codex.js` relance le natif
  // sans `windowsHide`, d'où une console visible — mesuré le 2026-08-05), préfixe npm de %APPDATA%
  // puis PATH. Elle jette « Codex CLI introuvable » quand rien n'est installé.
  const launcher = codexLauncher(
    'appData' in options ? options.appData : process.env.APPDATA,
    options.exists,
    options.platform,
    options.arch
  )
  return { command: launcher.executable, args: [...launcher.prefixArgs, 'app-server'] }
}

type CodexRequest =
  | { method: 'account/read'; params: { refreshToken: false } }
  | { method: 'account/rateLimits/read'; params?: Record<string, never> }
  | {
      method: 'model/list'
      params: { cursor: string | null; limit: number; includeHidden: boolean }
    }

/** Le catalogue et les droits éventuels sont lus dans la même session du CLI. */
async function queryCodexAppServer<T>(
  options: CodexModelSourceOptions,
  first: CodexRequest,
  read: (result: unknown) => { value: T; verifierCompte?: boolean } | { next: CodexRequest }
): Promise<T> {
  const spec = commandSpec(options)
  const env = options.env ?? withCodexAccountEnv(process.env)
  const child = options.spawnFn
    ? options.spawnFn(spec.command, spec.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env
      })
    : lancerSondeCodex(spec.command, spec.args, env)
  const timeoutMs = options.timeoutMs ?? 10_000

  return new Promise<T>((resolve, reject) => {
    let settled = false
    let pendingId = 1
    let verification: { catalogue: T; forfait?: string } | undefined
    let forfaitAnnonce: string | undefined
    let compteModifie = false
    let stderr = ''
    let catalogueDeRepli = false
    const lines = createInterface({ input: child.stdout })

    const cleanup = (): void => {
      settled = true
      clearTimeout(timeout)
      lines.close()
      try {
        child.stdin.end()
      } catch {
        // Process déjà fermé.
      }
      killEscalate(child)
    }
    const finish = (value: T): void => {
      cleanup()
      resolve(value)
    }
    const fail = (error: Error): void => {
      if (settled) return
      // Seul le contrôle facultatif des droits peut échouer après une réponse complète.
      // Une lecture directe du quota ou une pagination inachevée doit signaler l'erreur.
      if (verification) return finish(verification.catalogue)
      cleanup()
      reject(error)
    }
    const send = (message: unknown): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    const request = (query: CodexRequest): void => {
      send({ id: ++pendingId, ...query })
    }

    const timeout = setTimeout(
      () => fail(new Error(`Codex app-server silencieux après ${timeoutMs} ms`)),
      timeoutMs
    )
    timeout.unref?.()

    child.stderr.on('data', (chunk: Buffer | string) => {
      // Le diagnostic du repli peut suivre des milliers de caractères de démarrage, voire
      // être coupé entre deux blocs. Borner le texte conservé, jamais la détection.
      const suite = stderr + String(chunk)
      catalogueDeRepli ||= /\b(?:401|403)\b|token_expired|fallback|failed to refresh models/i.test(
        suite
      )
      stderr = suite.slice(-4096)
    })
    child.once('error', fail)
    child.stdin.on('error', fail)
    lines.on('error', fail)
    child.once('close', (code) => {
      if (!settled) {
        fail(
          new Error(
            `Codex app-server fermé avant la réponse à ${first.method} (${code ?? 'signal'})${stderr ? `: ${stderr.trim()}` : ''}`
          )
        )
      }
    })
    lines.on('line', (line) => {
      if (settled || !line.trim()) return
      let message: {
        id?: number
        method?: string
        params?: { authMode?: string | null; planType?: string | null; reason?: string | null }
        error?: { message?: string }
        result?: CodexRateLimitsResponse & {
          account?: { type?: string; planType?: string } | null
        }
      }
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (message?.method === 'account/updated') {
        // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/schema/typescript/v2/AccountUpdatedNotification.ts
        // Seule la fin du routage initial garantit le même titulaire. Toute autre notification
        // invalide le relevé entier, même si deux comptes ont le même forfait.
        const annonce = message.params
        if (
          forfaitAnnonce === undefined &&
          annonce?.reason === 'workspaceRoutingReady' &&
          annonce.authMode === 'chatgpt' &&
          typeof annonce.planType === 'string'
        ) {
          forfaitAnnonce = annonce.planType
        } else compteModifie = true
        return
      }
      if (message?.id !== pendingId) return
      if (message.error) {
        fail(new Error(message.error.message ?? 'Erreur Codex app-server'))
        return
      }
      if (pendingId === 1) {
        send({ method: 'initialized' })
        request(first)
        return
      }
      try {
        if (verification) {
          // https://learn.chatgpt.com/docs/app-server — corroborer la session locale par les
          // limites du même compte, sans renouveler la connexion ni lancer de tour de modèle.
          if (verification.forfait === undefined) {
            const compte = message.result?.account
            const forfait = compte?.planType
            if (
              compte?.type !== 'chatgpt' ||
              typeof forfait !== 'string' ||
              !forfait.trim() ||
              forfait === 'unknown'
            ) {
              return finish(verification.catalogue)
            }
            verification.forfait = forfait
            return request({ method: 'account/rateLimits/read', params: {} })
          }
          const { forfait, catalogue } = verification
          verification = undefined
          const limites = message.result?.rateLimits
          // https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/schema/typescript/v2/GetAccountRateLimitsResponse.ts
          // Le forfait seul ne prouve pas le droit d'usage courant.
          if (
            !compteModifie &&
            (forfaitAnnonce === undefined || forfaitAnnonce === forfait) &&
            !catalogueDeRepli &&
            message.result?.ordinaryUsageAllowed === true &&
            limites?.planType === forfait &&
            !limites.rateLimitReachedType &&
            !limites.spendControlReached
          ) {
            options.onCompteVerifie?.()
          }
          return finish(catalogue)
        }
        const reply = read(message.result)
        if ('next' in reply) return request(reply.next)
        if (!reply.verifierCompte) return finish(reply.value)
        verification = { catalogue: reply.value }
        request({ method: 'account/read', params: { refreshToken: false } })
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    })

    send({
      id: pendingId,
      method: 'initialize',
      params: {
        clientInfo: { name: 'autowin-os', version: '1.0.0' },
        capabilities: {}
      }
    })
  })
}

/** Catalogue du compte connecté, toutes les pages et les modèles masqués compris. */
export function listCodexAppServerModels(
  options: CodexModelSourceOptions = {}
): Promise<CodexAppServerModel[]> {
  const models: CodexAppServerModel[] = []
  const seenCursors = new Set<string>()
  const page = (cursor: string | null): CodexRequest => ({
    method: 'model/list',
    params: { cursor, limit: 100, includeHidden: true }
  })
  return queryCodexAppServer<CodexAppServerModel[]>(options, page(null), (raw) => {
    const result = raw as { data?: CodexAppServerModel[]; nextCursor?: string | null }
    if (!Array.isArray(result?.data)) throw new Error('Réponse model/list Codex invalide')
    models.push(...result.data)
    const cursor = result.nextCursor
    if (!cursor) {
      return { value: models, verifierCompte: !!options.onCompteVerifie && models.length > 0 }
    }
    if (seenCursors.size + 1 >= 50) throw new Error('Pagination Codex incomplète après 50 pages')
    if (seenCursors.has(cursor)) throw new Error(`Curseur de pagination Codex cyclique: ${cursor}`)
    seenCursors.add(cursor)
    return { next: page(cursor) }
  })
}

interface CodexLimits {
  limitId?: string | null
  planType?: string
  rateLimitReachedType?: string | null
  spendControlReached?: boolean
  primary?: unknown
  secondary?: unknown
}

export interface CodexRateLimitsResponse {
  ordinaryUsageAllowed?: boolean | null
  rateLimits?: CodexLimits
  rateLimitsByLimitId?: Record<string, CodexLimits> | null
}

/**
 * Le compte connecté au dossier du CLI, `null` sans session : `{ type: 'chatgpt', email, planType,
 * workspaceName }` (mesuré sur codex-cli 0.177.4). `refreshToken: false` : lire ne renouvelle rien.
 */
export function readCodexAccount(options: CodexModelSourceOptions = {}): Promise<unknown> {
  return queryCodexAppServer(
    options,
    { method: 'account/read', params: { refreshToken: false } },
    (result) => {
      if (!result || typeof result !== 'object' || !('account' in result)) {
        throw new Error('Réponse de compte Codex invalide')
      }
      return { value: result.account }
    }
  )
}

/** Lecture seule du compte connecté. https://developers.openai.com/codex/app-server/ § Rate limits (ChatGPT). */
export function readCodexRateLimits(
  options: CodexModelSourceOptions = {}
): Promise<CodexRateLimitsResponse> {
  return queryCodexAppServer(options, { method: 'account/rateLimits/read' }, (result) => {
    if (!result || typeof result !== 'object') throw new Error('Réponse de quota Codex invalide')
    return { value: result as CodexRateLimitsResponse }
  })
}
