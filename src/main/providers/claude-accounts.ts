import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier, deposerFichier } from '../gel/ecriture-hors-fil'

/**
 * Plusieurs comptes Claude sur la même machine, avec bascule en un clic — comme claude.exe.
 *
 * MÉCANISME, vérifié hors-modèle le 2026-08-06 avant d'écrire une ligne de ce fichier : le CLI
 * Claude honore `CLAUDE_CONFIG_DIR`. Preuve : `claude auth status` rend `loggedIn: true` avec
 * l'email réel, la MÊME commande avec `CLAUDE_CONFIG_DIR` sur un dossier vide rend
 * `loggedIn: false` — et le CLI a écrit son `.claude.json` dans ce dossier. Un compte est donc
 * exactement un dossier de configuration, et basculer revient à changer une variable
 * d'environnement au spawn. Rien n'est copié, rien n'est écrasé.
 *
 * LE COMPTE PAR DÉFAUT N'A PAS DE DOSSIER. `dir: undefined` signifie « n'injecte rien », donc le
 * CLI retombe sur `~/.claude`, l'identité que la machine avait déjà. C'est ce qui rend la
 * fonctionnalité sans régression : tant que l'utilisateur n'ajoute pas un second compte, le
 * comportement est bit pour bit celui d'avant.
 */
export interface ClaudeAccount {
  id: string
  /** Dossier `CLAUDE_CONFIG_DIR` dédié, ou `undefined` pour l'identité par défaut (`~/.claude`). */
  dir?: string
  /** Email lu via `claude auth status` — jamais saisi à la main, donc jamais faux. */
  email?: string
  /**
   * Le NIVEAU de l'abonnement (`subscriptionType` : team, max, pro…) et l'organisation.
   * Indispensables, pas décoratifs : deux comptes peuvent porter le MÊME email et ne différer
   * que par là — c'est le cas réel de l'utilisateur, deux comptes même adresse, deux niveaux.
   * Sans ces champs, les deux puces afficheraient le même texte et seraient inutilisables.
   */
  subscriptionType?: string
  orgName?: string
  /** Étiquette libre, quand l'utilisateur veut autre chose que l'identité lue. */
  label?: string
  /**
   * Compte d'une autre personne : la bascule automatique ne s'en sert qu'après tous les autres
   * (`bascule-auto.ts`). Posé par l'utilisateur, jamais par la sonde d'identité, qui ne l'écrase pas.
   */
  autrePersonne?: boolean
  addedAt: string
}

/** Ce que `claude auth status` rend, réduit à ce qui identifie un compte. */
export interface ClaudeIdentity {
  email?: string
  orgName?: string
  subscriptionType?: string
}

export interface ClaudeAccountsState {
  version: 1
  activeId: string
  accounts: ClaudeAccount[]
}

export const DEFAULT_ACCOUNT_ID = 'default'

const STATE_VERSION = 1

export function defaultState(now: string): ClaudeAccountsState {
  return {
    version: STATE_VERSION,
    activeId: DEFAULT_ACCOUNT_ID,
    accounts: [{ id: DEFAULT_ACCOUNT_ID, addedAt: now }]
  }
}

/**
 * Relit l'état en réparant tout ce qui peut l'être plutôt qu'en échouant : ce store est lu au
 * spawn de CHAQUE appel Claude, un throw ici couperait l'app entière. Un état illisible retombe
 * sur le compte par défaut, c'est-à-dire sur le comportement d'avant la fonctionnalité.
 */
