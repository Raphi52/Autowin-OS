// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reprisePermise, useReprisesDuRedemarrage } from './chat-view-redemarrage'
import type { Msg } from './chat-view-types'
import { fauxCtx, monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof useReprisesDuRedemarrage>[0]
const ATTENTE = 'Quand D:/nuit/fin.txt existe, compare les notes'
const texte = `✅ Fait\n- étape\n⏳ Reste à faire\n- suite\n👉 Recommandé\n- suite\n\nAUTOWIN_PROMPT_V1: ${ATTENTE}`
const enAttente = (): Msg[] =>
  [
    { role: 'user', content: 'Lance la nuit', ts: Date.now() },
    { role: 'assistant', content: texte, turnId: 't1', parts: [{ kind: 'text', text: texte }] }
  ] as unknown as Msg[]

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  delete (window as unknown as Record<string, unknown>).api
})

function contexte(over: Partial<Ctx> = {}, rendu: Record<string, unknown> = {}): Ctx {
  const convs = [{ id: 'conv-1' }, { id: 'conv-2' }] as never
  return fauxCtx<Ctx>({
    activeId: 'conv-1',
    autoArmePour: () => true,
    autoConvs: new Set(['*', 'conv-1', 'conv-2', 'conv-disparu']),
    autoDiffereesRef: { current: new Map() },
    autoEssaisRef: { current: new Map() },
    autoEtatsRef: { current: new Map() },
    autoProgrammeesRef: { current: new Map() },
    autoRepriseApresRedemarrageRef: { current: false },
    autoSuiviesRef: { current: new Set() },
    busyConversationsRef: { current: new Set() },
    convs,
    convsRef: { current: convs },
    depotPresent: true,
    gardeChaine: () => ({ quotaHebdoPct: 0, toursAutoDAffilee: 0 }) as never,
    liveMessagesRef: { current: new Map() },
    loadConv: vi.fn(async () => {}) as never,
    nextQueueEntryIdRef: { current: 7 },
    queueRef: { current: new Map() },
    ...over,
    dernierRendu: {
      current: {
        activeId: 'conv-1',
        autoArmePour: () => true,
        brouillonPresent: false,
        messages: [],
        send: vi.fn(async () => {}),
        ...rendu
      }
    }
  })
}
async function demarrer(ctx: Ctx): Promise<void> {
  const { demonter } = monterCrochet(() => useReprisesDuRedemarrage(ctx))
  await suites()
  demonter()
}
const surveilles = (ctx: Ctx): string[] => [...ctx.autoProgrammeesRef.current.keys()]

describe('les attentes de fichier coupées par un redémarrage', () => {
  const pont = (messages: Msg[] | null = enAttente()): ReturnType<typeof vi.fn> => {
    const conversation = vi.fn(async () => (messages ? { messages } : null))
    poserPont({ conversation })
    return conversation
  }

  it('un fil armé non affiché est relu, gardé en mémoire et surveillé de nouveau', async () => {
    const lu = pont()
    const ctx = contexte()
    await demarrer(ctx)
    expect(lu.mock.calls).toEqual([['conv-2']])
    expect(ctx.liveMessagesRef.current.get('conv-2')).toHaveLength(2)
    expect(surveilles(ctx)).toEqual(['conv-2'])
    expect(ctx.dernierRendu.current.send).not.toHaveBeenCalled()
  })

  it('un fil déjà en mémoire n’est pas relu', async () => {
    const lu = pont()
    const ctx = contexte({ liveMessagesRef: { current: new Map([['conv-2', enAttente()]]) } })
    await demarrer(ctx)
    expect(lu).not.toHaveBeenCalled()
    expect(surveilles(ctx)).toEqual(['conv-2'])
  })

  it('un fil vide en mémoire est relu', async () => {
    const lu = pont()
    await demarrer(contexte({ liveMessagesRef: { current: new Map([['conv-2', []]]) } }))
    expect(lu).toHaveBeenCalledOnce()
  })

  it('un fil rempli pendant la lecture garde sa version', async () => {
    const recent = [{ role: 'user', content: 'neuf' }] as Msg[]
    const ctx = contexte()
    poserPont({
      conversation: async () => {
        ctx.liveMessagesRef.current.set('conv-2', recent)
        return { messages: enAttente() }
      }
    })
    await demarrer(ctx)
    expect(ctx.liveMessagesRef.current.get('conv-2')).toBe(recent)
    expect(surveilles(ctx)).toEqual([])
  })

  it('un fil illisible n’est pas repris, un fil absent est tenu pour vide', async () => {
    poserPont({ conversation: () => Promise.reject(new Error('disque')) })
    const illisible = contexte()
    await demarrer(illisible)
    expect(illisible.liveMessagesRef.current.has('conv-2')).toBe(false)
    pont(null)
    const absent = contexte()
    await demarrer(absent)
    expect(absent.liveMessagesRef.current.get('conv-2')).toEqual([])
    expect([...surveilles(illisible), ...surveilles(absent)]).toEqual([])
  })

  it.each([
    ['affiché entre-temps', {}, { activeId: 'conv-2' }],
    ['désarmé entre-temps', {}, { autoArmePour: () => false }],
    ['déjà occupé', { busyConversationsRef: { current: new Set(['conv-2']) } }, {}]
  ])('un fil %s n’est pas surveillé', async (_cas, over, rendu) => {
    pont()
    const ctx = contexte(over)
    const lire = window.api.conversation
    window.api.conversation = (async (id: string) => {
      Object.assign(ctx.dernierRendu.current, rendu)
      return lire(id)
    }) as never
    await demarrer(ctx)
    expect(surveilles(ctx)).toEqual([])
  })

  it('déjà surveillé, il garde sa surveillance', async () => {
    pont()
    const minuteur = { minuteur: 3 }
    const ctx = contexte({ autoProgrammeesRef: { current: new Map([['conv-2', minuteur]]) } })
    await demarrer(ctx)
    expect(ctx.autoProgrammeesRef.current.get('conv-2')).toBe(minuteur)
  })

  it('attend que la liste des fils soit chargée, puis ne reprend qu’une fois', async () => {
    const lu = pont()
    const repriseEnAttente = vi.fn(async () => null)
    Object.assign(window.api, { repriseEnAttente })
    let ctx = contexte({ convs: [] })
    const { redessiner, demonter } = monterCrochet(() => useReprisesDuRedemarrage(ctx))
    await suites()
    expect(lu).not.toHaveBeenCalled()
    expect(repriseEnAttente).not.toHaveBeenCalled()
    for (let i = 0; i < 2; i++) {
      ctx = contexte()
      redessiner()
      await suites()
    }
    expect(lu).toHaveBeenCalledOnce()
    expect(repriseEnAttente).toHaveBeenCalledOnce()
    demonter()
  })
})

