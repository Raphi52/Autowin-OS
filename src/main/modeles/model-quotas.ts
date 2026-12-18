/*
 * ENTREES-SORTIES ASYNCHRONES, jamais synchrones. Mesure du 2026-08-31 : ce module tenait la
 * boucle d'evenements du main pendant des dizaines de secondes — `gels.jsonl` attribue 21 gels a
 * `ipc:os:models:quotas`, le pire a 43 092 ms, classes `entree-sortie-bloquante` (donc thread
 * temoin a l'heure : la machine allait bien, c'est NOTRE boucle qui etait tenue). Sur ce poste le
 * balayage coutait 5046 entrees de `readdirSync` recursif, 3741 `statSync`, puis jusqu'a 800
 * lectures de queue — 56 Mo lus SANS rendre la main. Un `*Sync` reintroduit ici regele l'UI.
 */
import { execFileHorsFil, type ErreurHorsFil } from '../gel/execution-hors-fil'
import { open, readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAgyBin } from '../providers/agy'
import { claudeAccountEnv } from '../providers/claude-accounts'
import { readCodexRateLimits, type CodexRateLimitsResponse } from '../providers/codex-model-source'
import {
  VARIABLE_COMPTE_CODEX,
  codexAccountEnv,
  withCodexAccountEnv
} from '../providers/codex-comptes'
import type { ImportedModel } from './models'
import { SERVICES_HTTP, serviceHttpActif } from '../providers/catalogue-services-http'
import type {
  ModelQuotaAvailability,
  ModelQuotaSnapshot,
  ModelQuotaWindow
} from '../../shared/model-quotas'

interface ProviderQuota {
  status: ModelQuotaAvailability
  source: string
  observedAt?: string
  windows: ModelQuotaWindow[]
  error?: string
}

const MAX_CREDENTIAL_BYTES = 256_000
const MAX_USAGE_RESPONSE_CHARS = 256_000
const MAX_CODEX_TAIL_BYTES = 2_000_000
const CACHE_MS = 60_000
const CODEX_STALE_MS = 15 * 60_000

let cached:
  | {
      expiresAt: number
      collectionSequence: number
      value: ModelQuotaSnapshot
      /** Gardé à part : le relevé vu d'un fil au compte choisi ne change que la partie Claude. */
      codex: ProviderQuota
      /** Gardé à part : le relevé Claude reste celui du dernier sondage (60 s), pendant que les services directs se mettent à jour à chaque réponse. */
      claude: ProviderQuota
      /** Gardé à part : le relevé Gemini (agy) reste celui du dernier sondage (60 s). */
      agy?: ProviderQuota
      /** `revisionDesComptes` au départ du sondage : dit si ces chiffres sont ceux des comptes actifs. */
      revision: number
    }
  | undefined
let collectionSequence = 0
/** Avance à chaque changement de compte actif (`invalidateModelQuotaCache`). */
let revisionDesComptes = 0

/**
 * RENOUVELER LA SESSION CLAUDE D'UN COMPTE avant de lire son quota (2026-10-21).
 *
 * Symptome rapporte : « quand je change de compte, la barre de quota ne s'actualise pas, je suis
 * oblige d'envoyer un message ». Cause mesuree : le jeton d'acces d'un compte vit 8 h (ecart
 * `expiresAt` - ecriture de `.credentials.json`, verifie sur les deux comptes du poste) et seul le
 * CLI le renouvelle, au premier appel d'API. Un compte laisse de cote plus de 8 h repondait donc 401
 * a la sonde ; la sonde retombait sur l'historique du client Desktop, qui est UN SEUL fichier pour
 * tous les comptes : la barre gardait les memes chiffres apres la bascule, jusqu'a ce qu'un message
 * fasse tourner le CLI. On fait ici exactement ce geste, en plus petit.
 *
 * Injecte (meme patron que `configureClaudeAccountEnv`) : par defaut il ne fait RIEN, donc un module
 * non configure — les tests — ne lance jamais de vrai CLI sur le compte de la machine.
 * Rend `true` si le CLI a tourne jusqu'au bout ; la verite reste la relecture du fichier ensuite.
 */
export type RenouvellementSessionClaude = (configDir: string | undefined) => Promise<boolean>

let renouvellementSession: RenouvellementSessionClaude = async () => false

export function configureClaudeSessionRenewal(renouveler: RenouvellementSessionClaude): void {
  renouvellementSession = renouveler
}

/** Un jeton qui expire dans la minute est traite comme expire : la sonde partirait a la limite. */
const MARGE_EXPIRATION_MS = 60_000
/**
 * Au plus un renouvellement par compte sur cette duree. Apres un succes le jeton vaut 8 h, donc cela
 * ne joue que sur un ECHEC (session revoquee, CLI absent) : sans ce frein, la relecture periodique
 * de 60 s relancerait le CLI chaque minute.
 */
const RENOUVELLEMENT_MIN_INTERVALLE_MS = 5 * 60_000
const renouvellementsEnVol = new Map<string, Promise<boolean>>()
const derniersRenouvellements = new Map<string, number>()

async function renouvelerUneFois(
  configDir: string | undefined,
  now: number,
  renouveler: RenouvellementSessionClaude
): Promise<boolean> {
  const cle = configDir ?? '<defaut>'
  const enVol = renouvellementsEnVol.get(cle)
  if (enVol) return enVol
  const dernier = derniersRenouvellements.get(cle)
  if (dernier !== undefined && now - dernier < RENOUVELLEMENT_MIN_INTERVALLE_MS) return false
  derniersRenouvellements.set(cle, now)
  const tentative = renouveler(configDir)
    .catch(() => false)
    .finally(() => renouvellementsEnVol.delete(cle))
  renouvellementsEnVol.set(cle, tentative)
  return tentative
}

/** Remet a zero le frein des renouvellements — reserve aux tests. */
export function resetClaudeSessionRenewalForTests(): void {
  renouvellementsEnVol.clear()
  derniersRenouvellements.clear()
}

function percent(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(100, Math.max(0, value))
}

function resetIso(value: unknown, seconds = false): string | undefined {
  const date =
    typeof value === 'string'
      ? new Date(value)
      : typeof value === 'number'
        ? new Date(seconds ? value * 1_000 : value)
        : undefined
  return date && Number.isFinite(date.valueOf()) ? date.toISOString() : undefined
}

function window(
  id: string,
  label: string,
  raw: unknown,
  resetInSeconds = false
): ModelQuotaWindow | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const usedPercent = percent(record.utilization ?? record.used_percent)
  if (usedPercent === undefined) return undefined
  const resetsAt = resetIso(record.resets_at, resetInSeconds)
  return {
    id,
    label,
    usedPercent,
    remainingPercent: 100 - usedPercent,
    ...(resetsAt ? { resetsAt } : {})
  }
}

function codexWindow(raw: unknown): ModelQuotaWindow | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const duration = record.windowDurationMins ?? record.window_minutes
  const minutes = typeof duration === 'number' ? duration : undefined
  const id = minutes === 300 ? 'five-hour' : minutes === 10_080 ? 'seven-day' : `window-${minutes}`
  const label = minutes === 300 ? '5 h' : minutes === 10_080 ? '7 j' : `${minutes ?? '?'} min`
  return window(
    id,
    label,
    {
      used_percent: record.usedPercent ?? record.used_percent ?? record.utilization,
      resets_at: record.resetsAt ?? record.resets_at
    },
    true
  )
}

function codexWindows(limits: { primary?: unknown; secondary?: unknown }): ModelQuotaWindow[] {
  return [codexWindow(limits.primary), codexWindow(limits.secondary)].filter(
    (entry): entry is ModelQuotaWindow => entry !== undefined
  )
}

export function parseLatestCodexRateLimitSample(jsonl: string): {
  windows: ModelQuotaWindow[]
  observedAt?: string
} {
  const lines = jsonl.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const event = JSON.parse(lines[index]) as {
        timestamp?: unknown
        payload?: { type?: unknown; rate_limits?: unknown }
      }
      if (event.payload?.type !== 'token_count' || !event.payload.rate_limits) continue
      const limits = event.payload.rate_limits as {
        primary?: unknown
        secondary?: unknown
      }
      const windows = codexWindows(limits)
      if (!windows.length) continue
      const observedAt = resetIso(event.timestamp)
      return { windows, ...(observedAt ? { observedAt } : {}) }
    } catch {
      // Une ligne partiellement écrite ne doit pas masquer le dernier événement valide.
    }
  }
  return { windows: [] }
}

