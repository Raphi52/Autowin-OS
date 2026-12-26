import type { SuggestionGroup } from './scout-suggestions'
import { lireMessageDuRun } from '../../../shared/message-du-run'
import { runLabelFromPath } from '../../../shared/orchestration-outcome'

/**
 * Rend cliquables les reponses d'une question posee par le modele.
 *
 * Pourquoi une commande DECLAREE plutot qu'une lecture du texte : mesure du 2026-08-10 sur les
 * 883 conversations de l'instance canary — le modele ne liste pas ses options, il termine en prose
 * (« Veux-tu que je le fasse ? »). Une heuristique sur les puces de fin de message proposait comme
 * reponses cliquables des resultats de tests (`589/589 tests verts`), des lignes d'erreur et des
 * chemins de fichiers — sur 3 echantillons sur 4. Cliquer dessus aurait renvoye ces textes comme
 * prompt. Un choix se declare, il ne se devine pas.
 *
 * CONTRAT ELARGI (20/08). L'ancien contrat etait `options: string[]` : un tableau de chaines, donc
 * le libellE portait TOUT le raisonnement (chemins, parentheses, mises en garde) et le front ne
 * pouvait pas etre honnete — pas de recommandation marquee, pas de consequence, pas de cout. Une
 * option porte desormais un libelle COURT, sa consequence en une ligne, et facultativement le
 * detail de la decision. Les chaines nues restent acceptees : un modele qui emet l'ancienne forme
 * obtient un bloc degrade mais valide, jamais une erreur.
 *
 * Ce qui repart au clic : `envoi` s'il est fourni, sinon le libelle. Le prompt emprunte le chemin
 * ordinaire et ses autorisations — rien de neuf de ce cote.
 */

/** Le detail deplie : le triplet d'une DECISION, pas d'une tache. */
export interface AskOptionDetail {
  /** Ce que ca fait. */
  fait?: string
  /** Ce que ca touche (fichiers, perimetre). */
  touche?: string
  /** Ce que ca ne regle PAS — le residu assume, jamais tu. */
  neReglePas?: string
}

export interface AskOption {
  libelle: string
  consequence?: string
  recommande?: boolean
  detail?: AskOptionDetail
  /** Ce qui repart comme prompt au clic. Defaut : le libelle. */
  envoi?: string
}

/** Ce qu'une action `ask` reussie porte dans son `data`. */
export interface AskChoicesData {
  question: string
  options: (string | AskOption)[]
  /** La question accepte PLUSIEURS reponses : on coche, puis on envoie. */
  choixMultiple?: boolean
}

/** La decision prete a rendre : question + lignes, toujours EMPILEES (jamais cote a cote). */
export interface AskDecision {
  question: string
  options: AskOption[]
  /**
   * Plusieurs reponses acceptees. DECLARE par le modele, jamais devine a partir des libelles :
   * « Les deux » et « Seulement A » se ressemblent trop pour qu'une heuristique tranche.
   */
  choixMultiple?: boolean
  /**
   * QUI POSE LA QUESTION, quand ce n'est pas l'agent du chat. Absent = l'agent du chat
   * via `ask`. `run` = le run orchestre lui-meme, a la fin de son travail : le bloc porte alors
   * l'en-tete « Message du run », son resume et une croix pour le fermer.
   */
  provenance?: { source: 'run'; run?: string; resume?: string }
}

/**
 * La question encore ouverte d'un fil, portée par son résumé : la boîte « À décider » la montre et y
 * répond sans charger l'historique du fil.
 */
export interface QuestionOuverte {
  question: string
  /** Heure de la question (ms depuis l'époque). */
  depuis: number
  /** Absente quand le tour pose PLUSIEURS questions : une réponse seule fermerait les autres. */
  decision?: AskDecision
}

const PLAFOND_LIBELLE = 200
const PLAFOND_LIGNE = 400

function texte(valeur: unknown, plafond: number): string | undefined {
  if (typeof valeur !== 'string') return undefined
  const propre = valeur.trim()
  if (!propre) return undefined
  return propre.slice(0, plafond)
}

