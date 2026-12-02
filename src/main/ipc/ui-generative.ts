/**
 * UI GÉNÉRATIVE — le canal IPC entre la vue et le moteur (`../ui-generative/ui-generative.ts`).
 *
 * Expéditeur de confiance d'abord, puis la forme de chaque champ, bornée : la vue ne passe qu'un
 * identifiant, une demande, le chemin parcouru et la page d'où part le clic. Les morceaux de la
 * réponse repartent vers la seule fenêtre qui a demandé la page. Le nom du canal est écrit EN TOUTES
 * LETTRES dans `ipcMain.handle(` : le contrôle de sécurité (`security-critical-fixes.test.ts`) ne voit
 * que les canaux littéraux.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { genererPageUi, type DependancesUiGenerative } from '../ui-generative/ui-generative'
import {
  CANAUX_UI_GENERATIVE,
  CHEMIN_UI_MAX,
  DEMANDE_UI_MAX,
  ID_GENERATION_MOTIF,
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
  const { id, demande, chemin, pagePrecedente } = brut as Record<string, unknown>
  if (typeof id !== 'string' || !ID_GENERATION_MOTIF.test(id)) {
    throw new Error('IPC ui-generative: identifiant invalide')
  }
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
    id,
    demande: demande.trim(),
    ...(chemin?.length
      ? { chemin: chemin.slice(-CHEMIN_UI_MAX).map((c) => c.slice(0, DEMANDE_UI_MAX)) }
      : {}),
    // Au-delà du plafond, la fin de la page est coupée : le modèle garde son début, qui la situe.
    ...(pagePrecedente ? { pagePrecedente: pagePrecedente.slice(0, PAGE_PRECEDENTE_MAX) } : {})
  }
}

/** Les morceaux partent par lots : un modèle rapide en écrit des centaines par seconde. */
const LOT_MS = 50

/** Regroupe les morceaux ; `vider` envoie le reste tout de suite (fin de la génération). */
export function relaisDeMorceaux(envoyer: (texte: string) => void): {
  ajouter: (texte: string) => void
  vider: () => void
} {
  let tampon = ''
  let minuterie: ReturnType<typeof setTimeout> | null = null
  const vider = (): void => {
    if (minuterie) clearTimeout(minuterie)
    minuterie = null
    if (!tampon) return
    const texte = tampon
    tampon = ''
    envoyer(texte)
  }
  return {
    ajouter: (texte) => {
      tampon += texte
      minuterie ??= setTimeout(vider, LOT_MS)
    },
    vider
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
    // Les morceaux ne vont qu'à la fenêtre qui a demandé la page, et plus nulle part si elle s'est
    // fermée entre-temps.
    const fenetre = event.sender
    const relais = relaisDeMorceaux((texte) => {
      if (!fenetre.isDestroyed()) fenetre.send(CANAUX_UI_GENERATIVE.morceau, { id: lue.id, texte })
    })
    enCours++
    return genererPageUi(deps, lue, relais.ajouter).finally(() => {
      relais.vider()
      enCours--
    })
  })
}
