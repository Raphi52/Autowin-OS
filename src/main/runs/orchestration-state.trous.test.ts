import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import {
  clearOrchestrationState,
  clorePointDeRepriseJete,
  DatesDesCheckpoints,
  electStartupOrchestrationResumes,
  loadOrchestrationState,
  loadOrchestrationStates,
  loadOrchestrationStatesHorsFil,
  marquerCheckpointCoupeParQuota,
  pickAcquiredAnalysis,
  pickOrchestrationsToResume,
  pickResumeForTask,
  pointsDeRepriseVivantsHorsFil,
  pointsDeRepriseVivantsSur,
  repriseAutoRetenueParQuota,
  saveOrchestrationAgentCheckpoint,
  saveOrchestrationAgentCheckpointAsync,
  saveOrchestrationState,
  saveOrchestrationStateAsync,
  suppressOrchestrationPipeline,
  type OrchestrationRunState
} from './orchestration-state'

/** Un état incohérent se refuse à l'écriture : enregistré, il serait illisible à la reprise. */
describe('checkpoint de run — un état invalide se refuse, il ne se perd pas en silence', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it.each([
    ['tout de suite', saveOrchestrationState],
    ['hors du fil principal', saveOrchestrationStateAsync]
  ])('écriture %s', async (_mode, enregistrer) => {
    root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    const etat = {
      runId: 'run-invalide',
      task: 'tâche',
      phaseOutputs: 'pas une liste',
      startedAt: 1,
      updatedAt: 2
    } as unknown as OrchestrationRunState
    await expect(async () => enregistrer(root, etat)).rejects.toThrow('causalement invalide')
    expect(loadOrchestrationStates(root)).toEqual([])
    expect(readdirSync(root)).toEqual([])
    // Jumeau : le même état, bien formé, s'enregistre.
    await enregistrer(root, { ...etat, phaseOutputs: [] })
    expect(loadOrchestrationStates(root).map(({ runId }) => runId)).toEqual(['run-invalide'])
  })

  it('un identifiant qui sort du dossier est refusé, rien n’est écrit', async () => {
    root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    const etat = { runId: '../dehors', task: 't', phaseOutputs: [], startedAt: 1, updatedAt: 2 }
    await expect(async () => saveOrchestrationStateAsync(root, etat)).rejects.toThrow()
    expect(readdirSync(root)).toEqual([])
  })

  it('oublier, enregistrer ou relire un identifiant qui sort du dossier ne touche pas dehors', () => {
    const base = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    root = join(base, 'etats')
    const dehors = join(base, 'dehors.json')
    writeFileSync(dehors, 'intact', 'utf8')
    const etat = { runId: '../dehors', task: 't', phaseOutputs: [], startedAt: 1, updatedAt: 2 }
    try {
      expect(() => saveOrchestrationState(root, etat)).toThrow('runId invalide')
      expect(() => clearOrchestrationState(root, '../dehors')).toThrow('runId invalide')
      expect(readFileSync(dehors, 'utf8')).toBe('intact')
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('le dossier des états se crée à la première écriture', async () => {
    root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))
    const dossier = join(root, 'jamais', 'créé')
    const etat = { runId: 'run-neuf', task: 't', phaseOutputs: [], startedAt: 1, updatedAt: 2 }
    await saveOrchestrationStateAsync(dossier, etat)
    expect(readdirSync(dossier)).toEqual(['run-neuf.json'])
  })
})

const role = { provider: 'claude', model: 'opus' }
const base = (plus: Partial<OrchestrationRunState> = {}): OrchestrationRunState => ({
  runId: 'run-1',
  task: 'tâche',
  conversationId: 'conv-1',
  phaseOutputs: [],
  startedAt: 100,
  updatedAt: 200,
  ...plus
})
const usage = (plus: object = {}): NonNullable<OrchestrationRunState['usage']> =>
  ({
    quoteId: 'q',
    startedCalls: 0,
    completedCalls: 0,
    failedCalls: 0,
    activeCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    freshTokens: 0,
    unpricedCalls: 0,
    unmeteredCalls: 0,
    knownCostUsd: 0,
    tokenCoverage: 'complete',
    ...plus
  }) as NonNullable<OrchestrationRunState['usage']>
