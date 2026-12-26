import { useCallback, useState } from 'react'
import type { ComposerDraft } from './chat-view-types'
import type { IssueRestauration } from '../../../shared/corbeille-conversations'

/** Ce qu'une suppression à l'écran retient pour pouvoir être annulée. */
export interface FilSupprime {
  id: string
  titre: string
  /** Le texte et les pièces jointes en attente : la suppression les retire, « Annuler » les rend. */
  brouillon?: ComposerDraft
  /** Le fil était affiché : « Annuler » le rouvre. */
  etaitOuvert?: boolean
}

export type RaisonDEchec = Extract<IssueRestauration, { ok: false }>['raison'] | 'erreur'

export interface AvisDeSuppression {
  /** Change à chaque suppression : l'avis repart alors pour sa durée entière. */
  numero: number
  fils: FilSupprime[]
  /** Renseigné quand « Annuler » n'a pas pu rendre les fils qui restent dans l'avis. */
  echec?: RaisonDEchec
}

export interface CorbeilleDuChat {
  avis: AvisDeSuppression | null
  ouverte: boolean
  ouvrir: () => void
  fermer: () => void
  fermerAvis: () => void
  /** Après une suppression réussie. Une liste vide n'affiche rien. */
  annoncer: (fils: FilSupprime[]) => void
  annuler: () => Promise<void>
}

export async function restaurerUnFil(id: string): Promise<RaisonDEchec | undefined> {
  try {
    const issue = await window.api.conversationsRestaurer(id)
    return issue.ok ? undefined : issue.raison
  } catch {
    return 'erreur'
  }
}

export function useCorbeilleDuChat(
  /** Rend le brouillon et rouvre le fil qui était affiché. */
  apresRetour: (fils: FilSupprime[]) => Promise<void>
): CorbeilleDuChat {
  const [avis, setAvis] = useState<AvisDeSuppression | null>(null)
  const [ouverte, setOuverte] = useState(false)
  const ouvrir = useCallback(() => setOuverte(true), [])
  const fermer = useCallback(() => setOuverte(false), [])
  const fermerAvis = useCallback(() => setAvis(null), [])
  const annoncer = (fils: FilSupprime[]): void => {
    if (fils.length) setAvis((avant) => ({ numero: (avant?.numero ?? 0) + 1, fils }))
  }
  const annuler = async (): Promise<void> => {
    if (!avis) return
    // Retiré tout de suite : un double clic ne relance rien.
    setAvis(null)
    const rendus: FilSupprime[] = []
    const restants: FilSupprime[] = []
    let echec: RaisonDEchec | undefined
    for (const fil of avis.fils) {
      const raison = await restaurerUnFil(fil.id)
      if (!raison) rendus.push(fil)
      else {
        restants.push(fil)
        echec = raison
      }
    }
    if (restants.length) setAvis({ numero: avis.numero + 1, fils: restants, echec })
    if (rendus.length) await apresRetour(rendus)
  }
  return { avis, ouverte, ouvrir, fermer, fermerAvis, annoncer, annuler }
}
