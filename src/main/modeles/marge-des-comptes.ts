import type { MargeDuCompte, ModelQuotaWindow } from '../../shared/model-quotas'
import { SEUIL_DE_BASCULE } from '../providers/bascule-auto'
import type { ProviderRegistry } from '../providers/registry'

type EtatDesComptes = Awaited<ReturnType<ProviderRegistry['etatDesComptes']>>

/**
 * CE QUE LA FENÊTRE DE QUOTA DIT DE CHAQUE COMPTE : sa marge, et s'il est écarté des appels.
 *
 * « Vide » suit la règle qui décide d'un relais : un refus reçu, ou une fenêtre du compte au-delà du
 * seuil. Une limite propre à un modèle n'en fait pas partie : le compte sert encore les autres modèles.
 */
export function margesDesComptes(
  { comptes, refus, relais }: EtatDesComptes,
  maintenant: number
): MargeDuCompte[] {
  return comptes.map(({ fournisseur, compte, nom, fenetres = [] }) => {
    const estCeCompte = (autre: { fournisseur: string; compte: string }): boolean =>
      autre.fournisseur === fournisseur && autre.compte === compte
    // Une consommation locale sans plafond connu n'est pas un pourcentage de quota.
    const duCompte = fenetres.filter((f) => !f.modelFamily && f.limitKnown !== false)
    const cinqHeures = duCompte.find(({ id }) => id === 'five-hour')?.remainingPercent
    const septJours = duCompte.find(({ id }) => id === 'seven-day')?.remainingPercent
    const mur = refus.find((r) => estCeCompte(r) && r.murJusqua !== undefined)?.murJusqua
    const pleines = duCompte.filter((f) => f.usedPercent >= SEUIL_DE_BASCULE)
    return {
      fournisseur,
      compte,
      ...(nom ? { nom } : {}),
      ...(cinqHeures === undefined ? {} : { cinqHeures }),
      ...(septJours === undefined ? {} : { septJours }),
      ...(mur !== undefined || pleines.length
        ? { vide: compteVide(mur, pleines, maintenant) }
        : {}),
      ...(relais && estCeCompte(relais) ? { relais: true as const } : {})
    }
  })
}

/** Le compte ne resert qu'une fois TOUT levé : l'heure la plus tardive, ou aucune s'il en manque une. */
function compteVide(
  mur: number | 'inconnu' | undefined,
  pleines: readonly ModelQuotaWindow[],
  maintenant: number
): NonNullable<MargeDuCompte['vide']> {
  const retour = Math.max(
    ...pleines.map(({ resetsAt }) => Date.parse(resetsAt ?? '')),
    ...(typeof mur === 'number' ? [mur] : [])
  )
  return {
    presque: mur === undefined && pleines.every(({ usedPercent }) => usedPercent < 100),
    ...(Number.isFinite(retour) && retour > maintenant
      ? { jusqua: new Date(retour).toISOString() }
      : {})
  }
}
