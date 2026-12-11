import { splitInputTokens } from './cost-estimate'
import type { TokenUsage } from './token-usage'

/**
 * LA JAUGE DE CONTEXTE — ce que le fil OCCUPE, et non ce qu'il a coute.
 *
 * Autowin comptait le cout du contexte jusqu'au detail cache-read / cache-creation / fresh, le
 * remontait au ledger et a Observatory, et ne disait NULLE PART ce que la fenetre portait. Un fil
 * pouvait s'approcher de la saturation sans qu'un seul ecran ne l'indique, et la seule reponse a
 * la saturation etait une troncature brute des quarante derniers messages, muette
 * (`chat-turn-messages.ts:62`). Une depense observee, jamais un etat gouverne.
 *
 * NUMERATEUR : `inputTokens` du DERNIER tour -- exactement ce que le modele vient de recevoir, donc
 * l'occupation reelle. Surtout PAS la somme des tours : le prefixe est renvoye a chaque appel, une
 * somme le compterait autant de fois qu'il y a eu de tours et rendrait une jauge absurde.
 *
 * DENOMINATEUR : la fenetre du modele servi. C'est la seule donnee qui manquait -- et la seule
 * qu'on ne peut pas calculer, seulement COPIER de sa source.
 */

/** Une fenetre de contexte declaree, avec la source qui l'etablit. */
export interface ContextWindow {
  /** Motif cherche dans l'identifiant de modele, en minuscules. */
  readonly match: string
  /** Provider qui sert ce modele : un identifiant tiers n'herite pas d'une fenetre Anthropic. */
  readonly provider: string
  readonly tokens: number
  /** D'ou vient ce nombre. Une fenetre sans source n'a rien a faire dans cette table. */
  readonly source: string
}

/**
 * LES FENETRES CONNUES — et rien d'autre.
 *
 * Meme discipline que `MODEL_RATES` dans `cost-estimate.ts`, pour la meme raison : « un montant
 * invente est pire qu'un montant absent ». Chaque fenetre porte la source qui l'etablit, et un
 * modele absent de cette table rend une jauge ABSENTE, jamais un pourcentage calcule sur une
 * taille supposee. La table couvre les QUATRE providers reellement servis (`main/models.ts`) :
 * les fenetres differant d'un facteur cinq entre eux (200 k a 1 M), appliquer 200 k partout
 * affichait « sature » a 20 % sur Gemini.
 *
 * Un modele reellement servi a 200 k doit garder SON entree, placee avant le motif generique de
 * sa famille (cas de `haiku-4-5`) : supposer 1 M la ou le modele en sert 200 k afficherait 12 %
 * pour un fil en realite sature. (Ce paragraphe disait que la longue fenetre de Sonnet n'etait pas
 * declaree : faux depuis le 2026-03-13, corrige le 2026-11-05.)
 */