export function parseState(raw: unknown, now: string): ClaudeAccountsState {
  if (!raw || typeof raw !== 'object') return defaultState(now)
  const candidate = raw as Partial<ClaudeAccountsState>
  if (candidate.version !== STATE_VERSION || !Array.isArray(candidate.accounts)) {
    return defaultState(now)
  }
  const accounts = candidate.accounts.filter(
    (account): account is ClaudeAccount =>
      !!account && typeof account === 'object' && typeof account.id === 'string' && !!account.id
  )
  if (accounts.length === 0) return defaultState(now)
  // Le compte par défaut ne se supprime pas : sans lui, plus aucun repli vers `~/.claude`.
  if (!accounts.some((account) => account.id === DEFAULT_ACCOUNT_ID)) {
    accounts.unshift({ id: DEFAULT_ACCOUNT_ID, addedAt: now })
  }
  const activeId =
    typeof candidate.activeId === 'string' &&
    accounts.some((account) => account.id === candidate.activeId)
      ? candidate.activeId
      : DEFAULT_ACCOUNT_ID
  return { version: STATE_VERSION, activeId, accounts }
}

/** Nom affiché : l'étiquette libre, sinon l'email, sinon l'id. Jamais vide. */
export function accountDisplayName(
  account: ClaudeAccount,
  nomParDefaut = 'Compte par défaut'
): string {
  if (account.label?.trim()) return account.label.trim()
  if (account.email?.trim()) return account.email.trim()
  return account.id === DEFAULT_ACCOUNT_ID ? nomParDefaut : account.id
}

export interface DescribedAccount extends ClaudeAccount {
  displayName: string
  /** Le niveau, affiché en pastille à côté du nom (« team », « max »…). Vide si inconnu. */
  tier: string
  active: boolean
}

/**
 * Décrit une LISTE de comptes, en n'ajoutant que la distinction nécessaire.
 *
 * Le cas qui commande cette fonction : deux comptes avec la MÊME adresse mail et deux niveaux
 * d'abonnement différents (situation réelle de l'utilisateur dans claude.exe). Nommer chaque
 * compte isolément produirait deux puces au texte identique. Le niveau est donc TOUJOURS affiché
 * quand il est connu, et l'organisation puis l'id ne s'ajoutent que si l'ambiguïté persiste —
 * une puce ne porte jamais plus de texte qu'il n'en faut pour la distinguer de ses voisines.
 */
export function describeAccounts(
  accounts: readonly ClaudeAccount[],
  activeId: string,
  nomParDefaut?: string
): DescribedAccount[] {
  const named = accounts.map((account) => ({
    account,
    name: accountDisplayName(account, nomParDefaut),
    tier: account.subscriptionType?.trim() ?? ''
  }))
  const countBy = (key: (entry: (typeof named)[number]) => string): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const entry of named) counts.set(key(entry), (counts.get(key(entry)) ?? 0) + 1)
    return counts
  }
  const byName = countBy((entry) => entry.name)
  // L’organisation ne tranche que si elle DISTINGUE : deux comptes de meme email, meme
  // niveau ET meme organisation (cas reel du 2026-09-01, deux fois
  // « prenom.nom@example.com (Organisation) TEAM ») produisaient deux puces jumelles.
  const byNameTierOrg = countBy(
    (entry) => `${entry.name}\u0000${entry.tier}\u0000${entry.account.orgName?.trim() ?? ''}`
  )
  const byNameTier = countBy((entry) => `${entry.name}\u0000${entry.tier}`)

  return named.map(({ account, name, tier }) => {
    let suffix = ''
    // Même nom ET même niveau : il faut aller plus loin, sinon les deux puces sont jumelles.
    if ((byNameTier.get(`${name}\u0000${tier}`) ?? 0) > 1) {
      const org = account.orgName?.trim() ?? ''
      const orgDistingue =
        !!org && (byNameTierOrg.get(`${name}\u0000${tier}\u0000${org}`) ?? 0) === 1
      suffix = orgDistingue ? ` (${org})` : ` (${account.id})`
    } else if ((byName.get(name) ?? 0) > 1 && !tier) {
      // Noms identiques et aucun niveau connu (compte pas encore sondé) : l'id tranche.
      suffix = ` (${account.id})`
    }
    return {
      ...account,
      displayName: `${name}${suffix}`,
      tier,
      active: account.id === activeId
    }
  })
}

