/**
 * CHANGEMENTS DE SESSION WINDOWS — ce qui nomme les gels « inconnu » que notre code ne cause pas.
 *
 * Mesure du 18 au 25/12/2026 : 36 gels sur 41 sans opération mesurée (30 « inconnu », 6 nommés par
 * un relevé de pile isolé) tombent sur une déconnexion ou une reconnexion du Bureau à distance ;
 * aucun des 11 gels nommés par une mesure n'y tombe. Pendant ce temps, le fil principal est retenu
 * dans Windows ou Electron, hors JavaScript : ni l'instrumentation des appels ni le profileur
 * (src/main/gel/profil-pendant-gel.ts) ne peuvent le voir. Le journal de Windows, lui, date chaque
 * bascule ; on rapproche les deux par l'heure, y compris pour les gels déjà écrits.
 *
 * Module de scripts/gels-classement.mjs, pas une commande.
 */
import { execFileSync } from 'node:child_process'

export const NOM_CHANGEMENT_DE_SESSION = 'windows: changement de session Bureau à distance'

const JOURNAL = 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'

/** Windows écrit la bascule jusqu'à 1,3 s avant que le battement ne s'arrête (mesuré). */
const AVANCE_MAX_MS = 1_500

/** Heures (ms) des bascules lues dans le XML de `wevtutil` : indépendant de la langue du poste. */
export function heuresDesBascules(xml) {
  return [...String(xml).matchAll(/<TimeCreated SystemTime=['"]([^'"]+)['"]/g)]
    .map((m) => Date.parse(m[1]))
    .filter(Number.isFinite)
}

/**
 * Déconnexions (24, 40) et reconnexions (25) depuis `depuisMs`. Rend `undefined` quand le journal
 * n'est pas lisible : « aucune bascule » et « je n'ai pas pu lire » ne doivent pas se confondre.
 */
export function lireBascules(depuisMs) {
  if (process.platform !== 'win32') return undefined
  const depuis = new Date(depuisMs).toISOString()
  const filtre = `*[System[(EventID=24 or EventID=25 or EventID=40) and TimeCreated[@SystemTime>='${depuis}']]]`
  try {
    return heuresDesBascules(
      execFileSync('wevtutil', ['qe', JOURNAL, `/q:${filtre}`, '/f:xml'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    )
  } catch {
    return undefined
  }
}

/**
 * Le gel peut-il recevoir ce nom ? Seulement si le fil principal était bloqué sans calculer, et si
 * rien de mesuré ne le nomme. `profil: …` écrit par l'app en fait partie : un relevé servi au RETOUR
 * d'un blocage natif montre la première fonction exécutée ensuite, pas celle qui bloquait.
 */
export function nommableParUneBascule(gel) {
  const operation = gel?.operation ?? 'inconnu'
  return (
    gel?.cause === 'entree-sortie-bloquante' &&
    gel.blocageMs > 0 &&
    !gel.accumulation?.length &&
    (operation === 'inconnu' || String(operation).startsWith('profil: '))
  )
}

/** Une bascule a-t-elle eu lieu pendant le gel, ou juste avant ? */
export function basculePendant(gel, bascules) {
  const fin = Date.parse(gel.ts)
  const debut = fin - gel.blocageMs - AVANCE_MAX_MS
  return bascules.some((heure) => heure >= debut && heure <= fin)
}