function detail(valeur: unknown): AskOptionDetail | undefined {
  if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return undefined
  const brut = valeur as Record<string, unknown>
  const fait = texte(brut.fait, PLAFOND_LIGNE)
  const touche = texte(brut.touche, PLAFOND_LIGNE)
  const neReglePas = texte(brut.neReglePas, PLAFOND_LIGNE)
  if (!fait && !touche && !neReglePas) return undefined
  return { ...(fait && { fait }), ...(touche && { touche }), ...(neReglePas && { neReglePas }) }
}

function optionNormalisee(valeur: unknown): AskOption | null {
  if (typeof valeur === 'string') {
    const libelle = texte(valeur, PLAFOND_LIBELLE)
    if (!libelle) return null
    /*
     * Une option en chaîne nue n'a pas d'`envoi` : son libellé EST le prompt qui repart. Le couper
     * à l'affichage coupait donc l'ordre envoyé — mesuré (2026-09-21) : le mode auto a
     * envoyé « …la mettre comme bras B dans le proc » et « …test repond-a ». L'affichage reste
     * plafonné ; le texte complet repart, sous le plafond d'une ligne envoyée.
     */
    const complet = texte(valeur, PLAFOND_LIGNE)
    return complet && complet !== libelle ? { libelle, envoi: complet } : { libelle }
  }
  if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return null
  const brut = valeur as Record<string, unknown>
  const libelle = texte(brut.libelle, PLAFOND_LIBELLE)
  if (!libelle) return null
  const consequence = texte(brut.consequence, PLAFOND_LIGNE)
  // Sans `envoi`, le libellé repart : un libellé coupé ne doit pas couper l'ordre (voir plus haut).
  const libelleComplet = texte(brut.libelle, PLAFOND_LIGNE)
  const envoi =
    texte(brut.envoi, PLAFOND_LIGNE) ?? (libelleComplet !== libelle ? libelleComplet : undefined)
  const detaille = detail(brut.detail)
  return {
    libelle,
    ...(consequence && { consequence }),
    ...(brut.recommande === true && { recommande: true as const }),
    ...(detaille && { detail: detaille }),
    ...(envoi && { envoi })
  }
}

/**
 * LA QUESTION DU RUN : une action `orchestrate` livree qui porte `messageDuRun`.
 *
 * Elle passe par `parseAskDecision` plutot que par un chemin a part : le verrou « deja repondu »
 * (`askReponseDuFil`), le mode auto (`reponseAutoAuDernierAsk`, qui refuse seul une reponse
 * destructrice) et l'attente du composer lisent tous cette fonction. Une seconde voie aurait laisse
 * la question du run cliquable deux fois et ignoree du mode auto.
 */
function decisionDuRun(data: unknown): AskDecision | null {
  if (!data || typeof data !== 'object') return null
  const issue = data as { messageDuRun?: unknown; valid?: unknown; gateBlocked?: unknown }
  // Refus du juge ou du controle final : la question porterait sur un travail non accepte.
  if (issue.valid === false || issue.gateBlocked === true) return null
  const message = lireMessageDuRun(issue.messageDuRun)
  if (!message) return null
  const chemin = (data as { runPath?: unknown }).runPath
  const run = runLabelFromPath(typeof chemin === 'string' ? chemin : undefined)
  return {
    question: message.question.slice(0, PLAFOND_LIGNE),
    options: message.reponses.map((reponse) => ({
      libelle: reponse.libelle.slice(0, PLAFOND_LIBELLE),
      ...(reponse.recommande && { recommande: true as const })
    })),
    provenance: {
      source: 'run',
      ...(run && { run }),
      ...(message.resume && { resume: message.resume.slice(0, PLAFOND_LIGNE) })
    }
  }
}

/**
 * La decision a rendre, ou `null` si la charge utile n'en est pas une.
 *
 * Une seule reponse n'est pas un choix : mieux vaut laisser la question en texte que d'afficher un
 * bouton unique, qui ressemblerait a une validation. Cette garde est anterieure au nouveau contrat
 * et le traverse intacte.
 */
