/** Lecture ordonnée du flux Claude. Aucun accès au processus, à ses tuyaux ou à ses minuteries. */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { finObjetJson } from '../../shared/fin-objet-json'
import { joinThinking } from './thinking'
import { separationEntreBlocsTexte } from '../../shared/collage-blocs-texte'
import { ligneDErreurDAction } from '../../shared/erreur-d-action'
import { redactTrace } from '../../shared/trace-redact'
import { enregistrerTarifsCli } from '../activity/cli-usage-recovery'
import { memeCheminSurDisque } from '../fichiers/meme-chemin'
import { executionEvidencePath } from './execution-evidence-path'
import { tacheRelanceeParAutowin } from './taches-de-fond-suivies'
import { isShellMutation, isVerificationCommand } from './evidence-vocabulary'
import {
  type IssueDuTerminal,
  codeDeSortieDeFond,
  codeDeSortieDuResultatClaude,
  testsDeLAppelShell,
  testsDuTerminal
} from './tests-du-terminal'
import {
  ProviderCallError,
  type Attachment,
  type ExecutionEvidence,
  type SendOptions,
  type SendResult,
  type StreamChunk,
  type TacheDeFondARelancer,
  type Usage
} from './types'
import type { ProviderArtifactCandidate } from '../../shared/artifacts'
import { addedLineFingerprints, exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { artifactsFromExecutionEvidence, normalizeProviderArtifacts } from './artifacts'
import { capturesNoteesHorsFil, estCaptureDeBureauCache } from '../bureau/captures-de-bureau-cache'
import { porteeRefusFast, type DroitFast } from './fast-mode'
import { coutDuTourDepuisCumul } from './claude-session-cost'
import { SuiviDesEtapes, dossierDesEtapes, estOutilDEtapes, etapesSurDisque } from './claude-etapes'
import {
  SuiviDesChantiers,
  avisDeChantierCoupe,
  avisDeChantierPrecedent,
  avisDeFinDeChantier,
  cumulerUsage
} from './claude-workflow'
import { retenirSessionAvecWorkflow } from './sessions-avec-workflow'
import { creerCoupeBoucle, erreurDeBoucle, sortieComparable } from '../chat/coupe-boucle'
import { avancementDepuisCommande } from './arene-avancement'
import { attenteDeLaCommande, filDuLancement } from '../../../scripts/places-de-tests.mjs'
import { dureeLisible } from '../../shared/duree-lisible'
import { tourneEnFond } from '../../shared/garde-commande-longue'

type Evenement = Record<string, unknown>
type Diffuser = (morceau: StreamChunk) => void

interface BlocAssistant {
  type: string
  id?: string
  name?: string
  text?: string
  thinking?: string
  input?: Record<string, unknown>
}

interface MessageAssistant {
  id?: string
  model?: string
  content?: BlocAssistant[]
  usage?: unknown
}

interface RetourOutil {
  type: string
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
}

/**
 * Ramène l'usage Claude à l'invariant de `Usage` : `inputTokens` = input TOTAL, cache INCLUS.
 *
 * Anthropic rend `input_tokens` = tokens NON cachés seuls, et `cache_read_input_tokens` à part — deux
 * quantités DISJOINTES (mesuré le 2026-08-04 : 486 tours réels avec `cacheRead > input`, dont input=6
 * pour cache=13 486). OpenAI fait l'inverse, son `input_tokens` inclut déjà le cache. Sans
 * normalisation ici, le même champ voulait dire deux choses selon le provider, et
 * `execution-supervisor` — qui borne le cache à l'input puis totalise `input + output` — comptait ce
 * tour de 13 492 tokens comme un tour de 6.
 *
 * Normaliser à la SOURCE plutôt que chez le consommateur : l'adaptateur est le seul endroit qui
 * connaisse la convention de son propre provider.
 */
export function normalizeClaudeUsage(
  raw: unknown,
  costUsd?: unknown,
  hasReportedCost = costUsd !== undefined
): Usage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const usage = raw as Record<string, unknown>
  const tokenCount = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  const nonCache = tokenCount(usage.input_tokens)
  const output = tokenCount(usage.output_tokens)
  const cache = tokenCount(usage.cache_read_input_tokens)
  const hasCacheCreation = Object.prototype.hasOwnProperty.call(
    usage,
    'cache_creation_input_tokens'
  )
  const cacheCreation = hasCacheCreation ? tokenCount(usage.cache_creation_input_tokens) : 0
  if (
    nonCache === undefined ||
    output === undefined ||
    cache === undefined ||
    cacheCreation === undefined
  ) {
    return undefined
  }
  const inputTokens = nonCache + cache + cacheCreation
  if (!Number.isSafeInteger(inputTokens)) return undefined
  // `cacheCreation` etait calcule puis PERDU dans le total : le consommateur ne pouvait donc pas le
  // tarifer a 1,25x. On le transporte a cote, comme la lecture de cache.
  const cacheCreationTokens = cacheCreation
  // DUREE DE VIE du cache ecrit : 1 h se facture 2x l'entree, 5 min 1,25x. Le CLI la detaille dans
  // `cache_creation` ; sans ce detail l'estimateur retombe sur 1,25x (plancher, cf. cost-estimate).
  const detailEcriture = usage.cache_creation
  const brut1h =
    detailEcriture && typeof detailEcriture === 'object' && !Array.isArray(detailEcriture)
      ? tokenCount((detailEcriture as Record<string, unknown>).ephemeral_1h_input_tokens)
      : undefined
  const cacheCreation1hTokens =
    brut1h === undefined ? undefined : Math.min(brut1h, cacheCreationTokens)
  const normalizedCost =
    typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0 ? costUsd : undefined
  if (hasReportedCost && normalizedCost === undefined) return undefined
  return {
    inputTokens,
    outputTokens: output,
    cacheReadTokens: cache,
    cacheCreationTokens,
    ...(cacheCreation1hTokens ? { cacheCreation1hTokens } : {}),
    ...(normalizedCost === undefined ? {} : { costUsd: normalizedCost })
  }
}

/**
 * Ce `result` a-t-il ete produit par le CLI pour traiter une NOTIFICATION de tache de fond, et non
 * pour repondre a la demande ? Le CLI le dit lui-meme : `origin.kind` = `task-notification`
 * (absent des `result` ordinaires — mesure sur 302 journaux `run-stdout/` le 2026-10-10).
 */
export function resultatDeNotification(o: Record<string, unknown>): boolean {
  const origine = o['origin']
  return (
    typeof origine === 'object' &&
    origine !== null &&
    (origine as { kind?: unknown }).kind === 'task-notification'
  )
}

/**
 * LE DOSSIER OU SE TROUVAIT LE SHELL DU CLI quand il a recu l'appel `Bash` `toolUseId`, en chemin
 * utilisable par `spawn` — `undefined` quand le CLI ne le dit pas (shell reste dans le dossier du tour).
 *
 * Le shell du CLI GARDE son dossier d'un appel a l'autre : un `cd` dans un appel vaut pour les
 * suivants. Le CLI l'ecrit dans l'evenement `assistant`, champ `wire_ingest_context.<tool_use_id>.cwd`,
 * en forme Git Bash (`/c/Users/...`). Mesure du 2026-10-27 (`run-stdout/a40c558a-….stdout.jsonl`
 * l.190 puis l.315) : `cd …/nuit && bash binaire.sh`, puis `bash telecharger.sh` lance en fond SANS
 * cd — relance dans le dossier du tour, introuvable, code 127.
 */
export function dossierDuShellPourAppel(
  o: Record<string, unknown>,
  toolUseId: string,
  plateforme: NodeJS.Platform = process.platform
): string | undefined {
  const contexte = o['wire_ingest_context']
  if (typeof contexte !== 'object' || contexte === null) return undefined
  const entree = (contexte as Record<string, unknown>)[toolUseId]
  const cwd =
    typeof entree === 'object' && entree !== null ? (entree as { cwd?: unknown }).cwd : undefined
  if (typeof cwd !== 'string' || !cwd.trim()) return undefined
  if (plateforme !== 'win32') return cwd
  // `/c/Users/x` -> `C:\Users\x` ; un chemin deja Windows passe tel quel.
  const lecteur = /^\/([a-zA-Z])(\/.*)?$/.exec(cwd)
  return lecteur ? `${lecteur[1].toUpperCase()}:${(lecteur[2] || '/').replace(/\//g, '\\')}` : cwd
}