export const CONTEXT_WINDOWS: readonly ContextWindow[] = [
  // Anthropic — toute la famille servie par le CLI (`model-aliases.ts` : opus, sonnet, haiku,
  // fable) plus `mythos`, present dans MODEL_RATES et jusqu'ici SANS fenetre : un modele
  // reellement servi n'affichait donc aucune jauge.
  // OPUS : 1 M. NE REMETS PAS 200_000 ICI.
  //
  // Tranche par l'utilisateur TROIS fois (puis un fil du 2026-09-05, ou il a
  // du le redire une troisieme fois). Le champ avait deja fait l'aller-retour : chaque passage
  // relisait le commentaire qui defendait 200 k, concluait « aucune source publique ne l'etablit »
  // et ANNULAIT la decision. Ce commentaire-la n'etait pas une garde, il etait la CAUSE de la
  // recidive — il transformait une preference tranchee en anomalie a corriger. Les tests de
  // `context-gauge.test.ts` figeaient la meme valeur et la rendaient carrement inapplicable : ils
  // prennent desormais `sonnet` comme modele d'exemple a 200 k, et opus porte son assertion propre.
  //
  // LA SOURCE EXISTE, et les passages qui l'ont niee ne l'avaient simplement pas cherchee :
  // Anthropic a rendu la fenetre 1 M GENERALEMENT DISPONIBLE le 2026-03-13 pour Opus et Sonnet, au
  // tarif standard, sans en-tete de beta. L'utilisateur avait donc raison les trois fois, et
  // « aucune source ne l'etablit » etait un raisonnement tenu a la place d'une verification.
  //
  // HAIKU, FABLE, MYTHOS : 1 M aussi (2026-11-05). Les fiches modèles Anthropic
  // (platform.claude.com/docs/en/models/overview et les pages haiku-5-5, fable-5, fable-5-1,
  // mythos-5-1) donnent « Context window: 1M tokens » à toute la gamme courante ; le CLI le
  // confirme (`contextWindow: 1000000` pour `claude-haiku-5-5` dans 318 sorties de run). Les
  // déclarer à 200 k faisait compacter le CLI vers 170 k au lieu de 850 k.
  // Seul HAIKU 4.5 reste à 200 k (page models/haiku-4-5/overview) : son entrée passe AVANT
  // `haiku`, la recherche prenant le premier motif contenu dans l'identifiant.
  { match: 'haiku-4-5', provider: 'claude', tokens: 200_000, source: 'Anthropic — platform.claude.com/docs/en/models/haiku-4-5/overview : Context window 200K tokens (lu le 2026-11-05)' },
  { match: 'opus', provider: 'claude', tokens: 1_000_000, source: 'Anthropic — 1M généralement disponible depuis 2026-03-13 (Opus/Sonnet), tarif standard' },
  { match: 'sonnet', provider: 'claude', tokens: 1_000_000, source: 'Anthropic — 1M généralement disponible depuis 2026-03-13 (Opus/Sonnet), tarif standard' },
  { match: 'haiku', provider: 'claude', tokens: 1_000_000, source: 'Anthropic — platform.claude.com/docs/en/models/overview : Claude Haiku 5.5, Context window 1M tokens (lu le 2026-11-05)' },
  { match: 'fable', provider: 'claude', tokens: 1_000_000, source: 'Anthropic — platform.claude.com/docs/en/models/fable-5/overview et fable-5-1 : Context window 1M tokens (lu le 2026-11-05)' },
  { match: 'mythos', provider: 'claude', tokens: 1_000_000, source: 'Anthropic — platform.claude.com/docs/en/models/mythos-5-1/overview : Context window 1M tokens, mêmes specs que Fable (lu le 2026-11-05)' },
  // OpenAI / Codex — `gpt-6` AVANT `luna`, dont le motif le prendrait sinon pour un GPT-5. 272 k est
  // la fenetre que le CLI 0.166 declare pour ce modele (`context_window`, mesure le 2026-10-31)
  // C'est aussi le seuil du tarif normal sur la grille OpenAI.
  { match: 'gpt-6', provider: 'codex', tokens: 272_000, source: 'CLI Codex 0.166 — context_window du catalogue du compte' },
  // La famille GPT-5 sert 400 k de contexte d'entree. Les noms internes
  // (`sol`, `terra`, `luna`, cf. MODEL_RATES) sont declares en plus du motif generique, car le
  // catalogue live rend aussi des ids sans `gpt-5` en prefixe.
  { match: 'sol', provider: 'codex', tokens: 400_000, source: 'OpenAI — famille GPT-5, contexte 400k' },
  { match: 'terra', provider: 'codex', tokens: 400_000, source: 'OpenAI — famille GPT-5, contexte 400k' },
  { match: 'luna', provider: 'codex', tokens: 400_000, source: 'OpenAI — famille GPT-5, contexte 400k' },
  { match: 'gpt-5', provider: 'codex', tokens: 400_000, source: 'OpenAI — famille GPT-5, contexte 400k' },
  // Google — les lignes Gemini (via agy aujourd'hui, et l'ancien moteur `gemini` conservé pour
  // relire l'historique) annoncent 1 M de contexte d'entrée.
  { match: 'gemini', provider: 'agy', tokens: 1_000_000, source: 'Google — Gemini 4 / Pro / Flash via agy, contexte 1M' },
  { match: 'gemini', provider: 'gemini', tokens: 1_000_000, source: 'Google — Gemini Pro/Flash, contexte 1M' },
  // Moonshot — Kimi for Coding, 256 k.
  { match: 'kimi', provider: 'kimi', tokens: 256_000, source: 'Moonshot — Kimi, contexte 256k' }
]

/** Palier de remplissage. Nomme ICI, pour que la vue peigne sans avoir a decider. */
export type ContextGaugeLevel = 'ok' | 'tendu' | 'critique'

export interface ContextGauge {
  /** Tokens reellement envoyes au dernier tour — NON borne, le depassement reste lisible. */
  readonly used: number
  readonly limit: number
  /** Part occupee, bornee a 1 : une barre ne depasse pas son cadre, le fait reste dans `used`. */
  readonly ratio: number
  readonly level: ContextGaugeLevel
  /** Part relue du cache : ce contexte occupe la fenetre sans avoir ete repaye. */
  readonly cacheRead: number
  /** Part payee plein tarif a ce tour. */
  readonly fresh: number
  /**
   * Heure ou l'ecran a recu cette occupation (ms). Le panneau « Contexte » dit l'heure de sa
   * mesure : sans celle-ci, il ne pouvait citer que la partie fixe, prise au DEBUT du tour.
   * Absente d'une jauge memorisee avant ce champ.
   */
  readonly mesureLe?: number
}

/** Au-dela, le fil est TENDU : il reste de la place, elle ne durera pas. */
const SEUIL_TENDU = 0.6
/** Au-dela, CRITIQUE : la prochaine reponse longue peut ne plus tenir. */
const SEUIL_CRITIQUE = 0.85

