/**
 * CHANGEMENTS DE SESSION WINDOWS — la règle qui nomme les gels « inconnu » que notre code ne cause pas.
 *
 * Mesure du 18 au 25/12/2026 : 36 gels sur 41 sans opération mesurée (30 « inconnu », 6 nommés par
 * un relevé de pile isolé) tombent sur une déconnexion ou une reconnexion du Bureau à distance ;
 * aucun des 11 gels nommés par une mesure n'y tombe. Pendant ce temps, le fil principal est retenu
 * dans Windows ou Electron, hors JavaScript : ni l'instrumentation des appels ni le profileur
 * (src/main/gel/profil-pendant-gel.ts) ne peuvent le voir. Le journal de Windows, lui, date chaque
 * bascule ; on rapproche les deux par l'heure, y compris pour les gels déjà écrits.
 *
 * UNE SEULE RÈGLE, DEUX LECTEURS : le classement en ligne de commande (scripts/gels-sessions.mjs,
 * lecture synchrone) et le panneau de performance (src/main/gel/gels-nommes.ts, hors du fil
 * principal). Un même gel ne peut donc pas porter deux noms. Ce fichier est chargé tel quel par Node :
 * aucun import relatif.
 */

/** Nom stable dans les données ; l'écran le traduit (`perf.gels.bureauADistance`). */
export const NOM_CHANGEMENT_DE_SESSION = 'windows: changement de session Bureau à distance'

/** `illisibles` : « aucune bascule » et « je n'ai pas pu lire » ne doivent pas se confondre. */
export type EtatDesBascules = 'sans-objet' | 'lues' | 'illisibles'

/** Une ligne de `gels.jsonl`, réduite à ce que la règle regarde. */
export interface GelANommer {
  ts?: string
  blocageMs?: number
  operation?: string
  cause?: string
  accumulation?: readonly unknown[]
}

/** Un profil CPU gardé pendant un gel (`gels-profils/index.jsonl`), bornes en ms. */
export interface FenetreDeProfil {
  debutMs: number
  finMs: number
}

const JOURNAL = 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'

/** Windows écrit la bascule jusqu'à 1,3 s avant que le battement ne s'arrête (mesuré). */
const AVANCE_MAX_MS = 1_500

/** La commande qui lit les déconnexions (24, 40) et les reconnexions (25) depuis `depuisMs`. */
export function commandeDesBascules(depuisMs: number): { programme: string; args: string[] } {
  const depuis = new Date(depuisMs).toISOString()
  const filtre = `*[System[(EventID=24 or EventID=25 or EventID=40) and TimeCreated[@SystemTime>='${depuis}']]]`
  return { programme: 'wevtutil', args: ['qe', JOURNAL, `/q:${filtre}`, '/f:xml'] }
}

/** Heures (ms) des bascules lues dans le XML de `wevtutil` : indépendant de la langue du poste. */
export function heuresDesBascules(xml: string): number[] {
  return [...xml.matchAll(/<TimeCreated SystemTime=['"]([^'"]+)['"]/g)]
    .map((m) => Date.parse(m[1] ?? ''))
    .filter(Number.isFinite)
}

/**
 * Le gel peut-il recevoir ce nom ? Seulement si le fil principal était bloqué sans calculer, et si
 * rien de mesuré ne le nomme. `profil: …` écrit par l'app en fait partie : un relevé servi au RETOUR
 * d'un blocage natif montre la première fonction exécutée ensuite, pas celle qui bloquait.
 */
export function nommableParUneBascule(gel: GelANommer): boolean {
  const operation = gel.operation ?? 'inconnu'
  return (
    gel.cause === 'entree-sortie-bloquante' &&
    Number(gel.blocageMs) > 0 &&
    !gel.accumulation?.length &&
    (operation === 'inconnu' || operation.startsWith('profil: '))
  )
}

/** Une bascule a-t-elle eu lieu pendant le gel, ou juste avant ? */
export function basculePendant(gel: GelANommer, bascules: readonly number[]): boolean {
  const fin = Date.parse(gel.ts ?? '')
  const debut = fin - Number(gel.blocageMs) - AVANCE_MAX_MS
  return bascules.some((heure) => heure >= debut && heure <= fin)
}

/**
 * Le profil qui couvre le mieux un gel (fenêtre `[ts - blocageMs, ts]`). Il doit en couvrir au moins
 * un tiers : un profil qui n'en voit que la queue nommerait ce qui a suivi le gel.
 */
export function profilDuGel<P extends FenetreDeProfil>(
  gel: GelANommer,
  profils: readonly P[]
): P | undefined {
  const finMs = Date.parse(gel?.ts ?? '')
  const dureeMs = Number(gel?.blocageMs)
  if (!Number.isFinite(finMs) || !(dureeMs > 0)) return undefined
  const debutMs = finMs - dureeMs
  let meilleur: P | undefined
  let meilleurRecouvrement = 0
  for (const profil of profils) {
    const recouvrement = Math.min(profil.finMs, finMs) - Math.max(profil.debutMs, debutMs)
    if (recouvrement > meilleurRecouvrement) {
      meilleur = profil
      meilleurRecouvrement = recouvrement
    }
  }
  return meilleur && meilleurRecouvrement >= dureeMs / 3 ? meilleur : undefined
}

/**
 * Les gels qui attendent un nom de Windows : aucune mesure ne les nomme, et aucun profil ne les
 * couvre (un profil est une mesure). Vide : inutile d'interroger Windows.
 */
export function gelsEnAttenteDeNom<G extends GelANommer>(
  gels: readonly G[],
  profils: readonly FenetreDeProfil[]
): G[] {
  return gels.filter((gel) => nommableParUneBascule(gel) && !profilDuGel(gel, profils))
}

/** Donne son nom à chaque gel en attente qui tombe sur une bascule ; les autres restent tels quels. */
export function nommerParBascule(
  enAttente: readonly GelANommer[],
  bascules: readonly number[]
): void {
  for (const gel of enAttente) {
    if (basculePendant(gel, bascules)) gel.operation = NOM_CHANGEMENT_DE_SESSION
  }
}