// https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage
// Seuls les codes documentés passent aux écrans. « model_not_allowed » est propre au modèle,
// « preference » s'applique à l'organisation. Une pause pour limite de débit ne retire rien.
function signalerRefusClaude(
  droit: DroitFast,
  opts: SendOptions,
  evenement: Record<string, unknown>
): void {
  const raison = evenement.fast_mode_disabled_reason
  if (evenement.fast_mode_state === 'cooldown') return
  if (evenement.type === 'system' && (!raison || raison === 'pending')) return
  if (typeof raison !== 'string' || !raison) {
    if (evenement.fast_mode_state === 'off') droit.refuser(opts, 'off')
  } else if (['free', 'preference', 'extra_usage_disabled'].includes(raison)) {
    droit.refuser(opts, raison, 'compte')
  } else {
    const codes = [
      'network_error',
      'not_first_party',
      'disabled_by_env',
      'model_not_allowed',
      'sdk_opt_in_required',
      'pending'
    ]
    droit.refuser(opts, codes.includes(raison) ? raison : 'unknown')
  }
}

// Un refus Fast avant le premier jeton peut ne pas nommer le mode dans le texte.
function refusDeVitesse(
  o: Evenement,
  reported: string,
  droit: DroitFast | undefined,
  opts: SendOptions
): boolean {
  if (!droit) return false
  const mention = /fast[_ ]mode/i.test(reported)
  if (
    mention &&
    !/temporar|cooldown|rate limit|try again/i.test(reported) &&
    /disabled|not allowed|not enabled|forbidden|denied/i.test(reported)
  ) {
    droit.refuser(opts, 'fast_mode_denied', porteeRefusFast(reported))
  }
  return (
    o.api_error_status === 401 ||
    o.api_error_status === 403 ||
    mention ||
    Boolean(o.fast_mode_disabled_reason)
  )
}

/** Relu aussi après un redémarrage (`runs/run-reattach.ts`) : le même refus doit donner la même erreur. */
export function erreurDuResultat(
  o: Evenement,
  usage: Usage | undefined,
  resolvedModel: string | undefined,
  droit: DroitFast | undefined,
  opts: SendOptions
): ProviderCallError {
  const code = typeof o.subtype === 'string' ? o.subtype : 'provider-result-error'
  const reported = String(o.result ?? '').trim()
  const cost = usage?.costUsd
  const detail = reported || (cost === undefined ? code : `${code} · ${cost.toFixed(4)} USD`)
  // Rejouer une décision terminale du CLI repaierait le même tour. Seul un plantage
  // transitoire sans consommation, hors refus Fast, peut être repris.
  const rienConsomme =
    !usage || ((usage.costUsd ?? 0) === 0 && usage.inputTokens === 0 && usage.outputTokens === 0)
  const refusFast = refusDeVitesse(o, reported, droit, opts)
  return new ProviderCallError(`Claude a interrompu l'appel : ${detail}`, {
    code,
    retryable: code === 'error_during_execution' && rienConsomme && !refusFast,
    usage,
    resolvedModel
  })
}

/** Le cumul par session et l'occupation du dernier appel ont des sources différentes. */
class SessionClaude {
  private sessionDesEtapes?: string
  readonly etapes: SuiviDesEtapes
  sessionId?: string
  modele?: string
  usage?: Usage
  resultatRecu = false
  private derniereEntree?: number
  private derniereEntreeCache?: number
  /** Le fil au nom duquel cet appel lance ses commandes. */
  readonly fil?: string

  constructor(
    private readonly opts: SendOptions,
    private readonly droit: DroitFast | undefined,
    private readonly workflow: boolean,
    configDesEtapes: NodeJS.ProcessEnv
  ) {
    this.sessionDesEtapes = opts.resumeSessionId
    this.fil = filDuLancement(configDesEtapes)
    this.etapes = new SuiviDesEtapes(() =>
      this.sessionDesEtapes
        ? etapesSurDisque(dossierDesEtapes(this.sessionDesEtapes, configDesEtapes))
        : []
    )
  }

  get sessionAMasquer(): string | undefined {
    return this.sessionId ?? this.sessionDesEtapes
  }

  initialiser(o: Evenement): void {
    // Le motif de refus peut n'être émis qu'à l'initialisation.
    if (this.droit && o.fast_mode_state === 'off') signalerRefusClaude(this.droit, this.opts, o)
    if (typeof o.session_id !== 'string') return
    this.sessionDesEtapes = o.session_id
    if (this.workflow) retenirSessionAvecWorkflow(o.session_id)
  }

  observerAppel(msg: MessageAssistant, diffuser: Diffuser): void {
    if (msg.model && msg.model !== '<synthetic>') this.modele = msg.model
    const usage = normalizeClaudeUsage(msg.usage)
    if (!usage) return
    // Les blocs d'un même appel répètent tous son occupation.
    const nouvelAppel = usage.inputTokens !== this.derniereEntree
    this.derniereEntree = usage.inputTokens
    this.derniereEntreeCache = usage.cacheReadTokens
    if (nouvelAppel && usage.inputTokens > 0) {
      diffuser({
        delta: '',
        occupation: { ...this.occupation(), ...(this.modele ? { model: this.modele } : {}) }
      })
    }
  }

  private occupation(): Pick<Usage, 'derniereEntree' | 'derniereEntreeCache'> {
    // Une absence est préférable à une jauge inventée à partir du cumul des appels.
    const { derniereEntree, derniereEntreeCache } = this
    return {
      ...(derniereEntree === undefined ? {} : { derniereEntree }),
      ...(derniereEntreeCache === undefined ? {} : { derniereEntreeCache })
    }
  }

  private coutDuTour(o: Evenement): unknown {
    if (typeof o.total_cost_usd !== 'number') return o.total_cost_usd
    return coutDuTourDepuisCumul(
      typeof o.session_id === 'string' ? o.session_id : this.sessionId,
      o.total_cost_usd
    )
  }

  commencerResultat(o: Evenement): boolean {
    // À la reprise, une notification peut précéder la demande. Seul son cumul sert
    // de référence, sans facturer le tour précédent ni armer la fin du nouveau.
    if (!this.resultatRecu && resultatDeNotification(o)) {
      this.coutDuTour(o)
      return false
    }
    this.resultatRecu = true
    if (this.droit) signalerRefusClaude(this.droit, this.opts, o)
    const vitesse = (o.usage as { speed?: unknown } | undefined)?.speed
    // Une session reprise peut mêler les vitesses de plusieurs tours dans modelUsage.
    if (
      !this.droit &&
      (vitesse === undefined || vitesse === 'standard') &&
      (o.fast_mode_state === undefined || o.fast_mode_state === 'off')
    ) {
      enregistrerTarifsCli(this.opts.resumeSessionId ? { ...o, modelUsage: undefined } : o)
    }
    return true
  }

  comptabiliser(o: Evenement): Usage | undefined {
    if (typeof o.session_id === 'string') this.sessionId = o.session_id
    const usage = normalizeClaudeUsage(
      o.usage,
      this.coutDuTour(o),
      Object.prototype.hasOwnProperty.call(o, 'total_cost_usd')
    )
    // Un chantier peut émettre plusieurs résultats. Chaque coût est déjà déduit du cumul.
    if (usage) this.usage = { ...cumulerUsage(this.usage, usage), ...this.occupation() }
    return usage
  }

  erreur(o: Evenement, usage: Usage | undefined): Error {
    return erreurDuResultat(o, usage, this.modele, this.droit, this.opts)
  }
}

/** Texte d'un message assistant reel et sa position de depart dans le texte cumule de l'appel. */
export interface MessageTexte {
  id: string
  debut: number
  texte: string
}

const FERMETURES_OUTIL_NATIF = /^(?:\s*<\/(?:parameter|invoke|function_calls|antml:[a-z_]+)>)+\s*$/

