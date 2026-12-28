import {
  filDeLAppel,
  ProviderCallError,
  type AppelCoupe,
  type ExecutionEvidence,
  type FastModeDenied,
  type Message,
  type PromptEnvelope,
  type ProviderAdapter,
  type SendOptions,
  type SendResult,
  type StreamChunk,
  type Usage
} from './types'
import { resolveProviderTimeoutMs, withIdleDeadline } from './watchdog'
import { estLigneDAttente } from '../../shared/attente-du-tour'
import { estRefusDeConnexion } from '../../shared/refus-de-connexion'
import { estMurDeQuota, instantDeRetourAnnonce, modeleDeLaLimite } from '../../shared/reprise-quota'
import type { ExecutionSupervisor } from '../orchestration/execution-supervisor'
import type { CompteEnService } from '../../shared/compte-en-service'
import type { ModelQuotaWindow } from '../../shared/model-quotas'
import type { SuiviDeSession } from '../store/historique-cli-copie'
import {
  choisirCibles,
  etatDuCompteQuitte,
  phraseDeBascule,
  type Cible,
  type CompteMesure
} from './bascule-auto'
import { lireModeleClaude } from './claude-advisor'
import { cumulerUsage } from './claude-workflow'
import { attacherEvidenceALErreur, evidenceDeLErreur } from './evidence-portee-par-erreur'
import { masquerErreur, masquerSortie } from './sortie-masquee'
import { avecUneRelance, ModeleMuet } from '../attentes/relancer-modele'

type ResoudreCibleFast = (
  provider: string,
  opts: SendOptions
) => { model: string; fastMode: boolean } | undefined

/**
 * Plafond DUR de coordination : même si un adaptateur défaille (promesse jamais réglée, event `close`
 * qui ne tire pas après un kill de zombie), `send` REJETTE au bout de ce délai → l'orchestrateur ne
 * pend JAMAIS indéfiniment. Volontairement TRÈS large : c'est un ultime filet, pas le vrai plafond —
 * l'inactivité/le cap total des adaptateurs (watchdog de flux) tranchent bien avant sur un vrai figé.
 * Réglable via AUTOWIN_SUBAGENT_CEILING_MS.
 */
