import { describe, expect, it, vi } from 'vitest'
import ts from 'typescript'
import { TEST_MODEL_CATALOG } from '../modeles/models.fixture'
import { DEFAULT_IMPORTED_MODELS, findModel } from '../modeles/models'
import { bindingForModel, createDefaultTopology, type AgentTopology } from './topology'
import {
  appels,
  auChargement,
  declaration,
  evaluer,
  lireLeCode
} from '../app/structure-du-code.test-helpers'
import { registerProfilesIpc } from '../ipc/profiles'
import { registerRolesIpc } from '../ipc/roles'
import {
  assertRuntimeBindingAvailable,
  assertRuntimeTopologyAvailable,
  runtimeFanOutSlots,
  runtimeRoleBinding,
  runtimeRoleSlots,
  topologyWithRuntimeRole,
  UnresolvedRuntimeModelError
} from './runtime-topology'

const canaux = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (canal: string, fonction: (...args: unknown[]) => unknown) =>
      canaux.set(canal, fonction)
  }
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

/** Les vrais canaux des rôles et des profils, sur cette topologie ; `roles.json` seul n'est jamais écrit. */
function canauxDeLaTopologie(topologie: AgentTopology, profils: unknown[] = []) {
  const ecrireLeRole = vi.fn()
  let catalogueLu = (): void => undefined
  const commun = {
    os: {
      roles: { all: () => ({ orchestrator: 'courant' }), setBinding: ecrireLeRole },
      setRole: ecrireLeRole,
      setRoles: ecrireLeRole
    } as never,
    agentModelsReady: new Promise<void>((lu) => (catalogueLu = lu)),
    lireModeles: () => TEST_MODEL_CATALOG,
    lireTopologie: () => topologie,
    appliquerTopologie: vi.fn((retenue: AgentTopology) => retenue),
    broadcastRolesRefresh: vi.fn()
  }
  registerRolesIpc({ ...commun, broadcastConversationsRefresh: () => undefined })
  registerProfilesIpc({ ...commun, profiles: { list: () => profils } as never })
  const appeler = async (canal: string, ...args: unknown[]): Promise<unknown> =>
    canaux.get(canal)!({}, ...args)
  return { ...commun, ecrireLeRole, catalogueLu: () => catalogueLu(), appeler }
}

/** `index.ts` démarre l'app dès qu'on l'importe : sa mise à jour des rôles y est prise et jouée. */
const index = lireLeCode('src/main/index.ts')
function rolesApresSynchronisation(topology: AgentTopology, agentModels = TEST_MODEL_CATALOG) {
  const os = { setRoles: vi.fn(), setFanOut: vi.fn() }
  const synchroniser = evaluer(declaration(index, 'syncRuntimeTopology'), {
    os,
    agentModels,
    runtimeRoleBinding,
    runtimeRoleSlots,
    runtimeFanOutSlots,
    UnresolvedRuntimeModelError,
    findModel,
    Object,
    console: { warn: () => undefined }
  }) as (topology: AgentTopology) => void
  synchroniser(topology)
  return {
    roles: Object.fromEntries(os.setRoles.mock.calls[0]![0]) as Record<string, unknown>,
    fanOut: os.setFanOut.mock.calls[0]![0] as Record<string, Array<{ provider: string }>>
  }
}

