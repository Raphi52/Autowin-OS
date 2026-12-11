/**
 * LE MODÈLE ET LE COMPTE DU FIL D'UN COLLÈGUE, RÉGLÉS DEPUIS MON CHAT (2026-12-11 : « ils règlent
 * SON fil, chez lui, sans lui demander »). L'en-tête de son fil prend mon sélecteur de modèle
 * (`OrchestratorModelSelector`) et la fenêtre de la barre de quota mes puces de compte, nourris par
 * ce que son index partage (`modele`, `compte` de la ligne ; `modeleParDefaut`, `comptes`,
 * `fournisseurs` de son poste). Mon choix part sur le partage (`filDUnCollegueRegler`) et reste
 * affiché EN ATTENTE jusqu'à ce que son index le montre : c'est la seule preuve que son Autowin l'a
 * pris. Au-delà de `DELAI_SANS_PRISE_MS`, l'attente le dit (Autowin fermé, ou pas à jour).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ChangementDeReglage,
  ComptesDuPoste,
  FilDeLIndex,
  ModeleDuFilPartage
} from '../../../shared/fils-partages'
import type { RuntimeModel } from './chat-view-model'
import { shortModelLabel } from './model-display-label'
import type { OrchestratorAccounts } from './OrchestratorModelSelector'

/**
 * Son Autowin relève mes choix toutes les 10 s, réécrit son index au plus toutes les 30 s, et le
 * mien le relit toutes les 15 s : trois minutes sans le voir, il ne le prend pas.
 */
export const DELAI_SANS_PRISE_MS = 180_000

/** Mes choix pas encore vus dans son index ; `a` : quand je les ai faits (ms). */
export interface ChoixEnAttente {
  modele?: { valeur: ModeleDuFilPartage | null; a: number }
  compte?: { valeur: string | null; a: number }
}

type ReglageDeLaLigne = Pick<FilDeLIndex, 'modele' | 'compte'> | undefined

/** Deux modèles identiques ; `null` et `undefined` disent tous deux « celui de l'application ». */
function memeModele(
  a: ModeleDuFilPartage | null | undefined,
  b: ModeleDuFilPartage | null | undefined
): boolean {
  if (!a || !b) return !a && !b
  return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort
}

/** Ce que l'en-tête montre : mon choix en attente, sinon ce que son index dit (`null` = défaut). */
export function reglageAffiche(
  ligne: ReglageDeLaLigne,
  attente: ChoixEnAttente
): { modele: ModeleDuFilPartage | null; compte: string | null } {
  return {
    modele: attente.modele ? attente.modele.valeur : (ligne?.modele ?? null),
    compte: attente.compte ? attente.compte.valeur : (ligne?.compte ?? null)
  }
}

/** Mes choix que son index ne montre pas encore ; le même objet si rien n'a été pris. */
export function attenteRestante(ligne: ReglageDeLaLigne, attente: ChoixEnAttente): ChoixEnAttente {
  const modelePris = attente.modele && memeModele(attente.modele.valeur, ligne?.modele)
  const comptePris = attente.compte && (attente.compte.valeur ?? undefined) === ligne?.compte
  if (!modelePris && !comptePris) return attente
  return {
    ...(attente.modele && !modelePris ? { modele: attente.modele } : {}),
    ...(attente.compte && !comptePris ? { compte: attente.compte } : {})
  }
}

/** Le plus ancien de mes choix en attente a dépassé le délai : son Autowin ne le prend pas. */
export function sansPrise(attente: ChoixEnAttente, maintenant: number): boolean {
  const dates = [attente.modele?.a, attente.compte?.a].filter((a): a is number => a !== undefined)
  return dates.length > 0 && maintenant - Math.min(...dates) >= DELAI_SANS_PRISE_MS
}

/** Mes modèles de ses fournisseurs : un autre serait refusé chez lui. Sans liste, tout mon catalogue. */
export function catalogueDuCollegue<M extends { provider: string }>(
  catalogue: M[],
  fournisseurs: readonly string[] | undefined
): M[] {
  if (!fournisseurs) return catalogue
  const siens = new Set(fournisseurs)
  return catalogue.filter((m) => siens.has(m.provider))
}

/** Ses comptes au format de mes puces (`OrchestratorAccounts`), ou `undefined` s'il n'en partage aucun. */
export function comptesDuCollegue(
  comptes: ComptesDuPoste | undefined,
  compteDuFil: string | null,
  geste: { occupe: boolean; erreur: string | null; choisir: (id: string) => void }
): OrchestratorAccounts | undefined {
  if (!comptes?.comptes.length) return undefined
  return {
    accounts: comptes.comptes.map((c) => ({
      id: c.id,
      displayName: c.nom,
      ...(c.offre ? { tier: c.offre } : {})
    })),
    selectedId: compteDuFil ?? undefined,
    ...(comptes.actif ? { activeId: comptes.actif } : {}),
    busy: geste.occupe,
    error: geste.erreur,
    onSelect: geste.choisir
  }
}

