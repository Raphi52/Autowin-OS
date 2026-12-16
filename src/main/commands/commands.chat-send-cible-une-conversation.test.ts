import { describe, expect, it } from 'vitest'
import { AppCommandBus } from './commands'
import { ConversationStore } from '../store/conversations'

/**
 * Capacite manquante mesuree le 2026-09-05 : un agent pouvait CREER une
 * conversation mais rien y lancer. `runPrompt` — deja utilise par les taches planifiees — sait
 * pourtant demarrer un vrai tour dans un fil nomme. Ce test verrouille son cablage sur
 * `chat_send` : avec `conversationId`, le message devient un tour REEL dans ce fil (le pilote y
 * resout `/curate` comme skill) ; sans destination valide, le refus est EXPLICITE.
 */
describe('chat_send — destination conversation', () => {
  function socle(): { appelsModele: string[]; os: unknown } {
    const appelsModele: string[] = []
    const os = {
      executionWorkspace: process.cwd(),
      chat: async (_p: unknown, _r: unknown, messages: Array<{ content: string }>) => {
        appelsModele.push(messages[0].content)
        return { text: 'reponse ponctuelle' }
      },
      conversations: { get: () => undefined, list: () => [] },
      registry: { ids: () => ['claude'] },
      roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
      runsWithGate: () => [],
      budget: () => ({ spent: 0 })
    }
    return { appelsModele, os }
  }

  it('lance un vrai tour dans la conversation nommee, sans passer par le modele ponctuel', async () => {
    const { appelsModele, os } = socle()
    const lances: Array<{ conversationId: string; prompt: string }> = []
    const bus = new AppCommandBus(os as never, () => undefined)
    bus.conversationExiste = (id) => id === 'conv-300'
    bus.lancerDansConversation = async (conversationId, prompt) => {
      lances.push({ conversationId, prompt })
      return { ok: true, turnId: 'turn-1' }
    }

    const result = await bus.exec('chat_send', { message: '/curate', conversationId: 'conv-300' })

    expect(result.ok).toBe(true)
    expect(lances).toEqual([{ conversationId: 'conv-300', prompt: '/curate' }])
    expect(appelsModele).toEqual([])
    expect((result.data as { conversationId: string; turnId: string }).conversationId).toBe('conv-300')
    expect((result.data as { turnId: string }).turnId).toBe('turn-1')
  })

  // Mesure arena t13/t14 (2026-09-21) : impossible de faire tourner un fil sur un autre modele que
  // celui de l'orchestrateur, alors que `runPrompt` accepte deja un binding (taches planifiees).
  it('transmet le modele demande au tour lance, et rien quand il n est pas demande', async () => {
    const { os } = socle()
    const bindings: unknown[] = []
    const bus = new AppCommandBus(os as never, () => undefined)
    bus.conversationExiste = () => true
    bus.lancerDansConversation = async (_id, _prompt, binding) => {
      bindings.push(binding)
      return { ok: true, turnId: 't' }
    }

    await bus.exec('chat_send', { message: 'x', conversationId: 'conv-300', model: 'sonnet' })
    await bus.exec('chat_send', {
      message: 'x',
      conversationId: 'conv-300',
      provider: 'codex',
      model: 'gpt-5'
    })
    await bus.exec('chat_send', { message: 'x', conversationId: 'conv-300' })

    expect(bindings).toEqual([
      { provider: 'claude', model: 'sonnet' },
      { provider: 'codex', model: 'gpt-5' },
      undefined
    ])
  })

  it('hérite du modèle effectif à la création et déduit le fournisseur de la cible à l’envoi', async () => {
    const conversations = new ConversationStore()
    const gemini = { provider: 'agy', model: 'gemini', reasoningEffort: 'high' }
    const chef = conversations.create({
      title: 'Chef',
      provider: 'claude',
      modeleChoisi: { provider: 'codex', model: 'gpt' },
      modeleSousAgents: gemini
    })
    const bus = new AppCommandBus({ conversations } as never, () => {})
    const enfant = await bus.exec('create_conversation', { title: 'Lot' }, chef.id)
    expect(enfant.data).toMatchObject({ provider: 'agy', modeleChoisi: gemini })
    const autre = { ...gemini, model: 'gemini-bis' }
    conversations.choisirModeleSousAgents(chef.id, autre)
    const suivant = await bus.exec('create_conversation', { title: 'Lot' }, chef.id)
    expect(suivant.data).toMatchObject({ provider: 'agy', modeleChoisi: autre })
    const repetition = await bus.exec('create_conversation', { title: 'Lot' }, chef.id)
    expect(repetition.data).toMatchObject({ reprise: true, modeleChoisi: autre })
    for (const choix of [{ category: 'grok' }, { provider: 'grok' }]) {
      const explicite = await bus.exec('create_conversation', { title: 'Autre', ...choix }, chef.id)
      expect(explicite.data).toMatchObject({ provider: 'grok' })
      expect(explicite.data).not.toHaveProperty('modeleChoisi')
    }
    const bindings: unknown[] = []
    bus.lancerDansConversation = async (_id, _prompt, binding) => {
      bindings.push(binding)
      return { ok: true }
    }
    const cible = conversations.create({ title: 'Cible', provider: 'agy' })
    const envoi = { message: 'Suite', conversationId: cible.id, model: 'autre' }
    await bus.exec('chat_send', envoi, chef.id)
    conversations.choisirModele(cible.id, { provider: 'codex' })
    await bus.exec('chat_send', envoi, chef.id)
    await bus.exec('chat_send', { ...envoi, provider: 'grok' }, chef.id)
    expect(bindings).toEqual([
      { provider: 'agy', model: 'autre' },
      { provider: 'codex', model: 'autre' },
      { provider: 'grok', model: 'autre' }
    ])
  })

  it('sans modèle explicite, chat_send suit le choix effectif de la destination, effort compris', async () => {
    const conversations = new ConversationStore()
    const modeleChoisi = { provider: 'agy', model: 'gemini', reasoningEffort: 'high' }
    const modeleSousAgents = { provider: 'codex', model: 'gpt' }
    const cible = conversations.create({ title: 'Fil', provider: 'agy', modeleChoisi })
    const catalogue = [modeleChoisi, modeleSousAgents].map(({ provider, model }) => ({
      id: `${provider}/${model}`,
      provider,
      model,
      label: model,
      reasoningEfforts: ['high'],
      defaultReasoningEffort: 'high'
    }))
    const defaut = { provider: 'grok', model: 'global' }
    const os = { conversations, roles: { getCatalog: () => catalogue, getBinding: () => defaut } }
    const bus = new AppCommandBus(os as never, () => {})
    const bindings: unknown[] = []
    bus.lancerDansConversation = async (_id, _message, binding) => {
      bindings.push(binding)
      return { ok: true }
    }
    const envoi = { message: 'Suite', conversationId: cible.id }
    await bus.exec('chat_send', envoi)
    conversations.choisirModeleSousAgents(cible.id, modeleSousAgents)
    await bus.exec('chat_send', envoi)
    await bus.exec('chat_send', { ...envoi, model: 'autre' })
    conversations.choisirModeleSousAgents(cible.id, { provider: 'agy', model: 'retiré' })
    await bus.exec('chat_send', envoi)
    expect(bindings).toEqual([modeleChoisi, modeleSousAgents, { provider: 'agy', model: 'autre' }, defaut])
    expect(cible.messages.at(-1)?.content).toMatch(/retiré.*disponible/)
  })

  it('refuse explicitement une conversation inconnue', async () => {
    const { appelsModele, os } = socle()
    const bus = new AppCommandBus(os as never, () => undefined)
    bus.conversationExiste = () => false
    bus.lancerDansConversation = async () => ({ ok: true })

    const result = await bus.exec('chat_send', { message: '/curate', conversationId: 'conv-999' })

    expect(result.ok).toBe(false)
    expect(String(result.error)).toContain('conv-999')
    expect(appelsModele).toEqual([])
  })

  it('refuse explicitement quand la capacite n est pas cablee, sans repli silencieux', async () => {
    const { appelsModele, os } = socle()
    const bus = new AppCommandBus(os as never, () => undefined)

    const result = await bus.exec('chat_send', { message: 'salut', conversationId: 'conv-300' })

    expect(result.ok).toBe(false)
    expect(appelsModele).toEqual([])
  })

  it('remonte l echec de demarrage au lieu d annoncer un envoi', async () => {
    const { os } = socle()
    const bus = new AppCommandBus(os as never, () => undefined)
    bus.conversationExiste = () => true
    bus.lancerDansConversation = async () => ({ ok: false, error: 'fil occupe' })

    const result = await bus.exec('chat_send', { message: '/curate', conversationId: 'conv-300' })

    expect(result.ok).toBe(false)
    expect(String(result.error)).toContain('fil occupe')
  })
})
