/**
 * LES CANAUX DES QUÊTES PROPOSÉES. Le dossier étudié est toujours relu dans les projets du poste
 * (`quetes-proposees.ts`) : un chemin inventé par la page est refusé.
 */
import { ipcMain } from 'electron'
import type { QuetesProposees } from '../board/quetes-proposees'
import type { ProjetAQuetes } from '../../shared/quetes-proposees'
import { guardString } from './ipc-guards'
import { assertTrustedRendererSender } from './ipc-senders'

const PORTEE = 'Quêtes proposées'

export function registerQuetesProposeesIpc(quetes: QuetesProposees): void {
  ipcMain.handle('os:quetes-proposees', (event): Promise<ProjetAQuetes[]> => {
    assertTrustedRendererSender(event, PORTEE)
    return quetes.ouvrir()
  })
  ipcMain.handle('os:quetes-proposees:etudier', (event, cle: unknown): Promise<ProjetAQuetes[]> => {
    assertTrustedRendererSender(event, PORTEE)
    return quetes.etudier(guardString(cle, 'projet'))
  })
  ipcMain.handle(
    'os:quetes-proposees:ecarter',
    (event, cle: unknown, id: unknown): Promise<ProjetAQuetes[]> => {
      assertTrustedRendererSender(event, PORTEE)
      return quetes.ecarter(guardString(cle, 'projet'), guardString(id, 'quête'))
    }
  )
  ipcMain.handle(
    'os:quetes-proposees:lancer',
    (event, cle: unknown, id: unknown): Promise<ProjetAQuetes[]> => {
      assertTrustedRendererSender(event, PORTEE)
      return quetes.lancer(guardString(cle, 'projet'), guardString(id, 'quête'))
    }
  )
  ipcMain.handle(
    'os:quetes-proposees:enchainer',
    (event, cle: unknown, oui: unknown): Promise<ProjetAQuetes[]> => {
      assertTrustedRendererSender(event, PORTEE)
      return quetes.enchainer(guardString(cle, 'projet'), oui === true)
    }
  )
}
