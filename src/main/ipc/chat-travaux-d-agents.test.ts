import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { DepsGitApresFil } from '../git/git-apres-fil'
import type { DepsSansTour, publierSansTour } from '../git/git-apres-fil-sans-tour'
import type { CommitLocal, PlageDesCommitsLocaux } from '../runs/run-autoclose'
import { demarrerLaPublicationDesTravaux } from './chat-travaux-d-agents'

/**
 * PUBLIER LES FILS FINIS, branchement joué pour de vrai : la file et git sont faux, tout ce que
 * `demarrerLaPublicationDesTravaux` leur confie est appelé et son effet regardé. Le tri des commits et
 * la passe elle-même ont leurs tests (`git-apres-fil.test.ts`, `git-apres-fil-sans-tour.test.ts`).
 */
const d = vi.hoisted(() => ({
  files: [] as unknown[],
  ajouter: vi.fn(),
  ajouterTravaux: vi.fn(),
  tentes: new Set<string>(),
  interdits: new Set<string>(),
  plage: undefined as unknown,
  lectures: [] as string[],
  sansTour: vi.fn(),
  pousser: vi.fn(async (entree: unknown) => void entree),
  copies: [] as unknown[],
  rediger: vi.fn(async () => 'fix: a')
}))
vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false, on: vi.fn() } }))
vi.mock('../git/git-apres-fil', async (importer) => ({
  ...(await importer<typeof import('../git/git-apres-fil')>()),
  travauxTentesSurDisque: () => ({ lire: () => d.tentes, noter: vi.fn() }),
  autorisationDuFil: (_os: unknown, fil: string) =>
    d.interdits.has(fil) ? { refus: `${fil} : envoi interdit` } : {},
  lireAmont: async (_git: unknown, dossier: string) => void d.lectures.push(`amont ${dossier}`),
  commitsPublies: async (_git: unknown, dossier: string) => {
    d.lectures.push(`commits ${dossier}`)
    return []
  },
  FileGitApresFil: class {
    ajouter = d.ajouter
    ajouterTravaux = d.ajouterTravaux
    constructor(deps: unknown) {
      d.files.push(deps)
    }
  }
}))
vi.mock('../git/git-apres-fil-sans-tour', () => ({
  publierSansTour: d.sansTour,
  redacteurDeCommit: () => d.rediger
}))
vi.mock('../runs/run-autoclose', async (importer) => ({
  ...(await importer<typeof import('../runs/run-autoclose')>()),
  defaultGitRunner: async () => async () => '',
  plageDesCommitsLocaux: async (depot: string) => {
    d.lectures.push(`plage ${depot}`)
    return d.plage
  },
  publierLesCommitsLocaux: d.pousser
}))
vi.mock('../git/comparaison-a-la-base', () => ({
  ouvrirCopieDesCommitsLocaux: (depot: string, plage: unknown) => {
    d.copies.push([depot, plage])
    return 'copie des commits'
  }
}))
vi.mock('../verify/typage-avant-publication', async (importer) => ({
  ...(await importer<typeof import('../verify/typage-avant-publication')>()),
  typerCeQuiPart: async (entree: { repo: string; ouvrirCopie?: (depot: string) => unknown }) =>
    entree.ouvrirCopie?.(entree.repo)
}))
vi.mock('../chat/chat-turn-publication', async (importer) => ({
  ...(await importer<typeof import('../chat/chat-turn-publication')>()),
  verifierCeQuiPart: async (
    repo: string,
    _fichiers: unknown,
    _verifier: unknown,
    ouvrirCopie?: (depot: string) => unknown
  ) => ouvrirCopie?.(repo)
}))

const commit = (sujet: string): CommitLocal => ({ sha: 'a1', sujet, parents: 1 }) as CommitLocal
const PLAGE = {
  branche: 'main',
  fichiers: ['a.ts'],
  commits: [commit('fix: a (conv-1)')]
} as PlageDesCommitsLocaux

let depot = ''
beforeAll(() => {
  depot = mkdtempSync(join(tmpdir(), 'travaux-agents-'))
  mkdirSync(join(depot, '.git'))
})
afterAll(() => supprimerArbre(depot))

