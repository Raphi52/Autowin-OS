import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import { planDeReprise } from './run-worktree-recuperation'
import type { RunSuivi } from './run-worktree-suivi'
import type { FinalizeResult } from './worktree-manager'
import type { WorktreeRunRecord } from './worktree-run-state'

const BASE = '1'.repeat(40)
const AGENT = '2'.repeat(40)
const PUBLIE = '3'.repeat(40)

function manifeste(runId: string, de: Partial<WorktreeRunRecord> = {}): WorktreeRunRecord {
  return {
    version: 1,
    repoId: 'depot',
    runId,
    agentName: 'Builder',
    worktreePath: `C:/absent/agent__${runId}`,
    baseBranch: 'main',
    baseSha: BASE,
    verdict: 'green',
    publication: 'pending',
    files: [],
    createdAtMs: 1,
    updatedAtMs: 2,
    ...de
  }
}

const ouverts: RunWorktreeCoordinator[] = []

/** Un coordinateur sur des manifestes en mémoire, dont git « tourne dans un Worker ». */
function demarrer(
  manifestes: WorktreeRunRecord[],
  gestes: Record<string, unknown>,
  deferRecoveryUntil?: Promise<unknown>
): RunWorktreeCoordinator {
  const etat = new Map(manifestes.map((record) => [record.runId, record]))
  const coordinateur = new RunWorktreeCoordinator({
    manager: {
      listAgentIds: () => [...etat.keys()],
      hasActiveProcesses: () => false,
      changedFiles: () => [],
      changedFilesAsync: async () => [],
      validateRecoveryContext: () => ({ ok: true }),
      operationsAreIsolated: () => true,
      recoveryInventoryAsync: async () => ({
        residues: { cleaned: 0, recovered: [], blocked: [] },
        agents: [...etat.keys()].map((agentId) => ({ agentId, active: false, changedFiles: [] }))
      }),
      ...gestes
    } as never,
    stateStore: {
      list: () => [...etat.values()],
      get: (id: string) => etat.get(id),
      getAsync: async (id: string) => etat.get(id),
      dernierConnu: (id: string) => etat.get(id),
      save: (record: WorktreeRunRecord) => etat.set(record.runId, record),
      remove: (id: string) => etat.delete(id)
    } as never,
    pointsDeRepriseVivants: () => new Set<string>(),
    deferRecoveryUntil
  })
  ouverts.push(coordinateur)
  return coordinateur
}

afterEach(() => {
  for (const coordinateur of ouverts.splice(0)) coordinateur.arreterLeBalayageAutomatique()
})

