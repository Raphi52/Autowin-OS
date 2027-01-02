import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import { ModeFastFournisseur } from './ModeFastFournisseur'
import {
  lireStatutsFournisseurs,
  useStatutsFournisseurs,
  type ProviderStatus
} from './vitesse-fournisseur'
import { LIBELLES_FOURNISSEURS } from './provider-labels'
import './RouterView.css'
import { ModuleHeader } from './ModuleHeader'
import { OrchestratorModelSelector } from './OrchestratorModelSelector'
import type { RuntimeModel, OrchestratorModelOption } from './chat-view-model'
import { agentStudioProviderIds } from './provider-catalog'
import { libraryModels } from './model-library'
import { shortModelLabel } from './model-display-label'
import type { ClaudeAccountEntry } from '../../../preload/index.d'
import { messageDuRefus, useComptesGemini } from './comptes-gemini'
import { Spinner } from './Spinner'
import { formaterDate } from '../langue'
import { useTextesSettings, type CleSettings } from '../textes-ecrans/settings'

/**
 * Page « Routeur » — voir les providers/modèles connectés + leur statut d'auth RÉEL, (ré)authentifier,
 * et choisir le modèle par défaut du chat.
 * Invariant : un badge ne ment jamais — « authentifié » n'apparaît que sur preuve réelle
 * (claude et ChatGPT via le bouton « Tester »).
 */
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

/**
 * Un geste sur les comptes Claude (ajout, bascule, retrait) : un seul à la fois, la liste reprise
 * telle que le principal la rend, l'échec affiché. Ceux de Gemini passent par `useComptesGemini`.
 */
function useGesteDeComptes(reloadCatalog: () => Promise<void>): {
  occupe: boolean
  erreur: string | null
  lancer: <C>(
    action: () => Promise<C>,
    appliquer: (charge: C) => void,
    changeIdentite?: boolean
  ) => Promise<void>
} {
  const [occupe, setOccupe] = useState(false)
  /** Dernier échec d'une action de compte (ajout/bascule/retrait) — affiché, jamais avalé. */
  const [erreur, setErreur] = useState<string | null>(null)

  // Toute mutation de comptes rend la liste a jour : on la reprend telle quelle plutot que de
  // recalculer l'etat cote renderer, pour qu'il n'existe qu'UNE verite (celle du store principal).
  const lancer = async <C,>(
    action: () => Promise<C>,
    appliquer: (charge: C) => void,
    // Faux pour un réglage qui ne change ni le compte actif ni sa session : rien à re-tester.
    changeIdentite = true
  ): Promise<void> => {
    if (occupe) return
    setOccupe(true)
    setErreur(null)
    try {
      appliquer(await action())
      if (!changeIdentite) return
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
      setErreur(messageDuRefus(error))
    } finally {
      setOccupe(false)
    }
  }
  return { occupe, erreur, lancer }
}

