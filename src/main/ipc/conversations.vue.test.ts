/**
 * Canal `os:conversations:create` : la vue « UI générative » crée ses explorations marquées, pour
 * que la liste du chat les écarte. Une vue inconnue refuse le fil ENTIER : ignorée, elle ferait
 * naître le fil dans le chat sans que l'appelant le sache.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from '../store/conversations'
import { VUE_UI_GENERATIVE } from '../../shared/ui-generative'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn)
  }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { registerConversationsIpc } from './conversations'

const store = new ConversationStore(() => 1)

beforeAll(() => {
  registerConversationsIpc({
    os: { conversations: store } as never,
    broadcast: () => undefined,
    dossierDuFil: () => 'D:\\AutoWinOS',
    dossierDesRetours: () => 'D:\\donnees\\retours-de-tour',
    rattacherLesFiches: vi.fn(async () => 1)
  } as never)
})

const creer = (p: unknown): unknown => {
  const handler = handlers.get('os:conversations:create')
  if (!handler) throw new Error('canal absent')
  return handler({}, p)
}

describe('os:conversations:create — la vue qui possède le fil', () => {
  it('la vue UI générative : le fil naît marqué', () => {
    const fil = creer({ title: 'Météo', provider: 'claude', vue: VUE_UI_GENERATIVE }) as {
      id: string
    }
    expect(store.get(fil.id)?.vue).toBe(VUE_UI_GENERATIVE)
  })

  it('sans vue : un fil du chat, contrat inchangé', () => {
    const fil = creer({ title: 'T', provider: 'claude' }) as { id: string }
    expect(store.get(fil.id)).not.toHaveProperty('vue')
  })

  it.each(['chat', 'ui', 42])('une vue inconnue (%j) refuse le fil entier', (vue) => {
    const avant = store.list().length
    expect(() => creer({ title: 'T', provider: 'claude', vue })).toThrow(/vue/)
    expect(store.list().length).toBe(avant)
  })
})
