/**
 * LES CANAUX DES FOURNISSEURS DE MODÈLES, sortis de `src/main/index.ts`.
 *
 * La présence, la veille et le choix de vitesse se lisent localement. Seul « Tester »
 * déclenche un appel de contrôle, toujours en Standard et sous le superviseur d'exécution.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { guardBoolean, guardString } from './ipc-guards'
import type { AppEvent } from '../commands/commands'
import { fastAutorise, findModel, type ImportedModel } from '../modeles/models'
import { quandDroitsFastChangent } from '../providers/fast-mode'
import type { SendOptions } from '../providers/types'
import { ROUTED_PROVIDERS, type RoutedProvider } from '../providers/routed-providers'
import {
  buildProviderStatuses,
  type ProviderStatus,
  probePresenceUnlessStandby,
  probeResultStatus,
  statutsServicesHttp
} from '../providers/provider-status'
import { SERVICES_HTTP } from '../providers/services-http'
import { probeClaudeSession } from '../providers/claude-session'
import { compileExecutionQuote } from '../orchestration/execution-quote'
import type { AutowinOS } from '../app/os'
import type { ProviderState, ProviderStateStore } from '../providers/provider-state-store'

/** Ce que les canaux des fournisseurs prenaient dans `index.ts` — désormais passé explicitement. */
export type ProvidersIpcDeps = {
  os: AutowinOS
  providerStateStore: ProviderStateStore
  broadcast: (event: AppEvent) => void
}

function fournisseurRoute(provider: unknown): RoutedProvider {
  const id = guardString(provider, 'provider')
  if (!ROUTED_PROVIDERS.includes(id)) throw new Error('Provider non supporté.')
  return id
}

function connexionPerdue(etat: ProviderState): boolean {
  return etat.lastProbe?.status === 'expired' || etat.lastProbe?.status === 'absent'
}

// La vitesse et l'effort sont indépendants (https://learn.chatgpt.com/docs/agent-configuration/speed
// et https://code.claude.com/docs/en/fast-mode). supportsFast décrit la voie du chat. Un agent
// peut utiliser un autre compte ou demander service_tier par exec au lieu de Responses.
// https://learn.chatgpt.com/docs/config-file/config-reference
// https://developers.openai.com/api/docs/guides/fast-mode
function accepteFast(modele: ImportedModel, opts: SendOptions = {}): boolean {
  const compatible = opts.execution
    ? (modele.fastCompatible ?? modele.supportsFast)
    : modele.supportsFast
  return (
    compatible === true &&
    modele.fastCompatible !== false &&
    fastAutorise(modele.provider, modele.model, opts)
  )
}

/**
 * Borne du probe de connexion d'un provider. 20 s : c'est un VRAI appel (spawn de CLI + aller-retour
 * réseau), donc largement au-dessus d'une latence normale — la valeur n'est pas là pour accélérer un
 * échec mais pour empêcher un hang de bloquer le préflight indéfiniment.
 */
const PROVIDER_PROBE_TIMEOUT_MS = 20_000