export function parseAskDecision(part: {
  kind: string
  name?: string
  ok?: boolean
  data?: unknown
}): AskDecision | null {
  if (part.kind === 'action' && part.name === 'orchestrate' && part.ok === true)
    return decisionDuRun(part.data)
  if (part.kind !== 'action' || part.name !== 'ask' || part.ok !== true) return null
  const data = part.data as Partial<AskChoicesData> | undefined
  if (!data || typeof data.question !== 'string' || !data.question.trim()) return null
  if (!Array.isArray(data.options)) return null

  const options = data.options
    .map(optionNormalisee)
    .filter((option): option is AskOption => option !== null)
  if (options.length < 2) return null

  // Une seule ligne peut porter la marque : deux « recommande » ne recommandent rien. La premiere
  // gagne, les suivantes perdent la marque plutot que de faire disparaitre l'option.
  let dejaRecommandee = false
  const dedoublonnees = options.map((option) => {
    if (!option.recommande) return option
    if (dejaRecommandee) {
      // On retire la marque sans jeter l'option : ce qui tombe, c'est la recommandation en double.
      const sansMarque: AskOption = { libelle: option.libelle }
      if (option.consequence) sansMarque.consequence = option.consequence
      if (option.detail) sansMarque.detail = option.detail
      if (option.envoi) sansMarque.envoi = option.envoi
      return sansMarque
    }
    dejaRecommandee = true
    return option
  })

  return {
    question: data.question.trim().slice(0, PLAFOND_LIGNE),
    options: dedoublonnees,
    ...(data.choixMultiple === true && { choixMultiple: true as const })
  }
}

/** Ce qui repart comme prompt quand la ligne est choisie. */
export function promptDeLOption(option: AskOption): string {
  return option.envoi ?? option.libelle
}

/**
 * Ce qui repart quand PLUSIEURS reponses sont cochees.
 *
 * Les reponses sont listees en puces et non collees par des virgules : un libelle peut lui-meme
 * contenir une virgule, et « A, B, C » deviendrait alors illisible pour le modele comme pour
 * l'utilisateur. L'ordre est celui du bloc, pas celui des clics — il correspond a ce qui est lu.
 */
export function promptDesOptions(options: readonly AskOption[]): string {
  if (options.length === 1) return promptDeLOption(options[0])
  return options.map((option) => `- ${promptDeLOption(option)}`).join(String.fromCharCode(10))
}

/**
 * Les reponses (leurs rangs) que ce texte ENVOIE — l'inverse exact de `promptDeLOption` et de
 * `promptDesOptions`. Le texte d'une option seule en retient une ; des puces en retiennent plusieurs,
 * a condition que CHAQUE ligne soit une option. Tout autre texte (une phrase tapee dans la saisie,
 * une puce inconnue) n'en retient aucune : seule l'egalite prouve qu'un message est la reponse.
 */
export function optionsRepondues(
  options: readonly AskOption[],
  texte: string | undefined
): ReadonlySet<number> {
  const propre = texte?.trim() ?? ''
  if (!propre) return new Set()
  const attendus = options.map((option) => promptDeLOption(option).trim())
  const seule = attendus.indexOf(propre)
  if (seule >= 0) return new Set([seule])
  const lignes = propre
    .split(String.fromCharCode(10))
    .map((ligne) => ligne.trim())
    .filter(Boolean)
  if (lignes.length < 2) return new Set()
  const rangs = lignes.map((ligne) => (ligne.startsWith('- ') ? attendus.indexOf(ligne.slice(2).trim()) : -1))
  return rangs.every((rang) => rang >= 0) ? new Set(rangs) : new Set()
}

/**
 * Ancien rendu (grille de chips) — conserve pour les appelants qui n'ont pas encore migre.
 * @deprecated Le bloc de decision est `parseAskDecision` + `AskDecisionBlock`.
 */
export function parseAskChoices(part: {
  kind: string
  name?: string
  ok?: boolean
  data?: unknown
}): SuggestionGroup[] | null {
  const decision = parseAskDecision(part)
  if (!decision) return null
  return [
    {
      key: 'ask',
      title: decision.question,
      items: decision.options.map((option) => ({ label: option.libelle }))
    }
  ]
}
