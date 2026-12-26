/**
 * LES CANAUX DE L'ONGLET LATENCE, sortis de `src/main/index.ts`.
 *
 * Trois canaux : la latence des derniers tours, les gels du process principal, et le SIGNALEMENT
 * d'un gel venu de la fenêtre.
 *
 * Les deux premiers sont en lecture seule et bornés aux derniers tours (200 par défaut). Le
 * troisième est le seul à écrire — et il écrit dans le MÊME journal que les gels du process
 * principal, par l'unique puits d'écriture existant : pas de second chemin. C'est le préfixe
 * `renderer:` qui permet ensuite de trancher « c'est le fond » ou « c'est l'interface » en relisant
 * `gels.jsonl`.
 *
 * Déplacement MÉCANIQUE depuis `index.ts` : corps identiques, mêmes gardes d'expéditeur, mêmes
 * bornes. La racine des données est reçue telle quelle et résolue à CHAQUE appel, comme avant.
 */
import { app, ipcMain } from 'electron'
import { ensureAutowinAppData } from '../app/app-data'
import { lireLatenceTours } from '../gel/perf-lag-main'
import { journaliserGel } from '../gel/gel-main'
import { lireGelsNommes } from '../gel/gels-nommes'
import { demarrerReleveMemoire, releveMemoireFrais } from '../brain/releve-memoire'
import { lireListeDeGel, lireMessagesDeGel } from '../../shared/gel-detector'
import { lireDuelsParWorkflow } from '../orchestration/arena-duels'
import { lireResultatsReelsParWorkflow } from '../activity/resultats-reels-workflows'
import { join } from 'node:path'
import { lecteurDeDureeHabituelle } from '../chat/duree-habituelle'
import type { ConversationStore } from '../store/conversations'
import { guardString } from './ipc-guards'
import { assertTrustedRendererSender } from './ipc-senders'

/** Ce que les canaux de latence prenaient dans `index.ts` — désormais passé explicitement. */
export type PerfIpcDeps = {
  /** La racine des données de l'application, résolue à chaque appel comme dans `index.ts`. */
  appDataRoot: string
  conversations: ConversationStore
}

