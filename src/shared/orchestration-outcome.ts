import { fromMarkdown } from 'mdast-util-from-markdown'
import { formatCostCoverage, formatUsd, resolveCostCoverage } from './cost-estimate'
import type { TokenUsage } from './token-usage'
import { phasesRestantes, runDAnalyseSeule } from './portee-de-phase'
import { extraireBilan } from './bilan-d-etape'
import { lignesDeBlocage } from './blocage-declare'
import { avisMessageDuRun, lireMessageDuRun } from './message-du-run'
import { localiserTableauScout } from './scout-table'

/**
 * CARTE DE LIVRAISON d'une orchestration — les faits, pas une formule.
 *
 * Défaut mesuré (2026-07-29) : 18 appels de sous-agents, 10,05 $ dépensés, et le fil
 * affichait « Workflow Autowin exécuté. » L'orchestrateur retourne pourtant statut, validité, blocage
 * de gate, coût, chemin du RUN et résultat — tout était jeté. C'est 92 % de la dépense d'une
 * conversation dont l'utilisateur ne voyait strictement rien.
 *
 * Partagé (`shared/`) parce que le main le formate et que le renderer en résume la version courte :
 * une seule définition de ce qui compte, pas deux qui divergent.
 */

export interface OrchestrationOutcome {
  status?: unknown
  /** Fichier de la copie ENTIÈRE des sorties d'étapes du run : la bulle coupée le nomme. */
  livrableEntier?: unknown
  /** Le verdict du juge LU par l'orchestrateur : `{ valide, note?, avecReserves? }`. */
  verdictDuJuge?: unknown
  /** Les contrôles du lot précèdent la relecture commune du plan. */
  controleDuLot?: boolean
  /** Le conflit que l'agent a réglé avant l'entrée : une phrase, fichiers et zones nommés. */
  conflitRegle?: unknown
  valid?: unknown
  gateBlocked?: unknown
  costUsd?: unknown
  /** Somme des seuls appels tarifés ; null signifie qu'aucun prix n'est exposé. */
  knownCostUsd?: unknown
  /** Appels dont les tokens sont connus mais dont le fournisseur n'expose pas le prix. */
  unpricedCalls?: unknown
  /** Volume compté par le superviseur : sert à ESTIMER le coût quand le tarif manque. */
  totalTokens?: unknown
  inputTokens?: unknown
  outputTokens?: unknown
  cacheReadTokens?: unknown
  /** Tokens ECRITS dans le cache : tarifes 1,25x l'entree, contre 0,1x pour la lecture. */
  cacheCreationTokens?: unknown
  /** Modèle réellement servi, tel que relevé sur les étapes exec. */
  resolvedModel?: unknown
  /** Modèle retenu pour TARIFER : le servi, sinon le demandé. Jamais une famille devinée. */
  pricingModel?: unknown
  /** Motifs RÉELS du blocage du gate. Présents depuis toujours, jamais affichés jusqu'ici. */
  gateReasons?: unknown
  runPath?: unknown
  runId?: unknown
  /** Sorties des étapes du run, telles que l'orchestrateur les rend (`phaseOutputs`). */
  phaseOutputs?: unknown
  /** Reprise livrée après une coupure : posée par `orchestrate-turn-persistence.ts`, sans `status`. */
  resumed?: unknown
  /**
   * Le travail est-il RESTE dans la copie isolee ? Signal, jamais une devinette de vocabulaire.
   *
   * Il existe parce qu'un conseil du worker n'a pas la meme valeur selon que son code est dans
   * l'arbre de l'utilisateur ou non (cf. `demoteUnvalidatedSuccessClaims`). Sans ce champ, la seule
   * facon de trancher aurait ete de deviner d'apres les mots du conseil -- ce qui aurait aussi
   * annote « relire le diff », parfaitement faisable, et casse le contre-exemple qui le protege.
   */
  workRetained?: unknown
  /**
   * La copie conservee elle-meme, telle que l'orchestrateur la rend. Deux des trois lignees qui
   * construisent cette issue font `...result` et la portent donc deja ; la troisieme
   * (`commands.ts`) recompose champ par champ et pose `workRetained`. Lire les DEUX evite d'avoir
   * a cabler le meme signal a trois endroits — et d'en oublier un, ce qui est exactement comme un
   * correctif meurt en silence sur une lignee.
   */
  retainedWorkspace?: unknown
  result?: unknown
  /**
   * La question que le run adresse LUI-MEME a l'utilisateur, lue dans le bilan de sa
   * derniere etape (`messageDuRun`, message-du-run.ts). Le fil en fait une carte cliquable.
   */
  messageDuRun?: unknown
  reused?: unknown
  learning?: {
    state?: unknown
    detail?: unknown
    candidateId?: unknown
    knowledgeId?: unknown
    /** Notes écrites au Brain par les étapes du run, en revue (`avecNotesDeposees`). */
    notesEnRevue?: unknown
  }
  error?: unknown
}

export const ORCHESTRATION_ALREADY_ISSUED_REFUSAL =
  'Une orchestration a deja ete lancee dans ce tour. Termine avec son resultat ; un nouveau run exige un nouveau message utilisateur.'

export const AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX =
  'Clôture Autowin : gate validé, RUN fermé green'

