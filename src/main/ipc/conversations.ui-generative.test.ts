/**
 * Canal `os:conversations:setUiGenerative` : l'interrupteur « page React » de la saisie du chat.
 * Seul `true` allume ; toute autre valeur éteint, pour qu'un appel mal formé ne laisse jamais un fil
 * répondre en page sans que l'utilisateur l'ait demandé.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from '../store/conversations'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn)
  }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { registerConversationsIpc } from './conversations'

const store = new ConversationStore(() => 1)
const broadcast = vi.fn()

beforeAll(() => {
  registerConversationsIpc({
    os: { conversations: store } as never,
    broadcast,
    dossierDuFil: () => 'D:\\AutoWinOS',
    dossierDesRetours: () => 'D:\\donnees\\retours-de-tour',
    rattacherLesFiches: vi.fn(async () => 1)
  } as never)
})

const basculer = (id: unknown, on: unknown): unknown => {
  const handler = handlers.get('os:conversations:setUiGenerative')
  if (!handler) throw new Error('canal absent')
  return handler({}, id, on)
}

describe('os:conversations:setUiGenerative — interrupteur page React', () => {
  it('allume puis éteint le fil, et rafraîchit la liste', () => {
    const id = store.create({ title: 'Météo', provider: 'claude' }).id
    broadcast.mockClear()
    expect(basculer(id, true)).toBe(true)
    expect(store.get(id)?.uiGenerative).toBe(true)
    expect(broadcast).toHaveBeenCalledWith({ type: 'refresh', scope: 'conversations' })
    expect(basculer(id, false)).toBe(false)
    expect(store.get(id)).not.toHaveProperty('uiGenerative')
  })

  it.each(['true', 1, 'oui', null])('une autre valeur que true (%j) éteint', (valeur) => {
    const id = store.create({ title: 'T', provider: 'claude' }).id
    store.marquerUiGenerative(id, true)
    expect(basculer(id, valeur)).toBe(false)
    expect(store.get(id)).not.toHaveProperty('uiGenerative')
  })

  it('un id qui n’est pas une chaîne est refusé', () => {
    expect(() => basculer(42, true)).toThrow()
  })
})