describe('la consigne laissée par un redémarrage', () => {
  function pont(actif: unknown, conversationId = 'conv-2'): void {
    const demandes = [{ conversationId, consigne: 'Vérifie le menu' }]
    poserPont({
      conversation: async () => null,
      repriseEnAttente: async () => demandes.shift() ?? null,
      pilotChatActive: async () => {
        if (actif instanceof Error) throw actif
        return actif
      }
    })
  }

  it.each([
    [true, 'auto'],
    [false, 'simple']
  ])('part dans son fil libre ; ∞ armé=%s la marque « %s »', async (arme, redemarrage) => {
    pont({ active: false })
    const ctx = contexte({ autoArmePour: () => arme })
    await demarrer(ctx)
    expect(ctx.loadConv).toHaveBeenCalledWith({ id: 'conv-2' })
    expect(ctx.dernierRendu.current.send).toHaveBeenCalledExactlyOnceWith('Vérifie le menu', {
      targetConversationId: 'conv-2',
      automatique: true,
      redemarrage,
      keepComposerDraft: true
    })
    expect(ctx.autoRepriseApresRedemarrageRef.current).toBe(true)
    expect(ctx.enqueueMessage).not.toHaveBeenCalled()
  })

  it('un état du tour illisible ne la retient pas', async () => {
    pont(new Error('muet'))
    const ctx = contexte()
    await demarrer(ctx)
    expect(ctx.dernierRendu.current.send).toHaveBeenCalledOnce()
  })

  it('attend en file, à la vue de tous, tant que le tour repris tourne', async () => {
    pont({ active: true })
    const ctx = contexte()
    await demarrer(ctx)
    expect(ctx.dernierRendu.current.send).not.toHaveBeenCalled()
    expect(ctx.setConversationBusy).toHaveBeenCalledWith('conv-2', true)
    expect(ctx.enqueueMessage).toHaveBeenCalledWith(
      'conv-2',
      'Vérifie le menu',
      undefined,
      undefined,
      { redemarrage: 'auto' }
    )
    expect(ctx.setDirectiveReceipt).toHaveBeenCalledWith(
      'conv-2',
      { id: 7, text: 'Vérifie le menu' },
      'attente'
    )
    expect(ctx.nextQueueEntryIdRef.current).toBe(8)
    expect(ctx.autoRepriseApresRedemarrageRef.current).toBe(false)
  })

  it('un fil déjà vu occupé suffit : il n’est pas remarqué occupé', async () => {
    pont({ active: false })
    const ctx = contexte({ busyConversationsRef: { current: new Set(['conv-2']) } })
    await demarrer(ctx)
    expect(ctx.enqueueMessage).toHaveBeenCalledOnce()
    expect(ctx.setConversationBusy).not.toHaveBeenCalled()
  })

  it('un fil disparu ne reçoit rien', async () => {
    pont({ active: false }, 'conv-disparu')
    const ctx = contexte()
    await demarrer(ctx)
    expect(ctx.loadConv).not.toHaveBeenCalled()
    expect(ctx.dernierRendu.current.send).not.toHaveBeenCalled()
  })
})

describe('la reprise reste-t-elle permise en sortie de file ?', () => {
  const CONSIGNE = 'Vérifie le menu'
  const permise = (over: Partial<Ctx> = {}, rendu = {}): { oui: boolean; ctx: Ctx } => {
    const ctx = contexte(
      { liveMessagesRef: { current: new Map([['conv-2', enAttente()]]) }, ...over },
      rendu
    )
    return { oui: reprisePermise(ctx, 'conv-2', CONSIGNE), ctx }
  }

  it('oui pour un fil armé, même si un brouillon attend dans un AUTRE fil', () => {
    expect(permise().oui).toBe(true)
    expect(permise({}, { brouillonPresent: true }).oui).toBe(true)
  })

  it('non si ∞ est éteint, ou si l’utilisateur écrit dans ce fil', () => {
    expect(permise({}, { autoArmePour: () => false }).oui).toBe(false)
    expect(permise({}, { activeId: 'conv-2', brouillonPresent: true }).oui).toBe(false)
  })

  it('le quota atteint l’arrête et éteint ∞ pour ce fil', () => {
    const { oui, ctx } = permise({
      gardeChaine: () => ({ quotaHebdoPct: 100, toursAutoDAffilee: 0 }) as never
    })
    expect(oui).toBe(false)
    expect(ctx.desarmerAuto).toHaveBeenCalledWith('conv-2')
  })

  it('un fil sans message en mémoire ne fait rien échouer', () => {
    expect(() => permise({ liveMessagesRef: { current: new Map() } })).not.toThrow()
  })
})