export function registerPerfIpc({ appDataRoot, conversations }: PerfIpcDeps): void {
  // Le repère du compteur d'un tour en cours. Lecture seule : l'écran ne donne que l'id du tour.
  const dureeHabituelle = lecteurDeDureeHabituelle(conversations)
  ipcMain.handle('perf:dureeHabituelle', (event, turnId: unknown) => {
    assertTrustedRendererSender(event, 'PerfDureeHabituelle')
    return dureeHabituelle(guardString(turnId, 'turnId'))
  })
  // Onglet Latence de la vue Tests : rapport LU du journal de jalons ecrit par `turn-timing.ts`.
  // Lecture seule, bornee aux derniers tours.
  ipcMain.handle('perf:turnLatency', (event, derniers?: unknown) => {
    assertTrustedRendererSender(event, 'PerfTurnLatency')
    const n = typeof derniers === 'number' && derniers > 0 ? Math.floor(derniers) : 200
    return lireLatenceTours(ensureAutowinAppData(appDataRoot), n)
  })
  // Onglet Latence : gels REELS du process main, dates et attribues a une operation.
  ipcMain.handle('perf:gels', async (event, derniers?: unknown) => {
    assertTrustedRendererSender(event, 'PerfGels')
    const n = typeof derniers === 'number' && derniers > 0 ? Math.floor(derniers) : 200
    // fix-ok: cause mesurée 2026-10-22 — un canal à part portait le compte des ipcMain.handle à 236 (security-critical-fixes.test.ts rouge).
    // Memoire et CPU par processus : dernier releve en memoire, joint SANS nouveau canal
    // (le compte de `security-critical-fixes.test.ts` est un fil-piege des canaux exposes).
    const rapport = await lireGelsNommes(ensureAutowinAppData(appDataRoot), n)
    return { ...rapport, memoire: releveMemoireFrais() }
  })
  /*
   * MEMOIRE ET CPU DE CHAQUE PROCESSUS (2026-10-22). Trois `electron.exe` pesaient ~872,
   * 433 et 307 Mo sans que rien ne dise lequel est quoi. Releve une fois par minute des
   * l'enregistrement des canaux ; `perf:gels` rend le dernier releve, sans rien relire.
   */
  if (typeof app?.getAppMetrics === 'function')
    demarrerReleveMemoire({
      dossier: ensureAutowinAppData(appDataRoot),
      lire: () => app.getAppMetrics()
    })
  /*
   * Vue des workflows : les mesures d'arene DEJA sur disque, agregees par workflow.
   * Lecture seule et bornee — ce canal ne relance AUCUN duel, il relit `arena-duels.jsonl`.
   */
  ipcMain.handle('arena:duelsParWorkflow', (event, derniers?: unknown) => {
    assertTrustedRendererSender(event, 'ArenaDuelsParWorkflow')
    const n = typeof derniers === 'number' && derniers > 0 ? Math.floor(derniers) : 500
    return lireDuelsParWorkflow(ensureAutowinAppData(appDataRoot), n)
  })
  /*
   * Vue des workflows : ce que chaque workflow a RÉELLEMENT donné en usage, relu dans la trace
   * causale (piste 1). Lecture seule, AUCUN argument du renderer : le dossier lu vient du
   * processus principal. Lecture asynchrone ligne à ligne, gardée en mémoire par fichier.
   */
  ipcMain.handle('workflows:resultatsReels', (event) => {
    assertTrustedRendererSender(event, 'WorkflowResultatsReels')
    return lireResultatsReelsParWorkflow(join(ensureAutowinAppData(appDataRoot), 'causal-trace'))
  })
  /*
   * Gels du RENDERER, deposes dans le MEME journal que ceux du main.
   *
   * Le detecteur de gel ne surveille que le process principal : un freeze de la fenetre cause par
   * le thread d'interface n'etait attribuable NULLE PART apres coup. Le renderer signale donc ses
   * taches longues ici, et elles passent par l'unique puits d'ecriture existant — pas de second
   * chemin d'ecriture. Le prefixe 'renderer:' est ce qui permet enfin de trancher main vs
   * interface en relisant gels.jsonl.
   */
  ipcMain.handle(
    'perf:gelRenderer',
    (event, dureeMs: unknown, etiquette?: unknown, detail?: unknown) => {
      assertTrustedRendererSender(event, 'PerfGelRenderer')
      const ms = typeof dureeMs === 'number' && Number.isFinite(dureeMs) ? Math.floor(dureeMs) : 0
      if (ms <= 0) return false
      // `longtask` disait COMBIEN, jamais QUOI : 31,8 s cumulees a l'ouverture de Memory etaient
      // imputees au thread d'interface en bloc, sans nommer le calcul fautif. Une etiquette
      // facultative — bornee et assainie — permet d'attribuer la tache longue a son bloc de code.
      const nom =
        typeof etiquette === 'string' && /^[a-z0-9:-]{1,48}$/i.test(etiquette)
          ? `renderer:${etiquette}`
          : 'renderer:longtask'
      // Gel du FIL : les messages qui ont rendu pendant lui, relus champ par champ.
      const messages = lireMessagesDeGel(detail)
      // Gel de la LISTE : lignes redessinées et déclencheurs, relus de même.
      const liste = lireListeDeGel(detail)
      journaliserGel({
        ts: new Date().toISOString(),
        blocageMs: ms,
        operation: nom,
        // Mesure DIRECTE d'une tache longue du thread d'interface : imputable par construction.
        cause: 'boucle-tenue',
        ...(messages ? { messages } : {}),
        ...(liste ? { liste } : {})
      })
      return true
    }
  )
}
