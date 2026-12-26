/**
 * HELPERS PURS du fil, ISOLES des composants.
 *
 * Un fichier de composants qui exporte AUSSI des fonctions casse le rafraichissement a chaud :
 * `vite-plugin-react` refuse le module (« Could not Fast Refresh ») et invalide son PARENT — tout
 * l'arbre React est remonte et l'etat local perdu (mesure du 2026-09-02, journal du serveur de
 * dev). Les `eslint-disable react-refresh/only-export-components` qui vivaient a cote de chaque
 * fonction faisaient taire l'avertissement sans regler le defaut.
 */
import type { ChatActionPart } from './chat-view-model'
import { langueCourante } from '../langue'
import { traduireChatFil } from '../textes-ecrans/chat-fil'

/**
 * PASTILLE D'ICONE PAR FAMILLE D'OUTIL (design converge). Le lisere porte le STATUT, l'icone porte
 * la NATURE : sans elle, « edit_file · verify » se lit comme deux libelles interchangeables. Un
 * outil inconnu recoit le point neutre — jamais l'icone d'une famille voisine, qui mentirait.
 */
const ICONE_FAMILLE: Record<string, string> = {
  navigate: '🧭',
  chat_send: '💬',
  orchestrate: '🎯',
  create_conversation: '💬',
  rename_conversation: '💬',
  remove_conversation: '💬',
  set_role: '🎯',
  resolve_decision: '⚖️',
  load_graph: '🗺️',
  get_state: '👁️',
  edit_file: '🔧',
  write_file: '🔧',
  read_file: '👁️',
  verify: '🧪',
  remember: '🧠',
  brain_query: '🔍',
  search: '🔍'
}

/** Icone de la famille d'un outil ; '•' (neutre) si la famille est inconnue. */
export function iconeFamille(name: string): string {
  return ICONE_FAMILLE[name] ?? '•'
}

/**
 * L4 : la RAISON du lien entre deux actions consecutives. `PersistedChatActionPart` ne porte pas de
 * `parentActionId` — on ne l'invente pas : la raison se DEDUIT de (verdict precedent -> outil
 * suivant), et sans regle applicable AUCUNE etiquette n'est posee (une etiquette constante
 * fabriquerait une causalite inexistante).
 */
export function raisonDuLien(
  prev: ChatActionPart | undefined,
  current: ChatActionPart
): string | undefined {
  if (!prev) return undefined
  if (prev.ok === false) {
    return traduireChatFil(
      prev.name === current.name ? 'lien.deuxiemeTentative' : 'lien.repriseApresEchec',
      langueCourante()
    )
  }
  if (prev.ok === true && (current.name === 'verify' || current.name === 'judge')) {
    return traduireChatFil('lien.verification', langueCourante())
  }
  return undefined
}

/**
 * CIBLE d'une action, lue dans ses arguments. Sans elle, deux `edit_file` consecutifs rendent deux
 * lignes IDENTIQUES : l'utilisateur voit qu'il se passe quelque chose sans savoir SUR QUOI — grief
 * exact (« on sait pas ce que le model est en train de faire au premier coup d'oeil »).
 * Aucun champ connu -> `undefined` : on prefere le seul libelle d'outil a une cible inventee.
 */
const CLES_CIBLE = [
  'path',
  'file',
  'filePath',
  'target',
  'query',
  'command',
  'task',
  'view',
  'title',
  'name',
  'text'
] as const

/** Une cible plus longue ne se lit plus dans une sous-ligne : on la coupe par la TETE du chemin. */
const MAX_CIBLE = 72

export function resumeCible(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const record = args as Record<string, unknown>
  for (const cle of CLES_CIBLE) {
    const valeur = record[cle]
    if (typeof valeur !== 'string') continue
    const propre = valeur.trim().split(/\r?\n/u)[0]
    if (!propre) continue
    return propre.length > MAX_CIBLE ? `…${propre.slice(-MAX_CIBLE)}` : propre
  }
  return undefined
}

/**
 * Tâche d'une action interrompue, si on peut la retrouver. C'est elle qui permet de REPRENDRE d'un
 * clic : relancée à l'identique, elle retombe sur l'acquis persisté du run mort et repart à la phase
 * suivante — au lieu d'obliger l'utilisateur à retaper sa demande.
 */
export function interruptedTask(actions: ChatActionPart[]): string | undefined {
  for (const action of actions) {
    if (!action.interrupted) continue
    const task = (action.args as { task?: unknown } | undefined)?.task
    if (typeof task === 'string' && task.trim()) return task.trim()
  }
  return undefined
}

/**
 * Tâche d'une action ÉCHOUÉE, si on peut la retrouver — pour la RELANCER d'un clic. Distincte de
 * `interruptedTask` : un échec se re-lance (re-run), un tour interrompu se reprend (acquis persisté).
 * Sans elle, un échec n'offrait AUCUN levier : l'utilisateur voyait « erreur » sans quoi faire.
 */
export function failedTask(actions: ChatActionPart[]): string | undefined {
  for (const action of actions) {
    if (action.ok !== false) continue
    const task = (action.args as { task?: unknown } | undefined)?.task
    if (typeof task === 'string' && task.trim()) return task.trim()
  }
  return undefined
}

/**
 * LIGNE D'ETAT AU LANCEMENT d'un travail (orchestration). Entre le clic et le premier signe de vie,
 * le fil ne disait que « 1 action en cours » : l'utilisateur ne savait ni QUOI tournait, ni OU.
 * Rendue seulement tant qu'aucun battement (`progress`) n'est arrive — ensuite c'est lui qui parle.
 */
export function ligneEtatLancement(actions: ChatActionPart[]): string | undefined {
  const enVol = actions.find(
    (action) =>
      action.name === 'orchestrate' &&
      action.ok === undefined &&
      !action.interrupted &&
      !action.progress
  )
  if (!enVol) return undefined
  const task = (enVol.args as { task?: unknown } | undefined)?.task
  const quoi =
    typeof task === 'string' && task.trim()
      ? ` : « ${task.trim().length > 100 ? `${task.trim().slice(0, 99)}…` : task.trim()} »`
      : ''
  return traduireChatFil('lancement.ligne', langueCourante(), { quoi })
}

/**
 * BATTEMENT D'UNE ORCHESTRATION, decoupe pour la capsule (2026-10-10, capsule 2 « Phase
 * dans la capsule »). Le processus principal l'ecrit `<duree> · <phase> · <dernier fait>`
 * (`battementDOrchestration`, src/main/verify/verify-battement.ts), la duree au format de `dureeCourte` :
 * « 45 s », « 3 min », « 4 min 12 s ».
 *
 * La capsule affiche deja la duree (pastille) et la phase (en rose) : les laisser en tete de la
 * ligne de vie les ecrirait DEUX fois cote a cote. On ne retire la phase que si elle est CONNUE
 * (`phase`, lue dans les choix du pipeline) : le second segment peut aussi etre un nom d'outil
 * (« Bash »), et deviner la phase sur un mot ferait disparaitre une vraie information.
 */
export function decouperBattement(
  battement: string,
  phase?: string
): { duree?: string; fait: string } {
  const tete = /^(\d+ s|\d+ min(?: \d+ s)?|\d+ h(?: \d+ min)?) · (.*)$/.exec(battement)
  if (!tete) return { fait: battement }
  const reste = tete[2]
  const fait = phase && reste.startsWith(`${phase} · `) ? reste.slice(phase.length + 3) : reste
  return { duree: tete[1], fait }
}
