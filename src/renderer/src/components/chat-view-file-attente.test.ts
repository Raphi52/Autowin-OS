import { describe, expect, it, vi } from 'vitest'
import { drainerApresVerrou, type FileAttenteCtx } from './chat-view-file-attente'
import { optionsDeSortieDeFile } from './chat-view-sortie-de-file'
import type { ChatAttachment, QueuedDirective } from './chat-view-types'

/**
 * TROIS SORTIES DE FILE, UNE SEULE FORME : la fin du tour affiché, la fin du tour d'un fil quitté et la
 * libération du verrou. La troisième oubliait l'origine : une consigne de reprise écrite par l'agent
 * partait alors comme une frappe de la personne, donc comme une décision humaine.
 */
const piece = { name: 'a.txt' } as ChatAttachment
const entree = (plus: Partial<QueuedDirective>): QueuedDirective => ({ id: 1, text: 'Un', ...plus })

function drainer(file: QueuedDirective[], plus: Partial<FileAttenteCtx> = {}) {
  const send = vi.fn(async () => undefined)
  const setConversationQueue = vi.fn()
  drainerApresVerrou(
    {
      busyConversationsRef: { current: new Set() },
      lotsRetenusDansLeFil: () => false,
      queueRef: { current: new Map([['c1', file]]) },
      send,
      setConversationQueue,
      stopDemandeRef: { current: new Set() },
      stoppedQueueDrainRef: { current: new Set() },
      teteRetenueParLeVerrou: () => false,
      ...plus
    } as unknown as FileAttenteCtx,
    'c1'
  )
  return { send, setConversationQueue }
}

describe('drainerApresVerrou', () => {
  it('une consigne de reprise garde son origine, et ses pièces la suivent', () => {
    const { send, setConversationQueue } = drainer([
      entree({ redemarrage: 'auto', attachments: [piece] }),
      entree({ id: 2, text: 'Deux' })
    ])
    expect(send).toHaveBeenCalledWith('Un', {
      keepComposerDraft: true,
      automatique: true,
      redemarrage: 'auto',
      targetConversationId: 'c1',
      piecesJointesImposees: [piece]
    })
    expect(setConversationQueue).toHaveBeenCalledWith('c1', [entree({ id: 2, text: 'Deux' })])
  })

  it('un arrêt, un tour reparti ou un quota retiennent la file', () => {
    const file = [entree({})]
    const occupe = { current: new Set(['c1']) }
    expect(drainer(file, { busyConversationsRef: occupe }).send).not.toHaveBeenCalled()
    expect(drainer(file, { stopDemandeRef: occupe }).send).not.toHaveBeenCalled()
    expect(drainer(file, { stoppedQueueDrainRef: occupe }).send).not.toHaveBeenCalled()
    expect(drainer(file, { lotsRetenusDansLeFil: () => true }).send).not.toHaveBeenCalled()
    expect(drainer([]).send).not.toHaveBeenCalled()
  })
})

it('sans fil nommé, la sortie vise le fil affiché', () => {
  expect(optionsDeSortieDeFile(entree({}))).not.toHaveProperty('targetConversationId')
})