/** Extrait l'identité d'une sortie `claude auth status`. Rend `undefined` si non connecté. */
export function parseIdentity(raw: string): ClaudeIdentity | undefined {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed.loggedIn !== true) return undefined
    const text = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim() ? value.trim() : undefined
    return {
      email: text(parsed.email),
      orgName: text(parsed.orgName),
      subscriptionType: text(parsed.subscriptionType)
    }
  } catch {
    return undefined
  }
}

/**
 * L'environnement à injecter au spawn pour un compte donné.
 *
 * Rend `{}` pour le compte par défaut — et c'est essentiel : injecter `CLAUDE_CONFIG_DIR` avec la
 * valeur du dossier `~/.claude` "en dur" reviendrait à figer un chemin que l'utilisateur ou un
 * autre outil peut déplacer. Ne rien injecter laisse le CLI décider, comme avant.
 */
export function accountEnv(account: ClaudeAccount | undefined): Record<string, string> {
  return account?.dir ? { CLAUDE_CONFIG_DIR: account.dir } : {}
}

export function activeAccountOf(state: ClaudeAccountsState): ClaudeAccount {
  return (
    state.accounts.find((account) => account.id === state.activeId) ??
    state.accounts.find((account) => account.id === DEFAULT_ACCOUNT_ID) ?? {
      id: DEFAULT_ACCOUNT_ID,
      addedAt: new Date(0).toISOString()
    }
  )
}

/** Id stable, lisible dans un chemin de dossier, et jamais en collision avec un existant. */
function nextAccountId(state: ClaudeAccountsState): string {
  for (let index = 2; ; index += 1) {
    const candidate = `compte-${index}`
    if (!state.accounts.some((account) => account.id === candidate)) return candidate
  }
}

/**
 * Point d'accès unique à l'env du compte actif, pour les trois endroits qui lancent le CLI Claude
 * (l'exécution d'un run, la sonde `auth status`, le login). Un provider injecté plutôt que le store
 * importé partout : ces modules sont testés sans Electron, et `app.getPath('userData')` n'y existe
 * pas. Par défaut il ne rend RIEN — donc un module non configuré se comporte exactement comme
 * avant la fonctionnalité, ce qui est le repli sûr.
 */
let activeAccountEnvProvider: () => Record<string, string> = () => ({})

export function configureClaudeAccountEnv(provider: () => Record<string, string>): void {
  activeAccountEnvProvider = provider
}

/**
 * Id du compte Claude actif — pour tout ce qui doit RAISONNER par compte plutôt que par provider.
 * Premier usage : le mur de quota du registre. Le quota appartient à l'ABONNEMENT ; sans cet id, un
 * compte épuisé condamnerait l'autre, ce qui viderait de son sens le fait d'en payer deux.
 * Même contrat que l'env ci-dessus : par défaut `undefined`, donc comportement d'avant inchangé.
 */
let activeAccountIdProvider: () => string | undefined = () => undefined

export function configureClaudeActiveAccountId(provider: () => string | undefined): void {
  activeAccountIdProvider = provider
}

export function claudeActiveAccountId(): string | undefined {
  try {
    return activeAccountIdProvider()
  } catch {
    return undefined // jamais casser un appel Claude à cause du store de comptes
  }
}

/**
 * LE COMPTE CHOISI POUR UN FIL (2026-11-01), injecte comme les accesseurs ci-dessus.
 *
 * Ce choix voyage avec l'appel au lieu de passer par le compte ACTIF, global a l'application. Avant,
 * il etait rendu actif au depart du tour : n'importe quel fil pouvait le defaire aussitot, et le
 * premier compte vide le remplacait sans un mot (Puce sur le compte pro, tour sur gmail).
 * Ce choix ne change JAMAIS tout seul. Vide, un relais peut servir a sa place pour UN appel
 * (`SendOptions.compteImpose`), et l'appel suivant revient au compte choisi : voir `ProviderRegistry`.
 * Par defaut il ne rend RIEN : un module non configure garde le comportement d'avant.
 */
export interface CompteDuFil {
  id: string
  /** Le nom que porte la puce, pour que le message d'arret parle du compte que l'utilisateur voit. */
  nom: string
  /** Ce qu'il faut poser au lancement du CLI : `{}` pour le compte par defaut. */
  env: Record<string, string>
}

