import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resumerGels, type Gel } from '../../shared/gel-detector'
import {
  commandeDesBascules,
  gelsEnAttenteDeNom,
  heuresDesBascules,
  nommerParBascule,
  type EtatDesBascules,
  type FenetreDeProfil
} from '../../shared/gels-sessions'
import { execFileHorsFil } from './execution-hors-fil'
import { lireDerniersGels, type RapportGels } from './gel-main'
import { DOSSIER_DES_PROFILS, INDEX_DES_PROFILS } from './profil-pendant-gel'

/**
 * LES GELS DU PANNEAU DE PERFORMANCE, avec le nom des changements de session Bureau à distance.
 *
 * Le journal écrit « inconnu » pour ces gels, et il ne peut pas faire mieux sur le moment : seul le
 * journal de Windows les explique. Le classement (scripts/gels-classement.mjs) les nommait, le
 * panneau non : le premier poste de gel de la semaine y restait anonyme. Même règle des deux côtés,
 * celle de src/shared/gels-sessions.ts. `gels.jsonl` n'est pas réécrit : le nom est posé à la lecture.
 */
export interface RapportGelsNommes extends RapportGels {
  bascules: EtatDesBascules
}

type LireBascules = (depuisMs: number) => Promise<number[] | undefined>

/** Hors du fil principal : le panneau des gels ne doit pas en créer un. */
const lireBasculesDeWindows: LireBascules = async (depuisMs) => {
  if (process.platform !== 'win32') return undefined
  const { programme, args } = commandeDesBascules(depuisMs)
  try {
    const { stdout } = await execFileHorsFil(programme, args, {
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024
    })
    return heuresDesBascules(stdout)
  } catch {
    return undefined
  }
}

const objetOuRien = <T>(ligne: string): T | undefined => {
  try {
    return JSON.parse(ligne) as T
  } catch {
    return undefined
  }
}

/** Les fenêtres des profils gardés ; une ligne abîmée est ignorée, jamais devinée. */
function lireFenetresDeProfils(dir: string): FenetreDeProfil[] {
  const index = join(dir, DOSSIER_DES_PROFILS, INDEX_DES_PROFILS)
  if (!existsSync(index)) return []
  return readFileSync(index, 'utf8')
    .split(/\r?\n/)
    .map((ligne) => {
      const entree = objetOuRien<{ debut?: string; fin?: string }>(ligne)
      return { debutMs: Date.parse(entree?.debut ?? ''), finMs: Date.parse(entree?.fin ?? '') }
    })
    .filter(({ debutMs, finMs }) => Number.isFinite(debutMs) && Number.isFinite(finMs))
}

export async function lireGelsNommes(
  dir: string,
  derniers = 200,
  lireBascules: LireBascules = lireBasculesDeWindows
): Promise<RapportGelsNommes> {
  const { source, lignes } = lireDerniersGels(dir, derniers)
  if (!lignes) return { ...resumerGels([]), disponible: false, source, bascules: 'sans-objet' }
  const gels = lignes.map((ligne) => objetOuRien<Partial<Gel>>(ligne))
  const enAttente = gelsEnAttenteDeNom(
    gels.filter((gel) => gel !== undefined),
    lireFenetresDeProfils(dir)
  )
  let bascules: EtatDesBascules = 'sans-objet'
  if (enAttente.length) {
    const debuts = enAttente.map((gel) => Date.parse(gel.ts ?? '') - Number(gel.blocageMs))
    const lues = await lireBascules(Math.min(...debuts.filter(Number.isFinite)) - 60_000)
    bascules = lues ? 'lues' : 'illisibles'
    if (lues) nommerParBascule(enAttente, lues)
  }
  const aResumer = lignes.map((ligne, i) => (gels[i] ? JSON.stringify(gels[i]) : ligne))
  return { ...resumerGels(aResumer), disponible: true, source, bascules }
}
