import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { LIBELLES_FOURNISSEURS } from './provider-labels'
import './RouterView.css'
import { ModuleHeader } from './ModuleHeader'
import { OrchestratorModelSelector } from './OrchestratorModelSelector'
import { PetitesTachesReglage } from './PetitesTachesReglage'
import type { RuntimeModel, OrchestratorModelOption } from './chat-view-model'
import { agentStudioProviderIds } from './provider-catalog'
import { libraryModels } from './model-library'
import { shortModelLabel } from './model-display-label'
import type { AgyAccountsPayload, ClaudeAccountEntry } from '../../../preload/index.d'
import { Spinner } from './Spinner'
import { formaterDate } from '../langue'
import { useTextesSettings, type CleSettings } from '../textes-ecrans/settings'

/**
 * Page « Routeur » — voir les providers/modèles connectés + leur statut d'auth RÉEL, (ré)authentifier,
 * et choisir le modèle par défaut du chat.
 * Invariant : un badge ne ment jamais — « authentifié » n'apparaît que sur preuve réelle
 * (claude et ChatGPT via le bouton « Tester »).
 */
type ProviderStatus = Awaited<ReturnType<typeof window.api.providerStatus>>[number] & {
  fastMode?: boolean
}

// Les libellés vivent dans `textes-ecrans/settings.ts` (traduction anglaise).
const STATUS_LABEL: Record<ProviderStatus['status'], CleSettings> = {
  authenticated: 'routeur.statut.authenticated',
  expired: 'routeur.statut.expired',
  'installed-untested': 'routeur.statut.installedUntested',
  absent: 'routeur.statut.absent',
  unknown: 'routeur.statut.unknown',
  standby: 'routeur.statut.standby',
  ready: 'routeur.statut.ready'
}
const PROVIDER_LABEL = LIBELLES_FOURNISSEURS
const RE_AUTH_HINT: Record<string, CleSettings> = {
  claude: 'routeur.reauth.claude',
  codex: 'routeur.reauth.codex',
  agy: 'routeur.reauth.gemini',
  kimi: 'routeur.reauth.kimi',
  gemini: 'routeur.reauth.gemini'
}

interface Binding {
  provider: string
  model?: string
  reasoningEffort?: string
}

type SpeedChange = { pending: true } | { pending: false; reason?: string }

function ProviderSpeed({
  status,
  models,
  change,
  onChange
}: {
  status: ProviderStatus
  models: RuntimeModel[]
  change?: SpeedChange
  onChange: (fast: boolean) => void
}): React.JSX.Element | null {
  const { t } = useTextesSettings()
  const description = useId()
  const { provider, fastMode = false } = status
  const fournisseur = PROVIDER_LABEL[provider] ?? provider
  // Le catalogue complet inclut les alias masqués dans la bibliothèque. Deux alias de même
  // libellé ne doivent pas faire croire à deux modèles compatibles différents.
  const compatibles = new Set(
    models
      .filter((m) => m.provider === provider && m.supportsFast === true)
      .map((m) => shortModelLabel(m.label || m.model, provider))
  )
  if (!compatibles.size && !fastMode) return null

  // La préférence de service (service_tier) ne garantit pas la vitesse de la réponse.
  // https://learn.chatgpt.com/docs/config-file/config-reference
  // https://developers.openai.com/api/docs/guides/fast-mode
  const cout =
    provider === 'codex' || provider === 'claude' ? t(`routeur.vitesse.${provider}`) : null
  return (
    <div
      className="router-speed"
      role="group"
      aria-label={t('routeur.vitesse.groupe', { fournisseur })}
      aria-busy={!!change?.pending}
    >
      <div className="router-speed-choice">
        <strong>{t('routeur.vitesse.titre')}</strong>
        <span className="router-speed-options">
          {[false, true].map((fast) => (
            <button
              key={String(fast)}
              type="button"
              aria-pressed={fastMode === fast}
              aria-describedby={description}
              aria-disabled={change?.pending || undefined}
              disabled={fast && !compatibles.size}
              onClick={() => {
                if (!change?.pending && (fastMode !== fast || change)) onChange(fast)
              }}
            >
              {fast ? 'Fast' : 'Standard'}
            </button>
          ))}
        </span>
        {change?.pending && <span role="status">{t('routeur.enregistrement')}</span>}
      </div>
      <div id={description} className="router-speed-info">
        {compatibles.size ? (
          <>
            {cout && <strong>{cout}</strong>}
            <span>{t('routeur.vitesse.portee', { fournisseur })}</span>
            <span>
              <b>{t('routeur.vitesse.modeles')}</b> · {[...compatibles].join(' · ')}
            </span>
          </>
        ) : (
          <strong>{t('routeur.vitesse.indisponible')}</strong>
        )}
      </div>
      {change && !change.pending && (
        <p className="router-account-error" role="alert">
          {t('routeur.vitesse.nonConfirmee')} {change.reason}
        </p>
      )}
    </div>
  )
}

