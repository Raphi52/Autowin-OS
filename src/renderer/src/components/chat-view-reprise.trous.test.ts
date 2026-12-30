// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRepriseDesTours, type RepriseDesToursCtx } from './chat-view-reprise'
import { hydrateStoredAssistant, type HydratedAssistantMessage } from './chat-view-model'
import type { Msg, RunEntry } from './chat-view-types'
import type { OpenRunState } from './WorkflowsPanel'
import type { RepriseDemandee } from './PastilleReprise'
import { etat, fauxCtx } from './chat-view-ctx.test-helpers'

type Reprise = ReturnType<typeof useRepriseDesTours>
const pont = (api: Record<string, unknown>): void => {
  ;(window as unknown as { api: unknown }).api = api
}
let racine: Root | undefined
let rendu: Reprise

const monter = (valeurs: Partial<RepriseDesToursCtx> = {}): RepriseDesToursCtx => {
  const ctx = fauxCtx<RepriseDesToursCtx>({
    activeRef: { current: 'a' },
    busyConversations: new Set(),
    busyConversationsRef: { current: new Set() },
    convs: [],
    liveMessagesRef: { current: new Map() },
    sendLocksRef: { current: new Set() },
    openTrace: null,
    tourEncoreVivant: vi.fn(async () => false),
    ...valeurs
  })
  const Hote = (): null => {
    rendu = useRepriseDesTours(ctx)
    return null
  }
  racine = createRoot(document.createElement('div'))
  act(() => racine?.render(createElement(Hote)))
  return ctx
}

/** Le dernier message du fil, tel que `patchLast` le change au fil du tour. */
const dernier = (): {
  message: HydratedAssistantMessage
  patchLast: RepriseDesToursCtx['patchLast']
} => {
  const message = hydrateStoredAssistant({ content: '', parts: [], status: 'streaming' })
  return { message, patchLast: (_id, fn) => fn(message) }
}