const devis = (limites: object = {}, plus: object = {}): OrchestrationRunState['executionQuote'] =>
  ({
    schema: 'autowin.execution-quote/v1',
    id: 'q',
    createdAt: '2026-01-01T00:00:00Z',
    taskFingerprint: 'e',
    regime: 'standard',
    phases: ['build'],
    decomposition: { mode: 'disabled', maxNodes: 1 },
    limits: {
      maxProviderCalls: 1,
      maxFreshTokens: 1,
      maxTotalTokens: 1,
      maxAgents: 1,
      maxConcurrency: 1,
      maxDurationMs: 1,
      maxRecoveries: 0,
      maxUsd: 0,
      ...limites
    },
    ...plus
  }) as unknown as OrchestrationRunState['executionQuote']
const travail = (texte: string, phase = 'build'): OrchestrationRunState['phaseOutputs'] =>
  [{ phase, text: texte }] as unknown as OrchestrationRunState['phaseOutputs']

describe('checkpoint de run — ce qui s’enregistre et ce qui se refuse', () => {
  let root = ''
  beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'runstate-trous-'))))
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  let n = 0
  /** Refusé avec CE motif, ou enregistré et relu. */
  const verdict = (plus: Partial<OrchestrationRunState>): string => {
    const etat = base({ runId: `run-v${++n}`, ...plus })
    try {
      saveOrchestrationState(root, etat)
    } catch (e) {
      return String((e as Error).message).split(' : ')[1] ?? String(e)
    }
    return loadOrchestrationState(root, etat.runId) ? 'relu' : 'perdu'
  }
  const quand = (decidedAt: number): object => ({ decidedAt })

  it.each<[string, (v: number) => Partial<OrchestrationRunState>, string]>([
    ['départ', (startedAt) => ({ startedAt }), 'startedAt invalide'],
    ['activité', (updatedAt) => ({ updatedAt }), 'updatedAt invalide'],
    ['coût connu', (knownCostUsd) => ({ usage: usage({ knownCostUsd }) }), 'usage invalide'],
    ['jetons', (inputTokens) => ({ usage: usage({ inputTokens }) }), 'usage invalide'],
    [
      'budget du devis',
      (maxUsd) => ({ executionQuote: devis({ maxUsd }) }),
      'executionQuote invalide'
    ],
    [
      'date de clôture',
      (v) => ({ terminal: { status: 'discarded', reason: 'r', ...quand(v) } as never }),
      'terminal invalide'
    ],
    [
      'date du mur de quota',
      (v) => ({ quotaWall: { reason: 'r', ...quand(v) } as never }),
      'quotaWall invalide'
    ],
    [
      'date de suppression',
      (v) => ({
        resumeDisposition: {
          kind: 'superseded-duplicate',
          electedRunId: 'run-elu',
          ...quand(v)
        } as never
      }),
      'resumeDisposition invalide'
    ]
  ])('%s : zéro s’enregistre, un nombre négatif ou infini se refuse', (_nom, plus, motif) => {
    expect(verdict(plus(0))).toBe('relu')
    expect(verdict(plus(-1))).toBe(motif)
    expect(verdict(plus(NaN))).toBe(motif)
  })

  it('une limite de devis est d’au moins un', () => {
    expect(verdict({ executionQuote: devis({ maxAgents: 1 }) })).toBe('relu')
    expect(verdict({ executionQuote: devis({ maxAgents: 0 }) })).toBe('executionQuote invalide')
  })

  it.each<[string, Partial<OrchestrationRunState>, string]>([
    ['tâche vide', { task: ' ' }, 'task vide ou absente'],
    ['fil vide', { conversationId: '' }, 'conversationId invalide'],
    ['tour vide', { turnId: '' }, 'turnId invalide'],
    ['origine sans date', { forkedFrom: { runId: 'run-0' } as never }, 'forkedFrom invalide'],
    ['modèle sans fournisseur', { bindingOverride: {} as never }, 'bindingOverride invalide'],
    ['réglages illisibles', { runtimeSnapshot: {} as never }, 'runtimeSnapshot invalide'],
    ['étape sans nom', { phaseOutputs: [{ text: 'x' }] as never }, 'phaseOutputs[0] invalide'],
    ['agents illisibles', { agents: {} as never }, 'agents n est pas un tableau'],
    ['agent sans jeton', { agents: [{ token: '' }] as never }, 'agents[0] invalide'],
    [
      'supprimé au profit de lui-même',
      {
        runId: 'run-x',
        resumeDisposition: {
          kind: 'superseded-duplicate',
          electedRunId: 'run-x',
          decidedAt: 1
        } as never
      },
      'resumeDisposition invalide'
    ],
    [
      'deux réservations pour un agent',
      { usage: usage({ activeCalls: 1, activeReservationIds: ['r1'] }), agents: [] },
      'liens de reservation incoherents'
    ]
  ])('%s : refusé, et le motif le nomme', (_nom, plus, motif) => {
    expect(verdict(plus)).toContain(motif)
  })

  it('les anciens noms du devis se relisent, et restent écrits pour l’ancienne version', () => {
    const allocation = {
      phaseMembers: { build: 1 },
      judgeMembers: 0,
      maxGreedyNodes: 1,
      reservedMandatoryAgents: 0
    }
    const ancien = base({
      executionQuote: devis(
        {},
        {
          allocation: { ...allocation, estimatedMaxAgents: 4, estimatedMaxCalls: 5 }
        }
      )
    })
    writeFileSync(join(root, 'run-1.json'), JSON.stringify(ancien))
    const relu = loadOrchestrationState(root, 'run-1')!
    expect(relu.executionQuote?.allocation).toMatchObject({
      plannedMaxAgents: 4,
      plannedMaxCalls: 5
    })
    saveOrchestrationState(root, {
      ...relu,
      executionQuote: devis(
        {},
        {
          allocation: { ...allocation, plannedMaxAgents: 6, plannedMaxCalls: 7 }
        }
      )
    })
    expect(
      JSON.parse(readFileSync(join(root, 'run-1.json'), 'utf8')).executionQuote.allocation
    ).toMatchObject({ estimatedMaxAgents: 6, estimatedMaxCalls: 7 })
  })

  it.each<[string, () => unknown]>([
    ['agents', () => saveOrchestrationAgentCheckpoint(root, 'run-absent', [], undefined)],
    [
      'agents, hors fil',
      () => saveOrchestrationAgentCheckpointAsync(root, 'run-absent', [], undefined)
    ],
    ['suppression', () => suppressOrchestrationPipeline(root, 'run-absent', 'run-1')],
    ['mur de quota', () => marquerCheckpointCoupeParQuota(root, 'run-absent', { reason: 'r' })]
  ])('%s : sur un run absent, l’erreur le nomme', async (_nom, geste) => {
    await expect(async () => geste()).rejects.toThrow('run-absent')
  })

  it('agents et usage se posent sans perdre le reste ; sans usage, l’ancien reste', async () => {
    const agents = [{ token: 'a1' }] as NonNullable<OrchestrationRunState['agents']>
    saveOrchestrationState(root, base({ usage: usage({ inputTokens: 3 }) }))
    saveOrchestrationAgentCheckpoint(root, 'run-1', agents, undefined, 300)
    expect(loadOrchestrationState(root, 'run-1')).toMatchObject({
      task: 'tâche',
      agents,
      usage: { inputTokens: 3 },
      updatedAt: 300
    })
    saveOrchestrationAgentCheckpointAsync(root, 'run-1', [], usage({ inputTokens: 9 }), 400)
    // Relu avant même d'être sur le disque, puis depuis le disque.
    expect(loadOrchestrationStates(root)[0]).toMatchObject({ updatedAt: 400, agents: [] })
    // Sans l'ancien fichier, ce qu'on lira vient de CETTE écriture ; et Windows peut retenir le
    // remplacement d'un fichier tout juste créé.
    rmSync(join(root, 'run-1.json'))
    // L'état en vol se voit de tout dossier : il n'y est plus quand l'écriture est finie.
    await attendreQue(() => loadOrchestrationStates(join(root, 'absent')).length === 0)
    expect(JSON.parse(readFileSync(join(root, 'run-1.json'), 'utf8')).usage.inputTokens).toBe(9)
  })

  it('supprimer un doublon : une fois, vers un seul élu', () => {
    saveOrchestrationState(root, base())
    const un = suppressOrchestrationPipeline(root, 'run-1', 'run-2', 300)
    expect(un.resumeDisposition).toMatchObject({ electedRunId: 'run-2', decidedAt: 300 })
    expect(suppressOrchestrationPipeline(root, 'run-1', 'run-2', 999).updatedAt).toBe(300)
    expect(() => suppressOrchestrationPipeline(root, 'run-1', 'run-3')).toThrow('deja liee a run-2')
    expect(loadOrchestrationState(root, 'run-1')?.resumeDisposition?.electedRunId).toBe('run-2')
  })

  it('un run effacé ne revient pas par une écriture en retard ; relancé, il s’enregistre', async () => {
    const etat = base({ runId: 'run-efface' })
    saveOrchestrationState(root, etat)
    const enRoute = saveOrchestrationStateAsync(root, { ...etat, updatedAt: 201 })
    clearOrchestrationState(root, 'run-efface')
    const effaceA = Date.now()
    await enRoute
    await attendreQue(() => !readdirSync(root).some((f) => f.endsWith('.json')))
    saveOrchestrationState(root, etat)
    await saveOrchestrationStateAsync(root, etat)
    expect(loadOrchestrationState(root, 'run-efface')).toBeUndefined()
    saveOrchestrationState(root, {
      ...etat,
      startedAt: effaceA + 60_000,
      updatedAt: effaceA + 60_000
    })
    expect(loadOrchestrationState(root, 'run-efface')).toBeDefined()
  })

  it('jeter une copie clôt son point de reprise, une fois', () => {
    saveOrchestrationState(root, base())
    expect(clorePointDeRepriseJete(root, 'run-absent', 5)).toBe(false)
    expect(clorePointDeRepriseJete(root, 'run-1', 5)).toBe(true)
    expect(loadOrchestrationState(root, 'run-1')?.terminal).toMatchObject({
      status: 'discarded',
      decidedAt: 5
    })
    expect(clorePointDeRepriseJete(root, 'run-1', 6)).toBe(false)
  })

  it('lectures : dossier absent vide, fichier abîmé ou mal nommé sauté, vraie panne levée', async () => {
    const absent = join(root, 'absent')
    expect(loadOrchestrationStates(absent)).toEqual([])
    expect(await loadOrchestrationStatesHorsFil(absent)).toEqual([])
    saveOrchestrationState(root, base())
    writeFileSync(join(root, 'casse.json'), '{')
    writeFileSync(join(root, 'autre-nom.json'), JSON.stringify(base({ runId: 'run-2' })))
    writeFileSync(join(root, 'note.txt'), JSON.stringify(base()))
    for (const etats of [loadOrchestrationStates(root), await loadOrchestrationStatesHorsFil(root)])
      expect(etats.map((e) => e.runId)).toEqual(['run-1'])
    expect(loadOrchestrationState(root, 'casse')).toBeUndefined()
    // Un FICHIER à la place du dossier n'est pas « aucun run » : la panne remonte.
    await expect(loadOrchestrationStatesHorsFil(join(root, 'note.txt'))).rejects.toThrow()
  })

  it('points de reprise vivants : les frais, jamais les périmés', async () => {
    const jour = 24 * 3_600_000
    saveOrchestrationState(root, base({ updatedAt: 10 * jour }))
    saveOrchestrationState(root, base({ runId: 'run-vieux', updatedAt: 1 }))
    expect([...pointsDeRepriseVivantsSur(root, 10 * jour + 1)]).toEqual(['run-1'])
    expect([...(await pointsDeRepriseVivantsHorsFil(root, 10 * jour + 1))]).toEqual(['run-1'])
  })
})