/**
 * L'id du compte que doit suivre un fil : son propre choix, sinon celui du fil chef qui l'a lancé.
 *
 * Un lot de plan naît sans choix. Il suivait donc le compte ACTIF de l'application, et la puce
 * choisie dans un autre fil le faisait basculer : le 28/11/2026, un chef épinglé sur le compte pro
 * a vidé le compte perso de l'utilisateur par ses lots, de 10 h 18 à 16 h 27. Le compte du chef
 * est relu à chaque appel, non copié à la création : quand l'utilisateur change la puce du chef,
 * tout le plan suit sans qu'il retouche chaque lot. Un niveau suffit, un lot ne mène pas de plan.
 */
export function compteRetenuDuFil(
  fil: string,
  compteChoisi: (fil: string) => string | undefined,
  chefDuLot: (fil: string) => string | undefined
): string | undefined {
  const propre = compteChoisi(fil)
  if (propre) return propre
  const chef = chefDuLot(fil)
  return chef && chef !== fil ? compteChoisi(chef) : undefined
}

let compteDuFilProvider: (conversationId: string) => CompteDuFil | undefined = () => undefined

export function configureClaudeCompteDuFil(
  provider: (conversationId: string) => CompteDuFil | undefined
): void {
  compteDuFilProvider = provider
}

export function claudeCompteDuFil(conversationId: string | undefined): CompteDuFil | undefined {
  if (!conversationId) return undefined
  try {
    return compteDuFilProvider(conversationId)
  } catch {
    return undefined // jamais casser un appel Claude a cause du store de comptes
  }
}

/**
 * TOUS LES COMPTES, avec leur dossier : un appel peut partir sur un autre compte que celui du fil
 * (`SendOptions.compteImpose`), et sa session se cherche chez chacun. Même injection : non configuré, rien.
 */
let comptesProvider: () => CompteDuFil[] = () => []

export function configureClaudeComptes(provider: () => CompteDuFil[]): void {
  comptesProvider = provider
}

export function claudeComptes(): CompteDuFil[] {
  try {
    return comptesProvider()
  } catch {
    return [] // jamais casser un appel Claude a cause du store de comptes
  }
}

/**
 * Ce qu'il faut poser pour CET appel : le compte imposé, sinon celui du fil, sinon rien (le compte
 * actif). Un compte imposé introuvable arrête l'appel : le laisser partir ailleurs viderait un compte que
 * personne n'a choisi.
 */
export function claudeEnvDeLAppel(
  compteImpose: string | undefined,
  fil: string | undefined
): Record<string, string> | undefined {
  if (!compteImpose) return claudeCompteDuFil(fil)?.env
  const compte = claudeComptes().find(({ id }) => id === compteImpose)
  if (!compte) throw new Error(`Compte Claude imposé introuvable : ${compteImpose}`)
  return compte.env
}

/**
 * LE NOM D'UN COMPTE (celui de sa puce), pour que les messages de quota disent QUEL compte est vide
 * au lieu de son identifiant (« compte-3 », « default »). Meme injection : non configure, rien.
 */
let nomDuCompteProvider: (accountId: string) => string | undefined = () => undefined

export function configureClaudeNomDuCompte(
  provider: (accountId: string) => string | undefined
): void {
  nomDuCompteProvider = provider
}

export function claudeNomDuCompte(accountId: string): string | undefined {
  try {
    return nomDuCompteProvider(accountId)
  } catch {
    return undefined
  }
}

/**
 * Env d'un processus fils Claude, EXPLICITE : `CLAUDE_CONFIG_DIR` y est POSE (compte dedie) ou
 * RETIRE (compte par defaut), jamais laisse a ce que le processus parent trainait.
 *
 * Vecu le 2026-09-01 : l'app lancee depuis un terminal ou `CLAUDE_CONFIG_DIR` etait deja defini
 * sondait le compte « par defaut » DANS le dossier d’un autre compte. Resultat lu a l’ecran :
 * deux puces portant la meme identite, et l'impression que le compte d'origine avait ete
 * « remplace ». `{ ...process.env, ...accountEnv(account) }` ne suffit donc pas : pour le compte
 * par defaut `accountEnv` rend `{}`, c'est-a-dire « n'ecrase rien », donc « herite ».
 */
