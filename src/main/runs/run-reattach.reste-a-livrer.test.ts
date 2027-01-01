import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compileExecutionQuote } from '../orchestration/execution-quote'
import type { OrchestrationRunState } from './orchestration-state'
import { resteSeulementALivrer } from './run-reattach'
import { StartupResumeQueue } from './startup-resume-queue'
import { writeSurvivableExit } from './stdout-journal'

type Agent = NonNullable<OrchestrationRunState['agents']>[number]

describe('un run repris dont le dernier agent a fini n’occupe pas de place', () => {
  let root = ''
  let rang = 0
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reste-a-livrer-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function agent(sortie: number | undefined, champs: Partial<Agent> = {}, journal = ''): Agent {
    const token = `agent-${(rang += 1)}`
    const journalPath = join(root, `${token}.stdout.jsonl`)
    writeFileSync(journalPath, journal)
    if (sortie !== undefined) writeSurvivableExit(journalPath, sortie)
    return {
      token,
      provider: 'claude',
      phase: 'build',
      active: true,
      fanOut: false,
      journalPath,
      ...champs
    }
  }
  const run = (...agents: Agent[]): Pick<OrchestrationRunState, 'agents' | 'executionQuote'> => ({
    agents,
    executionQuote: { ...compileExecutionQuote('corrige'), phases: ['frame', 'build'] }
  })

  it('dernière étape finie avec le code 0 : il part même quand toutes les places sont prises', async () => {
    const fini = run(agent(1, { active: false, phase: 'frame' }), agent(0))
    expect(resteSeulementALivrer(fini)).toBe(true)

    vi.useFakeTimers()
    try {
      const file = new StartupResumeQueue(1)
      void file.enqueue(() => new Promise<void>(() => undefined), 'conv-1')
      const livraison = vi.fn(async () => undefined)
      void file.enqueue(livraison, 'conv-2', resteSeulementALivrer(fini))
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(livraison).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('garde sa place tant qu’un agent peut encore travailler', () => {
    expect(resteSeulementALivrer(run(agent(undefined)))).toBe(false)
    expect(resteSeulementALivrer(run(agent(1)))).toBe(false)
    expect(resteSeulementALivrer(run(agent(0, { phase: 'frame' })))).toBe(false)
    expect(resteSeulementALivrer(run(agent(0, { fanOut: true })))).toBe(false)
    expect(resteSeulementALivrer(run(agent(0), agent(undefined)))).toBe(false)
    expect(resteSeulementALivrer(run(agent(0, { active: false })))).toBe(false)
    expect(resteSeulementALivrer(run())).toBe(false)
    expect(resteSeulementALivrer({ agents: [agent(0)] })).toBe(false)
  })

  it('garde sa place quand le code 0 cache un refus de quota : l’étape sera rejouée', () => {
    const refus = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: "You've hit your session limit · resets 5pm (Europe/Paris)"
    })
    expect(resteSeulementALivrer(run(agent(0, {}, refus + '\n')))).toBe(false)
  })
})