/**
 * `<cmd>` REFERME PAR LA SYNTAXE DES OUTILS NATIFS, appel du tour
 * 3e00e0a5-5602-46e9-adb3-0d9c7a162b21 (2026-10-09), recidive flux 1848f898 le meme jour.
 *
 * fix-ok: le modele ecrit `<cmd>{json complet}` puis `</parameter></invoke>` au lieu de `</cmd>` ;
 * l'API y lit un appel d'outil natif casse, le CLI retente une fois a l'identique puis abandonne
 * (`malformed_tool_use_exhausted`) et le tour entier etait jete. `agent-pilot.normaliserFermeturesCmd`
 * repare deja cette fermeture quand elle arrive en texte ; ici elle n'y arrivait jamais.
 *
 * Recuperation STRICTE, sinon l'echec reste : la DERNIERE tentative doit etre faite de texte, d'UN
 * `<cmd>` dont l'objet JSON est equilibre, parsable et nomme, puis UNIQUEMENT de fermetures natives.
 * Les tentatives precedentes (meme signature, jetees par la retentative du CLI) sont ecartees : on
 * rend `debut` = debut de la premiere d'entre elles, pour ne jamais executer deux fois la commande.
 */
export function recupererCmdFermeeEnOutilNatif(
  messages: readonly MessageTexte[]
): { debut: number; texte: string } | null {
  const derniere = messages[messages.length - 1]
  if (!derniere) return null
  const ouverture = derniere.texte.indexOf('<cmd>')
  if (ouverture < 0 || derniere.texte.indexOf('<cmd>', ouverture + 5) >= 0) return null
  let j = ouverture + 5
  while (j < derniere.texte.length && /\s/.test(derniere.texte[j])) j++
  const fin = finObjetJson(derniere.texte, j)
  if (fin < 0) return null
  const json = derniere.texte.slice(j, fin)
  try {
    const parsed = JSON.parse(json) as { name?: unknown }
    if (typeof parsed.name !== 'string' || !parsed.name.trim()) return null
  } catch {
    return null
  }
  if (!FERMETURES_OUTIL_NATIF.test(derniere.texte.slice(fin))) return null
  const signature = (m: MessageTexte): boolean =>
    m.texte.includes('<cmd>') && /<\/(?:parameter|invoke)>/.test(m.texte)
  let premiere = messages.length - 1
  while (premiere > 0 && signature(messages[premiere - 1])) premiere--
  return {
    debut: messages[premiere].debut,
    texte: `${derniere.texte.slice(0, ouverture)}<cmd>${json}</cmd>`
  }
}

interface DeltaClaude {
  type?: string
  text?: string
  thinking?: string
  stop_reason?: string
  stop_details?: { category?: unknown; explanation?: unknown }
}

class ReponseClaude {
  texte = ''
  private readonly messages: MessageTexte[] = []
  private synthetique = ''
  private tourClos = false
  private coupureSignalee = false
  private readonly raisonnement: string[] = []
  private raisonnementEnDirect = false

  constructor(private readonly diffuser: Diffuser) {}

  get thinking(): SendResult['thinking'] {
    return joinThinking(this.raisonnement)
  }

  ajouter(delta: string): void {
    this.texte += delta
    this.diffuser({ delta })
  }

  private signalerCoupure(delta: DeltaClaude): void {
    const categorieDuFournisseur =
      typeof delta.stop_details?.category === 'string' ? delta.stop_details.category.trim() : ''
    const explicationDuFournisseur =
      typeof delta.stop_details?.explanation === 'string'
        ? delta.stop_details.explanation.trim().slice(0, 500)
        : ''
    const coupureFiltre = {
      ...(categorieDuFournisseur ? { categorie: categorieDuFournisseur } : {}),
      ...(explicationDuFournisseur ? { explication: explicationDuFournisseur } : {})
    }
    if (this.coupureSignalee) {
      this.diffuser({ delta: '', coupureFiltre })
      return
    }
    this.coupureSignalee = true
    const categorie = categorieDuFournisseur ? ` (catégorie : ${categorieDuFournisseur})` : ''
    const avis =
      `⚠️ Le filtre de sécurité d'Anthropic (le fournisseur du modèle IA) a coupé une partie de cette réponse${categorie}. ` +
      "Ce n'est ni un choix d'Autowin ni une panne : la partie coupée n'est pas affichée, et les actions qu'elle allait lancer n'ont pas été exécutées."
    const separation = this.texte && !/\n[ \t]*$/u.test(this.texte) ? '\n\n' : ''
    this.texte += separation + avis
    this.diffuser({ delta: separation + avis, coupureFiltre })
  }

  recevoirDelta(event: unknown, texteEnDirect: boolean): void {
    const ev = event as { type?: string; delta?: DeltaClaude } | undefined
    const delta = ev?.delta
    if (ev?.type === 'message_delta' && delta?.stop_reason === 'refusal') {
      this.signalerCoupure(delta)
      return
    }
    if (ev?.type !== 'content_block_delta') return
    if (delta?.type === 'thinking_delta' && delta.thinking) {
      this.raisonnementEnDirect = true
      this.ajouterPensee(delta.thinking)
    }
    // L'aperçu ne doit pas compter une deuxième fois dans la réponse.
    if (texteEnDirect && delta?.type === 'text_delta' && delta.text) {
      this.diffuser({ delta: '', apercu: delta.text })
    }
  }

  private ajouterPensee(reasoning: string): void {
    this.raisonnement.push(reasoning)
    this.diffuser({ delta: '', reasoning })
  }

  recevoirBloc(part: BlocAssistant, message: MessageAssistant): void {
    if (part.type === 'thinking' && part.thinking && !this.raisonnementEnDirect)
      this.ajouterPensee(part.thinking)
    if (part.type !== 'text' || !part.text) return
    if (message.model === '<synthetic>') {
      this.synthetique += (this.synthetique ? '\n\n' : '') + part.text
      return
    }
    const separation =
      this.tourClos && this.texte && !this.texte.endsWith('\n')
        ? '\n\n'
        : separationEntreBlocsTexte(this.texte, part.text)
    this.tourClos = false
    const id = message.id ?? ''
    const dernier = this.messages.at(-1)
    if (dernier && dernier.id === id) dernier.texte += separation + part.text
    else this.messages.push({ id, debut: this.texte.length, texte: part.text })
    this.ajouter(separation + part.text)
  }

  diffuserDiagnostic(): void {
    if (!this.synthetique) return
    this.ajouter(separationEntreBlocsTexte(this.texte, this.synthetique) + this.synthetique)
    this.synthetique = ''
  }

  cloreTour(o: Evenement, finDeChantier: boolean): void {
    this.tourClos = true
    if (o.is_error === true) this.synthetique = ''
    else this.diffuserDiagnostic()
    if (typeof o.result !== 'string') return
    if (!this.texte) this.texte = o.result
    if (finDeChantier && o.result.trim()) {
      // La réponse finale remplace le préambule du chantier et invalide ses positions.
      this.texte = o.result
      this.messages.length = 0
    }
  }

  recupererCommande(o: Evenement): boolean {
    if (
      o.terminal_reason !== 'malformed_tool_use_exhausted' &&
      !/tool call could not be parsed/i.test(String(o.result ?? ''))
    )
      return false
    const recuperee = recupererCmdFermeeEnOutilNatif(this.messages)
    if (!recuperee) return false
    const avant = this.texte.slice(0, recuperee.debut).trimEnd()
    this.texte = avant ? `${avant}\n\n${recuperee.texte}` : recuperee.texte
    return true
  }
}

interface TacheDeFond {
  commande: string
  arretee: boolean
  /** `task_type` du CLI : seul `local_bash` est une commande shell. */
  type: string
  /** Appel d'outil qui l'a lancee : la commande EXACTE y vit, jamais dans `description`. */
  toolUseId: string
  /** Lancee en ARRIERE-PLAN : son resultat n'atteint pas le modele si le tour finit avant. */
  enFond: boolean
  /** Partie au premier plan, poussee en arriere-plan par le CLI a son delai : meme risque de perte. */
  basculee?: boolean
  /** Jamais vue `task_started` ICI : lancee par un tour PRECEDENT, signalee a la reprise. */
  precedente?: boolean
  /** Arrêtée, puis l'agent a continué : il l'a su et a pu refaire ou défaire ce qu'elle faisait. */
  arretConnu?: boolean
}