/**
 * Electron enveloppe le rejet d'un `ipcMain.handle` : « Error invoking remote method '<canal>':
 * Error: <message> » (gabarit lu dans node_modules/electron/dist/electron.exe, Electron 44.11.3).
 * Le principal rédige déjà ses refus pour l'utilisateur (« Changement de compte Gemini refusé :
 * Gemini (agy) travaille encore… ») : affichés avec l'enveloppe, ils ne se lisaient plus en clair.
 */
const ENVELOPPE_IPC = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/

const raisonLisible = (raison: unknown): string =>
  (raison instanceof Error ? raison.message : String(raison)).replace(ENVELOPPE_IPC, '')

/**
 * Un geste sur les comptes d'un fournisseur (ajout, bascule, retrait), le même pour Claude et
 * Gemini : un seul à la fois, la liste reprise telle que le principal la rend, l'échec affiché.
 */
function useGesteDeComptes(reloadCatalog: () => Promise<void>): {
  occupe: boolean
  erreur: string | null
  signalerEchec: (raison: unknown) => void
  lancer: <C>(action: () => Promise<C>, appliquer: (charge: C) => void) => Promise<void>
} {
  const [occupe, setOccupe] = useState(false)
  /** Dernier échec d'une action de compte (ajout/bascule/retrait) — affiché, jamais avalé. */
  const [erreur, setErreur] = useState<string | null>(null)
  const signalerEchec = useCallback((raison: unknown) => setErreur(raisonLisible(raison)), [])

  // Toute mutation de comptes rend la liste a jour : on la reprend telle quelle plutot que de
  // recalculer l'etat cote renderer, pour qu'il n'existe qu'UNE verite (celle du store principal).
  const lancer = async <C,>(
    action: () => Promise<C>,
    appliquer: (charge: C) => void
  ): Promise<void> => {
    if (occupe) return
    setOccupe(true)
    setErreur(null)
    try {
      appliquer(await action())
      // Le compte actif change AUSSI les quotas mesures : la barre de quota de la zone de saisie
      // vit dans un autre composant. Le signal part AVANT `reloadCatalog()`, qui re-teste l'auth en
      // lancant les CLI (plusieurs secondes) : place APRES, la barre restait sur le quota de
      // l'ancien compte pendant toute cette attente, et semblait ne se mettre a jour qu'au clic.
      window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
      // Le compte actif change l'identite du CLI : le badge d'auth affiche ne vaut plus rien tant
      // qu'il n'a pas ete re-teste. On recharge donc les statuts au lieu de laisser un vert perime.
      await reloadCatalog()
      // SECOND signal, apres le re-test d'auth : la sonde de quota lancee a l'instant de la bascule
      // peut encore repondre pour l'ANCIEN compte (appel deja en vol, ou 429 sur le nouveau token).
      // Sans cette relecture, la barre restait sur le chiffre precedent jusqu'au clic.
      window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
    } catch (error) {
      // fail-open sur la LISTE (on garde l'affichage précédent plutôt qu'un écran vide), mais
      // l'échec est DIT : un `catch {}` muet rendait « + Ajouter un compte » sans effet apparent —
      // rien ne se créait et aucune raison n'était visible, donc rien de diagnosticable.
      setErreur(raisonLisible(error))
    } finally {
      setOccupe(false)
    }
  }
  return { occupe, erreur, signalerEchec, lancer }
}

