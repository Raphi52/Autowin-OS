import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { attendreFichier, deposerFichier } from '../gel/ecriture-hors-fil'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { resolveAgyBin } from './agy'
import {
  CIBLES_SESSION_AGY,
  cibleDuCompteAgy,
  coffreAgyWindows,
  processusAgyVivants,
  type CibleSessionAgy,
  type CoffreAgy,
  type ExecuterCommande,
  type IssueCopie,
  type ProcessusAgy
} from './agy-coffre-windows'
import { niveauDuCompteAgy, type NiveauAgy } from './agy-modeles'
import { describeAccounts } from './claude-accounts'

/**
 * Plusieurs comptes Gemini (agy) avec bascule en un clic, comme les comptes Claude.
 *
 * MÉCANISME, mesuré sur agy 1.5.30 et 1.5.32 : la session Google d'agy est UNE entrée du coffre
 * Windows (`CIBLES_SESSION_AGY`), commune à tous les dossiers personnels. Il n'existe donc pas
 * d'isolement par dossier comme `CLAUDE_CONFIG_DIR` : un seul compte Gemini est actif pour toute
 * l'application, et basculer revient à ranger la session active dans `autowin-agy:<id>` puis à
 * recopier celle du compte voulu à sa place (`agy-coffre-windows.ts`). Le secret ne quitte jamais
 * le coffre : ce module ne manipule que des NOMS d'entrées et l'état ci-dessous.
 *
 * Le compte par défaut est la session déjà connectée. Elle n'est rangée qu'au premier besoin (ajout
 * ou bascule) : tant qu'aucun second compte n'existe, rien ne change pour agy.
 */
export const COMPTE_AGY_PAR_DEFAUT = 'default'

const VERSION_ETAT = 1

export interface CompteAgy {
  id: string
  /** Lu dans le journal d'agy après un lancement, jamais saisi. */
  email?: string
  /** Déduit des modèles que `agy models` ouvre à ce compte. */
  niveau?: NiveauAgy
  ajouteLe: string
}

/** Une connexion `agy login` ouverte pour ajouter un compte, et le compte actif avant elle. */
export interface AjoutAgyEnAttente {
  /** Horodatage du départ : sert aussi de jeton, pour qu'un guet périmé ne conclue pas un autre ajout. */
  depuis: string
  precedentId: string
}

/** L'état rangé dans le dossier de données de l'app : jamais une session, seulement des fiches. */
export interface EtatComptesAgy {
  version: 1
  actifId: string
  comptes: CompteAgy[]
  /** L'entrée du coffre où la session d'agy a été vue en dernier : c'est là qu'elle se rend. */
  entreeSession?: CibleSessionAgy
  ajoutEnAttente?: AjoutAgyEnAttente
}

export interface IdentiteAgy {
  email?: string
  niveau?: NiveauAgy
}

/** La charge des canaux `os:agyAccounts:*` : celle des comptes Claude, plus l'ajout en cours. */
export interface ChargeComptesAgy {
  activeId: string
  accounts: Array<{
    id: string
    displayName: string
    tier: string
    email?: string
    active: boolean
  }>
  /** Une connexion `agy login` est ouverte : le compte ajouté n'est pas encore revenu. */
  addPending: boolean
}

export function etatComptesAgyParDefaut(maintenant: string): EtatComptesAgy {
  return {
    version: VERSION_ETAT,
    actifId: COMPTE_AGY_PAR_DEFAUT,
    comptes: [{ id: COMPTE_AGY_PAR_DEFAUT, ajouteLe: maintenant }]
  }
}

/** Un id devient le nom d'une entrée du coffre : on n'en garde que de sûrs. */
const ID_DE_COMPTE = /^[a-z0-9][a-z0-9-]{0,40}$/

function texte(valeur: unknown): string | undefined {
  return typeof valeur === 'string' && valeur.trim() ? valeur.trim() : undefined
}

function niveauLu(valeur: unknown): NiveauAgy | undefined {
  return valeur === 'gratuit' || valeur === 'payant' ? valeur : undefined
}

