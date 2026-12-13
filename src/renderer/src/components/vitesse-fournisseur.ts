import { useEffect, useState, useSyncExternalStore } from 'react'
import { STATUTS_BLOQUANTS } from './statuts-fournisseur'

export type ProviderStatus = Awaited<ReturnType<typeof window.api.providerStatus>>[number] & {
  fastMode?: boolean
  vitesseEnAttente?: boolean
}

// Les deux vues restent montées. Elles ne partagent que le verrou d'écriture et la notification
// de confirmation. La seule préférence durable reste celle relue par providerStatus().
const enCours = new Set<string>()
const abonnes = new Set<(confirmation?: ProviderStatus) => void>()
const revisions = new Map<string, number>()

function abonner(abonne: (confirmation?: ProviderStatus) => void): () => void {
  abonnes.add(abonne)
  return () => abonnes.delete(abonne)
}

function remplacerVitesse(liste: ProviderStatus[], confirme: ProviderStatus): ProviderStatus[] {
  const precedent = liste.find((s) => s.provider === confirme.provider)
  if (!precedent) return [...liste, confirme]
  // Garder le résultat de « Tester » sauf si la relecture signale une perte d'accès.
  return liste.map((s) => {
    if (s !== precedent) return s
    if (s.vitesseEnAttente || STATUTS_BLOQUANTS.has(confirme.status)) return confirme
    return { ...s, fastMode: confirme.fastMode }
  })
}

export function useStatutsFournisseurs(): [
  ProviderStatus[],
  React.Dispatch<React.SetStateAction<ProviderStatus[]>>
] {
  const etat = useState<ProviderStatus[]>([])
  const [, modifier] = etat
  useEffect(
    () =>
      abonner((confirme) => {
        if (confirme) modifier((liste) => remplacerVitesse(liste, confirme))
      }),
    [modifier]
  )
  return etat
}

/** Un chargement lancé avant la confirmation ne peut pas rétablir l'ancienne préférence. */
export async function lireStatutsFournisseurs(): Promise<
  (actuels: ProviderStatus[]) => ProviderStatus[]
> {
  const depart = new Map(revisions)
  const lus = (await window.api.providerStatus?.()) ?? []
  return (actuels) =>
    actuels.reduce(
      (liste, s) =>
        depart.get(s.provider) === revisions.get(s.provider) ? liste : remplacerVitesse(liste, s),
      lus
    )
}

async function enregistrer(provider: string, fast: boolean): Promise<boolean> {
  enCours.add(provider)
  abonnes.forEach((f) => f())
  try {
    const saved = await window.api.setProviderFastMode(provider, fast)
    const recorded = 'fastMode' in saved ? saved.fastMode : undefined
    const liste: ProviderStatus[] = await window.api.providerStatus()
    const relu = liste.find((s) => s.provider === provider)
    if (!relu || (recorded ?? false) !== fast || (relu.fastMode ?? false) !== fast) return false
    revisions.set(provider, (revisions.get(provider) ?? 0) + 1)
    abonnes.forEach((f) => f(relu))
    return true
  } finally {
    enCours.delete(provider)
    abonnes.forEach((f) => f())
  }
}

export function useChoixVitesse(
  provider: string,
  fastMode: boolean,
  disponible: boolean,
  apresChoix?: () => void
): {
  pending: boolean
  erreur: string | null
  choisir: (fast: boolean) => Promise<void>
} {
  const pending = useSyncExternalStore(abonner, () => enCours.has(provider))
  const [erreur, setErreur] = useState<string | null>(null)

  async function choisir(fast: boolean): Promise<void> {
    if (enCours.has(provider) || (fast && !disponible)) return
    if (fastMode === fast && erreur === null) {
      apresChoix?.()
      return
    }
    setErreur(null)
    try {
      if (await enregistrer(provider, fast)) apresChoix?.()
      else setErreur('')
    } catch (reason) {
      setErreur(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return { pending, erreur, choisir }
}
