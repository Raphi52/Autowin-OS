/**
 * LA VUE QUI POSSÈDE UNE CONVERSATION. La vue « UI générative » mène ses explorations dans de vraies
 * conversations (mêmes outils, même Brain, même mémoire que le chat), rangées dans la vue et
 * absentes de la liste du chat. La marque est posée à la création, relue après redémarrage et servie
 * dans le résumé que lisent les deux listes.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ConversationStore } from './conversations'
import { attendreEcrituresConversations, persistConversations } from './conversations-disk'
import { VUE_UI_GENERATIVE } from '../../shared/ui-generative'

const dir = mkdtempSync(join(tmpdir(), 'aos-convs-vue-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('ConversationStore — la vue qui possède le fil', () => {
  it('un fil du chat naît sans vue', () => {
    const store = new ConversationStore(() => 1000)
    const c = store.create({ title: 'T', provider: 'claude' })
    expect(store.get(c.id)).not.toHaveProperty('vue')
  })

  it('un fil créé par la vue la porte, et le résumé de la liste aussi', () => {
    const store = new ConversationStore(() => 1000)
    const vue = store.create({ title: 'Météo', provider: 'claude', vue: VUE_UI_GENERATIVE }).id
    const chat = store.create({ title: 'Code', provider: 'claude' }).id
    expect(store.get(vue)?.vue).toBe(VUE_UI_GENERATIVE)
    const resumes = new Map(store.listSummaries().map((r) => [r.id, r]))
    expect(resumes.get(vue)?.vue).toBe(VUE_UI_GENERATIVE)
    expect(resumes.get(chat)).not.toHaveProperty('vue')
  })

  it('survit au redémarrage', async () => {
    const fichier = join(dir, 'conversations.json')
    const a = new ConversationStore(() => 1000)
    persistConversations(a, fichier)
    const id = a.create({ title: 'Météo', provider: 'claude', vue: VUE_UI_GENERATIVE }).id
    await attendreEcrituresConversations()

    const b = new ConversationStore(() => 2000)
    persistConversations(b, fichier)
    expect(b.get(id)?.vue).toBe(VUE_UI_GENERATIVE)
    await attendreEcrituresConversations()
  })
})
