/**
 * LES LOTS DE LA VILLE — un plan de lots ouvre un fil par lot, et chacun n'a que son petit animal. Le
 * gros panda du plan les réunit : tout ce que ses lots ont touché, quel que soit le jour.
 */
import { useEffect, useState } from 'react'
import type { StatutDemande } from '../../../shared/carte-des-besoins'
import type { PlanDansLaListe } from '../../../shared/plan-de-lots'
import type { DemandeDeVille } from '../../../shared/ville'

export interface PlanEnVille {
  /** Le travail réuni, dit comme une demande : l'ouvrir mène au fil chef. */
  d: DemandeDeVille
  cle: string
  /** Les clés de ses demandes, celles des autres jours comprises. */
  membres: ReadonlySet<string>
  /** Les lots qui ont une demande dans cette ville, et tous ceux du plan. */
  lots: number
  total: number
}

const AUCUN: readonly PlanDansLaListe[] = []

/** Les plans de lots de ce poste, relus quand l'un d'eux change. */
export function usePlansDeLots(actif: boolean): readonly PlanDansLaListe[] {
  const [lu, setLu] = useState({ plans: AUCUN, signature: '' })
  useEffect(() => {
    if (!actif || typeof window.api?.plansDeLots !== 'function') return
    let vivant = true
    let derniere = 0
    const relire = (): void => {
      const numero = ++derniere
      window.api.plansDeLots('tous').then(
        (r) => {
          if (!vivant || numero !== derniere) return
          if (!r.ok) return console.warn('[ville] plans de lots illisibles :', r.erreur)
          const plans = r.plans ?? AUCUN
          const signature = JSON.stringify(plans)
          setLu((avant) => (avant.signature === signature ? avant : { plans, signature }))
        },
        // La ville reste entière sans eux : il n'y manque que les gros pandas.
        (e: unknown) => console.warn('[ville] plans de lots illisibles :', e)
      )
    }
    relire()
    const partir = window.api.onAppEvent?.((e) => {
      if (e.type === 'refresh' && e.scope === 'plans-de-lots') relire()
    })
    return () => {
      vivant = false
      partir?.()
    }
  }, [actif])
  return lu.plans
}

/**
 * Le plan n'est prouvé que si tous ses lots le sont : l'état le moins bon l'emporte. Un lot validé l'est
 * sur preuve, même si son premier essai avait été refusé.
 */
const DU_PIRE_AU_MEILLEUR: readonly StatutDemande[] = [
  'en-cours',
  'refuse',
  'sans-preuve',
  'prouve'
]

function reunir(plan: PlanDansLaListe, siennes: readonly DemandeDeVille[]): DemandeDeVille {
  const fichiers = new Map<string, string>()
  const ecrites: Record<string, number[]> = {}
  for (const d of siennes) {
    for (const f of d.fichiers) if (!fichiers.has(f.toLowerCase())) fichiers.set(f.toLowerCase(), f)
    // Une ligne ne vient que d'une demande : les parts des lots s'ajoutent sans se recouvrir.
    for (const [fichier, blocs] of Object.entries(d.ecrites ?? {})) {
      const avant = ecrites[fichier] ?? []
      ecrites[fichier] = Array.from(
        { length: Math.max(avant.length, blocs.length) },
        (_, i) => (avant[i] ?? 0) + (blocs[i] ?? 0)
      )
    }
  }
  const valides = new Set(plan.lots.flatMap((l) => (l.fait ? [l.fil] : [])))
  const etats = siennes.map(({ statut, conversationId }) =>
    statut !== 'en-cours' && valides.has(conversationId) ? 'prouve' : statut
  )
  const debuts = siennes.flatMap((d) => d.debut ?? [])
  const signes = siennes.flatMap((d) => d.dernierSigne ?? d.debut ?? [])
  return {
    cle: `plan/${plan.id}`,
    conversationId: plan.chef,
    titreDuFil: plan.titre,
    titre: plan.titre,
    statut: DU_PIRE_AU_MEILLEUR.find((s) => etats.includes(s)) ?? 'sans-preuve',
    ...(debuts.length ? { debut: Math.min(...debuts) } : {}),
    ...(signes.length ? { dernierSigne: Math.max(...signes) } : {}),
    personne: siennes[0].personne,
    fichiers: [...fichiers.values()],
    ecrites
  }
}

/**
 * Les plans dont un lot au moins est montré ; `cles` va de pair avec `demandes`. Les plans arrivent du
 * plus ancien au plus récent : un fil repris par un autre plan appartient au dernier.
 */
export function plansEnVille(
  plans: readonly PlanDansLaListe[],
  demandes: readonly DemandeDeVille[],
  cles: readonly string[],
  montrees: ReadonlySet<string>
): PlanEnVille[] {
  const planDuFil = new Map<string, string>()
  for (const plan of plans)
    for (const { fil } of plan.lots) if (fil !== plan.chef) planDuFil.set(fil, plan.id)
  const siennes = new Map<string, number[]>()
  demandes.forEach((d, i) => {
    // Le fil d'un collègue peut porter le même identifiant qu'un des miens.
    const plan = d.collegue ? undefined : planDuFil.get(d.conversationId)
    if (plan) siennes.set(plan, [...(siennes.get(plan) ?? []), i])
  })
  return plans.flatMap((plan) => {
    const rangs = siennes.get(plan.id) ?? []
    if (!rangs.some((i) => montrees.has(cles[i]))) return []
    const reunies = rangs.map((i) => demandes[i])
    const d = reunir(plan, reunies)
    return [
      {
        d,
        cle: d.cle,
        membres: new Set(rangs.map((i) => cles[i])),
        lots: new Set(reunies.map((x) => x.conversationId)).size,
        total: plan.total
      }
    ]
  })
}
