// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conv } from './chat-view-types'
import {
  decisionsEnAttente,
  ecouterLesReponses,
  oublierLesDecisions,
  ouvrirLeFilDeLaDecision,
  quandUneReponseAttendLeChat,
  repondreALaDecision
} from './decisions-en-attente'
import { reclamerOuvertureConversation } from './pending-conversation-open'

const JOUR = 86_400_000

const fil = (id: string, depuis: number, plus: Partial<Conv> = {}): Conv => ({
  id,
  title: `Fil ${id}`,
  provider: 'claude',
  updatedAt: depuis + 5,
  messageCount: 2,
  lastMessageRole: 'assistant',
  lastAssistantStatus: 'completed',
  lastAssistantAsksUser: true,
  questionOuverte: {
    question: `Question ${id} ?`,
    depuis,
    decision: { question: `Question ${id} ?`, options: [{ libelle: 'Oui' }, { libelle: 'Non' }] }
  },
  ...plus
})
const sansQuestion = { lastAssistantAsksUser: undefined, questionOuverte: undefined }

describe('decisionsEnAttente', () => {
  it('garde une question de tout âge, la plus ancienne d’abord', () => {
    const maintenant = Date.now()
    const liste = decisionsEnAttente([
      fil('recent', maintenant),
      fil('vieux', maintenant - 90 * JOUR),
      fil('moyen', maintenant - JOUR)
    ])
    expect(liste.map((d) => d.id)).toEqual(['vieux', 'moyen', 'recent'])
    expect(liste[0]).toMatchObject({ titre: 'Fil vieux', question: 'Question vieux ?' })
  })

  it('un fil n’y est qu’une fois', () => {
    expect(decisionsEnAttente([fil('a', 1), fil('a', 1)])).toHaveLength(1)
  })

  it('écarte tour fini, échec, fil répondu, fil archivé et fil en cours', () => {
    expect(
      decisionsEnAttente([
        fil('fini', 1, sansQuestion),
        fil('echec', 2, { ...sansQuestion, lastAssistantStatus: 'failed' }),
        fil('repondu', 3, { ...sansQuestion, lastMessageRole: 'user' }),
        fil('archive', 4, { inactive: true }),
        fil('enCours', 5, { hasStreamingTurn: true }),
        fil('ouvert', 6)
      ]).map((d) => d.id)
    ).toEqual(['ouvert'])
  })
})

describe('repondreALaDecision', () => {
  let fils: Conv[]
  beforeEach(() => {
    oublierLesDecisions()
    fils = [fil('a', 1), fil('b', 2)]
    ;(window as unknown as { api: unknown }).api = { conversations: vi.fn(async () => fils) }
  })
  const demonter: Array<() => void> = []
  afterEach(() => demonter.splice(0).forEach((d) => d()))

  it('part dans le bon fil, une seule fois malgré deux réponses simultanées', async () => {
    const envoi = vi.fn(async () => undefined)
    demonter.push(ecouterLesReponses(envoi))
    const [, b] = decisionsEnAttente(fils)
    const parties = await Promise.all([
      repondreALaDecision(b, 'Oui'),
      repondreALaDecision(b, 'Non')
    ])
    expect(parties).toEqual([true, false])
    expect(envoi.mock.calls).toEqual([['b', 'Oui']])
  })

  it('ne répond pas à une question déjà répondue dans le fil', async () => {
    const envoi = vi.fn(async () => undefined)
    demonter.push(ecouterLesReponses(envoi))
    const [a] = decisionsEnAttente(fils)
    fils = [fil('a', 1, sansQuestion)]
    expect(await repondreALaDecision(a, 'Oui')).toBe(false)
    expect(envoi).not.toHaveBeenCalled()
  })

  it('chat jamais ouvert : le fait monter, et la réponse part dès qu’il écoute', async () => {
    const monter = vi.fn()
    demonter.push(quandUneReponseAttendLeChat(monter))
    const [a] = decisionsEnAttente(fils)
    expect(await repondreALaDecision(a, 'Oui')).toBe(true)
    expect(monter).toHaveBeenCalledTimes(1)
    const envoi = vi.fn(async () => undefined)
    demonter.push(ecouterLesReponses(envoi))
    expect(envoi.mock.calls).toEqual([['a', 'Oui']])
  })
})

describe('ouvrirLeFilDeLaDecision', () => {
  it('dépose la demande si le chat n’écoute pas, et seulement alors', () => {
    ouvrirLeFilDeLaDecision('a')
    expect(reclamerOuvertureConversation()).toBe('a')

    const chat = (e: Event): void => e.preventDefault()
    window.addEventListener('autowin:open-conversation', chat)
    ouvrirLeFilDeLaDecision('b')
    window.removeEventListener('autowin:open-conversation', chat)
    expect(reclamerOuvertureConversation()).toBeNull()
  })
})
