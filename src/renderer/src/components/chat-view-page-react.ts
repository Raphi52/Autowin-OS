/**
 * INTERRUPTEUR « PAGE REACT » DE LA SAISIE DU CHAT : allumé, le fil répond en page React, écrite par
 * l'agent du chat avec ses outils et affichée pendant qu'elle s'écrit (`Conversation.uiGenerative`).
 *
 * Sur un fil ouvert, le clic règle le fil tout de suite. Sur un fil neuf (pas encore d'identifiant),
 * l'intention s'ARME, comme le mode auto, puis se pose sur la conversation créée AVANT son premier
 * tour : sinon ce tour partirait sans la consigne de la page.
 */
import { useCallback, useRef, useState } from 'react'
import { useTenirRefAJour } from './tenir-ref-a-jour'
import type { Conv } from './chat-view-types'

type ApiPageReact = {
  conversationsSetUiGenerative?: (id: string, on: boolean) => Promise<boolean>
}

const api = (): ApiPageReact | undefined => (window as { api?: ApiPageReact }).api

export function usePageReactDuChat({
  activeId,
  convs
}: {
  activeId: string | null
  convs: Conv[]
}): {
  pageReact: boolean
  basculerPageReact: () => void
  poserPageArmee: (conversationId: string) => Promise<void>
} {
  const [pageNouveauFil, setPageNouveauFil] = useState(false)
  const pageNouveauFilRef = useRef(false)
  useTenirRefAJour(pageNouveauFilRef, pageNouveauFil)
  // Ce que CETTE saisie a réglé, devant la liste : la liste ne le reçoit qu'au rafraîchissement
  // suivant, et un fil neuf n'y est pas encore — le bouton s'éteindrait le temps de la relire.
  const [regles, setRegles] = useState<Readonly<Record<string, boolean>>>({})

  const etatDuFil = (id: string): boolean =>
    regles[id] ?? convs.find((c) => c.id === id)?.uiGenerative === true
  const pageReact = activeId ? etatDuFil(activeId) : pageNouveauFil

  const regler = useCallback(async (id: string, voulu: boolean): Promise<void> => {
    setRegles((avant) => ({ ...avant, [id]: voulu }))
    const retenu = await api()?.conversationsSetUiGenerative?.(id, voulu)
    // Le processus principal tranche : un fil inconnu, ou un preload d'avant redémarrage, reste éteint.
    if (retenu !== voulu) setRegles((avant) => ({ ...avant, [id]: retenu === true }))
  }, [])

  const basculerPageReact = (): void => {
    if (!activeId) {
      setPageNouveauFil((avant) => !avant)
      return
    }
    void regler(activeId, !pageReact).catch(() =>
      setRegles((avant) => ({ ...avant, [activeId]: pageReact }))
    )
  }

  const poserPageArmee = useCallback(
    async (conversationId: string): Promise<void> => {
      if (!pageNouveauFilRef.current) return
      pageNouveauFilRef.current = false
      setPageNouveauFil(false)
      await regler(conversationId, true)
    },
    [regler]
  )

  return { pageReact, basculerPageReact, poserPageArmee }
}
