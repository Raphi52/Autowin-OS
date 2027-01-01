import { setEnvironmentData } from 'node:worker_threads'

/**
 * UN SEUL FIL CRÉE DES PROCESSUS À LA FOIS (gel total de 30 min, 2027-01-01).
 *
 * Sous Windows, CreateProcess hérite de TOUTES les poignées héritables du programme. Quand un fil
 * secondaire lance un processus pendant que le fil principal attend un `execFileSync`, l'enfant
 * reçoit une copie du tuyau de sortie de cette commande : `execFileSync` n'en voit la fin qu'à la
 * mort de cet enfant. Relevé dans `gels.jsonl` : `execFileSync git rev-parse` bloqué 1 791 021 ms,
 * tenu par le `codex app-server` lancé au même instant ; la fenêtre est repartie quand il a été tué.
 *
 * `execution-hors-fil.ts` sait finir malgré un tuyau retenu (`finirApresSortie`) ; un appel synchrone
 * ne le peut pas, il n'a pas la main. Il faut donc empêcher l'héritage : le fil principal tient ce
 * verrou pendant tout son appel synchrone, les fils secondaires pendant la seule création.
 */
const CLE = 'autowin:verrou-de-lancement'
const LIBRE = 0
const FIL_PRINCIPAL = 1
const FIL_SECONDAIRE = 2

/**
 * Attente maximale du fil principal. Une création mesurée a duré 23 s au pire : au-delà, le fil qui
 * tenait le verrou a été arrêté avant de le rendre, et l'application ne doit pas s'y suspendre.
 */
const ATTENTE_MAX_MS = 30_000

let verrou: Int32Array | undefined
let profondeur = 0

/** À appeler avant le premier fil secondaire : un fil ne reçoit que ce qui est posé à sa création. */
export function installerVerrouDeLancement(): void {
  if (verrou) return
  verrou = new Int32Array(new SharedArrayBuffer(4))
  setEnvironmentData(CLE, verrou)
}

/** Exécute un appel synchrone du fil principal sans qu'un autre fil crée de processus pendant ce temps. */
export function sousVerrouDeLancement<T>(appel: () => T, attenteMaxMs = ATTENTE_MAX_MS): T {
  // `execFileSync` peut appeler `spawnSync` : le fil principal tient déjà le verrou.
  if (!verrou || profondeur > 0) return appel()
  const limite = Date.now() + attenteMaxMs
  for (;;) {
    const occupant = Atomics.compareExchange(verrou, 0, LIBRE, FIL_PRINCIPAL)
    if (occupant === LIBRE) break
    const reste = limite - Date.now()
    if (reste <= 0) {
      Atomics.store(verrou, 0, FIL_PRINCIPAL)
      break
    }
    Atomics.wait(verrou, 0, occupant, reste)
  }
  profondeur++
  try {
    return appel()
  } finally {
    profondeur--
    Atomics.store(verrou, 0, LIBRE)
    Atomics.notify(verrou, 0)
  }
}

/**
 * Même verrou, pour le code des fils secondaires (qui tient dans une chaîne). N'y mettre QUE la
 * création du processus : tout ce qui s'y attarde ferait attendre la fenêtre. La remise se fait par
 * échange, pour ne pas libérer un verrou que le fil principal aurait pris de force.
 */
export const CODE_VERROU_DE_LANCEMENT = `
function lancerSousVerrou(creer) {
  const verrou = require('node:worker_threads').getEnvironmentData('${CLE}')
  if (!verrou) return creer()
  for (;;) {
    const occupant = Atomics.compareExchange(verrou, 0, ${LIBRE}, ${FIL_SECONDAIRE})
    if (occupant === ${LIBRE}) break
    Atomics.wait(verrou, 0, occupant)
  }
  try {
    return creer()
  } finally {
    Atomics.compareExchange(verrou, 0, ${FIL_SECONDAIRE}, ${LIBRE})
    Atomics.notify(verrou, 0)
  }
}
`
