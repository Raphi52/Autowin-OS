/**
 * UNE REPRISE QUI TUE L'APP N'EST JAMAIS REJOUÉE (2026-10-26).
 *
 * Mesuré le 26/10 à 08:56 : la reprise au démarrage de `run-ec2036c0932d-1` (une vingtaine de
 * boucles build/clean) a fait monter le processus principal à 3,2 Go → `JavaScript heap out of
 * memory` 6 s après la relance. Le checkpoint restant sur le disque, CHAQUE démarrage rejouait la
 * même reprise et replantait : l'app « se fermait toute seule ».
 *
 * Le geste : un marqueur est posé sur le disque AVANT la reprise et retiré une fois que le
 * processus a survécu `DELAI_DE_SURVIE_MS`. Un marqueur encore présent au démarrage suivant prouve
 * que l'app est morte pendant cette reprise : le run est abandonné au lieu d'être rejoué. Le garde
 * ne dépend pas de la cause du plantage (mémoire, natif, boucle) : il casse la boucle elle-même.
 */
import { join } from 'node:path'
import { attendreFichier, deposerFichier, relireFichier } from '../gel/ecriture-hors-fil'

export const DELAI_DE_SURVIE_MS = 60_000

type Marqueurs = Record<string, { poseLe: string; pid: number }>

export type GardeRepriseCrash = {
  /** Vrai si un démarrage précédent est mort pendant la reprise de ce run. */
  aPlanteAuparavant: (runId: string) => boolean
  /**
   * Pose le marqueur ; le retire seul après la survie. À ATTENDRE avant la reprise : il doit être sur le disque
   * quand elle part. Écrit hors du fil de la fenêtre (5 gels, 98 s cumulées, gels.jsonl, 2027-01-01).
   */
  poser: (runId: string) => Promise<void>
  /** Retire le marqueur (run abandonné, ou survie prouvée). */
  retirer: (runId: string) => void
}

export function creerGardeRepriseCrash(
  chemin: string,
  minuterie: (rappel: () => void, delaiMs: number) => unknown = (rappel, delaiMs) =>
    (setTimeout(rappel, delaiMs) as { unref?: () => void }).unref?.()
): GardeRepriseCrash {
  const lire = (): Marqueurs => {
    try {
      return JSON.parse(relireFichier(chemin) ?? '{}') as Marqueurs
    } catch {
      return {}
    }
  }
  const ecrire = (marqueurs: Marqueurs): void => {
    // Garde best-effort : un dépôt refusé par le disque ne lève jamais, donc n'empêche pas la reprise.
    deposerFichier(
      chemin,
      Object.keys(marqueurs).length === 0 ? null : JSON.stringify(marqueurs, null, 2)
    )
  }
  const retirer = (runId: string): void => {
    const marqueurs = lire()
    if (!(runId in marqueurs)) return
    delete marqueurs[runId]
    ecrire(marqueurs)
  }
  return {
    aPlanteAuparavant: (runId) => runId in lire(),
    poser: async (runId) => {
      ecrire({ ...lire(), [runId]: { poseLe: new Date().toISOString(), pid: process.pid } })
      await attendreFichier(chemin)
      minuterie(() => retirer(runId), DELAI_DE_SURVIE_MS)
    },
    retirer
  }
}

export const cheminGardeRepriseCrash = (racineDonnees: string): string =>
  join(racineDonnees, 'reprises-en-cours.json')