export function withClaudeAccountEnv(
  base: Record<string, string | undefined>,
  accountEnvironment: Record<string, string> = claudeAccountEnv()
): Record<string, string | undefined> {
  const env = { ...base }
  delete env.CLAUDE_CONFIG_DIR
  if (accountEnvironment.CLAUDE_CONFIG_DIR) {
    env.CLAUDE_CONFIG_DIR = accountEnvironment.CLAUDE_CONFIG_DIR
  }
  return env
}

export function claudeAccountEnv(): Record<string, string> {
  try {
    return activeAccountEnvProvider()
  } catch {
    return {} // jamais casser un appel Claude à cause du store de comptes
  }
}

/**
 * L'écrivain par défaut : hors du fil principal, et réglé seulement quand l'état est posé.
 *
 * `writeFileSync` ici a figé la fenêtre 2 fois, 3,4 s en tout (`gels.jsonl` du 21 au 28/11/2026) :
 * ouvrir la liste des comptes sonde chaque compte, et chaque identité lue réécrit le fichier.
 * `deposerFichier` crée le dossier qui manque et ne pose que la dernière valeur d'une rafale ; la
 * cause d'un refus part au journal de l'app (`[ecriture-hors-fil]`).
 */
async function ecrireHorsDuFil(path: string, data: string): Promise<void> {
  deposerFichier(path, data)
  if (!(await attendreFichier(path))) {
    throw new Error(`le disque a refusé ${path} (cause au journal : [ecriture-hors-fil])`)
  }
}

export interface AccountsStoreDeps {
  /**
   * Le même magasin sert aux comptes ChatGPT (Codex) : un compte y est aussi un dossier de session,
   * désigné par `CODEX_HOME` au lieu de `CLAUDE_CONFIG_DIR` (`codex-comptes.ts`). Par défaut, Claude.
   */
  famille?: { nom: string; variableEnv: string }
  readFile?: (path: string) => string
  /** Un échec se dit par une exception ou une promesse rejetée : les deux deviennent `persistError`. */
  writeFile?: (path: string, data: string) => void | Promise<void>
  makeDir?: (path: string) => void
  removeDir?: (path: string) => void
  now?: () => string
}

/** Store persistant. Les dépendances sont injectables pour que les tests ne touchent aucun disque. */
export class ClaudeAccountsStore {
  private state: ClaudeAccountsState
  protected nomParDefaut?: string
  private readonly deps: Required<Omit<AccountsStoreDeps, 'famille'>>
  private readonly famille: { nom: string; variableEnv: string }

  constructor(
    private readonly statePath: string,
    private readonly accountsRoot: string,
    deps: AccountsStoreDeps = {}
  ) {
    this.famille = deps.famille ?? { nom: 'Claude', variableEnv: 'CLAUDE_CONFIG_DIR' }
    this.deps = {
      readFile: deps.readFile ?? ((path) => readFileSync(path, 'utf8')),
      writeFile: deps.writeFile ?? ecrireHorsDuFil,
      makeDir: deps.makeDir ?? ((path) => void mkdirSync(path, { recursive: true })),
      removeDir: deps.removeDir ?? ((path) => supprimerArbre(path)),
      now: deps.now ?? (() => new Date().toISOString())
    }
    this.state = this.load()
  }

  private load(): ClaudeAccountsState {
    try {
      return this.reroot(
        parseState(JSON.parse(this.deps.readFile(this.statePath)), this.deps.now())
      )
    } catch {
      return defaultState(this.deps.now())
    }
  }

