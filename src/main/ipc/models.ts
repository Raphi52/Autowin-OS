/**
 * LES CANAUX DU CATALOGUE DE MODÈLES, sortis de `src/main/index.ts`.
 *
 * Servir le catalogue (avec rafraîchissement forcé optionnel), lire les quotas et la marge de chaque compte.
 *
 * Déplacement MÉCANIQUE depuis `index.ts` : corps identiques, mêmes gardes d'expéditeur, même
 * refus d'une option de rafraîchissement qui n'est pas un booléen. Deux règles de fond intactes :
 *   - sans rafraîchissement forcé, le catalogue en cache est servi TOUT DE SUITE — c'est ce qui
 *     évite d'attendre un aller-retour réseau à chaque ouverture d'écran ;
 *   - un rafraîchissement forcé ARME la barrière AVANT le premier `await` : aucun tour ne peut
 *     partir sur l'ancien catalogue pendant qu'un rafraîchissement est en vol.
 *
 * Le catalogue et la topologie sont des variables RÉASSIGNÉES dans `index.ts` : elles sont reçues
 * comme lecteurs, jamais comme valeurs.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { assertRuntimeTopologyAvailable } from '../topologie/runtime-topology'
import {
  buildModelQuotaSnapshot,
  getModelQuotaSnapshot,
  invalidateModelQuotaCache,
  noterReleveAffiche
} from '../modeles/model-quotas'
import { margesDesComptes } from '../modeles/marge-des-comptes'
import { claimClaudeReset, readClaudeResets } from '../providers/claude-resets'
import { guardString } from './ipc-guards'
import type { CompteEnService } from '../../shared/compte-en-service'
import type { MargeDuCompte } from '../../shared/model-quotas'
import type { AgentTopology } from '../topologie/topology'
import type { ImportedModel } from '../modeles/models'
import type { AutowinOS } from '../app/os'

/** Ce que les canaux du catalogue prenaient dans `index.ts` — désormais passé explicitement. */
export type ModelsIpcDeps = {
  os: AutowinOS
  /** Le rafraîchisseur du catalogue : `refresh(true)` force, `current()` rend l'état connu. */
  modelCatalog: {
    refresh: (force: boolean) => Promise<ImportedModel[]>
    current: () => ImportedModel[]
  }
  /** Le catalogue courant, LU à l'instant de l'appel (il est réassigné ailleurs). */
  lireModeles: () => ImportedModel[]
  /** La topologie courante, LUE à l'instant de l'appel (elle est réassignée ailleurs). */
  lireTopologie: () => AgentTopology
  /** Reprojeter les modèles de Compute Fabric après un rafraîchissement du catalogue. */
  synchroniserFabric: () => void
  /** Vrai dans une instance isolée de test : les quotas y sont une fixture, jamais un appel réel. */
  isolatedTestInstance: boolean
  /**
   * Le dossier du compte Claude dont un fil veut lire le quota, ou rien quand ce compte
   * est déjà celui que le relevé général décrit, ou qu'il a été retiré.
   */
  compteClaudeDuReleve: (id: string) => { configDir: string | undefined } | undefined
  /** Le dossier d'un compte Claude, actif ou non ; rien quand il a été retiré. */
  compteClaude: (id: string) => { configDir: string | undefined } | undefined
}

/** Instance isolée : aucun compte réel n'est lu. Un exemple de chaque état que la fenêtre sait montrer. */
function margesDeTest(): MargeDuCompte[] {
  const dans = (heures: number): string => new Date(Date.now() + heures * 60 * 60_000).toISOString()
  return [
    {
      fournisseur: 'claude',
      compte: 'fixture-vide',
      nom: 'vide@exemple.fr',
      cinqHeures: 0,
      septJours: 46,
      vide: { presque: false, jusqua: dans(1) }
    },
    {
      fournisseur: 'claude',
      compte: 'fixture-relais',
      nom: 'relais@exemple.fr',
      cinqHeures: 37,
      septJours: 82,
      relais: true
    },
    {
      fournisseur: 'codex',
      compte: 'fixture-presque-vide',
      nom: 'presque-vide@exemple.fr',
      cinqHeures: 58,
      septJours: 3,
      vide: { presque: true, jusqua: dans(50) }
    },
    { fournisseur: 'agy', compte: 'fixture-non-mesure', nom: 'non-mesure@exemple.fr' }
  ]
}

/** Le même relais que `margesDeTest`, pour les fils Claude : l'en-tête et la fenêtre se répondent. */
function compteDeTest(fournisseur: string): CompteEnService {
  return fournisseur === 'claude'
    ? {
        fournisseur,
        compte: 'fixture-relais',
        nom: 'relais@exemple.fr',
        remplace: 'vide@exemple.fr'
      }
    : { fournisseur, compte: 'fixture', nom: 'compte@exemple.fr' }
}

