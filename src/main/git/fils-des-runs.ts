import { deposerFichier, relireFichier } from '../gel/ecriture-hors-fil'

/** Assez pour les commits qui attendent leur envoi : les plus anciens sont partis depuis longtemps. */
const LIENS_GARDES = 2_000

export interface FilsDesRuns {
  /** Retient le fil de chaque run. N'écrit que si un lien est neuf ou a changé. */
  noter: (runs: readonly { agentId: string; conversationId?: string }[]) => void
  fil: (run: string) => string | undefined
}

/**
 * LE FIL DE CHAQUE RUN, gardé après la fin du run. Son commit (`agent <run>: …`) ne nomme pas de fil, et
 * la fiche du run est effacée au démarrage suivant dès que le commit est dans la branche
 * (`run-worktree-reconciliation.ts`) : le commit resté local n'avait alors plus de fil à qui demander
 * l'accord d'envoi, et retenait toute la branche. Fichier illisible = aucun lien, donc rien ne part.
 */
export function filsDesRunsSurDisque(chemin: string): FilsDesRuns {
  let liens: Map<string, string> | undefined
  const lire = (): Map<string, string> => {
    if (liens) return liens
    try {
      const brut = JSON.parse(relireFichier(chemin) ?? '[]') as unknown
      liens = new Map(
        (Array.isArray(brut) ? brut : []).filter(
          (lien): lien is [string, string] =>
            Array.isArray(lien) &&
            lien.length === 2 &&
            lien.every((mot) => typeof mot === 'string' && mot !== '')
        )
      )
    } catch {
      liens = new Map()
    }
    return liens
  }
  return {
    fil: (run) => lire().get(run),
    noter: (runs) => {
      const connus = lire()
      let change = false
      for (const { agentId, conversationId } of runs) {
        if (!conversationId || connus.get(agentId) === conversationId) continue
        connus.set(agentId, conversationId)
        change = true
      }
      if (!change) return
      liens = new Map([...connus].slice(-LIENS_GARDES))
      deposerFichier(chemin, JSON.stringify([...liens], null, 1))
    }
  }
}