/**
 * Relit l'état en réparant ce qui peut l'être, comme `parseState` des comptes Claude : un état
 * illisible retombe sur le seul compte par défaut, c'est-à-dire sur le comportement d'avant.
 */
export function lireEtatComptesAgy(brut: unknown, maintenant: string): EtatComptesAgy {
  if (!brut || typeof brut !== 'object') return etatComptesAgyParDefaut(maintenant)
  const candidat = brut as Record<string, unknown>
  if (candidat.version !== VERSION_ETAT || !Array.isArray(candidat.comptes)) {
    return etatComptesAgyParDefaut(maintenant)
  }
  const comptes: CompteAgy[] = []
  for (const entree of candidat.comptes as unknown[]) {
    if (!entree || typeof entree !== 'object') continue
    const champs = entree as Record<string, unknown>
    const id = champs.id
    if (typeof id !== 'string' || !ID_DE_COMPTE.test(id) || comptes.some((c) => c.id === id)) {
      continue
    }
    const email = texte(champs.email)
    const niveau = niveauLu(champs.niveau)
    comptes.push({
      id,
      ajouteLe: texte(champs.ajouteLe) ?? maintenant,
      ...(email ? { email } : {}),
      ...(niveau ? { niveau } : {})
    })
  }
  // Le compte par défaut ne se retire pas : c'est la session d'origine du poste.
  if (!comptes.some((compte) => compte.id === COMPTE_AGY_PAR_DEFAUT)) {
    comptes.unshift({ id: COMPTE_AGY_PAR_DEFAUT, ajouteLe: maintenant })
  }
  const connu = (id: unknown): id is string =>
    typeof id === 'string' && comptes.some((compte) => compte.id === id)
  const actifId = connu(candidat.actifId) ? candidat.actifId : COMPTE_AGY_PAR_DEFAUT
  const attente = candidat.ajoutEnAttente as Record<string, unknown> | undefined
  const depuis = texte(attente?.depuis)
  const precedentId = attente?.precedentId
  const ajoutEnAttente =
    depuis && !Number.isNaN(Date.parse(depuis)) && connu(precedentId)
      ? { depuis, precedentId }
      : undefined
  const entreeSession = CIBLES_SESSION_AGY.find((cible) => cible === candidat.entreeSession)
  return {
    version: VERSION_ETAT,
    actifId,
    comptes,
    ...(entreeSession ? { entreeSession } : {}),
    ...(ajoutEnAttente ? { ajoutEnAttente } : {})
  }
}

/** La dernière identité qu'agy a appliquée (`applyAuthResult: email=…` de `cli.log`). */
export function lireEmailDuJournalAgy(journal: string): string | undefined {
  let email: string | undefined
  for (const trouve of journal.matchAll(/applyAuthResult: email=([^\s,]+)/g)) email = trouve[1]
  return email?.includes('@') ? email : undefined
}

function memeEmail(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase()
}

export interface DependancesSondeAgy {
  bin?: () => string | undefined
  executer?: ExecuterCommande
  /** Le journal du dernier lancement d'agy et l'heure de sa dernière écriture (ms). */
  lireJournal?: () => Promise<{ texte: string; modifieLe: number } | undefined>
  maintenant?: () => number
}

async function journalAgyReel(): Promise<{ texte: string; modifieLe: number } | undefined> {
  // `cli.log` est le lien vers le journal du DERNIER lancement (`log/cli-<date>.log`).
  const chemin = join(homedir(), '.gemini', 'antigravity-cli', 'cli.log')
  try {
    const [texteLu, infos] = await Promise.all([readFile(chemin, 'utf8'), stat(chemin)])
    return { texte: texteLu, modifieLe: infos.mtimeMs }
  } catch {
    return undefined
  }
}

/**
 * Sonde l'identité de la session active : `agy models` (le niveau), puis l'email que ce même
 * lancement vient d'écrire dans son journal. Un journal plus ancien que la sonde n'est pas cru : il
 * peut porter le compte d'avant une bascule. Échec → `undefined`, jamais une exception.
 */
