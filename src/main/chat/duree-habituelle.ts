/**
 * LA DURÉE HABITUELLE D'UN TOUR, PAR COMMANDE : « 12 min, d'habitude 21 à 48 min ».
 *
 * Mesurée sur `reasoningMs`, posée par le processus principal à la fin de chaque tour : même origine
 * que le compteur affiché. Un tour coupé, en échec ou sans durée ne compte pas, comme dans
 * `resultats-reels-workflows.ts` : jamais un zéro à la place d'une mesure absente.
 */
import { quantile } from '../../shared/perf-lag'
import { TOURS_MIN, type DureeHabituelle } from '../../shared/duree-habituelle'
import type { Conversation, ConversationStore, Msg } from '../store/conversations'

/** Groupe des demandes sans commande en tête. */
const LIBRE = ''
/** Un calcul sert à tous les tours lancés dans la minute. */
const FRAICHEUR_MS = 60_000

/** `/build` en tête de la demande, casse et espaces ignorés. Un chemin (`/c/Users`) n'en est pas une. */
export function commandeDeTete(texte: string): string {
  return /^\s*(\/[a-z][\w-]*)(?=\s|$)/i.exec(texte)?.[1].toLowerCase() ?? LIBRE
}

/** Le texte d'un fil archivé se relit sur le disque à chaque lecture : sa commande, une seule fois. */
const commandes = new WeakMap<Msg, string>()
function commandeDuMessage(demande: Msg | undefined): string {
  if (!demande) return LIBRE
  let commande = commandes.get(demande)
  if (commande === undefined) {
    const { content } = demande as { content: unknown }
    commande = typeof content === 'string' ? commandeDeTete(content) : LIBRE
    commandes.set(demande, commande)
  }
  return commande
}

/** Chaque réponse avec la demande qui l'a lancée. Une orientation précise un tour, elle n'en ouvre pas. */
function* reponses(messages: readonly Msg[]): Generator<{ reponse: Msg; demande?: Msg }> {
  let demande: Msg | undefined
  for (const message of messages) {
    if (message.role === 'assistant') yield { reponse: message, demande }
    else if (!message.orientation) demande = message
  }
}

export function dureesHabituelles(
  fils: Iterable<Pick<Conversation, 'messages'>>
): Map<string, DureeHabituelle> {
  const mesures = new Map<string, number[]>()
  for (const { messages } of fils) {
    for (const { reponse, demande } of reponses(messages)) {
      const ms: unknown = reponse.reasoningMs
      if (reponse.status !== 'completed') continue
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) continue
      const commande = commandeDuMessage(demande)
      const groupe = mesures.get(commande)
      if (groupe) groupe.push(ms)
      else mesures.set(commande, [ms])
    }
  }
  const fourchettes = new Map<string, DureeHabituelle>()
  for (const [commande, durees] of mesures) {
    if (durees.length < TOURS_MIN) continue
    durees.sort((a, b) => a - b)
    fourchettes.set(commande, {
      basMs: quantile(durees, 0.25),
      hautMs: quantile(durees, 0.75),
      tours: durees.length
    })
  }
  return fourchettes
}

/** La fourchette du tour `turnId`, d'après la commande de sa demande. `null` : rien d'assez mesuré. */
export function lecteurDeDureeHabituelle(
  store: Pick<ConversationStore, 'listAvecMessages' | 'listAvecTexte'>,
  maintenant: () => number = Date.now
): (turnId: string) => DureeHabituelle | null {
  let calcul: { quand: number; fourchettes: Map<string, DureeHabituelle> } | undefined
  return (turnId) => {
    if (!turnId) return null
    // Le tour en cours est dans un fil en mémoire, parmi les derniers touchés.
    for (const { messages } of store.listAvecMessages()) {
      for (const { reponse, demande } of reponses(messages)) {
        if (reponse.turnId !== turnId) continue
        if (!calcul || maintenant() - calcul.quand > FRAICHEUR_MS)
          calcul = { quand: maintenant(), fourchettes: dureesHabituelles(store.listAvecTexte()) }
        return calcul.fourchettes.get(commandeDuMessage(demande)) ?? null
      }
    }
    return null
  }
}
