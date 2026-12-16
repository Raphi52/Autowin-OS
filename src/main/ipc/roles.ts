/**
 * LES CANAUX DES RÔLES D'AGENTS, sortis de `src/main/index.ts`.
 *
 * Canaux : lire les rôles courants, poser le fournisseur/modèle d'un rôle depuis la vue, lire et
 * poser le modèle des petites tâches, poser le modèle propre à une conversation.
 *
 * Déplacement MÉCANIQUE depuis `index.ts` : corps identiques, mêmes gardes d'expéditeur, même
 * attente du catalogue de modèles avant de servir OU d'écrire. Deux règles de fond intactes :
 *   - les rôles ne sont pas une autorité à part : écrire un rôle passe par la TOPOLOGIE, qui est
 *     persistée puis resynchronisée — c'est `agent-topology.json` la source, pas `roles.json` ;
 *   - le catalogue de modèles est attendu avant de répondre, sinon un rôle non résolu sortirait.
 *
 * `agentTopology` et `agentModels` sont des variables RÉASSIGNÉES dans `index.ts` : elles sont
 * reçues comme lecteurs, jamais comme valeurs — sinon un rôle posé après un rafraîchissement du
 * catalogue serait validé contre le catalogue du démarrage.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { topologyWithRuntimeRole } from '../topologie/runtime-topology'
import type { AgentTopology } from '../topologie/topology'
import type { ImportedModel } from '../modeles/models'
import type { PetitesTachesEtat, Role, ReasoningEffort } from '../profil/roles'
import type { AutowinOS } from '../app/os'
import type { ModeleDeConversation } from '../store/conversations'
import { bindingDeModele, validerModeleDeConversation } from '../chat/modele-de-conversation'
import { assertRuntimeBindingAvailable } from '../topologie/runtime-topology'

/** Ce que les canaux des rôles prenaient dans `index.ts` — désormais passé explicitement. */
export type RolesIpcDeps = {
  os: AutowinOS
  /** Le catalogue de modèles : attendu avant de servir comme avant d'écrire. */
  agentModelsReady: Promise<unknown>
  /** Le catalogue courant, LU à l'instant de l'appel (il est réassigné ailleurs). */
  lireModeles: () => ImportedModel[]
  /** La topologie courante, LUE à l'instant de l'appel (elle est réassignée ailleurs). */
  lireTopologie: () => AgentTopology
  /** Persiste la topologie, resynchronise les rôles et rend celle qui a été retenue. */
  appliquerTopologie: (topology: AgentTopology) => AgentTopology
  /** Prévenir les écrans que les rôles ont changé. */
  broadcastRolesRefresh: () => void
  /** Prévenir les écrans qu'une conversation a changé (modèle propre à un fil). */
  broadcastConversationsRefresh: () => void
}