/** La rangée de cartes de comptes, identique pour Claude et Gemini : seules leurs règles diffèrent. */
function RangeeDeComptes({
  famille,
  titre,
  aide,
  comptes,
  geste,
  retirable,
  niveau = (tier) => tier,
  actifCliquable = false,
  enCours,
  onBasculer,
  onRetirer,
  onAjouter
}: {
  /** Préfixe des `data-testid` : `claude` ou `agy`. */
  famille: string
  titre: string
  aide: string
  comptes: ClaudeAccountEntry[]
  geste: { occupe: boolean; erreur: string | null }
  retirable: (compte: ClaudeAccountEntry) => boolean
  niveau?: (tier: string) => string
  /** La carte active reste cliquable quand sa session n'est plus en place (ajout Gemini ouvert). */
  actifCliquable?: boolean
  /** Une connexion ouverte dans un terminal, annoncée sous les cartes. */
  enCours?: string
  onBasculer: (id: string) => void
  onRetirer: (id: string) => void
  onAjouter: () => void
}): React.JSX.Element {
  const { t } = useTextesSettings()
  return (
    <div className="router-accounts" data-testid={`${famille}-accounts`}>
      <span className="router-accounts-title">{titre}</span>
      <div className="router-accounts-list">
        {comptes.map((account) => (
          <span key={account.id} className="router-account">
            <button
              type="button"
              className={`router-account-chip${account.active ? ' is-active' : ''}`}
              aria-pressed={account.active}
              disabled={geste.occupe || (account.active && !actifCliquable)}
              title={account.email ?? account.displayName}
              onClick={() => onBasculer(account.id)}
            >
              {account.displayName}
              {account.tier && <em className="router-account-tier">{niveau(account.tier)}</em>}
            </button>
            {retirable(account) && (
              <button
                type="button"
                className="router-account-remove"
                aria-label={t('routeur.retirer', { nom: account.displayName })}
                disabled={geste.occupe}
                onClick={() => onRetirer(account.id)}
              >
                ×
              </button>
            )}
          </span>
        ))}
        <button
          type="button"
          className="router-account-add"
          disabled={geste.occupe}
          onClick={onAjouter}
        >
          {t('routeur.ajouterCompte')}
        </button>
      </div>
      {enCours && (
        <p className="router-hint" role="status">
          {enCours}
        </p>
      )}
      {geste.erreur && (
        <p className="router-account-error" role="alert" data-testid={`${famille}-account-error`}>
          {t('routeur.actionImpossible', { raison: geste.erreur })}
        </p>
      )}
      <p className="router-hint">{aide}</p>
    </div>
  )
}

// Le principal rend le niveau Gemini en français (« gratuit », « payant ») : la puce le traduit.
const NIVEAU_GEMINI: Record<string, CleSettings> = {
  gratuit: 'routeur.comptesGemini.gratuit',
  payant: 'routeur.comptesGemini.payant'
}

