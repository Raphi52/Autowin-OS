import type { RuntimeModel } from './chat-view-model'
import type { ModeleDuFil } from './chat-view-types'

/*
 * LE DERNIER MODÈLE DE SOUS-AGENTS CHOISI VAUT POUR LES FILS SUIVANTS, comme celui du chat et le
 * dossier de travail : il reste jusqu'au choix suivant, d'une session à l'autre, et quel que soit
 * l'écran qui ouvre le fil. Absent = « Identique au chat ». Les fils déjà créés gardent le leur.
 */
const CLE = 'autowin.chat.modeleSousAgentsNouveauFil'

/** Nettoie un modèle avant persistance : jamais de champs vides. */
export function normaliserModele(modele: ModeleDuFil | null | undefined): ModeleDuFil | undefined {
  const provider = modele?.provider?.trim()
  if (!provider) return undefined
  const model = modele?.model?.trim()
  const reasoningEffort = modele?.reasoningEffort?.trim()
  return {
    provider,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {})
  }
}

export function lireModeleSousAgents(): ModeleDuFil | null {
  try {
    const lu = window.localStorage.getItem(CLE)
    return (lu && normaliserModele(JSON.parse(lu) as ModeleDuFil | null)) || null
  } catch {
    return null
  }
}

export function memoriserModeleSousAgents(modele: ModeleDuFil | null): void {
  if (modele) window.localStorage.setItem(CLE, JSON.stringify(modele))
  else window.localStorage.removeItem(CLE)
}

/** Même contrôle que la création côté main, qui refuse le fil entier sur un modèle qu'elle ne sert plus. */
export function modeleServi(modele: ModeleDuFil, catalogue: readonly RuntimeModel[]): boolean {
  return catalogue.some(
    (item) =>
      item.provider === modele.provider &&
      (!modele.model || item.model === modele.model || item.id === modele.model) &&
      (!modele.reasoningEffort || item.reasoningEfforts?.includes(modele.reasoningEffort))
  )
}

/**
 * Ce choix, à joindre à `conversationsCreate` pour un fil ouvert HORS du chat (Tickets, veille,
 * Jarvis). Un modèle que le catalogue ne sert plus est omis : le fil s'ouvre quand même.
 */
export async function sousAgentsDuFilNeuf(): Promise<{ modeleSousAgents?: ModeleDuFil }> {
  const modeleSousAgents = lireModeleSousAgents()
  if (!modeleSousAgents) return {}
  return modeleServi(modeleSousAgents, await window.api.models()) ? { modeleSousAgents } : {}
}
