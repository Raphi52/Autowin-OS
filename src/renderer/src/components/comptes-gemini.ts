import { useEffect, useState } from 'react'
import type { AgyAccountsPayload } from '../../../preload/index.d'

/**
 * Le message rédigé par le processus principal, sans l'enveloppe qu'Electron ajoute au rejet d'un
 * `ipcMain.handle` : « Error invoking remote method '<canal>': Error: <message> » (gabarit lu dans
 * node_modules/electron/dist/electron.exe, Electron 44.11.3). Le principal rédige ses refus pour
 * l'utilisateur (« Changement de compte Gemini refusé : Gemini (agy) travaille encore… ») : avec
 * l'enveloppe, ils ne se lisaient plus en clair. Les cartes de comptes Claude s'en servent aussi.
 */
export function messageDuRefus(erreur: unknown): string {
  const brut = erreur instanceof Error ? erreur.message : String(erreur)
  return brut.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '')
}

export interface ComptesGeminiPilotes {
  /** Faux : un Autowin plus ancien n'expose pas ces canaux, il n'y a rien à montrer. */
  disponible: boolean
  /** La liste telle que le principal l'a rendue ; `null` avant la première réponse. */
  charge: AgyAccountsPayload | null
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
 * LE SEUL CODE QUI LIT ET PILOTE LES COMPTES GEMINI (agy), pour Réglages comme pour les pop-ups du
 * chat. Un seul compte Gemini est actif pour toute l'application (la session d'agy est une entrée
 * unique du coffre Windows, `src/main/providers/agy-comptes.ts`) : chaque vue lit la liste à
 * l'affichage, la relit sur l'événement `refresh` de portée `agyAccounts`, et reprend telle quelle
 * celle que rend chaque geste, pour qu'il n'existe qu'une vérité, celle du principal.
 *
 * `actif` faux : rien n'est lu (Réglages monté mais caché). `apresGeste` : ce que la vue doit relire
 * après un geste réussi (Réglages re-teste les statuts et recharge le catalogue des modèles).
 */
export function useComptesGemini({
  actif = true,
  apresGeste
}: { actif?: boolean; apresGeste?: () => Promise<void> } = {}): ComptesGeminiPilotes {
  const [charge, setCharge] = useState<AgyAccountsPayload | null>(null)
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const disponible = typeof window.api?.agyAccounts === 'function'

  useEffect(() => {
    if (!disponible || !actif) return
    let vivant = true
    const relire = (): void => {
      window.api
        .agyAccounts()
        .then((lue) => {
          if (vivant) setCharge(lue)
        })
        .catch((echec: unknown) => {
          // La liste précédente reste affichée, et la panne est dite sous les cartes.
          if (vivant) setErreur(messageDuRefus(echec))
        })
    }
    relire()
    const off = window.api.onAppEvent?.((evenement) => {
      if (evenement.type === 'refresh' && evenement.scope === 'agyAccounts') relire()
    })
    return () => {
      vivant = false
      off?.()
    }
  }, [disponible, actif])

  const agir = async (
    geste: () => Promise<AgyAccountsPayload>,
    basculement: boolean
  ): Promise<void> => {
    if (occupe) return
    setOccupe(true)
    setErreur(null)
    try {
      setCharge(await geste())
      // Le quota affiché appartient au compte : la barre relit celui du compte devenu actif.
      if (basculement) window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
      await apresGeste?.()
    } catch (echec) {
      setErreur(messageDuRefus(echec))
    } finally {
      setOccupe(false)
    }
  }

  return {
    disponible,
    charge,
    lecture: disponible && actif && charge === null && erreur === null,
    occupe,
    erreur,
    basculer: (id) => void agir(() => window.api.agyAccountSwitch(id), true),
    ajouter: () => void agir(() => window.api.agyAccountAdd(), false),
    retirer: (id) => void agir(() => window.api.agyAccountRemove(id), false)
  }
}
