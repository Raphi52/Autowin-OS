/** Projection des parties d'une réponse en blocs visibles, sans modifier l'historique. */
import { estFichierSource, estTableDeTraduction } from '../../../shared/artifacts'
import { markdownCodeContinuationPrefixes } from '../../../shared/orchestration-outcome'
import { FLUX_LECTURE_RETENUE } from '../../../shared/lecture-retenue'
import { parseAskDecision, type AskDecision } from './ask-choices'
import { parseScoutSuggestions, type SuggestionGroup } from './scout-suggestions'
import { parseScoutTable, texteAutourDuTableauScout } from './scout-table'
import {
  candidatsDepuisScoutTable,
  extraireCandidatsAffiches,
  texteSansChargeJson,
  type CandidatAffiche
} from './veille-candidats-message'
import type {
  ChatActionPart,
  ChatArtifactPart,
  ChatErrorPart,
  ChatPart,
  ChatTextPart
} from './chat-view-types'

type ChatDisplayPart = ChatTextPart | ChatActionPart | ChatArtifactPart | ChatErrorPart
export type ChatActivityBlock = { kind: 'activity'; actions: ChatActionPart[] }
/**
 * PILE D'IMAGES (2026-10-18 : « un moyen de grouper ces blocs car souvent ils
 * s'enchainent »). Deux images ou plus qui se suivent sans texte entre elles ne font plus qu'un
 * bloc ; une image seule reste une capsule ordinaire. Rendu par `ArtifactPile.tsx`.
 */
export type ChatArtifactPileBlock = {
  kind: 'artifact-pile'
  artifacts: ChatArtifactPart['artifact'][]
}
export type ChatSuggestionsBlock = { kind: 'suggestions'; groups: SuggestionGroup[] }
export type ChatCandidatsPickBlock = {
  kind: 'candidats-pick'
  candidats: CandidatAffiche[]
  /** Le texte d'origine du scout : il porte la ligne `CIBLE:`/`CIBLES:` qui pré-coche les cases. */
  texteScout?: string
  /**
   * Vrai pour un TABLEAU de scout : ses pistes vivent dans la mémoire du scout, qui peut noter le
   * motif d'une piste décochée (« Pourquoi pas ? », piste 2). Les candidats de la veille
   * web vivent ailleurs et ont leur propre « Écarter ».
   */
  deTableauScout?: boolean
}
export type ChatAskDecisionBlock = {
  kind: 'ask-decision'
  decision: AskDecision
  /**
   * IDENTITE STABLE de la question, celle de l'action `ask` qui l'a produite.
   *
   * VECU le 2026-08-26 : le bloc etait rendu avec `key={index}` et son verrou « deja repondu »
   * vivait en etat LOCAL. Tout re-groupement du flux (une part de texte qui arrive, un reçu de
   * directive insere) decalait l'index, React demontait/remontait le bloc, et le verrou repartait
   * a zero -- d'ou le spam-clic qui envoyait autant de reponses que de clics.
   */
  askId: string
}
export type ChatRenderBlock =
  | ChatTextPart
  | ChatArtifactPart
  | ChatArtifactPileBlock
  | ChatErrorPart
  | ChatActivityBlock
  | ChatSuggestionsBlock
  | ChatCandidatsPickBlock
  | ChatAskDecisionBlock