describe('bindings runtime issus d’Agent Studio', () => {
  it('remplace un ancien juge invisible par le sous-agent encore présent dans la topologie', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    const worker = TEST_MODEL_CATALOG.find((model) => model.provider === 'codex')!
    topology.subagents = [bindingForModel('subagent-1', worker)]
    topology.panels.judge = []

    expect(runtimeRoleSlots(topology).judge).toEqual(topology.subagents[0])
  })

  it('conserve le premier slot Judge quand Agent Studio en configure un', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)

    expect(runtimeRoleSlots(topology).judge).toEqual(topology.panels.judge[0])
  })

  it('retombe sur l’orchestrateur si aucun sous-agent ni juge ne sont configurés', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    topology.subagents = []
    topology.panels.judge = []

    expect(runtimeRoleSlots(topology).judge).toEqual(topology.orchestrator)
  })

  it('plusieurs sous-agents : chaque étape à plusieurs modèles tourne sur TOUS', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    const codex = TEST_MODEL_CATALOG.find((model) => model.provider === 'codex')!
    const claude = TEST_MODEL_CATALOG.find((model) => model.provider === 'claude')!
    topology.subagents = [
      bindingForModel('subagent-1', codex),
      bindingForModel('subagent-2', claude)
    ]
    topology.panels = { scout: [], frame: [], terrain: [], judge: [] }

    const fanOut = runtimeFanOutSlots(topology)

    expect(fanOut.scout).toEqual(topology.subagents)
    expect(fanOut.frame).toEqual(topology.subagents)
    expect(fanOut.terrain).toEqual(topology.subagents)
    expect(fanOut.judge).toEqual(topology.subagents)
    // Le code, lui, reste écrit par UN seul modèle : le premier.
    expect(runtimeRoleSlots(topology).subagent).toEqual(topology.subagents[0])
  })

  it('un seul sous-agent ne change rien : les étapes gardent leur chemin à un modèle', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    const codex = TEST_MODEL_CATALOG.find((model) => model.provider === 'codex')!
    topology.subagents = [bindingForModel('subagent-1', codex)]
    topology.panels = { scout: [], frame: [], terrain: [], judge: [] }

    expect(runtimeFanOutSlots(topology)).toEqual({ scout: [], frame: [], terrain: [], judge: [] })
  })

  it('un panneau d’étape déjà réglé garde la main sur la liste des sous-agents', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    const codex = TEST_MODEL_CATALOG.find((model) => model.provider === 'codex')!
    const claude = TEST_MODEL_CATALOG.find((model) => model.provider === 'claude')!
    topology.subagents = [
      bindingForModel('subagent-1', codex),
      bindingForModel('subagent-2', claude)
    ]
    topology.panels = {
      scout: [],
      frame: [],
      terrain: [],
      judge: [bindingForModel('judge-1', claude)]
    }

    const fanOut = runtimeFanOutSlots(topology)

    expect(fanOut.judge).toEqual(topology.panels.judge)
    expect(fanOut.scout).toEqual(topology.subagents)
  })

  it('le processus principal nourrit les étapes à plusieurs modèles par runtimeFanOutSlots', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    topology.subagents = ['codex', 'claude'].map((provider, i) =>
      bindingForModel(
        `subagent-${i + 1}`,
        TEST_MODEL_CATALOG.find((model) => model.provider === provider)!
      )
    )
    topology.panels = { scout: [], frame: [], terrain: [], judge: [] }
    const { fanOut } = rolesApresSynchronisation(topology)
    for (const etape of ['scout', 'frame', 'terrain', 'judge'])
      expect(fanOut[etape]!.map(({ provider }) => provider)).toEqual(['codex', 'claude'])
  })

  it('bloque un modèle concret absent du catalogue au lieu de le transmettre au provider', () => {
    const codex = TEST_MODEL_CATALOG.find((model) => model.provider === 'codex')!
    const slot = bindingForModel('subagent-1', codex)

    // La projection reste affichable pendant une découverte dynamique, mais ne constitue pas une
    // autorisation d'exécution : seule la readiness ci-dessous ouvre le dispatch.
    expect(runtimeRoleBinding(slot, DEFAULT_IMPORTED_MODELS).model).toBe(codex.model)
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    topology.subagents = [slot]
    const withoutCodex = TEST_MODEL_CATALOG.filter((model) => model.provider !== 'codex')
    expect(() => assertRuntimeTopologyAvailable(topology, withoutCodex)).toThrow(
      `Modèle indisponible hors catalogue : ${codex.id}`
    )
  })

  it('valide modèle et effort d’un override ponctuel contre le catalogue', () => {
    expect(() =>
      assertRuntimeBindingAvailable(
        { provider: 'claude', model: 'claude-fable-5', reasoningEffort: 'high' },
        TEST_MODEL_CATALOG
      )
    ).not.toThrow()
    expect(() =>
      assertRuntimeBindingAvailable(
        { provider: 'claude', model: 'modele-fantome', reasoningEffort: 'high' },
        TEST_MODEL_CATALOG
      )
    ).toThrow('hors catalogue')
    expect(() =>
      assertRuntimeBindingAvailable(
        { provider: 'claude', model: 'claude-fable-5', reasoningEffort: 'ultra' },
        TEST_MODEL_CATALOG
      )
    ).toThrow('Effort indisponible')
  })

  it('refuse un alias dynamique non résolu plutôt que de l’inventer comme transport', () => {
    const slot = {
      slotId: 'orchestrator',
      provider: 'claude',
      modelId: 'claude/opus-latest',
      reasoningEffort: 'medium' as const
    }

    expect(() => runtimeRoleBinding(slot, DEFAULT_IMPORTED_MODELS)).toThrow(
      'Modèle indisponible hors catalogue : claude/opus-latest'
    )
    expect(runtimeRoleBinding(slot, TEST_MODEL_CATALOG).model).toBe('claude-opus-4-6')
  })

  it('ne laisse pas un profil réappliquer son ancien snapshot de rôles après la topologie', async () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    const { terrain: _absent, ...panneauxDAvant } = topology.panels
    const canal = canauxDeLaTopologie(topology, [
      {
        id: 'ancien',
        name: 'Ancien',
        topology: { ...topology, panels: panneauxDAvant },
        roles: { orchestrator: { provider: 'perime' } }
      }
    ])
    canal.catalogueLu()
    await canal.appeler('os:profiles:apply', 'ancien')
    // La topologie du profil est appliquée, remise à la forme courante ; ses vieux rôles, jamais.
    expect(canal.appliquerTopologie).toHaveBeenCalledTimes(1)
    const [retenue] = canal.appliquerTopologie.mock.calls[0]!
    expect(retenue.orchestrator).toEqual(topology.orchestrator)
    expect(retenue.panels.terrain).toBeInstanceOf(Array)
    expect(canal.ecrireLeRole).not.toHaveBeenCalled()
  })

  it('persiste un changement public d’orchestrateur dans la topologie canonique', () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    topology.subagents = []
    topology.panels.judge = []
    const claude = TEST_MODEL_CATALOG.find((model) => model.provider === 'claude')!

    const next = topologyWithRuntimeRole(
      topology,
      'orchestrator',
      { provider: claude.provider, model: claude.model, reasoningEffort: 'low' },
      TEST_MODEL_CATALOG
    )

    expect(next.orchestrator).toMatchObject({
      provider: 'claude',
      modelId: claude.id,
      reasoningEffort: 'low'
    })
    expect(runtimeRoleSlots(next).judge).toEqual(next.orchestrator)
  })

  it('fait passer l’API setRole par agent-topology.json au lieu de roles.json seul', async () => {
    const topology = createDefaultTopology(TEST_MODEL_CATALOG)
    const claude = TEST_MODEL_CATALOG.find((model) => model.provider === 'claude')!
    const canal = canauxDeLaTopologie(topology)
    canal.catalogueLu()
    await canal.appeler('os:setRole', 'orchestrator', claude.provider, claude.model, 'low')
    expect(canal.appliquerTopologie).toHaveBeenCalledTimes(1)
    const [suivante] = canal.appliquerTopologie.mock.calls[0]!
    expect(suivante.orchestrator).toMatchObject({ modelId: claude.id, reasoningEffort: 'low' })
    expect(canal.ecrireLeRole).not.toHaveBeenCalled()

    // Le chemin d'écriture commun, pris dans le démarrage du chat : enregistrer, puis resynchroniser.
    const gestes: unknown[][] = []
    const ctx = { agentTopology: topology, agentModels: TEST_MODEL_CATALOG }
    const appliquer = evaluer(
      declaration(lireLeCode('src/main/ipc/chat-modeles-et-topologie.ts'), 'appliquerTopologie'),
      {
        ctx,
        agentTopologyPath: 'agent-topology.json',
        saveAgentTopology: (chemin: string, retenue: unknown) => (
          gestes.push(['enregistre', chemin]),
          retenue
        ),
        syncRuntimeTopology: (retenue: unknown) => gestes.push(['resynchronise', retenue])
      }
    ) as (topology: AgentTopology) => AgentTopology
    expect(appliquer(suivante)).toBe(suivante)
    expect(ctx.agentTopology).toBe(suivante)
    expect(gestes).toEqual([
      ['enregistre', 'agent-topology.json'],
      ['resynchronise', suivante]
    ])
    expect(rolesApresSynchronisation(suivante).roles.orchestrator).toMatchObject({
      provider: 'claude',
      reasoningEffort: 'low'
    })
  })

  it('projette le cache de topologie avant une découverte de modèles vide ou en échec', () => {
    const auDemarrage = (nom: string): ts.Node[] => appels(index, nom).filter(auChargement)
    const [projection] = auDemarrage('syncRuntimeTopology')
    const [decouverte] = auDemarrage('modelCatalog.refresh')
    expect(projection!.pos).toBeLessThan(decouverte!.pos)
  })

  it('ne sert pas les rôles avant la fin de la readiness modèles', async () => {
    const canal = canauxDeLaTopologie(createDefaultTopology(TEST_MODEL_CATALOG))
    const servis = vi.fn()
    const demande = canal.appeler('os:roles').then(servis)
    await new Promise((suite) => setImmediate(suite))
    expect(servis).not.toHaveBeenCalled()
    canal.catalogueLu()
    await demande
    expect(servis).toHaveBeenCalledWith({ orchestrator: 'courant' })
  })
})
