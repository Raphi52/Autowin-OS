/**
 * LES CANAUX DES COMPTES GEMINI (agy) MULTIPLES, sur le modèle de `claude-accounts.ts`.
 *
 * Quatre canaux : lister, ajouter, basculer, retirer. Même charge que les comptes Claude
 * (`activeId`, `accounts` avec `displayName`, `tier`, `email`, `active`), plus `addPending` tant
 * qu'une connexion `agy login` est ouverte. Aucun canal ne transporte une session : le magasin
 * (`providers/agy-comptes.ts`) ne manipule que des noms d'entrées du coffre Windows.
 *
 * Un refus (agy encore en cours, compte actif à retirer…) remonte comme un rejet dont le message
 * est déjà rédigé pour l'utilisateur.
 */
import { ipcMain } from 'electron'
import type { ComptesAgy } from '../providers/agy-comptes'
import { assertTrustedRendererSender } from './ipc-senders'
import { guardString } from './ipc-guards'

export type AgyComptesIpcDeps = {
  comptesAgy: ComptesAgy
}

export function registerAgyComptesIpc({ comptesAgy }: AgyComptesIpcDeps): void {
  ipcMain.handle('os:agyAccounts:list', (event) => {
    assertTrustedRendererSender(event, 'Gemini accounts list')
    return comptesAgy.lister()
  })
  ipcMain.handle('os:agyAccounts:add', (event) => {
    assertTrustedRendererSender(event, 'Gemini accounts add')
    return comptesAgy.ajouter()
  })
  ipcMain.handle('os:agyAccounts:switch', (event, id: unknown) => {
    assertTrustedRendererSender(event, 'Gemini accounts switch')
    return comptesAgy.basculer(guardString(id, 'id'))
  })
  ipcMain.handle('os:agyAccounts:remove', (event, id: unknown) => {
    assertTrustedRendererSender(event, 'Gemini accounts remove')
    return comptesAgy.retirer(guardString(id, 'id'))
  })
}