  /**
   * Le dossier d'un compte est DERIVE de la racine courante, jamais cru sur parole.
   *
   * Vecu le 2026-08-07 : l'etat persistait `dir` en chemin ABSOLU. Quand le userData a demenage
   * (passage au stockage portable, dans le depot), les comptes ont continue de pointer sur
   * l'ancien %APPDATA% — hors du nouveau userData. Un chemin absolu ne survit pas a un
   * demenagement de racine ; l'id, si.
   *
   * Le compte par defaut garde `dir: undefined` — c'est ce qui signifie « n'injecte AUCUN env »,
   * donc « comportement d'avant la fonctionnalite ». Le re-enracinement ne doit jamais lui en
   * donner un.
   */
  private reroot(state: ClaudeAccountsState): ClaudeAccountsState {
    return {
      ...state,
      accounts: state.accounts.map((account) =>
        account.dir ? { ...account, dir: join(this.accountsRoot, account.id) } : account
      )
    }
  }

  /**
   * Dernier échec d'écriture de l'état, ou null. Un fail-open MUET a coûté cher : les comptes
   * vivaient en mémoire et disparaissaient à chaque redémarrage, sans le moindre signal.
   */
  persistError: string | null = null

  /**
   * Prévenu à CHAQUE changement du compte actif, quel que soit le chemin : bascule demandée par
   * l'interface, retrait du compte actif. Sans
   * ce signal, seule la bascule faite depuis l'interface rafraîchissait la barre de quota : les
   * autres laissaient afficher le quota de l'ANCIEN compte.
   */
  private activeChangeListener: ((activeId: string) => void) | undefined
  private lastNotifiedActiveId: string | undefined

  onActiveChange(listener: (activeId: string) => void): void {
    this.activeChangeListener = listener
    this.lastNotifiedActiveId = this.state.activeId
  }

  private notifyActiveChange(): void {
    if (!this.activeChangeListener || this.state.activeId === this.lastNotifiedActiveId) return
    this.lastNotifiedActiveId = this.state.activeId
    try {
      this.activeChangeListener(this.state.activeId)
    } catch (error) {
      console.error(`[comptes ${this.famille.nom}] signal de changement de compte en echec:`, error)
    }
  }

  /** Se règle quand l'état est posé, ou refusé (`persistError`) ; ne rejette jamais. */
  private async persist(): Promise<void> {
    this.notifyActiveChange()
    try {
      await this.deps.writeFile(this.statePath, JSON.stringify(this.state, null, 2))
      this.persistError = null
    } catch (error) {
      // Fail-open volontaire sur l'APPEL (une bascule non persistée vaut mieux qu'un appel Claude
      // qui casse), mais plus jamais SILENCIEUX : sans persistance, tout compte ajouté est perdu
      // au prochain démarrage — c'est un defaut majeur qui doit se voir.
      this.persistError = error instanceof Error ? error.message : String(error)
      console.error(`[comptes ${this.famille.nom}] persist ECHEC sur ${this.statePath}:`, error)
    }
  }

  current(): ClaudeAccountsState {
    return { ...this.state, accounts: this.state.accounts.map((account) => ({ ...account })) }
  }

  active(): ClaudeAccount {
    return activeAccountOf(this.state)
  }

  /** L'env à fusionner dans TOUT spawn du CLI (run, sonde d'auth, login). */
  env(): Record<string, string> {
    return this.envDe(this.active())
  }

  /** `{}` pour un compte sans dossier : le CLI retombe sur son identité par défaut, comme avant. */
  envDe(account: ClaudeAccount | undefined): Record<string, string> {
    return account?.dir ? { [this.famille.variableEnv]: account.dir } : {}
  }