export async function sonderIdentiteAgy(
  deps: DependancesSondeAgy = {}
): Promise<IdentiteAgy | undefined> {
  const bin = (deps.bin ?? resolveAgyBin)()
  if (!bin) return undefined
  const maintenant = deps.maintenant ?? Date.now
  const debut = maintenant()
  let sortie: string
  try {
    sortie = (
      await (deps.executer ?? execFileHorsFil)(bin, ['models'], {
        timeout: 30_000,
        windowsHide: true
      })
    ).stdout
  } catch {
    return undefined
  }
  const niveau = niveauDuCompteAgy(sortie)
  const journal = await (deps.lireJournal ?? journalAgyReel)()
  // Deux secondes de marge : l'horodatage du fichier et l'horloge du processus n'ont pas la même finesse.
  const email =
    journal && journal.modifieLe >= debut - 2_000 ? lireEmailDuJournalAgy(journal.texte) : undefined
  if (!email && !niveau) return undefined
  return { ...(email ? { email } : {}), ...(niveau ? { niveau } : {}) }
}

export interface DependancesComptesAgy {
  coffre: CoffreAgy
  /** Les agy vivants : tant qu'il en reste un, la session peut être réécrite sous nos pieds. */
  processusAgy: () => Promise<ProcessusAgy[]>
  sonderIdentite: () => Promise<IdentiteAgy | undefined>
  /** Ouvre `agy login` dans le terminal de connexion existant. */
  lancerConnexion: () => void
  /** Recharge le catalogue des modèles : un compte payant ouvre Neon et Carbon. */
  rechargerCatalogue: () => Promise<unknown>
  lireFichier?: (chemin: string) => string
  /** Un échec se dit par une exception ou une promesse rejetée : il devient `persistError`. */
  ecrireFichier?: (chemin: string, donnees: string) => void | Promise<void>
  maintenant?: () => string
  /** Temps laissé à la connexion d'un compte ajouté avant de rendre la session d'avant. */
  delaiConnexionMs?: number
}

/** 15 minutes : choisir le compte dans le navigateur, valider, revenir. */
export const DELAI_CONNEXION_AGY_MS = 15 * 60_000

/** Une identité déjà lue reste bonne une minute : la liste se rouvre souvent, `agy models` coûte. */
const SONDE_RECENTE_MS = 60_000

async function ecrireHorsDuFil(chemin: string, donnees: string): Promise<void> {
  deposerFichier(chemin, donnees)
  if (!(await attendreFichier(chemin))) {
    throw new Error(`le disque a refusé ${chemin} (cause au journal : [ecriture-hors-fil])`)
  }
}

type Requises = Required<
  Pick<DependancesComptesAgy, 'lireFichier' | 'ecrireFichier' | 'maintenant' | 'delaiConnexionMs'>
>

export class ComptesAgy {
  private etat: EtatComptesAgy
  private readonly deps: DependancesComptesAgy & Requises
  /** File des gestes : deux clics rapprochés ne mêlent jamais leurs opérations sur le coffre. */
  private file: Promise<unknown> = Promise.resolve()
  private ecouteur: (() => void) | undefined
  private derniereSonde = 0

  /** Dernier échec d'écriture de l'état, ou null : un échec muet perdrait les comptes au redémarrage. */
  persistError: string | null = null

  constructor(
    private readonly cheminEtat: string,
    deps: DependancesComptesAgy
  ) {
    this.deps = {
      ...deps,
      lireFichier: deps.lireFichier ?? ((chemin) => readFileSync(chemin, 'utf8')),
      ecrireFichier: deps.ecrireFichier ?? ecrireHorsDuFil,
      maintenant: deps.maintenant ?? (() => new Date().toISOString()),
      delaiConnexionMs: deps.delaiConnexionMs ?? DELAI_CONNEXION_AGY_MS
    }
    this.etat = this.charger()
  }

  private charger(): EtatComptesAgy {
    try {
      return lireEtatComptesAgy(
        JSON.parse(this.deps.lireFichier(this.cheminEtat)),
        this.deps.maintenant()
      )
    } catch {
      return etatComptesAgyParDefaut(this.deps.maintenant())
    }
  }

  current(): EtatComptesAgy {
    return {
      ...this.etat,
      comptes: this.etat.comptes.map((compte) => ({ ...compte })),
      ...(this.etat.ajoutEnAttente ? { ajoutEnAttente: { ...this.etat.ajoutEnAttente } } : {})
    }
  }

