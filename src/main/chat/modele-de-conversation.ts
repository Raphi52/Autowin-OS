/**
 * LE MODÈLE D'UN TOUR DE CHAT, quand la conversation a choisi le sien.
 *
 * Demande du 2026-10-11 : le modèle est propre à chaque conversation. Le fil peut
 * mémoriser un modèle (`Conversation.modeleChoisi`) ; à défaut, le tour part sur le rôle
 * orchestrateur de l'application, comme avant.
 *
 * Le choix est validé quand il est posé, mais le catalogue de modèles BOUGE : un modèle retiré ou
 * un fournisseur déconnecté après coup ferait échouer le tour au premier appel, sans dire pourquoi.
 * On le revalide donc au départ du tour. Un choix devenu indisponible n'est PAS avalé : l'appelant
 * reçoit le motif et l'écrit dans le fil avant de partir sur le modèle par défaut.
 */
import type { ImportedModel } from '../modeles/models'
import type { AppCommandBus } from '../commands/commands'
import type { ReasoningEffort, RoleBinding } from '../profil/roles'
import { assertRuntimeBindingAvailable } from '../topologie/runtime-topology'
import type { Conversation, ModeleDeConversation } from '../store/conversations'

type ChoixDuFil = Pick<Conversation, 'modeleChoisi' | 'modeleSousAgents'>

/** Un enfant reçoit une copie du choix effectif, même si le chef change ensuite de modèle. */
export function modeleEffectifSousAgents(conv?: ChoixDuFil): ModeleDeConversation | undefined {
  return conv?.modeleSousAgents ?? conv?.modeleChoisi
}

export function modeleSousAgentsDuTour(
  conv: ChoixDuFil | undefined,
  models: ImportedModel[]
): ModeleDuTour {
  return modeleDuTour(modeleEffectifSousAgents(conv), models)
}

/** Un tour délégué ne doit jamais changer de modèle en silence si le catalogue a changé. */
export function modelePourDelegation(
  bus: Pick<AppCommandBus, 'os' | 'broadcast'>,
  conv: Conversation | undefined,
  commande: 'orchestrate' | 'chat_send'
): RoleBinding | undefined {
  if (!conv || !modeleEffectifSousAgents(conv)) return undefined
  const choix = modeleSousAgentsDuTour(conv, bus.os.roles.getCatalog() ?? [])
  if (choix.kind === 'choisi') return choix.binding
  if (choix.kind === 'defaut') return undefined
  const nom = choix.voulu.model ?? choix.voulu.provider
  bus.os.conversations.append(conv.id, {
    role: 'assistant',
    content: `⚠️ Le modèle « ${nom} » des sous-agents n’est plus disponible (${choix.motif}). La tâche utilisera le modèle par défaut des sous-agents.`,
    avantLaReponseEnCours: true,
    auDessusDeLaReponseDuTour: true
  })
  bus.broadcast({ type: 'refresh', scope: 'chat', convId: conv.id })
  // L'orchestration suit déjà le réglage global. Le chat, lui, relirait le choix du fil.
  return commande === 'chat_send' ? bus.os.roles.getBinding('subagent') : undefined
}

/** Un nom de modèle seul s'interprète chez le fournisseur du chat destinataire. */
export function fournisseurDuFil(
  conv: Pick<Conversation, 'modeleChoisi' | 'provider'> | undefined
): string {
  return conv?.modeleChoisi?.provider ?? conv?.provider ?? 'claude'
}

export type ModeleDuTour =
  /** Aucun choix propre : le tour suit le modèle par défaut de l'application. */
  | { kind: 'defaut' }
  /** Le choix du fil est disponible : c'est lui qui part. */
  | { kind: 'choisi'; binding: RoleBinding }
  /** Le choix du fil n'est plus servi par le catalogue : motif à dire, repli sur le défaut. */
  | { kind: 'indisponible'; motif: string; voulu: ModeleDeConversation }

/** Convertit le choix mémorisé en binding de rôle, sans rien inventer. */
export function bindingDeModele(modele: ModeleDeConversation): RoleBinding {
  return {
    provider: modele.provider,
    ...(modele.model ? { model: modele.model } : {}),
    ...(modele.reasoningEffort
      ? { reasoningEffort: modele.reasoningEffort as ReasoningEffort }
      : {})
  }
}

/** Valide un choix contre le catalogue courant. Jette avec un motif lisible s'il est inconnu. */
export function validerModeleDeConversation(
  modele: ModeleDeConversation,
  models: ImportedModel[]
): RoleBinding {
  const binding = bindingDeModele(modele)
  assertRuntimeBindingAvailable(binding, models)
  return binding
}

export function modeleDuTour(
  choisi: ModeleDeConversation | undefined,
  models: ImportedModel[]
): ModeleDuTour {
  if (!choisi?.provider) return { kind: 'defaut' }
  try {
    return { kind: 'choisi', binding: validerModeleDeConversation(choisi, models) }
  } catch (error) {
    return {
      kind: 'indisponible',
      motif: error instanceof Error ? error.message : String(error),
      voulu: choisi
    }
  }
}
