import { existsSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { resoudreCheminWorker } from '../store/worktree-manager-outils'
import type { CandidatBrut } from './candidats'

/**
 * L'AUDIT DU DÉPÔT SANS FIGER LA FENÊTRE.
 *
 * Mesuré dans `gels.jsonl` : chaque lundi vers 9 h, la veille hebdomadaire lisait et analysait tout le
 * code sur le fil principal, fenêtre figée 18 à 39,4 s (3 417 `readFileSync` le 21/12/2026). La lecture
 * ET l'analyse vivent maintenant dans `audit-depot-worker.ts`.
 *
 * Une panne du fil ne ramène JAMAIS la lecture ici : la passe continue sans candidats internes (les
 * scouts web, eux, ont leur valeur propre), l'échec est journalisé, et la passe suivante réessaie.
 */
export interface DemandeAudit {
  racine: string
  cheminDesMurs: string
  maintenant?: string
}
export interface ReponseAudit {
  candidats: CandidatBrut[]
}

/** Ce que ce module attend d'un `Worker` — le reste ne sert pas. */
export interface FilAudit {
  on(evenement: 'message', suite: (message: unknown) => void): unknown
  on(evenement: 'error', suite: (erreur: Error) => void): unknown
  on(evenement: 'exit', suite: (code: number) => void): unknown
  terminate(): Promise<number>
}

/** Pire durée mesurée : 39,4 s. Au-delà de 5 min, le fil est considéré comme muet. */
const DELAI_AUDIT_MS = 5 * 60_000

function lireReponse(message: unknown): CandidatBrut[] | undefined {
  const candidats = (message as Partial<ReponseAudit> | null | undefined)?.candidats
  if (!Array.isArray(candidats)) return undefined
  return candidats.every((c) => !!c && typeof c === 'object' && typeof c.titre === 'string')
    ? candidats
    : undefined
}

export function candidatsInternesHorsFil(
  demande: DemandeAudit,
  options: {
    creer?: (demande: DemandeAudit) => FilAudit
    delaiMs?: number
    journal?: (message: string) => void
  } = {}
): Promise<CandidatBrut[]> {
  const creer =
    options.creer ??
    ((workerData) =>
      new Worker(resoudreCheminWorker(__dirname, existsSync, 'audit-depot-worker.js'), {
        workerData
      }))
  const journal = options.journal ?? ((message) => console.warn('[veille]', message))
  const delaiMs = options.delaiMs ?? DELAI_AUDIT_MS

  return new Promise((resolve) => {
    let fil: FilAudit | undefined
    let fini = false
    const finir = (candidats: CandidatBrut[], echec?: string): void => {
      if (fini) return
      fini = true
      clearTimeout(minuteur)
      if (echec) journal(`audit du dépôt sans résultat, passe poursuivie sans lui : ${echec}`)
      void fil?.terminate().catch(() => undefined)
      resolve(candidats)
    }
    const minuteur = setTimeout(() => finir([], `aucune réponse après ${delaiMs} ms`), delaiMs)
    try {
      fil = creer(demande)
      fil.on('message', (message) => {
        const candidats = lireReponse(message)
        if (candidats) finir(candidats)
        else finir([], 'réponse mal formée')
      })
      fil.on('error', (erreur) => finir([], erreur.message))
      fil.on('exit', (code) => finir([], `fil arrêté (code ${code}) avant sa réponse`))
    } catch (erreur) {
      finir([], erreur instanceof Error ? erreur.message : String(erreur))
    }
  })
}