const CLOSURE_LEADING_DECORATIONS =
  /^(?:(?:#{1,6}|>|[-+*•]|\d+[.)])\s+|\[[ xX]\]\s+|(?:✅|⚠️?|🧪)\s*|(?:\*\*|__|\*|_)\s*)+/u

const MARKDOWN_INLINE_WRAPPER_SOURCE = '(?:\\*\\*|__|\\*|_|\\[|\\](?:\\([^\\n)]*\\))?)'

const MARKDOWN_PUBLICATION_TERMINATED_SOURCE =
  `(?:(?:${MARKDOWN_INLINE_WRAPPER_SOURCE}\\s*)*publication\\s+` +
  `(?:${MARKDOWN_INLINE_WRAPPER_SOURCE}\\s*)*termin[ée]e` +
  `(?:\\s*${MARKDOWN_INLINE_WRAPPER_SOURCE})*)`

const AUTHORITATIVE_CLOSURE_SUFFIX_SOURCE = `(?:${MARKDOWN_PUBLICATION_TERMINATED_SOURCE}|aucune\\s+autre\\s+orchestration\\s+ni\\s+aucun\\s+second\\s+judge\\s+ne\\s+sont\\s+n[ée]cessaires\\s+dans\\s+ce\\s+tour)`

const AUTHORITATIVE_CLOSURE_BOUNDARY_SOURCE =
  '(?:\\s*\\.(?=\\s|$|[*_])|(?=\\s*(?:$|[,;:|·/—-]))|(?=\\s+(?:[ée]chec|erreur|interrompu|annul[ée]|failed|interrupted|cancelled)\\b))'

const AUTHORITATIVE_CLOSURE_PATTERN = new RegExp(
  `${AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX}(?:\\s*;\\s*${AUTHORITATIVE_CLOSURE_SUFFIX_SOURCE}${AUTHORITATIVE_CLOSURE_BOUNDARY_SOURCE}|${AUTHORITATIVE_CLOSURE_BOUNDARY_SOURCE})`,
  'iu'
)

export interface OrchestrationClosureSpan {
  start: number
  end: number
}

interface MarkdownAstNode {
  type?: string
  lang?: string | null
  position?: {
    start?: { line?: number; offset?: number }
    end?: { line?: number; offset?: number }
  }
  children?: MarkdownAstNode[]
}

interface PreservedTextLine {
  text: string
  ending: string
  originalIndex: number
  protected: boolean
}

function splitTextLines(text: string, protectedLines: ReadonlySet<number>): PreservedTextLine[] {
  if (!text) return [{ text: '', ending: '', originalIndex: 0, protected: false }]
  const lines: PreservedTextLine[] = []
  let start = 0
  let index = 0
  while (start < text.length) {
    const newline = text.indexOf('\n', start)
    if (newline < 0) {
      lines.push({
        text: text.slice(start),
        ending: '',
        originalIndex: index,
        protected: protectedLines.has(index + 1)
      })
      break
    }
    const crlf = newline > start && text[newline - 1] === '\r'
    lines.push({
      text: text.slice(start, crlf ? newline - 1 : newline),
      ending: crlf ? '\r\n' : '\n',
      originalIndex: index,
      protected: protectedLines.has(index + 1)
    })
    start = newline + 1
    index += 1
  }
  return lines
}

/** Un bloc `code` de l'arbre CommonMark — tout ce que les deux lecteurs ci-dessous en tirent. */
interface BlocDeCodeMarkdown {
  start: number
  end: number
  offset?: number
  lang?: string | null
}

/**
 * LES BLOCS DE CODE D'UN TEXTE, CALCULES UNE FOIS (2026-10-16).
 *
 * Mesure : 15 rendus de la vue chat au-dela de 1 s (jusqu'a 5,5 s) dans `gels.jsonl` du 14 au
 * 16/10. Profil de l'ouverture d'un fil (vrai ChatView, 882 conversations) : ~20 % du rendu dans
 * `fromMarkdown`, appele ici par `markdownCodeLineProtection` et `markdownCodeContinuationPrefixes`
 * — eux-memes appeles a chaque rendu de message par `splitFinalSummary` (deux fois : rendu
 * Markdown et `clotureEnDernier`) et `groupAssistantActivity`. Le meme texte etait donc analyse en
 * entier trois fois par rendu, pour en lire seulement les blocs de code : 348 analyses pour rouvrir
 * quatre fils deja vus.
 *
 * Le resultat ne depend que du texte : on garde les blocs (pas l'arbre, trop lourd) par texte
 * analyse, dans une memoire bornee en nombre d'entrees ET en caracteres retenus. Une analyse qui
 * echoue est memorisee aussi (`null`) : les appelants restent fermes, sans la rejouer.
 */
const BLOCS_DE_CODE_ENTREES_MAX = 256
const BLOCS_DE_CODE_CARACTERES_MAX = 2_000_000
const blocsDeCodeMemoire = new Map<string, readonly BlocDeCodeMarkdown[] | null>()
let blocsDeCodeCaracteres = 0

/**
 * AUCUN BLOC DE CODE POSSIBLE (2026-10-28) : en CommonMark (le parseur sans extension
 * d'ici), un nœud `code` naît d'une clôture ``` ou ~~~, ou d'une indentation de 4 colonnes — donc
 * 4 espaces d'affilée ou une tabulation, puces et citations comprises. Sans aucun des quatre, la
 * réponse est sûre sans parseur. Mesure : la première ouverture du Board relit 11 385 messages,
 * 2,0 s dont ~75 % dans `fromMarkdown`, que la mémoire de 256 textes ne couvre pas.
 */
function sansBlocDeCodePossible(source: string): boolean {
  return (
    !source.includes('```') &&
    !source.includes('~~~') &&
    !source.includes('\t') &&
    !source.includes('    ')
  )
}

export function blocsDeCodeMarkdown(
  source: string
): readonly Readonly<BlocDeCodeMarkdown>[] | null {
  // Avant la mémoire : un texte sans code n'y prend pas la place d'un texte qui en a.
  if (sansBlocDeCodePossible(source)) return []
  const connu = blocsDeCodeMemoire.get(source)
  if (connu !== undefined) {
    // Plus recemment lu = dernier evince.
    blocsDeCodeMemoire.delete(source)
    blocsDeCodeMemoire.set(source, connu)
    return connu
  }
  let blocs: BlocDeCodeMarkdown[] | null = []
  try {
    const trouves: BlocDeCodeMarkdown[] = []
    const visit = (node: MarkdownAstNode): void => {
      const start = node.position?.start?.line
      const end = node.position?.end?.line
      if (node.type === 'code' && start !== undefined && end !== undefined) {
        trouves.push({ start, end, offset: node.position?.start?.offset, lang: node.lang })
      }
      node.children?.forEach(visit)
    }
    visit(fromMarkdown(source) as MarkdownAstNode)
    blocs = trouves
  } catch {
    blocs = null
  }
  if (source.length <= BLOCS_DE_CODE_CARACTERES_MAX) {
    blocsDeCodeMemoire.set(source, blocs)
    blocsDeCodeCaracteres += source.length
    while (
      blocsDeCodeMemoire.size > BLOCS_DE_CODE_ENTREES_MAX ||
      blocsDeCodeCaracteres > BLOCS_DE_CODE_CARACTERES_MAX
    ) {
      const plusAncien = blocsDeCodeMemoire.keys().next().value as string
      blocsDeCodeMemoire.delete(plusAncien)
      blocsDeCodeCaracteres -= plusAncien.length
    }
  }
  return blocs
}

/** Les lignes `code` du même parseur CommonMark que la pile ReactMarkdown. */
export function markdownCodeLineProtection(reports: readonly string[]): Array<Set<number>> {
  const lineCounts = reports.map((report) => report.split(/\r?\n/u).length)
  const starts: number[] = []
  let nextStart = 1
  for (const count of lineCounts) {
    starts.push(nextStart)
    nextStart += count
  }
  const protectedLines = reports.map(() => new Set<number>())
  const blocs = blocsDeCodeMarkdown(reports.join('\n'))
  if (!blocs) {
    // En cas d'entrée illisible, ne jamais détruire une preuve potentielle.
    return lineCounts.map(
      (count) => new Set(Array.from({ length: count }, (_, index) => index + 1))
    )
  }
  for (const { start, end } of blocs) {
    for (let reportIndex = 0; reportIndex < reports.length; reportIndex += 1) {
      const reportStart = starts[reportIndex]
      const reportEnd = reportStart + lineCounts[reportIndex] - 1
      const overlapStart = Math.max(start, reportStart)
      const overlapEnd = Math.min(end, reportEnd)
      for (let line = overlapStart; line <= overlapEnd; line += 1) {
        protectedLines[reportIndex].add(line - reportStart + 1)
      }
    }
  }
  return protectedLines
}

/**
 * Préfixe de fence à réinjecter quand un fragment texte commence au milieu d'un bloc fenced.
 * Les actions restent des cartes séparées dans le DOM, mais elles ne doivent pas réinitialiser la
 * grammaire Markdown que l'hydratation a projetée sur le flux texte complet.
 */
export function markdownCodeContinuationPrefixes(
  reports: readonly string[]
): Array<string | undefined> {
  const lineCounts = reports.map((report) => report.split(/\r?\n/u).length)
  const starts: number[] = []
  let nextStart = 1
  for (const count of lineCounts) {
    starts.push(nextStart)
    nextStart += count
  }
  const prefixes = reports.map(() => undefined as string | undefined)
  const source = reports.join('\n')
  const lines = source.split(/\r?\n/u)
  // La protection principale échoue déjà fermée ; sans projection fiable (`null`), ne pas inventer
  // de fence de continuation qui pourrait activer `html-render`.
  for (const { start, end, offset, lang } of blocsDeCodeMarkdown(source) ?? []) {
    const fenced = offset !== undefined && /^(?:`{3,}|~{3,})/u.test(source.slice(offset))
    // Une fence `html-render` n'est exécutable que si son document complet reste dans un seul
    // bloc visuel. La recréer artificiellement après une carte action/artefact pourrait exécuter
    // un suffixe HTML privé de son contexte et produire un DOM différent de la source jointe.
    if (!fenced) continue
    const openingLine = lines[start - 1]
    const continuationPrefix =
      lang?.toLowerCase() === 'html-render'
        ? openingLine.replace(/html-render/iu, 'html')
        : openingLine
    for (let index = 1; index < starts.length; index += 1) {
      if (starts[index] > start && starts[index] <= end && prefixes[index] === undefined) {
        prefixes[index] = continuationPrefix
      }
    }
  }
  return prefixes
}

/** Réécrit seulement les lignes hors code, sans normaliser les octets des lignes protégées. */
export function rewriteUnprotectedMarkdownLines(
  text: string,
  protectedLines: ReadonlySet<number>,
  rewrite: (line: string) => string | undefined
): string {
  const original = splitTextLines(text, protectedLines)
  let changed = false
  const rewritten = original.flatMap((line): PreservedTextLine[] => {
    if (line.protected) return [line]
    const next = rewrite(line.text)
    if (next === line.text) return [line]
    changed = true
    return next === undefined ? [] : [{ ...line, text: next }]
  })
  if (!changed) return text
  const kept = rewritten.filter((line, index) => {
    if (line.protected || line.text.trim()) return true
    const previous = rewritten[index - 1]
    return !previous || previous.protected || previous.text.trim().length > 0
  })
  while (kept[0] && !kept[0].protected && !kept[0].text.trim()) kept.shift()
  while (kept.at(-1) && !kept.at(-1)?.protected && !kept.at(-1)?.text.trim()) kept.pop()
  const last = kept.at(-1)
  if (last && last.originalIndex < original.length - 1) last.ending = ''
  return kept.map((line) => `${line.text}${line.ending}`).join('')
}

/** Localise une vraie clause de clôture, mais jamais sa citation entre guillemets ou backticks. */
export function authoritativeOrchestrationClosureSpan(
  line: string
): OrchestrationClosureSpan | undefined {
  const searchable = line.replace(
    /«[^»\n]*»|"(?:\\.|[^"\\\n])*"|(?<![\p{L}\p{N}])'(?:\\.|[^'\\\n])*'|`[^`\n]*`/gu,
    (quoted) => ' '.repeat(quoted.length)
  )
  const match = AUTHORITATIVE_CLOSURE_PATTERN.exec(searchable)
  return match ? { start: match.index, end: match.index + match[0].length } : undefined
}

export function isAuthoritativeOrchestrationClosureLine(line: string): boolean {
  const candidate = line.trimStart().replace(CLOSURE_LEADING_DECORATIONS, '')
  return authoritativeOrchestrationClosureSpan(candidate)?.start === 0
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asCallCount(value: unknown): number {
  const count = asNumber(value)
  return count === undefined ? 0 : Math.max(0, Math.floor(count))
}

const PROOF_DECORATION_PREFIX =
  /^(?:(?:[-+*>•]|\d+[.)])\s+|\[[ xX]\]\s+|(?:✅|⚠️?|🧪)\s*|\|\s*|(?:\*\*|__|\*|_))+/u

function maskQuotedEvidence(text: string): string {
  return text.replace(
    /«[^»\n]*»|"(?:\\.|[^"\\\n])*"|(?<![\p{L}\p{N}])'(?:\\.|[^'\\\n])*'/gu,
    (quoted) => ' '.repeat(quoted.length)
  )
}

const RUN_LIFECYCLE_ASSERTION_SOURCE =
  'run\\s+(?:est\\s+)?(?:(?:(?:reste|toujours)\\s+)?(?:(?:standard\\s*\\/\\s*)?(?:open|ouvert))|encore\\s+ouvert)'

const LIFECYCLE_ASSERTION_SOURCE = `(?:${RUN_LIFECYCLE_ASSERTION_SOURCE}|(?:next|[ée]tape\\s+suivante|prochaine\\s+[ée]tape)\\s*:?[^\\n]*(?:commit(?:\\s+final)?|push|publication|livraison)|non\\s+(?:publi[ée]e?s?|commit[ée]e?s?)|publication\\s+(?:est\\s+)?(?:reste|non\\s+ex[ée]cut(?:[ée]e?s?)?|en\\s+attente|[àa]\\s+faire)|(?:modifications?|changements?)\\s+non\\s+(?:publi[ée]e?s?|commit[ée]e?s?)|(?:les\\s+)?changements?\\s+(?:(?:ne\\s+sont\\s+)?pas\\s+encore|non)\\s+publi[ée]s?|gate\\s+(?:est\\s+)?(?:(?:reste|toujours|encore)\\s+)?bloqu[ée]|(?:autoriser|d[ée]clencher)\\s+(?:la\\s+)?publication|(?:lancer|relancer)\\s+(?:le\\s+)?judge|judge\\s+[àa]\\s+lancer|judge[^\\n]*(?:refus[ée]|reste|non\\s+cl[oô]tur)|clean\\s+(?:puis|et)\\s+judge|encha[iî]ner\\s+clean[^\\n]*judge)`

const LIFECYCLE_WRAPPED_SOURCE =
  '(?:(?:\\*\\*|__|~~|\\*|_|\\[|`|\\/)\\s*)*' +
  LIFECYCLE_ASSERTION_SOURCE +
  '(?:\\s*(?:\\*\\*|__|~~|\\*|_|`|\\/|\\](?:\\([^\\n)]*\\))?))*'

const NEGATED_LIFECYCLE_BEFORE = new RegExp(
  `\\b(?:absence\\s+de|(?:aucune|z[ée]ro)\\s+(?:occurrence|mention)\\s+de|sans\\s+(?:occurrence|mention)\\s+de|il\\s+n['’]y\\s+a\\s+plus\\s+de)\\s+${LIFECYCLE_WRAPPED_SOURCE}`,
  'giu'
)

const NEGATED_LIFECYCLE_AFTER = new RegExp(
  `${LIFECYCLE_WRAPPED_SOURCE}\\s+(?:(?:(?:est|reste)\\s+)?(?:absent(?:e)?|introuvable|supprim[ée]e?|exclu(?:e)?|faux|fausse)|a\\s+disparu|n['’]appara[iî]t\\s+plus|n['’]est\\s+(?:pas\\s+pr[ée]sent|plus\\s+vrai)|ne\\s+(?:matche|correspond|contient|comprend|affiche|figure)\\s+(?:plus|pas)|=\\s*(?:false|0\\s+occurrences?))`,
  'giu'
)

const FORMATTED_LIFECYCLE_REFERENCE = /`[^`\n]+`|\[[^\]\n]+\]\([^)\n]*\)|\/[^/\n]+\/[a-z]*/giu

const ACTIVE_LIFECYCLE = new RegExp(
  `(?<![\\p{L}\\p{N}])${LIFECYCLE_ASSERTION_SOURCE}(?![\\p{L}\\p{N}])`,
  'iu'
)

const ACTIVE_RUN_LIFECYCLE = new RegExp(
  `(?<![\\p{L}\\p{N}])${RUN_LIFECYCLE_ASSERTION_SOURCE}(?![\\p{L}\\p{N}])`,
  'iu'
)

/** Masque seulement l'assertion lifecycle niée, pas les autres faits présents sur la même ligne. */
function maskNegatedLifecycleEvidence(text: string): string {
  return text
    .replace(NEGATED_LIFECYCLE_BEFORE, (assertion) => ' '.repeat(assertion.length))
    .replace(NEGATED_LIFECYCLE_AFTER, (assertion) => ' '.repeat(assertion.length))
}

function maskHistoricalLifecycleEvidence(text: string): string {
  return text.replace(FORMATTED_LIFECYCLE_REFERENCE, (formatted, offset: number) => {
    const literal = formatted.startsWith('`')
      ? formatted.slice(1, formatted.lastIndexOf('`'))
      : formatted.startsWith('[')
        ? (/^\[([^\]\n]+)\]/u.exec(formatted)?.[1] ?? formatted)
        : formatted.slice(1, formatted.lastIndexOf('/'))
    if (!ACTIVE_LIFECYCLE.test(literal)) return formatted
    const context = `${text.slice(Math.max(0, offset - 80), offset)} ${text.slice(offset + formatted.length, offset + formatted.length + 120)}`
    const historical =
      /\b(?:ancien(?:ne)?|historique|logs?|trace|assertion|cha[iî]ne\s+attendue)\b|\b(?:observ|figur|cit|captur|trouv)[\p{L}]*\s+(?:dans|par)\b/iu.test(
        context
      )
    const future = /\b(?:plan\s+restant|prochaine\s+[ée]tape|reste\s+[àa]\s+faire)\b/iu.test(
      context
    )
    return historical && !future ? ' '.repeat(formatted.length) : formatted
  })
}

function lifecycleSearchableSource(text: string): string {
  return maskHistoricalLifecycleEvidence(
    maskNegatedLifecycleEvidence(maskQuotedEvidence(text))
  ).replace(/[`*_]/g, ' ')
}

function lifecycleSearchable(text: string): string {
  return lifecycleSearchableSource(text).trim()
}

function factualSuffixAfterStale(text: string, staleEnd: number): string | undefined {
  const tail = text.slice(staleEnd)
  const boundary = /(?:[.;:—|·,/]\s+|\s+-\s+)/u.exec(tail)
  if (!boundary) return undefined
  const candidate = tail.slice(boundary.index + boundary[0].length).trim()
  if (!candidate) return undefined
  const searchable = lifecycleSearchable(candidate)
  const staleLead =
    /^(?:maintenant|reste\s+[àa]\s+faire|recommand[ée]|encha[iî]ner|clean)(?=\s|[”—:,-]|$)/iu.test(
      searchable
    ) && /\b(?:publication|commit|judge|clean)\b/iu.test(searchable)
  return ACTIVE_LIFECYCLE.test(searchable) || staleLead ? undefined : candidate
}

function splitMarkdownTableCells(line: string): string[] | undefined {
  const text = line.trim()
  if (!text.startsWith('|') || !text.endsWith('|')) return undefined
  const cells: string[] = []
  let start = 1
  let codeMarkerLength = 0
  for (let index = 1; index < text.length - 1; index += 1) {
    if (text[index] === '\\') {
      index += 1
      continue
    }
    if (text[index] === '`') {
      let end = index + 1
      while (text[end] === '`') end += 1
      const length = end - index
      if (codeMarkerLength === 0) codeMarkerLength = length
      else if (codeMarkerLength === length) codeMarkerLength = 0
      index = end - 1
      continue
    }
    if (text[index] === '|' && codeMarkerLength === 0) {
      cells.push(text.slice(start, index))
      start = index + 1
    }
  }
  cells.push(text.slice(start, -1))
  return cells.length >= 2 ? cells : undefined
}