  /** Les puces se nomment comme celles de Claude : même désambiguïsation, niveau compris. */
  charge(): ChargeComptesAgy {
    const decrits = describeAccounts(
      this.etat.comptes.map((compte) => ({
        id: compte.id,
        email: compte.email,
        subscriptionType: compte.niveau,
        addedAt: compte.ajouteLe
      })),
      this.etat.actifId
    )
    return {
      activeId: this.etat.actifId,
      accounts: decrits.map((compte) => ({
        id: compte.id,
        displayName: compte.displayName,
        tier: compte.tier,
        email: compte.email,
        active: compte.active
      })),
      addPending: Boolean(this.etat.ajoutEnAttente)
    }
  }

  /** Prévenu à chaque changement visible : compte actif, fiche ajoutée ou retirée, identité lue. */
  onChange(ecouteur: () => void): void {
    this.ecouteur = ecouteur
  }

  /** Se règle quand tous les gestes en file sont finis, suites de bascule comprises. */
  inactif(): Promise<void> {
    return this.file.then(() => undefined)
  }

  private signaler(): void {
    try {
      this.ecouteur?.()
    } catch (erreur) {
      console.error('[agy-comptes] signal de changement en échec :', erreur)
    }
  }

  private async persister(): Promise<void> {
    try {
      await this.deps.ecrireFichier(this.cheminEtat, JSON.stringify(this.etat, null, 2))
      this.persistError = null
    } catch (erreur) {
      this.persistError = erreur instanceof Error ? erreur.message : String(erreur)
      console.error(`[agy-comptes] état non écrit sur ${this.cheminEtat} :`, this.persistError)
    }
  }

  private exclusif<T>(travail: () => Promise<T>): Promise<T> {
    const suite = this.file.then(travail, travail)
    this.file = suite.catch(() => undefined)
    return suite
  }

  private compteActif(): CompteAgy {
    return (
      this.etat.comptes.find((compte) => compte.id === this.etat.actifId) ?? this.etat.comptes[0]
    )
  }

  private nomDe(id: string): string {
    return this.charge().accounts.find((compte) => compte.id === id)?.displayName ?? id
  }

  private async sonder(): Promise<IdentiteAgy | undefined> {
    try {
      const identite = await this.deps.sonderIdentite()
      this.derniereSonde = Date.parse(this.deps.maintenant()) || Date.now()
      return identite
    } catch {
      return undefined
    }
  }

  private noterIdentite(id: string, identite: IdentiteAgy | undefined): void {
    if (!identite) return
    this.etat = {
      ...this.etat,
      comptes: this.etat.comptes.map((compte) =>
        compte.id === id
          ? {
              ...compte,
              ...(identite.email ? { email: identite.email } : {}),
              ...(identite.niveau ? { niveau: identite.niveau } : {})
            }
          : compte
      )
    }
  }

  private creerCompte(identite: IdentiteAgy | undefined): CompteAgy {
    let rang = 2
    while (this.etat.comptes.some((compte) => compte.id === `compte-${rang}`)) rang += 1
    const compte: CompteAgy = {
      id: `compte-${rang}`,
      ajouteLe: this.deps.maintenant(),
      ...(identite?.email ? { email: identite.email } : {}),
      ...(identite?.niveau ? { niveau: identite.niveau } : {})
    }
    this.etat = { ...this.etat, comptes: [...this.etat.comptes, compte] }
    return compte
  }

  /**
   * Chaque tour agy lance son propre `agy acp`, qui rafraîchit la session et peut la réécrire :
   * changer l'entrée pendant ce temps mêlerait deux comptes. Aucun registre du principal ne connaît
   * tous les agy (la question à côté appelle agy sans le registre des fournisseurs, un relais
   * survit au redémarrage de l'app) : on lit donc les processus eux-mêmes.
   */
  private async refuserSiAgyTourne(geste: string): Promise<void> {
    let vivants: ProcessusAgy[]
    try {
      vivants = await this.deps.processusAgy()
    } catch (erreur) {
      const cause = erreur instanceof Error ? erreur.message : String(erreur)
      throw new Error(
        `${geste} refusé : impossible de vérifier qu'aucun Gemini (agy) ne tourne (${cause}).`
      )
    }
    if (vivants.length === 0) return
    const commandes = [...new Set(vivants.map((processus) => processus.commande))].join(', ')
    throw new Error(
      `${geste} refusé : Gemini (agy) travaille encore (${vivants.length} processus : ${commandes}). ` +
        `Réessaie quand le tour Gemini en cours est fini : agy réécrit sa session pendant un tour, ` +
        `changer de compte maintenant mélangerait les deux.`
    )
  }