export function RouterView({ active = true }: { active?: boolean }): React.JSX.Element {
  const { t } = useTextesSettings()
  const [models, setModels] = useState<RuntimeModel[]>([])
  const [statuses, setStatuses] = useState<ProviderStatus[]>([])
  const [binding, setBinding] = useState<Binding | null>(null)
  const [loaded, setLoaded] = useState(false)
  /** Échec du CHARGEMENT du catalogue — distinct d'un catalogue vide. */
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [modePending, setModePending] = useState<Record<string, boolean>>({})
  const [speedChanges, setSpeedChanges] = useState<Record<string, SpeedChange | undefined>>({})
  const [accounts, setAccounts] = useState<ClaudeAccountEntry[]>([])
  const [comptesAgy, setComptesAgy] = useState<AgyAccountsPayload | null>(null)
  /** Dernier échec d'une action LOCALE à un provider (test / mode / reconnexion), par provider.
   *  Trois `catch` muets rendaient « Tester », « Se reconnecter » et « Mettre en standby »
   *  apparemment sans effet — et `changeProviderMode` n'en avait aucun, donc rejet non géré. */
  const [providerError, setProviderError] = useState<Record<string, string>>({})
  const [modelPending, setModelPending] = useState(false)
  const [modelError, setModelError] = useState<string | null>(null)
  const [catalogActive, setCatalogActive] = useState(active)
  const reloadGenerationRef = useRef(0)

  if (catalogActive !== active) {
    setCatalogActive(active)
    setModels([])
    setStatuses([])
    setLoaded(false)
    setCatalogError(null)
  }

  const reloadCatalog = useCallback(async (): Promise<void> => {
    const generation = ++reloadGenerationRef.current
    setModels([])
    setStatuses([])
    setLoaded(false)
    setCatalogError(null)
    // Un échec de chargement N'EST PAS un poste vide : avaler les rejets affichait « Aucun provider
    // détecté. » sur une panne IPC, indiscernable d'un catalogue réellement vide et sans recours.
    let nextModels: unknown
    let nextStatuses: unknown
    let roles: unknown
    try {
      ;[nextModels, nextStatuses, roles] = await Promise.all([
        window.api.models(),
        window.api.providerStatus(),
        window.api.roles()
      ])
    } catch (reason) {
      if (generation !== reloadGenerationRef.current) return
      setCatalogError(reason instanceof Error ? reason.message : String(reason))
      return
    }
    if (generation !== reloadGenerationRef.current) return
    setModels(nextModels as RuntimeModel[])
    setStatuses(nextStatuses as ProviderStatus[])
    const nextRoles = roles as Record<string, Binding>
    setBinding(nextRoles.orchestrator ?? null)
    setLoaded(true)
  }, [])
  const gesteClaude = useGesteDeComptes(reloadCatalog)
  const gesteAgy = useGesteDeComptes(reloadCatalog)
  const signalerEchecAgy = gesteAgy.signalerEchec

  const reloadComptesAgy = useCallback(async (): Promise<void> => {
    try {
      // Appel optionnel, comme `claudeAccounts` : un preload plus ancien n'a pas ce canal.
      const charge = await window.api.agyAccounts?.()
      if (charge) setComptesAgy(charge)
    } catch (raison) {
      // La liste précédente reste affichée, et la panne est dite sous les cartes.
      signalerEchecAgy(raison)
    }
  }, [signalerEchecAgy])

  const invalidatePendingReloads = (): void => {
    reloadGenerationRef.current += 1
  }

  const refreshBinding = useCallback(async (): Promise<void> => {
    const roles = (await window.api.roles().catch(() => ({}))) as Record<string, Binding>
    setBinding(roles.orchestrator ?? null)
  }, [])

  useEffect(() => {
    if (!active) return
    void Promise.resolve().then(reloadCatalog)
    const off = window.api.onAppEvent((event) => {
      if (event.type === 'refresh' && event.scope === 'roles') void reloadCatalog()
      // Le principal annonce chaque changement de compte Gemini (bascule, compte revenu du terminal
      // de connexion) : sans cette relecture, sa carte n'apparaissait qu'en rouvrant Réglages.
      if (event.type === 'refresh' && event.scope === 'agyAccounts') void reloadComptesAgy()
    })
    return () => {
      invalidatePendingReloads()
      off()
    }
  }, [active, reloadCatalog, reloadComptesAgy])

  const byProvider = useMemo(() => {
    const map = new Map<string, RuntimeModel[]>()
    // `libraryModels` et pas `models` : c'est LA liste partagée avec « Modèles & topologie ».
    // Sans elle, les alias du CLI Claude s'affichaient à côté du modèle concret dont ils portent
    // le label, donc en doublon apparent.
    for (const m of libraryModels(models)) {
      const list = map.get(m.provider) ?? []
      list.push(m)
      map.set(m.provider, list)
    }
    return map
  }, [models])

  const providers = useMemo(() => {
    // Volontairement le catalogue COMPLET, pas la liste filtrée : un provider dont aucun modèle
    // n'est listé garde sa carte et son badge d'authentification. Routage existe d'abord pour
    // montrer cet état ; le filtrer ici ferait disparaître kimi et gemini de l'écran entier.
    return agentStudioProviderIds(models, statuses)
  }, [models, statuses])

  const statusOf = (provider: string): ProviderStatus =>
    statuses.find((s) => s.provider === provider) ?? {
      provider,
      status: 'unknown',
      testable: true
    }

  // Le catalogue suffit à faire apparaître la carte. Son premier statut peut donc arriver
  // après un clic sur « Tester » ou après la relecture d'une préférence.
  const updateStatus = (
    provider: string,
    change: (previous: ProviderStatus | undefined) => ProviderStatus
  ): void =>
    setStatuses((prev) => {
      const previous = prev.find((s) => s.provider === provider)
      const next = change(previous)
      return previous ? prev.map((s) => (s === previous ? next : s)) : [...prev, next]
    })

  const raisonDe = (reason: unknown): string =>
    reason instanceof Error ? reason.message : String(reason)
  const noterEchec = (provider: string, reason: unknown): void =>
    setProviderError((prev) => ({ ...prev, [provider]: raisonDe(reason) }))
  const oublierEchec = (provider: string): void =>
    setProviderError((prev) => {
      if (!(provider in prev)) return prev
      const next = { ...prev }
      delete next[provider]
      return next
    })

  const test = async (provider: string): Promise<void> => {
    setTesting((t) => ({ ...t, [provider]: true }))
    oublierEchec(provider)
    try {
      const res = await window.api.providerTest(provider)
      updateStatus(provider, (s) => ({ ...(s ?? statusOf(provider)), status: res.status }))
      if (res.status === 'authenticated') {
        const refreshed = await window.api.models(true).catch(() => null)
        if (Array.isArray(refreshed)) setModels(refreshed as RuntimeModel[])
        window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
      }
    } catch (reason) {
      // le probe borné a échoué → statut inchangé (jamais « authentifié » à tort), MAIS dit :
      // un `catch {}` muet rendait le bouton « Tester » indiscernable d'un bouton mort.
      noterEchec(provider, reason)
    } finally {
      setTesting((t) => ({ ...t, [provider]: false }))
    }
  }

  const changeProviderMode = async (
    provider: string,
    mode: 'active' | 'standby'
  ): Promise<void> => {
    setModePending((pending) => ({ ...pending, [provider]: true }))
    oublierEchec(provider)
    try {
      await window.api.setProviderMode(provider, mode)
      await reloadCatalog()
    } catch (reason) {
      // Sans ce `catch`, le rejet remontait NON GÉRÉ (exit 1 de la suite) et le bouton restait muet.
      noterEchec(provider, reason)
    } finally {
      setModePending((pending) => ({ ...pending, [provider]: false }))
    }
  }

  const changeProviderSpeed = async (provider: string, fastMode: boolean): Promise<void> => {
    const update = (change?: SpeedChange): void =>
      setSpeedChanges((prev) => ({ ...prev, [provider]: change }))
    update({ pending: true })
    try {
      const saved = await window.api.setProviderFastMode(provider, fastMode)
      const recorded = 'fastMode' in saved ? saved.fastMode : undefined
      const generation = reloadGenerationRef.current
      const refreshed: ProviderStatus[] = await window.api.providerStatus()
      const current = refreshed.find((s) => s.provider === provider)
      if (
        !current ||
        (recorded ?? false) !== fastMode ||
        (current.fastMode ?? false) !== fastMode
      ) {
        update({ pending: false })
        return
      }
      // Garder le focus clavier et les autres fournisseurs intacts. Un nouveau chargement
      // complet ou un test terminé entre-temps reste prioritaire pour l'authentification.
      if (generation === reloadGenerationRef.current) {
        const previous = statuses.find((s) => s.provider === provider)
        updateStatus(provider, (s) =>
          !s || s === previous ? current : { ...s, fastMode: current.fastMode }
        )
      }
      update()
    } catch (reason) {
      update({ pending: false, reason: raisonDe(reason) })
    }
  }

  const [launched, setLaunched] = useState<Record<string, boolean>>({})
  const reconnect = async (provider: string): Promise<void> => {
    oublierEchec(provider)
    try {
      await window.api.providerLogin(provider)
      setLaunched((l) => ({ ...l, [provider]: true }))
    } catch (reason) {
      // le spawn du terminal a échoué → on n'affiche pas « lancé », mais on DIT pourquoi :
      // sinon l'utilisateur attend une fenêtre de login qui ne viendra jamais.
      noterEchec(provider, reason)
    }
  }

  const reloadAccounts = useCallback(async (): Promise<void> => {
    // Appel OPTIONNEL, comme partout ailleurs dans le renderer (`checkUpdate?.()`, `appCommand?.()`).
    // Sans le `?.`, l'effet lançait un rejet NON GÉRÉ dès qu'un test montait cette vue sans stubber
    // `claudeAccounts` : la suite affichait 3733 tests verts et sortait quand même en exit 1, avec
    // 6 « Unhandled Rejection ». Un preload plus ancien que le renderer — le cas d'une app packagée
    // pas encore réinstallée — produirait exactement le même plantage en production.
    const payload = await window.api.claudeAccounts?.().catch(() => null)
    if (payload) setAccounts(payload.accounts)
  }, [])

  useEffect(() => {
    if (!active) return
    // Différé d'une micro-tâche, comme l'effet du catalogue juste au-dessus : un `setAccounts`
    // atteint SYNCHRONEMENT depuis un effet (stub de test qui résout immédiatement) déclenche des
    // rendus en cascade, et `react-hooks/set-state-in-effect` le refuse — c'était la seule des dix
    // erreurs de lint du dépôt qui m'appartienne.
    void Promise.resolve().then(reloadAccounts)
  }, [active, reloadAccounts])

  useEffect(() => {
    if (!active) return
    // Différé d'une micro-tâche, pour la même raison que la liste Claude juste au-dessus.
    void Promise.resolve().then(reloadComptesAgy)
  }, [active, reloadComptesAgy])

  const changeDefaultModel = async (option: OrchestratorModelOption): Promise<void> => {
    if (modelPending) return
    setModelPending(true)
    setModelError(null)
    try {
      await window.api.setRole(
        'orchestrator',
        option.provider,
        option.model,
        option.reasoningEffort
      )
      await refreshBinding()
    } catch (e) {
      setModelError(e instanceof Error ? e.message : String(e))
    } finally {
      setModelPending(false)
    }
  }

  return (
    <section className="router-view">
      <ModuleHeader
        eyebrow={t('routeur.eyebrow')}
        title={t('routeur.titre')}
        description={t('routeur.description')}
      />

      <section className="router-default">
        <header>
          <h3>{t('routeur.defaut.titre')}</h3>
          <small>{t('routeur.defaut.aide')}</small>
        </header>
        <OrchestratorModelSelector
          busy={false}
          catalogLoaded={loaded}
          models={models}
          // Les statuts étaient chargés ICI et jamais transmis : on pouvait poser comme modèle par
          // défaut un provider expiré, et ne le découvrir qu'au premier prompt.
          statuses={statuses}
          binding={binding}
          pending={modelPending}
          error={modelError}
          onSelect={(option) => void changeDefaultModel(option)}
        />
      </section>

      {/* Bloc partagé avec Agent Studio : un seul code, un seul réglage. */}
      <PetitesTachesReglage
        active={active}
        models={models}
        statuses={statuses}
        catalogLoaded={loaded}
        idBase="router-petites-taches-modele"
        testId="router-petites-taches"
      />

      <div className="router-providers">
        {providers.map((provider) => {
          const st = statusOf(provider)
          const list = byProvider.get(provider) ?? []
          return (
            <section
              key={provider}
              className={`router-provider is-${st.status}`}
              data-provider={provider}
              data-status={st.status}
            >
              <header>
                <strong>{PROVIDER_LABEL[provider] ?? provider}</strong>
                <span className={`router-badge is-${st.status}`}>
                  {st.lastCheckedAt
                    ? t('routeur.dernierTest', { statut: t(STATUS_LABEL[st.status]) })
                    : t(STATUS_LABEL[st.status])}
                </span>
                <span className="router-actions">
                  {/* Après « Se reconnecter », le message renvoie vers « Tester » : le bouton doit
                      donc exister même si le statut chargé (absent) ne le proposait pas. */}
                  {st.status !== 'standby' && (st.testable || launched[provider]) && (
                    <button
                      type="button"
                      onClick={() => void test(provider)}
                      disabled={testing[provider]}
                    >
                      {testing[provider] ? t('routeur.test') : t('routeur.tester')}
                    </button>
                  )}
                  {(st.status !== 'authenticated' || provider === 'agy') &&
                    st.status !== 'standby' &&
                    // Un service direct se « connecte » par sa variable d'environnement, pas par un login.
                    !provider.startsWith('api-') && (
                      <button
                        type="button"
                        className="router-reconnect"
                        onClick={() => void reconnect(provider)}
                      >
                        {t('routeur.reconnecter')}
                      </button>
                    )}
                  <button
                    type="button"
                    className="router-standby"
                    disabled={modePending[provider]}
                    onClick={() =>
                      void changeProviderMode(
                        provider,
                        st.status === 'standby' ? 'active' : 'standby'
                      )
                    }
                  >
                    {modePending[provider]
                      ? t('routeur.enregistrement')
                      : st.status === 'standby'
                        ? t('routeur.reactiver')
                        : t('routeur.mettreEnStandby')}
                  </button>
                </span>
              </header>
              <ProviderSpeed
                status={st}
                models={models}
                change={speedChanges[provider]}
                onChange={(fast) => void changeProviderSpeed(provider, fast)}
              />
              {providerError[provider] && (
                <p
                  className="router-account-error"
                  role="alert"
                  data-testid={`router-provider-error-${provider}`}
                >
                  {t('routeur.actionImpossible', { raison: providerError[provider] })}
                </p>
              )}
              {provider === 'claude' && (
                <RangeeDeComptes
                  famille="claude"
                  titre={t('routeur.comptes')}
                  aide={t('routeur.comptes.aide')}
                  comptes={accounts}
                  geste={gesteClaude}
                  retirable={(account) => account.id !== 'default'}
                  onBasculer={(id) =>
                    void gesteClaude.lancer(
                      () => window.api.claudeAccountSwitch(id),
                      (charge) => setAccounts(charge.accounts)
                    )
                  }
                  onRetirer={(id) =>
                    void gesteClaude.lancer(
                      () => window.api.claudeAccountRemove(id),
                      (charge) => setAccounts(charge.accounts)
                    )
                  }
                  onAjouter={() =>
                    void gesteClaude.lancer(
                      () => window.api.claudeAccountAdd(),
                      (charge) => setAccounts(charge.accounts)
                    )
                  }
                />
              )}
              {provider === 'agy' && (
                <RangeeDeComptes
                  famille="agy"
                  titre={t('routeur.comptesGemini')}
                  aide={t('routeur.comptesGemini.aide')}
                  comptes={comptesAgy?.accounts ?? []}
                  geste={gesteAgy}
                  // Le principal refuse de retirer le compte actif (sa session est celle qu'agy lit)
                  // et le compte par défaut (la session d'origine du poste) : pas de croix sur eux.
                  retirable={(account) => account.id !== 'default' && !account.active}
                  niveau={(tier) => (NIVEAU_GEMINI[tier] ? t(NIVEAU_GEMINI[tier]) : tier)}
                  // Pendant un ajout, la session active est rangée et retirée pour `agy login` :
                  // cliquer sa carte abandonne l'ajout et la remet en place.
                  actifCliquable={comptesAgy?.addPending}
                  enCours={
                    comptesAgy?.addPending ? t('routeur.comptesGemini.connexionEnCours') : undefined
                  }
                  onBasculer={(id) =>
                    void gesteAgy.lancer(() => window.api.agyAccountSwitch(id), setComptesAgy)
                  }
                  onRetirer={(id) =>
                    void gesteAgy.lancer(() => window.api.agyAccountRemove(id), setComptesAgy)
                  }
                  onAjouter={() =>
                    void gesteAgy.lancer(() => window.api.agyAccountAdd(), setComptesAgy)
                  }
                />
              )}
              {st.detail && st.status !== 'standby' && (
                <p
                  className="router-hint router-provider-detail"
                  data-testid={`router-provider-detail-${provider}`}
                >
                  {st.detail}
                </p>
              )}
              {st.status === 'standby' ? (
                <p className="router-hint">{t('routeur.standby.aide')}</p>
              ) : launched[provider] ? (
                <p className="router-hint">{t('routeur.loginLance')}</p>
              ) : (
                (st.status === 'expired' || st.status === 'absent') &&
                RE_AUTH_HINT[provider] && <p className="router-hint">{t(RE_AUTH_HINT[provider])}</p>
              )}
              {st.status !== 'standby' && st.lastCheckedAt && (
                <p className="router-hint">
                  {t('routeur.dernierTestReel', { date: formaterDate(st.lastCheckedAt) })}
                </p>
              )}
              {list.length > 0 ? (
                <ul className="router-models">
                  {list.map((m) => (
                    <li key={m.id}>
                      <strong>{shortModelLabel(m.label ?? m.model, provider)}</strong>
                      {m.reasoningEfforts?.length ? (
                        <span className="router-efforts">{m.reasoningEfforts.join(' · ')}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="router-empty">{t('routeur.aucunModele')}</p>
              )}
            </section>
          )
        })}
        {catalogError && (
          <div className="router-catalog-error" role="alert" data-testid="router-catalog-error">
            <p>{t('routeur.catalogueErreur', { raison: catalogError })}</p>
            <button type="button" onClick={() => void reloadCatalog()}>
              {t('routeur.reessayer')}
            </button>
          </div>
        )}
        {/* Sans cet état, `loaded === false` ne rendait RIEN : un écran blanc indiscernable d'un
            catalogue réellement vide ou d'une vue cassée. */}
        {!catalogError && !loaded && (
          <p className="router-empty" role="status" aria-busy="true" data-testid="router-loading">
            <Spinner /> {t('routeur.chargement')}
          </p>
        )}
        {!catalogError && loaded && providers.length === 0 && (
          <p className="router-empty">{t('routeur.aucunProvider')}</p>
        )}
      </div>
    </section>
  )
}
