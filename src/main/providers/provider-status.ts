/**
 * Statut d'authentification par provider pour la page Routeur.
 *
 * INVARIANT ANTI-MENSONGE : un provider n'est JAMAIS marqué `authenticated` sans preuve réelle.
 *  - claude, codex : la session est privée au CLI → sa présence ne prouve PAS la validité
 *    (`installed-untested`). La vraie validité vient d'un PROBE réel à la demande (bouton « Tester ») ;
 *    un probe qui timeout/jette → `unknown` (jamais `authenticated` par défaut).
 *
 * Les anciens identifiants `kimi` et `gemini` ne sont plus publiés, même si le disque les
 * contient encore. L'accès actuel à Gemini porte l'identifiant `agy`.
 *
 * Module PUR (aucune I/O directe) : les entrées (présence CLI, résultat de probe) sont injectées,
 * donc entièrement testable hors réseau. Le câblage réel (adapter.auth(), appel minimal) vit dans
 * l'IPC main.
 */
import { serviceHttpActif, type ServiceHttp } from './services-http'
import type { ProviderState } from './provider-state-store'

export type AuthStatus =
  | 'authenticated' // preuve réelle de validité
  | 'expired' // preuve réelle d'expiration
  | 'installed-untested' // CLI présent, validité non testée (claude au chargement)
  | 'absent' // ni token ni CLI
  | 'unknown' // le check lui-même a échoué (timeout/erreur) — surtout PAS « authenticated »

/**
 * `ready` : service du moteur direct (services-http.ts) dont la clé est posée dans l'environnement.
 * Ce n'est PAS « authenticated » : la clé n'a pas été essayée, seule sa présence est constatée
 * (lot 3 du plan).
 */
export type ProviderDisplayStatus = AuthStatus | 'standby' | 'ready'

export interface ProviderStatus {
  provider: string
  /** Choix mémorisé, indépendant des droits actuels et du statut de connexion. */
  fastMode?: boolean
  status: ProviderDisplayStatus
  /** true si un bouton « Tester » (probe réel) a du sens pour ce provider dans cet état. */
  testable: boolean
  detail?: string
  lastCheckedAt?: number
  /** Réveil après la limite d'usage permis pour ce modèle IA (réglage de la page Routeur). */
  reveilApresQuota?: boolean
}

function preference(
  provider: string,
  state?: ProviderState
): Pick<ProviderStatus, 'provider' | 'fastMode'> {
  return typeof state?.fastMode === 'boolean'
    ? { provider, fastMode: state.fastMode }
    : { provider }
}

/** Coupe le callback avant tout spawn/réseau lorsque le provider est volontairement en veille. */
export async function probePresenceUnlessStandby(
  state: Pick<ProviderState, 'mode'>,
  probe: () => Promise<boolean>
): Promise<boolean> {
  return state.mode === 'standby' ? false : probe()
}

/** Statut de PRÉSENCE (claude au chargement) : le CLI répond ou non — jamais « authenticated ». */
export function presenceStatus(cliResponds: boolean): AuthStatus {
  return cliResponds ? 'installed-untested' : 'absent'
}

/**
 * Traduit le résultat d'un PROBE réel (appel minimal claude, à la demande) en statut.
 * `errored` (timeout / exception) → `unknown` : on ne ment JAMAIS « authenticated » sur un check raté.
 */
export function probeResultStatus(result: {
  errored?: boolean
  expired?: boolean
  ok?: boolean
}): AuthStatus {
  if (result.errored) return 'unknown'
  if (result.expired) return 'expired'
  return result.ok ? 'authenticated' : 'expired'
}

/** Un statut « authenticated » ou « expired » est définitif ; les autres méritent un bouton « Tester ». */
function isTestable(status: AuthStatus): boolean {
  return status === 'installed-untested' || status === 'unknown'
}

/** Le statut d'UN moteur : veille, puis dernier test réel, puis simple présence du CLI. */
function statutDuProvider(
  provider: string,
  cliResponds: boolean,
  state: ProviderState | undefined
): ProviderStatus {
  const choix = preference(provider, state)
  if (state?.mode === 'standby') {
    return {
      ...choix,
      status: 'standby',
      testable: false,
      detail: 'En standby — aucun probe ni reconnexion automatique.'
    }
  }
  if (state?.lastProbe) {
    return {
      ...choix,
      status: state.lastProbe.status,
      // Un probe persisté est une preuve datée, jamais un oracle courant : toujours retestable.
      testable: true,
      lastCheckedAt: state.lastProbe.checkedAt
    }
  }
  const fallback = presenceStatus(cliResponds)
  return { ...choix, status: fallback, testable: isTestable(fallback) }
}

/**
 * Statut des services du moteur direct : lu dans l'environnement seulement, jamais de
 * réseau. Sans clé, le détail NOMME la variable à poser ; la clé n'est lue que pour sa présence.
 */
export function statutsServicesHttp(
  services: readonly ServiceHttp[],
  env: NodeJS.ProcessEnv,
  states?: Partial<Record<string, ProviderState>>
): ProviderStatus[] {
  return services.map((s) => {
    if (states?.[s.id]?.mode === 'standby') return statutDuProvider(s.id, false, states[s.id])
    const choix = preference(s.id, states?.[s.id])
    if (serviceHttpActif(s, env)) return { ...choix, status: 'ready', testable: false }
    const variable = s.apiKeyEnv ?? s.activeEnv ?? '?'
    return {
      ...choix,
      status: 'absent',
      testable: false,
      detail: s.apiKeyEnv ? `Clé manquante (${variable})` : `Service local non activé (${variable})`
    }
  })
}

/** Assemble la liste de statuts au chargement depuis des entrées déjà résolues (injectées). */
export function buildProviderStatuses(inputs: {
  claudeResponds: boolean
  /** Absent : ChatGPT n'est pas sondé sur ce chemin, il sort « absent » plutôt qu'un statut inventé. */
  codexResponds?: boolean
  /** Gemini par l'abonnement Google (CLI `agy`) et Grok par le CLI d'xAI : publiés. */
  agyResponds?: boolean
  grokResponds?: boolean
  now: number
  /**
   * États persistés, indexés par identifiant de provider. Volontairement ouvert (`string`) : le
   * disque peut encore porter des entrées de moteurs RETIRÉS, et la garde est de ne pas les
   * publier — pas de refuser de les lire.
   */
  states?: Partial<Record<string, ProviderState>>
}): ProviderStatus[] {
  return [
    statutDuProvider('claude', inputs.claudeResponds, inputs.states?.claude),
    statutDuProvider('codex', inputs.codexResponds === true, inputs.states?.codex),
    // Agy et grok sont routés (routed-providers.ts) mais n'avaient aucun statut,
    // donc la page Routage ne les montrait pas.
    statutDuProvider('agy', inputs.agyResponds === true, inputs.states?.agy),
    statutDuProvider('grok', inputs.grokResponds === true, inputs.states?.grok)
  ]
}