export function registerModelsIpc({
  os,
  modelCatalog,
  lireModeles,
  lireTopologie,
  synchroniserFabric,
  isolatedTestInstance,
  compteClaudeDuReleve,
  compteClaude
}: ModelsIpcDeps): void {
  ipcMain.handle('os:models:list', async (event, force = false) => {
    assertTrustedRendererSender(event, 'Model catalog')
    if (typeof force !== 'boolean') throw new Error('Option de rafraîchissement invalide')
    if (!force) return lireModeles()
    const refresh = modelCatalog.refresh(true)
    // Armer la barriere avant le premier await : aucun tour ne part sur l'ancien catalogue
    // pendant qu'un rafraichissement force est en vol.
    os.setTaskReadiness(
      refresh.then(() => assertRuntimeTopologyAvailable(lireTopologie(), lireModeles()))
    )
    await refresh
    synchroniserFabric()
    return lireModeles()
  })
  // Resets offerts par Anthropic. En instance isolée de test : une fixture, et la réclamation est
  // REFUSÉE — un test ne doit jamais pouvoir consommer le reset réel de l'utilisateur.
  // `compteDuFil` : le compte Claude choisi pour le fil ouvert, celui dont la pop-up montre le quota.
  ipcMain.handle('os:claude:resets', async (event, compteDuFil?: unknown) => {
    assertTrustedRendererSender(event, 'Claude resets')
    const idDuCompte = compteDuFil === undefined ? undefined : guardString(compteDuFil, 'compte')
    if (isolatedTestInstance) {
      return {
        status: 'available',
        eligible: true,
        nextGrantId: 'fixture-reset',
        grants: [
          {
            id: 'fixture-reset',
            label: 'Fixture isolée : un reset offert',
            resetsLeft: 1,
            resetsTotal: 1,
            endsAt: new Date(Date.now() + 29 * 24 * 60 * 60_000).toISOString(),
            usableNow: true,
            paused: false,
            useRequiresLimit: false
          }
        ]
      }
    }
    if (idDuCompte === undefined) return readClaudeResets()
    const compte = compteClaude(idDuCompte)
    if (!compte)
      return { status: 'unavailable', eligible: false, grants: [], error: 'Compte retiré' }
    return readClaudeResets({ compte })
  })
  ipcMain.handle(
    'os:claude:resets:claim',
    async (event, grantId: unknown, compteDuFil?: unknown) => {
      assertTrustedRendererSender(event, 'Claude reset claim')
      const id = guardString(grantId, 'grantId')
      const idDuCompte = compteDuFil === undefined ? undefined : guardString(compteDuFil, 'compte')
      if (isolatedTestInstance) return { result: 'unavailable', reason: 'instance de test' }
      const compte = idDuCompte === undefined ? undefined : compteClaude(idDuCompte)
      // Compte du fil retiré : on refuse. Se rabattre sur le compte actif consommerait SON reset.
      if (idDuCompte !== undefined && !compte) {
        return { result: 'unavailable', reason: 'compte retiré' }
      }
      const result = await claimClaudeReset(id, compte ? { compte } : {})
      // Un reset réussi remet les fenêtres à zéro : le quota mémorisé est faux dès maintenant.
      if (result.result === 'reset') invalidateModelQuotaCache()
      return result
    }
  )
  // La marge de CHAQUE compte, et celui qui a servi au dernier appel du fil quand ce n'est pas le sien.
  ipcMain.handle('os:models:marges', async (event, fil?: unknown): Promise<MargeDuCompte[]> => {
    assertTrustedRendererSender(event, 'Marge des comptes')
    const idDuFil = fil === undefined ? undefined : guardString(fil, 'fil')
    if (isolatedTestInstance) return margesDeTest()
    return margesDesComptes(await os.registry.etatDesComptes(idDuFil), Date.now())
  })
  // Le compte dont partent les tokens du fil : lu dans la mémoire du registre, aucun quota mesuré.
  ipcMain.handle(
    'os:models:compteEnService',
    async (event, fournisseur: unknown, fil?: unknown): Promise<CompteEnService | undefined> => {
      assertTrustedRendererSender(event, 'Compte en service')
      const provider = guardString(fournisseur, 'fournisseur')
      const idDuFil = fil === undefined ? undefined : guardString(fil, 'fil')
      if (isolatedTestInstance) return compteDeTest(provider)
      return os.registry.compteEnService(provider, idDuFil)
    }
  )
  ipcMain.handle('os:models:quotas', async (event, force = false, compteDuFil?: unknown) => {
    assertTrustedRendererSender(event, 'Model quotas')
    if (typeof force !== 'boolean') throw new Error('Option de rafraîchissement invalide')
    if (compteDuFil !== undefined && typeof compteDuFil !== 'string') {
      throw new Error('Compte de quota invalide')
    }
    const models = modelCatalog.current()
    // Sans compte de fil, c'est le relevé de la barre : le partage des fils en tire mon quota.
    const releve = <T extends Parameters<typeof noterReleveAffiche>[0]>(r: T): T => {
      if (compteDuFil === undefined) noterReleveAffiche(r)
      return r
    }
    if (isolatedTestInstance) {
      const observedAt = new Date().toISOString()
      const fiveHourResetsAt = new Date(Date.now() + 5 * 60 * 60_000).toISOString()
      const sevenDayResetsAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString()
      return releve(
        buildModelQuotaSnapshot(models, {
          claude: {
            status: 'available',
            source: 'Fixture isolée Claude',
            observedAt,
            windows: [
              {
                id: 'five-hour',
                label: '5 h',
                usedPercent: 63,
                remainingPercent: 37,
                resetsAt: fiveHourResetsAt
              },
              {
                id: 'seven-day',
                label: '7 j',
                usedPercent: 18,
                remainingPercent: 82,
                resetsAt: sevenDayResetsAt
              }
            ]
          },
          codex: {
            status: 'available',
            source: 'Fixture isolée Codex',
            observedAt,
            windows: [
              {
                id: 'five-hour',
                label: '5 h',
                usedPercent: 42,
                remainingPercent: 58,
                resetsAt: fiveHourResetsAt
              },
              {
                id: 'seven-day',
                label: '7 j',
                usedPercent: 29,
                remainingPercent: 71,
                resetsAt: sevenDayResetsAt
              }
            ]
          }
        })
      )
    }
    const compteClaude = compteDuFil ? compteClaudeDuReleve(compteDuFil) : undefined
    return releve(
      await getModelQuotaSnapshot(models, { force, ...(compteClaude ? { compteClaude } : {}) })
    )
  })
}
