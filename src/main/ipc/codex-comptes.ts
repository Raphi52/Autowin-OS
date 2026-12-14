/**
 * LES CANAUX DES COMPTES CHATGPT (Codex) MULTIPLES, sur le modèle de `claude-accounts.ts`.
 *
 * Quatre canaux : lister, ajouter, basculer, retirer, avec la même charge que les comptes Claude
 * (`activeId`, `accounts` avec `displayName`, `tier`, `email`, `active`). Un compte = un dossier
 * `CODEX_HOME` (`providers/codex-comptes.ts`) : basculer ne relance aucune connexion, les sessions
 * restent rangées côte à côte. Aucun canal ne transporte un jeton.
 *
 * L'identité de chaque carte vient du CLI lui-même (`account/read` de `codex app-server`, lancé dans
 * le dossier du compte), jamais d'une saisie : bornée dans le temps et sans échec bloquant, une sonde
 * muette laisse la carte telle quelle.
 */
import { ipcMain } from 'electron'
import { describeAccounts, type ClaudeAccountsStore } from '../providers/claude-accounts'
import {
  identiteCodexLue,
  recopierControlesCodex,
  withCodexAccountEnv
} from '../providers/codex-comptes'
import { readCodexAccount } from '../providers/codex-model-source'
import { invalidateModelQuotaCache } from '../modeles/model-quotas'
import { assertTrustedRendererSender } from './ipc-senders'
import { guardString } from './ipc-guards'
import type { AutowinOS } from '../app/os'

export type CodexComptesIpcDeps = {
  os: AutowinOS
  comptesCodex: ClaudeAccountsStore
  /** Le catalogue des modèles dépend du forfait : il se relit après une bascule. */
  rechargerCatalogue: () => Promise<unknown>
}

/** 15 s : `codex app-server` démarre en 2 à 4 s sur ce poste, et la liste ne doit pas rester figée. */
const DELAI_SONDE_MS = 15_000

export function registerCodexComptesIpc({
  os,
  comptesCodex,
  rechargerCatalogue
}: CodexComptesIpcDeps): void {
  const charge = (): {
    activeId: string
    accounts: Array<{
      id: string
      displayName: string
      tier: string
      email?: string
      active: boolean
    }>
  } => {
    const etat = comptesCodex.current()
    return {
      activeId: etat.activeId,
      accounts: describeAccounts(etat.accounts, etat.activeId).map((compte) => ({
        id: compte.id,
        displayName: compte.displayName,
        tier: compte.tier,
        email: compte.email,
        active: compte.active
      }))
    }
  }

  const sonderIdentite = async (id: string): Promise<void> => {
    const compte = comptesCodex.find(id)
    if (!compte) return
    try {
      const lu = await readCodexAccount({
        env: withCodexAccountEnv(process.env, comptesCodex.envDe(compte)),
        timeoutMs: DELAI_SONDE_MS
      })
      comptesCodex.setIdentity(id, identiteCodexLue(lu))
    } catch (erreur) {
      // CLI absent ou muet : la carte garde ce qu'elle disait, la cause part au journal.
      console.warn(`[comptes ChatGPT] identité de ${id} non lue :`, erreur)
    }
  }

  ipcMain.handle('os:codexAccounts:list', async (event) => {
    assertTrustedRendererSender(event, 'ChatGPT accounts list')
    await Promise.all(comptesCodex.current().accounts.map((compte) => sonderIdentite(compte.id)))
    return charge()
  })
  ipcMain.handle('os:codexAccounts:add', async (event) => {
    assertTrustedRendererSender(event, 'ChatGPT accounts add')
    const compte = await comptesCodex.add()
    // Les contrôles personnels de Codex suivent le compte, puis la connexion s'ouvre DANS son
    // dossier : un compte jamais connecté ne servirait à rien.
    recopierControlesCodex(compte.dir)
    os.startProviderLogin('codex', compte.dir)
    return charge()
  })
  ipcMain.handle('os:codexAccounts:switch', (event, id: unknown) => {
    assertTrustedRendererSender(event, 'ChatGPT accounts switch')
    const compte = comptesCodex.switchTo(guardString(id, 'id'))
    // Le `hooks.json` du poste a pu changer depuis l'ajout : celui du compte se remet à jour.
    recopierControlesCodex(compte.dir)
    // Le quota et le catalogue appartiennent à l'ABONNEMENT : ceux du compte quitté sont caducs.
    invalidateModelQuotaCache()
    void rechargerCatalogue().catch((erreur) => {
      console.error('[comptes ChatGPT] catalogue non rechargé après la bascule :', erreur)
    })
    return charge()
  })
  ipcMain.handle('os:codexAccounts:remove', (event, id: unknown) => {
    assertTrustedRendererSender(event, 'ChatGPT accounts remove')
    comptesCodex.remove(guardString(id, 'id'))
    return charge()
  })
}
