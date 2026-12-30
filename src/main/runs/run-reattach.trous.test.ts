import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SilenceDuModele } from '../attentes/relancer-modele'
import {
  loadOrchestrationState,
  saveOrchestrationState,
  type OrchestrationRunState
} from './orchestration-state'
import {
  recoverDetachedProviderResult,
  recoverDetachedQuotaRefusal,
  recoverDetachedSilence,
  runIsProducing,
  runJournalProgressMark,
  settleCompletedDetachedPhase,
  terminalizeInterruptedPersistedRun,
  waitUntilRunCanResume,
  type ResumeAction
} from './run-reattach'
import { writeSurvivableExit } from './stdout-journal'

/** L'événement cherché peut être la PREMIÈRE ligne de la sortie : elle compte comme les autres. */
describe('sortie d’un appel fini sans l’app — première ligne', () => {
  let dossier = ''
  afterEach(() => rmSync(dossier, { recursive: true, force: true }))

  function journal(evenements: object[], code = 1): string {
    dossier = mkdtempSync(join(tmpdir(), 'reattach-trous-'))
    const chemin = join(dossier, 'agent.stdout.jsonl')
    writeFileSync(chemin, evenements.map((e) => `${JSON.stringify(e)}\n`).join(''))
    writeSurvivableExit(chemin, code)
    return chemin
  }
  const silence: SilenceDuModele = { cause: 'modele-muet', silenceMs: 245_000, gestes: [] }
  const init = { type: 'system', subtype: 'init', session_id: 'sess-1' }
  const refus = {
    claude: {
      type: 'result',
      is_error: true,
      result: "You've hit your weekly limit · resets Dec 28, 4am (Europe/Paris)"
    },
    codex: { type: 'turn.failed', error: { message: "You've hit your usage limit." } }
  }

  it.each([
    ['claude', [refus.claude]],
    ['claude', [init, refus.claude]],
    ['codex', [refus.codex]],
    ['codex', [{ type: 'thread.started', thread_id: 'fil-1' }, refus.codex]]
  ])('%s : le refus de quota se lit (%j)', (fournisseur, evenements) => {
    expect(recoverDetachedQuotaRefusal(fournisseur, journal(evenements))).toBeDefined()
  })

  it.each([
    ['claude', init, 'sess-1'],
    ['codex', { type: 'thread.started', thread_id: 'fil-1' }, 'fil-1']
  ])('%s : la session annoncée en ouvrant se retrouve', (fournisseur, ouverture, attendue) => {
    const muet = recoverDetachedSilence(fournisseur, journal([ouverture]), silence)
    expect(muet).toMatchObject({ session: attendue })
  })
})