/**
 * QUOTA DES SERVICES DU MOTEUR DIRECT (lot 3 du plan).
 *
 * Seul ce qu'un service PUBLIE est montré : les en-têtes `x-ratelimit-*` (format OpenAI,
 * Cerebras et d'autres reprennent) d'une vraie réponse. Un service qui n'en envoie pas reste
 * « Quota non exposé » (`buildModelQuotaSnapshot`) : aucune fenêtre n'est inventée.
 */
const quotasServicesHttp = new Map<string, ProviderQuota>()

/** « 1m30.5s », « 6ms », « 2h » (OpenAI) ou un nombre de secondes nu → millisecondes. */
export function dureeRateLimitMs(raw: string | null | undefined): number | undefined {
  const texte = raw?.trim()
  if (!texte) return undefined
  if (/^\d+(\.\d+)?$/.test(texte)) return Number(texte) * 1_000
  const morceaux = [...texte.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)]
  if (morceaux.length === 0 || morceaux.map((m) => m[0]).join('') !== texte) return undefined
  const unite: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }
  return morceaux.reduce((total, m) => total + Number(m[1]) * unite[m[2]], 0)
}

/** Fenêtres lues dans les en-têtes `x-ratelimit-{limit,remaining,reset}-{requests,tokens}`. */
export function parseRateLimitHeadersHttp(
  headers: { get(name: string): string | null },
  now = Date.now()
): ModelQuotaWindow[] {
  const fenetres: ModelQuotaWindow[] = []
  for (const [genre, label] of [
    ['requests', 'Requêtes'],
    ['tokens', 'Tokens']
  ] as const) {
    const limite = Number(headers.get(`x-ratelimit-limit-${genre}`))
    const reste = Number(headers.get(`x-ratelimit-remaining-${genre}`))
    if (!Number.isFinite(limite) || limite <= 0 || !Number.isFinite(reste)) continue
    if (headers.get(`x-ratelimit-remaining-${genre}`) === null) continue
    const remainingPercent = Math.min(100, Math.max(0, (reste / limite) * 100))
    const delai = dureeRateLimitMs(headers.get(`x-ratelimit-reset-${genre}`))
    fenetres.push({
      id: genre,
      label,
      usedPercent: 100 - remainingPercent,
      remainingPercent,
      ...(delai !== undefined ? { resetsAt: new Date(now + delai).toISOString() } : {})
    })
  }
  return fenetres
}

/**
 * Relève les en-têtes d'une réponse d'un service direct. Une réponse sans en-tête de quota ne
 * remplace pas une mesure déjà tenue : elle ne prouve pas que le quota a disparu.
 */
export function noterQuotaServiceHttp(
  provider: string,
  headers: { get(name: string): string | null },
  now = Date.now()
): void {
  const windows = parseRateLimitHeadersHttp(headers, now)
  if (windows.length === 0) return
  quotasServicesHttp.set(provider, {
    status: 'available',
    source: 'En-têtes x-ratelimit du service',
    observedAt: new Date(now).toISOString(),
    windows
  })
}

/**
 * Sonde de quota d'un service direct (2026-11-04) : la mémoire ci-dessus est vide après
 * chaque redémarrage, et `/models` d’un service n'envoie aucun en-tête x-ratelimit (vérifié par curl).
 * Seule une vraie complétion les porte : un appel d'UN jeton par service actif sans mesure, au plus
 * une fois toutes les 30 min, remplit la barre sans attendre la première tâche.
 */
const SONDE_QUOTA_MS = 30 * 60_000
const derniereSonde = new Map<string, number>()

export async function sonderQuotasServicesHttp(
  fetchFn: typeof fetch,
  now: number,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  await Promise.all(
    SERVICES_HTTP.filter(
      (s) =>
        s.apiKeyEnv &&
        serviceHttpActif(s, env) &&
        !quotasServicesHttp.has(s.id) &&
        now - (derniereSonde.get(s.id) ?? -Infinity) >= SONDE_QUOTA_MS
    ).map(async (s) => {
      derniereSonde.set(s.id, now)
      try {
        const rep = await fetchFn(`${s.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${env[s.apiKeyEnv as string]}`
          },
          body: JSON.stringify({
            model: s.modeles[0],
            messages: [{ role: 'user', content: 'ok' }],
            max_tokens: 1
          }),
          signal: AbortSignal.timeout(10_000)
        })
        noterQuotaServiceHttp(s.id, rep.headers, now)
      } catch {
        // Réseau absent : la barre reste « Quota non exposé », la prochaine sonde réessaiera.
      }
    })
  )
}

export function resetQuotasServicesHttpForTests(): void {
  quotasServicesHttp.clear()
  derniereSonde.clear()
}

function windowsForModel(model: ImportedModel, quota: ProviderQuota): ModelQuotaWindow[] {
  return quota.windows.filter(
    (entry) =>
      !entry.modelFamily || model.model.toLocaleLowerCase('en-US').includes(entry.modelFamily)
  )
}

export function buildModelQuotaSnapshot(
  models: readonly ImportedModel[],
  quotas: Partial<Record<string, ProviderQuota>>,
  observedAt = new Date().toISOString()
): ModelQuotaSnapshot {
  const providerCounts = new Map<string, number>()
  for (const model of models)
    providerCounts.set(model.provider, (providerCounts.get(model.provider) ?? 0) + 1)
  const output = models.map((model) => {
    const quota = quotas[model.provider] ?? {
      status: 'unavailable' as const,
      source: 'Quota non exposé',
      windows: []
    }
    const windows = windowsForModel(model, quota)
    return {
      modelId: model.id,
      model: model.model,
      label: model.label,
      provider: model.provider,
      shared: (providerCounts.get(model.provider) ?? 0) > 1,
      status: quota.status,
      source: quota.source,
      ...(quota.observedAt ? { observedAt: quota.observedAt } : {}),
      windows,
      ...(quota.error ? { error: quota.error } : {})
    }
  })
  // Fenêtres RÉSUMABLES : uniquement les vrais quotas. Une fenêtre sans plafond officiel
  // (mesure locale, `limitKnown: false`) n'a pas de « restant » → l'inclure afficherait un faux
  // « 100 % restant / healthy ».
  const summarizable = output
    .filter((model) => model.status === 'available')
    .flatMap((model) => model.windows.filter((entry) => entry.limitKnown !== false))
  // La wheel résume la fenêtre COURTE (5 h) : c'est elle qui bloque l'utilisateur MAINTENANT. Un
  // weekly plus bas ne doit pas alarmer sur une capacité immédiate qui, elle, est disponible.
  // Aucune fenêtre courte connue → on retombe sur le minimum (comportement historique prudent).
  const shortWindows = summarizable.filter((entry) => entry.id === 'five-hour')
  const pool = shortWindows.length > 0 ? shortWindows : summarizable
  const remaining = pool.map((entry) => entry.remainingPercent)
  const minimum = remaining.length > 0 ? Math.min(...remaining) : undefined
  return {
    observedAt,
    summary: {
      ...(minimum !== undefined ? { remainingPercent: minimum } : {}),
      status:
        minimum === undefined
          ? 'unknown'
          : minimum <= 10
            ? 'critical'
            : minimum <= 30
              ? 'warning'
              : 'healthy'
    },
    models: output
  }
}

/**
 * Modèle le moins cher pour la SONDE de quota : on n'exploite que les en-têtes de la réponse, le
 * corps est jeté. `max_tokens: 1` + prompt d'un caractère ⇒ coût négligeable.
 */
