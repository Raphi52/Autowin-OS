export interface ModelQuotaWindow {
  id: string
  label: string
  usedPercent: number
  remainingPercent: number
  resetsAt?: string
  modelFamily?: string
  /**
   * Tokens réellement CONSOMMÉS sur la fenêtre, quand ils sont mesurés (source locale).
   * Présent sans `limitKnown` ⇒ on connaît la consommation mais pas le plafond.
   */
  usedTokens?: number
  /**
   * `false` = aucun plafond officiel connu → `usedPercent`/`remainingPercent` ne veulent RIEN dire
   * et NE DOIVENT PAS être affichés comme un quota (honnêteté : on montre les tokens consommés).
   * Absent/`true` = quota officiel exposé par le provider.
   */
  limitKnown?: boolean
}

export type ModelQuotaAvailability = 'available' | 'stale' | 'unavailable'
export type ModelQuotaLevel = 'healthy' | 'warning' | 'critical' | 'unknown'

export interface ModelQuota {
  modelId: string
  model: string
  label: string
  provider: string
  shared: boolean
  status: ModelQuotaAvailability
  source: string
  observedAt?: string
  windows: ModelQuotaWindow[]
  error?: string
}

export interface ModelQuotaSnapshot {
  observedAt: string
  summary: {
    remainingPercent?: number
    status: ModelQuotaLevel
  }
  models: ModelQuota[]
}

/** La marge d'UN compte branché, telle que la fenêtre de quota la montre. */
export interface MargeDuCompte {
  fournisseur: string
  compte: string
  nom?: string
  /** % restant sur la fenêtre de 5 h, puis de 7 j. Absent : non mesuré, jamais un zéro. */
  cinqHeures?: number
  septJours?: number
  /** Présent : les appels partent ailleurs. `presque` : il reste moins que la marge de sécurité. */
  vide?: { presque: boolean; jusqua?: string }
  /** Le dernier appel du fil est parti sur ce compte à la place de celui du fil. */
  relais?: true
}

/**
 * L'HEURE À LAQUELLE ÇA REDEVIENT POSSIBLE — la seule utile pour PLANIFIER quelque chose.
 *
 * Constat du 2026-09-11 : `resetsAt` est calculé (src/main/modeles/model-quotas.ts:62) et stocké, mais hors
 * tests ses seuls lecteurs l'AFFICHENT (ModelQuotaIndicator). Aucune décision ne s'appuie dessus,
 * alors que 136 messages utilisateur ne disent que « reprend » / « go » — l'attente du retour de
 * quota est faite à la main. Ce sélecteur est le premier consommateur qui AGIT sur la donnée.
 *
 * Trois règles, toutes issues de ce que le planificateur exige pour ne pas se tromper :
 *  - un reset DÉJÀ PASSÉ n'est pas une échéance : il armerait un minuteur qui part immédiatement ;
 *  - une fenêtre sans `resetsAt` est IGNORÉE, jamais devinée (l'UI dit « reset non exposé ») ;
 *  - de plusieurs échéances futures, la PLUS PROCHE gagne : c'est elle qui rend la main en premier.
 *
 * `maintenant` est un paramètre et non `Date.now()` en dur : sans lui, la fonction n'est pas
 * testable sur ses cas limites, et c'est justement là qu'elle se trompe.
 */
export function prochainResetUtile(
  snapshot: Pick<ModelQuotaSnapshot, 'models'> | null | undefined,
  maintenant: Date = new Date()
): string | undefined {
  const seuil = maintenant.valueOf()
  if (!Number.isFinite(seuil)) return undefined
  let meilleur: { iso: string; at: number } | undefined
  for (const model of snapshot?.models ?? []) {
    for (const window of model?.windows ?? []) {
      const iso = window?.resetsAt
      if (!iso) continue
      const at = new Date(iso).valueOf()
      // Une date illisible n'est pas une échéance : la planifier ferait partir un minuteur au hasard.
      if (!Number.isFinite(at)) continue
      // STRICTEMENT futur : un reset qui tombe pile MAINTENANT est déjà consommé.
      if (at <= seuil) continue
      if (!meilleur || at < meilleur.at) meilleur = { iso, at }
    }
  }
  return meilleur?.iso
}