function monter(
  o: {
    auto?: boolean
    apresFil?: boolean
    workspace?: string
    lot?: string
    enPublication?: string
    supprimes?: string[]
  } = {}
) {
  let finDeRun: ((runId: string) => void) | undefined
  const runPrompt = vi.fn()
  const os = {
    autoCloseEnabled: () => o.auto ?? true,
    gitApresFilActif: () => o.apresFil ?? true,
    executionWorkspace: o.workspace ?? depot,
    conversations: {
      get: (fil: string) =>
        o.supprimes?.includes(fil)
          ? undefined
          : { messages: [], copieDuFil: { chemin: 'la-copie', depot: 'depot-de-la-copie' } },
      append: vi.fn()
    },
    lecteurDesFilsDeRun: () => (run: string) => (run === 'run-1' ? 'conv-1' : undefined),
    travauxNonPubliesAsync: async () => [{ agentId: 'run-1', fichiers: ['a.ts'] }],
    envoiRetenu: vi.fn((commits: unknown): string | undefined => void commits),
    onFinDeRun: (f: (runId: string) => void) => void (finDeRun = f)
  }
  const planDuFil = (fil: string): unknown =>
    fil === o.lot ? { role: 'enfant', plan: { chef: 'chef', statut: 'en-cours' } } : undefined
  const suiviGitApresFil: { file?: unknown } = {}
  demarrerLaPublicationDesTravaux(
    {
      os,
      activeChatTurns: { isInFlight: () => false, inFlightConversations: () => [], runPrompt },
      broadcast: vi.fn(),
      bus: { verifierAvantPublication: vi.fn() },
      dossierDuTour: () => 'la-copie',
      publicationsEnVol: { conversations: () => (o.enPublication ? [o.enPublication] : []) }
    } as never,
    {
      suiviGitApresFil,
      suiviDesPlans: { coordinateur: { planDuFil } },
      relanceurTachesDeFond: { reprendreAuDemarrage: async () => {} },
      reparationDuRefus: { envoyerTour: runPrompt }
    } as never
  )
  return {
    os,
    runPrompt,
    suiviGitApresFil,
    file: d.files.at(-1) as DepsGitApresFil,
    finirLeRun: (runId: string) => finDeRun!(runId)
  }
}

/** Laisse finir les lectures que le code lance sans les attendre. */
const suites = (): Promise<unknown> => vi.advanceTimersByTimeAsync(10)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  d.files = []
  d.lectures = []
  d.copies = []
  d.tentes = new Set()
  d.interdits = new Set()
  d.plage = undefined
})
afterEach(() => vi.useRealTimers())

describe('à la fin d’un run', () => {
  it('ses travaux restés dehors et son envoi raté partent dans la file de son fil', async () => {
    d.plage = PLAGE
    monter().finirLeRun('run-1')
    await suites()
    expect(d.ajouterTravaux).toHaveBeenCalledExactlyOnceWith(
      'conv-1',
      [expect.objectContaining({ agentId: 'run-1' })],
      'conv-1'
    )
    expect(d.ajouter).toHaveBeenCalledExactlyOnceWith('conv-1', [], 'conv-1', {
      commitsLocaux: true
    })
  })

  it('le travail d’un lot part dans la passe de son chef, avec son fil d’origine', async () => {
    d.plage = PLAGE
    monter({ lot: 'conv-1' }).finirLeRun('run-1')
    await suites()
    expect(d.ajouterTravaux.mock.calls[0]).toMatchObject(['chef', {}, 'conv-1'])
    expect(d.ajouter.mock.calls[0]).toEqual(['chef', [], 'conv-1', { commitsLocaux: true }])
  })

  it.each([
    ['un fil supprimé ne porte pas la passe : personne ne la lirait', undefined, 0],
    ['un lot supprimé la laisse à son chef, toujours là', 'conv-1', 1]
  ])('%s', async (_cas, lot, passes) => {
    d.plage = PLAGE
    monter({ lot, supprimes: ['conv-1'] }).finirLeRun('run-1')
    await suites()
    expect(d.ajouter).toHaveBeenCalledTimes(passes)
    expect(d.ajouterTravaux).toHaveBeenCalledTimes(passes)
  })

  it('au départ de la passe, la file relit les travaux encore hors de la branche', async () => {
    const { file } = monter()
    expect([...(await file.travauxEncoreDehors!())]).toEqual(['run-1'])
  })

  it('un travail déjà tenté ne revient pas', async () => {
    d.tentes = new Set(['run-1'])
    monter().finirLeRun('run-1')
    await suites()
    expect(d.ajouterTravaux).not.toHaveBeenCalled()
  })

  it.each([
    ['la publication automatique éteinte', { auto: false }, []],
    ['« publier les fils finis » éteint', { apresFil: false }, []],
    ['un fil où l’envoi est interdit', {}, ['conv-1']]
  ])('rien ne part avec %s', async (_cas, reglages, interdits) => {
    d.plage = PLAGE
    d.interdits = new Set(interdits)
    monter(reglages).finirLeRun('run-1')
    await suites()
    expect(d.ajouter).not.toHaveBeenCalled()
    expect(d.ajouterTravaux).not.toHaveBeenCalled()
    expect(d.lectures).toEqual([])
  })
})