const COORDINATION_CEILING_MS = ((): number => {
  const raw = Number(process.env.AUTOWIN_SUBAGENT_CEILING_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 45 * 60_000
})()

/** Grâce bornée laissée à l'adaptateur pour se régler après l'abort de coordination. */
const COORDINATION_DRAIN_GRACE_MS = ((): number => {
  const raw = Number(process.env.AUTOWIN_SUBAGENT_DRAIN_GRACE_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 10_000
})()

/**
 * Reconnaît un quota d'abonnement ÉPUISÉ — et lui seul.
 *
 * Le discriminant est le VOCABULAIRE du refus, pas le code HTTP : un quota épuisé et un rate-limit
 * passager arrivent tous deux en 429, et les confondre coûte dans les deux sens. Ignorer le premier fait
 * tirer des centaines d'appels dans le vide (mesuré : 852 runs rouges) ; bloquer sur le second
 * transformerait une attente de 20 s en panne de provider pour tout le run.
 *
 * Deux sources acceptées : la signature structurée posée par un adaptateur, et le texte brut — pour
 * qu'un provider qui n'a pas (encore) de signature soit couvert quand même.
 *
 * Le VOCABULAIRE vient de `estMurDeQuota` (src/shared/reprise-quota.ts), source unique partagée avec
 * la liste des conversations. Une copie privée vivait ici jusqu'au 2026-09-11 : elle ignorait
 * « session limit » — le texte que Claude écrit VRAIMENT quand l'abonnement est épuisé — donc le
 * mur de quota ne se posait pas sur le refus le plus fréquent. Deux vocabulaires pour un même
 * mur, c'est un mur qui ne se voit qu'à moitié.
 */
function quotaWallReason(error: unknown): string | undefined {
  const signature = (error as { signature?: unknown } | null)?.signature
  const texte = error instanceof Error ? error.message : String(error ?? '')
  if (/retry after|try again in|rate limit exceeded/i.test(texte)) return undefined
  if (signature === 'usage-limit-reached') return texte
  return estMurDeQuota(texte) ? texte : undefined
}

/**
 * Un mur, c'est le refus ET l'heure à laquelle il expire — quand le fournisseur la donne.
 *
 * Jusqu'au 2026-09-16 on ne gardait que le refus, et le commentaire de `quotaWalls` assumait que
 * seul un redémarrage rouvrait la porte. Mesuré sur `causal-trace/conv-539.jsonl` : deux appels ont
 * été refusés à 15h31 (heure de Paris) sur un mur qui annonçait lui-même « resets 3:20pm » — soit
 * onze minutes après son propre retour. Le geste de levée reste délibéré et gratuit : on ne sonde
 * rien, on relit simplement ce que le refus avait déjà écrit.
 */
interface MurDeQuota {
  readonly fournisseur: string
  /** Le compte refusé ; le nom du fournisseur quand il n'en a qu'un. */
  readonly compte: string
  /** Le refus LITTÉRAL du provider, tel qu'il sera cité à l'utilisateur. */
  readonly raison: string
  /** Instant de retour annoncé par ce refus, ou rien quand il n'en annonce aucun. */
  readonly retourA?: number
  /** Instant du refus : une jauge mesurée AVANT lui ne prouve pas que le quota est revenu. */
  readonly poseA: number
}

/** Le refus d'un compte entier, ou d'un seul modèle (`limite` : son nom, tel que le refus l'écrit). */
interface Refus {
  readonly raison: string
  readonly limite?: string
}

/** Le dernier compte essayé pour un appel, et ce qu'il a répondu. */
interface EssaiRefuse {
  readonly cible: Cible
  readonly error: unknown
  readonly refus: Refus
  /** Refus lu après coup, dont l'heure de retour est déjà passée : le compte peut resservir. */
  readonly revenu?: boolean
}

/** « Opus 5 » et « Opus » nomment la même limite : celle qui ferme la famille entière. */
function familleDe(limite: string): string {
  return limite.split(' ')[0].toLowerCase()
}

/**
 * Lit le refus d'un compte ou d'un modèle. La limite d'un modèle n'est retenue que si elle vise celui de
 * l'appel : « hit your context limit » a la même forme, et changer de compte n'y ferait rien.
 */
export function lireRefus(error: unknown, modele: string | undefined): Refus | undefined {
  const raison = quotaWallReason(error)
  if (raison) return { raison }
  const texte = error instanceof Error ? error.message : String(error ?? '')
  const limite = modeleDeLaLimite(texte)
  if (!limite) return undefined
  const vise = modele
    ? modele.toLowerCase().includes(familleDe(limite))
    : lireModeleClaude(familleDe(limite)) !== undefined
  return vise ? { raison: texte, limite } : undefined
}

/**
 * La limite d'un modèle n'annonce pas d'heure de retour. Réessayer toutes les heures ramène l'appel au
 * modèle choisi sans attendre un redémarrage, et un nouveau refus ne coûte qu'un relais.
 */
const OUBLI_LIMITE_DE_MODELE_MS = 60 * 60_000

/** Pourquoi un compte de relais est quitté sans être vide. */
const CONNEXION_REFUSEE = 'connexion refusée'

/** Ce que le registre demande à l'app pour relayer un appel. Absent : il ne connaît qu'un compte. */
export interface RelaisDeComptes {
  /** Tous les comptes branchés et leur marge (`quota-des-comptes.ts`). Ne jette jamais. */
  relever: () => Promise<CompteMesure[]>
  /** Pose chez ce compte Claude la version la plus récente de la session que l'appel reprend. */
  amenerLaSession: (compte: string, opts: SendOptions) => Promise<SuiviDeSession>
}

/** Le compte qui a servi à la place de celui du fil. */
type CompteDeRelais = Pick<Cible, 'fournisseur' | 'compte'>

/** Un appel parti pour un fil : le compte qu'il voulait, et celui qui répond vraiment. */
interface AppelDuFil {
  readonly voulu: CompteDeRelais
  readonly servi: CompteDeRelais
}

const memeCompte = (a: CompteDeRelais, b: CompteDeRelais): boolean =>
  a.fournisseur === b.fournisseur && a.compte === b.compte

/** Ce que les comptes déjà essayés pour un appel ont coûté et produit : le suivant ne l'efface pas. */
export interface Acquis {
  usage?: Usage
  readonly preuves: ExecutionEvidence[]
}

function cumulDeLUsage(avant: Usage | undefined, suivant: Usage | undefined): Usage | undefined {
  return suivant ? cumulerUsage(avant, suivant) : avant
}

/** Retient ce qu'un essai refusé a coûté et produit, avant de passer au suivant. */
export function noterLEchec(acquis: Acquis, error: unknown): void {
  acquis.preuves.push(...(evidenceDeLErreur(error) ?? []))
  if (error instanceof ProviderCallError) acquis.usage = cumulDeLUsage(acquis.usage, error.usage)
}

/** Rend le résultat d'un appel avec ce que ses essais refusés ont coûté et produit. */
export function resultatAvecLAcquis(resultat: SendResult, acquis: Acquis): SendResult {
  if (!acquis.usage && !acquis.preuves.length) return resultat
  const preuves = [...acquis.preuves, ...(resultat.executionEvidence ?? [])]
  return {
    ...resultat,
    usage: cumulDeLUsage(acquis.usage, resultat.usage),
    ...(preuves.length ? { executionEvidence: preuves } : {})
  }
}

/** Rend l'erreur d'un appel avec ce que TOUS ses essais ont coûté et produit, pas seulement le dernier. */
export function avecLAcquis<E>(error: E, { usage, preuves }: Acquis): E {
  if (usage && error instanceof ProviderCallError) error.usage = usage
  attacherEvidenceALErreur(error, preuves)
  return error
}

export const cleDeCible = ({ fournisseur, compte, modele }: Cible): string =>
  JSON.stringify([fournisseur, compte, modele])

function jusquAuRetour(retourA: number | undefined): string {
  return retourA === undefined
    ? ''
    : ` jusqu'au ${new Date(retourA).toLocaleString('fr-FR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit'
      })}`
}

/** Où se choisit un autre compte : dans Réglages, sauf ceux de Claude, aux puces de la saisie. */
const CARTE_DES_REGLAGES: Record<string, string> = { codex: 'ChatGPT', agy: 'Gemini' }

function gestePourUnAutreCompte(fournisseur: string): string {
  const carte = CARTE_DES_REGLAGES[fournisseur]
  return carte
    ? `bascule sur un autre compte ${carte} dans Réglages, carte ${carte}`
    : 'choisis un autre compte avec les puces au-dessus de la saisie'
}

/**
 * LE COMPTE N'EST PLUS CONNECTÉ : le tour dit LEQUEL, comme pour un quota vide. Sans le nom, tous les
 * tours d'un fil échouaient en anglais sur un compte expiré pendant qu'un autre compte répondait.
 * Aucun mur n'est posé : une fois reconnecté, le compte repart au tour suivant.
 */
function messageCompteDeconnecte(
  providerId: string,
  nomDuCompte: string | undefined,
  refus: string
): string {
  const chatgpt = providerId === 'codex'
  const compte = nomDuCompte ? `du compte « ${nomDuCompte} »` : 'du compte en cours'
  const etat = /expired|time limit/i.test(refus) ? 'a expiré' : 'est refusée'
  const autre = chatgpt
    ? 'bascule sur un autre compte ChatGPT dans Réglages'
    : 'choisis un autre compte avec les puces au-dessus de la saisie'
  return (
    `La connexion ${compte} ${etat}. Le tour s'arrête sans changer de compte : ` +
    `reconnecte-le, ou ${autre}. Refus du fournisseur : ${refus.slice(0, 300)}`
  )
}

/**
 * Routeur d'adaptateurs. Le seul point par lequel l'app envoie un tour :
 * choisit l'adaptateur par id, INJECTE le bloc système (kit condensé) de façon
 * uniforme, délègue le streaming à l'adaptateur, et centralise la traçabilité.
 */
export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>()

  /**
   * Providers dont le quota est épuisé, avec le refus qu'ils ont écrit.
   *
   * AUCUNE SONDE AUTOMATIQUE, à dessein : re-tester périodiquement si le quota est revenu COÛTERAIT du
   * quota, pour une vérification que personne n'a demandée. Le mur tombe donc sur trois signaux déjà
   * payés : l'heure de retour que le refus annonce (`murEncoreDebout`), une jauge du compte qui mesure
   * du quota disponible (`leverMurSiQuotaMesure`), ou le redémarrage de l'app.
   *
   * D'où l'état en mémoire : ce n'est pas une limite subie, c'est le mécanisme de levée.
   */
  private readonly quotaWalls = new Map<string, MurDeQuota>()

  /** Les modèles à leur limite, par compte : le compte, lui, reste ouvert aux autres modèles. */
  private readonly limitesDeModele = new Map<string, CompteMesure & { oublieeA: number }>()

  /** Les fils dont le dernier appel est parti sur un autre compte que le leur, et ce compte. */
  private readonly relaisDesFils = new Map<string, AppelDuFil>()

  /** Les appels de chaque fil que leur compte sert en ce moment, du plus ancien au plus récent. */
  private readonly appelsEnCours = new Map<string, AppelDuFil[]>()

  private prevenirDuCompte: (fil: string) => void = () => undefined

  /**
   * LE MUR TOMBE TOUT SEUL À L'HEURE QU'IL A LUI-MÊME ANNONCÉE.
   *
   * Lecture unique du disjoncteur : elle rend le refus encore valable, et RETIRE au passage celui
   * dont l'heure de retour est dépassée. Aucun minuteur, aucune sonde — donc toujours aucun quota
   * dépensé pour vérifier : le retour se constate au moment où un appel se présente de toute façon.
   */
  private murEncoreDebout(cle: string, maintenant: number = Date.now()): string | undefined {
    const mur = this.quotaWalls.get(cle)
    if (!mur) return undefined
    if (mur.retourA !== undefined && maintenant >= mur.retourA) {
      this.quotaWalls.delete(cle)
      return undefined
    }
    return mur.raison
  }

  /**
   * LA JAUGE DU COMPTE A MESURÉ DU QUOTA : SON MUR TOMBE.
   *
   * Le mur ne tombait qu'à l'heure annoncée par le refus ou au redémarrage. Un quota remis à zéro
   * avant cette heure (constaté le 2026-11-26 : jauges pleines, tour refusé en 1 ms sans appeler
   * Claude) restait donc condamné jusqu'au 1er décembre. La barre de quota lit pourtant les en-têtes
   * d'un vrai appel fait avec la session de CE compte : relire cette mesure ne dépense rien de plus,
   * la règle « aucune sonde pour le mur » tient toujours.
   *
   * Seules les fenêtres du COMPTE ENTIER (sans `modelFamily`) comptent : le mur ne se pose que sur une
   * limite du compte (`estMurDeQuota` exclut les limites d'un modèle). Il en faut au moins une, et
   * toutes sous 100 % ; sinon la mesure ne prouve rien et le mur reste. Une sonde partie AVANT le
   * refus (`mesureLe` = son départ) arrive parfois après lui : elle décrit l'état d'avant, elle ne
   * lève rien. Rend `true` si le mur est tombé.
   */
  leverMurSiQuotaMesure(
    providerId: string,
    compte: string | undefined,
    fenetres: readonly ModelQuotaWindow[],
    mesureLe: number = Date.now()
  ): boolean {
    const cle = this.quotaWallKey(providerId, compte)
    const mur = this.quotaWalls.get(cle)
    if (!mur || mesureLe < mur.poseA) return false
    // Une consommation locale sans plafond connu annonce 0 % : ce n'est pas une mesure du quota.
    const duCompte = fenetres.filter((f) => f.modelFamily === undefined && f.limitKnown !== false)
    if (duCompte.length === 0 || duCompte.some((f) => f.usedPercent >= 100)) return false
    this.quotaWalls.delete(cle)
    return true
  }

  /**
   * TÉMOIN D'APPEL RÉUSSI (2026-10-28) : le main y branche la mise à jour du statut
   * d'authentification affiché (`ProviderStateStore.noterAppelReussi`). Le registre ne connaît pas
   * ce store — même partage des rôles que la rotation : il signale, il ne décide pas.
   */
  private temoinAppelReussi?: (providerId: string) => void

  quandAppelReussi(temoin: (providerId: string) => void): void {
    this.temoinAppelReussi = temoin
  }

  private resoudreCibleFast?: ResoudreCibleFast
  private signalerRefusFast?: (refus: FastModeDenied) => void

  /** Seule la règle injectée lit le choix et les droits courants. Sans elle, tout reste en Standard. */
  configurerFast(resoudre: ResoudreCibleFast, signaler: (refus: FastModeDenied) => void): void {
    this.resoudreCibleFast = resoudre
    this.signalerRefusFast = signaler
  }

  /** Un témoin en panne (disque plein…) ne doit jamais faire échouer le tour : il est DIT, pas avalé. */
  private signalerAppelReussi(providerId: string): void {
    try {
      this.temoinAppelReussi?.(providerId)
    } catch (error) {
      console.warn(
        `[registry] statut de ${providerId} non mis à jour après un appel réussi —`,
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  /** Bloc système par défaut (kit condensé SOUL) injecté sur CHAQUE tour. */
  constructor(
    private readonly systemBlock: string | undefined = undefined,
    private readonly executionSupervisor?: ExecutionSupervisor,
    /**
     * Compte actif d'un provider, quand il en a plusieurs (Claude multi-comptes). Sert à indexer le
     * mur de quota sur le COUPLE (provider, compte) : deux abonnements distincts ne partagent pas
     * leur quota, donc ne doivent pas partager leur mur. Absent → un seul compte, clé = le provider,
     * comportement d'avant strictement inchangé.
     */
    private readonly activeAccountOf?: (providerId: string) => string | undefined,
    /**
     * LE COMPTE DU FIL DE L'APPEL. Présent, il prime sur le compte actif : l'utilisateur l'a nommé pour
     * ce fil. S'il est vide, l'appel part sur un autre compte sans que ce choix change.
     */
    private readonly compteChoisiDuFil?: (
      providerId: string,
      fil: string | undefined
    ) => { id: string; nom: string } | undefined,
    /**
     * LE NOM D'UN COMPTE tel que l'utilisateur le voit (son adresse). Sans lui, un refus de quota
     * après un changement de compte ne disait pas QUEL compte était vide : le compte gmail tombait,
     * le tour repartait sur le compte pro, vide lui aussi, et seul le dernier refus s'affichait, lu
     * comme une erreur de compte. Absent : messages d'avant.
     */
    private readonly nomDuCompte?: (providerId: string, compte: string) => string | undefined,
    /** LES AUTRES COMPTES où relayer un appel. Absent : un compte vide arrête le tour. */
    private readonly relais?: RelaisDeComptes
  ) {}

  private nomDe(providerId: string, compte: string): string | undefined {
    try {
      return this.nomDuCompte?.(providerId, compte) || undefined
    } catch {
      return undefined // un store de comptes en panne ne doit jamais casser le message d'erreur
    }
  }

  /**
   * Clé du mur de quota. Le quota est une propriété de l'ABONNEMENT, pas du binaire : murer
   * « claude » entier quand un seul de deux comptes est épuisé annulerait la raison d'avoir payé le
   * second. On sépare donc par compte. Un fournisseur sans compte est son propre compte.
   */
  private quotaWallKey(providerId: string, account = this.activeAccountOf?.(providerId)): string {
    return account && account !== providerId ? `${providerId}\u0000${account}` : providerId
  }

  private murDe({
    fournisseur,
    compte
  }: Pick<Cible, 'fournisseur' | 'compte'>): MurDeQuota | undefined {
    const cle = this.quotaWallKey(fournisseur, compte)
    return this.murEncoreDebout(cle) === undefined ? undefined : this.quotaWalls.get(cle)
  }

  private retenirLeRefus(
    fournisseur: string,
    compte: string,
    { raison, limite }: Refus,
    poseA = Date.now()
  ): void {
    const retourA = instantDeRetourAnnonce(raison, new Date(poseA))
    if (!limite) {
      const mur = { fournisseur, compte, raison, poseA }
      this.quotaWalls.set(
        this.quotaWallKey(fournisseur, compte),
        retourA === undefined ? mur : { ...mur, retourA }
      )
      return
    }
    const modelFamily = familleDe(limite)
    const id = JSON.stringify([fournisseur, compte, modelFamily])
    this.limitesDeModele.set(id, {
      fournisseur,
      compte,
      fenetres: [{ id, label: limite, usedPercent: 100, remainingPercent: 0, modelFamily }],
      oublieeA: retourA ?? poseA + OUBLI_LIMITE_DE_MODELE_MS
    })
  }

  /** Le refus d'un appel fini sans l'app, imputé au compte qui l'a reçu et non à celui du fil. */
  private relireLAppelCoupe(
    { fournisseur, compte, modele, erreur, finiA }: AppelCoupe,
    depart: Cible,
    fil: string | undefined
  ): EssaiRefuse {
    masquerErreur(erreur)
    const duDepart = fournisseur === depart.fournisseur
    const appele =
      compte ??
      (duDepart ? depart.compte : undefined) ??
      this.compteChoisiDuFil?.(fournisseur, fil)?.id ??
      this.activeAccountOf?.(fournisseur) ??
      fournisseur
    const cible: Cible = {
      fournisseur,
      compte: appele,
      nom: duDepart && appele === depart.compte ? depart.nom : this.nomDe(fournisseur, appele),
      modele: compte === undefined && duDepart ? depart.modele : modele,
      raison: 'Appel fini sans l’app'
    }
    const refus = lireRefus(erreur, cible.modele)
    // Seul un refus déjà reconnu arrive ici ; toute autre fin garde son propre chemin.
    if (!refus) throw erreur
    // L'app a pu rester fermée des heures : « resets 2:50pm » lu le lendemain condamnerait un compte revenu.
    const retourA =
      instantDeRetourAnnonce(refus.raison, new Date(finiA)) ??
      (refus.limite ? finiA + OUBLI_LIMITE_DE_MODELE_MS : undefined)
    const revenu = retourA !== undefined && Date.now() >= retourA
    if (!revenu) this.retenirLeRefus(fournisseur, appele, refus, finiA)
    return { cible, error: erreur, refus, revenu }
  }

  /** Les refus déjà reçus, dans la forme des mesures : `choisirCibles` les écarte comme un compte plein. */
  private refusConnus(): CompteMesure[] {
    for (const [id, { oublieeA }] of this.limitesDeModele) {
      if (Date.now() >= oublieeA) this.limitesDeModele.delete(id)
    }
    const murs = [...this.quotaWalls.values()]
      .filter((mur) => this.murDe(mur))
      .map(({ fournisseur, compte, retourA }) => ({
        fournisseur,
        compte,
        murJusqua: retourA ?? ('inconnu' as const)
      }))
    return [...murs, ...this.limitesDeModele.values()]
  }

  /** Tous les comptes branchés et leur marge. Une mesure plus récente qu'un mur le lève. */
  private async comptesReleves(): Promise<readonly CompteMesure[]> {
    const comptes = (await this.relais?.relever()) ?? []
    for (const { fournisseur, compte, fenetres, mesureLe } of comptes) {
      if (fenetres) this.leverMurSiQuotaMesure(fournisseur, compte, fenetres, mesureLe)
    }
    return comptes
  }

  /** Les comptes où cet appel pourrait partir. */
  private async comptesPossibles(depart: Cible): Promise<readonly CompteMesure[]> {
    return (await this.comptesReleves()).filter(
      // agy n'a qu'une session pour tout le poste : seul son compte actif peut servir, et à lui seul.
      ({ fournisseur, compte }) =>
        fournisseur !== 'agy' || (depart.fournisseur === 'agy' && compte === depart.compte)
    )
  }

  /**
   * Ce que la fenêtre de quota montre : les mêmes comptes et les mêmes refus que ceux qui décident d'un
   * relais. Une autre lecture pourrait dire « libre » d'un compte que le prochain appel écartera.
   */
  async etatDesComptes(fil?: string): Promise<{
    comptes: readonly CompteMesure[]
    refus: readonly CompteMesure[]
    relais?: CompteDeRelais
  }> {
    const comptes = await this.comptesReleves()
    return {
      comptes,
      refus: this.refusConnus(),
      relais: fil ? this.relaisDesFils.get(fil)?.servi : undefined
    }
  }

  /**
   * Un appel au compte imposé rejoue un relais déjà noté ici : il ne l'efface pas. Sans cela, la suite
   * partie sur ChatGPT passerait pour un appel ordinaire, son compte imposé étant son propre départ.
   */
  private noterLeRelais(opts: SendOptions, depart: Cible, cible: Cible): void {
    const fil = filDeLAppel(opts)
    if (!fil) return
    if (!memeCompte(cible, depart)) {
      this.relaisDesFils.set(fil, this.appelDuFil(opts, depart, cible))
    } else if (!opts.compteImpose) this.relaisDesFils.delete(fil)
  }

  /** Le compte imposé d'un relais rejoué est son propre départ : le compte voulu est celui d'avant. */
  private appelDuFil(opts: SendOptions, depart: Cible, servi: Cible): AppelDuFil {
    const fil = opts.compteImpose ? filDeLAppel(opts) : undefined
    const rejoue = fil ? this.relaisDesFils.get(fil) : undefined
    const { fournisseur, compte } = rejoue?.voulu ?? depart
    return {
      voulu: { fournisseur, compte },
      servi: { fournisseur: servi.fournisseur, compte: servi.compte }
    }
  }

  /** Inscrit l'appel qui part, et rend ce qui le retire. */
  private suivreLAppel(opts: SendOptions, depart: Cible, cible: Cible): () => void {
    const fil = filDeLAppel(opts)
    if (!fil) return () => undefined
    const appel = this.appelDuFil(opts, depart, cible)
    this.appelsEnCours.set(fil, [...(this.appelsEnCours.get(fil) ?? []), appel])
    this.prevenirDuCompte(fil)
    return () => {
      const restants = (this.appelsEnCours.get(fil) ?? []).filter((autre) => autre !== appel)
      if (restants.length) this.appelsEnCours.set(fil, restants)
      else this.appelsEnCours.delete(fil)
      this.prevenirDuCompte(fil)
    }
  }

  /** Qui prévenir quand un appel d'un fil part ou finit. Un témoin en panne ne casse pas le tour. */
  surCompteEnService(prevenir: (fil: string) => void): void {
    this.prevenirDuCompte = (fil) => {
      try {
        prevenir(fil)
      } catch (error) {
        console.warn('[compte] non transmis —', error instanceof Error ? error.message : error)
      }
    }
  }

  /**
   * LE COMPTE DONT LES TOKENS DU FIL PARTENT, sans rien mesurer ni appeler.
   *
   * Pendant un appel, c'est celui qui répond : il garde la main même si le choix change entre-temps. Au
   * repos, c'est celui du prochain appel, ou le relais du dernier tant que le choix n'a pas bougé. Les
   * appels du même fil chez un autre fournisseur (sous-agents, juge) ne disent rien du sien.
   */
  compteEnService(fournisseur: string, fil?: string): CompteEnService | undefined {
    const voulu = {
      fournisseur,
      compte:
        this.compteChoisiDuFil?.(fournisseur, fil)?.id ??
        this.activeAccountOf?.(fournisseur) ??
        fournisseur
    }
    const enCours = fil ? this.appelsEnCours.get(fil) : undefined
    const relais = fil ? this.relaisDesFils.get(fil) : undefined
    const appel =
      enCours?.filter((autre) => autre.voulu.fournisseur === fournisseur).at(-1) ??
      (relais && memeCompte(relais.voulu, voulu) ? relais : { voulu, servi: voulu })
    // Un fournisseur sans compte est son propre compte : son nom est déjà celui du fournisseur.
    const { fournisseur: servant, compte } = appel.servi
    const nom = compte === servant ? undefined : this.nomDe(servant, compte)
    if (!nom) return undefined
    const remplace = memeCompte(appel.voulu, appel.servi)
      ? undefined
      : this.nomDe(appel.voulu.fournisseur, appel.voulu.compte)
    return { ...appel.servi, nom, ...(remplace ? { remplace } : {}) }
  }

  /**
   * Où part l'appel : la première cible ni vide ni déjà refusée. Le seuil préventif évite une coupure en
   * plein tour ; quand plus rien n'est dessous, les derniers pour cent d'un compte valent mieux qu'un arrêt.
   */
  private prochaineCible(
    depart: Cible,
    comptes: readonly CompteMesure[],
    refusees: ReadonlySet<string>
  ): Cible | undefined {
    const demande = {
      fournisseur: depart.fournisseur,
      modele: depart.modele,
      compteChoisi: depart.compte,
      comptes: [...comptes, ...this.refusConnus()],
      maintenant: Date.now()
    }
    const libre = (cible: Cible): boolean =>
      !refusees.has(cleDeCible(cible)) &&
      !refusees.has(this.quotaWallKey(cible.fournisseur, cible.compte)) &&
      !this.murDe(cible)
    return (
      choisirCibles(demande).find(libre) ?? choisirCibles({ ...demande, seuil: 100 }).find(libre)
    )
  }

  /**
   * COMBIEN DE COMPTES RÉPONDRAIENT MAINTENANT, sans rien lancer : ce qui a été suspendu faute de compte
   * n'a plus à l'être dès qu'un seul l'est. Claude et ChatGPT seulement, les autres ne relaient jamais.
   */
  async comptesLibres(): Promise<number> {
    const comptes = await this.comptesReleves()
    return choisirCibles({
      fournisseur: 'claude',
      // Aucun compte de départ : `choisirCibles` garde toujours le sien, même vide.
      compteChoisi: '',
      comptes: [...comptes, ...this.refusConnus()],
      maintenant: Date.now(),
      seuil: 100
    }).filter(({ fournisseur, compte }) =>
      comptes.some((c) => c.fournisseur === fournisseur && c.compte === compte)
    ).length
  }

  /** Une bascule se DIT toujours, au journal et à l'appelant. Un témoin en panne ne casse pas le tour. */
  private annoncer(
    de: Cible,
    vers: Cible,
    raison: string,
    onBascule: SendOptions['onBascule']
  ): void {
    const phrase = phraseDeBascule(de, vers, raison)
    console.info('[bascule]', phrase)
    try {
      onBascule?.({ de, vers, raison, phrase })
    } catch (error) {
      console.warn('[bascule] non transmise —', error instanceof Error ? error.message : error)
    }
  }

  /** « Le compte « X » », tel que l'utilisateur le reconnaît. */
  private sujet({ fournisseur, compte, nom }: Cible, choisiPourLeFil = false): string {
    if (compte === fournisseur) return `Le fournisseur ${fournisseur}`
    if (!nom) return `Le compte ${CARTE_DES_REGLAGES[fournisseur] ?? 'Claude'} en cours`
    return `Le compte « ${nom} »${choisiPourLeFil ? ' choisi pour ce fil' : ''}`
  }

  /**
   * L'erreur qui confie le relais à l'appelant. Une `ProviderCallError` reçue reste le même objet : sa
   * classe et son coût ne changent pas. Le refus y reste cité, pour un appelant qui ne rejouerait pas.
   */
  private erreurDeRelais(
    depart: Cible,
    vers: Cible,
    dernier: EssaiRefuse | undefined
  ): ProviderCallError {
    const vide = dernier?.cible ?? depart
    const refus = dernier?.refus.raison ?? this.murDe(depart)?.raison
    const etat = dernier?.revenu
      ? 'avait son quota épuisé'
      : dernier?.refus.limite
        ? `est à la limite du modèle ${dernier.refus.limite}`
        : refus
          ? `a son quota épuisé${jusquAuRetour(instantDeRetourAnnonce(refus))}`
          : `est ${etatDuCompteQuitte(vers.raison)} (${vers.raison})`
    const message =
      `${this.sujet(vide)} ${etat}. La suite peut partir sur « ${vers.nom ?? vers.compte} ».` +
      (refus ? ` Refus du fournisseur : ${refus.slice(0, 300)}` : '')
    if (dernier?.error instanceof ProviderCallError) {
      dernier.error.message = message
      dernier.error.basculeVers = vers
      return dernier.error
    }
    const erreur = new ProviderCallError(message, { retryable: false })
    erreur.cause = dernier?.error
    erreur.basculeVers = vers
    return erreur
  }

  /** Ce compte est-il vide, et jusqu'à quand : son refus, sinon sa seule jauge. */
  private videJusqua(
    compte: CompteMesure
  ): { mur?: MurDeQuota; jauge?: string; retourA?: number } | undefined {
    const mur = this.murDe(compte)
    if (mur) return { mur, retourA: mur.retourA }
    const pleine = compte.fenetres?.find((f) => !f.modelFamily && f.usedPercent >= 100)
    if (!pleine) return undefined
    return {
      jauge: pleine.label,
      retourA: (pleine.resetsAt && Date.parse(pleine.resetsAt)) || undefined
    }
  }

  /**
   * PLUS AUCUN COMPTE POSSIBLE : le tour s'arrête et dit jusqu'à quand chacun est vide, celui de l'appel
   * d'abord. Le refus cité est celui du compte qui revient le PREMIER : la reprise automatique y relit
   * l'heure (`instantDeRetourAnnonce`), et le tri des fils coupés y reconnaît le quota (`estMurDeQuota`).
   * Un compte plein selon sa seule jauge n'a rien refusé : son heure se cite dans la même forme, sinon la
   * reprise attendrait un compte qui revient des jours après lui.
   */
  private messageToutEstVide(
    depart: Cible,
    choisiPourLeFil: boolean,
    comptes: readonly CompteMesure[],
    refusDuDepart: string | undefined,
    dernierRefus: string
  ): string {
    const murDuDepart = this.murDe(depart)
    const retourDuDepart = murDuDepart ? murDuDepart.retourA : instantDeRetourAnnonce(refusDuDepart)
    const refus = (raison: string): string => `Refus du fournisseur : ${raison.slice(0, 300)}`
    let premier = refusDuDepart
      ? { cite: refus(refusDuDepart), retourA: retourDuDepart }
      : undefined
    const vides = [
      this.sujet(depart, choisiPourLeFil) +
        (refusDuDepart
          ? ` a son quota épuisé${jusquAuRetour(retourDuDepart)}`
          : depart.raison === CONNEXION_REFUSEE
            ? ' n’est plus connecté'
            : ' est à la limite du modèle demandé')
    ]
    for (const compte of comptes) {
      if (compte.fournisseur === depart.fournisseur && compte.compte === depart.compte) continue
      const vide = this.videJusqua(compte)
      if (!vide) continue
      const { mur, jauge, retourA } = vide
      const nom = compte.nom ?? compte.compte
      vides.push(`« ${nom} » est vide${jusquAuRetour(retourA)}`)
      const plusTot = retourA !== undefined && retourA < (premier?.retourA ?? Infinity)
      if (mur && (!premier || plusTot)) {
        premier = { cite: refus(mur.raison), retourA }
      } else if (jauge && plusTot) {
        const minutes = Math.max(1, Math.ceil((retourA - Date.now()) / 60_000))
        premier = {
          cite: `Jauge de « ${nom} » : usage limit (${jauge}) · resets in ${minutes}m`,
          retourA
        }
      }
    }
    return (
      `Tous les comptes possibles sont vides. ${vides.join(' ; ')}. ` +
      `Le tour s'arrête : pour continuer avant, branche un compte de plus ou ` +
      `${gestePourUnAutreCompte(depart.fournisseur)}. ` +
      (premier?.cite ?? refus(dernierRefus))
    )
  }

  /** L'erreur d'un tour sans aucun compte possible : celle du dernier refus, au message près. */
  private arretFauteDeCompte(
    depart: Cible,
    choisiPourLeFil: boolean,
    comptes: readonly CompteMesure[],
    refuses: readonly EssaiRefuse[]
  ): unknown {
    const mur = this.murDe(depart)
    const sansCompte = depart.compte === depart.fournisseur
    const dernier = refuses.at(-1)
    // Une jauge lue juste après le refus peut déjà avoir levé le mur : le refus de CET appel fait foi.
    const refusDuDepart =
      mur?.raison ??
      refuses.find(({ cible, refus }) => cible.compte === depart.compte && !refus.limite)?.refus
        .raison
    if (dernier) {
      // Seul un modèle est à sa limite : l'interface lit dans le refus lequel changer. Dès qu'un autre
      // compte annonce son retour, c'est cette heure qui compte : le fil y repart seul.
      const modeleSeul =
        dernier.refus.limite !== undefined &&
        !refusDuDepart &&
        !comptes.some((compte) => this.videJusqua(compte)?.retourA)
      if (dernier.error instanceof Error && !modeleSeul && !sansCompte) {
        dernier.error.message = this.messageToutEstVide(
          depart,
          choisiPourLeFil,
          comptes,
          refusDuDepart,
          dernier.refus.raison
        )
      }
      return dernier.error
    }
    const refus = refusDuDepart ?? ''
    if (!sansCompte) {
      return new Error(
        this.messageToutEstVide(depart, choisiPourLeFil, comptes, refusDuDepart, refus)
      )
    }
    return new Error(
      `Provider ${depart.fournisseur} écarté : quota épuisé, et tous les comptes possibles sont vides. ` +
        (mur?.retourA === undefined
          ? `Relancer l'app remet le compteur à zéro. `
          : `La porte se rouvre d'elle-même à ${new Date(mur.retourA).toLocaleTimeString('fr-FR', {
              hour: '2-digit',
              minute: '2-digit'
            })}. `) +
        `Refus du provider : ${refus.slice(0, 300)}`
    )
  }

  register(adapter: ProviderAdapter): this {
    this.adapters.set(adapter.id, adapter)
    return this
  }

  ids(): string[] {
    return [...this.adapters.keys()]
  }

  get(id: string): ProviderAdapter {
    const a = this.adapters.get(id)
    if (!a) throw new Error(`Provider inconnu: ${id} (connus: ${this.ids().join(', ') || 'aucun'})`)
    return a
  }

  /**
   * Cet adaptateur reprend-il VRAIMENT une session ? Un provider inconnu répond non : élider un
   * historique sur une capacité qu'on n'a pas pu vérifier est précisément le défaut à empêcher.
   */
  honoursSessionResume(id: string): boolean {
    return this.adapters.get(id)?.honoursSessionResume === true
  }

  private resolve(id: string, opts: SendOptions): { id: string; opts: SendOptions } {
    const requested = this.get(id)
    // Un appel (notamment « Tester ») peut imposer Standard. Il ne peut jamais imposer Fast.
    const { fastMode, ...standard } = opts
    if (id.startsWith('fabric:') && opts.execution) {
      throw new Error(
        'Une ressource Fabric local-tools ne peut pas recevoir une exécution distante'
      )
    }
    if (opts.execution && requested.supportsExecution !== true) {
      // Une délégation perd la cible initiale. Même si les deux fournisseurs ont la préférence,
      // rien ne prouve quel modèle l'exécuteur choisira par défaut.
      const localExecutor = [...this.adapters.values()].find((a) => a.supportsExecution === true)
      if (localExecutor) {
        return {
          id: localExecutor.id,
          opts: {
            ...standard,
            model: undefined,
            reasoningEffort: undefined,
            compteImpose: undefined
          }
        }
      }
      return { id, opts: standard }
    }
    const cible = standard.model ? this.resoudreCibleFast?.(id, standard) : undefined
    // L'adaptateur revérifie le droit sur l'identifiant exact. Résoudre le même alias aussi
    // en Standard pour que changer de vitesse ne change jamais le modèle de l'appel.
    if (cible) standard.model = cible.model
    if (fastMode === false || cible?.fastMode !== true) {
      return { id, opts: standard }
    }
    return {
      id,
      opts: {
        ...standard,
        fastMode: true,
        onFastModeDenied: (refus) => {
          this.signalerRefusFast?.(refus)
          standard.onFastModeDenied?.(refus)
        }
      }
    }
  }

  describePrompt(
    id: string,
    messages: Message[],
    opts: SendOptions = {},
    model?: string
  ): PromptEnvelope {
    const route = this.resolve(id, { ...opts, model: opts.model ?? model })
    const adapter = this.get(route.id)
    const resolved = { ...route.opts, system: route.opts.system ?? this.systemBlock }
    return (
      adapter.describePrompt?.(messages, resolved, resolved.model) ?? {
        provider: route.id,
        model: resolved.model,
        transport: 'ProviderAdapter.send',
        system: resolved.system,
        systemBlocks: resolved.systemBlocks,
        contextBlocks: resolved.contextBlocks,
        messages,
        options: {
          resumed: Boolean(resolved.resumeSessionId),
          fastModeRequested: resolved.fastMode === true
        },
        limitation:
          'Capture exacte à la frontière Autowin OS ; ajouts internes du provider non observables.'
      }
    )
  }

  /**
   * Envoie un tour via le provider `id`. Le bloc système du registre est injecté
   * sauf si `opts.system` le surcharge explicitement. Streame les chunks au
   * callback `onChunk` et retourne le résultat final consolidé.
   */
  async send(
    id: string,
    messages: Message[],
    opts: SendOptions = {},
    onChunk?: (c: StreamChunk) => void
  ): Promise<SendResult> {
    return this.sendSurLeCompteDuTour(id, messages, opts, onChunk)
  }

  /**
   * UN COMPTE VIDE NE COUPE PLUS L'APPEL. Il part sur le compte choisi (celui du fil, sinon l'actif) ; si
   * ce compte est vide, ou presque, il part sur le suivant (`bascule-auto.ts` en donne l'ordre). Le
   * relais ne vaut que pour CET appel : ni le compte du fil ni le compte actif ne bougent, donc l'appel
   * suivant revient au compte choisi dès qu'il a du quota.
   *
   * Le registre joue lui-même tout relais invisible : même fournisseur, aucun texte affiché, session
   * suivie. Les autres partent chez l'appelant (`ProviderCallError.basculeVers`).
   */
  private async sendSurLeCompteDuTour(
    id: string,
    messages: Message[],
    opts: SendOptions = {},
    onChunk?: (c: StreamChunk) => void
  ): Promise<SendResult> {
    const { appelCoupe } = opts
    // Muet avant un redémarrage : le compte n'est pas vide, la même session y reprend.
    let dejaMuet =
      appelCoupe?.erreur instanceof ModeleMuet
        ? { erreur: appelCoupe.erreur, affiche: appelCoupe.affiche ?? '' }
        : undefined
    if (appelCoupe && dejaMuet) {
      const { compte: servi, modele, fournisseur } = appelCoupe
      opts = {
        ...opts,
        model: modele ?? opts.model,
        // Sans compte branché, l'appel est noté au nom du fournisseur : ce n'est pas un compte.
        ...(servi && servi !== fournisseur ? { compteImpose: servi } : {})
      }
    }
    const route = this.resolve(id, opts)
    // L'appelant a construit ses callbacks avant que le registre ne choisisse un fallback local.
    // Publier la route AVANT tout spawn garantit que pid/journal portent l'exécuteur causal réel.
    route.opts.execution?.onExecutorResolved?.(route.id)
    if (route.opts.execution && this.get(route.id).supportsExecution !== true) {
      throw new Error(`Provider ${route.id} sans exécuteur local outillé`)
    }
    const { compteImpose } = route.opts
    const choisi = compteImpose
      ? undefined
      : this.compteChoisiDuFil?.(route.id, filDeLAppel(route.opts))
    // Figer le compte au départ : une bascule faite à la main pendant l'attente ne doit pas déplacer
    // le mur vers un autre compte que celui qui a été réellement appelé.
    const compte = compteImpose ?? choisi?.id ?? this.activeAccountOf?.(route.id)
    const depart: Cible = {
      fournisseur: route.id,
      compte: compte ?? route.id,
      nom: choisi?.nom ?? (compte ? this.nomDe(route.id, compte) : undefined),
      modele: route.opts.model,
      raison: 'Compte choisi'
    }
    const suivreLaSession =
      route.opts.resumeSessionId && route.id === 'claude' ? this.relais : undefined

    const refusees = opts.ciblesRefusees ?? new Set<string>()
    const acquis: Acquis = { preuves: [] }
    let quittee = depart
    const refuses: EssaiRefuse[] = []
    let motif: string | undefined
    let deconnecteAuDepart: Error | undefined
    let texteTransmis = false
    const noterLeRefus = (essai: EssaiRefuse): void => {
      const { cible, error, refus } = essai
      const cle = cleDeCible(cible)
      refuses.push(essai)
      if (essai.revenu) return
      motif = refus.limite ? `limite ${refus.limite}` : 'quota épuisé'
      if (refus.limite && !depart.modele && cible.fournisseur === depart.fournisseur) {
        // Un appel sans modèle demandé vient d'en nommer un : c'est lui dont on cherche le voisin.
        depart.modele =
          (error instanceof ProviderCallError && error.resolvedModel) || familleDe(refus.limite)
        refusees.add(cleDeCible(depart))
      }
      // La limite d'un modèle laisse au compte ses autres modèles ; les autres refus le ferment en entier.
      refusees.add(refus.limite ? cle : this.quotaWallKey(cible.fournisseur, cible.compte))
    }
    if (opts.appelCoupe && !dejaMuet) {
      noterLEchec(acquis, opts.appelCoupe.erreur)
      const essai = this.relireLAppelCoupe(opts.appelCoupe, depart, filDeLAppel(route.opts))
      noterLeRefus(essai)
      quittee = essai.cible
      // Son texte est au fil et sa session chez le compte vide : seul l'appelant peut reprendre la suite.
      texteTransmis = true
    }
    const transmettre =
      onChunk &&
      ((morceau: StreamChunk): void => {
        if (morceau.delta || morceau.apercu) texteTransmis = true
        onChunk(morceau)
      })

    for (;;) {
      // DISJONCTEUR DE QUOTA, avant même la réservation : un compte connu vide n'est jamais appelé. Son
      // quota revient des JOURS plus tard, jamais par une relance (852 runs rouges le 2026-08-06, 70 %
      // des échecs réels, dont 285 après le correctif qui nommait la cause sans fermer la porte).
      // Sans compte, la marge du fournisseur n'est pas mesurée : on ne relève qu'une fois refusé.
      const aRelever = compte !== undefined || refuses.length > 0 || this.murDe(depart)
      const comptes = this.relais && aRelever ? await this.comptesPossibles(depart) : []
      let cible = this.prochaineCible(depart, comptes, refusees)
      if (!cible) {
        if (deconnecteAuDepart && !refuses.length) throw avecLAcquis(deconnecteAuDepart, acquis)
        throw avecLAcquis(
          this.arretFauteDeCompte(depart, choisi !== undefined, comptes, refuses),
          acquis
        )
      }
      // Seul l'appelant sait effacer un texte affiché, ou renvoyer le fil entier à un autre fournisseur.
      let confie = texteTransmis || cible.fournisseur !== depart.fournisseur
      if (!confie && suivreLaSession) {
        confie = !(await this.sessionPrete(suivreLaSession, depart, cible, route.opts))
      }
      // Le compte choisi répond encore et cet appelant ne sait pas rejouer : il le garde jusqu'au refus.
      if (confie && !opts.onBascule && !refuses.length && !this.murDe(depart)) {
        cible = depart
        confie = false
        if (suivreLaSession) await this.sessionPrete(suivreLaSession, depart, cible, route.opts)
      }
      if (cleDeCible(cible) !== cleDeCible(quittee)) {
        this.annoncer(quittee, cible, motif ?? cible.raison, opts.onBascule)
      }
      // Confié à un appelant qui ne rejoue pas, le relais n'aura pas lieu : rien à noter.
      if (!confie || opts.onBascule) this.noterLeRelais(route.opts, depart, cible)
      if (confie) throw avecLAcquis(this.erreurDeRelais(depart, cible, refuses.at(-1)), acquis)

      quittee = cible
      const finDeLAppel = this.suivreLAppel(route.opts, depart, cible)
      try {
        const routeDeLaCible =
          cleDeCible(cible) === cleDeCible(depart)
            ? route
            : // Un relais refait sa route : le droit Fast dépend du compte et du modèle.
              this.resolve(route.id, {
                ...opts,
                model: cible.modele,
                // Un effort choisi pour un modèle précis ne vaut rien sur le modèle par défaut.
                reasoningEffort: cible.modele ? route.opts.reasoningEffort : undefined,
                compteImpose: cible.compte === depart.compte ? compteImpose : cible.compte
              })
        const resultat = await avecUneRelance({
          envoyer: (aEnvoyer, optsDeLEssai, recevoir) =>
            this.envoyer(
              { id: routeDeLaCible.id, opts: optsDeLEssai },
              aEnvoyer,
              cible.compte,
              recevoir
            ),
          messages,
          opts: routeDeLaCible.opts,
          onChunk: transmettre,
          dejaMuet,
          avantLaRelance: (premier) => {
            noterLEchec(acquis, premier)
            // Du travail est fait : un autre compte ne repart plus en silence de la demande.
            texteTransmis = true
          },
          aSaPropreSuite: (erreur) => lireRefus(erreur, cible.modele) !== undefined
        })
        return resultatAvecLAcquis(resultat, acquis)
      } catch (error) {
        dejaMuet = undefined
        noterLEchec(acquis, error)
        if (opts.signal?.aborted) throw avecLAcquis(error, acquis)
        const refus = lireRefus(error, cible.modele)
        const deconnecte = error instanceof Error && estRefusDeConnexion(error.message)
        if (refus) {
          noterLeRefus({ cible, error, refus })
          continue
        }
        if (deconnecte && cible.compte !== depart.compte) {
          // Un compte de relais déconnecté n'est pas celui de l'appel : on passe au suivant.
          motif = CONNEXION_REFUSEE
        } else {
          if (deconnecte && compte) {
            error.message = messageCompteDeconnecte(route.id, depart.nom, error.message)
          }
          // Un compte IMPOSÉ est déjà un relais, que personne n'a choisi : le suivant prend la main.
          if (!deconnecte || !compteImpose) throw avecLAcquis(error, acquis)
          motif = CONNEXION_REFUSEE
          depart.raison = CONNEXION_REFUSEE
          deconnecteAuDepart = error
        }
        // Une panne n'arrive pas ici : le même compte doit pouvoir être rappelé.
        refusees.add(this.quotaWallKey(cible.fournisseur, cible.compte))
      } finally {
        finDeLAppel()
      }
    }
  }

  /** La session reprise est-elle chez cette cible ? Non : seul l'appelant peut renvoyer le fil entier. */
  private async sessionPrete(
    relais: RelaisDeComptes,
    depart: Cible,
    cible: Cible,
    opts: SendOptions
  ): Promise<boolean> {
    const suivi = await relais.amenerLaSession(cible.compte, opts)
    if (cible.compte !== depart.compte) return suivi === 'suivie'
    // Chez le compte choisi, le CLI tranche comme avant : une session absente donne son propre refus.
    if (suivi === 'echec') console.warn('[bascule] session non ramenée chez le compte choisi')
    return true
  }

  /** UN essai, sur un compte déjà choisi : réservation, lancement, flux, et mur posé sur refus. */
  private async envoyer(
    route: { id: string; opts: SendOptions },
    messages: Message[],
    compte: string,
    onChunk?: (c: StreamChunk) => void
  ): Promise<SendResult> {
    const adapter = this.get(route.id)
    // `systemBlock` = la CONSTITUTION (source unique du soul, cf. constitution.ts). Elle sert ici de
    // FALLBACK uniquement quand aucun `opts.system` explicite n'est fourni (os.chat/chat_send).
    // Depuis l'unification chat↔orchestrateur, le chat cockpit ET les phases orchestrées injectent
    // la MÊME CONSTITUTION explicitement via leurs propres `parts` (agent-pilot.ts / orchestrator.ts) :
    // ce fallback ne les concerne donc pas — ce n'est plus une exclusion voulue du soul.
    const system = route.opts.system ?? this.systemBlock
    // Admission AVANT l'adaptateur : un budget epuise ne doit jamais faire apparaitre une fenetre,
    // ouvrir un stream ou lancer un CLI qui sera seulement tue apres sa reponse.
    // Toute execution outillee est un agent du devis. L'admission appels + agents est atomique et
    // precede adapter.send : fan-out, greedy, juge, synthese et reparation suivent le meme plafond.
    const reservation = this.executionSupervisor?.reserveProviderCall(
      route.opts.signal,
      Boolean(route.opts.execution)
    )
    const coordinationController = new AbortController()
    const providerSignal = reservation?.signal ?? route.opts.signal
    let spawnFailure: Error | undefined
    const spawnedTokens = new Set<string>()
    let terminateProvider: ((reason: string) => void) | undefined
    let reservationSettled = false
    const settleReservation = (failed: boolean, usage?: SendResult['usage']): void => {
      if (!reservation || reservationSettled) return
      reservationSettled = true
      if (failed) reservation.fail(usage)
      else reservation.complete(usage)
      route.opts.execution?.onReservationSettled?.(reservation.id)
    }
    // INSCRIRE L'AGENT DANS LA MÊME SECTION SYNCHRONE QUE SA RÉSERVATION. L'adaptateur attend avant
    // d'annoncer son agent (`claude.ts` : instantané du dépôt, mise à jour du CLI) ; si l'inscription
    // attendait aussi, la sauvegarde obligatoire d'un membre voisin comptait 1 agent pour 2 appels
    // réservés et tuait son lancement (« liens de reservation incoherents »).
    // Aucun `await` entre `reserveProviderCall` et cet appel : aucun autre agent ne peut s'intercaler.
    if (reservation && route.opts.execution?.onReservation) {
      try {
        route.opts.execution.onReservation(reservation.id)
      } catch (error) {
        settleReservation(true)
        throw error
      }
    }
    const execution = route.opts.execution
      ? {
          ...route.opts.execution,
          onSpawnIntent: (token: string, active: boolean) => {
            // Les adaptateurs retirent l'intention juste avant de rejeter lorsqu'un spawn échoue.
            // Régler d'abord la réservation garantit que la persistance déclenchée par le callback
            // ne peut jamais écrire le couple incohérent `agents=[]` + `activeCalls=1`.
            if (!active && !spawnedTokens.has(token)) {
              settleReservation(true)
              spawnFailure ??= new Error(
                `Lancement du sous-agent ${route.id} annulé avant création du processus (${token}).`
              )
            }
            if (active || !spawnedTokens.has(token)) {
              route.opts.execution?.onSpawnIntent?.(token, active, reservation?.id)
            }
          },
          onSpawned: (token: string, pid: number) => {
            // Le registre fournit toujours ce callback. Les adaptateurs n'ont donc plus besoin de
            // traduire un PID réussi en `spawnIntent(false)` lorsque l'appelant ne suivait que les
            // processus. On reproduit ici ce fallback historique sans le confondre avec un échec.
            spawnedTokens.add(token)
            if (route.opts.execution?.onSpawned) {
              route.opts.execution.onSpawned(token, pid)
            } else {
              route.opts.execution?.onProcess?.(pid, true)
              route.opts.execution?.onSpawnIntent?.(token, false, reservation?.id)
            }
          },
          registerTermination: (terminate: (reason: string) => void) => {
            terminateProvider = terminate
            route.opts.execution?.registerTermination?.(terminate)
          }
        }
      : undefined
    const { onJournal, model: modele } = route.opts
    const effectiveOptions: SendOptions & { signal: AbortSignal } = {
      ...route.opts,
      system,
      ...(onJournal
        ? {
            onJournal: (jeton: string, chemin: string) =>
              onJournal(jeton, chemin, { compte, ...(modele ? { modele } : {}) })
          }
        : {}),
      ...(execution ? { execution } : {}),
      signal: providerSignal
        ? AbortSignal.any([providerSignal, coordinationController.signal])
        : coordinationController.signal
    }
    let gen: ReturnType<ProviderAdapter['send']>
    try {
      gen = adapter.send(messages, effectiveOptions)
    } catch (error) {
      settleReservation(true)
      throw error
    }

    // Pompe du stream, enveloppée d'un PLAFOND DUR de coordination : si l'adaptateur ne rend jamais la
    // main (zombie, `close` jamais émis), la course rejette au lieu de pendre à l'infini. Garantie que
    // l'orchestrateur se règle TOUJOURS ; le watchdog de flux des adaptateurs tue le process bien avant.
    let forceDrainReject!: (error: Error) => void
    let unprovenTerminationError: Error | undefined
    const forcedDrain = new Promise<never>((_resolve, reject) => {
      forceDrainReject = reject
    })
    let pendingNext: ReturnType<typeof gen.next> | undefined
    const nextStep = (): ReturnType<typeof gen.next> => {
      pendingNext = gen.next()
      return Promise.race([pendingNext, forcedDrain])
    }
    // Réarme le plafond de coordination : il mesure le SILENCE, plus la durée absolue d'un tour.
    // Défini avant la pompe, assigné après la création de la deadline (même tick, jamais appelé
    // avant puisque la pompe attend d'abord `gen.next()`).
    let battreCoordination: () => void = () => undefined
    const pump = (async (): Promise<SendResult> => {
      let step = await nextStep()
      while (!step.done) {
        // Une fois l'appel annulé, continuer à drainer le générateur pour observer sa vraie fin,
        // mais ne plus livrer de delta à une conversation déjà clôturée.
        if (!effectiveOptions.signal.aborted && !spawnFailure) {
          // Une ligne d'attente vient de l'app, pas du modèle : elle ne prouve aucun avancement.
          if (!estLigneDAttente(step.value.status)) battreCoordination()
          // Entrée unique de la sortie des moteurs : une valeur du coffre n'atteint ni le fil ni le
          // journal de tour (`sortie-masquee.ts`).
          onChunk?.(masquerSortie(step.value))
        }
        step = await nextStep()
      }
      // `spawnIntent(false)` est terminal par contrat. Même un adaptateur défaillant qui retourne
      // ensuite un résultat ne peut donc faire valider un succès déjà persisté comme échec.
      if (spawnFailure) throw spawnFailure
      // Valeur de retour du generator = SendResult final, masqué comme les morceaux.
      return masquerSortie(step.value)
    })()
    // La réservation suit la vraie fin pendant une grâce bornée. Au-delà, elle est réglée en échec
    // conservateur et la pompe du registre est coupée, même si un provider tiers ignore encore l'abort.
    let drainGraceTimer: ReturnType<typeof setTimeout> | undefined
    const trackedPump = pump
      .then(
        (result) => {
          settleReservation(effectiveOptions.signal.aborted, result.usage)
          if (!effectiveOptions.signal.aborted) this.signalerAppelReussi(route.id)
          return result
        },
        (error) => {
          // L'erreur d'un moteur cite souvent la fin de sa sortie : masquée avant tout lecteur.
          masquerErreur(error)
          // La coupure de la pompe de coordination ne prouve pas que le provider/CLI est mort. Sa
          // réservation reste active jusqu'à ce que le `next()` réel ou `return()` du générateur
          // termine ; le checkpoint continue ainsi de verrouiller toute reprise concurrente.
          if (error !== unprovenTerminationError) {
            settleReservation(true, error instanceof ProviderCallError ? error.usage : undefined)
          }
          // Toute défaillance passe ici : c'est le point unique où armer le disjoncteur. On l'arme sur
          // la PREUVE (le refus du provider), pas sur une supposition — `quotaWallReason` écarte
          // explicitement le rate-limit passager.
          const refus = lireRefus(error, route.opts.model)
          if (refus) this.retenirLeRefus(route.id, compte, refus)
          throw error
        }
      )
      .finally(() => {
        if (drainGraceTimer) clearTimeout(drainGraceTimer)
      })
    const coordinationCeilingMs = resolveProviderTimeoutMs(
      route.opts.execution?.providerTimeoutMs,
      COORDINATION_CEILING_MS
    )
    const coordination = withIdleDeadline(
      trackedPump,
      coordinationCeilingMs,
      `Sous-agent ${route.id} sans réponse depuis ${Math.round(coordinationCeilingMs / 1000)}s (watchdog coordination) — abandonné pour ne pas bloquer le run.`,
      () => {
        const reason = `Watchdog coordination expiré pour ${route.id}`
        coordinationController.abort(reason)
        reservation?.abort(reason)
        drainGraceTimer = setTimeout(() => {
          const error = new Error(
            `${reason} : drainage toujours actif après ${COORDINATION_DRAIN_GRACE_MS} ms`
          )
          unprovenTerminationError = error
          try {
            terminateProvider?.(error.message)
          } catch {
            // La fermeture de l'adaptateur reste best-effort ; la pompe est bornée quoi qu'il arrive.
          }
          // Arrête la boucle du registre même si `gen.next()` reste bloqué dans un provider fautif.
          const unfinishedNext = pendingNext
          forceDrainReject(error)
          // La fermeture continue hors de la promesse rendue à l'orchestrateur. Si le provider
          // ignore aussi `return()`, cette promesse reste pendante ET la réservation reste active :
          // c'est une incertitude durable, jamais une autorisation de second appel.
          void (async () => {
            try {
              const step = unfinishedNext ? await unfinishedNext : await gen.next()
              if (step.done) {
                settleReservation(true, step.value.usage)
                return
              }
              let closed = await gen.return(undefined as never)
              // `return()` peut traverser un `finally` qui yield : `done:false` reste une activité,
              // pas une terminaison. On poursuit donc la fermeture sans jamais solder entre deux
              // yields ; une attente infinie conserve naturellement la réservation active.
              // Après le premier `return`, reprendre avec `next` laisse le `finally` exécuter son
              // nettoyage. Répéter `return` pourrait au contraire court-circuiter ce `finally`.
              while (!closed.done) closed = await gen.next()
              settleReservation(true, closed.value.usage)
            } catch {
              settleReservation(true)
            }
          })()
        }, COORDINATION_DRAIN_GRACE_MS)
        drainGraceTimer.unref?.()
      }
    )
    battreCoordination = coordination.beat
    return coordination.promise
  }
}
