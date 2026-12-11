/**
 * INTERRUPTEUR « PAGE REACT » D'UN FIL (`Conversation.uiGenerative`) : allumé, chaque tour du fil
 * répond en page React. Il se pose sur un fil existant, se relit après redémarrage et part dans le
 * résumé que lit la saisie du chat.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ConversationStore } from './conversations'
import { attendreEcrituresConversations, persistConversations } from './conversations-disk'

const dir = mkdtempSync(join(tmpdir(), 'aos-convs-page-react-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('ConversationStore — interrupteur page React', () => {
  it('un fil naît éteint', () => {
    const store = new ConversationStore(() => 1000)
    const c = store.create({ title: 'T', provider: 'claude' })
    expect(store.get(c.id)).not.toHaveProperty('uiGenerative')
  })

  it('allumé puis éteint, sans toucher la date du fil, et servi dans le résumé', () => {
    let maintenant = 1000
    const store = new ConversationStore(() => maintenant)
    const id = store.create({ title: 'Météo', provider: 'claude' }).id
    const autre = store.create({ title: 'Code', provider: 'claude' }).id
    maintenant = 5000
    expect(store.marquerUiGenerative(id, true)?.uiGenerative).toBe(true)
    expect(store.get(id)?.updatedAt).toBe(1000)
    const resumes = new Map(store.listSummaries().map((r) => [r.id, r]))
    expect(resumes.get(id)?.uiGenerative).toBe(true)
    expect(resumes.get(autre)).not.toHaveProperty('uiGenerative')
    store.marquerUiGenerative(id, false)
    expect(store.get(id)).not.toHaveProperty('uiGenerative')
  })

  it('un id inconnu ne crée rien', () => {
    const store = new ConversationStore(() => 1000)
    expect(store.marquerUiGenerative('conv-absente', true)).toBeUndefined()
  })

  it('survit au redémarrage', async () => {
    const fichier = join(dir, 'conversations.json')
    const a = new ConversationStore(() => 1000)
    persistConversations(a, fichier)
    const id = a.create({ title: 'Météo', provider: 'claude' }).id
    a.marquerUiGenerative(id, true)
    await attendreEcrituresConversations()

    const b = new ConversationStore(() => 2000)
    persistConversations(b, fichier)
    expect(b.get(id)?.uiGenerative).toBe(true)
    await attendreEcrituresConversations()
  })
})