  private async trouverSession(): Promise<CibleSessionAgy | undefined> {
    const entree = await this.deps.coffre.trouverSession()
    if (entree) this.etat = { ...this.etat, entreeSession: entree }
    return entree
  }

  /** Copie une session rangée là où agy la lira : l'entrée où il tenait la précédente. */
  private rendreSession(id: string): Promise<IssueCopie> {
    return this.deps.coffre.copier(
      cibleDuCompteAgy(id),
      this.etat.entreeSession ?? CIBLES_SESSION_AGY[0]
    )
  }

  /**
   * Range la session active dans l'entrée de SON compte, copie vérifiée. Rend l'id du compte rangé,
   * ou `undefined` s'il n'y a aucune session à ranger. Si agy est connecté alors que le coffre ne
   * montre aucune de ses entrées (nom changé par une version future), le geste est refusé : une
   * connexion ouverte là écraserait la seule session du compte actif.
   *
   * La session peut ne plus être celle du compte noté actif : « Se reconnecter » lance aussi
   * `agy login`, et l'utilisateur a pu y choisir un autre compte. Quand l'email lu diffère de celui
   * de la fiche active, la session va dans la fiche de SON email (créée au besoin) : l'écrire dans
   * l'entrée du compte noté effacerait la session de celui-ci.
   */
  private async ranger(): Promise<string | undefined> {
    const presente = await this.trouverSession()
    const identite = await this.sonder()
    if (!presente) {
      if (!identite?.email) return undefined
      throw new Error(
        `Gemini (agy) est connecté avec ${identite.email}, mais sa session est introuvable dans le ` +
          `coffre Windows : cette version d'agy la range sous un nom qu'Autowin ne connaît pas. Rien ` +
          `n'a été changé, pour ne pas perdre ce compte.`
      )
    }
    let compte = this.compteActif()
    if (identite?.email && compte.email && !memeEmail(identite.email, compte.email)) {
      compte =
        this.etat.comptes.find((fiche) => memeEmail(fiche.email, identite.email)) ??
        this.creerCompte(identite)
      this.etat = { ...this.etat, actifId: compte.id }
    }
    this.noterIdentite(compte.id, identite)
    // Relue après la sonde : `agy models` peut lui-même changer l'entrée de nom.
    const entree = (await this.trouverSession()) ?? presente
    const issue = await this.deps.coffre.copier(entree, cibleDuCompteAgy(compte.id))
    if (issue !== 'copie') {
      throw new Error('la session Gemini a disparu du coffre pendant sa sauvegarde')
    }
    return compte.id
  }

  /** Après un changement de compte : son niveau, puis le catalogue (Neon et Carbon d'un payant). */
  private suiteDuChangement(id: string): void {
    const suite = async (): Promise<void> => {
      const identite = await this.sonder()
      const compte = this.etat.comptes.find((fiche) => fiche.id === id)
      if (compte && identite?.email && compte.email && !memeEmail(identite.email, compte.email)) {
        console.warn(`[agy-comptes] la session rendue pour ${id} porte un autre email que sa fiche`)
      } else if (compte && identite) {
        this.noterIdentite(id, identite)
        await this.persister()
        this.signaler()
      }
      try {
        await this.deps.rechargerCatalogue()
      } catch (erreur) {
        console.error('[agy-comptes] catalogue Gemini non rechargé :', erreur)
      }
    }
    this.file = this.file.then(suite).catch((erreur) => {
      console.error('[agy-comptes] suite du changement de compte en échec :', erreur)
    })
  }

