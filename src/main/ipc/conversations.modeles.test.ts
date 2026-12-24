import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from '../store/conversations'
import { registerConversationsIpc } from './conversations'
import { registerRolesIpc } from './roles'
import { filsDuPlan } from './chat-plans-et-taches'

const canaux = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (canal: string, fonction: (...args: unknown[]) => unknown) =>
      canaux.set(canal, fonction)
  }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

const gemini = { provider: 'agy', model: 'gemini', reasoningEffort: 'high' }
const codex = { provider: 'codex', model: 'gpt' }
const catalogue = [gemini, codex].map(({ provider, model }) => ({
  id: `${provider}/${model}`,
  provider,
  model,
  label: model,
  reasoningEfforts: ['high'],
  defaultReasoningEffort: 'high'
}))
const appeler = (nom: string, ...args: unknown[]) => {
  const handler = canaux.get(`os:conversations:${nom}`)
  if (!handler) throw new Error(`Canal absent : ${nom}`)
  return handler({}, ...args)
}

describe('modèles des conversations et des lots', () => {
  let conversations: ConversationStore
  const diffuser = vi.fn()
  beforeEach(() => {
    conversations = new ConversationStore()
    const lireModeles = () => catalogue
    const os = { conversations, roles: { getCatalog: lireModeles } }
    diffuser.mockClear()
    registerConversationsIpc({ os, broadcast: diffuser } as never)
    registerRolesIpc({
      os,
      lireModeles,
      agentModelsReady: Promise.resolve(),
      broadcastConversationsRefresh: diffuser
    } as never)
  })

  it('refuse la création entière si un des deux choix est invalide', async () => {
    const fil = { title: 'Fil', provider: 'agy', modeleChoisi: gemini, modeleSousAgents: codex }
    for (const champ of ['modeleChoisi', 'modeleSousAgents']) {
      for (const invalide of [null, {}, { ...gemini, model: 'retiré' }, { ...codex, model: 42 }]) {
        await expect(async () => appeler('create', { ...fil, [champ]: invalide })).rejects.toThrow()
      }
    }
    expect(conversations.listSummaries()).toHaveLength(0)
    expect(diffuser).not.toHaveBeenCalled()
    expect(await appeler('create', fil)).toMatchObject(fil)
    expect(conversations.listSummaries()).toMatchObject([fil])
    expect(diffuser).toHaveBeenCalledWith({ type: 'refresh', scope: 'conversations' })
  })

  it('au démarrage, un modèle passé à la création attend le catalogue découvert', async () => {
    let decouvert!: () => void
    let modeles: typeof catalogue = []
    registerConversationsIpc({
      os: { conversations, roles: { getCatalog: () => undefined } },
      broadcast: diffuser,
      agentModelsReady: new Promise<void>((resolve) => (decouvert = resolve)),
      lireModeles: () => modeles
    } as never)

    const enAttente = appeler('create', { title: 'Neuf', provider: 'agy', modeleSousAgents: codex })
    // Sans modèle, rien à valider : la création ne dépend pas de la découverte.
    expect(appeler('create', { title: 'Sans modèle', provider: 'claude' })).toMatchObject({
      title: 'Sans modèle'
    })
    await Promise.resolve()
    expect(conversations.listSummaries().map(({ title }) => title)).toEqual(['Sans modèle'])

    modeles = catalogue
    decouvert()
    expect(await enAttente).toMatchObject({ title: 'Neuf', modeleSousAgents: codex })
    expect(conversations.listSummaries()).toHaveLength(2)
  })

  it.each([
    ['setModel', 'modeleChoisi'],
    ['setSubagentModel', 'modeleSousAgents']
  ] as const)(
    '%s valide avant écriture et ne diffuse que les changements de fil connu',
    async (canal, champ) => {
      const fil = conversations.create({ title: 'A', provider: 'agy' })
      await expect(appeler(canal, fil.id, 'agy', 'retiré')).rejects.toThrow(/retiré/)
      expect(fil).not.toHaveProperty(champ)
      expect(await appeler(canal, 'inconnu', 'agy', 'gemini')).toBeNull()
      expect(diffuser).not.toHaveBeenCalled()
      expect(await appeler(canal, fil.id, 'agy', 'gemini', 'high')).toEqual(gemini)
      expect(fil[champ]).toEqual(gemini)
      expect(await appeler(canal, fil.id, null)).toBeNull()
      expect(fil).not.toHaveProperty(champ)
      expect(diffuser).toHaveBeenCalledTimes(2)
    }
  )

  it.each([undefined, codex])(
    'le lot hérite du choix effectif du chef (%j)',
    async (modeleSousAgents) => {
      const chef = conversations.create({
        title: 'Chef',
        provider: 'claude',
        modeleChoisi: gemini,
        modeleSousAgents
      })
      const lancerDansConversation = vi.fn(async () => ({ ok: true }))
      const plan = filsDuPlan({ conversations }, { lancerDansConversation })
      const id = plan.creerFil(chef.id, 'Lot')
      const attendu = modeleSousAgents ?? gemini
      expect(conversations.get(id)).toMatchObject({
        provider: attendu.provider,
        modeleChoisi: attendu
      })
      conversations.choisirModele(id, { provider: 'grok' })
      await plan.lancer(id, 'Suite', 'nouveau')
      expect(lancerDansConversation).toHaveBeenCalledWith(id, 'Suite', {
        provider: 'grok',
        model: 'nouveau'
      })
    }
  )

  it('le lot s’ouvre dans le projet du plan, pas dans celui où le chef est passé', () => {
    const chef = conversations.create({
      title: 'Chef',
      provider: 'claude',
      projectPath: 'D:/AutreProjet'
    })
    const plan = filsDuPlan({ conversations }, { lancerDansConversation: vi.fn() })
    const duPlan = plan.creerFil(chef.id, 'Lot', 'D:/Chantier')
    expect(conversations.get(duPlan)?.projectPath).toBe(resolve('D:/Chantier'))
    const sansPlan = plan.creerFil(chef.id, 'Lot')
    expect(conversations.get(sansPlan)?.projectPath).toBe(resolve('D:/AutreProjet'))
  })
})
