/**
 * LE PROFIL « DÉFAUT », PRÉSENT SUR CHAQUE POSTE SANS RIEN ENREGISTRER.
 *
 * Les profils d'Agent Studio vivent dans un fichier propre au poste : un collègue qui installe
 * l'app n'en a aucun, et rien ne lui dit quel réglage est le bon. Ce profil est donc porté par le
 * code, pas par le fichier : il apparaît en tête de liste chez tout le monde et ne peut pas être
 * écrasé.
 *
 * Réglage voulu : Opus 5.6 partout — orchestrateur (le chat) en effort élevé, un sous-agent en très
 * élevé. Le chat porte presque toute la dépense : sur cinq vrais défauts du dépôt, `medium`, `high` et
 * `xhigh` ont tous réussi, pour 3,23 $, 4,37 $ et 6,79 $ (un essai par case,
 * `scripts/banc-modeles-petits-defauts.mjs --efforts`). `high` et non `medium` : ces défauts étaient
 * petits et localisés, un tour de chat l'est moins. « ultrathink » remonte un tour isolé.
 *
 * Le catalogue de modèles est découvert sur chaque poste : si la version exacte n'y est pas, on prend
 * la dernière de la même famille, et un effort que le modèle ne propose pas retombe sur son effort
 * par défaut — jamais un modèle inventé.
 */
import { findModel, type ImportedModel } from '../modeles/models'
import type { AgentTopology, SlotBinding } from '../topologie/topology'
import type { AutowinProfile } from './profile-store'
import type { ReasoningEffort, Role, RoleBinding } from './roles'
import { ID_DU_PROFIL_DEFAUT, MODELE_PAR_DEFAUT } from '../../shared/profil-defaut-id'

export { ID_DU_PROFIL_DEFAUT }
const NOM_DU_PROFIL_DEFAUT = 'Défaut'

interface Souhait {
  /** Version voulue, puis alias de famille qui suit la dernière version. */
  ids: readonly string[]
  effort: ReasoningEffort
}

const OPUS = [`claude/${MODELE_PAR_DEFAUT}`, 'claude/opus'] as const
const ORCHESTRATEUR: Souhait = { ids: OPUS, effort: 'high' }
const SOUS_AGENT: Souhait = { ids: OPUS, effort: 'xhigh' }

function resoudre(
  souhait: Souhait,
  models: ImportedModel[]
): { model: ImportedModel; effort: ReasoningEffort } | null {
  for (const id of souhait.ids) {
    const model = findModel(models, id)
    if (model?.provider !== 'claude') continue
    return {
      model,
      effort: model.reasoningEfforts.includes(souhait.effort)
        ? souhait.effort
        : model.defaultReasoningEffort
    }
  }
  return null
}

function slot(
  slotId: string,
  choix: { model: ImportedModel; effort: ReasoningEffort }
): SlotBinding {
  return {
    slotId,
    provider: choix.model.provider,
    modelId: choix.model.id,
    reasoningEffort: choix.effort
  }
}

export interface ProfilDefaut {
  profile: AutowinProfile
}

/**
 * Le profil « Défaut » pour ce catalogue, ou `null` si Opus y manque (poste sans Claude) : mieux
 * vaut ne pas le proposer qu'en proposer un qui ne s'appliquerait pas.
 */
export function profilParDefaut(
  models: ImportedModel[],
  roles: Record<Role, RoleBinding>
): ProfilDefaut | null {
  const orchestrateur = resoudre(ORCHESTRATEUR, models)
  const sousAgent = resoudre(SOUS_AGENT, models)
  if (!orchestrateur || !sousAgent) return null
  const topology: AgentTopology = {
    version: 1,
    orchestrator: slot('orchestrator', orchestrateur),
    subagents: [slot('subagent-1', sousAgent)],
    panels: { scout: [], frame: [], terrain: [], judge: [] }
  }
  return {
    profile: {
      schema: 'autowin.profile/v1',
      id: ID_DU_PROFIL_DEFAUT,
      name: NOM_DU_PROFIL_DEFAUT,
      // Date fixe : ce profil ne change qu'avec le code.
      updatedAt: '2026-12-21T00:00:00.000Z',
      topology,
      roles
    }
  }
}

/** La liste montrée à l'écran : « Défaut » en tête, puis les profils enregistrés sur le poste. */
export function avecProfilDefaut(
  enregistres: AutowinProfile[],
  defaut: ProfilDefaut | null
): AutowinProfile[] {
  const autres = enregistres.filter((profil) => profil.id !== ID_DU_PROFIL_DEFAUT)
  return defaut ? [defaut.profile, ...autres] : autres
}
