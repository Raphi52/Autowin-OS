import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { reprendreLesAppelsDuChat } from './chat-reprise-des-appels'

/** Ce que la reprise d’un appel ANNONCE quand elle ne peut pas aller au bout, et quels appels elle prend. */
const d = vi.hoisted(() => ({
  sortie: undefined as unknown as Record<string, unknown> | Error,
  recu: undefined as unknown,
  journal: [] as unknown[],
  inventaire: [] as unknown[] | Error,
  ecrits: [] as Array<Record<string, unknown>>,
  coupeParQuota: undefined as undefined | ((...a: unknown[]) => unknown)
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { on: vi.fn() } }))
vi.mock('../runs/turn-journal', async (importer) => ({
  ...(await importer<typeof import('../runs/turn-journal')>()),
  appendTurnEvent: (_r: string, _c: string, _t: string, e: Record<string, unknown>) =>
    void d.ecrits.push(e),
  readTurnJournal: () => d.journal
}))
vi.mock('../runs/chat-provider-recovery', async (importer) => ({
  ...(await importer<typeof import('../runs/chat-provider-recovery')>()),
  waitForRecoverableChatProviderExit: async () => {
    if (d.sortie instanceof Error) throw d.sortie
    return d.sortie
  },
  recoverCompletedChatProviderCall: () => d.recu,
  recollerLaRelance: (_a: unknown, _e: unknown, recu: unknown) => recu,
  tourCoupeParLeQuota: (...a: unknown[]) => d.coupeParQuota?.(...a),
  listRecoverableChatProviderCallsAsync: async () => {
    if (d.inventaire instanceof Error) throw d.inventaire
    return d.inventaire
  }
}))
vi.mock('../runs/relais-appel-repris', () => ({
  relayerAppelChatRepris: () => ({ arreter: async () => {} })
}))
vi.mock('../runs/arret-du-relais', () => ({ arreterLeRelaisDuJournal: async () => [] }))
vi.mock('../chat/outils-directs-repris', () => ({
  rouvrirOutilsDirects: async () => {
    throw new Error('port pris')
  }
}))
vi.mock('../copies/copie-a-la-demande-app', () => ({
  reprendreCopieALaDemande: () => async () => () => {}
}))
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  Object.assign(d, {
    sortie: { kind: 'exited', exitCode: 0 },
    recu: { text: 'fini' },
    journal: [],
    inventaire: [],
    ecrits: [],
    coupeParQuota: undefined
  })
})

const appel = (n: number, updatedAt = 0): never =>
  ({
    conversationId: `fil-${n}`,
    turnId: `tour-${n}`,
    journalPath: 'journal',
    updatedAt,
    streamId: 's',
    iteration: 0,
    attempt: 0
  }) as never
const reponse = { role: 'assistant', turnId: 'tour-1', content: '' }

async function reprendre(
  messages: unknown[] | undefined,
  { appels = [appel(1)], fin = 1, occupe }: { appels?: never[]; fin?: number; occupe?: string } = {}
) {
  const activeChatTurns = new ActiveChatTurns()
  const pris: string[] = []
  const annonces: unknown[] = []
  const evenements: unknown[] = []
  const rejouer = vi.fn(async () => ({ ok: true }) as never)
  if (occupe)
    activeChatTurns.setRecovered(occupe, new AbortController(), new Promise(() => undefined))
  await reprendreLesAppelsDuChat(
    {
      activeChatTurns,
      appelsChatReconnusAuChargement: new Map(
        appels.map((a: { turnId: string }) => [a.turnId, a] as const)
      ),
      broadcast: vi.fn(),
      bus: {},
      debutInventaireAppelsChat: 100,
      drainPendingDirectives: () => [],
      os: {
        conversations: {
          get: () => messages && { messages },
          applyTurnEvent: (_c: string, _t: string, e: unknown) => void evenements.push(e)
        },
        waitUntilReady: async () => {}
      },
      turnJournalRoot: 'journaux'
    } as never,
    {
      suiviDesPlans: { coordinateur: { agentRepris: (fil: string) => void pris.push(fil) } },
      tourCompteDesReception: rejouer,
      ouvrirLaCopieEnPleinTour: vi.fn(),
      observateurDesPlans: (_fil: string, issue: unknown) => void annonces.push(issue)
    } as never
  )
  await vi.waitFor(() => expect(annonces).toHaveLength(fin))
  return { annonces, evenements, pris, rejouer }
}

