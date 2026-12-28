import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CALME_AVANT_MENAGE_MS } from '../conversations/menage-des-copies-de-fil'
import { demarrerLeMenageDuChat } from './chat-menage'

/** LE MÉNAGE DES COPIES, minuteries jouées. Ce qu'une passe garde ou retire : `menage-des-copies-de-fil.test.ts`. */
type Passe = Record<string, unknown> & {
  depot: string
  tourEnCours: (id: string) => boolean
  decrocher: (id: string) => void
  preparerReprise: (fil: string, copie: string) => Promise<unknown>
}
const BILAN = { supprimees: [], gardees: [], echecs: [] }
const d = vi.hoisted(() => ({
  passes: [] as unknown[],
  avant: [] as unknown[],
  depots: ['depot-a', 'depot-b'],
  autowin: true,
  controle: undefined as unknown
}))
vi.mock('electron', () => ({ app: { getAppPath: () => '', getPath: () => '', on: vi.fn() } }))
vi.mock('../gel/gel-main', () => ({ pendantOperation: (_: string, f: () => unknown) => f() }))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: () => 'donnees'
}))
vi.mock('../conversations/menage-des-copies-de-fil', async (importer) => ({
  ...(await importer<typeof import('../conversations/menage-des-copies-de-fil')>()),
  menageDesCopiesDeTaches: async (entree: unknown) => {
    d.passes.push(entree)
    return BILAN
  },
  menageDesCopiesDeFil: async (entree: unknown) => {
    d.avant.push(entree)
    return BILAN
  }
}))
vi.mock('../git/git-apres-fil', async (importer) => ({
  ...(await importer<typeof import('../git/git-apres-fil')>()),
  depotsDesCopiesDeFil: () => d.depots,
  estDepotAutowin: () => d.autowin,
  autorisationDuFil: () => ({})
}))
vi.mock('../runs/run-autoclose', async (importer) => ({
  ...(await importer<typeof import('../runs/run-autoclose')>()),
  defaultGitRunner: async () => async () => ''
}))
vi.mock('../chat/chat-turn-publication', async (importer) => ({
  ...(await importer<typeof import('../chat/chat-turn-publication')>()),
  controleDeLaFusion: (entree: unknown) => {
    d.controle = entree
    return { controler: async () => undefined }
  }
}))

function monter() {
  const revenirDeLaCopie = vi.fn()
  const verifierAvantPublication = vi.fn()
  const { planifierLeMenageDesCopies } = demarrerLeMenageDuChat(
    {
      appDataRoot: 'racine',
      broadcast: vi.fn(),
      bus: { verifierAvantPublication },
      activeChatTurns: { isInFlight: (id: string) => id === 'conv-occupe' },
      publicationsEnVol: { debut: vi.fn(), enCours: vi.fn() },
      os: {
        executionWorkspace: 'depot-a',
        conversations: { listResumes: () => [], get: () => undefined, revenirDeLaCopie }
      }
    } as never,
    {
      dossierDesRetours: () => 'retours',
      dossierDesCopiesDeFil: () => 'copies-d-avant',
      reparationDuRefus: {},
      suiviDesPlans: {}
    }
  )
  return { planifierLeMenageDesCopies, revenirDeLaCopie, verifierAvantPublication }
}
const passes = (): Passe[] => d.passes as Passe[]
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers()
  d.passes = []
  d.avant = []
  d.autowin = true
})
afterEach(() => vi.useRealTimers())

describe('le ménage des copies', () => {
  it('reprend les envois coupés à une minute, range à cinq, puis toutes les heures', async () => {
    monter()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(passes().map((p) => [p.depot, p.reprisesSeules])).toEqual([
      ['depot-a', true],
      ['depot-b', true]
    ])
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    expect(passes().slice(2)).toMatchObject([
      { depot: 'depot-a', reprisesSeules: false },
      { depot: 'depot-b', reprisesSeules: false }
    ])
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    expect(passes()).toHaveLength(6)
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(passes()).toHaveLength(8)
  })

  it('voit les tours en cours, et ramène chez lui le fil dont la copie part', async () => {
    const { revenirDeLaCopie } = monter()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    const passe = passes().at(-1)!
    expect([passe.tourEnCours('conv-occupe'), passe.tourEnCours('conv-libre')]).toEqual([
      true,
      false
    ])
    passe.decrocher('conv-libre')
    expect(revenirDeLaCopie).toHaveBeenCalledExactlyOnceWith('conv-libre')
  })

  it('les copies d’avant gardent leur passe, sur le seul dépôt d’Autowin', async () => {
    monter()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(d.avant).toEqual([
      expect.objectContaining({
        depot: 'depot-a',
        dossierDesRetours: 'retours',
        dossierDesCopiesDeFil: 'copies-d-avant'
      })
    ])
    d.avant = []
    d.autowin = false
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(d.avant).toEqual([])
  })

  it('un travail repris est contrôlé au nom de son fil', async () => {
    const { verifierAvantPublication } = monter()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    await passes().at(-1)!.preparerReprise('conv-7', 'la-copie')
    const controle = d.controle as {
      journalDesPassages: string
      verifierAvantPublication: (repo: string, fichiers: string[]) => unknown
    }
    controle.verifierAvantPublication('depot', ['a.ts'])
    expect(verifierAvantPublication).toHaveBeenCalledExactlyOnceWith('depot', ['a.ts'], ['conv-7'])
    expect(controle.journalDesPassages).toBe(join('donnees', 'passages-de-controle.jsonl'))
  })
})

describe('le ménage après la fin d’un tour', () => {
  it('passe une seule fois, après le calme qui suit le DERNIER tour', async () => {
    const { planifierLeMenageDesCopies } = monter()
    await vi.advanceTimersByTimeAsync(6 * MINUTE)
    // Hors du balayage horaire : seules comptent les passes de la minuterie de fin de tour.
    vi.clearAllTimers()
    d.passes = []
    planifierLeMenageDesCopies()
    await vi.advanceTimersByTimeAsync(CALME_AVANT_MENAGE_MS - 1)
    planifierLeMenageDesCopies()
    await vi.advanceTimersByTimeAsync(CALME_AVANT_MENAGE_MS - 1)
    expect(passes()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(passes()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3 * CALME_AVANT_MENAGE_MS)
    expect(passes()).toHaveLength(2)
  })
})
