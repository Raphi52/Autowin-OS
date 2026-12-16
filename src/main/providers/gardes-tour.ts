import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { autowinAppDataRoot } from '../app/app-data'
import { confReservationFichiers, scriptDesGardesCourant } from './claude'
import { NOM_SCRIPT_GARDE } from './rafraichir-gardes'
import type { SendOptions } from './types'

/** Chaque relais a son historique de boucle et sa file de messages, même quand deux appels se croisent. */
export async function preparerGardesTour(
  opts: SendOptions,
  moteur: 'agy' | 'codex'
): Promise<{ dossier: string; script: string; nettoyer: () => Promise<void> }> {
  const depuis = Date.now()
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
        await writeFile(fichier, JSON.stringify({ ...reservation, depuis }), 'utf8')
      } catch (erreur) {
        // agy accepte une réservation indisponible. Codex exige les protections du fil.
        if (moteur === 'codex') throw erreur
      }
    }
    return { dossier, script, nettoyer }
  } catch (erreur) {
    await nettoyer()
    throw erreur
  }
}