describe('résultat relu d’un appel détaché', () => {
  let dossier = ''
  beforeEach(() => (dossier = mkdtempSync(join(tmpdir(), 'reattach-trous-'))))
  afterEach(() => rmSync(dossier, { recursive: true, force: true }))
  const lire = (
    fournisseur: string,
    evenements: object[],
    includeAssistantText?: boolean,
    code = 0
  ): ReturnType<typeof recoverDetachedProviderResult> => {
    const chemin = join(dossier, 'agent.jsonl')
    writeFileSync(chemin, evenements.map((e) => `${JSON.stringify(e)}\n`).join(''))
    writeSurvivableExit(chemin, code)
    return recoverDetachedProviderResult(fournisseur, chemin, { includeAssistantText })
  }
  const parle = (content: object[], model = 'claude-opus-5'): object => ({
    type: 'assistant',
    message: { model, content }
  })
  const compteur = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0 }
  const fini = (usage: object = compteur): object => ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'fini',
    usage
  })

  it('claude sans outil : aucune liste de preuves vide', () => {
    const lu = lire('claude', [fini()])
    expect(lu).toMatchObject({ text: 'fini', usage: { inputTokens: 5, cacheReadTokens: 0 } })
    expect(lu).not.toHaveProperty('executionEvidence')
    expect(lu).not.toHaveProperty('sessionId')
    expect(lire('claude', [fini()], false, 1)).toBeUndefined()
  })

  it('claude : le texte des blocs, même signé par le CLI, ne vient que demandé', () => {
    const blocs = [
      parle([{ type: 'text', text: 'Un.' }]),
      parle([{ type: 'text', text: 'Deux.' }], '<synthetic>'),
      fini()
    ]
    expect(lire('claude', blocs)?.text).toBe('fini')
    expect(lire('claude', blocs, true)?.text).toBe('Un.\n\nDeux.')
  })

  it('claude : un geste sans entrée se nomme seul ; une lecture ne porte pas de lignes écrites', () => {
    const gestes = [
      parle([
        { type: 'tool_use', id: 'a', name: 'Glob' },
        { type: 'tool_use', id: 'b', name: 'Read', input: { file_path: 'x.ts' } },
        {
          type: 'tool_use',
          id: 'c',
          name: 'Write',
          input: { file_path: 'y.ts', content: 'une ligne assez longue' }
        }
      ]),
      {
        type: 'user',
        message: {
          content: ['a', 'b', 'c'].map((id) => ({ type: 'tool_result', tool_use_id: id }))
        }
      },
      fini()
    ]
    const [glob, lecture, ecriture] = lire('claude', gestes)!.executionEvidence!
    expect(glob).toMatchObject({ type: 'Glob', summary: 'Glob', status: 'completed', ok: true })
    for (const cle of ['path', 'command', 'stdout']) expect(glob).not.toHaveProperty(cle)
    expect(lecture).toMatchObject({ path: 'x.ts', summary: 'Read x.ts' })
    expect(lecture).not.toHaveProperty('writtenLineFingerprints')
    expect(ecriture.writtenLineFingerprints?.length).toBeGreaterThan(0)
  })

  const codex = (usage?: object): object[] => [
    { type: 'item.completed', item: { type: 'agent_message', text: ' fait ' } },
    { type: 'turn.completed', ...(usage ? { usage } : {}) }
  ]
  it('codex : tout peut venir du cache, jamais plus que tout ; une mesure partielle ne compte pas', () => {
    const compte = (cached: number): object => ({
      input_tokens: 5,
      output_tokens: 0,
      cached_input_tokens: cached
    })
    const lu = lire('codex', codex(compte(5)))
    expect(lu).toEqual({
      text: 'fait',
      usage: { inputTokens: 5, outputTokens: 0, cacheReadTokens: 5 }
    })
    expect(lire('codex', codex(compte(6)))).toBeUndefined()
    expect(lire('codex', codex(compte(-1)))).toBeUndefined()
    expect(lire('codex', codex({ input_tokens: 5 }))).toEqual({ text: 'fait' })
    expect(lire('codex', codex())).toEqual({ text: 'fait' })
  })

  it('agy : sans cache annoncé, zéro ; sans geste, aucune preuve', () => {
    const agy = (usage?: object): object[] => [
      { event: 'result', result: { status: 'SUCCESS', response: 'fait', usage } }
    ]
    const lu = lire('agy', agy({ input_tokens: 5, output_tokens: 2 }))
    expect(lu).toMatchObject({ text: 'fait', usage: { cacheReadTokens: 0 } })
    expect(lu).not.toHaveProperty('executionEvidence')
    expect(lire('agy', agy())).not.toHaveProperty('usage')
  })
})

describe('silence d’un run rattaché', () => {
  const agent = (journalPath: string, active = true) => ({
    token: journalPath,
    journalPath,
    active
  })
  const run = { agents: [agent('a'), agent('b'), agent('fini', false)] }

  it('produit tant que le silence reste sous le seuil ; au seuil pile, plus', () => {
    const seul = { agents: [agent('a')] }
    expect(runIsProducing(seul, 1_000, () => 1, 1_000)).toBe(true)
    expect(runIsProducing(seul, 1_000, () => 0, 1_000)).toBe(false)
  })

  it('une date illisible ne prouve ni arrêt ni avancée ; l’autre agent compte toujours', () => {
    const lire = (chemin: string): number | undefined => {
      if (chemin === 'a') throw new Error('tenu')
      return chemin === 'b' ? 5 : 99
    }
    expect(runIsProducing({ agents: [agent('a')] }, 9_999, lire, 1)).toBe(true)
    expect(runIsProducing(run, 9_999, lire, 1)).toBe(false)
    expect(runJournalProgressMark(run, lire)).toBe(5)
    expect(runJournalProgressMark(run, (c) => (c === 'a' ? 9 : 5))).toBe(9)
    expect(runJournalProgressMark(run, () => undefined)).toBeUndefined()
  })
})

describe('attendre un run rattaché', () => {
  const attendre = async (
    max: number,
    marques: number[] = [],
    actions: ResumeAction[] = []
  ): Promise<[string, number]> => {
    let pauses = 0
    const issue = await waitUntilRunCanResume(
      () => actions.shift() ?? 'rattacher',
      async () => void pauses++,
      max,
      () => (marques.length > 1 ? marques.shift() : marques[0])
    )
    return [issue, pauses]
  }

  it('une sonde au moins ; zéro ou une fraction se refusent', async () => {
    expect(await attendre(1)).toEqual(['ignorer', 1])
    await expect(attendre(0)).rejects.toThrow('nombre maximal de sondes invalide')
    await expect(attendre(1.5)).rejects.toThrow('nombre maximal de sondes invalide')
  })

  it('seule une écriture plus récente repousse l’abandon', async () => {
    expect(await attendre(2, [7])).toEqual(['ignorer', 2])
    expect(await attendre(2, [7, 8, 8])).toEqual(['ignorer', 3])
    // Une date qui recule n'est pas une avancée, et n'en fabrique pas une au retour.
    expect(await attendre(2, [7, 6, 7])).toEqual(['ignorer', 2])
    expect(await attendre(2, [], ['rattacher', 'relancer'])).toEqual(['relancer', 1])
  })
})

