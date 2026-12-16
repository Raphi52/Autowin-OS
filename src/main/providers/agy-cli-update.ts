/**
 * MISE À JOUR DU CLI GEMINI (agy) PAR AUTOWIN, SANS FENÊTRE.
 *
 * Symptôme (2026-12-16) : une fenêtre de terminal `agy.exe` apparaissait 0,4 s sur l'écran. Mesuré
 * par un guetteur de fenêtres, et daté par les journaux d'agy : toutes les 15 min, jour et nuit.
 *
 * Cause : nos lancements d'agy sont bien masqués (`windowsHide`), mais agy se met à jour tout seul.
 * Au premier appel passé 15 min — chez nous la jauge de quota, `agy usage --json` — il lance
 * `agy --bg-updater` DÉTACHÉ, donc sans console, qui lance `agy --version`. Un programme console
 * dont le parent n'a pas de console s'en fait ouvrir une neuve, que Windows 11 confie au Terminal,
 * sur l'écran de l'utilisateur (un bureau caché n'y change rien, voir `scripts/hdesk-lancer.ps1`).
 * Notre masquage ne traverse pas ce détachement : il faut empêcher agy de se détacher.
 *
 * On coupe donc sa mise à jour spontanée, et Autowin la fait à sa place : `agy update` tient sa
 * console masquée de nous, ses enfants en héritent, rien ne s'affiche.
 */
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { resolveAgyBin } from './agy'
import {
  CLAUDE_CLI_UPDATE_WINDOW_MS,
  readStamp,
  writeStamp,
  type ClaudeCliUpdateResult
} from './claude-cli-update'

/** Plafond dur : une mise à jour qui traîne ne doit pas retenir un processus. */
const DELAI_MISE_A_JOUR_MS = 180_000

/**
 * Pose l'interrupteur d'agy dans l'environnement de l'app : tout ce qu'elle lance en hérite (quota,
 * modèles, connexion, tours, commandes des agents). La valeur doit être `true` : agy 1.5.32 ignore
 * `1` (mesuré : mise à jour lancée et fenêtre affichée quand même).
 */
export function couperMiseAJourSpontaneeAgy(env: NodeJS.ProcessEnv = process.env): void {
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
}

/**
 * Lance `agy update` au plus une fois par fenêtre (12 h, comme le CLI Claude). Ne lève jamais : sans
 * réseau, l'app garde l'agy en place. agy absent → rien, et aucun marqueur.
 */
export async function mettreAJourAgyCli(
  cheminMarqueur: string,
  options: {
    now?: number
    windowMs?: number
    bin?: () => string | undefined
    executer?: typeof execFileHorsFil
  } = {}
): Promise<ClaudeCliUpdateResult> {
  const now = options.now ?? Date.now()
  const derniere = readStamp(cheminMarqueur)
  if (derniere && now - derniere.attemptedAt < (options.windowMs ?? CLAUDE_CLI_UPDATE_WINDOW_MS)) {
    return { outcome: 'skipped' }
  }
  const bin = (options.bin ?? resolveAgyBin)()
  if (!bin) return { outcome: 'skipped' }
  // Marqueur écrit AVANT la tentative : un échec répété ne doit pas relancer agy à chaque démarrage.
  writeStamp(cheminMarqueur, now)
  try {
    const { stdout, stderr } = await (options.executer ?? execFileHorsFil)(bin, ['update'], {
      windowsHide: true,
      timeout: DELAI_MISE_A_JOUR_MS
    })
    const detail = `${stdout}\n${stderr}`
      .split(/[\r\n]+/)
      .map((ligne) => ligne.trim())
      .filter(Boolean)
      .pop()
    return { outcome: 'updated', detail }
  } catch (erreur) {
    return { outcome: 'failed', detail: erreur instanceof Error ? erreur.message : String(erreur) }
  }
}