  async add(label?: string): Promise<ClaudeAccount> {
    const id = nextAccountId(this.state)
    const dir = join(this.accountsRoot, id)
    this.deps.makeDir(dir)
    const account: ClaudeAccount = {
      id,
      dir,
      label: label?.trim() || undefined,
      addedAt: this.deps.now()
    }
    this.state = { ...this.state, accounts: [...this.state.accounts, account] }
    await this.persist()
    // Contrairement a la bascule, un AJOUT non persiste ne vaut rien : le compte disparait au
    // prochain demarrage en laissant un dossier orphelin. On refuse plutot que de mentir.
    if (this.persistError) {
      const refus = this.persistError
      this.state = { ...this.state, accounts: this.state.accounts.filter((it) => it.id !== id) }
      // L'état refusé reste la dernière valeur déposée : la fermeture de l'app la poserait, avec
      // le compte qu'on vient de refuser. On dépose l'état d'avant à sa place.
      void this.persist()
      throw new Error(`compte ${this.famille.nom} non enregistre (etat non ecrit) : ${refus}`)
    }
    return account
  }

  switchTo(id: string): ClaudeAccount {
    if (!this.state.accounts.some((account) => account.id === id)) {
      throw new Error(`compte ${this.famille.nom} inconnu : ${id}`)
    }
    this.state = { ...this.state, activeId: id }
    void this.persist()
    return this.active()
  }

  /**
   * Retire un compte. Le compte par défaut est INSUPPRIMABLE — c'est le seul repli garanti vers
   * l'identité de la machine ; le supprimer laisserait un état sans sortie.
   */
  remove(id: string): void {
    if (id === DEFAULT_ACCOUNT_ID) throw new Error('le compte par défaut ne peut pas être retiré')
    const account = this.state.accounts.find((entry) => entry.id === id)
    if (!account) return
    const accounts = this.state.accounts.filter((entry) => entry.id !== id)
    this.state = {
      ...this.state,
      accounts,
      activeId: this.state.activeId === id ? DEFAULT_ACCOUNT_ID : this.state.activeId
    }
    if (account.dir) {
      try {
        this.deps.removeDir(account.dir)
      } catch {
        // Le dossier peut être verrouillé par un CLI encore vivant : l'entrée disparaît quand même
        // de la liste, ce que l'utilisateur a demandé. Un dossier orphelin ne casse rien.
      }
    }
    void this.persist()
  }

  /**
   * Enregistre l'identité OBSERVÉE — appelé après une sonde `claude auth status` réelle, jamais
   * saisie à la main. `undefined` (compte non connecté) efface les champs plutôt que de laisser
   * traîner l'identité d'une session révoquée, qui ferait mentir la puce.
   */
  setIdentity(id: string, identity: ClaudeIdentity | undefined): void {
    this.state = {
      ...this.state,
      accounts: this.state.accounts.map((account) =>
        account.id === id
          ? {
              ...account,
              email: identity?.email,
              orgName: identity?.orgName,
              subscriptionType: identity?.subscriptionType
            }
          : account
      )
    }
    void this.persist()
  }

  /** Marque, ou démarque, le compte d'une autre personne. Un id inconnu est refusé, comme pour la bascule. */
  marquerAutrePersonne(id: string, oui: boolean): void {
    if (!this.state.accounts.some((account) => account.id === id)) {
      throw new Error(`compte ${this.famille.nom} inconnu : ${id}`)
    }
    this.state = {
      ...this.state,
      // `undefined` plutôt que `false` : l'écriture du fichier omet le champ, l'état d'avant revient tel quel.
      accounts: this.state.accounts.map((account) =>
        account.id === id ? { ...account, autrePersonne: oui || undefined } : account
      )
    }
    void this.persist()
  }

  /** Le compte visé, ou `undefined`. Utile au principal pour retrouver son dossier avant sonde. */
  find(id: string): ClaudeAccount | undefined {
    return this.state.accounts.find((account) => account.id === id)
  }

  /** La liste, les fils et les quotas doivent désigner chaque compte par le même nom. */
  decrire(): DescribedAccount[] {
    return describeAccounts(this.state.accounts, this.state.activeId, this.nomParDefaut)
  }

  /** Le compte choisi pour un fil, ou `undefined` s'il a été retiré entre-temps. */
  compteDuFil(id: string): CompteDuFil | undefined {
    const compte = this.decrire().find((account) => account.id === id)
    if (!compte) return undefined
    return { id, nom: compte.displayName, env: this.envDe(compte) }
  }
}
