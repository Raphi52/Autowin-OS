import { parentPort, workerData } from 'node:worker_threads'
import { LecteurDeTraces } from './timeline-lecteur'
import type { DemandeAuFil, ReponseDuFil } from './timeline-hors-fil'

/** LE LECTEUR DE LA TIMELINE DANS SON PROPRE FIL : il garde sa position entre deux demandes. */
if (!parentPort) throw new Error('timeline-worker doit être exécuté dans un Worker')

const port = parentPort
const lecteur = new LecteurDeTraces((workerData as { dossier: string }).dossier)
port.on('message', ({ numero, demande }: DemandeAuFil) => {
  let reponse: ReponseDuFil
  try {
    reponse = { numero, page: lecteur.page(demande) }
  } catch (erreur) {
    reponse = { numero, erreur: erreur instanceof Error ? erreur.message : String(erreur) }
  }
  port.postMessage(reponse)
})
