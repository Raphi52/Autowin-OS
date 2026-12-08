import { describe, expect, it } from 'vitest'
import type { ImportedModel } from '../modeles/models'
import { assertTopology } from '../topologie/topology'
import type { AutowinProfile } from './profile-store'
import { ID_DU_PROFIL_DEFAUT, avecProfilDefaut, profilParDefaut } from './profil-defaut'
import type { Role, RoleBinding } from './roles'

const claude = (model: string, efforts: ImportedModel['reasoningEfforts']): ImportedModel => ({
  id: `claude/${model}`,
  provider: 'claude',
  model,
  label: model,
  reasoningEfforts: efforts,
  defaultReasoningEffort: efforts[0]
})

const roles = {} as Record<Role, RoleBinding>
// Fable et Haiku restent au catalogue : le profil doit quand même choisir Opus partout.
const CATALOGUE = [
  claude('claude-fable-5-2', ['high', 'low', 'medium', 'max']),
  claude('claude-haiku-5-5', ['medium', 'low', 'max']),
  claude('claude-opus-5-5', ['high', 'low', 'medium', 'xhigh', 'max'])
]

describe('profil « Défaut » fourni avec l’application', () => {
  it('pose Opus 5.5 très élevé en orchestrateur et en sous-agent, Opus 5.5 léger en petites tâches', () => {
    const defaut = profilParDefaut(CATALOGUE, roles)
    expect(defaut?.profile.name).toBe('Défaut')
    expect(defaut?.profile.topology.orchestrator).toMatchObject({
      modelId: 'claude/claude-opus-5-5',
      reasoningEffort: 'xhigh'
    })
    expect(defaut?.profile.topology.subagents).toEqual([
      {
        slotId: 'subagent-1',
        provider: 'claude',
        modelId: 'claude/claude-opus-5-5',
        reasoningEffort: 'xhigh'
      }
    ])
    expect(defaut?.petitesTaches).toEqual({
      provider: 'claude',
      model: 'claude-opus-5-5',
      reasoningEffort: 'low'
    })
    // La topologie proposée doit passer la validation qui garde l'application d'un profil.
    expect(() => assertTopology(defaut!.profile.topology, CATALOGUE)).not.toThrow()
  })

  it('un effort que le modèle ne propose pas retombe sur son effort par défaut', () => {
    const defaut = profilParDefaut([claude('claude-opus-5-5', ['high', 'low'])], roles)
    expect(defaut?.profile.topology.orchestrator.reasoningEffort).toBe('high')
    expect(defaut?.profile.topology.subagents[0].reasoningEffort).toBe('high')
    expect(defaut?.petitesTaches.reasoningEffort).toBe('low')
  })

  it('sans Opus au catalogue, le profil n’est pas proposé (jamais de repli sur Haiku)', () => {
    const sansOpus = [claude('claude-fable-5-2', ['high']), claude('claude-haiku-5-5', ['low'])]
    expect(profilParDefaut(sansOpus, roles)).toBeNull()
  })

  it('sans modèle Claude au catalogue, le profil n’est pas proposé', () => {
    const codex: ImportedModel = {
      ...claude('gpt', ['medium']),
      id: 'codex/gpt',
      provider: 'codex'
    }
    expect(profilParDefaut([codex], roles)).toBeNull()
    expect(avecProfilDefaut([], null)).toEqual([])
  })

  it('arrive en tête de liste et ne se laisse pas doubler par un profil du même identifiant', () => {
    const defaut = profilParDefaut(CATALOGUE, roles)
    const enregistres = [
      { id: 'equipe-abc', name: 'Équipe' },
      { id: ID_DU_PROFIL_DEFAUT, name: 'Faux défaut' }
    ] as AutowinProfile[]
    expect(avecProfilDefaut(enregistres, defaut).map((p) => p.name)).toEqual(['Défaut', 'Équipe'])
  })
})
