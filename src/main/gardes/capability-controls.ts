import { gatesAutowin, modsAutowin } from '../runs/inventaire-runs-autowin'
import {
  listNativeRegistry,
  relireLesSkillsHorsFil,
  setNativeEnablement,
  type RegistryItem,
  type RegistryKind
} from '../app/native-registry'

/**
 * Contrôles de CAPACITÉS (skills / hooks / tools / plugins) — source LOCALE unique (native-registry),
 * sans aucun sous-processus externe. Générique tous providers : l'inventaire vient du registre natif
 * (scan disque des skills + catalogue déclaratif pour tools/plugins/hooks), l'état enabled/disabled
 * d'un fichier de préférences local. Les vues Skills·Hooks·Tools consomment ceci.
 */
export type CapabilityItem = RegistryItem
export type CapabilityKind = RegistryKind
/** Ce que la vue peut LISTER : le registre, plus les gates (lecture seule). */
export type CapabilityListKind = RegistryKind | 'gates'

/** Lecture synchrone du verrou runtime. `undefined` signifie que la capacité n'est pas cataloguée. */
export function capabilityEnabled(kind: CapabilityKind, id: string): boolean | undefined {
  return listNativeRegistry(kind).find((item) => item.id === id)?.enabled
}

/** Inventaire d'un type de capacité (lecture locale). */
export async function listCapabilities(kind: CapabilityListKind): Promise<CapabilityItem[]> {
  if (kind === 'gates') return gatesAutowin()
  // Le mod Autowin chargé dans chaque run, en lecture seule.
  if (kind === 'plugins') return [...modsAutowin(), ...listNativeRegistry(kind)]
  if (kind === 'skills') await relireLesSkillsHorsFil()
  return listNativeRegistry(kind)
}

/** Active/désactive une capacité (persisté localement). restartRequired conservé pour l'UI. */
export async function setCapabilityEnabled(
  kind: CapabilityKind,
  id: string,
  enabled: boolean
): Promise<{ items: CapabilityItem[]; restartRequired: true }> {
  if (!/^[\w.\-/]{1,128}$/.test(id)) throw new Error(`Identifiant de capacité invalide: ${id}`)
  const known = listNativeRegistry(kind)
  if (!known.some((item) => item.id === id)) throw new Error(`Capacité inconnue (${kind}): ${id}`)
  return { items: setNativeEnablement(kind, id, enabled), restartRequired: true }
}

/** Amorçage opportuniste du cache/lecture (best-effort, ne jette jamais). */
export async function warmCapabilities(): Promise<void> {
  try {
    await relireLesSkillsHorsFil()
  } catch {
    /* lecture opportuniste : l'IPC affichera l'erreur réelle si nécessaire */
  }
}