beforeAll(() => {
  ;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    queueMicrotask(() => fn(0))
    return 1
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  act(() => racine?.unmount())
  racine = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('continuer un fil coupé', () => {
  it('ajoute une réponse vide au fil ouvert, le marque occupé, puis le libère', async () => {
    const resumePilotChat = vi.fn(async () => ({ ok: true }))
    pont({ resumePilotChat })
    const avant = { role: 'user', content: 'salut' } as unknown as Msg
    const { message, patchLast } = dernier()
    const ctx = monter({ liveMessagesRef: { current: new Map([['a', [avant]]]) }, patchLast })
    await act(() => rendu.resumePilotTurn())
    expect(resumePilotChat).toHaveBeenCalledWith('a')
    const suite = ctx.liveMessagesRef.current.get('a')
    expect(suite).toHaveLength(2)
    expect(suite?.[0]).toBe(avant)
    expect(ctx.publierFil).toHaveBeenCalledWith('a', suite)
    expect(ctx.followTailRef.current).toBe(true)
    expect(vi.mocked(ctx.setConversationBusy).mock.calls).toEqual([
      ['a', true],
      ['a', false]
    ])
    expect(ctx.sendLocksRef.current.size).toBe(0)
    expect(message).toMatchObject({ status: 'interrupted', done: true })
  })

  it('verrouille le fil pendant la reprise : un second clic ne double rien', async () => {
    let finir = (_: unknown): void => undefined
    const resumePilotChat = vi.fn(() => new Promise((ok) => (finir = ok)))
    pont({ resumePilotChat })
    monter()
    await act(async () => {
      const premier = rendu.resumePilotTurn('b')
      await rendu.resumePilotTurn('b')
      finir({ ok: true })
      await premier
    })
    expect(resumePilotChat).toHaveBeenCalledOnce()
  })

  it.each([
    ['sans fil', { activeRef: { current: null } }],
    ['fil déjà occupé', { busyConversationsRef: { current: new Set(['a']) } }]
  ] as [string, Partial<RepriseDesToursCtx>][])('%s : ne demande rien', async (_nom, valeurs) => {
    const resumePilotChat = vi.fn()
    pont({ resumePilotChat })
    monter(valeurs)
    await act(() => rendu.resumePilotTurn())
    expect(resumePilotChat).not.toHaveBeenCalled()
  })

  it('un tour encore vivant garde le fil occupé et sa réponse ouverte', async () => {
    pont({ resumePilotChat: vi.fn(async () => ({ ok: true })) })
    const { message, patchLast } = dernier()
    const ctx = monter({ patchLast, tourEncoreVivant: vi.fn(async () => true) })
    await act(() => rendu.resumePilotTurn())
    expect(ctx.setConversationBusy).not.toHaveBeenCalledWith('a', false)
    expect(message.status).toBe('streaming')
  })

  it.each([
    [{ ok: false, error: 'plus de place' }, 'plus de place'],
    [{ ok: false }, 'erreur']
  ])('un refus %j s’affiche dans la réponse', async (resultat, dit) => {
    pont({ resumePilotChat: vi.fn(async () => resultat) })
    const { message, patchLast } = dernier()
    monter({ patchLast })
    await act(() => rendu.resumePilotTurn())
    expect(message).toMatchObject({ status: 'failed', done: true })
    expect(message.parts).toEqual([{ kind: 'error', cause: 'turn', message: dit }])
  })

  it('un arrêt demandé n’est pas une erreur', async () => {
    pont({ resumePilotChat: vi.fn(async () => ({ ok: true, cancelled: true })) })
    const { message, patchLast } = dernier()
    monter({ patchLast })
    await act(() => rendu.resumePilotTurn())
    expect(message).toMatchObject({ status: 'cancelled', done: true, parts: [] })
  })

  it.each([
    [new Error('app coupée'), 'app coupée'],
    ['brut', 'brut']
  ])('une panne (%s) s’affiche et rend le fil', async (panne, dit) => {
    pont({ resumePilotChat: vi.fn().mockRejectedValue(panne) })
    const { message, patchLast } = dernier()
    const ctx = monter({ patchLast })
    await act(() => rendu.resumePilotTurn())
    expect(message).toMatchObject({ status: 'failed', done: true })
    expect(message.parts).toEqual([{ kind: 'error', cause: 'send', message: dit }])
    expect(ctx.setConversationBusy).toHaveBeenLastCalledWith('a', false)
  })
})

describe('reprendre les fils coupés', () => {
  const lot = (ids: string[], bloques: string[] = [], effort = {}): RepriseDemandee =>
    ({
      ids,
      surUnAutreModele: bloques.length
        ? [
            {
              ids: bloques,
              option: { provider: 'claude', model: 'opus', label: 'Opus', ...effort }
            }
          ]
        : []
    }) as unknown as RepriseDemandee

  it.each([
    [['x'], /\b1\b/],
    [['x', 'y'], /\b2\b/]
  ])('%j : chacun repart, le compte est dit puis s’efface à 10 s', async (ids, compte) => {
    vi.useFakeTimers()
    const resumePilotChat = vi.fn(async () => ({ ok: true }))
    pont({ resumePilotChat })
    monter()
    await act(() => rendu.reprendreLesFilsCoupes(lot(ids)))
    expect(resumePilotChat.mock.calls).toEqual(ids.map((id) => [id]))
    expect(rendu.repriseQuotaNotice).toMatch(compte)
    act(() => vi.advanceTimersByTime(9_999))
    expect(rendu.repriseQuotaNotice).not.toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(rendu.repriseQuotaNotice).toBeNull()
  })

  it('une reprise et deux reprises ne se disent pas pareil ; aucune ne dit rien', async () => {
    pont({ resumePilotChat: vi.fn(async () => ({ ok: true })) })
    monter()
    await act(() => rendu.reprendreLesFilsCoupes(lot([])))
    expect(rendu.repriseQuotaNotice).toBeNull()
    await act(() => rendu.reprendreLesFilsCoupes(lot(['x'])))
    const une = rendu.repriseQuotaNotice
    await act(() => rendu.reprendreLesFilsCoupes(lot(['x', 'y'])))
    expect(rendu.repriseQuotaNotice?.replace('2', '1')).not.toBe(une)
  })

  it('un fil bloqué par son modèle change de modèle, puis repart', async () => {
    const appels: string[] = []
    const conversationSetModel = vi.fn(async (id: string) => appels.push(`modèle ${id}`) > 0)
    pont({
      conversationSetModel,
      resumePilotChat: vi.fn(async (id: string) => {
        appels.push(`reprise ${id}`)
        return { ok: true }
      })
    })
    monter()
    await act(() =>
      rendu.reprendreLesFilsCoupes(lot([], ['m'], { defaultReasoningEffort: 'medium' }))
    )
    expect(conversationSetModel).toHaveBeenCalledWith('m', 'claude', 'opus', 'medium')
    expect(appels).toEqual(['modèle m', 'reprise m'])
    await act(() =>
      rendu.reprendreLesFilsCoupes(
        lot([], ['m'], { reasoningEffort: 'high', defaultReasoningEffort: 'medium' })
      )
    )
    expect(conversationSetModel).toHaveBeenLastCalledWith('m', 'claude', 'opus', 'high')
  })

  it('un choix refusé ou en panne ne repart pas, et le refus est dit avec son compte', async () => {
    const resumePilotChat = vi.fn(async () => ({ ok: true }))
    pont({
      resumePilotChat,
      conversationSetModel: vi.fn(async (id: string) => {
        if (id === 'panne') throw new Error('disque')
        return id === 'bon'
      })
    })
    monter()
    await act(() => rendu.reprendreLesFilsCoupes(lot([], ['bon', 'non', 'panne'])))
    expect(resumePilotChat.mock.calls).toEqual([['bon']])
    expect(rendu.repriseQuotaNotice).toMatch(/1.*2|2.*1/)
    expect(rendu.repriseQuotaNotice).toContain('Opus')
  })

  it('une reprise acceptée partout ne parle d’aucun refus', async () => {
    pont({
      resumePilotChat: vi.fn(async () => ({ ok: true })),
      conversationSetModel: vi.fn(async () => true)
    })
    monter()
    await act(() => rendu.reprendreLesFilsCoupes(lot([], ['bon'])))
    expect(rendu.repriseQuotaNotice).not.toContain('Opus')
  })

  it('un fil dont la reprise casse n’emporte pas les autres, et laisse une trace', async () => {
    const resumePilotChat = vi.fn(async () => ({ ok: true }))
    pont({ resumePilotChat })
    monter({
      tourEncoreVivant: vi.fn(async (id: string) => {
        if (id === 'x') throw new Error('liaison perdue')
        return false
      })
    })
    await act(() => rendu.reprendreLesFilsCoupes(lot(['x', 'y'])))
    expect(resumePilotChat).toHaveBeenCalledTimes(2)
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('reprise-quota'),
      expect.any(Error)
    )
  })
})

describe('ouvrir un run', () => {
  const run = { path: 'C:/r/RUN.md', mtime: 5 } as RunEntry
  const etapes = [{ phase: 'build' }] as never
  const lecteur = (fichiers: Record<string, string>) => async (path: string) => {
    if (!(path in fichiers)) throw new Error('absent')
    return { path, content: fichiers[path] }
  }

  it('montre l’attente, puis le fil, le contenu et la sortie entière', async () => {
    pont({
      runTrace: vi.fn(async () => etapes),
      readNodeFile: lecteur({ 'C:/r/RUN.md': '# Run', 'C:/r/livrable.md': 'sortie' })
    })
    const ctx = monter()
    await act(() => rendu.viewRun(run))
    expect(vi.mocked(ctx.setOpenRun).mock.calls).toEqual([
      [{ path: run.path, content: '', pending: true }],
      [{ path: run.path, content: '# Run', mtime: 5, livrable: 'sortie' }]
    ])
    expect(ctx.setRunDetailTab).toHaveBeenCalledWith('trace')
    expect(ctx.setOpenTrace).toHaveBeenCalledWith(etapes)
  })

  it.each([[[]], [null]])('un fil d’étapes %j compte pour absent', async (trace) => {
    pont({ runTrace: vi.fn(async () => trace), readNodeFile: lecteur({ 'C:/r/RUN.md': 'x' }) })
    const ctx = monter()
    await act(() => rendu.viewRun(run))
    expect(ctx.setOpenTrace).toHaveBeenCalledWith(null)
  })

  it('des lectures en panne effacent l’ancien fil et disent l’erreur', async () => {
    pont({ runTrace: vi.fn().mockRejectedValue(new Error('verrou')), readNodeFile: lecteur({}) })
    const ctx = monter()
    await act(() => rendu.viewRun(run))
    expect(ctx.setOpenTrace).toHaveBeenCalledWith(null)
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('run-trace'),
      expect.any(Error)
    )
    expect(ctx.setOpenRun).toHaveBeenLastCalledWith({
      path: run.path,
      content: '',
      error: 'Error: absent',
      mtime: 5
    })
  })

  it('la relecture remplace le contenu et garde le RUN.md sous les yeux quand un fil apparaît', async () => {
    pont({
      runTrace: vi.fn(async () => etapes),
      readNodeFile: lecteur({ 'C:/r/RUN.md': 'neuf', 'C:/r/livrable.md': 'fin' })
    })
    const ouvert = etat<OpenRunState | null>({ path: run.path, content: 'vieux', mtime: 1 })
    const ctx = monter({ setOpenRun: ouvert.poser, openRunPathRef: { current: run.path } })
    await act(() => rendu.relireRunOuvert(run))
    expect(ouvert.valeur).toEqual({ path: run.path, content: 'neuf', mtime: 5, livrable: 'fin' })
    expect(ctx.setOpenTrace).toHaveBeenCalledWith(etapes)
    expect(ctx.setRunDetailTab).toHaveBeenCalledWith('runmd')
  })

  it('fil déjà affiché : l’onglet ne bouge pas ; run replié entre-temps : rien ne change', async () => {
    pont({ runTrace: vi.fn(async () => etapes), readNodeFile: lecteur({ 'C:/r/RUN.md': 'n' }) })
    const affiche = monter({ openTrace: etapes, openRunPathRef: { current: run.path } })
    await act(() => rendu.relireRunOuvert(run))
    expect(affiche.setOpenRun).toHaveBeenCalledOnce()
    expect(affiche.setRunDetailTab).not.toHaveBeenCalled()
    act(() => racine?.unmount())
    const replie = monter({ openRunPathRef: { current: null } })
    await act(() => rendu.relireRunOuvert(run))
    expect(replie.setOpenTrace).not.toHaveBeenCalled()
    expect(replie.setOpenRun).not.toHaveBeenCalled()
  })
})
