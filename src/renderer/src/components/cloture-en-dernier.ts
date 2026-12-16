import type { PersistedChatPart } from '../../../shared/chat-turn'
import { lireLigneBesoin } from '../../../shared/ligne-besoin'
import { outilsFaussementAbsents } from '../../../shared/outil-pretendu-absent'
import { splitFinalSummary } from './markdown-cloture'

/**
 * Anciens tours sans trace de remplacement (conv-2601). Exiger deux réponses
 * complètes issues d'appels distincts ET l'indice de la relance (action en
 * échec ou outil annoncé absent puis utilisé). La ligne de besoin distingue
 * une réponse entière d'un exemple ou d'un simple point d'étape.
 * Le lecteur garde les textes d'origine et replie seulement les bilans dépassés.
 */
export function anciensBilansRemplaces(parts: readonly PersistedChatPart[]): Set<number> {
  const aReplier = new Set<number>()
  const echec = parts.findIndex((part) => part.kind === 'action' && part.ok === false)
  const outilsUtilises = new Set<string>()
  let derniereIteration: number | undefined
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (derniereIteration !== undefined && part.kind === 'action' && part.ok)
      outilsUtilises.add(part.name)
    if (part.kind !== 'text' || !part.streamId) continue
    const flux = /^(?:(\d+):\d+|fallback:(\d+))$/u.exec(part.streamId)
    if (!flux || !lireLigneBesoin(part.text) || !splitFinalSummary(part.text)) continue
    const iteration = Number(flux[1] ?? flux[2])
    if (derniereIteration === undefined) derniereIteration = iteration
    else if (
      iteration < derniereIteration &&
      ((echec >= 0 && echec < i) || outilsFaussementAbsents(part.text, [...outilsUtilises]).length)
    )
      aReplier.add(i)
  }
  return aReplier
}

/**
 * LE BLOC DE CLOTURE SE LIT EN DERNIER.
 *
 * Demande de l'utilisateur du 2026-09-12, capture a l'appui : le modele avait ecrit sa cloture,
 * PUIS depose une lecon (carte d'action), PUIS ajoute une phrase. L'affichage suivant l'ordre
 * d'emission, le cadre dore — le resume qu'on lit d'un coup d'oeil — se retrouvait enterre au
 * milieu du message.
 *
 * On DEPLACE, on ne masque rien : le morceau qui porte le bloc de cloture passe en fin de message,
 * l'ordre relatif de tout le reste est conserve. Si le message porte plusieurs blocs (une reprise
 * apres relance), seul le DERNIER est deplace — c'est celui qui clot vraiment le tour.
 */
export function clotureEnDernier<T extends { kind: string }>(parts: readonly T[]): T[] {
  let index = -1
  for (let position = parts.length - 1; position >= 0; position -= 1) {
    const part = parts[position]
    if (part.kind !== 'text') continue
    const texte = (part as unknown as { text?: string }).text
    if (typeof texte === 'string' && splitFinalSummary(texte)) {
      index = position
      break
    }
  }
  // Absent, ou deja en dernier : on rend le tableau d'origine, donc aucun re-rendu inutile.
  if (index < 0 || index === parts.length - 1) return parts as T[]
  const reordonne = parts.slice()
  const [cloture] = reordonne.splice(index, 1)
  reordonne.push(cloture)
  return reordonne
}