describe('régler ce qu’un run a laissé derrière lui', () => {
  let root = ''
  let journalPath = ''
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reattach-trous-'))
    journalPath = join(root, 'agent.jsonl')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const poser = (usage: object = {}, agent: object = {}): void =>
    saveOrchestrationState(root, {
      runId: 'run-1',
      task: 't',
      conversationId: 'conv-1',
      phaseOutputs: [],
      agents: [
        {
          token: 'a1',
          provider: 'claude',
          pid: 42,
          identity: 'e',
          journalPath,
          active: true,
          phase: 'build',
          fanOut: false,
          ...agent
        }
      ],
      usage: {
        quoteId: 'q',
        startedCalls: 1,
        completedCalls: 0,
        failedCalls: 0,
        activeCalls: 1,
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 3,
        totalTokens: 30,
        freshTokens: 27,
        unpricedCalls: 0,
        unmeteredCalls: 0,
        knownCostUsd: null,
        tokenCoverage: 'complete',
        ...usage
      },
      startedAt: 1,
      updatedAt: 1
    } as unknown as OrchestrationRunState)
  const sortie = (plus: object = {}): void => {
    writeFileSync(
      journalPath,
      `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'fini', usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0 }, ...plus })}\n`
    )
    writeSurvivableExit(journalPath, 0)
  }

  it('un appel fini se règle : compteurs ajoutés, et la dépense publiée est la sienne seule', () => {
    poser()
    sortie({ total_cost_usd: 0.5 })
    const publies: object[] = []
    const regle = settleCompletedDetachedPhase(root, 'run-1', (r) => publies.push(r))
    expect(regle?.usage).toMatchObject({
      activeCalls: 0,
      completedCalls: 1,
      inputTokens: 15,
      outputTokens: 22,
      cacheReadTokens: 3,
      knownCostUsd: 0.5
    })
    expect(regle?.phaseOutputs).toEqual([{ phase: 'build', text: 'fini', agentToken: 'a1' }])
    expect(publies).toEqual([
      {
        conversationId: 'conv-1',
        callId: 'detached:run-1:a1',
        phase: 'build',
        provider: 'claude',
        costUsd: 0.5,
        inputTokens: 5,
        outputTokens: 2,
        cacheReadTokens: 0
      }
    ])
    expect(loadOrchestrationState(root, 'run-1')).toEqual(
      regle && JSON.parse(JSON.stringify(regle))
    )
  })

  it.each([null, 0, 0.25])('un appel gratuit se règle aussi (dépense d’avant : %s)', (avant) => {
    poser({ knownCostUsd: avant })
    sortie({ total_cost_usd: 0 })
    expect(settleCompletedDetachedPhase(root, 'run-1')?.usage).toMatchObject({
      knownCostUsd: avant ?? 0,
      unpricedCalls: 0
    })
  })

  const clore = (
    identite: string | null | undefined,
    ...reste: Parameters<typeof terminalizeInterruptedPersistedRun> extends [
      string,
      string,
      unknown,
      ...infer R
    ]
      ? R
      : never
  ): string | undefined =>
    terminalizeInterruptedPersistedRun(root, 'run-1', () => identite, ...reste)?.terminal?.reason

  it('processus au sort inconnu : clos seulement si on l’accepte explicitement', () => {
    poser()
    expect(clore(null)).toBeUndefined()
    expect(loadOrchestrationState(root, 'run-1')?.usage?.activeCalls).toBe(1)
    expect(clore(null, 5, true)).toMatch(/sans preuve de sortie/)
    expect(loadOrchestrationState(root, 'run-1')).toMatchObject({
      terminal: { status: 'interrupted', decidedAt: 5 },
      usage: { activeCalls: 0, failedCalls: 1 }
    })
  })

  it('aucun appel en cours : rien à clore, même processus disparu', () => {
    poser({ activeCalls: 0 }, { active: undefined })
    expect(clore(undefined)).toBeUndefined()
    expect(loadOrchestrationState(root, 'run-1')?.usage?.failedCalls).toBe(0)
  })

  it('fin certifiée : perdu si le journal a disparu, pas si le disque refuse de répondre', () => {
    poser()
    sortie()
    const sonde = (journalExists: () => boolean): string | undefined =>
      clore(undefined, 5, false, { journalExists })
    expect(sonde(() => true)).toBeUndefined()
    expect(
      sonde(() => {
        throw new Error('disque')
      })
    ).toBeUndefined()
    expect(sonde(() => false)).toMatch(/journal supprime/)
  })
})
