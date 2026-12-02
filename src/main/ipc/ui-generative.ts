/**
 * UI GÉNÉRATIVE — le canal IPC entre la vue et le moteur (`../ui-generative/ui-generative.ts`).
 *
 * Expéditeur de confiance d'abord, puis la forme de chaque champ, bornée : la vue ne passe qu'une
 * demande, le chemin parcouru et la page d'où part le clic. Le nom du canal est écrit EN TOUTES
 * LETTRES dans `ipcMain.handle(` : le contrôle de sécurité (`security-critical-fixes.test.ts`) ne voit
 * que les canaux littéraux.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { genererPageUi, type DependancesUiGenerative } from '../ui-generative/ui-generative'
import {
  CHEMIN_UI_MAX,
  DEMANDE_UI_MAX,
  PAGE_PRECEDENTE_MAX,
  type DemandeUiGenerative,
  type IssueUiGenerative
} from '../../shared/ui-generative'

const PORTEE = 'UI générative'

/** Une demande mal formée est REFUSÉE, jamais corrigée en silence. */
export function lireDemandeUiGenerative(brut: unknown): DemandeUiGenerative {
  if (!brut || typeof brut !== 'object' || Array.isArray(brut)) {
    throw new Error('IPC ui-generative: demande invalide')
  }
  const { demande, chemin, pagePrecedente } = brut as Record<string, unknown>
  if (typeof demande !== 'string' || !demande.trim()) {
    throw new Error('IPC ui-generative: demande vide')
  }
  if (demande.length > DEMANDE_UI_MAX) throw new Error('IPC ui-generative: demande trop longue')
  if (
    chemin !== undefined &&
    (!Array.isArray(chemin) || !chemin.every((c) => typeof c === 'string'))
  ) {
    throw new Error('IPC ui-generative: chemin invalide')
  }
  if (pagePrecedente !== undefined && typeof pagePrecedente !== 'string') {
    throw new Error('IPC ui-generative: page précédente invalide')
  }
  return {
    demande: demande.trim(),
    ...(chemin?.length
      ? { chemin: chemin.slice(-CHEMIN_UI_MAX).map((c) => c.slice(0, DEMANDE_UI_MAX)) }
      : {}),
    // Au-delà du plafond, la fin de la page est coupée : le modèle garde son début, qui la situe.
    ...(pagePrecedente ? { pagePrecedente: pagePrecedente.slice(0, PAGE_PRECEDENTE_MAX) } : {})
  }
}

let enCours = 0

/**
 * Pages en cours d'écriture. La relance automatique de l'app attend qu'il n'y en ait plus : une page
 * n'est ni un tour de chat ni une orchestration, et une relance en plein appel la perdait.
 */
export function generationsUiEnCours(): number {
  return enCours
}

export function registerUiGenerativeIpc(deps: DependancesUiGenerative): void {
  ipcMain.handle('ui-generative:generer', (event, demande: unknown): Promise<IssueUiGenerative> => {
    assertTrustedRendererSender(event, PORTEE)
    const lue = lireDemandeUiGenerative(demande)
    enCours++
    return genererPageUi(deps, lue).finally(() => {
      enCours--
    })
  })
}