describe('après un démarrage', () => {
  it('les commits restés sur main local reprennent la file, une minute plus tard', async () => {
    d.plage = PLAGE
    monter()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(d.ajouter).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(d.lectures).toContain(`plage ${depot}`)
    expect(d.ajouter).toHaveBeenCalledExactlyOnceWith('conv-1', [], 'conv-1', {
      commitsLocaux: true
    })
  })

  it.each([
    ['sans accord', { apresFil: false }],
    ['hors d’un dépôt git', { workspace: tmpdir() }]
  ])('%s, git n’est pas lu', async (_cas, reglages) => {
    d.plage = PLAGE
    monter(reglages)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(d.lectures).toEqual([])
    expect(d.ajouter).not.toHaveBeenCalled()
  })
})

describe('la passe', () => {
  /** Ce que la passe confie à la publication sans tour. */
  async function passer(o: Parameters<typeof monter>[0] = {}) {
    const app = monter(o)
    await app.file.publier('conv-1', {
      fichiers: ['a.ts'],
      fils: ['conv-1', 'conv-2'],
      travaux: [],
      commitsLocaux: true
    })
    const [deps, passe] = d.sansTour.mock.calls[0] as Parameters<typeof publierSansTour>
    return {
      ...app,
      deps,
      passe,
      locaux: deps.commitsLocaux as NonNullable<DepsSansTour['commitsLocaux']>
    }
  }

  it('une seule file pour tous les fils, et aucun tour ouvert dans le fil', async () => {
    const { deps, passe, runPrompt, suiviGitApresFil } = await passer()
    expect(d.files).toHaveLength(1)
    expect(suiviGitApresFil.file).toBeDefined()
    expect(passe).toMatchObject({ fil: 'conv-1', fichiers: ['a.ts'], commitsLocaux: true })
    await expect(deps.rediger({} as never)).resolves.toBe('fix: a')
    expect(d.rediger).toHaveBeenCalledExactlyOnceWith({}, 'conv-1')
    expect(runPrompt).not.toHaveBeenCalled()
  })

  it('attend la publication du tour de ce fil : sinon deux blocs git se contredisent', () => {
    const { file } = monter({ enPublication: 'conv-1' })
    expect([file.filOccupe('conv-1'), file.filOccupe('conv-2')]).toEqual([true, false])
  })

  it('lit et pousse la branche du dépôt, pas la copie à tête détachée du fil', async () => {
    const { locaux, file } = await passer()
    await locaux.lire()
    await file.lireAmont('conv-1')
    await file.commitsDepuis('conv-1', 'base', ['conv-1'])
    await locaux.pousser(PLAGE, vi.fn())
    expect(d.lectures).toEqual([
      'plage depot-de-la-copie',
      'amont depot-de-la-copie',
      'commits depot-de-la-copie'
    ])
    expect(d.pousser).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ repo: 'depot-de-la-copie', plage: PLAGE })
    )
  })

  it('type et teste les commits eux-mêmes, dans leur copie', async () => {
    const { locaux } = await passer()
    await expect(locaux.typer(PLAGE)).resolves.toBe('copie des commits')
    await expect(locaux.verifier(PLAGE)).resolves.toBe('copie des commits')
    expect(d.copies).toEqual([
      ['depot-de-la-copie', PLAGE],
      ['depot-de-la-copie', PLAGE]
    ])
  })

  it('classe chaque commit d’après SON fil : interdit, en plein plan, ou libre', async () => {
    const { locaux } = await passer({ lot: 'conv-3' })
    d.interdits = new Set(['conv-2'])
    expect(
      ['fix: a (conv-1)', 'fix: b (conv-2)', 'fix: c (conv-3)', 'agent run-1', 'sans fil'].map(
        (sujet) => locaux.classer(commit(sujet))
      )
    ).toEqual(['oui', 'non', 'plus-tard', 'oui', 'non'])
  })

  it('relit les interdictions au moment de pousser, puis les commits retenus', async () => {
    const { locaux, os } = await passer()
    await locaux.pousser(PLAGE, vi.fn())
    const { refusDePublication } = d.pousser.mock.calls[0]![0] as {
      refusDePublication: () => string | undefined
    }
    expect(refusDePublication()).toBeUndefined()
    os.envoiRetenu.mockReturnValueOnce('commit retenu')
    expect(refusDePublication()).toBe('commit retenu')
    expect(os.envoiRetenu).toHaveBeenLastCalledWith(PLAGE.commits)
    // Tombée pendant les contrôles, chez n'importe quel fil de la passe.
    d.interdits = new Set(['conv-2'])
    expect(refusDePublication()).toBe('conv-2 : envoi interdit')
  })
})
