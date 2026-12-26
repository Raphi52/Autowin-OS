import type { DemandeDeTimeline, VersionDeFil } from '../../shared/timeline-multi-fils'

/** Un identifiant devient un nom de fichier : la même règle que `TraceStore`. */
const ID = /^[a-zA-Z0-9_-]{1,120}$/
const FILS_MAX = 20_000

const refuser = (raison: string): never => {
  throw new Error(`IPC timeline: ${raison}`)
}
const nombre = (v: unknown): v is number => typeof v === 'number' && !Number.isNaN(v)

/** Valide et RECOPIE la demande de l'écran : rien d'autre que ces champs n'atteint le lecteur. */
export function guardDemandeDeTimeline(valeur: unknown): DemandeDeTimeline {
  const v = (valeur ?? {}) as Partial<Record<keyof DemandeDeTimeline, unknown>>
  if (!nombre(v.debut) || !nombre(v.fin)) return refuser('période invalide')
  const connus: Record<string, VersionDeFil> = {}
  const entrees = Object.entries((v.connus ?? {}) as Record<string, Partial<VersionDeFil>>)
  if (entrees.length > FILS_MAX) return refuser('trop de fils')
  for (const [id, version] of entrees) {
    if (!ID.test(id) || !nombre(version?.generation) || !nombre(version?.rang))
      return refuser('version de fil invalide')
    connus[id] = { generation: version.generation, rang: version.rang }
  }
  if (v.reste === undefined) return { debut: v.debut, fin: v.fin, connus }
  if (!Array.isArray(v.reste) || v.reste.length > FILS_MAX) return refuser('reste invalide')
  if (!v.reste.every((id): id is string => typeof id === 'string' && ID.test(id)))
    return refuser('identifiant de fil invalide')
  return { debut: v.debut, fin: v.fin, connus, reste: [...v.reste] }
}
