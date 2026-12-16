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
import { rangsDeLaCloture, suiteDeLaRecommandation } from '../../../shared/rubriques-de-cloture'

export type FinalSummaryParts = {
  before: string
  summary: string
  /** Ce qui suit le bloc : rendu NORMALEMENT, hors du lisere, jamais perdu. */
  after: string
}

// Un titre seul peut être séparé du conseil par des lignes vides. Seul le premier
// paragraphe du conseil appartient au cadre, jamais le bloc distinct qui suit.
function finDeRecommandation(lines: string[], index: number, protectedLines: Set<number>): number {
  const enLigne = suiteDeLaRecommandation(lines[index])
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

export function splitFinalSummary(text: string): FinalSummaryParts | null {
  const lines = text.split('\n')
  const protectedLines = markdownCodeLineProtection([text])[0]
  const classique = rangsDeLaCloture(lines, protectedLines)
  let markerIndex = classique?.[0] ?? -1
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
      if (!rangsDeLaCloture(visible.split('\n'), new Set())) continue
      markerIndex = start - 1
      summaryEnd = end
    }
  }
  if (markerIndex < 0) return null

  let beforeEnd = markerIndex
  let separatorIndex = markerIndex - 1
  while (separatorIndex >= 0 && lines[separatorIndex].trim() === '') separatorIndex -= 1
  if (separatorIndex >= 0 && lines[separatorIndex].trim() === '---') beforeEnd = separatorIndex

  if (summaryEnd < 0 && classique)
    summaryEnd = finDeRecommandation(lines, classique[3], protectedLines)

  return {
    before: lines.slice(0, beforeEnd).join('\n').replace(/\n+$/u, ''),
    summary: lines.slice(markerIndex, summaryEnd).join('\n'),
    after: lines.slice(summaryEnd).join('\n').replace(/^\n+/u, '')
  }
}
