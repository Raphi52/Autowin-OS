import { useCallback, useRef, useState } from 'react'
import type { ComposerDraft } from './chat-view-types'
import type { IssueRestauration } from '../../../shared/corbeille-conversations'

/** Le texte et les pièces jointes en attente d'un fil supprimé : la suppression les retire du chat. */
export interface BrouillonSupprime {
  id: string
  brouillon: ComposerDraft
}

export type RaisonDEchec = Extract<IssueRestauration, { ok: false }>['raison'] | 'erreur'

export interface CorbeilleDuChat {
  ouverte: boolean
  ouvrir: () => void
  fermer: () => void
  /** Après une suppression réussie : « Restaurer » les rendra, tant que l'app reste ouverte. */
  garderBrouillons: (brouillons: readonly BrouillonSupprime[]) => void
  /** Rend le fil et son brouillon ; la raison du refus sinon. */
  restaurer: (id: string) => Promise<RaisonDEchec | undefined>
}

export function useCorbeilleDuChat(
  /** Repose le brouillon et relit la liste. */
  apresRetour: (id: string, brouillon: ComposerDraft | undefined) => Promise<void>
): CorbeilleDuChat {
  const [ouverte, setOuverte] = useState(false)
  const gardes = useRef(new Map<string, ComposerDraft>())
  const ouvrir = useCallback(() => setOuverte(true), [])
  const fermer = useCallback(() => setOuverte(false), [])
  const garderBrouillons = (brouillons: readonly BrouillonSupprime[]): void => {
    for (const { id, brouillon } of brouillons) gardes.current.set(id, brouillon)
  }
  const restaurer = async (id: string): Promise<RaisonDEchec | undefined> => {
    try {
      const issue = await window.api.conversationsRestaurer(id)
      if (!issue.ok) return issue.raison
    } catch {
      return 'erreur'
    }
    const brouillon = gardes.current.get(id)
    gardes.current.delete(id)
    await apresRetour(id, brouillon)
    return undefined
  }
  return { ouverte, ouvrir, fermer, garderBrouillons, restaurer }
}