describe('publications reprises après un incident', () => {
  it('un envoi coupé, rouvert trop tôt par la reprise de son run, entre quand même', async () => {
    const entres: string[] = []
    let lu!: () => void
    const inventaireLu = new Promise<void>((resoudre) => (lu = resoudre))
    const co = demarrer([manifeste('coupe', { publication: 'integrating' })], {
      prepareAsync: async () => ({}),
      recoveryInventoryAsync: async () => {
        await inventaireLu
        return {
          residues: { cleaned: 0, recovered: [], blocked: [] },
          agents: [{ agentId: 'coupe', active: false, changedFiles: [] }]
        }
      },
      finalizeAsync: async (runId: string): Promise<FinalizeResult> => {
        entres.push(runId)
        return { outcome: 'merged', agentId: runId, committed: true, publishedSha: PUBLIE }
      }
    })
    await expect(co.beginAsync('coupe', 'Builder', true, { resumeExisting: true })).rejects.toThrow(
      'publication integrating déjà engagée'
    )
    lu()
    await vi.waitFor(() => expect(entres).toEqual(['coupe']))
  })

  it('attendent leur tour, entre elles et avec une fin de run : jamais deux dans la base', async () => {
    let enCours = 0
    let maximum = 0
    const ordre: string[] = []
    const co = demarrer([manifeste('repris-1'), manifeste('repris-2')], {
      prepareAsync: async (runId: string) => ({
        path: `/wt/${runId}`,
        context: { workspacePath: '/repo', baseBranch: 'main', baseSha: BASE }
      }),
      finalizeAsync: async (runId: string): Promise<FinalizeResult> => {
        maximum = Math.max(maximum, ++enCours)
        await new Promise((resoudre) => setTimeout(resoudre, 10))
        enCours--
        ordre.push(runId)
        return { outcome: 'merged', agentId: runId, committed: true, publishedSha: PUBLIE }
      }
    })
    await co.beginAsync('neuf', 'Builder', true)

    const fin = co.endAsync('neuf')
    await vi.waitFor(() => expect(ordre).toHaveLength(3))

    expect(await fin).toMatchObject({ outcome: 'merged' })
    expect([...ordre].sort()).toEqual(['neuf', 'repris-1', 'repris-2'])
    expect(maximum).toBe(1)
  })

  /**
   * Sans Worker git, la reprise prenait une voie synchrone qui entrait dans la base sans attendre son
   * tour : au démarrage, par la minuterie et par le bouton « Reprendre ».
   */
  describe('sans Worker git, les reprises attendent aussi leur tour', () => {
    function banc(manifestes: WorktreeRunRecord[], demarrage?: Promise<unknown>) {
      let enCours = 0
      const vu = { maximum: 0, ordre: [] as string[], occupe: false }
      const entrer = (runId: string): FinalizeResult => {
        vu.maximum = Math.max(vu.maximum, ++enCours)
        vu.ordre.push(runId)
        return { outcome: 'merged', agentId: runId, committed: true, publishedSha: PUBLIE }
      }
      let liberer!: () => void
      const porte = new Promise<void>((resoudre) => (liberer = resoudre))
      const co = demarrer(
        manifestes,
        {
          operationsAreIsolated: () => false,
          hasActiveProcesses: (runId: string) => vu.occupe && runId === 'repris',
          acquire: (runId: string) => `/wt/${runId}`,
          describe: () => ({ workspacePath: '/repo', baseBranch: 'main', baseSha: BASE }),
          finalize: (runId: string) => {
            const issue = entrer(runId)
            enCours--
            return issue
          },
          finalizeAsync: async (runId: string) => {
            const issue = entrer(runId)
            if (runId === 'longue') await porte
            enCours--
            return issue
          }
        },
        demarrage
      )
      return { co, vu, liberer }
    }
    /** Laisse passer tout ce qui n'attend pas la porte. */
    const souffler = (): Promise<void> => new Promise((resoudre) => setTimeout(resoudre, 20))

    it('au démarrage, pendant une fin de run', async () => {
      let ouvrir!: () => void
      const demarrage = new Promise<void>((resoudre) => (ouvrir = resoudre))
      const { co, vu, liberer } = banc([manifeste('repris')], demarrage)
      co.begin('longue', 'Builder', true)
      const fin = co.endAsync('longue')
      await vi.waitFor(() => expect(vu.ordre).toEqual(['longue']))
      ouvrir()
      await souffler()
      expect(vu.ordre).toEqual(['longue'])
      liberer()
      await fin
      await vi.waitFor(() => expect(vu.ordre).toEqual(['longue', 'repris']))
      expect(vu.maximum).toBe(1)
    })

    it('par la minuterie, quand le CLI d’une copie vient de finir', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { co, vu, liberer } = banc([])
        vu.occupe = true
        co.begin('repris', 'Builder', true)
        expect(await co.endAsync('repris')).toMatchObject({ outcome: 'deferred' })
        co.begin('longue', 'Builder', true)
        const fin = co.endAsync('longue')
        await vi.waitFor(() => expect(vu.ordre).toEqual(['longue']))
        vu.occupe = false
        await vi.advanceTimersByTimeAsync(60_000)
        expect(vu.ordre).toEqual(['longue'])
        liberer()
        await fin
        await vi.waitFor(() => expect(vu.ordre).toEqual(['longue', 'repris']))
        expect(vu.maximum).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('ranger une copie déjà publiée attend aussi la fin d’une fusion', async () => {
    const ordre: string[] = []
    const co = demarrer(
      [
        manifeste('publie', { publication: 'cleanup-pending', publishedSha: PUBLIE }),
        manifeste('neuf')
      ],
      {
        cleanupPublished: (agentId: string): FinalizeResult => {
          ordre.push(agentId)
          return { outcome: 'merged', agentId, committed: false }
        },
        finalizeAsync: async (agentId: string): Promise<FinalizeResult> => {
          ordre.push(`${agentId} entre`)
          await new Promise((resoudre) => setTimeout(resoudre, 10))
          ordre.push(`${agentId} sort`)
          return { outcome: 'merged', agentId, committed: true, publishedSha: PUBLIE }
        }
      }
    )
    await vi.waitFor(() => expect(ordre).toHaveLength(3))
    expect(ordre.indexOf('neuf sort') - ordre.indexOf('neuf entre')).toBe(1)
    expect(co.activity().map((run) => run.state)).not.toContain('blocked')
  })

  it('un échec dans la file ne retient pas la reprise suivante', async () => {
    const co = demarrer([manifeste('casse'), manifeste('sain')], {
      finalizeAsync: async (runId: string): Promise<FinalizeResult> => {
        if (runId === 'casse') throw new Error('disque plein')
        return { outcome: 'merged', agentId: runId, committed: true, publishedSha: PUBLIE }
      }
    })
    const etat = (runId: string): unknown =>
      co.activity().find((entree) => entree.agentId === runId)

    await vi.waitFor(() => expect(etat('sain')).toMatchObject({ state: 'merged' }))
    expect(etat('casse')).toMatchObject({
      state: 'blocked',
      attentionReason: 'merge-failed',
      detail: 'disque plein'
    })
  })
})

describe('planDeReprise — ranger ce qui est publié, ne refusionner que le reste', () => {
  const suivi = (de: Partial<RunSuivi> = {}): RunSuivi => ({
    runId: 'r',
    agentName: 'Builder',
    isMutation: true,
    startedAtMs: 1,
    state: 'working',
    files: [],
    ...de
  })

  it('travail préparé, jamais publié : la fusion n’accepte que CE commit', () => {
    const record = manifeste('r', { publication: 'integrating', publicationAgentSha: AGENT })
    expect(planDeReprise(record, suivi(), 'resume-publication')).toEqual({
      baseBranch: 'main',
      expectedAgentSha: AGENT
    })
  })

  it.each(['published', 'cleanup-pending'] as const)(
    'déjà publié (%s) : seulement le rangement, avec les bornes à livrer',
    (publication) => {
      const record = manifeste('r', {
        publication,
        publishedSha: PUBLIE,
        publicationAgentSha: AGENT,
        publicationBaseSha: BASE
      })
      expect(planDeReprise(record, suivi(), undefined)).toMatchObject({
        rangement: { publishedSha: PUBLIE, agent: [AGENT] },
        preparee: { baseSha: BASE, agentSha: PUBLIE }
      })
    }
  )

  it('la garde prouve la publication : rangement, même si le manifeste disait « en cours »', () => {
    const record = manifeste('r', { publication: 'integrating', publicationAgentSha: PUBLIE })
    const plan = planDeReprise(record, suivi({ publishedSha: PUBLIE }), 'cleanup-only')
    expect(plan.rangement).toEqual({ publishedSha: PUBLIE, agent: [] })
    // Une base de départ jamais enregistrée ne s'invente pas : rien à livrer.
    expect(plan.preparee).toBeUndefined()
  })

  it('la garde demande de refusionner : une ancienne SHA publiée ne suffit pas à ranger', () => {
    const record = manifeste('r', { publication: 'published', publishedSha: PUBLIE })
    const plan = planDeReprise(record, suivi({ publication: 'integrating' }), 'resume-publication')
    expect(plan.rangement).toBeUndefined()
  })

  it('un ancien manifeste « complete » sans SHA se range sur sa base', () => {
    const record = manifeste('r', { publication: 'complete' })
    expect(planDeReprise(record, suivi(), undefined).rangement).toEqual({
      publishedSha: BASE,
      agent: []
    })
  })
})