const CLAUDE_PROBE_MODEL = 'claude-haiku-4-5-20251001'
/**
 * Le quota PAR MODÈLE (« Fable · 7 j ») n'est ni dans les en-têtes ni dans une clé de premier
 * niveau : il est une entrée de `limits[]` de cet endpoint. Sondé le 2026-11-10 : 200 avec le jeton
 * d'abonnement, avec ou sans user-agent de CLI.
 */
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1'
/** Familles de modèle que la barre sait nommer : la limite d'un autre modèle n'est pas affichée. */
const FAMILLES_DE_MODELE = ['opus', 'sonnet', 'haiku', 'fable'] as const
/** Au-delà, l'échantillon du client Desktop est considéré comme périmé (il écrit toutes les ~5 min). */
const CLAUDE_PLAN_HISTORY_STALE_MS = 15 * 60_000

/**
 * Quota RÉEL depuis les en-têtes `anthropic-ratelimit-unified-*` d'un appel `/v1/messages`.
 * Mesuré sur ce poste : `…-5h-utilization: 0.34`, `…-5h-reset: 1785252600`, idem `-7d`.
 *
 * ATTENTION à l'unité : ces en-têtes publient une FRACTION (0.34 = 34 %) alors que Codex publie
 * déjà un pourcentage — d'où la conversion ×100 ici (sinon 0,34 % affiché au lieu de 34 %).
 */
export function parseClaudeRateLimitHeaders(headers: {
  get(name: string): string | null
}): ModelQuotaWindow[] {
  const build = (id: string, label: string, prefix: string): ModelQuotaWindow | undefined => {
    const rawUtilization = headers.get(`anthropic-ratelimit-unified-${prefix}-utilization`)
    if (rawUtilization === null) return undefined
    const fraction = Number(rawUtilization)
    if (!Number.isFinite(fraction)) return undefined
    const usedPercent = Math.min(100, Math.max(0, fraction * 100))
    const rawReset = headers.get(`anthropic-ratelimit-unified-${prefix}-reset`)
    // Garde : sans en-tête de reset, `Number(null)` vaudrait 0 → une date de 1970 affichée comme reset.
    const resetsAt = rawReset === null ? undefined : resetIso(Number(rawReset), true)
    return {
      id,
      label,
      usedPercent,
      remainingPercent: 100 - usedPercent,
      ...(resetsAt ? { resetsAt } : {})
    }
  }
  return [build('five-hour', '5 h', '5h'), build('seven-day', '7 j', '7d')].filter(
    (entry): entry is ModelQuotaWindow => entry !== undefined
  )
}

/**
 * Fenêtres hebdomadaires PAR MODÈLE, lues dans `limits[]` d'un corps `/api/oauth/usage` : une entrée
 * `group: "weekly"` dont `scope.model.display_name` nomme une famille connue (« Fable »). Une entrée
 * au modèle inconnu ou au pourcentage illisible est ignorée : rien n'est deviné.
 */
export function parseClaudeModelLimits(body: unknown): ModelQuotaWindow[] {
  const limits = (body as { limits?: unknown } | null | undefined)?.limits
  if (!Array.isArray(limits)) return []
  const fenetres = new Map<string, ModelQuotaWindow>()
  for (const raw of limits) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as {
      group?: unknown
      percent?: unknown
      resets_at?: unknown
      scope?: unknown
    }
    if (entry.group !== 'weekly') continue
    const scope = entry.scope as { model?: { display_name?: unknown } } | null | undefined
    const nom = scope?.model?.display_name
    if (typeof nom !== 'string') continue
    const famille = FAMILLES_DE_MODELE.find((f) => nom.toLocaleLowerCase('en-US').includes(f))
    const usedPercent = percent(entry.percent)
    if (!famille || usedPercent === undefined || fenetres.has(famille)) continue
    const resetsAt = resetIso(entry.resets_at)
    fenetres.set(famille, {
      id: `seven-day-${famille}`,
      label: `${famille[0].toLocaleUpperCase('fr-FR')}${famille.slice(1)} · 7 j`,
      usedPercent,
      remainingPercent: 100 - usedPercent,
      modelFamily: famille,
      ...(resetsAt ? { resetsAt } : {})
    })
  }
  return [...fenetres.values()]
}

/**
 * Le quota par modèle vient d'un endpoint LIMITÉ EN DÉBIT : relu à chaque actualisation forcée (focus,
 * ouverture de la popup), il répondait HTTP 429 `rate_limit_error` (constaté le 2026-11-10). Une mesure
 * réussie vaut donc MODELES_CACHE_MS pour le compte, forcée ou non. Après un refus, pas de nouvelle
 * lecture avant MODELES_BACKOFF_MS, et la dernière mesure réussie n'est servie que pendant
 * MODELES_OBSOLESCENCE_MAX_MS au plus. Le refus n'est jamais silencieux : la barre le reçoit par
 * `avertissementModelesDuCompte`.
 */
const MODELES_CACHE_MS = 10 * 60_000
const MODELES_BACKOFF_MS = 5 * 60_000
const MODELES_OBSOLESCENCE_MAX_MS = 30 * 60_000

interface MemoModelesDuCompte {
  /** Avant cet instant, l'endpoint n'est pas relu pour ce compte. */
  prochaineLectureLe: number
  /** Instant de la dernière mesure réussie ; absent tant qu'aucune n'a réussi. */
  mesureLe?: number
  fenetres: ModelQuotaWindow[]
  /** Dernier refus ; effacé dès qu'une lecture réussit. */
  refus?: { le: number; motif: string }
}

const modelesDuCompte = new Map<string, MemoModelesDuCompte>()
const lecturesModelesEnVol = new Map<string, Promise<ModelQuotaWindow[]>>()

/** Les fenêtres à servir : la dernière mesure réussie, tant qu'elle n'est pas trop vieille. */
function fenetresModelesServies(memo: MemoModelesDuCompte, now: number): ModelQuotaWindow[] {
  if (memo.mesureLe === undefined || now - memo.mesureLe > MODELES_OBSOLESCENCE_MAX_MS) return []
  return memo.fenetres
}

type LectureModeles = { ok: true; fenetres: ModelQuotaWindow[] } | { ok: false; motif: string }

