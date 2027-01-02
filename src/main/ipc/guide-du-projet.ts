/**
 * LES CANAUX DU GUIDE DANS LE FIL. L'écran ne donne que l'identifiant du fil, et le texte que
 * l'utilisateur vient d'accepter : le dossier et la commande sont toujours relus ici.
 */
import { BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { emitToLiveWindows } from '../app/renderer-emit'
import type { AutowinOS } from '../app/os'
import { dossierDeTravailDuTour } from '../conversations/bascule-dossier-conversation'
import { readProjectFile } from '../fichiers/project-files'
import { EssaisDeProjet, poserLesEssais } from '../projets/essayer-le-projet'
import { FICHIER_DU_PROJET, lireLaFiche, type FicheDuProjet } from '../../shared/fiche-projet'
import type { EtatDeLEssai, EtatDuChemin, LectureDuGuide } from '../../shared/guide-du-projet'
import { guardString } from './ipc-guards'
import { assertTrustedRendererSender } from './ipc-senders'

const PORTEE = 'Guide du projet'

type LecteurDuChemin = (
  fil: string,
  dossier: string
) => EtatDuChemin | null | undefined | Promise<EtatDuChemin | null | undefined>

let lireLeChemin: LecteurDuChemin | undefined

/**
 * Donne au guide le chemin du projet d'un fil. Lu à chaque ouverture de fil : il ne doit lancer aucune
 * étude. Un chemin changé se signale par l'évènement `refresh` de portée `quetes`.
 */
export function brancherLeChemin(lecteur: LecteurDuChemin): void {
  lireLeChemin = lecteur
}

export function registerGuideDuProjetIpc({
  os,
  appDataRoot
}: {
  os: Pick<AutowinOS, 'conversations'>
  appDataRoot: string
}): { arreterTout: () => Promise<void> } {
  const essais = new EssaisDeProjet({
    fichierDesAccords: join(appDataRoot, 'essais-acceptes.json'),
    ouvrirFichier: (chemin) => shell.openPath(chemin),
    notifier: (conversationId, essai) =>
      emitToLiveWindows(BrowserWindow.getAllWindows(), 'guide:essai', { conversationId, essai })
  })
  poserLesEssais(essais)

  /** Vide sans dossier rangé : rien ne s'essaie dans le dossier partagé par les autres fils. */
  const dossierDe = (fil: string): string =>
    dossierDeTravailDuTour(os.conversations.get(fil)?.projectPath, '')
  /** Le dossier du projet, pas la copie du fil : celle-ci s'arrête au dernier tour de ce fil. */
  const dossierDuProjet = async (fil: string): Promise<string> => {
    const dossier = dossierDe(fil)
    return (dossier && (await lireLeChemin?.(fil, dossier))?.cle) || dossier
  }
  const ficheDe = async (dossier: string): Promise<FicheDuProjet | null> => {
    const lu = dossier ? await readProjectFile(dossier, FICHIER_DU_PROJET) : null
    return lu?.ok ? lireLaFiche(lu.content) : null
  }

  ipcMain.handle('guide:lire', async (event, brut: unknown): Promise<LectureDuGuide> => {
    assertTrustedRendererSender(event, PORTEE)
    const fil = guardString(brut, 'conversationId')
    const dossier = dossierDe(fil)
    const chemin = dossier ? await lireLeChemin?.(fil, dossier) : null
    return {
      chemin: chemin ?? null,
      fiche: chemin ? await ficheDe(chemin.cle) : null,
      essai: essais.etat(fil)
    }
  })
  ipcMain.handle(
    'guide:essayer',
    async (event, brut: unknown, accord: unknown): Promise<EtatDeLEssai> => {
      assertTrustedRendererSender(event, PORTEE)
      const fil = guardString(brut, 'conversationId')
      const accepte = accord === undefined ? undefined : guardString(accord, 'accord')
      const dossier = await dossierDuProjet(fil)
      const fiche = await ficheDe(dossier)
      if (!fiche) throw new Error(`${FICHIER_DU_PROJET} est introuvable dans le dossier de ce fil`)
      return essais.demarrer(fil, dossier, fiche.essai, accepte)
    }
  )
  ipcMain.handle('guide:arreter', (event, brut: unknown): Promise<EtatDeLEssai> => {
    assertTrustedRendererSender(event, PORTEE)
    return essais.arreter(guardString(brut, 'conversationId'))
  })
  return { arreterTout: () => essais.arreterTout() }
}
