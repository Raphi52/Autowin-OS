import { parentPort, workerData } from 'node:worker_threads'
import { candidatsInternesDuDepot, lireRegistreDesMurs } from './audit-depot'
import type { DemandeAudit, ReponseAudit } from './audit-hors-fil'

/**
 * L'AUDIT HEBDOMADAIRE DANS SON PROPRE FIL : il lit et analyse plusieurs milliers de fichiers, puis ne
 * renvoie que les candidats. Un fil par passe, qui s'arrête de lui-même une fois la réponse partie.
 */
if (!parentPort) throw new Error('audit-depot-worker doit être exécuté dans un Worker')

const { racine, cheminDesMurs, maintenant } = workerData as DemandeAudit
const candidats = candidatsInternesDuDepot(racine, {
  murs: lireRegistreDesMurs(cheminDesMurs),
  ...(maintenant ? { maintenant } : {})
})
parentPort.postMessage({ candidats } satisfies ReponseAudit)