async function lireFenetresModeles(
  fetchFn: typeof fetch,
  accessToken: string
): Promise<LectureModeles> {
  try {
    const rep = await fetchFn(USAGE_URL, {
      headers: { authorization: `Bearer ${accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(10_000)
    })
    if (!rep.ok) return { ok: false, motif: `HTTP ${rep.status}` }
    const texte = await rep.text()
    if (texte.length > MAX_USAGE_RESPONSE_CHARS) {
      return { ok: false, motif: 'réponse trop volumineuse' }
    }
    return { ok: true, fenetres: parseClaudeModelLimits(JSON.parse(texte)) }
  } catch {
    return { ok: false, motif: 'réponse illisible ou délai dépassé' }
  }
}

/**
 * Lit le quota par modèle après la sonde, au plus une fois par intervalle et par compte. Un échec ne
 * retire JAMAIS les fenêtres des en-têtes : la barre garde le 5 h et le 7 j global.
 */
async function fenetresParModele(
  fetchFn: typeof fetch,
  accessToken: string,
  cle: string,
  now: number
): Promise<ModelQuotaWindow[]> {
  const memo = modelesDuCompte.get(cle)
  if (memo && memo.prochaineLectureLe > now) return fenetresModelesServies(memo, now)
  const enVol = lecturesModelesEnVol.get(cle)
  if (enVol) return enVol
  const lecture = lireFenetresModeles(fetchFn, accessToken)
    .then((resultat) => {
      const precedent = modelesDuCompte.get(cle) ?? { prochaineLectureLe: 0, fenetres: [] }
      const apres: MemoModelesDuCompte = resultat.ok
        ? { prochaineLectureLe: now + MODELES_CACHE_MS, mesureLe: now, fenetres: resultat.fenetres }
        : {
            ...precedent,
            prochaineLectureLe: now + MODELES_BACKOFF_MS,
            refus: { le: now, motif: resultat.motif }
          }
      modelesDuCompte.set(cle, apres)
      return fenetresModelesServies(apres, now)
    })
    .finally(() => lecturesModelesEnVol.delete(cle))
  lecturesModelesEnVol.set(cle, lecture)
  return lecture
}

/** Avertissement à afficher quand la dernière lecture par modèle a été refusée ; sinon `undefined`. */
function avertissementModelesDuCompte(
  configDir: string | undefined,
  now: number
): string | undefined {
  const memo = modelesDuCompte.get(cleDeCompte(configDir))
  if (!memo?.refus) return undefined
  const heure = (ms: number): string =>
    new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const mesure =
    memo.mesureLe !== undefined && now - memo.mesureLe <= MODELES_OBSOLESCENCE_MAX_MS
      ? `Dernière mesure à ${heure(memo.mesureLe)}.`
      : 'Aucune mesure récente.'
  return `Quota par modèle non relu (${memo.refus.motif}). ${mesure}`
}

/**
 * Repli ZÉRO-RÉSEAU : le client Claude Desktop échantillonne l'utilisation du plan toutes les ~5 min
 * dans `%APPDATA%\Claude\plan-usage-history.json` (`u.fh` = fenêtre 5 h en %, `u.sd` = 7 j en %).
 * Vérifié sur ce poste et CONCORDANT avec les en-têtes (fh 33 % vs 0.34). Aucune date de reset
 * publiée → la fenêtre est rendue sans `resetsAt` (l'UI affiche « reset non exposé »).
 */
export function parseClaudePlanUsageHistory(
  raw: string,
  now: number
): { windows: ModelQuotaWindow[]; sampledAt: number } | undefined {
  const payload = JSON.parse(raw) as { samples?: unknown }
  if (!Array.isArray(payload.samples) || payload.samples.length === 0) return undefined
  const last = payload.samples[payload.samples.length - 1] as {
    t?: unknown
    u?: { fh?: unknown; sd?: unknown }
  }
  const sampledAt = typeof last.t === 'number' && Number.isFinite(last.t) ? last.t : NaN
  if (!Number.isFinite(sampledAt) || sampledAt > now + 60_000) return undefined
  const build = (id: string, label: string, value: unknown): ModelQuotaWindow | undefined => {
    const usedPercent = percent(value)
    if (usedPercent === undefined) return undefined
    return { id, label, usedPercent, remainingPercent: 100 - usedPercent }
  }
  const windows = [
    build('five-hour', '5 h', last.u?.fh),
    build('seven-day', '7 j', last.u?.sd)
  ].filter((entry): entry is ModelQuotaWindow => entry !== undefined)
  return windows.length > 0 ? { windows, sampledAt } : undefined
}

async function claudePlanHistoryQuota(home: string, now: number): Promise<ProviderQuota> {
  const source = 'Client Claude Desktop (local)'
  try {
    const path = join(home, 'AppData', 'Roaming', 'Claude', 'plan-usage-history.json')
    const info = await stat(path).catch(() => undefined)
    if (!info || info.size > MAX_USAGE_RESPONSE_CHARS * 4) {
      throw new Error('Historique de plan absent')
    }
    const parsed = parseClaudePlanUsageHistory(await readFile(path, 'utf8'), now)
    if (!parsed) throw new Error('Historique de plan illisible')
    const age = now - parsed.sampledAt
    return {
      status: age > CLAUDE_PLAN_HISTORY_STALE_MS ? 'stale' : 'available',
      source,
      observedAt: new Date(parsed.sampledAt).toISOString(),
      windows: parsed.windows
    }
  } catch (error) {
    return {
      status: 'unavailable',
      source,
      windows: [],
      error: error instanceof Error ? error.message : 'Historique de plan indisponible'
    }
  }
}

/**
 * La session du compte rangé dans `configDir` (`undefined` = `~/.claude`). Un compte déconnecté garde
 * son fichier, avec un jeton vide : c'est le jeton qui dit s'il est connecté, pas le fichier.
 */
async function lireSessionClaude(
  configDir: string | undefined,
  home: string
): Promise<{ accessToken: string; expiresAt?: number }> {
  const credentialsPath = configDir
    ? join(configDir, '.credentials.json')
    : join(home, '.claude', '.credentials.json')
  const credentialsInfo = await stat(credentialsPath).catch(() => undefined)
  if (!credentialsInfo || credentialsInfo.size > MAX_CREDENTIAL_BYTES) {
    throw new Error('Session Claude indisponible')
  }
  const credentials = JSON.parse(await readFile(credentialsPath, 'utf8')) as {
    claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown }
  }
  const accessToken = credentials.claudeAiOauth?.accessToken
  if (typeof accessToken !== 'string' || accessToken.length < 20) {
    throw new Error('Session Claude indisponible')
  }
  const expiresAt = credentials.claudeAiOauth?.expiresAt
  return typeof expiresAt === 'number' && Number.isFinite(expiresAt)
    ? { accessToken, expiresAt }
    : { accessToken }
}

/** Ce compte Claude est-il connecté ? Lu sur le disque seulement : ni réseau, ni CLI. */
export function sessionClaudePresente(
  configDir: string | undefined,
  home = homedir()
): Promise<boolean> {
  return lireSessionClaude(configDir, home).then(
    () => true,
    () => false
  )
}

/** Même question pour un compte ChatGPT : le CLI range sa session dans `auth.json` et le retire au `logout`. */
export function sessionCodexPresente(
  dossier: string | undefined,
  home = homedir()
): Promise<boolean> {
  const racine = dossier ?? (process.env[VARIABLE_COMPTE_CODEX]?.trim() || join(home, '.codex'))
  return stat(join(racine, 'auth.json')).then(
    (info) => info.isFile(),
    () => false
  )
}

/** Vocabulaire stable : l'erreur brute d'un fichier de session illisible peut en citer un morceau. */
function motifDeSondeClaude(error: unknown): string {
  return error instanceof Error &&
    /^(Session Claude indisponible|Claude \/usage HTTP \d+|Réponse Claude trop volumineuse|Claude ne publie aucune fenêtre)$/.test(
      error.message
    )
    ? error.message
    : 'Quota Claude indisponible'
}

/**
 * Les fenetres de quota d'UN compte, lues dans les en-tetes d'une sonde faite avec SA session
 * (`configDir` = son `CLAUDE_CONFIG_DIR`, `undefined` = le compte par defaut `~/.claude`). Leve une
 * erreur au vocabulaire stable quand la mesure est impossible : a l'appelant de choisir son repli.
 */
async function sonderEnTetesClaude(
  fetchFn: typeof fetch,
  configDir: string | undefined,
  home: string,
  now: number,
  renouveler: RenouvellementSessionClaude
): Promise<ModelQuotaWindow[]> {
  // Le 5 h et le 7 j GLOBAL vivent dans les en-têtes d'un appel d'inférence accepté : une requête
  // invalide (400) ne les porte PAS (testé), d'où la sonde minimale ci-dessous. Le 7 j PAR MODÈLE
  // vient d'un autre endpoint, lu après cette sonde (`fenetresParModele`).
  const sonder = (accessToken: string): Promise<Response> =>
    fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: CLAUDE_PROBE_MODEL,
        max_tokens: 1,
        messages: [{ role: 'user', content: '.' }]
      }),
      signal: AbortSignal.timeout(10_000)
    })
  let session = await lireSessionClaude(configDir, home)
  // Jeton deja expire d'apres le fichier : la sonde rendrait un 401 certain. On fait renouveler
  // la session par le CLI d'abord (voir `configureClaudeSessionRenewal`), puis on relit.
  let renouvelee = false
  if (session.expiresAt !== undefined && session.expiresAt <= now + MARGE_EXPIRATION_MS) {
    renouvelee = await renouvelerUneFois(configDir, now, renouveler)
    if (renouvelee) session = await lireSessionClaude(configDir, home)
  }
  let response = await sonder(session.accessToken)
  // 401 sans date d'expiration lisible (ou jeton revoque avant terme) : meme remede, une fois.
  if (response.status === 401 && !renouvelee) {
    if (await renouvelerUneFois(configDir, now, renouveler)) {
      session = await lireSessionClaude(configDir, home)
      response = await sonder(session.accessToken)
    }
  }
  const windows = parseClaudeRateLimitHeaders(response.headers)
  // Les en-tetes, quand ils sont LA, sont la mesure — quel que soit le statut. Cas reel du
  // 2026-10-21 : un compte dont le 7 j est epuise repond 429 en publiant
  // `…-7d-utilization: 1.0` / `…-7d-status: rejected`. Les jeter faisait retomber la barre sur
  // l'historique Desktop, commun a tous les comptes, donc sans rapport avec le compte choisi.
  if (windows.length === 0) {
    if (!response.ok) throw new Error(`Claude /usage HTTP ${response.status}`)
    throw new Error('Claude ne publie aucune fenêtre')
  }
  const modeles = await fenetresParModele(fetchFn, session.accessToken, cleDeCompte(configDir), now)
  return [...windows, ...modeles]
}

async function claudeQuota(
  fetchFn: typeof fetch,
  home: string,
  now: number,
  renouveler: RenouvellementSessionClaude
): Promise<ProviderQuota> {
  try {
    // Le token lu doit etre celui du compte ACTIF : le routage bascule les CLI via
    // `CLAUDE_CONFIG_DIR`, donc lire `~/.claude` en dur affichait le quota de l'ANCIEN compte apres
    // une bascule. Repli sur le dossier historique quand aucun compte dedie n'est actif.
    const configDir = claudeAccountEnv().CLAUDE_CONFIG_DIR
    const windows = await sonderEnTetesClaude(fetchFn, configDir, home, now, renouveler)
    memoriserQuotaDuCompte(configDir, windows, now)
    const avertissement = avertissementModelesDuCompte(configDir, now)
    return {
      status: 'available',
      source: 'Quota Claude (en-têtes API)',
      observedAt: new Date(now).toISOString(),
      windows,
      ...(avertissement ? { error: avertissement } : {})
    }
  } catch (error) {
    const message = motifDeSondeClaude(error)
    // Repli EN CASCADE, du plus fidèle au plus approximatif — jamais un « Non exposé » stérile :
    //  1. client Desktop (vrai % du plan, zéro réseau, ~5 min de fraîcheur, sans date de reset) ;
    //  2. consommation mesurée sur les transcripts (`limitKnown: false` → tokens, pas de %).
    const history = await claudePlanHistoryQuota(home, now)
    if (history.status !== 'unavailable') {
      return { ...history, error: `${message} — repli sur le client Desktop` }
    }
    const local = await claudeLocalQuota(home, now)
    if (local.status === 'available') {
      return { ...local, error: `${message} — repli sur la mesure locale` }
    }
    return {
      status: 'unavailable',
      source: 'Quota Claude (en-têtes API)',
      windows: [],
      error: message
    }
  }
}

async function readTail(path: string): Promise<string> {
  const descriptor = await open(path, 'r')
  try {
    const size = (await descriptor.stat()).size
    const length = Math.min(size, MAX_CODEX_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    await descriptor.read(buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    await descriptor.close()
  }
}

/**
 * Consommation Claude MESURÉE LOCALEMENT depuis les transcripts de Claude Code
 * (`~/.claude/projects/**\/*.jsonl` : chaque message assistant porte son `usage` + `timestamp`).
 *
 * POURQUOI : `/api/oauth/usage` répond 429 pour un token dont les scopes ne couvrent pas l'usage
 * (vérifié : `profile` → 200, `usage` → 429 quels que soient les en-têtes ; scopes observés =
 * user:inference/profile/sessions/... sans scope usage). Aucun plafond officiel n'est donc
 * récupérable → on n'INVENTE pas de pourcentage : `limitKnown: false` + tokens consommés.
 *
 * BORNÉ (coût) : on ne lit que les fichiers dont le mtime tombe dans la fenêtre, les plus récents
 * d'abord, plafonnés en nombre et en octets lus (readTail). Une troncature est signalée, jamais
 * masquée.
 */
// Mesuré sur ce poste : la fenêtre 7 j = ~500 transcripts / ~62 Mo à lire (tail borné), la 5 h en
// consomme déjà ~234 → un plafond trop bas tronquait le 7 j au point de l'aligner sur le 5 h
// (chiffre faux). 800 couvre les deux fenêtres ; l'appel est mis en cache 60 s (CACHE_MS).
const CLAUDE_LOCAL_MAX_FILES = 800

export async function aggregateClaudeLocalUsage(
  entries: { mtimeMs: number; read: () => Promise<string> }[],
  now: number,
  windows: { id: string; label: string; ms: number }[]
): Promise<{ windows: ModelQuotaWindow[]; truncated: boolean }> {
  const widest = Math.max(...windows.map((w) => w.ms))
  const candidates = entries
    .filter((entry) => entry.mtimeMs >= now - widest)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
  const truncated = candidates.length > CLAUDE_LOCAL_MAX_FILES
  const totals = new Map<string, number>(windows.map((w) => [w.id, 0]))
  for (const entry of candidates.slice(0, CLAUDE_LOCAL_MAX_FILES)) {
    let content: string
    try {
      content = await entry.read()
    } catch {
      continue // transcript illisible (verrou, suppression concurrente) → ignoré, jamais fatal
    }
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{') || !trimmed.includes('usage')) continue
      let record: Record<string, unknown>
      try {
        record = JSON.parse(trimmed) as Record<string, unknown>
      } catch {
        continue // 1re ligne coupée par le tail, ou ligne partielle en cours d'écriture
      }
      const message = (record.message ?? {}) as Record<string, unknown>
      const usage = (message.usage ?? record.usage) as Record<string, unknown> | undefined
      const at = Date.parse(String(record.timestamp ?? ''))
      if (!usage || !Number.isFinite(at)) continue
      const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
      // `cache_read_input_tokens` est VOLONTAIREMENT exclu : c'est le contexte relu à chaque tour,
      // il se compte en centaines de millions sur une journée et écraserait le signal (mesuré :
      // 480 M sur 5 h, chiffre vrai mais trompeur). On somme ce qui est réellement consommé neuf.
      const tokens =
        num(usage.input_tokens) + num(usage.output_tokens) + num(usage.cache_creation_input_tokens)
      for (const w of windows) {
        if (at >= now - w.ms) totals.set(w.id, (totals.get(w.id) ?? 0) + tokens)
      }
    }
  }
  return {
    truncated,
    windows: windows.map((w) => ({
      id: w.id,
      label: w.label,
      // Aucun plafond officiel connu → ces pourcentages ne sont PAS un quota (limitKnown: false).
      usedPercent: 0,
      remainingPercent: 100,
      limitKnown: false,
      usedTokens: totals.get(w.id) ?? 0
    }))
  }
}

async function claudeLocalQuota(home: string, now: number): Promise<ProviderQuota> {
  const source = 'Transcripts Claude Code (local)'
  try {
    // MEME REGLE QUE LES CREDENTIALS : les transcripts vivent dans le dossier du compte ACTIF
    // (`CLAUDE_CONFIG_DIR`). Lire `~/.claude` en dur affichait la consommation de l'ANCIEN compte
    // apres une bascule — c'est ce repli, et non la sonde API, qui semblait « ne pas se mettre a
    // jour ». Repli sur le dossier historique quand aucun compte dedie n'est actif.
    const configDir = claudeAccountEnv().CLAUDE_CONFIG_DIR
    const root = configDir ? join(configDir, 'projects') : join(home, '.claude', 'projects')
    const noms = (await readdir(root, { recursive: true }).catch(() => {
      throw new Error('Aucun transcript local')
    })) as string[]
    const entries = (
      await Promise.all(
        noms
          .filter((path) => path.endsWith('.jsonl'))
          .map(async (relativePath) => {
            const absolutePath = join(root, relativePath)
            const info = await stat(absolutePath).catch(() => undefined)
            return info ? { absolutePath, mtimeMs: info.mtimeMs } : undefined
          })
      )
    )
      .filter((file): file is { absolutePath: string; mtimeMs: number } => file !== undefined)
      .map((file) => ({ mtimeMs: file.mtimeMs, read: () => readTail(file.absolutePath) }))
    const aggregate = await aggregateClaudeLocalUsage(entries, now, [
      { id: 'local-5h', label: '5 h · tokens neufs', ms: 5 * 3_600_000 },
      { id: 'local-7d', label: '7 j · tokens neufs', ms: 7 * 24 * 3_600_000 }
    ])
    if (aggregate.windows.every((w) => (w.usedTokens ?? 0) === 0)) {
      throw new Error('Aucune consommation locale mesurable')
    }
    return {
      status: 'available',
      source: aggregate.truncated ? `${source} · échantillon partiel` : source,
      observedAt: new Date(now).toISOString(),
      windows: aggregate.windows
    }
  } catch (error) {
    return {
      status: 'unavailable',
      source,
      windows: [],
      error: error instanceof Error ? error.message : 'Usage local indisponible'
    }
  }
}

// Les tours --ephemeral ne laissent pas de journal et les anciens peuvent être compressés.
// Les demandes simultanées sur UN MÊME compte partagent la lecture ; changer de compte lance sa
// propre sonde au lieu de réutiliser celle du compte quitté encore en vol.
const codexEnVol = new Map<string, Promise<CodexRateLimitsResponse>>()
export function quotaCodexConnecte(
  dossier: string | undefined,
  lire: (options: {
    env: NodeJS.ProcessEnv
  }) => Promise<CodexRateLimitsResponse> = readCodexRateLimits
): Promise<CodexRateLimitsResponse> {
  const cle = cleDeCompte(dossier)
  const existante = codexEnVol.get(cle)
  if (existante) return existante
  const env = withCodexAccountEnv(process.env, dossier ? { [VARIABLE_COMPTE_CODEX]: dossier } : {})
  const requete = lire({ env }).finally(() => {
    if (codexEnVol.get(cle) === requete) codexEnVol.delete(cle)
  })
  codexEnVol.set(cle, requete)
  return requete
}

/**
 * `dossier` = le `CODEX_HOME` du compte lu, `undefined` pour le compte par défaut. Il est TOUJOURS passé
 * par l'appelant : une valeur de repli prise sur le compte actif servirait les journaux de celui-ci
 * quand on demande le compte par défaut.
 */
async function codexQuota(
  home: string,
  now: number,
  lire: (() => Promise<CodexRateLimitsResponse>) | undefined,
  dossier: string | undefined
): Promise<ProviderQuota> {
  if (!lire) return codexLocalQuota(home, now, dossier)
  const source = 'Compte ChatGPT (Codex)'
  let error = 'Ce compte ne communique pas son quota Codex'
  try {
    const result = await lire()
    const limits = result.rateLimitsByLimitId?.codex ?? result.rateLimits
    if (limits && (!limits.limitId || limits.limitId === 'codex')) {
      const windows = codexWindows(limits)
      if (windows.length) {
        return { status: 'available', source, observedAt: new Date(now).toISOString(), windows }
      }
    }
  } catch {
    // Le diagnostic brut du CLI peut contenir des chemins ou des données de connexion.
    error = 'Impossible de lire le quota du compte ChatGPT auprès de Codex'
  }
  const local = await codexLocalQuota(home, now, dossier)
  return local.windows.length ? local : { status: 'unavailable', source, windows: [], error }
}

async function codexLocalQuota(
  home: string,
  now: number,
  dossier: string | undefined
): Promise<ProviderQuota> {
  try {
    // Un compte ChatGPT ajouté écrit ses journaux dans son propre dossier (`codex-comptes.ts`).
    const root = join(dossier ?? join(home, '.codex'), 'sessions')
    const noms = (await readdir(root, { recursive: true })) as string[]
    const candidates = (
      await Promise.all(
        noms
          .filter((path) => /(?:^|[\\/])rollout-.*\.jsonl$/.test(path))
          .map(async (relativePath) => {
            const absolutePath = join(root, relativePath)
            const info = await stat(absolutePath).catch(() => undefined)
            return info ? { absolutePath, mtime: info.mtime } : undefined
          })
      )
    )
      .filter((file): file is { absolutePath: string; mtime: Date } => file !== undefined)
      .sort((left, right) => right.mtime.valueOf() - left.mtime.valueOf())
      .slice(0, 20)
    type CodexQuotaCandidate = {
      observedAt: string
      observedAtMs: number
      windows: ModelQuotaWindow[]
      trustedTimestamp: boolean
    }
    let latestTimestamped: CodexQuotaCandidate | undefined
    let latestFallback: CodexQuotaCandidate | undefined
    for (const candidate of candidates) {
      const sample = parseLatestCodexRateLimitSample(await readTail(candidate.absolutePath))
      if (sample.windows.length > 0) {
        const observedAt = sample.observedAt ?? candidate.mtime.toISOString()
        const observedAtMs = new Date(observedAt).valueOf()
        const trustedTimestamp = sample.observedAt !== undefined
        const quotaCandidate = {
          observedAt,
          observedAtMs,
          windows: sample.windows,
          trustedTimestamp
        }
        if (trustedTimestamp) {
          if (!latestTimestamped || observedAtMs > latestTimestamped.observedAtMs) {
            latestTimestamped = quotaCandidate
          }
        } else if (!latestFallback || observedAtMs > latestFallback.observedAtMs) {
          latestFallback = quotaCandidate
        }
      }
    }
    const latest = latestTimestamped ?? latestFallback
    if (latest) {
      const age = now - latest.observedAtMs
      return {
        status: !latest.trustedTimestamp || age > CODEX_STALE_MS ? 'stale' : 'available',
        source: 'Codex local',
        observedAt: latest.observedAt,
        windows: latest.windows
      }
    }
    throw new Error('Aucun événement rate_limits récent')
  } catch (error) {
    return {
      status: 'unavailable',
      source: 'Codex local',
      windows: [],
      error:
        error instanceof Error && error.message === 'Aucun événement rate_limits récent'
          ? error.message
          : 'Quota Codex indisponible'
    }
  }
}

/**
 * Jette le snapshot memorise. Appele quand l'IDENTITE change (bascule de compte dans le routage) :
 * le cache de 60 s est indexe sur le temps, pas sur le compte, donc sans cela l'utilisateur voyait
 * encore le quota du compte precedent apres avoir change.
 */
/**
 * Le dernier relevé rendu à la barre de quota du compte par défaut : ce que l'utilisateur voit sous
 * sa saisie. Le partage des fils en tire le quota qu'il dépose sur le partage du Board, sans lancer
 * de mesure de plus.
 */
let releveAffiche: ModelQuotaSnapshot | undefined

export function noterReleveAffiche(releve: ModelQuotaSnapshot): void {
  releveAffiche = releve
}

export function dernierReleveAffiche(): ModelQuotaSnapshot | undefined {
  return releveAffiche
}

export function invalidateModelQuotaCache(): void {
  cached = undefined
  revisionDesComptes += 1
}

/**
 * QUOTA D'UN COMPTE NOMME, lu par dossier de compte (servi d'abord a la bascule avant lancement,
 * Retiree depuis) : la mesure ne depend pas du compte actif. Indexe par dossier de
 * compte, donc jamais perime par une bascule, a l'inverse du snapshot ci-dessus. Une mesure ratee est memorisee aussi : un
 * compte non connecte ne doit pas etre resonde a chaque tour.
 */
const quotasParCompte = new Map<
  string,
  { expiresAt: number; fenetres: ModelQuotaWindow[] | undefined; echec?: string }
>()
const sondesParCompteEnVol = new Map<string, Promise<ModelQuotaWindow[] | undefined>>()

const cleDeCompte = (configDir: string | undefined): string => configDir ?? '<defaut>'

/**
 * TÉMOIN DE MESURE D'UN COMPTE : le main y branche la levée du mur de quota du registre
 * (`ProviderRegistry.leverMurSiQuotaMesure`). Sans lui, un quota remis à zéro avant l'heure annoncée
 * remplissait la jauge pendant que les tours restaient refusés sans appel. Injecté, même patron que
 * `configureClaudeSessionRenewal` : par défaut il ne fait rien, ce module ne connaît pas le registre.
 */
export type TemoinQuotaMesure = (
  configDir: string | undefined,
  fenetres: readonly ModelQuotaWindow[],
  /** Départ de la sonde : une mesure partie avant un refus décrit l'état d'avant lui. */
  mesureLe: number
) => void

let temoinQuotaMesure: TemoinQuotaMesure = () => undefined

export function configureTemoinQuotaMesure(temoin: TemoinQuotaMesure): void {
  temoinQuotaMesure = temoin
}

/** La sonde de la barre de quota (compte actif) alimente la meme memoire : pas de double sonde. */
function memoriserQuotaDuCompte(
  configDir: string | undefined,
  fenetres: ModelQuotaWindow[] | undefined,
  now: number,
  echec?: string
): void {
  quotasParCompte.set(cleDeCompte(configDir), { expiresAt: now + CACHE_MS, fenetres, echec })
  if (!fenetres) return
  // Un témoin en panne ne doit jamais casser la jauge : il est DIT dans les journaux, pas avalé.
  try {
    temoinQuotaMesure(configDir, fenetres, now)
  } catch (error) {
    console.warn(
      '[quotas] mesure du compte non transmise au mur de quota —',
      error instanceof Error ? error.message : String(error)
    )
  }
}

/**
 * Les fenetres du compte dont `configDir` est le dossier (`undefined` = compte par defaut), ou
 * `undefined` si elles ne sont pas mesurables. JAMAIS de repli sur l'historique du client Desktop ni
 * sur les transcripts : ces sources sont communes a tous les comptes, elles feraient croire qu'un
 * compte a de la marge sur la foi des chiffres d'un autre.
 */
export async function quotaClaudeDuCompte(
  configDir: string | undefined,
  options: {
    fetchFn?: typeof fetch
    home?: string
    now?: number
    force?: boolean
    renouvelerSession?: RenouvellementSessionClaude
  } = {}
): Promise<ModelQuotaWindow[] | undefined> {
  const now = options.now ?? Date.now()
  const cle = cleDeCompte(configDir)
  const memorise = quotasParCompte.get(cle)
  if (!options.force && memorise && memorise.expiresAt > now) return memorise.fenetres
  const enVol = sondesParCompteEnVol.get(cle)
  if (enVol) return enVol
  const sonde = sonderEnTetesClaude(
    options.fetchFn ?? fetch,
    configDir,
    options.home ?? homedir(),
    now,
    options.renouvelerSession ?? renouvellementSession
  )
    .then(
      (fenetres) => {
        memoriserQuotaDuCompte(configDir, fenetres, now)
        return fenetres
      },
      (error) => {
        memoriserQuotaDuCompte(configDir, undefined, now, motifDeSondeClaude(error))
        return undefined
      }
    )
    .finally(() => sondesParCompteEnVol.delete(cle))
  sondesParCompteEnVol.set(cle, sonde)
  return sonde
}

export type TemoinQuotaAgy = (fenetres: readonly ModelQuotaWindow[], mesureLe: number) => void

let temoinQuotaAgy: TemoinQuotaAgy = () => undefined

export function configureTemoinQuotaAgyMesure(temoin: TemoinQuotaAgy): void {
  temoinQuotaAgy = temoin
}

/** Vide la memoire des quotas par compte — reserve aux tests. */
export function resetQuotasParCompteForTests(): void {
  temoinQuotaMesure = () => undefined
  temoinQuotaAgy = () => undefined
  quotasParCompte.clear()
  sondesParCompteEnVol.clear()
  modelesDuCompte.clear()
  lecturesModelesEnVol.clear()
}

/**
 * LE RELEVÉ VU D'UN FIL AU COMPTE CHOISI (2026-11-01).
 *
 * Constat : la puce du fil disait le compte pro, la barre montrait gmail, le compte actif de
 * l'application. Ce relevé remplace la seule partie Claude par les chiffres du compte choisi. Sans
 * mesure, la barre le dit : les replis du compte actif parleraient d'un AUTRE abonnement.
 */
/**
 * Extrait les fenêtres Gemini (5 h et 7 j) de `agy usage --json`.
 * Ignore les groupes non-Gemini et les dates d'époque nulle (`1970-01-01`).
 */
export function parseAgyUsageJson(raw: string): ModelQuotaWindow[] {
  let payload: {
    status?: unknown
    command?: {
      data?: {
        groups?: Array<{
          name?: unknown
          buckets?: Array<{
            id?: unknown
            window?: unknown
            disabled?: unknown
            remaining_fraction?: unknown
            reset_time?: unknown
          }>
        }>
      }
    }
  }
  try {
    payload = JSON.parse(raw) as typeof payload
  } catch {
    return []
  }
  const groups = payload?.command?.data?.groups
  if (!Array.isArray(groups)) return []
  const geminiGroup = groups.find((g) => typeof g?.name === 'string' && /gemini/i.test(g.name))
  const buckets = geminiGroup?.buckets
  if (!Array.isArray(buckets)) return []

  const fenetres: ModelQuotaWindow[] = []
  for (const bucket of buckets) {
    // agy coupe la limite 5 h quand la semaine est épuisée (« does not currently apply ») mais
    // garde son reste : l'afficher masquerait la semaine à 0 % derrière un faux vert.
    if (bucket?.disabled === true) continue
    if (
      typeof bucket?.remaining_fraction !== 'number' ||
      !Number.isFinite(bucket.remaining_fraction)
    ) {
      continue
    }
    const remainingPercent = Math.min(100, Math.max(0, bucket.remaining_fraction * 100))
    const usedPercent = 100 - remainingPercent
    const is5h = bucket.window === '5h' || bucket.id === 'gemini-5h'
    const isWeekly = bucket.window === 'weekly' || bucket.id === 'gemini-weekly'
    const id = is5h
      ? 'five-hour'
      : isWeekly
        ? 'seven-day'
        : String(bucket.id ?? bucket.window ?? 'quota')
    const label = is5h ? '5 h' : isWeekly ? '7 j' : String(bucket.window ?? id)
    const resetDate =
      typeof bucket.reset_time === 'string' ? new Date(bucket.reset_time) : undefined
    const resetsAt =
      resetDate && Number.isFinite(resetDate.valueOf()) && resetDate.valueOf() > 0
        ? resetDate.toISOString()
        : undefined
    fenetres.push({
      id,
      label,
      usedPercent,
      remainingPercent,
      ...(resetsAt ? { resetsAt } : {})
    })
  }
  return fenetres.sort((a, b) => {
    const ordre = (id: string): number => (id === 'five-hour' ? 0 : id === 'seven-day' ? 1 : 2)
    return ordre(a.id) - ordre(b.id)
  })
}

async function runAgyUsage(bin: string): Promise<string> {
  try {
    const { stdout } = await execFileHorsFil(bin, ['usage', '--json'], {
      timeout: 10_000,
      windowsHide: true
    })
    return stdout
  } catch (erreur) {
    // agy donne la raison du refus sur stderr, plus précise que le message générique de Node.
    const raison = (erreur as ErreurHorsFil).stderr?.trim()
    if (raison) throw new Error(raison, { cause: erreur })
    throw erreur
  }
}

/**
 * POURQUOI L'ONGLET GEMINI EST VIDE, dans les mots de l'utilisateur.
 *
 * Constaté le 12/12 : agy répondait « Eligibility check failed: Your current account is not
 * eligible for Antigravity » et la barre disait seulement « Sonde quota agy indisponible » —
 * rien n'indiquait que le compte Google était à vérifier. Le lien de connexion qu'agy imprime
 * porte un jeton : il n'est jamais recopié.
 */
export function raisonEchecAgy(echec: unknown): string {
  const texte = echec instanceof Error ? echec.message : String(echec ?? '')
  if (/not eligible|eligibility check failed/i.test(texte)) {
    return 'Google refuse ce compte pour Gemini (Antigravity) : vérifie le compte Google connecté à agy en lançant « agy » dans un terminal'
  }
  const premiereLigne = texte
    .split(/\r?\n/)
    .map((ligne) => ligne.replace(/https?:\/\/\S+/g, '').trim())
    .find((ligne) => ligne.length > 0)
  const raison = premiereLigne?.replace(/^error:\s*/i, '').slice(0, 160)
  return raison ? `Sonde quota agy indisponible : ${raison}` : 'Sonde quota agy indisponible'
}

async function agyQuota(
  now: number,
  options: {
    agyUsageFn?: () => Promise<string>
  } = {}
): Promise<ProviderQuota | undefined> {
  const lire =
    options.agyUsageFn ??
    (() => {
      const bin = resolveAgyBin()
      return bin ? runAgyUsage(bin) : Promise.resolve('')
    })
  try {
    const raw = await lire()
    if (!raw) return undefined
    const windows = parseAgyUsageJson(raw)
    if (windows.length === 0) {
      return {
        status: 'unavailable',
        source: 'Quota Gemini (agy)',
        windows: [],
        error: 'Quota Gemini non exposé par agy'
      }
    }
    try {
      temoinQuotaAgy(windows, now)
    } catch (error) {
      console.warn(
        '[quotas] mesure agy non transmise au mur de quota —',
        error instanceof Error ? error.message : String(error)
      )
    }
    return {
      status: 'available',
      source: 'Quota Gemini (agy)',
      observedAt: new Date(now).toISOString(),
      windows
    }
  } catch (echec) {
    return {
      status: 'unavailable',
      source: 'Quota Gemini (agy)',
      windows: [],
      error: raisonEchecAgy(echec)
    }
  }
}

/** La mesure d'UN compte, et l'instant qu'elle décrit : une mesure servie de mémoire garde son âge. */
export interface MesureDeCompte {
  fenetres: ModelQuotaWindow[]
  mesureLe: number
}

/** La sonde de la barre, datée. Lève une erreur au vocabulaire stable quand le compte est illisible. */
export async function mesureClaudeDuCompte(
  configDir: string | undefined,
  options: Parameters<typeof quotaClaudeDuCompte>[1] = {}
): Promise<MesureDeCompte> {
  await quotaClaudeDuCompte(configDir, options)
  const memoire = quotasParCompte.get(cleDeCompte(configDir))
  if (!memoire?.fenetres) throw new Error(memoire?.echec ?? 'Quota Claude indisponible')
  return { fenetres: memoire.fenetres, mesureLe: memoire.expiresAt - CACHE_MS }
}

/**
 * Le dernier sondage de la barre, s'il décrit encore les comptes actifs : le relire évite de relancer
 * un CLI pour la même mesure. Un sondage parti avant un changement de compte peut se poser après lui ;
 * la barre le garde jusqu'au suivant, mais l'attribuer au nouveau compte serait faux.
 */
function sondageRecentDeLaBarre(now: number): typeof cached {
  return cached && cached.expiresAt > now && cached.revision === revisionDesComptes
    ? cached
    : undefined
}

function mesureOuPanne(quota: ProviderQuota | undefined, now: number): MesureDeCompte {
  if (!quota?.windows.length) throw new Error(quota?.error ?? 'Quota non exposé')
  return {
    fenetres: quota.windows,
    mesureLe: quota.observedAt ? Date.parse(quota.observedAt) : now
  }
}

/** Le quota du compte ChatGPT rangé dans `dossier`, actif ou non, par la même lecture que la barre. */
export async function mesureCodexDuCompte(
  dossier: string | undefined,
  options: {
    home?: string
    now?: number
    /** Même règle que la barre : un dossier de test n'interroge jamais le vrai compte du poste. */
    codexRateLimitsFn?: () => Promise<CodexRateLimitsResponse>
  } = {}
): Promise<MesureDeCompte> {
  const now = options.now ?? Date.now()
  const actif = codexAccountEnv()[VARIABLE_COMPTE_CODEX] === dossier
  const recent = actif ? sondageRecentDeLaBarre(now)?.codex : undefined
  const env = (): NodeJS.ProcessEnv =>
    withCodexAccountEnv(process.env, dossier ? { [VARIABLE_COMPTE_CODEX]: dossier } : {})
  const lire =
    options.codexRateLimitsFn ??
    (options.home === undefined ? () => readCodexRateLimits({ env: env() }) : undefined)
  return mesureOuPanne(
    recent ?? (await codexQuota(options.home ?? homedir(), now, lire, dossier)),
    now
  )
}

/**
 * Le quota du compte Gemini ACTIF, le seul lisible : agy n'a qu'une session pour tout le poste, en
 * lire une autre demanderait de changer de compte.
 */
export async function mesureAgyDuCompteActif(
  options: { now?: number; agyUsageFn?: () => Promise<string> } = {}
): Promise<MesureDeCompte> {
  const now = options.now ?? Date.now()
  return mesureOuPanne(sondageRecentDeLaBarre(now)?.agy ?? (await agyQuota(now, options)), now)
}

async function releveDuCompteChoisi(
  models: readonly ImportedModel[],
  configDir: string | undefined,
  codex: ProviderQuota,
  agy: ProviderQuota | undefined,
  options: {
    fetchFn?: typeof fetch
    home?: string
    now: number
    force?: boolean
    renouvelerSession?: RenouvellementSessionClaude
  }
): Promise<ModelQuotaSnapshot> {
  const observedAt = new Date(options.now).toISOString()
  const fenetres = await quotaClaudeDuCompte(configDir, options)
  const avertissement = fenetres ? avertissementModelesDuCompte(configDir, options.now) : undefined
  const claude: ProviderQuota = fenetres
    ? {
        status: 'available',
        source: 'Quota Claude (en-têtes API)',
        observedAt,
        windows: fenetres,
        ...(avertissement ? { error: avertissement } : {})
      }
    : {
        status: 'unavailable',
        source: 'Quota Claude',
        windows: [],
        error: 'Quota du compte choisi indisponible'
      }
  return buildModelQuotaSnapshot(
    models,
    { ...Object.fromEntries(quotasServicesHttp), claude, codex, ...(agy ? { agy } : {}) },
    observedAt
  )
}

export async function getModelQuotaSnapshot(
  models: readonly ImportedModel[],
  options: {
    fetchFn?: typeof fetch
    home?: string
    now?: number
    force?: boolean
    renouvelerSession?: RenouvellementSessionClaude
    /** Un dossier de test ne doit jamais interroger le vrai compte Codex du poste. */
    codexRateLimitsFn?: () => Promise<CodexRateLimitsResponse>
    /** Sonde `agy usage --json` injectable pour les tests. */
    agyUsageFn?: () => Promise<string>
    /** Le compte choisi pour le fil ouvert, quand ce n'est pas le compte actif. */
    compteClaude?: { configDir: string | undefined }
  } = {}
): Promise<ModelQuotaSnapshot> {
  const now = options.now ?? Date.now()
  if (
    !options.force &&
    cached &&
    cached.expiresAt > now &&
    cached.revision === revisionDesComptes &&
    !options.compteClaude
  ) {
    if (quotasServicesHttp.size === 0) return cached.value
    return buildModelQuotaSnapshot(
      models,
      {
        ...Object.fromEntries(quotasServicesHttp),
        claude: cached.claude,
        codex: cached.codex,
        ...(cached.agy ? { agy: cached.agy } : {})
      },
      cached.value.observedAt
    )
  }
  const home = options.home ?? homedir()
  const dossierCodex = codexAccountEnv()[VARIABLE_COMPTE_CODEX]
  const lireCodex =
    options.codexRateLimitsFn ??
    (options.home === undefined && models.some((m) => m.provider === 'codex')
      ? () => quotaCodexConnecte(dossierCodex)
      : undefined)
  if (options.compteClaude) {
    const { compteClaude, ...reste } = options
    const codex =
      !options.force && cached && cached.expiresAt > now && cached.revision === revisionDesComptes
        ? cached.codex
        : await codexQuota(home, now, lireCodex, dossierCodex)
    return releveDuCompteChoisi(models, compteClaude.configDir, codex, cached?.agy, {
      ...reste,
      now
    })
  }
  const currentCollectionSequence = ++collectionSequence
  const revision = revisionDesComptes
  const aDesModelesAgy = models.some((m) => m.provider === 'agy')
  const [claude, codex, agy] = await Promise.all([
    claudeQuota(
      options.fetchFn ?? fetch,
      home,
      now,
      options.renouvelerSession ?? renouvellementSession
    ),
    codexQuota(home, now, lireCodex, dossierCodex),
    aDesModelesAgy ? agyQuota(now, { agyUsageFn: options.agyUsageFn }) : Promise.resolve(undefined),
    sonderQuotasServicesHttp(options.fetchFn ?? fetch, now)
  ])
  const value = buildModelQuotaSnapshot(
    models,
    { ...Object.fromEntries(quotasServicesHttp), claude, codex, ...(agy ? { agy } : {}) },
    new Date(now).toISOString()
  )
  if (!cached || currentCollectionSequence >= cached.collectionSequence) {
    cached = {
      expiresAt: now + CACHE_MS,
      collectionSequence: currentCollectionSequence,
      value,
      codex,
      claude,
      ...(agy ? { agy } : {}),
      revision
    }
  }
  return value
}
