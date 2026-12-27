/**
 * LES JOURS DE LA VILLE — quel jour chaque demande a été faite, et combien il y en a eu ce jour-là.
 *
 * Un tanuki est une demande du jour choisi : la ville s'ouvre sur aujourd'hui, même s'il est vide.
 */
import type { DemandeDeVille } from '../../../shared/ville'

export interface JourDeVille {
  /** `2026-12-27`, à l'heure du poste. */
  cle: string
  /** Un instant de ce jour, pour l'écrire dans la langue de l'app. */
  moment: number
  demandes: number
}

export function cleDuJour(moment: number): string {
  const d = new Date(moment)
  const deux = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}`
}

/**
 * Le jour de chaque demande. Sans heure connue, c'est celui de la demande d'avant : la liste va de la
 * plus ancienne à la plus récente.
 */
export function joursDesDemandes(demandes: readonly DemandeDeVille[]): (string | null)[] {
  let dernier: string | null = null
  return demandes.map((d) => (dernier = d.debut ? cleDuJour(d.debut) : dernier))
}

/**
 * Les jours où il s'est passé quelque chose, du plus ancien au plus récent, et toujours aujourd'hui.
 * `compter` réduit les nombres (une personne choisie), jamais la liste : les boutons restent en place.
 */
export function joursDeVille(
  demandes: readonly DemandeDeVille[],
  maintenant: number,
  compter: (d: DemandeDeVille) => boolean = () => true
): JourDeVille[] {
  const jours = new Map<string, JourDeVille>()
  joursDesDemandes(demandes).forEach((cle, i) => {
    if (cle === null) return
    const jour = jours.get(cle) ?? { cle, moment: demandes[i].debut ?? maintenant, demandes: 0 }
    if (compter(demandes[i])) jour.demandes += 1
    jours.set(cle, jour)
  })
  const aujourdhui = cleDuJour(maintenant)
  if (!jours.has(aujourdhui))
    jours.set(aujourdhui, { cle: aujourdhui, moment: maintenant, demandes: 0 })
  return [...jours.values()].sort((a, b) => (a.cle < b.cle ? -1 : 1))
}
