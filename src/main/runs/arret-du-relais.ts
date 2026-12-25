import { execFileHorsFil } from '../gel/execution-hors-fil'
import { tuerArbreSansAttendre } from '../verify/verify-extinction'

/**
 * ARRÊTER UN APPEL SURVIVANT QUAND L'APP N'A PLUS SON PROCESSUS.
 *
 * Après un redémarrage, l'app reprend un tour dont le CLI a survécu, mais elle n'en garde que le
 * journal : aucun `ChildProcess`, aucun numéro de processus. Un « Stop » marquait le tour annulé et
 * libérait le fil, pendant que le CLI continuait d'écrire et d'éditer des fichiers.
 *
 * Le relais Windows porte le chemin de son journal en base64 dans sa ligne de commande, lui et le
 * programme qu'il lance (`invocationRelais`, runs/survivable-spawn.ts). Ce chemin contient le jeton
 * unique de l'appel : un processus qui le porte EST le relais de cet appel, un numéro réattribué à un
 * autre programme ne le porte pas. C'est la même reconnaissance que l'arrêt des tâches de fond
 * (`relaisDeCeJournal`, chat/relance-taches-de-fond.ts) ; on cherche ici par le journal, sans numéro.
 * Tuer l'arbre du relais emporte le CLI et tous ses sous-processus.
 */

/** Le motif arrive à PowerShell par l'environnement : dans sa propre ligne de commande, il se trouverait lui-même. */
const VARIABLE_DU_MOTIF = 'AUTOWIN_RELAIS_MOTIF'
/** PowerShell et CIM prennent 1 à 3 s, davantage quand le disque sature. */
const DELAI_RECHERCHE_MS = 60_000

/**
 * Les processus vivants dont la ligne de commande porte ce motif, le processus de recherche exclu.
 * Hors Windows il n'y a pas de relais : rien à reconnaître.
 */
export async function processusPortantLeMotif(motif: string): Promise<number[]> {
  if (process.platform !== 'win32' || !/^[A-Za-z0-9+/=]+$/u.test(motif)) return []
  try {
    const { stdout } = await execFileHorsFil(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        // Le base64 n'a ni `%`, ni `_`, ni `[`, ni apostrophe : il passe tel quel dans un LIKE WQL.
        `Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%$($env:${VARIABLE_DU_MOTIF})%'" | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }`
      ],
      {
        env: { ...process.env, [VARIABLE_DU_MOTIF]: motif },
        windowsHide: true,
        timeout: DELAI_RECHERCHE_MS
      }
    )
    return stdout
      .split(/\r?\n/u)
      .map((ligne) => Number(ligne.trim()))
      .filter((pid) => Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid)
  } catch (erreur) {
    console.warn('[arret-du-relais] recherche du relais impossible :', erreur)
    return []
  }
}

export interface DependancesArretDuRelais {
  chercher?: (motif: string) => Promise<number[]>
  tuer?: (pid: number) => Promise<void>
}

/**
 * Arrête le relais de ce journal et tout son arbre. Rend les processus visés ; une liste vide dit
 * qu'aucun relais vivant ne portait ce journal (déjà fini, ou hors Windows).
 */
export async function arreterLeRelaisDuJournal(
  journalPath: string,
  {
    chercher = processusPortantLeMotif,
    tuer = tuerArbreSansAttendre
  }: DependancesArretDuRelais = {}
): Promise<number[]> {
  const pids = await chercher(Buffer.from(journalPath, 'utf8').toString('base64'))
  await Promise.all(pids.map((pid) => tuer(pid)))
  return pids
}