interface AppelShell {
  commande: string
  enFond: boolean
  /** Poussée en fond par le CLI à son délai : son retour d'appel n'est pas non plus son résultat. */
  basculee?: boolean
  /** Ou etait le shell (un `cd` d'un appel precedent persiste) — voir `dossierDuShellPourAppel`. */
  dossier?: string
}

function resumerCommandeDeFond(brut: string): string {
  return brut.replace(/^cd\s+"?\$\(pwd\)"?\s*&&\s*/i, '').trim()
}

function avisDesTachesInterrompues(tachesDeFond: ReadonlyMap<string, TacheDeFond>): string {
  const lister = (arretee: boolean, precedente = false): string =>
    [...tachesDeFond.values()]
      .filter((x) => x.arretee === arretee && Boolean(x.precedente) === precedente)
      .map((x) => `\`${x.commande}\``)
      .join(', ')
  const arretees = lister(true)
  const ouvertes = lister(false)
  const precedentes = lister(true, true)
  const parties = [
    arretees ? `Tâche de fond arrêtée à la fin de ce tour : ${arretees}.` : '',
    ouvertes ? `Tâche de fond pas terminée à la fin de ce tour : ${ouvertes}.` : ''
  ].filter(Boolean)
  const avisCeTour = parties.length
    ? `\n\n⚠️ ${parties.join('\n⚠️ ')} Son résultat ne reviendra pas tout seul — relance la demande pour la refaire.`
    : ''
  const avisPrecedent = precedentes
    ? `\n\n⚠️ Une commande de fond lancée à un tour précédent a été arrêtée avant d'avoir fini (${precedentes}) : son résultat est perdu.`
    : ''
  return avisPrecedent + avisCeTour
}

class TachesClaude {
  private readonly taches = new Map<string, TacheDeFond>()
  private readonly shells = new Map<string, AppelShell>()
  private readonly appelsMonitor = new Set<string>()
  private readonly appelsArret = new Map<string, string>()
  private readonly arretsDemandes = new Set<string>()
  readonly surveillances = new Set<string>()
  readonly aRelancer: TacheDeFondARelancer[] = []
  private reponseEnCours?: string

  /**
   * L'agent commence une réponse ou appelle un outil : tout arrêt déjà annoncé a eu lieu PENDANT le
   * tour. Le rejouer à la fin relancerait une commande périmée, dans un dossier qu'il a pu supprimer.
   * La suite d'une réponse commencée avant l'arrêt ne compte pas : il n'en savait encore rien.
   */
  activite(reponse: string | undefined, appelle: boolean): void {
    const nouvelle = reponse !== this.reponseEnCours
    this.reponseEnCours = reponse
    if (!nouvelle && !appelle) return
    for (const tache of this.taches.values()) {
      if (tache.arretee && !tache.precedente) tache.arretConnu = true
    }
  }

  appel(id: string, nom: string, input: Evenement | undefined, dossier?: string): string {
    if (nom === 'Bash' && typeof input?.command === 'string') {
      this.shells.set(id, {
        commande: input.command,
        enFond: tourneEnFond(nom, input),
        ...(dossier ? { dossier } : {})
      })
    }
    if (nom === 'Monitor') this.appelsMonitor.add(id)
    if (nom !== 'TaskStop') return ''
    // Les anciennes versions du CLI nomment la cible shell_id.
    const cible = String(input?.task_id ?? input?.shell_id ?? '')
    this.appelsArret.set(id, cible)
    this.arretsDemandes.add(cible)
    return cible
  }

  retour(id: string, erreur: boolean): AppelShell | undefined {
    // Une commande de premier plan a rendu son résultat au modèle, même interrompue.
    for (const [cle, tache] of this.taches) {
      if (!tache.enFond && !tache.basculee && tache.toolUseId === id) this.taches.delete(cle)
    }
    const cible = this.appelsArret.get(id)
    if (cible !== undefined) {
      this.appelsArret.delete(id)
      if (erreur) this.arretsDemandes.delete(cible)
      else this.taches.delete(cible)
    }
    return this.shells.get(id)
  }

  private terminer(id: string, statut: string, commande: string): void {
    if (statut === 'completed' || statut === 'failed' || this.arretsDemandes.has(id)) {
      this.taches.delete(id)
      return
    }
    const connue = this.taches.get(id)
    // Un second avis du même arrêt n'en fait pas un arrêt neuf.
    if (connue?.arretee) return
    this.taches.set(id, {
      commande: commande || connue?.commande || 'commande sans description',
      arretee: true,
      type: connue?.type ?? '',
      toolUseId: connue?.toolUseId ?? '',
      enFond: connue?.enFond ?? false,
      basculee: connue?.basculee,
      ...(connue ? {} : { precedente: true })
    })
  }

  private demarrer(o: Evenement, id: string, toolUseId: string, commande: string): void {
    this.taches.set(id, {
      commande: commande || 'commande sans description',
      arretee: false,
      type: String(o.task_type ?? ''),
      toolUseId,
      enFond:
        o.is_backgrounded === true ||
        (o.is_backgrounded === undefined && this.shells.get(toolUseId)?.enFond === true)
    })
  }

  /**
   * Une commande de premier plan qui dépasse son délai est poussée en arrière-plan par le CLI
   * (`task_updated`), puis son appel rend « moved to the background ». Sans cette marque, ce retour
   * passait pour son résultat : si le tour finissait avant elle, sa perte n'était jamais dite.
   * Elle n'est pas `enFond` : personne n'a demandé qu'elle survive au tour, la rejouer seule referait
   * depuis le début une commande qui a déjà tourné longtemps, effets compris.
   */
  miseAJour(o: Evenement): void {
    const tache = this.taches.get(String(o.task_id ?? ''))
    if (!tache || (o.patch as Evenement | undefined)?.is_backgrounded !== true) return
    tache.basculee = true
    const shell = this.shells.get(tache.toolUseId)
    if (shell) shell.basculee = true
  }

  notification(o: Evenement, tenirEnVie: () => void): string {
    const demarre = o['subtype'] === 'task_started'
    const brut = String((demarre ? o['description'] : o['summary']) ?? '').trim()
    const commande = resumerCommandeDeFond(brut)
    const id = String(o.task_id ?? commande)
    if (!demarre && !this.taches.has(id) && tacheRelanceeParAutowin(id)) {
      return "tache de fond d'un tour precedent - suivie par Autowin, resultat a venir dans le fil"
    }
    const outil = String(o.tool_use_id ?? '')
    const surveillance = this.appelsMonitor.has(outil)
    const statut = String(o.status ?? '').toLowerCase()
    if (surveillance) {
      if (demarre) {
        this.surveillances.add(id)
        tenirEnVie()
      } else this.surveillances.delete(id)
    } else if (demarre) this.demarrer(o, id, outil, commande)
    else this.terminer(id, statut, commande)

    const cible = commande ? ' - ' + commande : ''
    if (demarre) return 'tache de fond en cours' + cible
    const arretVoulu = statut === 'stopped' && (surveillance || this.arretsDemandes.has(id))
    const issue =
      statut === 'completed' || arretVoulu
        ? 'terminee'
        : statut === 'failed'
          ? 'en echec'
          : statut || 'terminee'
    return 'tache de fond ' + issue + cible
  }

  private preparerReprises(cwd: string): void {
    // Seule la commande exacte d'un Bash lancé en arrière-plan peut être reprise.
    // La description fournie par le modèle sert exclusivement à l'affichage.
    // Elle repart dans le dossier où était son shell : un `cd` d'un appel précédent y vaut encore.
    for (const [id, tache] of this.taches) {
      const appel = this.shells.get(tache.toolUseId)
      if (tache.type !== 'local_bash' || !tache.enFond || !appel?.commande.trim()) continue
      this.aRelancer.push({ id, commande: appel.commande, cwd: appel.dossier ?? cwd })
      this.taches.delete(id)
    }
  }

