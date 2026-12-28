import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { tailJournalOnce, tailJsonLines } from '../runs/stdout-journal'
import { gestesNonConfirmes } from './gestes-externes'
import { dossierDesAttentes, relireLesAttentes } from './memoire-des-attentes'
import { saitLireLesAttentes } from './signes-du-flux'
import { suivreLesAttentes, type OptionsDuSuivi } from './suivi-des-attentes'

/**
 * L'ATTENTE SURVIT À UN REDÉMARRAGE DE L'APP : le CLI a continué seul, sa sortie est sur le disque.
 *
 * Les attentes enregistrées rendent « depuis quand » ; la fin du flux dit ensuite lesquelles se sont
 * fermées pendant que l'app était éteinte.
 */

/** Assez pour les dernières ouvertures et fermetures, sans relire des dizaines de Mo. */
const AMORCE_OCTETS = 1_000_000

export function suivreLAppelRepris(
  appel: Pick<
    OptionsDuSuivi,
    'provider' | 'emettre' | 'agir' | 'horloge' | 'sonde' | 'pasMs' | 'dossier'
  > & { journalPath: string; pollMs?: number }
): { arreter(): void } {
  const { journalPath, pollMs = 500, dossier = dossierDesAttentes(), agir, ...suite } = appel
  if (!saitLireLesAttentes(suite.provider)) return { arreter: () => undefined }
  const cle = basename(journalPath).replace(/\.stdout\.jsonl$/u, '')
  let fini = false
  let suivi: ReturnType<typeof suivreLesAttentes> | undefined

  void (async () => {
    const reprises = dossier ? await relireLesAttentes(dossier, cle) : undefined
    const taille = await stat(journalPath).then(
      (etat) => etat.size,
      () => 0
    )
    if (fini) return
    const enCours = suivreLesAttentes({
      ...suite,
      cle,
      dossier,
      reprises,
      // L'amorce ne relit que la fin : un envoi plus ancien resté sans réponse serait oublié.
      agir:
        agir &&
        ((silence) =>
          void readFile(journalPath, 'utf8')
            .then((sortie) => gestesNonConfirmes(suite.provider, sortie.split('\n')))
            .catch(() => ['sortie illisible : gestes inconnus'])
            .then((gestes) => agir({ ...silence, gestes })))
    })
    suivi = enCours
    while (!fini) {
      try {
        const { offset } = await tailJournalOnce(
          journalPath,
          Math.max(0, taille - AMORCE_OCTETS),
          (ligne) => enCours.lireLigne(ligne, false)
        )
        await tailJsonLines(journalPath, (ligne) => enCours.lireLigne(ligne), {
          from: offset,
          pollMs,
          isComplete: () => fini
        })
      } catch {
        // Journal tenu un instant par un autre programme (antivirus) : on le reprend.
        await new Promise((resolve) => setTimeout(resolve, pollMs))
      }
    }
  })().catch((erreur: unknown) => console.warn('[attentes] reprise non suivie', erreur))

  return {
    arreter() {
      fini = true
      suivi?.arreter()
    }
  }
}