async function probeProviderConnection(
  id: RoutedProvider,
  { os, providerStateStore }: Pick<ProvidersIpcDeps, 'os' | 'providerStateStore'>
): Promise<{ provider: RoutedProvider; status: ReturnType<typeof probeResultStatus> | 'standby' }> {
  if (providerStateStore.get(id).mode === 'standby') {
    return { provider: id, status: 'standby' }
  }
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined
  try {
    const quote = compileExecutionQuote(`provider-probe:${id}`, {
      maxProviderCalls: 1,
      maxTotalTokens: 100_000,
      maxUsd: 0.05
    })
    quote.phases = []
    quote.decomposition = { mode: 'disabled', maxNodes: 1 }
    quote.limits.maxAgents = 0
    quote.limits.maxConcurrency = 1
    quote.limits.maxDurationMs = PROVIDER_PROBE_TIMEOUT_MS
    quote.limits.maxRecoveries = 0
    quote.limits.maxFreshTokens = Math.min(quote.limits.maxFreshTokens, 25_000)
    const timeoutController = new AbortController()
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        const message = `pas de reponse de ${id} apres ${PROVIDER_PROBE_TIMEOUT_MS} ms`
        timeoutController.abort(message)
        reject(new Error(`pas de reponse de ${id} apres ${PROVIDER_PROBE_TIMEOUT_MS} ms`))
      }, PROVIDER_PROBE_TIMEOUT_MS) // sleep-ok: garde-timeout bornant un vrai appel provider (réseau/CLI)
    })
    const result = (await os.executionSupervisor.run(quote, timeoutController.signal, () =>
      Promise.race([
        // Probe minimal : aucun kit système injecté, pour éviter de facturer le contexte applicatif.
        os.registry.send(id, [{ role: 'user', content: 'ping' }], {
          system: '',
          fastMode: false,
          signal: timeoutController.signal
        }),
        timeout
      ])
    )) as { text?: string }
    const text = (result?.text ?? '').toLowerCase()
    const status = /authenticate|oauth|expired|not logged|login/.test(text)
      ? probeResultStatus({ expired: true })
      : probeResultStatus({ ok: true })
    providerStateStore.recordProbe(id, status)
    return { provider: id, status }
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).toLowerCase()
    const status = /authenticate|oauth|expired|not logged|login/.test(message)
      ? probeResultStatus({ expired: true })
      : probeResultStatus({ errored: true })
    providerStateStore.recordProbe(id, status)
    return { provider: id, status }
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle)
  }
}

