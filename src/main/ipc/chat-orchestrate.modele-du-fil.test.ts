import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImportedModel } from '../modeles/models'
import type { ContexteIpcChat } from '../index'
import type { ModeleDeConversation } from '../store/conversations'

/**
 * LE LANCEMENT DIRECT SUIT LE MODÈLE DU FIL. Le mode auto de Tickets et le bouton « Reprendre » ne
 * passent pas par la commande `orchestrate` du chat : sans cela, le modèle de sous-agents enregistré
 * sur le fil restait affiché mais ne servait à rien.
 */
const ipc = vi.hoisted(() => ({
  canaux: new Map<string, (...args: unknown[]) => Promise<{ ok: boolean; error?: string }>>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (canal: string, f: (...args: unknown[]) => Promise<{ ok: boolean }>) =>
      ipc.canaux.set(canal, f)
  },
  shell: {}
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))
vi.mock('../runs/turn-journal', () => ({ appendTurnEvent: vi.fn() }))

import { registerOrchestrateIpc } from './chat-orchestrate'
import { ConversationStore } from '../store/conversations'

const CLAUDE = { provider: 'claude', model: 'fable', reasoningEffort: 'low' }
const CATALOGUE = [
  { id: 'claude/fable', provider: 'claude', model: 'fable', reasoningEfforts: ['low'] },
  { id: 'codex/astra', provider: 'codex', model: 'astra', reasoningEfforts: ['xhigh'] }
] as unknown as ImportedModel[]
const ASTRA = { provider: 'codex', model: 'astra', reasoningEffort: 'xhigh' }

async function lancer(choix: {
  modeleChoisi?: ModeleDeConversation
  modeleSousAgents?: ModeleDeConversation
}): Promise<{ run: unknown; reprise: unknown; messages: string }> {
  const conversations = new ConversationStore()
  const fil = conversations.create({ title: 'Ticket 1', provider: 'claude', ...choix })
  const runTask = vi.fn().mockRejectedValue(new Error('arrêt du test'))
  const resumableOrchestrationForTask = vi.fn(() => null)
  const os = {
    conversations,
    roles: { getCatalog: () => CATALOGUE, getBinding: () => ASTRA },
    waitUntilReady: async () => undefined,
    captureOrchestrationRuntime: () => ({ roles: { orchestrator: CLAUDE, subagent: ASTRA } }),
    resumableOrchestrationForTask,
    runTask
  }
  const bus = {
    os,
    broadcast: vi.fn(),
    registerOrchestration: () => new AbortController(),
    clearOrchestration: vi.fn(),
    observeOutcomeLearning: vi.fn(async () => undefined)
  }
  registerOrchestrateIpc({
    broadcast: vi.fn(),
    bus,
    os,
    dossierDuTour: () => process.cwd(),
    parisDePhase: new Map(),
    turnJournalRoot: 'inutilisé'
  } as unknown as ContexteIpcChat)
  const rendu = await ipc.canaux.get('os:orchestrate')!({}, 'Traite le ticket', fil.id)
  expect(rendu.error).toBe('arrêt du test')
  return {
    // 9ᵉ position de `runTask`, 4ᵉ de la recherche de reprise : le modèle imposé à ce run.
    run: runTask.mock.calls[0][8],
    reprise: (resumableOrchestrationForTask.mock.calls[0] as unknown[])[3],
    messages: conversations
      .get(fil.id)!
      .messages.map((m) => m.content)
      .join('\n')
  }
}

describe('lancement direct — le modèle de sous-agents du fil', () => {
  beforeEach(() => ipc.canaux.clear())

  it('lance et reprend avec le modèle de sous-agents enregistré sur le fil', async () => {
    const { run, reprise } = await lancer({ modeleSousAgents: CLAUDE })
    expect(run).toEqual(CLAUDE)
    // Même modèle pour retrouver un acquis : sinon la reprise ne le reconnaît pas et repaie tout.
    expect(reprise).toEqual(CLAUDE)
  })

  it('« Identique au chat » : suit le modèle du chat gravé sur le fil', async () => {
    expect((await lancer({ modeleChoisi: CLAUDE })).run).toEqual(CLAUDE)
  })

  it('un fil sans aucun choix garde le réglage global', async () => {
    const { run, reprise } = await lancer({})
    expect(run).toBeUndefined()
    expect(reprise).toBeUndefined()
  })

  it('un modèle qui n’est plus servi retombe sur le réglage global, et le fil le dit', async () => {
    const { run, messages } = await lancer({
      modeleSousAgents: { provider: 'claude', model: 'retiré' }
    })
    expect(run).toBeUndefined()
    expect(messages).toContain('« retiré » des sous-agents n’est plus disponible')
  })
})
