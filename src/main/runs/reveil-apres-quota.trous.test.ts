import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MARGE_APRES_RETOUR_MS,
  creerReveilApresQuota,
  type RunSuspenduParQuota
} from './reveil-apres-quota'

/** Un départ automatique n'a aucun clic derrière lui : le journal est le seul endroit qui dit pourquoi. */
describe('creerReveilApresQuota : chaque départ automatique laisse sa raison au journal', () => {
  const DEPART = Date.parse('2026-10-22T08:00:00Z')
  const RETOUR = DEPART + 3_600_000

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DEPART)
  })
  afterEach(() => vi.useRealTimers())

  function monter(
    options: { relancer?: () => Promise<void>; cibleLibre?: () => Promise<boolean> } = {}
  ): { journal: string[]; reveil: ReturnType<typeof creerReveilApresQuota> } {
    const journal: string[] = []
    const etats: RunSuspenduParQuota[] = [
      { runId: 'run-a', quotaWall: { decidedAt: DEPART + 1, resumeAfter: RETOUR } }
    ]
    const reveil = creerReveilApresQuota({
      demarrageMs: DEPART,
      listerRunsReprenables: () => etats,
      publicationDejaProuvee: () => false,
      actionDeReprise: () => 'relancer',
      mettreEnFile: (tache) => tache(),
      relancer: options.relancer ?? (async () => undefined),
      ...(options.cibleLibre ? { cibleLibre: options.cibleLibre } : {}),
      journal: (ligne) => journal.push(ligne)
    })
    return { journal, reveil }
  }
  const alheure = (): Promise<unknown> =>
    vi.advanceTimersByTimeAsync(RETOUR + MARGE_APRES_RETOUR_MS - Date.now())

  it('à l’heure annoncée', async () => {
    const { journal, reveil } = monter()
    reveil.replanifier()
    await alheure()
    expect(journal).toEqual(["run-a -> reprise automatique : l'heure du quota est passée"])
    reveil.arreter()
  })

  it('avant l’heure, parce qu’un compte répond', async () => {
    const { journal, reveil } = monter({ cibleLibre: async () => true })
    vi.setSystemTime(DEPART + 1 + MARGE_APRES_RETOUR_MS)
    reveil.replanifier()
    await vi.advanceTimersByTimeAsync(0)
    expect(journal).toEqual(['run-a -> reprise automatique : un compte répond de nouveau'])
    reveil.arreter()
  })

  it('un départ qui échoue et des comptes illisibles le disent aussi', async () => {
    const { journal, reveil } = monter({
      relancer: async () => {
        throw new Error('refus du modèle')
      },
      cibleLibre: async () => {
        throw new Error('magasin illisible')
      }
    })
    vi.setSystemTime(DEPART + 1 + MARGE_APRES_RETOUR_MS)
    reveil.replanifier()
    await alheure()
    expect(journal).toContain(
      "comptes illisibles, l'heure annoncée fait foi : Error: magasin illisible"
    )
    expect(journal.slice(-2)).toEqual([
      "run-a -> reprise automatique : l'heure du quota est passée",
      'run-a -> reprise après quota en échec : Error: refus du modèle'
    ])
    reveil.arreter()
  })
})

/** Le démarrage relance lui-même les murs déjà échus à son heure : le réveil ne doit pas les doubler. */
describe('creerReveilApresQuota : partage avec le démarrage', () => {
  const DEPART = Date.parse('2026-10-22T08:00:00Z')
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DEPART)
  })
  afterEach(() => vi.useRealTimers())

  const departs = async (
    mur: NonNullable<RunSuspenduParQuota['quotaWall']>,
    compteLibre: boolean
  ): Promise<number> => {
    const relancer = vi.fn(async () => undefined)
    const reveil = creerReveilApresQuota<RunSuspenduParQuota>({
      demarrageMs: DEPART,
      listerRunsReprenables: () => [{ runId: 'run-a', quotaWall: mur }],
      publicationDejaProuvee: () => false,
      actionDeReprise: () => 'relancer',
      mettreEnFile: (tache) => tache(),
      relancer,
      ...(compteLibre ? { cibleLibre: async () => true } : {})
    })
    vi.setSystemTime(DEPART + 1)
    reveil.replanifier()
    await vi.advanceTimersByTimeAsync(3 * MARGE_APRES_RETOUR_MS)
    reveil.replanifier()
    await vi.advanceTimersByTimeAsync(0)
    reveil.arreter()
    return relancer.mock.calls.length
  }

  it('une heure de retour égale au démarrage lui appartient, une milliseconde après non', async () => {
    expect(await departs({ decidedAt: DEPART - 1, resumeAfter: DEPART }, false)).toBe(0)
    expect(await departs({ decidedAt: DEPART - 1, resumeAfter: DEPART + 1 }, false)).toBe(1)
  })

  it('un compte libre ne relance pas un mur échu ou posé au démarrage, seulement un plus récent', async () => {
    expect(await departs({ decidedAt: DEPART - 1, resumeAfter: DEPART }, true)).toBe(0)
    expect(await departs({ decidedAt: DEPART }, true)).toBe(0)
    expect(await departs({ decidedAt: DEPART + 1 }, true)).toBe(1)
  })
})

/** Replanifié à chaque limite rencontrée : un réveil oublié repartirait après l’arrêt de l’app. */
describe('creerReveilApresQuota : un seul réveil en attente à la fois', () => {
  const DEPART = Date.parse('2026-10-22T08:00:00Z')
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DEPART)
  })
  afterEach(() => vi.useRealTimers())

  it('replanifier remplace le réveil précédent, et l’arrêt n’en laisse aucun', async () => {
    const relancer = vi.fn(async () => undefined)
    const reveil = creerReveilApresQuota<RunSuspenduParQuota>({
      demarrageMs: DEPART,
      listerRunsReprenables: () => [
        { runId: 'run-a', quotaWall: { decidedAt: DEPART, resumeAfter: DEPART + 60_000 } }
      ],
      publicationDejaProuvee: () => false,
      actionDeReprise: () => 'relancer',
      mettreEnFile: (tache) => tache(),
      relancer
    })
    reveil.replanifier()
    reveil.replanifier()
    expect(vi.getTimerCount()).toBe(1)
    reveil.arreter()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000 + 3 * MARGE_APRES_RETOUR_MS)
    expect(relancer).not.toHaveBeenCalled()
  })
})