describe('quel run reprendre', () => {
  const actif = usage({ activeCalls: 1 })
  const ids = (etats: readonly OrchestrationRunState[]): string[] => etats.map((e) => e.runId)
  const run = (runId: string, plus: Partial<OrchestrationRunState> = {}): OrchestrationRunState =>
    base({ runId, ...plus })

  it('d’abord ceux qui tournent, puis ceux qui ont du travail, puis les jamais partis ; récents devant', () => {
    const etats = [
      run('neuf-ancien', { updatedAt: 1 }),
      run('neuf-recent', { updatedAt: 9, usage: usage() }),
      run('travail', { phaseOutputs: travail('ok'), updatedAt: 2 }),
      run('vide', { phaseOutputs: travail('  ') }),
      run('actif', { usage: actif, updatedAt: 1 }),
      run('clos', { terminal: { status: 'discarded', reason: 'r', decidedAt: 1 } as never }),
      run('supprime', {
        resumeDisposition: { kind: 'superseded-duplicate', electedRunId: 'x', decidedAt: 1 }
      })
    ]
    expect(ids(pickOrchestrationsToResume(etats))).toEqual([
      'actif',
      'travail',
      'neuf-recent',
      'neuf-ancien',
      'supprime'
    ])
  })

  it('un run périmé n’est repris que si un appel y tourne encore', () => {
    const tard = 30 * 24 * 3_600_000
    const etats = [
      run('perime'),
      run('compteurs', { usage: usage() }),
      run('actif', { usage: actif })
    ]
    expect(ids(pickOrchestrationsToResume(etats, tard))).toEqual(['actif'])
  })

  const elire = (...etats: OrchestrationRunState[]): string[] =>
    ids(electStartupOrchestrationResumes(etats).elected)
  it.each<[string, Partial<OrchestrationRunState>, Partial<OrchestrationRunState>]>([
    ['celui qui tourne', { usage: actif, updatedAt: 1 }, { phaseOutputs: travail('ok') }],
    [
      'à défaut, celui qui a du travail',
      { phaseOutputs: travail('ok'), updatedAt: 1 },
      { usage: usage() }
    ],
    ['à défaut, le plus récent', { updatedAt: 201 }, { usage: usage() }],
    ['tournant tous deux, le plus récent', { usage: actif, updatedAt: 201 }, { usage: actif }]
  ])('même demande, même fil : %s est élu, dans les deux ordres', (_nom, elu, autre) => {
    expect(elire(run('elu', elu), run('autre', autre))).toEqual(['elu'])
    expect(elire(run('autre', autre), run('elu', elu))).toEqual(['elu'])
    expect(
      electStartupOrchestrationResumes([run('autre', autre), run('elu', elu)]).suppressed.map(
        (s) => [s.state.runId, s.electedRunId]
      )
    ).toEqual([['autre', 'elu']])
  })

  it('même date : le premier reste élu ; hors fil, les runs sans fil ne se mêlent pas aux autres', () => {
    expect(elire(run('un'), run('deux'))).toEqual(['un'])
    expect(
      elire(run('fil'), run('sans', { conversationId: undefined }), run('autre', { task: 'autre' }))
    ).toHaveLength(3)
  })

  describe('pour une demande tapée', () => {
    const JOUR = 24 * 3_600_000
    const avec = (plus: Partial<OrchestrationRunState> = {}): OrchestrationRunState =>
      run('r', { phaseOutputs: travail('ok'), updatedAt: 1_000, ...plus })
    const choisir = (nowMs: number, ...etats: OrchestrationRunState[]): string | undefined =>
      pickResumeForTask(etats, { task: ' TÂCHE ', conversationId: 'conv-1', nowMs })?.runId

    it('repris jusqu’à un jour pile, jamais au-delà ni daté du futur', () => {
      expect(choisir(1_000, avec())).toBe('r')
      expect(choisir(999, avec())).toBeUndefined()
      expect(choisir(1_000 + JOUR, avec())).toBe('r')
      expect(choisir(1_001 + JOUR, avec())).toBeUndefined()
      expect(choisir(1_001 + JOUR, avec({ usage: usage() }))).toBeUndefined()
      expect(choisir(1_001 + JOUR, avec({ usage: actif }))).toBe('r')
    })

    it('ni clos, ni supprimé, ni vide, ni d’un autre fil ou d’une autre demande', () => {
      const refus: Array<Partial<OrchestrationRunState>> = [
        { terminal: { status: 'discarded', reason: 'r', decidedAt: 1 } as never },
        { resumeDisposition: { kind: 'superseded-duplicate', electedRunId: 'x', decidedAt: 1 } },
        { phaseOutputs: travail(' ') },
        { conversationId: 'conv-2' },
        { task: 'autre' },
        { bindingOverride: role as never }
      ]
      for (const plus of refus) expect(choisir(2_000, avec(plus))).toBeUndefined()
      expect(
        pickResumeForTask([avec({ conversationId: undefined })], { task: 'tâche', nowMs: 2_000 })
      ).toBeNull()
    })

    it('celui qui tourne passe devant un plus récent ; à égalité de date, le premier', () => {
      const recent = avec({ runId: 'recent', updatedAt: 1_500 })
      expect(choisir(2_000, avec(), recent)).toBe('recent')
      expect(choisir(2_000, avec({ usage: actif }), recent)).toBe('r')
      expect(choisir(2_000, avec(), avec({ runId: 'second' }))).toBe('r')
    })

    it('l’analyse déjà faite se reprend dans les mêmes bornes, la plus récente gagne', () => {
      const analyse = (nowMs: number, etats: OrchestrationRunState[], task = 'autre'): string[] =>
        pickAcquiredAnalysis(etats, { conversationId: 'conv-1', task, nowMs }).map((a) => a.text)
      const cadre = (texte: string, plus: Partial<OrchestrationRunState> = {}) =>
        avec({ phaseOutputs: travail(texte, 'frame'), ...plus })
      expect(analyse(1_000, [cadre('a')])).toEqual(['a'])
      expect(analyse(999, [cadre('a')])).toEqual([])
      expect(analyse(1_000 + JOUR, [cadre('a')])).toEqual(['a'])
      expect(analyse(1_001 + JOUR, [cadre('a')])).toEqual([])
      expect(analyse(2_000, [cadre('b', { updatedAt: 1_500 }), cadre('a')])).toEqual(['b'])
      expect(analyse(2_000, [cadre('a', { usage: actif })])).toEqual([])
      expect(analyse(2_000, [cadre('a', { usage: usage() })])).toEqual(['a'])
      expect(analyse(2_000, [cadre('a')], '/frame refais')).toEqual([])
      expect(analyse(2_000, [avec()])).toEqual([])
    })
  })

  it('le mur de quota retient jusqu’à son heure, pas après', () => {
    const mur = run('r', { quotaWall: { reason: 'q', resumeAfter: 500, decidedAt: 1 } })
    expect(repriseAutoRetenueParQuota(mur, 499)).toBe(true)
    expect(repriseAutoRetenueParQuota(mur, 500)).toBe(false)
    expect(repriseAutoRetenueParQuota(run('r'), 0)).toBe(false)
  })

  it('une reprise garde le premier départ et l’activité d’origine, une seule écriture', () => {
    const dates = new DatesDesCheckpoints()
    dates.reprendre({ runId: 'r', startedAt: 1, updatedAt: 2 })
    expect(dates.pourEcriture('r', 50)).toEqual({ startedAt: 1, updatedAt: 2 })
    expect(dates.pourEcriture('r', 60)).toEqual({ startedAt: 1, updatedAt: 60 })
    dates.reprendre({ runId: 'r', updatedAt: 3 })
    dates.oublier('r')
    expect(dates.pourEcriture('r', 70)).toEqual({ startedAt: 70, updatedAt: 70 })
  })
})