/**
 * Le réglage du fil `conversationId` du collègue `compte` : ce que l'en-tête montre, et le geste qui
 * dépose mon choix. Changer de fil repart d'une attente vide.
 */
export function useReglageDuFilDuCollegue(
  compte: string,
  conversationId: string | null,
  ligne: ReglageDeLaLigne
): {
  modele: ModeleDuFilPartage | null
  compte: string | null
  envoi: boolean
  attente: boolean
  sansPrise: boolean
  erreur: string | null
  disponible: boolean
  regler: (changement: ChangementDeReglage) => void
} {
  const cle = `${compte}/${conversationId ?? ''}`
  const [etat, setEtat] = useState<{ cle: string; attente: ChoixEnAttente; erreur: string | null }>(
    { cle, attente: {}, erreur: null }
  )
  const [envoi, setEnvoi] = useState(false)
  const [maintenant, setMaintenant] = useState(() => Date.now())
  const vivant = useRef(true)
  useEffect(() => {
    vivant.current = true
    return () => {
      vivant.current = false
    }
  }, [])
  const courant = etat.cle === cle ? etat : { cle, attente: {}, erreur: null }
  const restante = attenteRestante(ligne, courant.attente)

  // Un choix que son index montre sort de l'attente, pendant le rendu (et non dans un effet) : s'il y
  // restait, un retour de son index à l'ancien réglage le ferait réapparaître comme en attente.
  if (etat.cle === cle && restante !== etat.attente) setEtat({ ...etat, attente: restante })

  // Tant qu'un choix attend, l'en-tête se redessine à l'échéance pour dire qu'il n'est pas pris.
  const plusAncien = Math.min(restante.modele?.a ?? Infinity, restante.compte?.a ?? Infinity)
  useEffect(() => {
    if (!Number.isFinite(plusAncien)) return
    const reste = plusAncien + DELAI_SANS_PRISE_MS - Date.now()
    if (reste <= 0) return
    const t = setTimeout(() => setMaintenant(Date.now()), reste)
    return () => clearTimeout(t)
  }, [plusAncien])

  const disponible = typeof window.api?.filDUnCollegueRegler === 'function'
  const regler = useCallback(
    (changement: ChangementDeReglage): void => {
      const api = window.api?.filDUnCollegueRegler
      if (!api || conversationId === null) return
      const a = Date.now()
      setMaintenant(a)
      setEtat((avant) => {
        const base = avant.cle === cle ? avant.attente : {}
        return {
          cle,
          erreur: null,
          attente:
            'modele' in changement
              ? { ...base, modele: { valeur: changement.modele, a } }
              : { ...base, compte: { valeur: changement.compte, a } }
        }
      })
      setEnvoi(true)
      api(compte, conversationId, changement)
        .then((r) => {
          if (!vivant.current || r.ok) return
          // Pas déposé : rien n'attend chez lui, l'en-tête revient à ce que son index dit.
          setEtat({ cle, attente: {}, erreur: r.erreur })
        })
        .catch((e: unknown) => {
          if (vivant.current)
            setEtat({ cle, attente: {}, erreur: e instanceof Error ? e.message : String(e) })
        })
        .finally(() => {
          if (vivant.current) setEnvoi(false)
        })
    },
    [compte, conversationId, cle]
  )

  const affiche = reglageAffiche(ligne, restante)
  return {
    ...affiche,
    envoi,
    attente: restante.modele !== undefined || restante.compte !== undefined,
    sansPrise: sansPrise(restante, maintenant),
    erreur: courant.erreur,
    disponible,
    regler
  }
}

/**
 * MON catalogue de modèles, lu une fois (`window.api.models`, celui de mon en-tête) : le sien ne se
 * partage pas, ses fournisseurs le filtrent (`catalogueDuCollegue`).
 */
export function useMonCatalogue(): { modeles: RuntimeModel[]; charge: boolean } {
  const [lu, setLu] = useState<{ modeles: RuntimeModel[]; charge: boolean }>({
    modeles: [],
    charge: false
  })
  useEffect(() => {
    const lire = window.api?.models
    if (typeof lire !== 'function') return
    let vivant = true
    lire()
      .then((modeles) => {
        if (vivant) setLu({ modeles: modeles as RuntimeModel[], charge: true })
      })
      .catch(() => {
        if (vivant) setLu({ modeles: [], charge: true })
      })
    return () => {
      vivant = false
    }
  }, [])
  return lu
}

/** Le libellé court de son modèle par défaut, pour l'entrée « modèle de l'application » du menu. */
export function libelleDuModele(
  modele: ModeleDuFilPartage,
  catalogue: readonly RuntimeModel[]
): string {
  const connu = catalogue.find((m) => m.provider === modele.provider && m.model === modele.model)
  return shortModelLabel(connu?.label ?? modele.model ?? modele.provider, modele.provider)
}