function stripStaleLifecycleClause(cell: string): string {
  let rewritten = cell
  // Une cellule peut cumuler plusieurs conclusions périmées. On retire une clause à la fois puis
  // on reparcourt le résultat : un seul `exec` laissait la seconde contradiction visible à côté de
  // la clôture autoritative. La borne empêche toute boucle en cas de future regex non consommatrice.
  for (let pass = 0; pass < 32; pass += 1) {
    const searchable = lifecycleSearchableSource(rewritten)
    // Dans un tableau d'audit, une mention de rôle `judge` peut précéder le vrai statut du RUN.
    // Le statut du RUN est plus précis que le motif générique et doit donc gagner.
    const staleSignal = ACTIVE_RUN_LIFECYCLE.exec(searchable) ?? ACTIVE_LIFECYCLE.exec(searchable)
    if (!staleSignal) return rewritten

    const staleStart = staleSignal.index
    const staleEnd = staleStart + staleSignal[0].length
    const prefix = rewritten.slice(0, staleStart)
    const separators = [...prefix.matchAll(/(?:[.!?;:,](?:[*_]+)?\s+|[—–]\s*|\s-\s+)/gu)]
    const previous = separators.at(-1)
    // Si une suppression précédente a consommé le séparateur, conserver le préfixe factuel au lieu
    // de traiter toute la cellule comme une unique clause lifecycle.
    const clauseStart = previous?.index ?? (prefix.trim() ? staleStart : 0)
    const tail = rewritten.slice(staleEnd)
    const next = /^\s*(?:[*_`]+\s*)*(?:[.!?;,]\s*|[—–]\s*|\s-\s+)/u.exec(tail)
    const clauseEnd = next ? staleEnd + next[0].length : staleEnd
    const before = rewritten.slice(0, clauseStart).trimEnd()
    const after = rewritten.slice(clauseEnd).trimStart()
    const nextValue = [before, after].filter(Boolean).join(' ')
    if (nextValue === rewritten) return rewritten
    rewritten = nextValue
  }
  return rewritten
}

/** Réconcilie cellule par cellule pour qu'un statut périmé ne supprime jamais toute une ligne. */
function withoutStaleLifecycleTableRow(line: string): string | undefined {
  const cells = splitMarkdownTableCells(line)
  if (!cells) return undefined
  const rewritten = cells.map(stripStaleLifecycleClause)
  if (rewritten.every((cell, index) => cell === cells[index])) return line
  // Compatibilité avec les anciennes preuves à deux cellules : une dernière cellule entièrement
  // périmée disparaît, tandis qu'une vraie ligne multi-colonnes conserve sa géométrie.
  if (rewritten.length === 2 && !rewritten[1].trim()) rewritten.pop()
  if (rewritten.every((cell) => !cell.trim())) return ''
  return `| ${rewritten.map((cell) => cell.trim()).join(' | ')} |`
}

function withoutStaleWorkerLifecycleLine(line: string): string | undefined {
  const text = line.trim()
  if (/^#{1,6}\s+(?:\d+[.)]\s*)?publication\s*$/iu.test(text)) return undefined
  const tableRow = withoutStaleLifecycleTableRow(line)
  if (tableRow !== undefined) return tableRow || undefined
  const proofSubject = text.replace(PROOF_DECORATION_PREFIX, '')
  const proofLike = /^(?:preuve|tests?(?:\s+verts?)?|contr[oô]le|r[ée]sultat)\b/iu.test(
    proofSubject
  )
  // Les citations historiques et les négations sont des preuves même sans préfixe « Preuve: ».
  // Restreindre ce masquage aux lignes proof-like effaçait des diagnostics autonomes tels que
  // « Ancienne trace : `RUN reste open` » ou « Aucune occurrence de RUN open ».
  const searchable = lifecycleSearchable(text)

  const staleSignal = ACTIVE_LIFECYCLE.exec(searchable)
  const staleLead =
    /^(?:maintenant|reste\s+[àa]\s+faire|recommand[ée]|encha[iî]ner|clean)(?=\s|[—:,-]|$)/iu.test(
      searchable
    ) && /\b(?:publication|commit|judge|clean)\b/iu.test(searchable)
  if (!staleSignal && !staleLead) return line

  if (staleSignal && proofLike) {
    const proofPrefix = text
      .slice(0, staleSignal.index)
      .trimEnd()
      .replace(/(?:\*\*|__|\*|_|\[|`|\/)\s*$/u, '')
      .trimEnd()
    const hasProofBoundary = /[.!?;:—|-]$/u.test(proofPrefix)
    const proof = proofPrefix
      .trimEnd()
      .replace(/\s*(?:[—-]|[;,:])\s*$/u, '')
      .trimEnd()
    const proofContent = proof
      .replace(PROOF_DECORATION_PREFIX, '')
      .replace(/^(?:preuve|tests?(?:\s+verts?)?|contr[oô]le|r[ée]sultat)\b\s*:?\s*/iu, '')
      .trim()
    const suffixProof = factualSuffixAfterStale(text, staleSignal.index + staleSignal[0].length)
    if (hasProofBoundary && proofContent) return suffixProof ? `${proof} ${suffixProof}` : proof
    if (suffixProof) return suffixProof
  }
  return undefined
}

function isStaleWorkerLifecycleSection(line: string): boolean {
  const heading = /^\s*#{1,6}\s+(.+?)\s*$/u.exec(line)?.[1]
  if (!heading) return false
  const title = heading.replace(/[`*_]/g, '').trim()
  if (isStaleWorkerLifecycleMarker(title)) return true
  return /^(?:\d+[.)]\s*)?(?:publication|maintenant|reste\s+[àa]\s+faire|recommand[ée])(?=\s|$)/iu.test(
    title
  )
}

function isStaleWorkerLifecycleMarker(line: string): boolean {
  const text = line
    .trim()
    .replace(/^#{1,6}\s+/u, '')
    .replace(/\*\*/gu, '')
    .trim()
  return /^(?:📍\s*maintenant|⏳\s*reste\s+[àa]\s+faire|👉\s*recommand(?:é|ée|ation))(?=\s|[—:,-]|$)/iu.test(
    text
  )
}

/**
 * Le rapport du worker est capturé AVANT la gate et la publication. Une fois l'issue structurée
 * `succeeded` connue, ses preuves restent utiles mais ses recommandations de cycle de vie deviennent
 * fausses. On retire uniquement ces lignes, jamais les tests, diffs ou diagnostics.
 */
function removeStaleWorkerLifecycleAdvice(
  report: string,
  protectedLines: ReadonlySet<number>
): string {
  let staleHeadingLevel: number | undefined
  let staleMarkerParagraph = false
  return rewriteUnprotectedMarkdownLines(report, protectedLines, (line) => {
    if (isAuthoritativeOrchestrationClosureLine(line)) {
      staleHeadingLevel = undefined
      staleMarkerParagraph = false
      return line
    }

    const heading = /^(\s*(#{1,6})\s+)(.+?)\s*$/u.exec(line)
    if (heading) {
      const level = heading[2].length
      if (staleHeadingLevel !== undefined && level <= staleHeadingLevel) {
        staleHeadingLevel = undefined
      }
      if (staleHeadingLevel !== undefined) return undefined
      staleMarkerParagraph = false
      if (isStaleWorkerLifecycleSection(line)) {
        staleHeadingLevel = level
        return undefined
      }
      const usefulHeading = withoutStaleWorkerLifecycleLine(heading[3])
      return usefulHeading === undefined ? undefined : `${heading[1]}${usefulHeading}`
    }

    if (staleHeadingLevel !== undefined) return undefined
    if (!line.trim()) {
      staleMarkerParagraph = false
      return line
    }
    if (isStaleWorkerLifecycleMarker(line)) {
      staleMarkerParagraph = true
      return undefined
    }
    return staleMarkerParagraph ? undefined : withoutStaleWorkerLifecycleLine(line)
  })
}

type ClosingMarker = 'fait' | 'maintenant' | 'reste' | 'recommande'

/**
 * LE DEPOUILLEMENT, defini UNE FOIS pour la detection ET pour l'extraction.
 *
 * Deux defauts du 2026-08-26 avaient la meme cause : la detection depouillait le prefixe, pas
 * l'extraction. Une puce (`- 👉 Recommandé`) n'etait donc pas reconnue du tout, et un titre
 * (`### 👉 Recommandé`) etait reconnu puis recopie AVEC ses dieses dans la phrase annotee. Un
 * seul point de normalisation supprime la CLASSE, pas seulement les deux formes vues.
 */
function sansDecorationDeCloture(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*+]|\d+[.)])\s+/u, '')
    .replace(/^#{1,6}\s*/u, '')
    .replace(/^(?:\*\*|__)/u, '')
    .replace(/(?:\*\*|__)(?=\s*(?:[:：—–-]|$))/u, '')
    .trim()
}

function structuredClosingMarker(line: string): ClosingMarker | undefined {
  const text = sansDecorationDeCloture(line)
  if (/^✅\s*Fait(?=\s|[:：—–-]|$)/u.test(text)) return 'fait'
  if (/^📍️?\s*Maintenant(?=\s|[:：—–-]|$)/u.test(text)) return 'maintenant'
  if (/^⏳️?\s*Reste à faire(?=\s|[:：—–-]|$)/u.test(text)) return 'reste'
  if (/^👉\s*Recommandé(?=\s|[:：—–-]|$)/u.test(text)) return 'recommande'
  return undefined
}

/** Retire uniquement un bloc de clôture COMPLET et final déjà produit par le worker. */
function removeExistingStructuredClosingBlock(
  report: string,
  protectedLines: ReadonlySet<number>
): string {
  const lines = report.split(/\r?\n/u)
  const wanted: ClosingMarker[] = ['fait', 'maintenant', 'reste', 'recommande']
  let wantedIndex = 0
  let start = -1
  let end = -1
  let now = -1
  for (const [index, line] of lines.entries()) {
    if (protectedLines.has(index + 1)) continue
    const marker = structuredClosingMarker(line)
    if (marker === wanted[wantedIndex]) {
      if (wantedIndex === 0) start = index
      if (marker === 'maintenant') now = index
      wantedIndex += 1
      if (wantedIndex === wanted.length) {
        end = index + 1
        break
      }
    } else if (marker === 'fait') {
      start = index
      now = -1
      wantedIndex = 1
    }
  }
  if (wantedIndex !== wanted.length || start < 0 || now < 0 || end < 0) return report

  // Le dernier intitulé contient normalement sa recommandation sur la même ligne. Si elle est
  // portée par le paragraphe suivant, retire aussi ce paragraphe, mais jamais les preuves placées
  // après une ligne vide : elles appartiennent au rapport, pas à l'ancien footer.
  // MEME depouillement que la DETECTION. Le cycle 1 avait elargi la detection aux puces sans
  // migrer ce site : le libelle `^👉` echouait alors sur `- 👉`, la recommandation etait crue
  // absente, et la boucle de rattrapage ci-dessous AVALAIT le paragraphe de preuves qui suivait.
  // Elargir une detection sans elargir ce qui la CONSOMME transforme une reparation en destruction.
  const recommendedLine = sansDecorationDeCloture(lines[end - 1])
  const recommendedLabel = /^👉\s*(?:\*\*)?Recommandé(?:\*\*)?/u.exec(recommendedLine)?.[0]
  const inlineRecommendation = recommendedLabel
    ? recommendedLine
        .slice(recommendedLabel.length)
        .trim()
        .replace(/^[:：—–-]\s*/u, '')
    : ''
  if (!inlineRecommendation) {
    while (end < lines.length && lines[end].trim()) end += 1
  }

  // Le contenu sous « Fait » porte les preuves du worker (tests, fichiers, checksum). Conserve-le
  // comme corps du rapport ; seuls l'ancien intitulé et les rubriques de cycle de vie sont remplacés.
  const inlineFact = sansDecorationDeCloture(lines[start])
    .replace(/^✅\s*Fait\s*(?:[:：—–-]\s*)?/u, '')
    .trim()
  const facts = [...(inlineFact ? [inlineFact] : []), ...lines.slice(start + 1, now)]
  return [...lines.slice(0, start), ...facts, ...lines.slice(end)].join('\n').trimEnd()
}

