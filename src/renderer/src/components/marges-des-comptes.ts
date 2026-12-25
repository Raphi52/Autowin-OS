import { useEffect, useState } from 'react'
import type { MargeDuCompte, ModelQuotaSnapshot } from '../../../shared/model-quotas'

/** `marges` absentes : la lecture a échoué. */
export interface LectureDesMarges {
  marges?: MargeDuCompte[]
}

/**
 * La marge de chaque compte, relue avec les quotas affichés au-dessus (`releve`), donc aussi au bouton
 * Actualiser et après un changement de compte ; le processus principal garde ses mesures une minute.
 * `undefined` tant que rien n'est lu pour ce fil : le relais marqué est celui d'un fil, celui du fil
 * précédent ne se montre jamais.
 */
export function useMargesDesComptes({
  fil,
  releve,
  actif
}: {
  fil: string | null
  releve: ModelQuotaSnapshot | undefined
  actif: boolean
}): LectureDesMarges | undefined {
  const [lu, setLu] = useState<LectureDesMarges & { fil: string | null }>()

  useEffect(() => {
    if (!actif) return
    let vivant = true
    void window.api.margesDesComptes(fil ?? undefined).then(
      (marges) => vivant && setLu({ fil, marges }),
      () => vivant && setLu({ fil })
    )
    return () => {
      vivant = false
    }
  }, [fil, releve, actif])

  return actif && lu?.fil === fil ? lu : undefined
}

export interface TotalMesure {
  comptes: number
  vides: number
  cinqHeures?: number
  septJours?: number
}

const moyenne = (restants: Array<number | undefined>): number | undefined => {
  const connus = restants.filter((restant) => restant !== undefined)
  return connus.length ? connus.reduce((somme, n) => somme + n, 0) / connus.length : undefined
}

/**
 * Ce qui reste sur l'ensemble des comptes mesurés, chacun comptant autant : aucun fournisseur ne publie
 * la taille de ses forfaits, donc rien ne permet de peser l'un plus que l'autre. Un compte entre dans la
 * moyenne des seules fenêtres qu'il publie. Sur un seul compte, le total répéterait sa ligne : rien.
 */
export function totalDesComptes(marges: readonly MargeDuCompte[]): TotalMesure | undefined {
  const mesures = marges.filter((m) => m.cinqHeures !== undefined || m.septJours !== undefined)
  if (mesures.length < 2) return undefined
  return {
    comptes: mesures.length,
    vides: mesures.filter(({ vide }) => vide).length,
    cinqHeures: moyenne(mesures.map((m) => m.cinqHeures)),
    septJours: moyenne(mesures.map((m) => m.septJours))
  }
}
