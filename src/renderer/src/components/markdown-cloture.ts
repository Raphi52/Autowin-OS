/**
 * LE BLOC DE CLOTURE, isole du rendu.
 *
 * Pourquoi ce fichier (2026-09-12) : `splitFinalSummary` vivait dans `Markdown.tsx`, un fichier de
 * COMPOSANTS. Exporter une fonction pure a cote d'un composant casse le rechargement a chaud de
 * React (`react-refresh/only-export-components`, erreur de lint) et obligeait chaque test qui
 * doublait `./Markdown` a penser a la re-exporter -- deux tests sont tombes pour cette seule
 * raison. Meme decoupe que `markdown-recommandation.ts`, deja voisin.
 */
import {
  blocsDeCodeMarkdown,
  markdownCodeLineProtection
} from '../../../shared/orchestration-outcome'
import { texteVisibleDUnePage } from '../../../shared/pages-html-pour-le-modele'
import { MAX_INLINE_HTML_CHARS } from './chat-html-inline'
import { tokenizeMarkdownCodeBlocks } from './markdown-blocs'

export type FinalSummaryParts = {
  before: string
  summary: string
  /** Ce qui suit le bloc : rendu NORMALEMENT, hors du lisere, jamais perdu. */
  after: string
}

/**
 * LE DEPOUILLEMENT DU DECOR, avant toute reconnaissance de libelle.
 *
 * Signale par l'utilisateur : « des fois il s'affiche pas ». Deux formes reelles echappaient a la
 * detection, donc au lisere. La PUCE, d'abord : un bloc de cloture ecrit en liste n'etait pas vu.
 * Et surtout le bloc RETROGRADE par le main — sur un run non valide,
 * `demoteUnvalidatedSuccessClaims` remplace `✅ Fait` par `⚠️ Fait — AUTO-DECLARE`, et l'emoji
 * n'etait plus reconnu. Le cadre disparaissait donc exactement sur les reponses ou l'etat est le
 * plus important a lire.
 */
function sansDecorDeLibelle(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*+]|\d+[.)])\s+/u, '')
    .replace(/^#+\s*/u, '')
    .replace(/^(?:\*\*|__)/u, '')
    .trim()
}

/** `✅` sur un run livre, `⚠️` quand le main a retrograde l'etiquette : le meme bloc, deux etats. */
const MARQUE_FAIT = /^(?:✅|⚠)️?\s*(?:\*\*)?Fait(?:\*\*)?(?:\s*(?:[:：]|[—–-]).*|\s*\*\*)?$/u

const MARQUE_RECOMMANDE = /^👉️?\s*(?:\*\*)?Recommandé(?:\*\*)?(?:\s*(?:[:：]|[—–-])(.*)|\s*\*\*)?$/u

const FINAL_SUMMARY_LABELS = [
  MARQUE_FAIT,
  /^📍️?\s*(?:\*\*)?Maintenant(?:\*\*)?(?:\s*(?:[:：]|[—–-]).*|\s*\*\*)?$/u,
  /^⏳️?\s*(?:\*\*)?Reste à faire(?:\*\*)?(?:\s*(?:[:：]|[—–-]).*|\s*\*\*)?$/u,
  MARQUE_RECOMMANDE
]

// Un titre seul peut être séparé du conseil par des lignes vides. Seul le premier
// paragraphe du conseil appartient au cadre, jamais le bloc distinct qui suit.
function finDeRecommandation(lines: string[], index: number, protectedLines: Set<number>): number {
  const enLigne = MARQUE_RECOMMANDE.exec(sansDecorDeLibelle(lines[index]))?.[1]
  let fin = index + 1
  if (lines[fin]?.trim() === '' && !enLigne?.replace(/\*\*/gu, '').trim()) {
    while (fin < lines.length && lines[fin].trim() === '') fin += 1
    if (
      fin === lines.length ||
      protectedLines.has(fin + 1) ||
      /^(?:#{1,6}\s|---$|AUTOWIN_\w+_V1|✅|⚠|📍|⏳|❓|👉)/u.test(lines[fin].trim())
    ) {
      return index + 1
    }
  }
  while (fin < lines.length && lines[fin].trim() !== '') fin += 1
  return fin
}

function derniereCloture(
  lines: string[],
  protectedLines?: Set<number>
): { markerIndex: number; recommendationIndex: number } {
  let markerIndex = -1
  let recommendationIndex = -1
  let candidateIndex = -1
  let nextLabelIndex = 0

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!protectedLines?.has(index + 1)) {
      const nu = sansDecorDeLibelle(line)
      const labelIndex = FINAL_SUMMARY_LABELS.findIndex((pattern) => pattern.test(nu))
      if (labelIndex === 0) {
        candidateIndex = index
        nextLabelIndex = 1
      } else if (labelIndex >= 0 && candidateIndex >= 0) {
        if (labelIndex === nextLabelIndex) {
          nextLabelIndex += 1
          if (nextLabelIndex === FINAL_SUMMARY_LABELS.length) {
            markerIndex = candidateIndex
            recommendationIndex = index
            candidateIndex = -1
            nextLabelIndex = 0
          }
        } else {
          candidateIndex = -1
          nextLabelIndex = 0
        }
      }
    }
  }

  return { markerIndex, recommendationIndex }
}

export function splitFinalSummary(text: string): FinalSummaryParts | null {
  const lines = text.split('\n')
  const protectedLines = markdownCodeLineProtection([text])[0]
  const classique = derniereCloture(lines, protectedLines)
  let markerIndex = classique.markerIndex
  let summaryEnd = -1

  // Le modèle peut avoir mis les quatre titres dans une page. Ne reconnaître que les pages
  // réellement rendues, sans ouvrir de code cité ni découper le HTML à l'intérieur de ses balises.
  if (text.includes('html-render') && text.includes('Recommandé')) {
    for (const { start, end, lang } of blocsDeCodeMarkdown(text) ?? []) {
      if (lang !== 'html-render' || start - 1 <= markerIndex) continue
      const [page] = tokenizeMarkdownCodeBlocks(lines.slice(start - 1, end).join('\n'))
      if (page?.kind !== 'html-render' || page.content.length > MAX_INLINE_HTML_CHARS) continue
      const visible = texteVisibleDUnePage(
        page.content.replace(/<(pre|code)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
      )
      if (derniereCloture(visible.split('\n')).markerIndex < 0) continue
      markerIndex = start - 1
      summaryEnd = end
    }
  }
  if (markerIndex < 0) return null

  let beforeEnd = markerIndex
  let separatorIndex = markerIndex - 1
  while (separatorIndex >= 0 && lines[separatorIndex].trim() === '') separatorIndex -= 1
  if (separatorIndex >= 0 && lines[separatorIndex].trim() === '---') beforeEnd = separatorIndex

  if (summaryEnd < 0)
    summaryEnd = finDeRecommandation(lines, classique.recommendationIndex, protectedLines)

  return {
    before: lines.slice(0, beforeEnd).join('\n').replace(/\n+$/u, ''),
    summary: lines.slice(markerIndex, summaryEnd).join('\n'),
    after: lines.slice(summaryEnd).join('\n').replace(/^\n+/u, '')
  }
}