/** La rangée de cartes de comptes, identique pour Claude, ChatGPT et Gemini : seules leurs règles diffèrent. */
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
  lecture,
  onBasculer,
  onRetirer,
  onAjouter,
  onAutrePersonne
}: {
  /** Préfixe des `data-testid` : `claude`, `codex` ou `agy`. */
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
  /** Première lecture en cours (Gemini : `agy models`, 2 à 3 s), annoncée à la place des cartes. */
  lecture?: string
  onBasculer: (id: string) => void
  onRetirer: (id: string) => void
  onAjouter: () => void
  /** Absent : la famille n'a pas ce réglage, aucune case n'est montrée. */
  onAutrePersonne?: (id: string, oui: boolean) => void
}): React.JSX.Element {
  const { t } = useTextesSettings()
  return (
    <div className="router-accounts" data-testid={`${famille}-accounts`}>
      <span className="router-accounts-title">{titre}</span>
      <div className="router-accounts-list">
        {lecture && (
          <span className="router-hint" role="status" data-testid={`${famille}-accounts-lecture`}>
            <Spinner /> {lecture}
          </span>
        )}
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
            {onAutrePersonne && (
              <label
                className="router-account-autrui"
                title={t('routeur.autrePersonne.aide')}
                data-testid={`${famille}-account-autrui-${account.id}`}
              >
                <input
                  type="checkbox"
                  checked={account.autrePersonne === true}
                  disabled={geste.occupe}
                  aria-label={t('routeur.autrePersonne.libelle', { nom: account.displayName })}
                  onChange={(event) => onAutrePersonne(account.id, event.currentTarget.checked)}
                />
                {t('routeur.autrePersonne')}
              </label>
            )}
            {retirable(account) && (
              <button
                type="button"
                className="router-account-remove"
                aria-label={t('routeur.retirer', { nom: account.displayName })}
                disabled={geste.occupe}
                onClick={() => onRetirer(account.id)}
              >
                <Glyphe>×</Glyphe>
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
          <Glyphe>{t('routeur.ajouterCompte')}</Glyphe>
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
  const [statuses, setStatuses] = useStatutsFournisseurs()
  const [binding, setBinding] = useState<Binding | null>(null)
  const [loaded, setLoaded] = useState(false)
  /** Échec du CHARGEMENT du catalogue — distinct d'un catalogue vide. */
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [modePending, setModePending] = useState<Record<string, boolean>>({})
  const [accounts, setAccounts] = useState<ClaudeAccountEntry[]>([])
  /** Dernier échec d'une action LOCALE à un provider (test / mode / reconnexion), par provider.
   *  Trois `catch` muets rendaient « Tester », « Se reconnecter » et « Mettre en standby »
   *  apparemment sans effet — et `changeProviderMode` n'en avait aucun, donc rejet non géré. */
  const [providerError, setProviderError] = useState<Record<string, string>>({})
  const [modelPending, setModelPending] = useState(false)
  const [modelError, setModelError] = useState<string | null>(null)
  const [catalogActive, setCatalogActive] = useState(active)
  const reloadGenerationRef = useRef(0)
  const lectureClaude = useRef(0)
  const [erreurLectureClaude, setErreurLectureClaude] = useState<string | null>(null)
  /** Comptes ChatGPT (Codex) : `null` tant que la première lecture (2 à 4 s par compte) n'a pas rendu. */
  const [comptesChatgpt, setComptesChatgpt] = useState<ClaudeAccountEntry[] | null>(null)
  const lectureChatgpt = useRef(0)
  const [erreurLectureChatgpt, setErreurLectureChatgpt] = useState<string | null>(null)
  // Un Autowin plus ancien n'expose pas ces canaux : pas de rangée, rien de cassé.
  const chatgptDisponible = typeof window.api?.codexAccounts === 'function'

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
    let nextStatuses: Awaited<ReturnType<typeof lireStatutsFournisseurs>>
    let roles: unknown
    try {
      ;[nextModels, nextStatuses, roles] = await Promise.all([
        window.api.models(),
        lireStatutsFournisseurs(),
        window.api.roles()
      ])
    } catch (reason) {
      if (generation !== reloadGenerationRef.current) return
      setCatalogError(reason instanceof Error ? reason.message : String(reason))
      return
    }
    if (generation !== reloadGenerationRef.current) return
    setModels(nextModels as RuntimeModel[])
    setStatuses(nextStatuses)
    const nextRoles = roles as Record<string, Binding>
    setBinding(nextRoles.orchestrator ?? null)
    setLoaded(true)
  }, [setStatuses])
  const gesteClaude = useGesteDeComptes(reloadCatalog)
  const gesteChatgpt = useGesteDeComptes(reloadCatalog)
  const comptesGemini = useComptesGemini({
    actif: active,
    // Comme après un geste Claude : le compte actif change l'identité d'agy, donc ses statuts et
    // ses modèles (Neon et Carbon d'un compte payant), puis la barre relit le quota du nouveau compte.
    apresGeste: async () => {
      await reloadCatalog()
      window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
    }
  })

  const invalidatePendingReloads = (): void => {
    reloadGenerationRef.current += 1
    lectureClaude.current += 1
    lectureChatgpt.current += 1
  }

  const refreshBinding = useCallback(async (): Promise<void> => {
    const roles = (await window.api.roles().catch(() => ({}))) as Record<string, Binding>
    setBinding(roles.orchestrator ?? null)
  }, [])

  const reloadAccounts = useCallback(async (): Promise<void> => {
    const numero = ++lectureClaude.current
    try {
      // Un ancien preload peut ne pas encore exposer cette liste.
      const payload = await window.api.claudeAccounts?.()
      if (numero !== lectureClaude.current || !payload) return
      setAccounts(payload.accounts)
      setErreurLectureClaude(null)
    } catch (raison) {
      if (numero !== lectureClaude.current) return
      setAccounts([])
      setErreurLectureClaude(raison instanceof Error ? raison.message : String(raison))
    }
  }, [])
  const reloadComptesChatgpt = useCallback(async (): Promise<void> => {
    if (typeof window.api?.codexAccounts !== 'function') return
    const numero = ++lectureChatgpt.current
    try {
      const charge = await window.api.codexAccounts()
      if (numero !== lectureChatgpt.current) return
      setComptesChatgpt(charge.accounts)
      setErreurLectureChatgpt(null)
    } catch (raison) {
      if (numero !== lectureChatgpt.current) return
      setComptesChatgpt([])
      setErreurLectureChatgpt(messageDuRefus(raison))
    }
  }, [])
  // La carte du compte actif et le droit Fast doivent suivre la même bascule.
  const actualiserClaude = useEffectEvent(() => {
    void reloadAccounts()
    void reloadCatalog()
  })

  useEffect(() => {
    if (!active) return
    void Promise.resolve().then(reloadCatalog)
    const off = window.api.onAppEvent((event) => {
      if (event.type === 'refresh' && event.scope === 'claudeAccounts') actualiserClaude()
      if (event.type === 'refresh' && event.scope === 'codexAccounts') void reloadComptesChatgpt()
      if (event.type === 'refresh' && event.scope === 'roles') void reloadCatalog()
    })
    return () => {
      invalidatePendingReloads()
      off()
    }
  }, [active, reloadCatalog, reloadComptesChatgpt])

  const byProvider = useMemo(() => {
    const map = new Map<string, RuntimeModel[]>()
    // `libraryModels` et pas `models` : dédoublonne le catalogue par modèle concret.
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

  const changerReveil = async (provider: string, actif: boolean): Promise<void> => {
    setModePending((pending) => ({ ...pending, [provider]: true }))
    oublierEchec(provider)
    try {
      await window.api.setProviderReveil(provider, actif)
      await reloadCatalog()
    } catch (reason) {
      noterEchec(provider, reason)
    } finally {
      setModePending((pending) => ({ ...pending, [provider]: false }))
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

  useEffect(() => {
    if (!active) return
    // Même si le pont échoue immédiatement, l'erreur ne doit pas déclencher un rendu dans l'effet.
    void Promise.resolve().then(reloadAccounts)
    void Promise.resolve().then(reloadComptesChatgpt)
  }, [active, reloadAccounts, reloadComptesChatgpt])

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
                  {st.reveilApresQuota !== undefined && (
                    <button
                      type="button"
                      className="router-standby router-reveil"
                      aria-pressed={st.reveilApresQuota}
                      title={t('routeur.reveil.aide')}
                      data-testid={`router-reveil-${provider}`}
                      disabled={modePending[provider]}
                      onClick={() => void changerReveil(provider, !st.reveilApresQuota)}
                    >
                      {st.reveilApresQuota ? t('routeur.reveil.actif') : t('routeur.reveil.coupe')}
                    </button>
                  )}
                </span>
              </header>
              <ModeFastFournisseur status={st} models={models} />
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
                  geste={{ ...gesteClaude, erreur: gesteClaude.erreur ?? erreurLectureClaude }}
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
                  onAutrePersonne={(id, oui) =>
                    void gesteClaude.lancer(
                      () => window.api.claudeAccountAutrePersonne(id, oui),
                      (charge) => setAccounts(charge.accounts),
                      false
                    )
                  }
                />
              )}
              {provider === 'codex' && chatgptDisponible && (
                <RangeeDeComptes
                  famille="codex"
                  titre={t('routeur.comptesChatgpt')}
                  aide={t('routeur.comptesChatgpt.aide')}
                  comptes={comptesChatgpt ?? []}
                  geste={{ ...gesteChatgpt, erreur: gesteChatgpt.erreur ?? erreurLectureChatgpt }}
                  retirable={(account) => account.id !== 'default'}
                  lecture={
                    comptesChatgpt === null ? t('routeur.comptesChatgpt.lecture') : undefined
                  }
                  onBasculer={(id) =>
                    void gesteChatgpt.lancer(
                      () => window.api.codexAccountSwitch(id),
                      (charge) => setComptesChatgpt(charge.accounts)
                    )
                  }
                  onRetirer={(id) =>
                    void gesteChatgpt.lancer(
                      () => window.api.codexAccountRemove(id),
                      (charge) => setComptesChatgpt(charge.accounts)
                    )
                  }
                  onAjouter={() =>
                    void gesteChatgpt.lancer(
                      () => window.api.codexAccountAdd(),
                      (charge) => setComptesChatgpt(charge.accounts)
                    )
                  }
                />
              )}
              {provider === 'agy' && comptesGemini.disponible && (
                <RangeeDeComptes
                  famille="agy"
                  titre={t('routeur.comptesGemini')}
                  aide={t('routeur.comptesGemini.aide')}
                  comptes={comptesGemini.charge?.accounts ?? []}
                  geste={comptesGemini}
                  // Le principal refuse de retirer le compte actif (sa session est celle qu'agy lit)
                  // et le compte par défaut (la session d'origine du poste) : pas de croix sur eux.
                  retirable={(account) => account.id !== 'default' && !account.active}
                  niveau={(tier) => (NIVEAU_GEMINI[tier] ? t(NIVEAU_GEMINI[tier]) : tier)}
                  // Pendant un ajout, la session active est rangée et retirée pour `agy login` :
                  // cliquer sa carte abandonne l'ajout et la remet en place.
                  actifCliquable={comptesGemini.charge?.addPending}
                  enCours={
                    comptesGemini.charge?.addPending
                      ? t('routeur.comptesGemini.connexionEnCours')
                      : undefined
                  }
                  lecture={comptesGemini.lecture ? t('routeur.comptesGemini.lecture') : undefined}
                  onBasculer={comptesGemini.basculer}
                  onRetirer={comptesGemini.retirer}
                  onAjouter={comptesGemini.ajouter}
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
