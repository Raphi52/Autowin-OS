import { describe, expect, it } from 'vitest'
import type { Conv } from './chat-view-types'
import { indexDuVolet, sectionsDuVolet } from './volet-conversations'

const contexte: Parameters<typeof indexDuVolet>[1] = {
  dossierParDefaut: 'D:/Atelier',
  langue: 'fr',
  convStatusFilter: 'toutes',
  conversationDateOrder: 'desc',
  activeId: null,
  conversationsVues: {},
  busyConversations: new Set(),
  chefsActifs: new Set(),
  chefsEnQuestion: new Set(),
  lotsSousOnglets: new Set()
}

function fil(id: string, champs: Partial<Conv> = {}): Conv {
  return {
    id,
    title: id,
    provider: 'codex',
    updatedAt: 123,
    messageCount: 2,
    lastMessageRole: 'assistant',
    lastAssistantStatus: 'completed',
    ...champs
  }
}

describe('Volet des conversations', () => {
  it('atteint un projet placé après les 2 000 premières lignes sans compter deux fois les copies', () => {
    const anciens = Array.from({ length: 2000 }, (_, i) =>
      fil(String(i), { lastAssistantStatus: 'cancelled' })
    )
    const copie = fil('copie', {
      projectPath: 'D:/copies/isolée',
      copieDuFil: { chemin: 'D:/copies/isolée', dossierAvant: 'D:/Studio' }
    })
    const index = indexDuVolet(
      [...anciens, copie, fil('autre', { projectPath: 'D:/Studio' })],
      contexte
    )
    expect(index.aTraiter).toBe(2)
    expect(index.projets.map((p) => p.label)).toEqual(['Atelier', 'Studio'])
    const studio = index.projets[1]
    expect(studio.aTraiter).toBe(2)
    expect(sectionsDuVolet(index, studio, null).traiter.map((f) => f.conversation.id)).toEqual([
      'copie',
      'autre'
    ])
  })

  it('ne compte une question de lot que sur le chef et permet encore la recherche du lot', () => {
    const lot = fil('lot', { lastAssistantAsksUser: true })
    const index = indexDuVolet([fil('chef'), lot], {
      ...contexte,
      chefsActifs: new Set(['chef']),
      chefsEnQuestion: new Set(['chef']),
      lotsSousOnglets: new Set(['lot'])
    })
    expect(index).toMatchObject({ aTraiter: 1, enCours: 0 })
    expect(index.visibles.map((f) => f.conversation.id)).toEqual(['chef'])
    const trouves = sectionsDuVolet(index, 'tous', [{ conversation: lot, matchedIn: 'all' }])
    expect(trouves.traiter.map((f) => f.conversation.id)).toEqual(['lot'])
  })

  it('respecte le filtre manuel et ne classe pas le fil ouvert ni les fils lus comme non lus', () => {
    const index = indexDuVolet(
      [
        fil('lu'),
        fil('ouvert'),
        fil('archive', { inactive: true }),
        fil('travail', { hasStreamingTurn: true }),
        fil('interrompu', { lastAssistantStatus: 'interrupted' })
      ],
      {
        ...contexte,
        convStatusFilter: 'actives',
        activeId: 'ouvert',
        conversationsVues: { lu: 123 }
      }
    )
    expect(index).toMatchObject({ aTraiter: 1, enCours: 1 })
    expect(index.fils.has('archive')).toBe(false)
    expect(sectionsDuVolet(index, 'tous', null).termine.map((f) => f.conversation.id)).toEqual([
      'lu',
      'ouvert'
    ])
  })
})