/**
 * La fenetre declaree pour un modele, ou `undefined` si aucune source ne la couvre.
 *
 * EXPORTEE parce que le seuil d'auto-compactage envoye au CLI (`providers/claude.ts`) doit venir de
 * CETTE table et d'aucune autre : un nombre recopie la-bas divergerait de celui-ci au prochain
 * modele publie, et l'app compacterait sur une taille qu'elle n'affiche plus.
 */
export function contextWindowFor(
  model: string | undefined,
  provider?: string
): ContextWindow | undefined {
  if (!model) return undefined
  const cle = model.toLowerCase()
  const servi = provider?.toLowerCase()
  return CONTEXT_WINDOWS.find(
    (fenetre) =>
      cle.includes(fenetre.match) && (servi === undefined || servi.includes(fenetre.provider))
  )
}

/**
 * La jauge, ou `undefined` quand on ne SAIT pas.
 *
 * Deux absences distinctes, toutes deux rendues `undefined` plutot que 0 % : fenetre inconnue, et
 * entree non mesuree. Une jauge a zero se lit « ce fil est vide » — une affirmation, la ou la
 * verite est « on l'ignore ».
 */
export function contextGauge(usage: TokenUsage): ContextGauge | undefined {
  const fenetre = contextWindowFor(usage.model, usage.provider)
  if (!fenetre) return undefined
  const used = usage.inputTokens
  if (typeof used !== 'number' || !Number.isFinite(used) || used <= 0) return undefined
  const ratio = Math.min(1, used / fenetre.tokens)
  const { fresh, cacheRead } = splitInputTokens(usage)
  return {
    used,
    limit: fenetre.tokens,
    ratio,
    level: ratio >= SEUIL_CRITIQUE ? 'critique' : ratio >= SEUIL_TENDU ? 'tendu' : 'ok',
    cacheRead,
    fresh
  }
}

/**
 * LA JAUGE A ZERO D'UN FIL NEUF — demande utilisateur du 2026-09-08.
 *
 * `contextGauge` rend `undefined` tant qu'aucun tour n'a ete mesure, et l'en-tete n'affichait donc
 * RIEN a l'ouverture d'une conversation : la barre apparaissait d'un coup apres le premier tour.
 * Ici l'ignorance n'existe pas — un fil sans aucun tour porte reellement 0 token. La seule
 * inconnue restante est la FENETRE : sans modele reconnu, on ne rend toujours rien.
 */
export function jaugeVide(model?: string, provider?: string): ContextGauge | undefined {
  const fenetre = contextWindowFor(model, provider)
  if (!fenetre) return undefined
  return { used: 0, limit: fenetre.tokens, ratio: 0, level: 'ok', cacheRead: 0, fresh: 0 }
}

/**
 * LA DEMANDE DE COMPACTION — un message adresse a l'agent, pas une troncature muette.
 *
 * Ce depot n'a AUCUNE mecanique de compaction cote moteur : la seule reponse a la saturation etait
 * la troncature brute des quarante derniers messages (`chat-turn-messages.ts`). Inventer ici un
 * elagage silencieux ferait disparaitre du contexte sans trace. Le bouton envoie donc un TOUR
 * normal, visible dans le fil et journalise comme tout autre message : l'agent produit le resume,
 * et c'est ce resume qui porte le fil ensuite.
 */
/**
 * FAUT-IL COMPACTER TOUT SEUL ?
 *
 * Le palier `critique` etait calcule, peint... et n'agissait pas : la compaction attendait un CLIC.
 * Un palier qui n'entraine rien est une decoration — au moment ou il s'allume, il reste par
 * definition tres peu de place, donc c'est exactement le moment ou personne n'a le temps de lire
 * une barre de couleur.
 *
 * Fonction PURE, ici et pas dans la vue, pour que la regle se teste sans monter un composant.
 * Trois refus, chacun pour une raison distincte :
 *   - pas de jauge : on ne SAIT pas, on n'agit pas sur une ignorance ;
 *   - palier non critique : `tendu` laisse encore de la marge, compacter la gaspillerait ;
 *   - le dernier message est DEJA la demande de compaction : sans ce garde-fou, un fil sature
 *     relancerait la compaction a chaque tour, en boucle, aux frais de l'utilisateur.
 */
export function doitCompacterAutomatiquement(
  jauge: ContextGauge | undefined,
  dernierMessageUtilisateur?: string
): boolean {
  if (!jauge || jauge.level !== 'critique') return false
  return (dernierMessageUtilisateur ?? '').trim() !== COMPACT_REQUEST
}

export const COMPACT_REQUEST =
  'Compacte ce fil : produis un resume dense et autonome de la conversation jusqu ici — objectif ' +
  'poursuivi, decisions prises et leurs raisons, fichiers et artefacts touches, preuves obtenues, ' +
  'et le reste a faire. Ecris-le pour qu un agent qui n aurait PAS lu les messages precedents ' +
  'puisse reprendre le travail a partir de ce seul message. N execute aucune autre action.'