export function stripAssistantThinking(text: string): string {
  let sanitized = text

  // Le raisonnement peut occuper plusieurs lignes.
  sanitized = sanitized.replace(/<think(?:\s[^>]*)?>[\s\S]*?<\/think\s*>/gi, '')
  // Une fermeture orpheline termine un raisonnement dont on n’a pas reçu le début.
  while (/<\/think\s*>/i.test(sanitized)) {
    sanitized = sanitized.replace(/^[\s\S]*?<\/think\s*>/i, '')
  }
  // Le raisonnement en cours reste masqué.
  sanitized = sanitized.replace(/<think(?:\s[^>]*)?>[\s\S]*$/gi, '')
  // Une balise incomplète ne doit pas clignoter à l’écran.
  sanitized = sanitized.replace(/<t(?:h(?:i(?:n(?:k(?:\s[^>]*)?)?)?)?)?$/i, '')
  sanitized = sanitized.replace(/^[\s\S]*?<\/(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/i, '')

  return sanitized
}

export function coalesceAssistantParts(parts: ChatPart[]): ChatDisplayPart[] {
  const compact: ChatDisplayPart[] = []
  /** La ligne « Lecture retenue », rangée en tête à la fin. */
  let lecture: ChatDisplayPart | undefined
  const textParts = parts.filter((part): part is ChatTextPart => part.kind === 'text')
  const continuationPrefixes = markdownCodeContinuationPrefixes(textParts.map((part) => part.text))
  let textIndex = 0
  let pendingText: Array<{ text: string; continuationPrefix?: string; at?: number }> = []
  const flushText = (): void => {
    // Même séparateur que `markdownCodeLineProtection` / `reconcileClosedOrchestrationTextParts` :
    // hydratation et affichage doivent projeter exactement le même flux Markdown.
    const text = stripAssistantThinking(pendingText.map((part) => part.text).join('\n'))
    // La décision de vacuité peut ignorer les espaces, mais la source rendue ne le peut pas : une
    // indentation de quatre espaces est un bloc de code CommonMark et les espaces finaux peuvent
    // appartenir à une preuve. `trim()` changeait donc la sémantique entre hydratation et écran.
    if (text.trim()) {
      const continuationPrefix = pendingText[0]?.continuationPrefix
      // L'heure du bloc fusionne est celle de sa PREMIERE part datee (rail du tour).
      const at = pendingText.find((part) => part.at !== undefined)?.at
      compact.push({
        kind: 'text',
        text,
        ...(continuationPrefix ? { markdownContinuationPrefix: continuationPrefix } : {}),
        ...(at === undefined ? {} : { at })
      })
    }
    pendingText = []
  }
  for (const part of parts) {
    if (part.kind !== 'text') {
      flushText()
      compact.push(part)
      continue
    }
    // La ligne « Lecture retenue » ne se fond pas dans la réponse qui la suit : elle reste un bloc
    // à part pour être repérée d'un coup d'œil. Elle se range TOUJOURS en tête du
    // message : lue en parallèle du modèle, elle peut arriver après le début de sa
    // réponse, qu'elle ne doit ni couper en deux ni suivre. Le texte autour reste d'un seul tenant.
    if (part.streamId === FLUX_LECTURE_RETENUE) {
      textIndex++
      if (part.text.trim() && !lecture)
        lecture = {
          kind: 'text',
          text: part.text.trim(),
          lectureRetenue: true,
          ...(part.at === undefined ? {} : { at: part.at })
        }
      continue
    }
    pendingText.push({
      text: part.text,
      continuationPrefix: continuationPrefixes[textIndex++],
      ...(part.at === undefined ? {} : { at: part.at })
    })
  }
  flushText()
  return lecture ? [lecture, ...compact] : compact
}

export function groupAssistantActivity(parts: ChatPart[]): ChatRenderBlock[] {
  const blocs: ChatRenderBlock[] = []
  for (const part of coalesceAssistantParts(parts)) {
    switch (part.kind) {
      case 'text':
        ajouterTexte(blocs, part)
        break
      case 'action':
        ajouterAction(blocs, part)
        break
      case 'artifact':
        if (artefactVisible(part.artifact)) empilerImage(blocs, part)
        break
      case 'error':
        blocs.push(part)
    }
  }
  // Seul le dernier choix passe après le compte rendu. Les autres gardent leur place.
  const dernier = blocs.findLastIndex((bloc) => bloc.kind === 'ask-decision')
  if (dernier >= 0 && dernier < blocs.length - 1) blocs.push(...blocs.splice(dernier, 1))
  return blocs
}

function ajouterTexte(blocs: ChatRenderBlock[], part: ChatTextPart): void {
  if (part.lectureRetenue) {
    blocs.push(part)
    return
  }
  // Priorité au tableau sélectionnable, puis aux candidats de veille, puis aux suggestions.
  const lignes = parseScoutTable(part.text)
  if (lignes) {
    const autour = texteAutourDuTableauScout(part.text)
    if (autour?.avant.trim()) blocs.push({ ...part, text: autour.avant })
    blocs.push({
      kind: 'candidats-pick',
      candidats: candidatsDepuisScoutTable(lignes),
      texteScout: part.text,
      deTableauScout: true
    })
    // La clôture après le tableau ne continue aucun bloc de code antérieur.
    if (autour?.apres.trim())
      blocs.push({
        kind: 'text',
        text: autour.apres,
        ...(part.at === undefined ? {} : { at: part.at })
      })
    return
  }
  const candidats = extraireCandidatsAffiches(part.text)
  if (candidats) {
    const synthese = texteSansChargeJson(part.text)
    if (synthese) blocs.push({ ...part, text: synthese })
    blocs.push({ kind: 'candidats-pick', candidats, texteScout: part.text })
    return
  }
  const groups = parseScoutSuggestions(part.text)
  blocs.push(groups ? { kind: 'suggestions', groups } : part)
}

function ajouterAction(blocs: ChatRenderBlock[], part: ChatActionPart): void {
  const decision = parseAskDecision(part)
  // Une exécution conserve son activité dépliable même si elle pose aussi une question.
  if (!decision || part.name === 'orchestrate') {
    const dernier = blocs.at(-1)
    if (dernier?.kind === 'activity') dernier.actions.push(part)
    else blocs.push({ kind: 'activity', actions: [part] })
  }
  if (!decision) return
  if (part.name === 'orchestrate') {
    blocs.push({ kind: 'ask-decision', decision, askId: `run:${part.actionId ?? blocs.length}` })
    return
  }
  // Une question reposée avec des options affinées remplace le choix devenu caduc.
  const question = normaliserQuestion(decision.question)
  const ancienne = blocs.findIndex(
    (bloc) =>
      bloc.kind === 'ask-decision' && normaliserQuestion(bloc.decision.question) === question
  )
  if (ancienne >= 0) blocs.splice(ancienne, 1)
  blocs.push({ kind: 'ask-decision', decision, askId: part.actionId || `ask:${blocs.length}` })
}

function artefactVisible({ source, name }: ChatArtifactPart['artifact']): boolean {
  // Les pièces jointes explicites restent visibles, même si elles portent le nom d'un fichier source.
  if (source.tool !== 'file_change') return true
  const chemin = source.originalPath ?? name
  return !estFichierSource(chemin) && !estTableDeTraduction(chemin)
}

/** Une photo livrée doit rester visible même juste après une capture de travail. */
function estImageEmpilable(artifact: ChatArtifactPart['artifact']): boolean {
  return !artifact.openInChat && (artifact.kind === 'image' || artifact.kind === 'vector')
}

/**
 * Une image qui SUIT immédiatement une autre image (aucun texte, aucune action affichée entre
 * elles) rejoint sa pile, ou en ouvre une avec elle. Tout autre artefact garde son propre bloc.
 */
function empilerImage(blocks: ChatRenderBlock[], part: ChatArtifactPart): void {
  if (!estImageEmpilable(part.artifact)) {
    blocks.push(part)
    return
  }
  const previous = blocks.at(-1)
  if (previous?.kind === 'artifact-pile') {
    previous.artifacts.push(part.artifact)
    return
  }
  if (previous?.kind === 'artifact' && estImageEmpilable(previous.artifact)) {
    blocks[blocks.length - 1] = {
      kind: 'artifact-pile',
      artifacts: [previous.artifact, part.artifact]
    }
    return
  }
  blocks.push(part)
}

function normaliserQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ').toLowerCase()
}