  /**
   * Conclut un ajout : la session revenue reçoit sa fiche (ou retrouve celle de son email) et devient
   * active. Sans session, et le délai passé, la connexion est abandonnée et la session d'avant est
   * rendue, sinon Gemini resterait déconnecté.
   */
  private async conclureAjout(
    jeton: string,
    abandonnerSiAbsente: boolean
  ): Promise<'revenu' | 'abandonne' | 'en-attente'> {
    const attente = this.etat.ajoutEnAttente
    if (!attente || attente.depuis !== jeton) return 'en-attente'
    const presente = await this.trouverSession()
    if (presente) {
      const identite = await this.sonder()
      const compte =
        (identite?.email &&
          this.etat.comptes.find((fiche) => memeEmail(fiche.email, identite.email))) ||
        this.creerCompte(identite)
      this.noterIdentite(compte.id, identite)
      const entree = (await this.trouverSession()) ?? presente
      const issue = await this.deps.coffre.copier(entree, cibleDuCompteAgy(compte.id))
      if (issue === 'copie') {
        this.etat = { ...this.etat, actifId: compte.id, ajoutEnAttente: undefined }
        await this.persister()
        this.signaler()
        this.suiteDuChangement(compte.id)
        return 'revenu'
      }
    }
    const expire =
      Date.parse(this.deps.maintenant()) - Date.parse(attente.depuis) >= this.deps.delaiConnexionMs
    if (!abandonnerSiAbsente && !expire) return 'en-attente'
    await this.rendreSession(attente.precedentId)
    this.etat = { ...this.etat, actifId: attente.precedentId, ajoutEnAttente: undefined }
    await this.persister()
    this.signaler()
    return 'abandonne'
  }

  /** Guette le retour de `agy login` hors de la file : l'attente dure des minutes. */
  private guetterRetour(jeton: string): void {
    void this.deps.coffre
      .attendreSession(this.deps.delaiConnexionMs)
      .catch(() => false)
      .then(() => this.exclusif(() => this.conclureAjout(jeton, true)))
      .catch((erreur) => {
        console.error('[agy-comptes] retour de connexion non traité :', erreur)
      })
  }

  /** La liste ; conclut un ajout revenu et lit l'identité du compte actif quand elle manque. */
  lister(): Promise<ChargeComptesAgy> {
    return this.exclusif(async () => {
      const attente = this.etat.ajoutEnAttente
      if (attente) {
        await this.conclureAjout(attente.depuis, false)
        return this.charge()
      }
      const actif = this.compteActif()
      const recente =
        (Date.parse(this.deps.maintenant()) || Date.now()) - this.derniereSonde < SONDE_RECENTE_MS
      if ((!actif.email || !actif.niveau) && !recente) {
        const identite = await this.sonder()
        // Un autre email que celui de la fiche n'est pas recopié ici : la prochaine bascule le range
        // dans la bonne fiche (`ranger`).
        if (identite && (!actif.email || memeEmail(identite.email, actif.email))) {
          this.noterIdentite(actif.id, identite)
          await this.persister()
        }
      }
      return this.charge()
    })
  }

  /**
   * Bascule sur un compte rangé : la session active est d'abord rangée (copie vérifiée), puis celle
   * du compte voulu est recopiée dans l'entrée qu'agy lit. Refusée tant qu'un agy tourne.
   */
  basculer(id: string): Promise<ChargeComptesAgy> {
    return this.exclusif(async () => {
      if (!this.etat.comptes.some((compte) => compte.id === id)) {
        throw new Error(`compte Gemini inconnu : ${id}`)
      }
      if (id === this.etat.actifId && !this.etat.ajoutEnAttente) return this.charge()
      await this.refuserSiAgyTourne('Changement de compte Gemini')
      // Un ajout en cours : sa session revenue reçoit d'abord sa fiche ; sinon il est abandonné, le
      // geste de l'utilisateur passe devant.
      const attente = this.etat.ajoutEnAttente
      if (attente && (await this.conclureAjout(attente.depuis, false)) === 'en-attente') {
        this.etat = { ...this.etat, ajoutEnAttente: undefined }
      }
      const range = await this.ranger()
      // Sans session rangée (ajout abandonné, session absente), même le compte déjà noté actif doit
      // être recopié : l'entrée qu'agy lit est vide.
      if (id !== this.etat.actifId || !range) {
        const issue = await this.rendreSession(id)
        if (issue === 'source-absente') {
          await this.persister()
          throw new Error(
            `La session rangée de ${this.nomDe(id)} est introuvable dans le coffre Windows : ` +
              `retire ce compte puis ajoute-le de nouveau. Le compte actif n'a pas changé.`
          )
        }
        this.etat = { ...this.etat, actifId: id }
      }
      await this.persister()
      this.signaler()
      this.suiteDuChangement(id)
      return this.charge()
    })
  }