/**
 * Les FAITS concrets que le worker a lui-meme listes sous son « ✅ Fait », une ligne par fait.
 *
 * DEFAUT RAPPORTE le 2026-10-05 : « dans Fait ca me met juste la demande a ete traitee, c'est de
 * la merde — j'aimerais une liste numerotee de ce qui a ete fait ». Le pied d'un travail livre
 * etait un gabarit d'UNE ligne generique ; le contenu reel existait deja dans le rapport du worker
 * mais n'etait jamais repris dans la rubrique. On le relit ici, sans rien inventer : pas de bloc
 * complet, pas de faits.
 */
export function faitsDuRapport(report: string | undefined, max = 8): string[] {
  if (!report) return []
  const protectedLines = markdownCodeLineProtection([report])[0]
  const lines = report.split(/\r?\n/u)
  let start = -1
  let now = -1
  for (const [index, line] of lines.entries()) {
    if (protectedLines.has(index + 1)) continue
    const marker = structuredClosingMarker(line)
    if (marker === 'fait') {
      start = index
      now = -1
    } else if (marker === 'maintenant' && start >= 0 && now < 0) now = index
  }
  if (start < 0 || now < 0) return []
  const inline = sansDecorationDeCloture(lines[start])
    .replace(/^✅\s*Fait\s*(?:[:：—–-]\s*)?/u, '')
    .trim()
  return [inline, ...lines.slice(start + 1, now)]
    .map((line) =>
      sansDecorationDeCloture(line)
        .replace(/^\[[ xX]\]\s+/u, '')
        .trim()
    )
    .filter((line) => line.length > 0 && line !== '---')
    .map((line) => (line.length > 220 ? `${line.slice(0, 219).trimEnd()}…` : line))
    .slice(0, max)
}

interface OpenFence {
  marker: '`' | '~'
  length: number
  prefix: string
}

