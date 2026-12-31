import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { autowinAppDataRoot } from '../app/app-data'
import { resoudreBash } from '../chat/relance-taches-de-fond'
import {
  confReservationFichiers,
  debutDesOrientations,
  hooksTourDuProjet,
  scriptDesGardesCourant
} from './claude'
import { NOM_SCRIPT_GARDE } from './rafraichir-gardes'
import type { SendOptions } from './types'

/** Lu par `scripts/scripts-de-tour-du-projet.mjs`, qui porte le même nom de son côté. */
export const FICHIER_SCRIPTS_DE_TOUR = 'scripts-de-tour.json'

/**
 * Fige pour UN lancement les scripts de début et de fin de tour du projet, ceux que Claude reçoit par
 * ses réglages (`avecHooksTourDuProjet`). Rend les événements concernés ; vide sans script de tour.
 */
async function figerScriptsDeTour(
  dossier: string,
  projet: string | undefined
): Promise<Record<string, unknown[]>> {
  const evenements = hooksTourDuProjet(projet)
  if (Object.keys(evenements).length === 0) return {}
  const bash = resoudreBash()
  await writeFile(
    join(dossier, FICHIER_SCRIPTS_DE_TOUR),
    // Sans Git Bash, `resoudreBash` rend le `bash` du PATH, celui de WSL sous Windows : Claude Code
    // passe alors par PowerShell.
    JSON.stringify({
      projet,
      evenements,
      ...(process.platform === 'win32' && bash === 'bash' ? {} : { bash })
    }),
    'utf8'
  )
  return evenements
}

/** Chaque relais a son historique de boucle et sa file de messages, même quand deux appels se croisent. */
export async function preparerGardesTour(
  opts: SendOptions,
  moteur: 'agy' | 'codex',
  projet: string | undefined
): Promise<{
  dossier: string
  script: string
  scriptsDeTour: Record<string, unknown[]>
  nettoyer: () => Promise<void>
}> {
  const prefixe = moteur === 'agy' ? 'autowin-agy-gardes-' : 'autowin-os-settings-'
  // fix-ok: sous Windows, fs.watch sur le nom court de TEMP et une écriture sous son nom long
  // font planter Node dans fs-event.c:72. Codex et la surveillance doivent employer le même nom.
  const racine = moteur === 'codex' ? await realpath(tmpdir()) : tmpdir()
  const dossier = await mkdtemp(join(racine, prefixe))
  const nettoyer = (): Promise<void> =>
    rm(dossier, { recursive: true, force: true }).catch((erreur) => {
      console.warn('[gardes] nettoyage du dossier temporaire impossible', erreur)
    })
  try {
    const script = join(dossier, NOM_SCRIPT_GARDE)
    await writeFile(script, scriptDesGardesCourant(), 'utf8')
    const reservation = confReservationFichiers(opts, autowinAppDataRoot())
    if (reservation) {
      const fichier = join(dossier, 'reservation.json')
      try {
        await writeFile(
          fichier,
          JSON.stringify({ ...reservation, depuis: debutDesOrientations(opts) }),
          'utf8'
        )
      } catch (erreur) {
        // agy accepte une réservation indisponible. Codex exige les protections du fil.
        if (moteur === 'codex') throw erreur
      }
    }
    const scriptsDeTour = await figerScriptsDeTour(dossier, projet).catch((erreur) => {
      // Un script de projet perdu ne retire pas les protections du tour.
      console.warn('[gardes] scripts de tour du projet non repris', erreur)
      return {}
    })
    return { dossier, script, scriptsDeTour, nettoyer }
  } catch (erreur) {
    await nettoyer()
    throw erreur
  }
}
