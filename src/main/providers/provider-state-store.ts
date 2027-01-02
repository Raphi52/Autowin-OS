import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AuthStatus } from './provider-status'

export type ProviderMode = 'active' | 'standby'

export interface ProviderState {
  mode: ProviderMode
  /** Préférence uniquement. L'autorisation du compte ne se conserve jamais sur disque. */
  fastMode?: boolean
  /**
   * `false` : un travail coupé par la limite d'usage de CE modèle IA ne repart pas seul à la levée
   * de la limite ; il attend un geste (« Reprendre », relance dans le fil). Absent = réveil actif,
   * le comportement d'avant ce réglage.
   */
  reveilApresQuota?: false
  lastProbe?: {
    status: AuthStatus
    checkedAt: number
  }
}

type PersistedProviderStates = Record<string, ProviderState>

const AUTH_STATUSES = new Set<AuthStatus>([
  'authenticated',
  'expired',
  'installed-untested',
  'absent',
  'unknown'
])

function defaultState(provider: string): ProviderState {
  return { mode: provider === 'kimi' ? 'standby' : 'active' }
}

function validProvider(provider: string): string {
  const id = provider.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('Provider invalide.')
  return id
}

function sanitizeState(value: unknown): ProviderState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as {
    mode?: unknown
    fastMode?: unknown
    lastProbe?: unknown
    reveilApresQuota?: unknown
  }
  if (input.mode !== 'active' && input.mode !== 'standby') return undefined
  const state: ProviderState = { mode: input.mode }
  if (typeof input.fastMode === 'boolean') state.fastMode = input.fastMode
  if (input.reveilApresQuota === false) state.reveilApresQuota = false
  if (input.lastProbe && typeof input.lastProbe === 'object') {
    const probe = input.lastProbe as { status?: unknown; checkedAt?: unknown }
    if (
      typeof probe.status === 'string' &&
      AUTH_STATUSES.has(probe.status as AuthStatus) &&
      typeof probe.checkedAt === 'number' &&
      Number.isFinite(probe.checkedAt) &&
      probe.checkedAt > 0
    ) {
      state.lastProbe = { status: probe.status as AuthStatus, checkedAt: probe.checkedAt }
    }
  }
  return state
}

export class ProviderStateStore {
  private readonly path: string
  private readonly ecouteursDuReveil = new Set<() => void>()

  constructor(path?: string) {
    if (!path) throw new Error('Chemin du store provider requis.')
    this.path = path
  }

  private read(): PersistedProviderStates {
    if (!existsSync(this.path)) return {}
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const states: PersistedProviderStates = {}
      for (const [provider, value] of Object.entries(parsed)) {
        const state = sanitizeState(value)
        if (state && /^[a-z0-9][a-z0-9-]{0,63}$/.test(provider)) states[provider] = state
      }
      return states
    } catch {
      return {}
    }
  }

  private write(states: PersistedProviderStates): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(temporary, JSON.stringify(states, null, 2), 'utf8')
    renameSync(temporary, this.path)
  }

  get(provider: string): ProviderState {
    const id = validProvider(provider)
    return this.read()[id] ?? defaultState(id)
  }

  /**
   * Mutation d'UN provider, appliquée sur l'état FRAIS du disque (read-modify-write borné au champ
   * visé). Sans cette relecture juste avant l'écriture, deux mutations entrelacées (ex. un
   * `setMode('codex','standby')` fait par l'utilisateur et un `recordProbe('claude',…)` déclenché par
   * un probe de fond, ou un second process Autowin) réécrivaient l'objet ENTIER depuis une lecture
   * périmée → la mutation de l'autre provider était silencieusement PERDUE (un « provider marqué
   * facultatif » pouvait redevenir actif tout seul). On ne réécrit donc jamais un état qu'on n'a pas
   * relu, et on ne touche que l'entrée mutée : les autres providers gardent la version du disque.
   */
  private mutate(id: string, patch: (current: ProviderState) => ProviderState): ProviderState {
    const states = this.read() // relecture FRAÎCHE : ne jamais écrire depuis un snapshot périmé
    const next = patch(states[id] ?? defaultState(id))
    states[id] = next
    this.write(states)
    return next
  }

  setMode(provider: string, mode: ProviderMode): ProviderState {
    const id = validProvider(provider)
    return this.mutate(id, (current) => ({ ...current, mode }))
  }

  setFastMode(provider: string, fastMode: boolean): ProviderState {
    const id = validProvider(provider)
    if (typeof fastMode !== 'boolean') throw new Error('Mode Fast invalide, booléen attendu.')
    return this.mutate(id, (current) => ({ ...current, fastMode }))
  }

  /** Le réveil après la limite d'usage est-il permis pour ce modèle IA ? Inconnu ou invalide : oui. */
  reveilApresQuotaActif(provider: string | undefined): boolean {
    if (!provider) return true
    try {
      return this.get(provider).reveilApresQuota !== false
    } catch {
      return true
    }
  }

  setReveilApresQuota(provider: string, actif: boolean): ProviderState {
    const id = validProvider(provider)
    const etat = this.mutate(id, (current) => {
      const { reveilApresQuota: _ancien, ...reste } = current
      return actif ? reste : { ...reste, reveilApresQuota: false }
    })
    // Rallumé : un mur déjà échu doit repartir maintenant, pas au prochain mur noté.
    for (const ecouteur of this.ecouteursDuReveil) ecouteur()
    return etat
  }

  quandReveilChange(ecouteur: () => void): () => void {
    this.ecouteursDuReveil.add(ecouteur)
    return () => this.ecouteursDuReveil.delete(ecouteur)
  }

  recordProbe(provider: string, status: AuthStatus, checkedAt = Date.now()): ProviderState {
    const id = validProvider(provider)
    if (!AUTH_STATUSES.has(status) || !Number.isFinite(checkedAt) || checkedAt <= 0) {
      throw new Error('Résultat de probe invalide.')
    }
    return this.mutate(id, (current) => ({ ...current, lastProbe: { status, checkedAt } }))
  }

  /**
   * UN APPEL RÉEL RÉUSSI VAUT PREUVE D'AUTHENTIFICATION (2026-10-28).
   *
   * Le seul écrivain du statut était le bouton « Tester ». Mesuré : un test du 13/10 resté
   * « expired » a bloqué QUINZE JOURS tout choix de modèle Claude (petites tâches, Routage), alors
   * que chaque tour Claude réussissait. Un tour terminé est une preuve plus fraîche qu'un test
   * daté : il la remplace. N'écrit que si le statut change — aucune écriture disque par tour.
   */
  noterAppelReussi(provider: string, checkedAt = Date.now()): ProviderState {
    const id = validProvider(provider)
    const courant = this.get(id)
    if (courant.lastProbe?.status === 'authenticated') return courant
    return this.recordProbe(id, 'authenticated', checkedAt)
  }
}
