import { describe, expect, it, vi } from 'vitest'
import { AcquisitionDesCopies, type MetadonneesDeDepart } from './run-worktree-acquisition'
import { SuiviDesRuns, type CopiesDesRuns, type RunSuivi } from './run-worktree-suivi'

const BASE = '1'.repeat(40)
const context = {
  workspacePath: '/repo',
  worktreePath: '/wt/r',
  baseBranch: 'main',
  baseSha: BASE
}

function monter(gestes: Partial<Record<keyof CopiesDesRuns, unknown>> = {}): {
  acquisition: AcquisitionDesCopies
  suivi: SuiviDesRuns
  acquire: ReturnType<typeof vi.fn>
  preserverEtLiberer: ReturnType<typeof vi.fn>
} {
  const acquire = vi.fn((_runId: string, recu?: { worktreePath: string }) => recu!.worktreePath)
  const preserverEtLiberer = vi.fn(() => ({ outcome: 'preserve-et-libere' }))
  const suivi = new SuiviDesRuns({
    manager: {
      describe: () => context,
      hasActiveProcesses: () => false,
      validateRecoveryContext: () => ({ ok: true }),
      acquire,
      prepareAsync: async (runId: string, recu = context) => ({
        path: acquire(runId, recu),
        context: recu
      }),
      preserverEtLiberer,
      ...gestes
    } as never,
    now: () => 1,
    emit: () => undefined,
    reprendreLesAttentes: () => undefined
  })
  return { acquisition: new AcquisitionDesCopies(suivi), suivi, acquire, preserverEtLiberer }
}

const interrompu = (de: Partial<RunSuivi> = {}): RunSuivi => ({
  runId: 'r',
  agentName: 'Builder',
  isMutation: true,
  startedAtMs: 1,
  state: 'interrupted',
  files: [],
  worktreePath: '/wt/ancienne',
  baseBranch: 'main',
  baseSha: BASE,
  verdict: 'interrupted',
  publication: 'blocked',
  ...de
})

/** La voie synchrone et celle de production doivent rendre le MÊME verdict sur chaque cas. */
describe.each(['begin', 'beginAsync'] as const)('acquisition par %s', (voie) => {
  const commencer = async (
    acquisition: AcquisitionDesCopies,
    metadata: MetadonneesDeDepart = {}
  ): Promise<string | undefined> => acquisition[voie]('r', 'Builder', true, metadata)

  it('refuse un point de départ donné à moitié, sans créer de copie', async () => {
    const { acquisition, suivi, acquire } = monter()
    await expect(commencer(acquisition, { sourceBaseSha: BASE })).rejects.toThrow(
      'Checkpoint worktree incomplet.'
    )
    expect(acquire).not.toHaveBeenCalled()
    expect(suivi.runs.get('r')).toMatchObject({ state: 'blocked' })
  })

  it('un point de départ complet impose son dossier et sa révision', async () => {
    const { acquisition, acquire } = monter()
    await commencer(acquisition, { sourceWorkspacePath: '/autre', sourceBaseSha: '7'.repeat(40) })
    expect(acquire.mock.calls[0][1]).toMatchObject({
      workspacePath: '/autre',
      baseSha: '7'.repeat(40),
      sourceSha: '7'.repeat(40)
    })
  })

  it('la reprise rouvre la copie du RUN, pas celle que git décrirait aujourd’hui', async () => {
    const { acquisition, suivi } = monter()
    suivi.runs.set('r', interrompu({ attentionReason: 'merge-failed', detail: 'ancien motif' }))
    expect(await commencer(acquisition, { resumeExisting: true })).toBe('/wt/ancienne')
    const repris = suivi.runs.get('r')
    expect(repris).toMatchObject({ state: 'working', verdict: 'running', recovered: true })
    expect([repris?.attentionReason, repris?.detail]).toEqual([undefined, undefined])
  })

  it.each([
    ['copie perdue', { worktreeAvailable: false }, {}, 'copie durable absente ou incomplète'],
    ['publication engagée', { publication: 'integrating' }, {}, 'publication integrating déjà'],
    ['run déjà actif', { state: 'working' }, {}, 'run déjà actif'],
    ['agent vivant', {}, { hasActiveProcesses: () => true }, 'processus agent encore actif'],
    [
      'travail déjà publié',
      {},
      { validateRecoveryContext: () => ({ ok: true, decision: 'cleanup-only' }) },
      'publication published déjà engagée'
    ],
    [
      'copie non reconnue',
      {},
      { validateRecoveryContext: () => ({ ok: false, detail: 'ascendance rompue' }) },
      'ascendance rompue'
    ]
  ])(
    'refuse une reprise — %s — sans ouvrir ni ranger la copie',
    async (_cas, run, gestes, motif) => {
      const { acquisition, suivi, acquire, preserverEtLiberer } = monter(gestes)
      suivi.runs.set('r', interrompu(run as Partial<RunSuivi>))
      await expect(commencer(acquisition, { resumeExisting: true })).rejects.toThrow(motif)
      expect(acquire).not.toHaveBeenCalled()
      expect(preserverEtLiberer).not.toHaveBeenCalled()
    }
  )

  it('coupé avant que sa copie soit inscrite, sans rien d’acquis, le run repart de zéro', async () => {
    const { acquisition, suivi } = monter()
    expect(await commencer(acquisition, { resumeExisting: true, rienDAcquis: true })).toBe('/wt/r')
    expect(suivi.runs.get('r')).toMatchObject({ state: 'working', verdict: 'running' })
  })

  it('une étape déjà payée, ou une copie inscrite puis perdue, refuse toujours', async () => {
    const sansFiche = monter()
    await expect(commencer(sansFiche.acquisition, { resumeExisting: true })).rejects.toThrow(
      'absente'
    )
    const perdue = monter()
    perdue.suivi.runs.set('r', interrompu({ worktreeAvailable: false }))
    await expect(
      commencer(perdue.acquisition, { resumeExisting: true, rienDAcquis: true })
    ).rejects.toThrow('absente')
    expect(perdue.acquire).not.toHaveBeenCalled()
  })

  it('une copie à moitié posée sur le disque n’est pas reprise comme neuve', async () => {
    const { acquisition, acquire } = monter({
      describe: () => ({ ...context, worktreePath: process.cwd() })
    })
    await expect(
      commencer(acquisition, { resumeExisting: true, rienDAcquis: true })
    ).rejects.toThrow('absente')
    expect(acquire).not.toHaveBeenCalled()
  })

  it('un refus rend la place : la reprise suivante repart', async () => {
    let actif = true
    const { acquisition, suivi } = monter({ hasActiveProcesses: () => actif })
    suivi.runs.set('r', interrompu())
    await expect(commencer(acquisition, { resumeExisting: true })).rejects.toThrow('encore actif')
    actif = false
    expect(await commencer(acquisition, { resumeExisting: true })).toBe('/wt/ancienne')
  })
})