  /**
   * Ajoute un compte : range la session active (copie vérifiée), retire l'entrée qu'agy lit, puis
   * ouvre `agy login`. Jamais `agy logout` : il peut révoquer la session qu'on vient de ranger.
   */
  ajouter(): Promise<ChargeComptesAgy> {
    return this.exclusif(async () => {
      const enCours = this.etat.ajoutEnAttente
      if (enCours) {
        const issue = await this.conclureAjout(enCours.depuis, false)
        // Revenu : c'est l'ajout attendu, pas un nouveau. En attente : la fenêtre de connexion a pu
        // être fermée, on la rouvre sans rien ranger de nouveau. Abandonné : un nouvel ajout part.
        if (issue === 'revenu') return this.charge()
        if (issue === 'en-attente') {
          this.deps.lancerConnexion()
          return this.charge()
        }
      }
      await this.refuserSiAgyTourne("Ajout d'un compte Gemini")
      const range = await this.ranger()
      const attente: AjoutAgyEnAttente = {
        depuis: this.deps.maintenant(),
        precedentId: this.etat.actifId
      }
      this.etat = { ...this.etat, ajoutEnAttente: attente }
      await this.persister()
      if (this.persistError) {
        this.etat = { ...this.etat, ajoutEnAttente: undefined }
        throw new Error(
          `Ajout refusé : l'état des comptes Gemini n'a pas pu être écrit (${this.persistError}). ` +
            `La session active n'a pas été touchée.`
        )
      }
      if (range) {
        try {
          // Toutes : une entrée oubliée d'une autre version passerait pour le compte ajouté.
          for (const cible of CIBLES_SESSION_AGY) await this.deps.coffre.supprimer(cible)
        } catch (erreur) {
          this.etat = { ...this.etat, ajoutEnAttente: undefined }
          await this.persister()
          throw erreur
        }
      }
      this.signaler()
      this.deps.lancerConnexion()
      this.guetterRetour(attente.depuis)
      return this.charge()
    })
  }

  /**
   * Retire un compte rangé : sa seule entrée `autowin-agy:<id>` est supprimée. Ni le compte actif
   * (sa session est celle qu'agy lit), ni le compte par défaut (la session d'origine du poste).
   */
  retirer(id: string): Promise<ChargeComptesAgy> {
    return this.exclusif(async () => {
      if (id === COMPTE_AGY_PAR_DEFAUT) {
        throw new Error('le compte Gemini par défaut ne peut pas être retiré')
      }
      if (!this.etat.comptes.some((compte) => compte.id === id)) return this.charge()
      if (id === this.etat.actifId) {
        throw new Error(
          `${this.nomDe(id)} est le compte Gemini actif : bascule d'abord sur un autre compte.`
        )
      }
      await this.deps.coffre.supprimer(cibleDuCompteAgy(id))
      this.etat = { ...this.etat, comptes: this.etat.comptes.filter((compte) => compte.id !== id) }
      await this.persister()
      this.signaler()
      return this.charge()
    })
  }
}

/** Le magasin réel : coffre Windows, processus vivants, sonde par `agy models`. */
export function creerComptesAgy(
  cheminEtat: string,
  branchements: Pick<DependancesComptesAgy, 'lancerConnexion' | 'rechargerCatalogue'>
): ComptesAgy {
  return new ComptesAgy(cheminEtat, {
    coffre: coffreAgyWindows(),
    processusAgy: () => processusAgyVivants(),
    sonderIdentite: () => sonderIdentiteAgy(),
    ...branchements
  })
}