describe('reprendreLesAppelsDuChat : la fin dite au fil et au plan', () => {
  it.each([
    [3, 'Appel provider détaché terminé avec le code 3'],
    [undefined, 'Appel provider détaché terminé avec le code inconnu']
  ])('code de sortie %s : le tour échoue en le disant', async (exitCode, error) => {
    d.sortie = { kind: 'exited', exitCode }
    const r = await reprendre([{ role: 'user', content: 'fais' }, reponse])
    expect(r.evenements).toEqual([{ kind: 'failed', error }])
    expect(d.ecrits).toMatchObject([{ kind: 'failed', error }])
    expect(r.annonces).toMatchObject([{ ok: false, erreur: error, repris: true }])
    expect(r.rejouer).not.toHaveBeenCalled()
  })

  it('sortie réussie mais illisible : échec, pas de rejeu', async () => {
    d.recu = undefined
    const r = await reprendre([{ role: 'user', content: 'fais' }, reponse])
    expect(r.annonces).toMatchObject([
      {
        ok: false,
        erreur: 'Sortie provider certifiée mais résultat terminal illisible ou incomplet'
      }
    ])
  })

  it('le rejeu reçoit les messages d’avant la réponse ; en première position, il n’a rien à rejouer', async () => {
    const r = await reprendre([
      { role: 'user', content: 'fais' },
      reponse,
      { role: 'user', content: 'en plus', orientation: true }
    ])
    expect(r.rejouer).toHaveBeenCalledOnce()
    expect((r.rejouer.mock.calls as unknown[][])[0].slice(1, 3)).toEqual([
      [{ role: 'user', content: 'fais' }],
      'fil-1'
    ])
    expect(r.annonces).toMatchObject([{ repris: true }])
    for (const messages of [[reponse], [{ role: 'user', content: 'x' }], undefined]) {
      const sans = await reprendre(messages)
      expect(sans.rejouer).not.toHaveBeenCalled()
      expect(sans.annonces).toMatchObject([
        { ok: false, erreur: 'conversation ou tour d’origine introuvable' }
      ])
    }
  })

  it('seules les consignes écrites APRÈS la réponse suivent le tour coupé', async () => {
    d.sortie = { kind: 'exited', exitCode: 1 }
    const lues: unknown[] = []
    d.coupeParQuota = (_a, _e, consignes) => void lues.push(consignes)
    const consigne = (content: string): object => ({ role: 'user', content, orientation: true })
    await reprendre([consigne('avant'), reponse, consigne('après'), { role: 'user', content: 'x' }])
    await reprendre(undefined)
    expect(lues).toEqual([['après'], []])
  })

  it('une reprise qui casse rend le fil et dit pourquoi', async () => {
    d.sortie = new Error('disque absent')
    const r = await reprendre([{ role: 'user', content: 'fais' }, reponse])
    expect(r.annonces).toEqual([{ ok: false, erreur: 'disque absent', repris: true }])
  })

  it('arrêté : annulé ; abandonné : interrompu ; déjà clos : la fin du journal, sans rejeu', async () => {
    const messages = [{ role: 'user', content: 'fais' }, reponse]
    d.sortie = { kind: 'aborted' }
    expect((await reprendre(messages)).evenements).toEqual([{ kind: 'cancelled' }])
    d.sortie = { kind: 'stale' }
    expect((await reprendre(messages)).evenements).toEqual([{ kind: 'interrupted' }])
    d.sortie = { kind: 'exited', exitCode: 0 }
    d.journal = [{ kind: 'delta' }, { kind: 'failed', error: 'vu avant' }]
    const clos = await reprendre(messages)
    expect(clos.evenements).toEqual([])
    expect(clos.annonces).toMatchObject([{ ok: false, erreur: 'vu avant' }])
    expect(clos.rejouer).not.toHaveBeenCalled()
  })
})

describe('quels appels de l’inventaire sont repris', () => {
  it('ceux d’avant le démarrage, ni déjà pris, ni d’un fil occupé', async () => {
    d.sortie = { kind: 'stale' }
    d.inventaire = [appel(1), appel(2, 99), appel(3, 100), appel(4)]
    const r = await reprendre([], { fin: 2, occupe: 'fil-4' })
    expect(r.pris).toEqual(['fil-1', 'fil-2'])
  })

  it('inventaire illisible : les appels déjà connus sont repris quand même', async () => {
    d.sortie = { kind: 'stale' }
    d.inventaire = new Error('illisible')
    expect((await reprendre([])).pris).toEqual(['fil-1'])
  })
})
