/**
 * UI GÉNÉRATIVE — ce que la vue « UI générative » et le reste de l'app partagent.
 *
 * Une exploration de la vue est une VRAIE conversation d'Autowin : le même agent que le chat, avec
 * ses outils (internet, Brain, conversations passées, fichiers), sa mémoire et son modèle. Elle est
 * marquée à la création (`vue`) : la liste du chat l'écarte, la vue ne liste qu'elles, et chaque tour
 * reçoit la consigne d'écrire sa réponse en page React (`src/main/consignes/consigne-ui-generative.ts`).
 *
 * Une page = la réponse de l'agent à un message de la conversation : la demande tapée, ou le clic sur
 * un lien de la page précédente. La page affichée, c'est le dernier bloc ```jsx de la réponse.
 */

/** La vue qui possède une conversation, posée à sa création. Absente : un fil du chat. */
export const VUE_UI_GENERATIVE = 'ui-generative'
export type VueDeConversation = typeof VUE_UI_GENERATIVE

export function estDeLaVueUiGenerative(c: { vue?: unknown } | null | undefined): boolean {
  return c?.vue === VUE_UI_GENERATIVE
}

/** Le titre d'une exploration : le début de sa première demande. */
export const TITRE_UI_MAX = 80

/**
 * Le message qui part quand l'utilisateur clique un lien de la page : le libellé cliqué, et de quoi
 * le reconnaître pour l'afficher dans le fil des pages sans son préfixe.
 */
const PREFIXE_CLIC = 'Clic sur le lien « '
const SUFFIXE_CLIC = ' » de la page affichée.'

export function messageDuClic(libelle: string): string {
  return `${PREFIXE_CLIC}${libelle.trim()}${SUFFIXE_CLIC}`
}

/** La demande telle qu'on la montre : le libellé pour un clic, le texte tapé sinon. */
export function demandeLisible(message: string): string {
  return message.startsWith(PREFIXE_CLIC) && message.endsWith(SUFFIXE_CLIC)
    ? message.slice(PREFIXE_CLIC.length, -SUFFIXE_CLIC.length)
    : message
}

/**
 * Le code React d'une réponse de l'agent, même INACHEVÉE : le contenu du DERNIER bloc ```jsx (ou
 * ```tsx), gardé jusqu'à ce qui est arrivé s'il n'est pas encore fermé. L'agent peut écrire avant
 * (« je cherche… ») : seul ce bloc est la page. Sans bloc, rien : une réponse en prose n'est pas
 * du code, la vue la montre telle quelle.
 */
export function extraireCode(texte: string): string {
  const blocs = [...texte.matchAll(/```(?:jsx|tsx)[^\S\n]*\n([\s\S]*?)(?:```|$)/gu)]
  return (blocs.at(-1)?.[1] ?? '').trim()
}

/** Ce que l'agent a écrit HORS de la page : ce qu'il dit faire, ou pourquoi il n'a pas écrit de page. */
export function texteHorsPage(texte: string): string {
  return texte
    .replace(/```(?:jsx|tsx)[^\S\n]*\n[\s\S]*?(?:```|$)/gu, '')
    .split('\n')
    .filter((ligne) => !/^AUTOWIN_[A-Z]+_V\d+:/u.test(ligne.trim()))
    .join('\n')
    .trim()
}

/** Un message tel que la vue le lit dans sa conversation. */
export interface MessageLu {
  role: 'user' | 'assistant'
  content: string
  turnId?: string
  messageId?: string
  status?: string
  orientation?: boolean
}

/** Une page de l'exploration : une demande, et la réponse de l'agent. */
export interface PageDeConversation {
  /** Le tour qui l'a écrite : le même cadre de l'écriture à la page finie. */
  id: string
  demande: string
  /** Le code React de la page ; vide quand l'agent a répondu sans page. */
  code: string
  /** Ce que l'agent a écrit hors de la page. */
  texte: string
  /** Le tour a fini (bien ou mal) : la page ne s'écrit plus. */
  finie: boolean
}

/**
 * Les pages d'une conversation, dans l'ordre : chaque réponse de l'agent, sous la demande qui la
 * précède. Une consigne envoyée pendant un tour (orientation) précise ce tour, elle n'ouvre pas de
 * page. Une demande encore sans réponse n'est pas une page : la vue la montre comme en attente.
 */
export function pagesDeLaConversation(messages: readonly MessageLu[]): PageDeConversation[] {
  const pages: PageDeConversation[] = []
  let demande = ''
  for (const [rang, m] of messages.entries()) {
    if (m.role === 'user') {
      if (!m.orientation) demande = demandeLisible(m.content)
      continue
    }
    const texte = m.content ?? ''
    pages.push({
      id: m.turnId ?? m.messageId ?? `rang-${rang}`,
      demande,
      code: extraireCode(texte),
      texte: texteHorsPage(texte),
      finie: m.status !== 'streaming'
    })
  }
  return pages
}
