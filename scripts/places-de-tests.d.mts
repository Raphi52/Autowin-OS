export interface FicheDeLancement {
  id: string
  pid: number
  depuis: number
  /** Fichiers ou dossiers demandés ; vide : la suite entière. */
  cibles: string[]
  fil?: string
  /** Absente : le lancement attend encore. */
  place?: number
}

export const ATTENTE_MAX_MS: number
export const FILE_DU_TYPAGE: { dossier: string; tuyau: string; places: number }
export const FILE_DE_LA_CHARGE: {
  dossier: string
  tuyau: string
  places: number
  attenteMaxMs: number
}
export function lireLaFile(dossier?: string, maintenant?: number): FicheDeLancement[]
export function combienDevant(
  id: string,
  file: readonly Pick<FicheDeLancement, 'id' | 'place'>[]
): number
export function prendreUnePlace(options: {
  cibles?: readonly string[]
  env?: NodeJS.ProcessEnv
  dossier?: string
  tuyau?: string
  places?: number
  attenteMaxMs?: number
  dire?: (texte: string) => void
}): Promise<{ place?: number; attenteMs: number; liberer: () => Promise<void> }>
export function filDuLancement(env: NodeJS.ProcessEnv): string | undefined
export function attenteDansLaSortie(sortie: string): number
export function attenteDeLaCommande(
  fil: string | undefined,
  commande: string,
  dossier?: string,
  maintenant?: number
): string | null