export function registerProvidersIpc({
  os,
  providerStateStore,
  broadcast
}: ProvidersIpcDeps): (conseil?: { conversationId?: string }) => Promise<ProviderStatus[]> {
  const actualiser = (): void => broadcast({ type: 'refresh', scope: 'roles' })
  quandDroitsFastChangent(actualiser)
  os.registry.configurerFast(
    (provider, opts) => {
      const { model } = opts
      if (!model || !ROUTED_PROVIDERS.includes(provider)) return
      const catalogue = os.roles.getCatalog()
      if (!catalogue) return
      const cible =
        findModel(catalogue, model.includes('/') ? model : `${provider}/${model}`) ??
        catalogue.find((m) => m.provider === provider && m.model === model)
      // Laisser intacts les identifiants des fournisseurs sans gestion de la vitesse.
      if (cible?.provider !== provider || (cible.fastCompatible ?? cible.supportsFast) !== true)
        return
      const etat = providerStateStore.get(provider)
      return {
        model: cible.model,
        fastMode:
          etat.fastMode === true &&
          etat.mode === 'active' &&
          !connexionPerdue(etat) &&
          accepteFast(cible, opts)
      }
    },
    ({ model }) => {
      // L'adaptateur a retiré le droit, y compris si Claude a répondu en Standard.
      broadcast({
        type: 'toast',
        text: `Fast refusé pour ${model}. Ce modèle restera en Standard sur cette connexion jusqu’à une nouvelle autorisation.`
      })
      actualiser()
    }
  )
  // Chaque appel réel réussi remet le statut à jour (2026-10-28). Sans lui, seul le
  // bouton « Tester » l'écrivait : un « expiré » du 13/10 a bloqué quinze jours tout choix de modèle
  // Claude dans les sélecteurs, alors que tous les tours passaient.
  os.registry.quandAppelReussi((provider) => {
    providerStateStore.noterAppelReussi(provider)
  })
  ipcMain.handle('os:providerLogin', (event, provider: unknown) => {
    assertTrustedRendererSender(event, 'Provider login')
    os.startProviderLogin(guardString(provider, 'provider'))
    return { ok: true }
  })
  // La présence d'un CLI ne suffit pas à déclarer le compte connecté.
  const lireStatuts = async (conseil?: { conversationId?: string }): Promise<ProviderStatus[]> => {
    const bounded = (p: Promise<boolean>): Promise<boolean> =>
      Promise.race([
        p.catch(() => false),
        new Promise<boolean>((r) => setTimeout(() => r(false), 4000)) // sleep-ok: garde-timeout bornant auth() (spawn CLI), pas un délai flaky
      ])
    const responds = async (id: string): Promise<boolean> => {
      const state = providerStateStore.get(id)
      return probePresenceUnlessStandby(state, async () => {
        try {
          // Chez Claude, auth() vérifie seulement --version. Un conseil doit vérifier la
          // session du compte qui répondra, sans déclencher le test payant du routeur.
          if (conseil && id === 'claude')
            return (await probeClaudeSession(conseil)) === 'authenticated'
          const adapter = os.registry.get(id) as { auth?: () => Promise<boolean> }
          return adapter.auth ? await bounded(adapter.auth()) : false
        } catch {
          return false
        }
      })
    }
    // Aucun sondage des anciens identifiants kimi et gemini.
    const [claudeResponds, codexResponds, agyResponds, grokResponds] = await Promise.all([
      responds('claude'),
      responds('codex'),
      responds('agy'),
      responds('grok')
    ])
    const statuts = buildProviderStatuses({
      claudeResponds,
      codexResponds,
      agyResponds,
      grokResponds,
      now: Date.now(),
      states: {
        claude: providerStateStore.get('claude'),
        codex: providerStateStore.get('codex'),
        agy: providerStateStore.get('agy'),
        grok: providerStateStore.get('grok')
      }
    })
    if (conseil) {
      // Un test réussi hier ne rend pas disponible une connexion perdue depuis.
      const presents: Record<string, boolean> = {
        claude: claudeResponds,
        codex: codexResponds,
        agy: agyResponds,
        grok: grokResponds
      }
      return statuts.filter((s) => presents[s.provider])
    }
    return [
      ...statuts,
      // Moteur direct : présence de la clé dans l'environnement, aucun appel réseau.
      ...statutsServicesHttp(
        SERVICES_HTTP,
        process.env,
        Object.fromEntries(SERVICES_HTTP.map((s) => [s.id, providerStateStore.get(s.id)]))
      )
    ]
  }
  ipcMain.handle('os:providerStatus', async (event) => {
    assertTrustedRendererSender(event, 'Provider status')
    return (await lireStatuts()).map((statut) => ({
      ...statut,
      reveilApresQuota: providerStateStore.reveilApresQuotaActif(statut.provider)
    }))
  })
  ipcMain.handle('os:providerReveil:set', (event, provider: unknown, actif: unknown) => {
    assertTrustedRendererSender(event, 'Réveil après quota')
    return providerStateStore.setReveilApresQuota(
      fournisseurRoute(provider),
      guardBoolean(actif, 'actif')
    )
  })
  ipcMain.handle('os:providerMode:set', (event, provider: unknown, mode: unknown) => {
    assertTrustedRendererSender(event, 'Provider mode')
    const id = fournisseurRoute(provider)
    if (mode !== 'active' && mode !== 'standby') throw new Error('Mode provider invalide.')
    return providerStateStore.setMode(id, mode)
  })
  ipcMain.handle('os:providerFastMode:set', (event, provider: unknown, fastMode: unknown) => {
    assertTrustedRendererSender(event, 'Provider Fast mode')
    const id = fournisseurRoute(provider)
    const activer = guardBoolean(fastMode, 'fastMode')
    // Le retour à Standard reste possible après la disparition du modèle ou du compte.
    if (
      activer &&
      (connexionPerdue(providerStateStore.get(id)) ||
        !os.roles.getCatalog()?.some((m) => m.provider === id && accepteFast(m)))
    ) {
      throw new Error('Fast indisponible pour les modèles de ce compte.')
    }
    return providerStateStore.setFastMode(id, activer)
  })
  // Bouton « Tester » — probe RÉEL borné à la demande : un vrai mini-tour dont
  // l'erreur d'auth révèle l'expiration. Timeout/exception → unknown (jamais authenticated).
  ipcMain.handle('os:providerTest', async (event, provider: unknown) => {
    assertTrustedRendererSender(event, 'Provider test')
    return probeProviderConnection(fournisseurRoute(provider), { os, providerStateStore })
  })
  return lireStatuts
}