/**
 * Fenêtre que la barre de quota sous la saisie doit RÉSUMER pour un provider donné.
 *
 * Par défaut la fenêtre courte (5 h) : c'est elle qui bloque l'utilisateur MAINTENANT, et un weekly
 * plus bas ne doit pas alarmer sur une capacité immédiate disponible.
 *
 * ChatGPT (codex) est l'exception : sur ces offres, c'est le quota HEBDOMADAIRE qui contraint
 * réellement l'usage — la 5 h se recharge dans la demi-journée alors que le 7 j, lui, dicte ce qui
 * reste utilisable sur la semaine. Afficher la 5 h y donnait une wheel rassurante et sans rapport
 * avec la limite qu'on atteint vraiment.
 */
export function summaryWindowId(provider: string | undefined): string {
  return provider === 'codex' ? 'seven-day' : 'five-hour'
}

/** La fenêtre dont la barre affiche le chiffre, et de quoi la dater et la colorer. */
export interface FenetreDeLaBarre {
  fenetre: ModelQuotaWindow
  /** Quand elle a été mesurée : l'heure du modèle qui la porte, sinon celle du relevé. */
  mesureA: string
  /** La fenêtre voulue (`summaryWindowId`) n'est pas publiée : la barre a pris la plus basse des autres. */
  repli: boolean
  /** Toutes les fenêtres du provider au plafond connu, dont la barre tire sa couleur. */
  connues: ModelQuotaWindow[]
}

/**
 * LA règle qui choisit le chiffre de la barre, seule source : la barre (`summaryForProvider`) et le
 * quota déposé sur le partage des fils (`quotaDuReleve`) la suivent toutes deux. Deux copies avaient
 * divergé : la barre montrait la 7 j quand Claude ne publiait pas de 5 h, le partage ne déposait rien.
 *
 * `stale` compte AUSSI : chez ChatGPT (codex) le quota vient d'un fichier local écrit par la CLI, donc
 * il dépasse les 15 min de fraîcheur dès qu'on n'utilise pas Codex — l'exclure laissait la wheel GRISE
 * alors que le popover affichait bien le 7 j. Seul `unavailable` (aucune mesure) reste dehors, comme
 * toute fenêtre sans plafond connu (`limitKnown: false`, son % ne veut rien dire).
 *
 * Repli assumé : la fenêtre voulue absente (provider qui ne l'expose pas encore) -> la plus basse de
 * ce qui est connu, plutôt qu'une barre vide. La fenêtre RETENUE est celle qui porte ce minimum.
 */
export function fenetreDeLaBarre(
  snapshot: ModelQuotaSnapshot | undefined,
  provider: string
): FenetreDeLaBarre | undefined {
  if (!snapshot) return undefined
  const mesurees = snapshot.models
    .filter((model) => model.provider === provider && model.status !== 'unavailable')
    .flatMap((model) =>
      model.windows
        .filter((fenetre) => fenetre.limitKnown !== false)
        .map((fenetre) => ({ fenetre, mesureA: model.observedAt ?? snapshot.observedAt }))
    )
  const voulue = summaryWindowId(provider)
  const preferees = mesurees.filter((m) => m.fenetre.id === voulue)
  const repli = preferees.length === 0
  const candidates = repli ? mesurees : preferees
  if (candidates.length === 0) return undefined
  const retenue = candidates.reduce((bas, m) =>
    m.fenetre.remainingPercent < bas.fenetre.remainingPercent ? m : bas
  )
  return { ...retenue, repli, connues: mesurees.map((m) => m.fenetre) }
}
