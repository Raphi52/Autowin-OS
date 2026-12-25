/**
 * LES CANAUX DU BOUTON « CRÉER L'HISTORIQUE LOCAL » (refus « Isolation bloquée » dans le fil).
 *
 * Comme `lancement.ts` : l'écran ne transmet QUE l'identifiant du fil, le dossier est déduit ici. Un
 * fil inconnu est refusé : le repli sur le dossier principal y créerait un dépôt que personne n'a
 * demandé.
 */
import { ipcMain } from 'electron'
import type { EtatHistoriqueLocal, HistoriqueLocalCree } from '../../shared/historique-local'
import type { AutowinOS } from '../app/os'
import { dossierDeTravailDuTour } from '../conversations/bascule-dossier-conversation'
import { estDansUnDepotGit } from '../git/depot-git'
import { creerHistoriqueLocal } from '../git/historique-local'
import { guardString } from './ipc-guards'
import { assertTrustedRendererSender } from './ipc-senders'

export function registerHistoriqueLocalIpc({
  os
}: {
  os: Pick<AutowinOS, 'conversations' | 'executionWorkspace'>
}): void {
  const dossierDuFil = (brut: unknown): string => {
    const id = guardString(brut, 'conversationId').trim()
    if (!id) throw new Error('IPC conversationId: identifiant vide')
    const fil = os.conversations.get(id)
    if (!fil) throw new Error(`Conversation inconnue : ${id}`)
    return dossierDeTravailDuTour(fil.projectPath, os.executionWorkspace)
  }

  ipcMain.handle('historique-local:etat', async (event, brut: unknown) => {
    assertTrustedRendererSender(event, 'HistoriqueLocalEtat')
    const dossier = dossierDuFil(brut)
    return { dossier, manquant: !estDansUnDepotGit(dossier) } satisfies EtatHistoriqueLocal
  })
  ipcMain.handle(
    'historique-local:creer',
    async (event, brut: unknown): Promise<HistoriqueLocalCree> => {
      assertTrustedRendererSender(event, 'HistoriqueLocalCreer')
      return creerHistoriqueLocal(dossierDuFil(brut))
    }
  )
}