export function registerRolesIpc({
  os,
  agentModelsReady,
  lireModeles,
  lireTopologie,
  appliquerTopologie,
  broadcastRolesRefresh,
  broadcastConversationsRefresh
}: RolesIpcDeps): void {
  ipcMain.handle('os:roles', async (event) => {
    assertTrustedRendererSender(event, 'Roles')
    await agentModelsReady
    return os.roles.all()
  })
  ipcMain.handle(
    'os:setRole',
    async (event, role: Role, provider: string, model?: string, reasoningEffort?: string) => {
      assertTrustedRendererSender(event, 'SetRole')
      await agentModelsReady
      const next = topologyWithRuntimeRole(
        lireTopologie(),
        role,
        {
          provider,
          model,
          reasoningEffort: reasoningEffort as ReasoningEffort | undefined
        },
        lireModeles()
      )
      appliquerTopologie(next)
      broadcastRolesRefresh()
      return os.roles.all()
    }
  )
  /**
   * LE MODÈLE DES PETITES TÂCHES (2026-10-11) — choix automatique du workflow (le tri des
   * conversations qu'il servait aussi a été retiré le 2026-10-17). Ne passe PAS par la topologie : ce n'est pas un rôle du pipeline, sa seule source
   * est la clé `petitesTaches` de `roles.json`. Validé contre le catalogue AVANT d'écrire, comme le
   * modèle d'une conversation. `provider === null` efface le réglage (retour au modèle du chat).
   */
  const etatPetitesTaches = (): PetitesTachesEtat => ({
    reglage: os.roles.getPetitesTaches() ?? null,
    effectif: os.roles.bindingDesPetitesTaches(),
    routageChat: os.roles.routageChatLectureSeuleActif()
  })
  ipcMain.handle('os:petitesTaches', async (event) => {
    assertTrustedRendererSender(event, 'PetitesTaches')
    await agentModelsReady
    return etatPetitesTaches()
  })
  ipcMain.handle(
    'os:setPetitesTaches',
    async (event, provider: unknown, model?: unknown, reasoningEffort?: unknown) => {
      assertTrustedRendererSender(event, 'SetPetitesTaches')
      if (provider === null) {
        os.setPetitesTaches(undefined)
        broadcastRolesRefresh()
        return etatPetitesTaches()
      }
      if (typeof provider !== 'string' || !provider.trim()) throw new Error('fournisseur manquant')
      await agentModelsReady
      const binding = bindingDeModele({
        provider: provider.trim(),
        ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}),
        ...(typeof reasoningEffort === 'string' && reasoningEffort.trim()
          ? { reasoningEffort: reasoningEffort.trim() }
          : {})
      })
      assertRuntimeBindingAvailable(binding, lireModeles())
      os.setPetitesTaches(binding)
      broadcastRolesRefresh()
      return etatPetitesTaches()
    }
  )
  /**
   * L'interrupteur « les questions du chat passent par les petites tâches ». Coupé = tout le chat
   * reste sur son modèle (réversible). N'accepte qu'un booléen : rien d'autre n'entre dans `roles.json`.
   */
  ipcMain.handle('os:setRoutageChatLectureSeule', async (event, actif: unknown) => {
    assertTrustedRendererSender(event, 'SetRoutageChatLectureSeule')
    if (typeof actif !== 'boolean') throw new Error('valeur attendue : vrai ou faux')
    os.setRoutageChatLectureSeule(actif)
    broadcastRolesRefresh()
    return etatPetitesTaches()
  })
  // Les deux choix sont indépendants. Seul null efface, sans dépendre de l'état du catalogue.
  const enregistrerChoix = async (
    champ: 'modeleChoisi' | 'modeleSousAgents',
    id: unknown,
    provider: unknown,
    model?: unknown,
    reasoningEffort?: unknown
  ): Promise<ModeleDeConversation | null> => {
    if (typeof id !== 'string' || !id.trim()) throw new Error('id de conversation manquant')
    let choix: ModeleDeConversation | null = null
    if (provider !== null) {
      if (typeof provider !== 'string' || !provider.trim()) throw new Error('fournisseur manquant')
      await agentModelsReady
      choix = validerModeleDeConversation(
        {
          provider,
          ...(typeof model === 'string' && model.trim() ? { model } : {}),
          ...(typeof reasoningEffort === 'string' && reasoningEffort.trim()
            ? { reasoningEffort }
            : {})
        },
        lireModeles()
      )
    }
    const fil =
      champ === 'modeleChoisi'
        ? os.conversations.choisirModele(id, choix)
        : os.conversations.choisirModeleSousAgents(id, choix)
    if (fil) broadcastConversationsRefresh()
    return fil?.[champ] ?? null
  }
  ipcMain.handle(
    'os:conversations:setModel',
    (event, id: unknown, provider: unknown, model?: unknown, reasoningEffort?: unknown) => {
      assertTrustedRendererSender(event, 'SetConversationModel')
      return enregistrerChoix('modeleChoisi', id, provider, model, reasoningEffort)
    }
  )
  ipcMain.handle(
    'os:conversations:setSubagentModel',
    (event, id: unknown, provider: unknown, model?: unknown, reasoningEffort?: unknown) => {
      assertTrustedRendererSender(event, 'SetConversationSubagentModel')
      return enregistrerChoix('modeleSousAgents', id, provider, model, reasoningEffort)
    }
  )
}
