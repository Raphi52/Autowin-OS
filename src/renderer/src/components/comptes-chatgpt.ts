import { useEffect, useRef, useState } from 'react'
import type { ClaudeAccountsPayload } from '../../../preload/index.d'
import { messageDuRefus } from './comptes-gemini'

export interface ComptesChatgptPilotes {
  /** Faux : un Autowin plus ancien n'expose pas ces canaux, il n'y a rien à montrer. */
  disponible: boolean
  /** La liste telle que le principal l'a rendue ; `null` avant la première réponse. */
  charge: ClaudeAccountsPayload | null
  /** Première lecture en cours : sans ce signe, la rangée vide laissait croire à aucun compte. */
  lecture: boolean
  occupe: boolean
  /** Le dernier refus ou échec de lecture, déjà débarrassé de l'enveloppe IPC. */
  erreur: string | null
  basculer: (id: string) => void
  ajouter: () => void
  retirer: (id: string) => void
}

/**
 * LE CODE QUI LIT ET PILOTE LES COMPTES CHATGPT (Codex) dans les pop-ups du chat.
 *
 * Un seul compte ChatGPT est actif pour toute l'application (chaque compte garde sa propre session
 * dans son dossier `CODEX_HOME`, `src/main/providers/codex-comptes.ts`) : la vue lit la liste à
 * l'affichage, la relit sur l'événement `refresh` de portée `codexAccounts`, et reprend telle
 * quelle celle que rend chaque geste, pour qu'il n'existe qu'une vérité, celle du principal.
 */
export function useComptesChatgpt({
  actif = true,
  apresGeste
}: { actif?: boolean; apresGeste?: () => Promise<void> } = {}): ComptesChatgptPilotes {
  const [charge, setCharge] = useState<ClaudeAccountsPayload | null>(null)
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const generationRef = useRef(0)
  const vivantRef = useRef(true)
  const disponible = typeof window.api?.codexAccounts === 'function'

  useEffect(() => {
    vivantRef.current = true
    return () => {
      vivantRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!disponible || !actif) return
    let vivant = true
    const relire = (): void => {
      const numero = ++generationRef.current
      window.api
        .codexAccounts()
        .then((lue) => {
          if (vivant && numero === generationRef.current) {
            setCharge(lue)
            setErreur(null)
          }
        })
        .catch((echec: unknown) => {
          // La liste précédente reste affichée, et la panne est dite sous les cartes.
          if (vivant && numero === generationRef.current) setErreur(messageDuRefus(echec))
        })
    }
    relire()
    const off = window.api.onAppEvent?.((evenement) => {
      if (evenement.type === 'refresh' && evenement.scope === 'codexAccounts') relire()
    })
    return () => {
      vivant = false
      off?.()
    }
  }, [disponible, actif])

  const agir = async (
    geste: () => Promise<ClaudeAccountsPayload>,
    basculement: boolean
  ): Promise<void> => {
    if (occupe) return
    setOccupe(true)
    setErreur(null)
    try {
      const lue = await geste()
      // Avance la génération pour qu'une lecture lente partie avant ce geste ne l'écrase jamais.
      generationRef.current += 1
      if (vivantRef.current) setCharge(lue)
      // Le quota affiché appartient au compte : la barre relit celui du compte devenu actif.
      if (basculement) window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
      await apresGeste?.()
    } catch (echec) {
      if (vivantRef.current) setErreur(messageDuRefus(echec))
    } finally {
      if (vivantRef.current) setOccupe(false)
    }
  }

  return {
    disponible,
    charge,
    lecture: disponible && actif && charge === null && erreur === null,
    occupe,
    erreur,
    basculer: (id) => void agir(() => window.api.codexAccountSwitch(id), true),
    ajouter: () => void agir(() => window.api.codexAccountAdd(), false),
    retirer: (id) => void agir(() => window.api.codexAccountRemove(id), false)
  }
}
