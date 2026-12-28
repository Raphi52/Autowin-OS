/**
 * LES CANAUX DE L'APPARENCE : l'interface relit au démarrage le thème et l'apparence gardés par le
 * moteur (`apparence-reglage.ts`), et lui transmet chaque nouveau choix.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { ecrireApparenceReglee, lireApparenceReglee } from '../profil/apparence-reglage'

export function registerApparenceIpc(): void {
  ipcMain.handle('app:apparence:lire', (event) => {
    assertTrustedRendererSender(event, 'Apparence')
    return lireApparenceReglee()
  })
  ipcMain.handle('app:apparence:ecrire', (event, apparence: unknown) => {
    assertTrustedRendererSender(event, 'Apparence')
    ecrireApparenceReglee(apparence)
  })
}