  clore(reponse: ReponseClaude, dossierDeReprise: string | undefined): void {
    for (const [id, tache] of this.taches) if (tache.arretConnu) this.taches.delete(id)
    if (!this.taches.size) return
    if (dossierDeReprise) this.preparerReprises(dossierDeReprise)
    if (this.aRelancer.length) {
      const note = `\n\n🔁 Tâche de fond reprise par Autowin hors de ce tour : ${this.aRelancer
        .map((x) => `\`${x.commande}\``)
        .join(', ')}. Son résultat reviendra dans ce fil, dans un tour de reprise automatique.`
      reponse.ajouter(note)
    }
    if (this.taches.size) {
      reponse.ajouter(avisDesTachesInterrompues(this.taches))
      this.taches.clear()
    }
  }
}

/**
 * Mappe un outil Claude (tool_use) vers le type de preuve d'exécution commun (mutation / vérification
 * / inspection), miroir de codex. Contrat provider-agnostique : tout exécuteur émet ce même shape.
 */
export function claudeToolEvidenceKind(name: string, command: string): ExecutionEvidence['kind'] {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(name)) return 'mutation'
  if (/^Bash$/i.test(name)) {
    // Ordre voulu : un test reste une vérification même s'il touche le disque au passage ; une
    // commande qui change l'état du dépôt est une MUTATION (avant, elle retombait en `inspection`,
    // et le gate devenait insatisfiable pour toute tâche mutant par commande) ; le reste est une
    // lecture. Vocabulaire partagé avec Codex — voir evidence-vocabulary.ts.
    if (isVerificationCommand(command)) return 'verification'
    if (isShellMutation(command)) return 'mutation'
    return 'inspection'
  }
  return 'inspection'
}

export function claudeEvidencePath(filePath: string, cwd: string): string {
  return executionEvidencePath(filePath, cwd)
}

/**
 * Où un outil d'édition a VRAIMENT écrit. Le contrôle avant outil peut envoyer l'écriture dans la copie du
 * fil (`ecritureRedirigee`, shared/copie-a-la-demande.ts) : l'appel du modèle garde l'ancien chemin, seul
 * le résultat structuré du CLI (`tool_use_result.filePath`) dit le vrai. `annonce` tel quel sinon.
 */
export function cheminEcrit(annonce: string, resultat: unknown): string {
  const reel =
    typeof resultat === 'object' && resultat !== null
      ? (resultat as { filePath?: unknown }).filePath
      : undefined
  return typeof reel === 'string' && isAbsolute(annonce) && !memeCheminSurDisque(annonce, reel)
    ? reel
    : annonce
}

/**
 * Extrait le TEXTE d'un `tool_result` Claude, dont le `content` est soit une string, soit un
 * tableau de blocs `{ type: 'text', text }`. Pur → testable. Vide si rien d'exploitable.
 */
export function claudeToolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string'
          ? (block as { text: string }).text
          : ''
      )
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/**
 * Ce qu'un outil natif a REÇU, sous la forme que le détail d'un geste affiche : la commande nue
 * pour un shell (lisible telle qu'elle a été tapée), sinon tous les arguments en JSON indenté
 * (chemin, plage de lignes, motif, texte remplacé…). Pur → testable.
 */
export function argumentsLisiblesDeLOutil(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  if (typeof input.command === 'string') return input.command
  try {
    return Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : ''
  } catch {
    return ''
  }
}

/** Lignes dont l'outil d'édition revendique directement l'écriture ; jamais le stdout d'un shell. */
export function claudeWrittenLineFingerprints(
  input: Record<string, unknown> | undefined
): string[] {
  if (!input) return []
  const fingerprints: string[] = []
  const wholeContent = (value: unknown): void => {
    if (typeof value !== 'string') return
    fingerprints.push(...value.split(/\r?\n/).filter(Boolean).map(exactLineFingerprint))
  }
  wholeContent(input.content)
  if (typeof input.new_string === 'string') {
    fingerprints.push(
      ...addedLineFingerprints(
        typeof input.old_string === 'string' ? input.old_string : '',
        input.new_string
      )
    )
  }
  if (typeof input.new_source === 'string') {
    fingerprints.push(
      ...addedLineFingerprints(
        typeof input.old_source === 'string' ? input.old_source : '',
        input.new_source
      )
    )
  }
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (
        edit &&
        typeof edit === 'object' &&
        typeof (edit as { new_string?: unknown }).new_string === 'string'
      ) {
        const change = edit as { old_string?: unknown; new_string: string }
        fingerprints.push(
          ...addedLineFingerprints(
            typeof change.old_string === 'string' ? change.old_string : '',
            change.new_string
          )
        )
      }
    }
  }
  return fingerprints
}

/**
 * Un bloc image/document sans nom n'est PAS forcément « généré » : quand il arrive
 * d'un résultat d'outil (capture d'écran, lecture de fichier, analyse), le nommer
 * « généré » est un mensonge d'affichage. On dérive donc le libellé de l'outil réel,
 * et « généré » ne reste que pour une sortie directe du modèle (aucun outil).
 */
function untitledArtifactName(blockType?: string, tool?: string, sourcePath?: string): string {
  // Le fichier lu (`Read`) a un nom : c'est lui qu'on montre. « image-Read » ne faisait que
  // répéter le libellé « Image · Read » de la capsule, juste à côté.
  const fichier = sourcePath?.split(/[\\/]/).pop()?.trim()
  if (fichier) return fichier
  const isImage = blockType === 'image'
  const base = isImage ? 'image' : 'document'
  if (!tool) return isImage ? 'image-générée' : 'document-généré'
  if (/observe|capture|screenshot/i.test(tool)) return 'capture-écran'
  return base + '-' + tool
}

/** Images/documents structurés éventuellement remontés par Claude ou un résultat d'outil. */
export function claudeContentArtifacts(
  content: unknown,
  tool?: string,
  /** Fichier que l'outil a lu (`file_path` de `Read`), quand il y en a un. */
  sourcePath?: string
): ProviderArtifactCandidate[] {
  if (!Array.isArray(content)) return []
  const artifacts: ProviderArtifactCandidate[] = []
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') continue
    const block = entry as {
      type?: string
      name?: string
      filename?: string
      source?: { type?: string; media_type?: string; data?: string }
      file?: { name?: string; media_type?: string; data?: string }
    }
    if (
      (block.type === 'image' || block.type === 'document' || block.type === 'file') &&
      block.source?.type === 'base64' &&
      typeof block.source.data === 'string'
    ) {
      artifacts.push({
        name: block.name ?? block.filename ?? untitledArtifactName(block.type, tool, sourcePath),
        mimeType:
          block.source.media_type ??
          (block.type === 'image' ? 'image/png' : 'application/octet-stream'),
        encoding: 'base64',
        content: block.source.data,
        tool
      })
    } else if (block.file && typeof block.file.data === 'string') {
      artifacts.push({
        name: block.file.name ?? untitledArtifactName('file', tool, sourcePath),
        mimeType: block.file.media_type ?? 'application/octet-stream',
        encoding: 'base64',
        content: block.file.data,
        tool
      })
    }
  }
  return artifacts
}

function base64Fingerprint(content: string): string {
  return createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex')
}

const CHEMIN_D_IMAGE = /\.(png|jpe?g|webp|gif|bmp)$/i

class FichiersClaude {
  private readonly candidats: ProviderArtifactCandidate[] = []
  private readonly imagesEntree: Set<string>
  /**
   * Les captures de bureau caché, lues pendant que l'agent attend son image. Absentes tant qu'une lecture
   * est en route : le journal se lit alors sur place, jamais une liste trop vieille.
   */
  private capturesNotees?: ReadonlySet<string>
  private lectureDesCaptures = 0
  private imagesAttendues = 0

  constructor(
    attachments: readonly Attachment[],
    private readonly racine: string | undefined,
    private readonly diffuser: Diffuser
  ) {
    this.imagesEntree = new Set(
      attachments.filter((a) => a.kind === 'image').map((a) => base64Fingerprint(a.content))
    )
  }

  /** L'agent demande un fichier : si c'est une image, le journal des captures part se lire. */
  annoncer(sourcePath: string): void {
    if (!CHEMIN_D_IMAGE.test(sourcePath)) return
    this.imagesAttendues += 1
    this.lireLesCaptures()
  }

  private lireLesCaptures(): void {
    const lecture = ++this.lectureDesCaptures
    this.capturesNotees = undefined
    void capturesNoteesHorsFil().then((notees) => {
      if (lecture === this.lectureDesCaptures) this.capturesNotees = notees
    })
  }

  recevoir(content: unknown, model?: string, tool?: string, sourcePath?: string): void {
    if (tool === 'Read') {
      if (sourcePath && CHEMIN_D_IMAGE.test(sourcePath)) this.imagesAttendues -= 1
    } else if (tool && this.imagesAttendues > 0) {
      // Capture et ouverture demandées ensemble : l'outil qui vient de finir a pu noter cette image.
      this.lireLesCaptures()
    }
    const nouveaux = claudeContentArtifacts(content, tool, sourcePath).filter(
      (artifact) =>
        !artifact.mimeType?.startsWith('image/') ||
        artifact.encoding !== 'base64' ||
        artifact.content === undefined ||
        !this.imagesEntree.has(base64Fingerprint(artifact.content))
    )
    if (!nouveaux.length) return
    // Capture d'un bureau caché ouverte par `Read` : le modèle la voit, l'onglet Bureaux cachés
    // montre le bureau en direct ; le fil ne la recopie pas. Demandé seulement quand il y a de quoi
    // l'afficher, sur le journal lu à l'ouverture (`annoncer`) : le lire ici, en bloquant, à chaque
    // fichier ouvert a figé la fenêtre 8 puis 10 s d'un coup (`gels.jsonl`, 2026-12-22).
    if (tool === 'Read' && estCaptureDeBureauCache(sourcePath, undefined, this.capturesNotees))
      return
    this.candidats.push(...nouveaux)
    // Publier à l'endroit où l'image a été lue, avant le texte qui la suit.
    const artifacts = normalizeProviderArtifacts(nouveaux, {
      provider: 'claude',
      model,
      workspaceRoot: this.racine
    })
    if (artifacts.length) this.diffuser({ delta: '', artifacts })
  }

  rassembler(preuves: ExecutionEvidence[], model?: string): SendResult['artifacts'] {
    const contexte = { provider: 'claude', model, workspaceRoot: this.racine }
    const images = normalizeProviderArtifacts(this.candidats, contexte)
    const fichiers = artifactsFromExecutionEvidence(preuves, contexte)
    const uniques = [...images, ...fichiers].filter(
      (item, index, tous) => tous.findIndex((candidat) => candidat.id === item.id) === index
    )
    return uniques.length ? uniques : undefined
  }
}

interface AppelOutil {
  name: string
  command: string
  filePath: string
  /** Dossier et motif d'une recherche (Grep/Glob) : ce qu'elle a fouillé, pas un fichier touché. */
  searchPath: string
  pattern: string
  writtenLineFingerprints: string[]
  /** Heure de depart : la ligne de FIN d'action porte sa duree (frise C3 du bloc Actions). */
  startedAt: number
  /** Arguments ENTIERS de l'appel, tels que le detail du geste les montre (`statusDetail`). */
  envoye: string
  input?: Evenement
  messageId?: string
}

interface DossiersClaude {
  racine?: string
  dossierDuTour?: string
}

/** Le retour de l'appel n'est qu'un accusé : la commande tourne encore. */
const rendAvantSaFin = (shell: AppelShell): boolean => shell.enFond || shell.basculee === true

function preuveDeLOutil(
  call: AppelOutil,
  part: RetourOutil,
  appelShell: AppelShell | undefined,
  issueDuShell: IssueDuTerminal,
  { racine, dossierDuTour }: DossiersClaude
): ExecutionEvidence {
  const outputEntier = issueDuShell.sortie
  const output = outputEntier.slice(-20_000)
  const isFile = Boolean(call.filePath)
  return {
    type: call.name,
    kind: claudeToolEvidenceKind(call.name, call.command),
    status: part.is_error ? 'failed' : 'completed',
    ok: part.is_error !== true,
    summary: `${call.name} ${call.command}`.trim(),
    // Champs STRUCTURÉS (parité avec Codex) : chemin pour une édition, commande + stdout sinon.
    ...(isFile
      ? {
          path: call.filePath,
          paths: [claudeEvidencePath(call.filePath, racine ?? process.cwd())],
          ...(call.writtenLineFingerprints.length > 0
            ? { writtenLineFingerprints: call.writtenLineFingerprints }
            : {})
        }
      : call.command
        ? { command: call.command }
        : {}),
    ...(output ? { stdout: output, outputChars: outputEntier.length } : {}),
    ...(call.searchPath ? { searchPath: call.searchPath } : {}),
    ...(call.pattern ? { pattern: call.pattern } : {}),
    ...(call.name === 'Bash' && appelShell
      ? testsDeLAppelShell(appelShell.commande, issueDuShell, {
          enFond: rendAvantSaFin(appelShell),
          at: Date.now(),
          ...(dossierDuTour === undefined ? {} : { dossierDuTour })
        })
      : {})
  }
}

/** Les commandes qui passent par la file des tests du poste (`scripts/places-de-tests.mjs`). */
const LANCE_DES_TESTS = /vitest|\bnpm (?:run )?test/u

class OutilsClaude {
  private readonly appels = new Map<string, AppelOutil>()
  private readonly coupeBoucle = creerCoupeBoucle()
  readonly preuves: ExecutionEvidence[] = []
  /** Commandes de fond encore ouvertes : leur trace attend le vrai code de sortie. */
  private readonly enAttente = new Map<string, { preuve: ExecutionEvidence; commande: string }>()

  constructor(
    private readonly session: SessionClaude,
    private readonly taches: TachesClaude,
    private readonly fichiers: FichiersClaude,
    private readonly dossiers: DossiersClaude,
    private readonly effets: EffetsClaude
  ) {}

  commencer(
    id: string,
    name: string,
    input: Evenement | undefined,
    messageId?: string,
    dossierDuShell?: string
  ): void {
    // Les étapes du tour ne prouvent aucune action sur les fichiers.
    if (estOutilDEtapes(name)) {
      for (const status of this.session.etapes.appel(id, name, input))
        this.effets.diffuser({ delta: '', status })
      return
    }
    const filePath = String(input?.file_path ?? '')
    const command = String(input?.command ?? filePath)
    const recherche = /^(Grep|Glob)$/i.test(name)
    if (name === 'Read') this.fichiers.annoncer(filePath)
    const cibleArret = this.taches.appel(id, name, input, dossierDuShell)
    this.appels.set(id, {
      name,
      command,
      filePath,
      input,
      messageId: messageId || undefined,
      searchPath: recherche ? String(input?.path ?? '') : '',
      pattern: recherche ? String(input?.pattern ?? '') : '',
      writtenLineFingerprints: claudeWrittenLineFingerprints(input),
      startedAt: Date.now(),
      envoye: argumentsLisiblesDeLOutil(input)
    })
    const cibleEntiere = filePath || command || cibleArret
    const cible = cibleEntiere.slice(0, 120)
    this.effets.diffuser({
      delta: '',
      status: `${name}${cible ? ` · ${cible}` : ''}`,
      ...(cible.length < cibleEntiere.length ? { statusTarget: cibleEntiere } : {})
    })
  }

  progression(o: Evenement): void {
    const elapsed = Number(o['elapsed_time_seconds'])
    if (!Number.isFinite(elapsed) || elapsed <= 0) return
    const outil = typeof o['tool_name'] === 'string' && o['tool_name'] ? o['tool_name'] : 'outil'
    const idProgress = typeof o['tool_use_id'] === 'string' ? o['tool_use_id'] : ''
    let cibleBattement = idProgress ? (this.appels.get(idProgress)?.command ?? '') : ''
    if (!cibleBattement) {
      // Le CLI n'attache pas toujours l'id : on retombe sur le DERNIER appel encore ouvert qui
      // porte ce nom d'outil — c'est celui dont on attend le resultat.
      for (const call of this.appels.values()) {
        if (call.name === outil && call.command) cibleBattement = call.command
      }
    }
    const cibleLisible = resumerCommandeDeFond(cibleBattement)
    const avancement = cibleBattement ? avancementDepuisCommande(cibleBattement) : null
    const attente = LANCE_DES_TESTS.test(cibleBattement)
      ? attenteDeLaCommande(this.session.fil, cibleBattement)
      : null
    const detail = [attente, cibleLisible, avancement].filter(Boolean).join(' - ')
    this.effets.diffuser({
      delta: '',
      status: detail
        ? `${outil} en cours - ${dureeLisible(elapsed)} - ${detail}`
        : `${outil} en cours - ${dureeLisible(elapsed)}`,
      statusTarget: cibleLisible || undefined
    })
  }

  recevoirResultats(o: Evenement): void {
    const msg = o.message as { content?: RetourOutil[] } | undefined
    if (!Array.isArray(msg?.content)) return
    const retours = msg.content.filter((part) => part?.type === 'tool_result')
    // Un résultat structuré appartient au message entier. Ne pas l'attribuer au hasard.
    const structure = retours.length === 1 ? o.tool_use_result : undefined
    for (const part of retours) {
      if (part.tool_use_id) this.terminer(part.tool_use_id, part, structure)
    }
  }

  private terminer(id: string, part: RetourOutil, structure: unknown): void {
    const erreur = part.is_error === true
    const shell = this.taches.retour(id, erreur)
    const sortie = claudeToolResultText(part.content)
    const etapes = this.session.etapes.resultat(id, erreur, structure, sortie)
    if (etapes) {
      for (const status of etapes) this.effets.diffuser({ delta: '', status })
      return
    }
    const appel = this.appels.get(id)
    if (!appel) return
    this.appels.delete(id)
    this.signalerFin(appel, part, sortie)
    const motif = this.coupeBoucle.observer(
      appel.name,
      appel.input,
      erreur,
      sortieComparable(part.content),
      appel.messageId
    )
    if (motif) {
      this.effets.diffuser({ delta: '', status: motif })
      this.effets.interrompre(erreurDeBoucle(motif))
    }
    const ecrit = cheminEcrit(appel.filePath, structure)
    this.conserverPreuve(
      id,
      ecrit === appel.filePath ? appel : { ...appel, filePath: ecrit, command: ecrit },
      part,
      sortie,
      shell
    )
  }

  private signalerFin(call: AppelOutil, part: RetourOutil, outputEntier: string): void {
    const dureeOutil = dureeLisible((Date.now() - call.startedAt) / 1000)
    this.effets.diffuser({
      delta: '',
      status: `${call.name} ${part.is_error ? 'échoué' : 'terminé'} - ${dureeOutil}`,
      // Le détail du geste voyage avec sa ligne de fin : c'est elle qui l'écrit dans la trace.
      statusDetail: { envoye: call.envoye, retour: outputEntier }
    })
    // ACTION ROUGE : son message d'erreur la suit dans le journal d'actions, que le fil
    // sauvegarde et dessine sous la ligne rouge — aucun appel au modèle. Masqué
    // comme la trace (`redactTrace`) : une sortie en échec peut recopier un secret.
    const ligneErreur = part.is_error
      ? ligneDErreurDAction(call.name, String(redactTrace(outputEntier)))
      : undefined
    if (ligneErreur) this.effets.diffuser({ delta: '', status: ligneErreur })
  }

  /**
   * UN TEST LANCÉ EN FOND COMPTE À SA FIN. Sinon le lancer à part obligeait à le rejouer au premier
   * plan pour qu'il prouve quelque chose, donc à l'attendre deux fois. Le code vient de la notification
   * du CLI ; la sortie n'y est pas, donc un test derrière un tube reste non compté.
   */
  finirEnFond(toolUseId: string, resume: string): void {
    const attente = this.enAttente.get(toolUseId)
    if (!attente) return
    this.enAttente.delete(toolUseId)
    const code = codeDeSortieDeFond(resume)
    if (code === null) return
    const { preuve, commande } = attente
    const lus = testsDeLAppelShell(
      commande,
      { codeDeSortie: code, sortie: '' },
      { enFond: false, at: Date.now(), dossierDuTour: this.dossiers.dossierDuTour }
    )
    delete preuve.testsNonComptes
    Object.assign(preuve, lus, { ok: code === 0, status: code === 0 ? 'completed' : 'failed' })
    if (!lus.testsLus) return
    const tests = lus.testsLus.map(({ at: _at, ...test }) => test)
    this.effets.diffuser({ delta: '', testsDuTerminal: tests })
  }

  private conserverPreuve(
    id: string,
    appel: AppelOutil,
    part: RetourOutil,
    sortie: string,
    shell: AppelShell | undefined
  ): void {
    const issue = {
      codeDeSortie: codeDeSortieDuResultatClaude(part.is_error === true, sortie),
      sortie
    }
    // Un Bash en arrière-plan n'a encore rendu que son accusé de démarrage : voir `finirEnFond`.
    if (appel.name === 'Bash' && shell && !rendAvantSaFin(shell)) {
      const tests = testsDuTerminal(shell.commande, issue, this.dossiers.dossierDuTour)
      if (tests.length) this.effets.diffuser({ delta: '', testsDuTerminal: tests })
    }
    this.fichiers.recevoir(part.content, this.session.modele, appel.name, appel.filePath)
    const preuve = preuveDeLOutil(appel, part, shell, issue, this.dossiers)
    this.preuves.push(preuve)
    if (shell && rendAvantSaFin(shell) && !part.is_error)
      this.enAttente.set(id, { preuve, commande: shell.commande })
  }
}

interface EffetsClaude {
  diffuser: Diffuser
  tenirEnVie: () => void
  armerFin: () => void
  interrompre: (erreur: Error) => void
}

interface OptionsDuFlux {
  opts: SendOptions
  droit?: DroitFast
  workflow: boolean
  configDesEtapes: NodeJS.ProcessEnv
  attachments?: Attachment[]
  dossierDuTour?: string
}

/** Le même lecteur sert au tuyau direct et au journal récupérable du processus. */
export class FluxClaude {
  private readonly session: SessionClaude
  private readonly reponse: ReponseClaude
  private readonly fichiers: FichiersClaude
  private readonly outils: OutilsClaude
  private readonly taches = new TachesClaude()
  private readonly chantiers = new SuiviDesChantiers()
  private readonly chantiersSignales = new Set<string>()
  private readonly texteEnDirect: boolean
  private readonly dossierDeReprise?: string
  private derniereTentative?: { attempt: number; maxRetries: number; status: string }
  private reliquat = ''
  erreur: Error | null = null

  constructor(
    options: OptionsDuFlux,
    private readonly effets: EffetsClaude
  ) {
    const { opts, droit, workflow, configDesEtapes, attachments, dossierDuTour } = options
    const racine = opts.execution?.cwd
    this.texteEnDirect = Boolean(opts.texteEnDirect)
    this.dossierDeReprise = opts.claude?.relancerTachesDeFond ? dossierDuTour : undefined
    this.session = new SessionClaude(opts, droit, workflow, configDesEtapes)
    this.reponse = new ReponseClaude(effets.diffuser)
    this.fichiers = new FichiersClaude(attachments ?? [], racine, effets.diffuser)
    this.outils = new OutilsClaude(
      this.session,
      this.taches,
      this.fichiers,
      { racine, dossierDuTour },
      effets
    )
  }

  get sessionAMasquer(): string | undefined {
    return this.session.sessionAMasquer
  }

  get preuves(): ExecutionEvidence[] {
    return this.outils.preuves
  }

  get modele(): string | undefined {
    return this.session.modele
  }

  get reponseRecue(): boolean {
    return this.session.resultatRecu && this.reponse.texte.trim().length > 0
  }

  lire(texte: string): void {
    this.reliquat += texte
    let nl: number
    while ((nl = this.reliquat.indexOf('\n')) >= 0) {
      const ligne = this.reliquat.slice(0, nl)
      this.reliquat = this.reliquat.slice(nl + 1)
      this.lireLigne(ligne)
    }
  }

  terminerLecture(): void {
    this.lireLigne(this.reliquat)
    this.reliquat = ''
    // Sans résultat du CLI, le texte synthétique est le seul diagnostic.
    this.reponse.diffuserDiagnostic()
  }

  private lireLigne(brut: string): void {
    const ligne = brut.trim()
    if (!ligne) return
    let o: Evenement
    try {
      o = JSON.parse(ligne) as Evenement
    } catch {
      // La sortie peut contenir du bruit ou un dernier objet tronqué.
      return
    }
    if (!o || typeof o !== 'object') return
    try {
      this.handleEvent(o)
    } catch (error) {
      // Une panne de traitement doit rejeter cet appel, sans sortir du gestionnaire
      // de stdout ni faire passer une réponse partielle pour une réussite.
      this.effets.interrompre(error instanceof Error ? error : new Error(String(error)))
    }
  }

  handleEvent(o: Evenement): void {
    if (o.type === 'system' && o.subtype === 'init') this.session.initialiser(o)
    this.observerActivite(o)
    // Un chantier doit avoir la priorité sur les notifications de ses sous-tâches.
    const chantier = this.chantiers.recevoir(o, Date.now())
    this.statuts(chantier.lignes)
    if (this.chantiers.ouvert()) this.effets.tenirEnVie()
    if (chantier.absorbe) return
    switch (o.type) {
      case 'system':
        return this.systeme(o)
      case 'tool_progress':
        return this.outils.progression(o)
      case 'stream_event':
        return this.reponse.recevoirDelta(o.event, this.texteEnDirect)
      case 'assistant':
        return this.assistant(o.message as MessageAssistant | undefined, o)
      case 'user':
        return this.outils.recevoirResultats(o)
      case 'result':
        return this.resultat(o)
    }
  }

  /** Seul l'agent du tour compte : ni un sous-agent, ni un message fabriqué par le CLI. */
  private observerActivite(o: Evenement): void {
    if (o.parent_tool_use_id) return
    const debut = o.event as { type?: string; message?: MessageAssistant } | undefined
    const msg =
      o.type === 'assistant'
        ? (o.message as MessageAssistant | undefined)
        : o.type === 'stream_event' && debut?.type === 'message_start'
          ? debut.message
          : undefined
    if (!msg || msg.model === '<synthetic>') return
    const appelle =
      Array.isArray(msg.content) && msg.content.some((bloc) => bloc?.type === 'tool_use')
    this.taches.activite(msg.id, appelle)
  }

  private statuts(lignes: readonly string[]): void {
    for (const status of lignes) this.effets.diffuser({ delta: '', status })
  }

  private systeme(o: Evenement): void {
    if (o.subtype === 'api_retry') this.tentative(o)
    if (o.subtype === 'task_updated') this.taches.miseAJour(o)
    if (o.subtype === 'task_started' || o.subtype === 'task_notification') {
      const status = this.taches.notification(o, this.effets.tenirEnVie)
      this.effets.diffuser({ delta: '', status })
      if (o.subtype === 'task_notification')
        this.outils.finirEnFond(String(o.tool_use_id ?? ''), String(o.summary ?? ''))
    }
  }

  private tentative(o: Evenement): void {
    const attempt = Number(o['attempt'] ?? 0)
    const maxRetries = Number(o['max_retries'] ?? 0)
    const delayMs = Number(o['retry_delay_ms'] ?? 0)
    const status = o['error_status'] ? ` ${String(o['error_status'])}` : ''
    this.derniereTentative = {
      attempt,
      maxRetries,
      status: String(o['error_status'] ?? o['error'] ?? '')
    }
    const note =
      `API${status} ${String(o['error'] ?? 'indisponible')} — nouvelle tentative ` +
      `${attempt}/${maxRetries}${delayMs ? ` dans ${(delayMs / 1000).toFixed(1)}s` : ''}`
    this.effets.diffuser({ delta: '', status: note })
  }

  private assistant(msg: MessageAssistant | undefined, o: Evenement): void {
    if (!msg) return
    this.session.observerAppel(msg, this.effets.diffuser)
    if (!Array.isArray(msg.content)) return
    this.fichiers.recevoir(msg.content, this.modele)
    for (const bloc of msg.content) {
      if (!bloc) continue
      if (bloc.type === 'tool_use' && bloc.id && bloc.name) {
        const dossierDuShell =
          bloc.name === 'Bash' ? dossierDuShellPourAppel(o, bloc.id) : undefined
        this.outils.commencer(bloc.id, bloc.name, bloc.input, msg.id, dossierDuShell)
      } else this.reponse.recevoirBloc(bloc, msg)
    }
  }

  private resultat(o: Evenement): void {
    if (!this.session.commencerResultat(o)) return
    const finDeChantier = this.chantiers.resultatRecu(o)
    this.armerFinSiPossible()
    this.reponse.cloreTour(o, finDeChantier)
    if (finDeChantier) this.signalerChantiersFinis()
    for (const nom of this.chantiers.chantiersCoupes())
      this.reponse.ajouter(avisDeChantierPrecedent(nom))
    this.taches.clore(this.reponse, this.dossierDeReprise)
    const usage = this.session.comptabiliser(o)
    if (o.is_error === true) {
      if (usage && this.reponse.recupererCommande(o)) return
      this.erreur = this.session.erreur(o, usage)
    } else if (!usage) {
      this.erreur = new Error('claude result usage invalide ou incomplet')
    }
  }

  private signalerChantiersFinis(): void {
    for (const chantier of this.chantiers.instantanes()) {
      if (chantier.statut === 'en-cours' || this.chantiersSignales.has(chantier.id)) continue
      this.chantiersSignales.add(chantier.id)
      const avis = avisDeFinDeChantier(chantier)
      if (avis) this.reponse.ajouter(avis)
    }
  }

  private armerFinSiPossible(): void {
    if (
      this.session.resultatRecu &&
      !this.chantiers.attendUnResultat() &&
      !this.taches.surveillances.size
    )
      this.effets.armerFin()
  }

  get suiviEnCours(): boolean {
    return this.chantiers.ouvert() || this.taches.surveillances.size > 0
  }

  couperSurveillanceExpiree(silenceMs: number, limiteMs: number): boolean {
    if (!this.taches.surveillances.size || silenceMs <= limiteMs) return false
    this.taches.surveillances.clear()
    this.effets.diffuser({ delta: '', status: 'surveillance sans fin - arretee par Autowin' })
    this.armerFinSiPossible()
    return true
  }

  battement(): void {
    this.statuts(this.chantiers.battement(Date.now()))
  }

  fermerLesChantiers(statut: 'echec' | 'arrete'): void {
    this.statuts(this.chantiers.clore(statut, Date.now()))
  }

  signalerChantiersCoupes(): void {
    const coupes = this.chantiers.chantiersSansReponse()
    if (!coupes.length) return
    this.fermerLesChantiers('echec')
    const avis = this.erreur ? '' : coupes.map(avisDeChantierCoupe).join('')
    if (avis) this.reponse.ajouter(avis)
  }

  erreurSansReponse(): Error | null {
    const lastRetry = this.derniereTentative
    if (this.session.resultatRecu || this.reponse.texte || !lastRetry) return null
    return new Error(
      `API Claude surchargée (${lastRetry.status || '529'}) — abandon après ` +
        `${lastRetry.attempt}/${lastRetry.maxRetries} tentatives, aucune réponse. Réessayez.`
    )
  }

  bilan(systemInjected: boolean, contexte?: SendResult['contexte']): SendResult {
    const tachesDeFondARelancer = this.taches.aRelancer
    return {
      text: this.reponse.texte,
      provider: 'claude',
      sessionId: this.session.sessionId,
      systemInjected,
      usage: this.session.usage,
      ...(contexte ? { contexte } : {}),
      executionEvidence: this.preuves.length ? this.preuves : undefined,
      thinking: this.reponse.thinking,
      model: this.modele,
      artifacts: this.fichiers.rassembler(this.preuves, this.modele),
      ...(tachesDeFondARelancer.length ? { tachesDeFondARelancer } : {})
    }
  }
}