/** Détecte la fence CommonMark encore ouverte au point de coupe, afin d'isoler le footer. */
function openMarkdownFence(text: string): OpenFence | undefined {
  let open: OpenFence | undefined
  for (const line of text.split(/\r?\n/u)) {
    if (!open) {
      const match = /^((?:(?: {0,3}> ?)+)? {0,3})(`{3,}|~{3,})(.*)$/u.exec(line)
      if (!match) continue
      const fence = match[2]
      if (fence[0] === '`' && /`/u.test(match[3])) continue
      open = {
        marker: fence[0] as '`' | '~',
        length: fence.length,
        prefix: match[1]
      }
      continue
    }
    const candidate = line.slice(open.prefix.length)
    const fence = candidate.match(open.marker === '`' ? /^`{3,}/u : /^~{3,}/u)?.[0]
    if (fence && fence.length >= open.length && candidate.slice(fence.length).trim() === '') {
      open = undefined
    }
  }
  return open
}

/**
 * Borne le livrable affiche, en DISANT ce qui manque et ou le lire.
 *
 * DEFAUT VECU le 20/08 : un cadrage a ete coupe en pleine section `## Confiance` — precisement la
 * partie qui distingue le verifie du suppose — et l'utilisateur n'a jamais su qu'il lui manquait
 * quelque chose : la marque etait un `…[tronque]` nu, sans volume ni destination.
 *
 * On n'ALLONGE PAS le plafond : ce serait une rustine, et le probleme n'est pas la taille mais le
 * silence. Le run garde son livrable entier ; il suffit de dire combien il en reste et ou.
 */
function boundedMarkdownResult(
  result: string,
  maxLength = 4_000,
  runPath?: string,
  livrableEntier?: string
): string {
  if (result.length <= maxLength) return result
  const label = runLabelFromPath(runPath)
  // Un CHEMIN quand la copie entiere existe — « dans le run » ne disait pas ou la lire.
  const ou = livrableEntier
    ? ` — sortie entière : \`${livrableEntier}\``
    : label
      ? ` — livrable entier dans le run « ${label} »`
      : ''
  /*
   * LE BILAN DE FIN D'ETAPE RESTE LISIBLE : il est en FIN de sortie, donc exactement ce
   * qu'une coupe par le debut perdait. On coupe le corps un peu plus tot pour lui laisser sa place ;
   * les lignes techniques qui le suivent (`SUITE:`, `AUTOWIN_…`) ne s'affichent pas.
   */
  const trouve = extraireBilan(result)
  const bilan = trouve && trouve.bilan.length + 400 < maxLength ? trouve.bilan : undefined
  const corps = bilan && trouve ? trouve.avant : result
  const piedBilan = bilan ? `\n\n${bilan}` : ''
  /*
   * LA COUPE NE TOMBE JAMAIS AU MILIEU D'UNE LIGNE DE TABLEAU : le /scout y rendait 9
   * pistes, la bulle en montrait une ligne et demie — or pour un scout, le tableau EST le résultat.
   *  - le tableau du SCOUT traversé par la borne est gardé ENTIER, quelle que soit sa longueur ;
   *  - tout autre tableau perd des lignes ENTIÈRES : la bulle reste bornée (voir
   *    `agent-pilot.resultat-entier-au-modele.test.ts`), le modèle reçoit tout par ailleurs.
   * fix-ok: sortie réelle (fixture scout-conv-339-sortie.md) : 2 lignes sur 9 affichées
   * avant, 9 après (orchestration-outcome.tableau-entier.test.ts).
   * PAS DE PLAFOND POUR LE SCOUT (choix de l'utilisateur) : l'ancien plafond à 3 × la borne
   * coupait le scout après 13 pistes sur 21, et la liste de choix sous la bulle, construite
   * sur ce texte, perdait les pistes suivantes. Seul ce qui ENTOURE le tableau reste borné.
   * fix-ok: sortie réelle (fixture scout-conv-344-sortie.md) : 13 lignes sur 21 avant,
   * 21 après (orchestration-outcome.tableau-entier.test.ts).
   */
  const tableaux = tableauxMarkdown(corps)
  let coupe = bilan ? maxLength - bilan.length - 2 : maxLength
  const traverse = tableaux.find((t) => t.debut < coupe && coupe < t.fin)
  if (traverse) coupe = traverse.scout ? traverse.fin : finDeLigneAvant(traverse, coupe)
  /*
   * LE BLOCAGE DÉCLARÉ RESTE VISIBLE : l'agent l'écrit après son récit, donc après la borne. Le plan
   * de lots et la carte du fil lisent cette bulle : sans la ligne, le lot passait « fait ». Elle
   * s'AJOUTE à la bulle, bornée, au lieu de prendre sa place sur le corps : reculer la coupe
   * pourrait en cacher une autre. Une coupe tombée dedans recule à son début, pour la garder entière.
   * fix-ok: compte rendu réel (fixture lot-conv-3119-sortie.md) : ligne absente avant,
   * affichée après (orchestration-outcome.blocage-visible.test.ts).
   */
  const blocages = lignesDeBlocage(corps)
  const entame = blocages.find((b) => b.debut < coupe && coupe < b.debut + b.texte.length)
  if (entame) coupe = entame.debut
  if (corps.slice(coupe).trim() === '') return `${corps.trimEnd()}${piedBilan}`
  const fermer = (texte: string): string => {
    const open = openMarkdownFence(texte)
    return open ? `${texte}\n${open.prefix}${open.marker.repeat(open.length)}` : texte
  }
  /*
   * Le tableau du SCOUT tombe tout entier après la borne (longue `## Cible`) : il serait perdu. On
   * coupe alors le texte d'AVANT, on dit combien, et le tableau suit — entier.
   */
  const scout = tableaux.some((t) => t.scout && t.debut < coupe)
    ? undefined
    : tableaux.find((t) => t.scout && t.debut >= coupe)
  const finScout = scout ? scout.fin : 0
  const perdu = blocages.find(
    (b) => b.debut >= coupe && !(scout && b.debut >= scout.debut && b.debut < finScout)
  )
  const pied = `${perdu ? `\n\n${perdu.texte}` : ''}${piedBilan}`
  if (scout && finScout > scout.debut) {
    const omisAvant = scout.debut - coupe
    const omisApres = corps.slice(finScout).trim() === '' ? 0 : corps.length - finScout
    const marqueApres = omisApres
      ? `\n…[tronqué : ${omisApres} caractères de plus après le tableau${ou}]`
      : ''
    return `${fermer(corps.slice(0, coupe))}\n…[${omisAvant} caractères omis avant le tableau]\n\n${corps.slice(scout.debut, finScout)}${marqueApres}${pied}`
  }
  const truncated = corps.slice(0, coupe)
  const reste = corps.length - truncated.length
  return `${fermer(truncated)}\n…[tronqué : ${reste} caractères de plus${ou}]${pied}`
}

interface TableauMarkdown {
  debut: number
  /** Juste après sa dernière ligne. */
  fin: number
  /** La fin de chaque ligne de DONNÉES (après la séparation) : les seuls endroits où le couper. */
  finsDeLigne: number[]
  /** Au format du tableau de pistes du /scout (`localiserTableauScout`). */
  scout: boolean
}

/**
 * Les tableaux Markdown du texte, en positions de caractères. Un tableau = des lignes consécutives
 * qui commencent par `|`, dont une ligne de séparation (`|---|`) — sans elle, ce n'est qu'un texte
 * qui commence par une barre.
 */
function tableauxMarkdown(texte: string): TableauMarkdown[] {
  const tableaux: TableauMarkdown[] = []
  let position = 0
  let courant: { debut: number; fin: number; finsDeLigne: number[]; separe: boolean } | undefined
  const clore = (): void => {
    if (courant?.separe) {
      const { debut, fin, finsDeLigne } = courant
      const scout = localiserTableauScout(texte.slice(debut, fin)) !== null
      tableaux.push({ debut, fin, finsDeLigne, scout })
    }
    courant = undefined
  }
  for (const ligne of texte.split('\n')) {
    if (!ligne.trim().startsWith('|')) clore()
    else {
      courant ??= { debut: position, fin: position, finsDeLigne: [], separe: false }
      const fin = position + ligne.length
      if (courant.separe) courant.finsDeLigne.push(fin)
      else if (/^\s*\|?[\s:|-]+\|?\s*$/u.test(ligne) && ligne.includes('-')) courant.separe = true
      courant.fin = fin
    }
    position += ligne.length + 1
  }
  clore()
  return tableaux
}

/** La fin de la dernière ligne ENTIÈRE du tableau avant `limite` ; son début si aucune ne tient. */
function finDeLigneAvant(tableau: TableauMarkdown, limite: number): number {
  let fin = tableau.debut
  for (const finDeLigne of tableau.finsDeLigne) if (finDeLigne <= limite) fin = finDeLigne
  return fin
}

/**
 * L'ORCHESTRATION A-T-ELLE ECHOUE ? Question DISTINCTE de « le travail est-il arrive quelque part ».
 *
 * Erreur de conception trouvee au cycle 2 de l'audit. Pour fermer un faux vert d'AFFICHAGE, j'ai
 * fait rendre `false` a `isDeliveredOrchestrationOutcome` sur un travail retenu — sans regarder ses
 * CINQ appelants. `agent-pilot.ts:1739` s'en sert pour la comptabilite d'echec : un run VERT dont la
 * publication est en `hold` (le cas central de ce besoin) etait donc compte comme un echec, ce qui
 * arme la relance « corriger et poursuivre ». L'agent repartait reparer ce qui n'avait pas casse.
 *
 * Un travail vert mis de cote exprES repond NON aux deux questions : il n'est pas livre, il n'a pas
 * echoue. Un predicat partage ne se reinterprete pas sans tracer qui le lit. Meme reponse pour un
 * travail vert qui attend seulement que la base se libere (`attendSeulementSaPublication`).
 */
export function orchestrationEnEchec(outcome: OrchestrationOutcome): boolean {
  if (isDeliveredOrchestrationOutcome(outcome)) return false
  if (attendSeulementSaPublication(outcome)) return false
  return !(
    asString(outcome.status) === 'succeeded' &&
    outcome.valid === true &&
    outcome.gateBlocked === false &&
    outcome.reused === false &&
    travailRestePrisonnier(outcome)
  )
}

export function isDeliveredOrchestrationOutcome(outcome: OrchestrationOutcome): boolean {
  return (
    asString(outcome.status) === 'succeeded' &&
    outcome.valid === true &&
    outcome.gateBlocked === false &&
    outcome.reused === false &&
    /*
     * LIVRE VEUT DIRE ARRIVE QUELQUE PART.
     *
     * Trou trouve par l'audit du 2026-08-26, reproduit a l'execution. `orchestrator.ts:2012` pose
     * `retained = green && ... && publication === 'hold'` : un travail RETENU est donc forcement
     * VERT, et `orchestrator.ts:2113` l'exclut de la mise en gate. Les quatre conditions ci-dessus
     * repondaient donc OUI sur du code reste dans sa copie isolee, et l'utilisateur lisait
     * « ✅ Workflow terminé » sur un travail qui n'existait nulle part chez lui.
     *
     * C'etait aussi ce qui rendait MUET le correctif du `👉 Recommandé` : il vit derriere ce test.
     */
    !travailRestePrisonnier(outcome)
  )
}

/**
 * Retrograde l'etiquette de succes d'un rapport worker que la gate ou le juge a refuse.
 * Les preuves (tests, diffs, diagnostics) restent INTACTES : seul le ✅ mensonger tombe.
 */
/** Le travail est-il reste dans la copie isolee ? Vrai des qu'UNE des deux lignees le dit. */
function travailRestePrisonnier(outcome: OrchestrationOutcome): boolean {
  return outcome.workRetained === true || Boolean(outcome.retainedWorkspace)
}

export function demoteUnvalidatedSuccessClaims(
  report: string,
  outcome: OrchestrationOutcome
): string {
  if (isDeliveredOrchestrationOutcome(outcome)) return report
  // La cause NOMMEE quand on la connait, un libelle honnete sinon. Trou trouve par un juge
  // adversarial le 2026-08-18 : `cause` etant `undefined` sur toute issue non livree qui n'etait ni
  // bloquee par le gate ni refusee par le juge (statut `failed` nu, run REUTILISE), le rapport
  // repartait INTACT — en-tete d'echec, corps qui annonce la fin. Exactement le defaut d'origine,
  // sur la branche que le premier correctif n'avait pas visitee. `isDeliveredOrchestrationOutcome`
  // a deja tranche plus haut : si on est ici, rien n'est livre, et le dire est toujours juste.
  const cause =
    outcome.gateBlocked === true
      ? 'ARRÊTÉ au contrôle final'
      : outcome.valid === false
        ? 'le juge a REFUSÉ le résultat'
        : outcome.reused === true
          ? 'run réutilisé, rien de neuf livré'
          : 'livraison non prouvée'
  const protectedLines = markdownCodeLineProtection([report])[0]
  return rewriteUnprotectedMarkdownLines(report, protectedLines, (line) => {
    const marker = structuredClosingMarker(line)
    if (marker === 'fait') {
      return line.replace('✅', '⚠️').replace('Fait', `Fait — AUTO-DÉCLARÉ, non validé (${cause})`)
    }
    // La ligne `✅ Fait` n'etait pas la seule a pretendre la fin. Defaut vecu (
    // 2026-08-18) : sous un en-tete `⛔ BLOQUÉ`, le meme message affichait encore
    // « ⏳ Reste à faire : rien » et « 👉 Recommandé : aucune action ». Le lecteur y lit la fin,
    // redemande, et le tour recommence — neuf relances mesurees sur la meme demande.
    //
    // On ne touche QUE les lignes qui affirment qu'il ne reste rien : une ligne nommant du travail
    // restant est deja honnete, et la reecrire ferait perdre la seule information utile du worker.
    if (marker === 'reste' && affirmeQuIlNeResteRien(line)) {
      return `⏳ Reste à faire — AUTO-DÉCLARÉ, non validé (${cause}) : lever la cause avant toute clôture`
    }
    if (marker === 'recommande') {
      if (affirmeQuIlNeResteRien(line)) {
        return `👉 Recommandé — AUTO-DÉCLARÉ, non validé (${cause}) : traiter le motif du refus`
      }
      if (!travailRestePrisonnier(outcome)) return line
      /*
       * UN CONSEIL NE S'ADRESSE PAS A UN ARBRE QUI N'A RIEN RECU.
       *
       * Defaut signale par l'utilisateur le 2026-08-26 (run `ef845009a251-1`) : « dans le meme bloc
       * il me dit qu'il a pas fusionne mais qu'il faut tester ». Le message portait
       * « 👉 Recommandé — lancer l'app et regarder l'accueil » et, quelques lignes plus bas,
       * « Travail NON fusionne : il reste dans la copie isolee ». Les deux sont vrais separement et
       * se contredisent ensemble : on envoie l'utilisateur observer un resultat qui n'est chez
       * personne.
       *
       * Le worker redige AVANT la gate et AVANT la fusion : son conseil ne sait ni le verdict, ni
       * ou son code a fini. On ne le CENSURE pas -- c'est souvent la seule piste concrete du
       * rapport, et la retirer laisserait l'utilisateur sans rien. On lui accroche sa precondition,
       * pour qu'il ne se lise plus comme une action immediatement faisable.
       */
      // MEME depouillement que la detection : c'est leur divergence qui recopiait les dieses
      // d'un titre dans la phrase annotee.
      const conseil = sansDecorationDeCloture(line)
        .replace(/^👉\s*Recommand[ée]/u, '')
        .replace(/^\s*(?:[—:：–-]\s*)?/u, '')
        .trim()
      return conseil
        ? `👉 Recommandé — AUTO-DÉCLARÉ, non validé (${cause}), à faire seulement une fois la cause levée et le travail récupéré : ${conseil}`
        : line
    }
    // `📍 Maintenant` aussi : « tout est livré » survivait sous un en-tete de blocage. Ici la ligne
    // decrit un ETAT, donc on ne la remplace que si elle affirme la completude — une ligne qui
    // decrit un etat partiel ou du travail en cours est deja honnete.
    if (marker === 'maintenant' && affirmeLaCompletude(line)) {
      return `📍 Maintenant — AUTO-DÉCLARÉ, non validé (${cause}) : l’état livré n’est pas prouvé`
    }
    return line
  })
}

/**
 * Le CORPS d'une ligne de cloture : ce qui suit son premier deux-points, normalise pour comparaison.
 * Un seul lecteur, appele UNE fois par ligne — depouiller deux fois avalait le motif d'un blocage.
 */
function corpsDeLigne(line: string): string {
  return (
    line
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/^[^:：]*[:：]/u, '')
      .replace(/[.!\s]+$/u, '')
      // `R.A.S.` : les points INTERNES doivent tomber aussi, sinon l'abreviation la plus courante du
      // « rien a signaler » passe a travers.
      .replace(/\./gu, '')
      .trim()
  )
}

/**
 * Le corps affirme-t-il qu'il ne reste RIEN a faire ?
 *
 * Sens d'erreur impose : un faux negatif laisse passer une ligne deja honnete, un faux positif
 * EFFACERAIT du travail restant que le worker avait nomme. Dans le doute, on ne reecrit pas.
 */
function neResteRien(corps: string): boolean {
  if (!corps) return false
  return /^(?:(?:plus\s+)?rien(?:\s+(?:de\s+plus|a\s+faire|d\w*\s+autre))?|neant|nothing(?:\s+(?:more|else|left))?|none|n\s*a\s*s|r\s*a\s*s|aucune?(?:\s+(?:action|etape|suite|autre\s+\w+|\w+\s+(?:supplementaire|requise|necessaire))|\s+\w+\s+\w+\s+(?:supplementaire|requise|necessaire))?)$/u.test(
    corps
  )
}

function affirmeQuIlNeResteRien(line: string): boolean {
  return neResteRien(corpsDeLigne(line))
}

/**
 * La ligne affirme-t-elle que TOUT est fait ? Meme sens d'erreur : dans le doute, on ne reecrit pas.
 *
 * La premiere version acceptait `tout est \w+`, donc n'importe quel mot : « tout est rouge », « tout
 * est casse », « tout est bloque » etaient reecrits — ce n'est pas un doute leve, c'est le sens
 * OPPOSE qu'on effacait, et avec lui la cause que le lecteur cherchait. La liste des mots de
 * completude est donc CLOSE et explicite.
 *
 * Le corps recu est deja depouille de son prefixe : on ne le repasse plus a
 * `affirmeQuIlNeResteRien`, qui le depouillerait une SECONDE fois — « bloque sur le lint : rien »
 * perdait alors son motif et devenait une simple affirmation de fin.
 */
/**
 * Liste CLOSE des mots de completude, en litteral de regex : un template literal perdait ses
 * echappements (`\s` devenu `s`) et la regex ne mordait plus.
 */
const AFFIRME_COMPLETUDE =
  /^(?:(?:rien\s+en\s+cours[,;]?\s*)?(?:tout\s+est|c\s*est)\s+)?(?:livre|fini|termine|publie|fait|pousse|merge|vert|complet)$/u

function affirmeLaCompletude(line: string): boolean {
  const corps = corpsDeLigne(line)
  if (!corps) return false
  return neResteRien(corps) || AFFIRME_COMPLETUDE.test(corps)
}

/**
 * Réconcilie aussi les anciens messages déjà persistés : leur texte worker a été écrit avant la
 * publication, mais leur action `orchestrate` conserve l'outcome structuré qui fait autorité.
 */
export function reconcileClosedOrchestrationText(
  report: string,
  outcome: OrchestrationOutcome
): string {
  // Defaut vecu le 2026-08-17 : sur SEPT tours, l'en-tete disait « ⛔ Workflow BLOQUE par
  // le gate » et le rapport du worker, imprime juste dessous, disait « ✅ Fait … verifie via 74 tests ».
  // Le message affirmait l'echec et le succes en meme temps, donc l'utilisateur redemandait la meme
  // chose : 21 tours pour une demande d'un tour. Le rapport du worker est capture AVANT la gate, donc
  // son ✅ n'a jamais rien su du verdict. Ses PREUVES restent utiles et intactes ; seule l'etiquette
  // de succes est retrogradee.
  if (!isDeliveredOrchestrationOutcome(outcome))
    return demoteUnvalidatedSuccessClaims(report, outcome)
  const protectedLines = markdownCodeLineProtection([report])[0]
  const withoutExistingClosingBlock = removeExistingStructuredClosingBlock(report, protectedLines)
  const remainingProtectedLines = markdownCodeLineProtection([withoutExistingClosingBlock])[0]
  return removeStaleWorkerLifecycleAdvice(withoutExistingClosingBlock, remainingProtectedLines)
}

/** Réconcilie un flux persisté en projetant d'abord ses spans Markdown sur tous les fragments. */
export function reconcileClosedOrchestrationTextParts(
  reports: readonly string[],
  outcome: OrchestrationOutcome,
  mutableStart = 0
): string[] {
  if (!isDeliveredOrchestrationOutcome(outcome)) return [...reports]
  const protectedLines = markdownCodeLineProtection(reports)
  return reports.map((report, index) =>
    index < mutableStart ? report : removeStaleWorkerLifecycleAdvice(report, protectedLines[index])
  )
}

/**
 * Consommation d'un run, telle que la compte le superviseur d'exécution. Décrite ici en STRUCTURE
 * plutôt qu'importée : `shared/` ne doit pas dépendre du process principal.
 */
export interface ExecutionUsageLike extends TokenUsage {
  knownCostUsd?: number | null
  unpricedCalls?: number
  totalTokens?: number
}

/**
 * Champs de COUVERTURE de coût à poser sur l'issue — UNE seule définition pour toutes les lignées.
 *
 * Il y a deux chemins qui produisent une action `orchestrate` : la commande (`commands.ts`) et le
 * handler direct `os:orchestrate` (bouton « Reprendre », pilotage programmatique). Seul le premier
 * projetait ces champs ; le second renvoyait l'`OrchestrationResult` brut, qui ne porte que
 * `costUsd` — la somme des étapes, où un tour non tarifé compte 0. Un run dont AUCUN appel n'est
 * chiffré y affichait donc « 0.00 $ » : exactement le faux zéro que `knownCostUsd`/`unpricedCalls`
 * existent pour empêcher, et l'estimation au tarif public n'y était jamais atteinte.
 *
 * `knownCostUsd` est posé même à `null` : c'est sa PRÉSENCE qui dit « la couverture est connue, et
 * elle est vide » — `formatExecutionCostCoverage` la teste avec `hasOwnProperty`, pas par sa valeur.
 */
export function executionCostCoverageFields(
  usage: ExecutionUsageLike | undefined,
  pricingModel?: string
): Record<string, unknown> {
  if (!usage) return {}
  return {
    knownCostUsd: usage.knownCostUsd ?? null,
    unpricedCalls: usage.unpricedCalls,
    totalTokens: usage.totalTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    ...(pricingModel ? { pricingModel } : {})
  }
}

/**
 * Libellé de coût honnête, compatible avec les anciens résultats qui n'avaient que `costUsd`.
 *
 * PROJECTION de `resolveCostCoverage` sur l'issue d'orchestration — cette fonction ÉTAIT la version
 * outcome-spécifique de la couverture de coût ; elle en est désormais l'application, pas un
 * deuxième calcul. Ne restent ici que les deux choses qui lui sont propres : la lecture des champs
 * de l'issue, et le repli sur l'ancien `costUsd` des résultats antérieurs à la couverture.
 */
export function formatExecutionCostCoverage(data: OrchestrationOutcome): string | undefined {
  const hasCoverage = Object.prototype.hasOwnProperty.call(data, 'knownCostUsd')
  const knownCost = asNumber(data.knownCostUsd)
  if (hasCoverage && (data.knownCostUsd === null || knownCost !== undefined)) {
    // L'horloge est fournie ICI, au point d'AFFICHAGE : le module de tarifs reste pur, et un tarif
    // d'introduction borne dans le temps cesse de s'appliquer sans qu'on ait une date a retirer.
    return formatCostCoverage(
      resolveCostCoverage(
        {
          knownCostUsd: data.knownCostUsd === null ? null : knownCost,
          unpricedCalls: asCallCount(data.unpricedCalls),
          totalTokens: asNumber(data.totalTokens),
          inputTokens: asNumber(data.inputTokens),
          outputTokens: asNumber(data.outputTokens),
          cacheReadTokens: asNumber(data.cacheReadTokens),
          cacheCreationTokens: asNumber(data.cacheCreationTokens),
          model: asString(data.pricingModel) ?? asString(data.resolvedModel)
        },
        Date.now()
      )
    )
  }
  const legacyCost = asNumber(data.costUsd)
  return legacyCost === undefined ? undefined : formatUsd(legacyCost)
}

/** Nom lisible du run à partir de son chemin (le dossier `<sujet>-workspace`). */
export function runLabelFromPath(path: string | undefined): string | undefined {
  if (!path) return undefined
  const segments = path.replace(/\\/g, '/').split('/').filter(Boolean)
  const workspace = [...segments].reverse().find((segment) => segment.endsWith('-workspace'))
  return workspace?.replace(/-workspace$/, '') ?? segments.at(-2)
}

/** Les phases REELLEMENT jouees, telles que l'orchestrateur les rend. */
export function phasesJouees(outcome: OrchestrationOutcome | undefined): string[] {
  const sorties = (outcome as { phaseOutputs?: unknown } | undefined)?.phaseOutputs
  if (!Array.isArray(sorties)) return []
  return sorties
    .map((sortie) => (sortie as { phase?: unknown })?.phase)
    .filter((phase): phase is string => typeof phase === 'string' && phase.trim().length > 0)
}

/**
 * Les phases jouees ET abouties : on retire celle dont la sortie demande a etre REFAITE (sa
 * derniere ligne `SUITE:` la designe elle-meme). C'est la forme d'un cadrage refuse par
 * `frame-cas-limites` (18/09) : le compter comme acquis faisait recommander « lancer
 * terrain », et le mode auto sautait le cadrage.
 */
export function phasesAbouties(outcome: OrchestrationOutcome | undefined): string[] {
  const sorties = (outcome as { phaseOutputs?: unknown } | undefined)?.phaseOutputs
  if (!Array.isArray(sorties)) return []
  return sorties.flatMap((sortie) => {
    const { phase, text } = (sortie ?? {}) as { phase?: unknown; text?: unknown }
    if (typeof phase !== 'string' || !phase.trim()) return []
    const suite =
      typeof text === 'string'
        ? text
            .split('\n')
            .reverse()
            .find((l) => /^\s*SUITE\s*:/i.test(l))
        : undefined
    const cible = suite
      ?.replace(/^\s*SUITE\s*:/i, '')
      .trim()
      .toLowerCase()
    return cible === phase.trim().toLowerCase() ? [] : [phase]
  })
}

/**
 * Bloc final derive de l'issue structuree — et de la PORTEE reellement jouee.
 *
 * DEFAUT VECU le 20/08. Ce bloc etait une constante : il annoncait « Reste a faire : rien » et
 * « passer a la prochaine demande » pour TOUTE issue livree, y compris un `/frame` seul. L'utilisateur
 * avait ecrit noir sur blanc « ce tour ne joue que la phase frame : la suite s'enchaine au tour
 * suivant », a recu ce bloc, et a repondu au tour suivant : « la vache t'as deja tout fait ? ».
 * Il n'avait pas mal lu — l'application le lui avait dit.
 *
 * Ce n'etait donc PAS une hallucination du modele : le pilote clot ce tour mecaniquement et ce texte
 * vient d'ici. Une garde comportementale ou une relance n'y auraient rien change ; c'est le gabarit
 * qui mentait, et un gabarit se corrige sans appel supplementaire.
 *
 * Une phase d'ANALYSE rend un livrable, elle ne realise pas le besoin. Le bloc nomme donc la phase
 * jouee et ce qui reste de la chaine, au lieu d'inviter a passer a autre chose.
 */
function deliveredClosingBlock(
  outcome?: OrchestrationOutcome,
  faitsDuTravail: string[] = []
): string[] {
  // Dans ce bloc, et pas seulement dans le résultat : le chef d'un plan ne reçoit que la fin du compte rendu.
  const conflitRegle = asString(outcome?.conflitRegle)
  const faits = conflitRegle ? [...faitsDuTravail, conflitRegle] : faitsDuTravail
  const phases = phasesJouees(outcome)
  /*
   * LISTE NUMEROTEE de ce qui a ete fait : les faits concrets du worker d'abord, la ligne de
   * validation en DERNIER (elle reste la signature que `authoritativeDeliveredClosingBlockSpan`
   * reconnait, ou qu'elle soit dans la liste).
   */
  const liste = (validation: string): string[] => [
    ...faits.map((fait, index) => `${index + 1}. ${fait}`),
    `${faits.length + 1}. ${validation}`
  ]
  /*
   * DE QUOI parle cette cloture — defaut rapporte le 23/08 : « ce bloc est trop
   * generique il ne me donne pas d'info sur la task ». Le sujet du travail est deja porte par
   * l'issue (`runPath`) et deja lu ailleurs ici (mention du livrable tronque) ; il n'etait
   * simplement pas rendu dans le pied. On ne le DEVINE jamais : sans chemin de run, pas de sujet.
   */
  const sujet = runLabelFromPath(asString(outcome?.runPath))
  const surSujet = sujet ? ` — sujet : « ${sujet} »` : ''
  if (outcome?.controleDuLot) {
    return [
      '---',
      '✅ Fait',
      ...liste(`Les contrôles automatiques du lot ont réussi${surSujet}.`),
      '📍 Maintenant : le plan peut enchaîner les lots suivants.',
      '⏳ Reste à faire : la relecture commune à la fin du plan.',
      '👉 Recommandé : aucune intervention sur ce lot.'
    ]
  }
  /*
   * PORTEE INCONNUE — et c'est le trou que mon premier correctif portait.
   *
   * J'avais choisi « sans phase connue, on ne devine pas » et rendu le bloc d'origine. Mesure du
   * 21/08, l'utilisateur ayant redemarre l'app avec le correctif dans le bundle : le mensonge est
   * revenu. Un run qui ne joue QUE LE JUGE a `phaseOutputs` VIDE (`jugeSeul` le definit ainsi,
   * orchestrator.ts:4431) — ma prudence produisait donc exactement l'affirmation qu'elle devait
   * empecher.
   *
   * Le defaut n'etait pas la regle mais son DEFAUT : l'absence de preuve de mutation n'est pas une
   * preuve d'achevement. Quand on ne sait pas, on ne dit surtout pas « rien ».
   *
   * VOCABULAIRE : ce pied ne dit ni « run », ni « workflow », ni « gate », ni le nom d'une phase
   * interne — un test l'interdit depuis longtemps, et il avait raison contre ma premiere redaction.
   * L'utilisateur lit un resultat, pas la plomberie qui l'a produit.
   */
  if (!phases.length) {
    return [
      '---',
      '✅ Fait',
      ...liste(`Le résultat demandé a été produit et validé${surSujet}.`),
      "📍 Maintenant : AUCUNE étape d'exécution n'a été jouée — ce verdict porte sur ce qui a été lu, pas sur un besoin réalisé.",
      '⏳ Reste à faire : inconnu ici — rien ne prouve que le besoin est fait.',
      "👉 Recommandé : faire exécuter le travail si le besoin n'est pas encore réalisé."
    ]
  }
  /*
   * CE QUI RESTE SE CALCULE POUR TOUTE PORTEE CONNUE, plus seulement apres une analyse.
   *
   * MESURE DU 2026-09-02 (journaux de la journee) : les tours de rattrapage « kaizen … » ont coute
   * 19,38 $ sur 156,51 $, dont deux fois la meme phrase — « j'etais en mode auto et t'as pas
   * enchaine le workflow » (6,66 $ pour 0,11 $ de travail utile). Le mode auto renvoie la
   * ligne « 👉 Recommande » de ce bloc : en rejouant scout → frame → terrain → build → clean →
   * judge, la chaine QUITTAIT le pipeline apres `build` (« Reste a faire : rien », « passer a la
   * prochaine demande ») et, apres `judge`, tournait sur « lancer la phase suivante » — un ordre
   * sans phase. Les deux textes venaient d'ICI, pas du modele.
   *
   * Une phase de mutation produit un resultat REEL (on ne le degrade pas en « livrable de phase »),
   * mais elle ne dispense ni du nettoyage ni de l'audit : la premiere ligne distingue donc les deux
   * portees, la suite de la chaine se dit dans les deux cas.
   */
  const abouties = phasesAbouties(outcome)
  const restantes = phasesRestantes(abouties.length ? abouties : phases)
  if (restantes.length) {
    const analyse = runDAnalyseSeule(phases)
    return [
      '---',
      '✅ Fait',
      ...liste(
        analyse
          ? `Le livrable de la phase ${phases.join(', ')} a été produit et validé${surSujet}.`
          : `Le résultat demandé a été produit et validé${surSujet}.`
      ),
      analyse
        ? "📍 Maintenant : cette phase est rendue — le besoin lui-même n'est PAS réalisé, rien n'a été muté."
        : `📍 Maintenant : la phase ${phases.join(', ')} est rendue — la suite de la chaîne n'est pas encore jouée.`,
      `⏳ Reste à faire : ${restantes.join(' → ')}.`,
      `👉 Recommandé : lancer ${restantes[0]}.`
    ]
  }
  return [
    '---',
    '✅ Fait',
    ...liste(`Le résultat demandé a été produit et validé${surSujet}.`),
    '📍 Maintenant : la tâche demandée est terminée et son résultat est disponible.',
    '⏳ Reste à faire : rien.',
    `👉 Recommandé : ${RECOMMANDATION_FIN_DE_CHAINE}.`
  ]
}

/**
 * La recommandation qu'Autowin écrit après le DERNIER maillon d'un run fini. Le mode auto la lit
 * comme un arrêt (`chat-auto-mode.ts`) : une seule source, sinon un mot changé ici rallumerait la
 * relève en silence.
 */
export const RECOMMANDATION_FIN_DE_CHAINE = 'passer à la prochaine demande'

/** Reconnaît le footer synthétisé par Autowin, sans confondre un bloc libre produit par le worker. */
function authoritativeDeliveredClosingBlockSpan(
  report: string
): { start: number; end: number } | undefined {
  const protectedLines = markdownCodeLineProtection([report])[0]
  const lines = report.split(/\r?\n/u)
  const visible = lines.map((line, index) =>
    protectedLines.has(index + 1) ? undefined : line.trim()
  )
  const fact = visible.indexOf('✅ Fait')
  /*
   * La ligne de validation est le DERNIER element de la liste numerotee (les faits du worker la
   * precedent depuis le 2026-10-05) ; l'ancienne forme, ou elle etait seule en 1., reste reconnue.
   */
  let factLineIndex = fact + 1
  while (
    fact >= 0 &&
    /^\d+\.\s/u.test(visible[factLineIndex] ?? '') &&
    /^\d+\.\s/u.test(visible[factLineIndex + 1] ?? '')
  )
    factLineIndex += 1
  const factLine = visible[factLineIndex]
  /*
   * La forme d'ANALYSE SEULE nomme la phase jouee, donc sa premiere ligne varie. Sans elle ici, le
   * bloc honnete n'etait pas reconnu comme celui d'Autowin — et `reconcileClosedOrchestrationText`
   * le RETIRAIT au rechargement, faisant disparaitre la cloture corrigee. C'est la regression que
   * le correctif du gabarit portait sans le dire : un bloc qu'on ecrit doit aussi etre relu.
   */
  const formeAnalyse =
    /^\d+\. Le livrable de la phase .+ a été produit et validé( — sujet : .+)?\.$/u
  /*
   * Le SUJET du travail est desormais suffixe a cette premiere ligne (« … validé — sujet : « X ». »),
   * parce qu'un pied identique pour tout travail ne disait pas de QUOI il parlait (23/08).
   * Une egalite stricte ne reconnaitrait plus le bloc enrichi et `reconcileClosedOrchestrationText`
   * le RETIRERAIT au rechargement — exactement la regression deja vecue le 21/08.
   */
  const formeLivree = /^\d+\. Le résultat demandé a été produit et validé( — sujet : .+)?\.$/u
  const formeLot = /^\d+\. Les contrôles automatiques du lot ont réussi( — sujet : .+)?\.$/u
  if (
    fact < 0 ||
    (factLine !== '1. Workflow livré : gate validé et RUN fermé green.' &&
      !(factLine && formeLivree.test(factLine)) &&
      !(factLine && formeLot.test(factLine)) &&
      !(factLine && formeAnalyse.test(factLine)))
  ) {
    return undefined
  }
  const now = visible.findIndex(
    (line, index) => index > fact && line?.startsWith('📍 Maintenant :')
  )
  // Les deux dernieres lignes varient sur la forme d'analyse (« terrain → build … », « lancer
  // terrain »). On garde la PRECISION par l'ordre impose plus bas : ✅ puis 📍 puis ⏳ puis 👉.
  const remaining = visible.findIndex(
    (line, index) => index > now && Boolean(line?.startsWith('⏳ Reste à faire :'))
  )
  const recommended = visible.findIndex(
    (line, index) => index > remaining && Boolean(line?.startsWith('👉 Recommandé :'))
  )
  if (!(fact < now && now < remaining && remaining < recommended)) return undefined
  const start = fact > 0 && visible[fact - 1] === '---' ? fact - 1 : fact
  return { start, end: recommended + 1 }
}

export function hasAuthoritativeDeliveredClosingBlock(report: string): boolean {
  return authoritativeDeliveredClosingBlockSpan(report) !== undefined
}

/** Retire un ancien footer vert exact quand une issue plus récente fait autorité. */
export function removeAuthoritativeDeliveredClosingBlock(report: string): string {
  const span = authoritativeDeliveredClosingBlockSpan(report)
  if (!span) return report
  const lines = report.split(/\r?\n/u)
  return [...lines.slice(0, span.start), ...lines.slice(span.end)].join('\n').trimEnd()
}

/**
 * Statut TRADUIT. Le fil affichait « statut failed » — un mot d'API, en anglais, au milieu d'une
 * phrase française. Un statut inconnu est rendu tel quel : on ne traduit pas ce qu'on ne connaît pas,
 * et inventer un libellé serait pire que montrer le brut.
 */
const STATUTS_LISIBLES: Record<string, string> = {
  failed: 'échoué',
  red: 'échoué',
  green: 'réussi',
  blocked: 'bloqué',
  open: 'pas terminé',
  cancelled: 'annulé',
  'degraded-closed': 'clos en connaissance de cause',
  // Stop, limite de session ou panne en face : le travail n'a pas échoué (piste 4).
  interrupted: 'interrompu'
}

function statutLisible(statut: string): string {
  return STATUTS_LISIBLES[statut] ?? statut
}

/**
 * CE QUE LE BLOCAGE VEUT DIRE, ET CE QU'IL FAUT EN FAIRE.
 *
 * « ⛔ Workflow ARRÊTÉ au contrôle final — résultat non validé » ne dit rien à personne. Vécu le
 * 2026-08-27 : l'utilisateur lit ça après 3,22 $ de travail, et répond « ça m'a encore
 * bloqué au lieu de finir le travail ». Il n'avait ni la cause, ni le geste, ni l'information
 * qu'une reprise allait se faire toute seule.
 *
 * La cause était pourtant là depuis toujours : `gateReasons` porte « blocage d'intégration:
 * <cause> — fichiers en cause: … ». Le commentaire de ce champ le disait lui-même — « Présents
 * depuis toujours, jamais affichés jusqu'ici ». Ils n'étaient rendus que dans un panneau détaillé
 * qu'il faut penser à ouvrir, donc jamais lus.
 *
 * On ne supprime PAS le message : un travail non intégré doit continuer à le dire, sinon on
 * fabrique le faux vert. On le rend utilisable. Et on ne promet une reprise automatique QUE
 * lorsqu'elle est réellement armée — annoncer une reprise qui n'aura pas lieu serait pire que se
 * taire (c'est le défaut du bouton « Reprendre » qui ne faisait rien, mesuré le 2026-08-26).
 */
interface LectureDuBlocage {
  cause: string
  action: string
  /** VRAI seulement si une boucle automatique reprend réellement cette cause. */
  repriseArmee: boolean
  /** Ce que le refus a laissé intact, dit à part : c'est ce qui rassure avant l'action. */
  copie?: string
}

const BLOCAGES: Record<string, LectureDuBlocage> = {
  // fix-ok: src/shared/orchestration-outcome.ts — cause mesurée : le ménage des copies (balayerUneCopie, worktree-manager-copies.ts) retire une copie dont le commit est référencé ; « en place » ne vaut donc que pour l’instant.
  'base-dirty': {
    cause: 'ton arbre principal a une base sale (des fichiers non committés)',
    action: 'committe-les ou range-les',
    repriseArmee: true,
    copie:
      'Ta copie reste en place pour l’instant. Si son adresse d’attente a pu être posée (refs/autowin/integration/…, lisible avec git show), son travail y est gardé. Tes fichiers modifiés n’ont pas été touchés.'
  },
  'base-in-progress': {
    cause: 'une opération git est en cours dans ton arbre principal',
    action: 'laisse-la se terminer — aucun geste de plus',
    repriseArmee: true
  },
  'merge-failed': {
    cause: 'la fusion dans la base a été refusée',
    action: 'si elle ne passe toujours pas, ouvre Worktrees et republie à la main',
    repriseArmee: true
  },
  'ignored-deliverables': {
    cause: 'la copie contient un fichier ignoré nommé un par un dans .gitignore',
    action: 'déplace-le ou retire-le pour que le reste publie',
    repriseArmee: true
  },
  // fix-ok: src/shared/orchestration-outcome.ts — cause mesurée : le libellé accusait « le contrôle du dépôt » pour tout échec du git commit de la copie, identité absente comprise.
  'commit-refused': {
    cause: 'Git n’a pas enregistré le commit de la copie',
    action: 'lis la cause donnée par Git, corrige-la, puis republie à la main depuis Worktrees',
    repriseArmee: false
  },
  'fusion-rouge': {
    cause: 'le typage ou les tests sont rouges sur la fusion avec la base actuelle',
    action: 'corrige le travail de la copie sur la base à jour, puis republie depuis Worktrees',
    repriseArmee: false
  },
  'controle-indisponible': {
    cause: 'le contrôle de la fusion avec la base actuelle n’a pas pu tourner',
    action: 'aucun geste : la reprise automatique relance le contrôle',
    repriseArmee: true
  },
  conflict: {
    cause: 'un conflit de contenu réel',
    action: 'à toi d’arbitrer : aucune reprise automatique ne décidera à ta place',
    repriseArmee: false
  }
}

/** La cause du blocage telle que l'orchestrateur l'a écrite, et les fichiers qu'il a nommés. */
function lireLeBlocage(gateReasons: unknown): {
  lecture?: LectureDuBlocage
  brut?: string
  fichiers: string[]
} {
  const motifs = Array.isArray(gateReasons)
    ? gateReasons.filter((motif): motif is string => typeof motif === 'string')
    : []
  const diagnostic = motifs.find((motif) => motif.includes('blocage d’intégration:'))
  if (!diagnostic) return { fichiers: [] }
  const apres = diagnostic.split('blocage d’intégration:')[1] ?? ''
  const [causePart, fichiersPart] = apres.split('— fichiers en cause:')
  /*
   * Le code interne arrive maintenant AVEC son sens en clair (« base-dirty — cause: des fichiers
   * non committés … », cf. `raison-de-blocage.ts`). La table `BLOCAGES` est
   * indexée par le CODE seul : on lit donc le code jusqu'au premier tiret cadratin, sinon la
   * lecture retombe en « cause inconnue » et l'utilisateur reperd l'action et la reprise.
   */
  const brut = (causePart.split('—')[0] ?? causePart).trim()
  const fichiers = (fichiersPart ?? '')
    .split(',')
    .map((fichier) => fichier.trim())
    .filter(Boolean)
  return { ...(BLOCAGES[brut] ? { lecture: BLOCAGES[brut] } : {}), brut, fichiers }
}

/**
 * Un arrêt au contrôle final que le chat peut reprendre lui-même dans le tour.
 *
 * Le contrôle a refusé le travail (preuve manquante, objection du juge, case non tenue) : la cause
 * est écrite dans l'issue, et la lire puis relancer avec une tâche corrigée est à la portée du chat.
 * Un blocage d'intégration n'en est pas un : soit l'app le reprend déjà seule, soit il attend un
 * arbitrage humain — relancer un run par-dessus doublerait la reprise ou écraserait un choix.
 */
export function arretAuControleRelancable(outcome: OrchestrationOutcome): boolean {
  if (outcome.gateBlocked !== true) return false
  if (!orchestrationEnEchec(outcome)) return false
  return lireLeBlocage(outcome.gateReasons).brut === undefined
}

/** Ce que le chat lit après un tel arrêt : la cause d'abord, puis UNE relance corrigée. */
export const CONSIGNE_RELANCE_APRES_ARRET =
  'Le travail s’est ARRÊTÉ au contrôle final. Ne rends pas la main sur cet arrêt : lis la cause ' +
  'nommée ci-dessus (et le RUN.md cité si elle ne suffit pas), puis relance `orchestrate` UNE fois ' +
  'dans ce tour avec une tâche qui traite précisément cette cause — ce qui manquait, la preuve ' +
  'attendue, ou la demande reformulée si le contrôle exige ce que personne n’a demandé. Jamais la ' +
  'même tâche mot pour mot : le run l’a déjà rejouée. Ne relance PAS si la cause est hors de ta ' +
  'portée (limite d’usage, accord ou geste de l’utilisateur, action destructrice) : écris alors ta ' +
  'clôture en nommant la cause et ce qui manque.'

/** Les blocages que la base lève d'elle-même, sans geste de l'agent ni arbitrage de l'utilisateur. */
const BLOCAGES_QUI_SE_LEVENT_SEULS = new Set([
  'base-dirty',
  'base-in-progress',
  'controle-indisponible'
])
const RAISON_D_INTEGRATION_EN_COURS = 'intégration locale non terminée'

/**
 * CE RUN VERT ATTEND-IL SEULEMENT QUE LA BASE SE LIBÈRE ?
 *
 * Le contrôle final n'écrit le diagnostic « blocage d'intégration » qu'après un vert, et la
 * reprise automatique republie le travail dès que la base est libre (`repechage-automatique.ts`).
 * Compter ce run en échec armait la relance « corrige la cause, puis poursuis » : l'agent repartait
 * chercher quoi réparer alors que l'issue elle-même dit « aucun geste de plus », et, sur
 * `base-dirty`, la relance le poussait vers les fichiers non commités d'un autre fil.
 *
 * Strict : toutes les raisons doivent appartenir à cette attente. Une raison de plus (intégration
 * vide, refus…) ou un blocage que personne ne lève seul (conflit, fusion refusée) reste un échec.
 * Même vocabulaire que `attendSaPublication`, côté orchestrateur.
 */
export function attendSeulementSaPublication(outcome: OrchestrationOutcome): boolean {
  if (outcome.gateBlocked !== true) return false
  const raisons = Array.isArray(outcome.gateReasons) ? outcome.gateReasons : []
  const { brut } = lireLeBlocage(raisons)
  if (!brut || !BLOCAGES_QUI_SE_LEVENT_SEULS.has(brut)) return false
  return raisons.every(
    (raison) =>
      typeof raison === 'string' &&
      (raison === RAISON_D_INTEGRATION_EN_COURS || raison.includes('blocage d’intégration:'))
  )
}

/**
 * Coupe du résultat dans la BULLE affichée, et nulle part ailleurs (voir la fonction suivante).
 */
export const CARACTERES_MAX_RESULTAT_AFFICHE = 4_000

/**
 * Texte de clôture d'une orchestration POUR L'AFFICHAGE. Ne prétend JAMAIS un succès : `gateBlocked`
 * ou `valid: false` sont dits explicitement, même quand l'appel a « réussi » techniquement. Un gate
 * qui bloque est un échec de livraison, pas un détail. Le résultat y est borné à
 * `CARACTERES_MAX_RESULTAT_AFFICHE`, avec l'avis de ce qui manque.
 */
export function formatOrchestrationOutcome(
  ok: boolean,
  data: OrchestrationOutcome | undefined,
  errorMessage?: string,
  closingNotice?: string
): string {
  return composerLIssue(ok, data, errorMessage, closingNotice, CARACTERES_MAX_RESULTAT_AFFICHE)
}

/**
 * LE MEME COMPTE-RENDU, MAIS POUR L'AGENT DU CHAT : le résultat du run y est ENTIER.
 *
 * Vécu (2026-10-16) : le scout avait rendu 6 pistes, et l'agent du chat n'en voyait
 * qu'une. La coupe à 4 000 caractères, faite pour la bulle, servait AUSSI de résultat officiel du run
 * remis au modèle (`agent-pilot.ts`) : il ne pouvait ni citer ni enchaîner sur ce qui suivait.
 * L'utilisateur avait déjà posé la règle le 2026-09-27 pour le passage d'une étape à l'autre
 * (`porterVersPhaseSuivante`, orchestrator.ts) : on ne coupe pas ce que le lecteur suivant doit
 * savoir. La protection de la fenêtre de contexte reste celle de TOUT résultat de commande
 * (`bornerResultatDeCommande`, appliquée par l'appelant), pas une coupe d'affichage réemployée.
 */
export function formatOrchestrationOutcomePourLeModele(
  ok: boolean,
  data: OrchestrationOutcome | undefined,
  errorMessage?: string,
  closingNotice?: string
): string {
  const issue = composerLIssue(ok, data, errorMessage, closingNotice, undefined)
  // La question du run est DEJA a l'ecran : sans cet avis, l'agent du chat la
  // reposait avec `ask` et la meme decision s'affichait deux fois. Pour le modele seulement : la
  // bulle, elle, a la carte.
  const avis = ok ? avisMessageDuRun(lireMessageDuRun(data?.messageDuRun)) : undefined
  return avis ? `${issue}\n\n${avis}` : issue
}

/** « Relecture indépendante : validée (note 90/100). », ou `undefined` sans verdict lisible. */
function ligneDeRelecture(verdict: unknown): string | undefined {
  if (!verdict || typeof verdict !== 'object') return undefined
  const { valide, note, avecReserves } = verdict as {
    valide?: unknown
    note?: unknown
    avecReserves?: unknown
  }
  if (typeof valide !== 'boolean') return undefined
  const surCent = typeof note === 'number' && Number.isFinite(note) ? ` (note ${note}/100)` : ''
  const issue = valide ? 'validée' : avecReserves === true ? 'validée avec réserves' : 'refusée'
  return `Relecture indépendante : ${issue}${surCent}.`
}

/** Motifs du contrôle final remis au modèle : assez pour lire la cause, bornés pour le contexte. */
const MOTIFS_POUR_LE_MODELE_MAX = 8
const MOTIF_POUR_LE_MODELE_LONGUEUR_MAX = 1500

/** Corps commun : `plafondDuResultat` absent = résultat entier. */
function composerLIssue(
  ok: boolean,
  data: OrchestrationOutcome | undefined,
  errorMessage: string | undefined,
  closingNotice: string | undefined,
  plafondDuResultat: number | undefined
): string {
  if (!ok) {
    return `Échec du workflow : ${asString(errorMessage) ?? asString(data?.error) ?? 'raison non rapportée'}`
  }
  const outcome = data ?? {}
  const gateBlocked = outcome.gateBlocked === true
  const invalid = outcome.valid === false
  const delivered = isDeliveredOrchestrationOutcome(outcome)
  const status = asString(outcome.status)
  const cost = formatExecutionCostCoverage(outcome)
  const run = runLabelFromPath(asString(outcome.runPath) ?? asString(outcome.runId))
  const result = asString(outcome.result)
  const visibleResult = result ? reconcileClosedOrchestrationText(result, outcome) : result
  const learningState = asString(outcome.learning?.state)
  const learningDetail = asString(outcome.learning?.detail)

  const blocage = gateBlocked ? lireLeBlocage(outcome.gateReasons) : { fichiers: [] }
  /*
   * UNE CAUSE REPARABLE N'EST PAS UN ECHEC — c'est une ATTENTE.
   *
   * Vecu le 2026-08-27 : « ⛔ Travail NON integre — ton arbre principal a une base sale
   * · statut echoue · cout 1,32 $ », et la reponse de l'utilisateur : « je ne veux plus jamais voir
   * ce panneau sens interdit », « on ne finit jamais un tour sur un echec comme ca ». Le message
   * disait VRAI, mais il le disait comme un point final — alors que la cause se repare, que la
   * reprise est armee, et que le travail est intact et atteignable (`stagedRef`).
   *
   * Le defaut n'etait donc pas la franchise, c'etait la FINALITE. On ne fabrique pas le faux vert :
   * « EN ATTENTE » n'est pas « integre », la cause et les fichiers restent nommes, et une cause que
   * l'app ne peut PAS reparer seule (un conflit de contenu) garde son panneau d'arret — la sortie
   * honnete y est l'arbitrage humain, pas une attente qui n'aboutira jamais.
   */
  const attenteReparable = blocage.lecture?.repriseArmee === true
  const headline = gateBlocked
    ? blocage.lecture
      ? attenteReparable
        ? `⏳ Travail PAS ENCORE intégré, EN ATTENTE — ${blocage.lecture.cause}`
        : `⛔ Travail NON intégré — ${blocage.lecture.cause}`
      : blocage.brut
        ? `⛔ Travail NON intégré — blocage : ${blocage.brut}`
        : '⛔ Workflow ARRÊTÉ au contrôle final — résultat non validé'
    : invalid
      ? '⚠️ Workflow terminé mais le juge a REFUSÉ le résultat'
      : outcome.reused === true
        ? '↻ Workflow déjà en cours réutilisé (aucun nouveau run lancé)'
        : delivered
          ? '✅ Workflow terminé'
          : '⚠️ Workflow terminé — la livraison n’est pas prouvée'

  const facts = [
    // « statut echoue » sur une cause reparable est le mot qui a fait dire « ce panneau me rend
    // fou » : le run n'a pas echoue, sa publication attend. On dit l'attente, pas l'echec.
    status &&
      (attenteReparable ? 'statut en attente d’intégration' : `statut ${statutLisible(status)}`),
    cost && (cost.startsWith('coût ') ? cost : `coût ${cost}`),
    run && `run « ${run} »`
  ].filter((fact): fact is string => Boolean(fact))

  const lines = [facts.length ? `${headline} · ${facts.join(' · ')}` : headline]
  // `valid` mêle le juge et la publication : sans cette ligne, un run validé dont la publication
  // attend se lisait « la relecture n'a pas eu lieu ».
  const relecture = ligneDeRelecture(outcome.verdictDuJuge)
  if (relecture) lines.push(relecture)
  /*
   * LA CAUSE EST ÉCRITE POUR LE MODÈLE. Le compte rendu d'un arrêt au contrôle final disait
   * « corriger la cause nommée ci-dessus » sans en nommer aucune : les motifs du contrôle ne
   * vivaient que dans le panneau « Pourquoi » de l'écran. Le chat, qui doit lire la cause avant de
   * relancer (`CONSIGNE_RELANCE_APRES_ARRET`), n'avait rien à lire. L'écran garde son panneau.
   */
  if (plafondDuResultat === undefined && gateBlocked && !blocage.brut) {
    const motifs = (Array.isArray(outcome.gateReasons) ? outcome.gateReasons : [])
      .filter((motif): motif is string => typeof motif === 'string' && motif.trim().length > 0)
      .slice(0, MOTIFS_POUR_LE_MODELE_MAX)
      .map((motif) =>
        motif.length > MOTIF_POUR_LE_MODELE_LONGUEUR_MAX
          ? `${motif.slice(0, MOTIF_POUR_LE_MODELE_LONGUEUR_MAX)}…`
          : motif
      )
    if (motifs.length > 0) {
      lines.push('Cause, selon le contrôle final :', ...motifs.map((motif) => `- ${motif}`))
    }
    const fiche = asString(outcome.runPath)
    if (fiche) lines.push(`Fiche du run : ${fiche}`)
  }
  if (blocage.fichiers.length > 0) {
    lines.push(`Fichiers en cause : ${blocage.fichiers.join(', ')}`)
  }
  if (blocage.lecture?.copie) lines.push(blocage.lecture.copie)
  if (blocage.lecture) {
    // L'action d'abord, la promesse de reprise ensuite — et seulement quand elle est vraie.
    lines.push(
      `À faire : ${blocage.lecture.action}.${
        blocage.lecture.repriseArmee
          ? ' Le travail sera repris automatiquement ensuite, tu n’as pas à le relancer.'
          : ''
      }`
    )
  }
  if (learningState) {
    const learningLabels: Record<string, string> = {
      none: 'aucune leçon proposée',
      off: 'apprentissage désactivé',
      shadow: 'leçon simulée',
      inbox: 'leçon gardée en revue',
      escrow: 'leçon en attente de confirmation',
      published: 'leçon prouvée publiée',
      suppressed: 'doublon ou leçon non recevable écarté',
      unknown: 'état de la leçon inconnu'
    }
    /*
     * LES NOTES DES ÉTAPES SE COMPTENT : « aucune leçon proposée » s'affichait sous un run
     * dont l'étape learn venait d'en déposer deux. `inbox` sans détail = les seules notes du run
     * (`avecNotesDeposees`) : leur nombre EST le libellé ; sinon il s'ajoute à celui de l'état.
     */
    const compte = Number(outcome.learning?.notesEnRevue)
    const notes = Number.isInteger(compte) && compte > 0 ? compte : 0
    const enRevue =
      notes === 1
        ? '1 note candidate gardée en revue'
        : `${notes} notes candidates gardées en revue`
    const libelleEtat = learningLabels[learningState] ?? learningState
    const label =
      notes === 0
        ? libelleEtat
        : learningState === 'inbox' && !learningDetail?.trim()
          ? enRevue
          : `${libelleEtat} · ${enRevue}`
    // Le detail ne s'ajoute que s'il APPREND quelque chose. « aucune leçon proposée — aucune leçon
    // proposée pour ce run » disait deux fois la meme chose, ses deux moities venant de deux sources
    // qui s'ignorent (`outcome-learning-supervisor.ts` pour le detail, ce tableau pour le libelle).
    // Comparaison sur le fond : accents, casse et ponctuation retires, un detail qui ne fait que
    // repeter ou rallonger le libelle n'apporte rien a lire.
    const noyau = (texte: string): string =>
      texte
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
    const detail = learningDetail?.trim()
    const detailApporte = Boolean(detail) && !noyau(detail as string).startsWith(noyau(label))
    lines.push(`Brain : ${label}${detailApporte ? ` — ${detail}` : ''}`)
  }
  if (visibleResult)
    lines.push(
      '',
      plafondDuResultat === undefined
        ? visibleResult
        : boundedMarkdownResult(
            visibleResult,
            plafondDuResultat,
            asString(outcome.runPath) ?? undefined,
            asString(outcome.livrableEntier) ?? undefined
          )
    )
  if (closingNotice?.trim()) lines.push('', closingNotice.trim())
  if (delivered) lines.push('', ...deliveredClosingBlock(data, faitsDuRapport(result)))
  /*
   * UN ARRET REND LA MAIN, IL NE COUPE PAS LA CHAINE.
   *
   * Mesure, tour `ac411810-571a-4a7c-ae59-86be8c15e759` (saisie ts 1789564941442 :
   * « yavais pas de preprompt le mode auto a pas pu continuer ») : sur `gateBlocked`, ce texte
   * s'arretait au panneau d'arret, sans rubrique « Recommande ». Le mode auto lit exactement cette
   * rubrique comme repli de suite (`deciderRelanceAuto`, chat-auto-mode.ts) : sans elle il rend
   * `aucun-prompt` et s'eteint pile sur l'echec, apres 10,90 $ deja depenses. On ne fabrique AUCUN
   * vert ici — le panneau d'arret et sa cause restent en tete — on nomme seulement la suite
   * atteignable. Le garde-fou `prompt-identique` du mode auto borne la reprise a un seul essai.
   */
  else if (gateBlocked || invalid) {
    const action = blocage.lecture?.action
    // Reprise armée : la boucle relance seule ; demander de relancer doublerait la reprise.
    const suite = !action
      ? 'corriger la cause nommée ci-dessus, puis relancer la même demande'
      : attenteReparable
        ? action
        : `${action}, puis relancer la même demande`
    lines.push('', `👉 Recommandé : reprendre le travail arrêté — ${suite}.`)
  } else {
    // Une reprise livrée n'a pas ce pied : le conflit réglé se dit quand même, à la fin.
    const conflitRegle = asString(outcome.conflitRegle)
    if (conflitRegle) lines.push('', conflitRegle)
  }
  return lines.join('\n')
}
