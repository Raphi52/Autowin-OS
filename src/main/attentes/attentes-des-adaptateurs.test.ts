import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { lireLigneDAttente } from '../../shared/attente-du-tour'
import { compteCodexDeTest } from '../providers/fixtures/compte-codex'
import type { ProviderAdapter, SendOptions } from '../providers/types'

/**
 * AU SITE D'APPEL : chaque vrai adaptateur, sur un CLI factice qui ouvre une commande puis se tait.
 * Un adaptateur débranché rend ce test rouge.
 */

const cli = vi.hoisted(() => ({ courant: undefined as unknown }))

class CliFactice extends EventEmitter {
  pid = 5151 // non multiple de 4 : jamais un vrai processus Windows
  exitCode: number | null = null
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  kill = vi.fn(() => true)
  unref = (): void => undefined
  recevoirLigne?: (ligne: string) => void
  ecrire(evenement: object): void {
    const ligne = JSON.stringify(evenement)
    if (this.recevoirLigne) this.recevoirLigne(ligne)
    else this.stdout.write(`${ligne}\n`)
  }
  finir(): void {
    this.exitCode = 0
    this.stdout.end()
    this.emit('close', 0)
  }
}
const courant = (): CliFactice => cli.courant as CliFactice

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => cli.courant
}))
vi.mock('../runs/survivable-spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../runs/survivable-spawn')>()),
  spawnSurvivable: () => ({
    child: cli.courant,
    pid: 5151,
    spawnToken: 'x',
    journalPath: 'x',
    survivable: true,
    release: () => undefined,
    tail: (recevoir: (ligne: string) => void) => {
      courant().recevoirLigne = recevoir
      return new Promise<object>((fini) => courant().once('close', () => fini({})))
    }
  })
}))
vi.mock('./sonde-processus', () => ({
  sonde: { localiser: async () => null, sonderSiMuette: async () => undefined }
}))

const COMMANDE = 'npx vitest run src/a.test.ts'
const CAS: Array<{
  id: string
  adaptateur: () => Promise<ProviderAdapter>
  ouvre: object
  fin: object[]
  options?: () => SendOptions
}> = [
  {
    id: 'claude',
    adaptateur: async () =>
      new (await import('../providers/claude')).ClaudeCliAdapter({ bin: 'claude' }),
    ouvre: {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: COMMANDE } }]
      }
    },
    fin: [
      {
        type: 'result',
        subtype: 'success',
        result: 'ok',
        session_id: 's',
        is_error: false,
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
      }
    ]
  },
  {
    id: 'codex',
    adaptateur: async () => new (await import('../providers/codex')).CodexAdapter(),
    ouvre: {
      type: 'item.started',
      item: { id: 'i', type: 'command_execution', command: COMMANDE }
    },
    fin: [{ type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'ok' } }],
    options: () => ({
      execution: {
        cwd: process.cwd(),
        sandbox: 'read-only',
        agentEnv: { CODEX_HOME: compteCodexDeTest() }
      }
    })
  },
  {
    id: 'agy',
    adaptateur: async () =>
      new (await import('../providers/agy')).AgyAdapter({
        bin: () => 'agy.exe',
        spawnFn: (() => cli.courant) as never
      }),
    ouvre: {
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine: COMMANDE } }
      }
    },
    fin: [{ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }]
  },
  {
    id: 'grok',
    adaptateur: async () =>
      new (await import('../providers/grok')).GrokAdapter({
        bin: () => 'grok.exe',
        spawnFn: (() => cli.courant) as never
      }),
    ouvre: {
      type: 'tool_call',
      toolCallId: 'c',
      toolName: 'run_terminal_cmd',
      rawInput: { command: COMMANDE }
    },
    fin: [
      { type: 'text', data: 'ok' },
      { type: 'end', sessionId: 's' }
    ]
  }
]

// Le premier chargement des adaptateurs peut prendre plus de 20 s sur un poste occupé : il ne doit
// pas entamer le délai du premier test, qui mesure l'attente et non ce chargement.
beforeAll(async () => {
  await Promise.all(CAS.map(({ adaptateur }) => adaptateur()))
}, 120_000)

const ancienCodex = process.env.CODEX_BIN
beforeEach(() => {
  process.env.CODEX_BIN = 'codex-test'
  cli.courant = new CliFactice()
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
})
afterEach(() => {
  vi.useRealTimers()
  if (ancienCodex === undefined) delete process.env.CODEX_BIN
  else process.env.CODEX_BIN = ancienCodex
})

const souffler = (ms = 20): Promise<void> => new Promise((fini) => setTimeout(fini, ms))

describe.each(CAS)('$id', ({ adaptateur, ouvre, fin, options }) => {
  it('dit au fil qui il attend, sans arrêter le CLI', async () => {
    const statuts: string[] = []
    const enfant = courant()
    const flux = (await adaptateur()).send([{ role: 'user', content: 'Salut' }], options?.() ?? {})
    let erreur: unknown
    const tour = (async () => {
      let pas = await flux.next()
      while (!pas.done) {
        if (pas.value.status) statuts.push(pas.value.status)
        pas = await flux.next()
      }
      return pas.value
    })()
    tour.catch((e: unknown) => (erreur = e))

    const derniere = (): ReturnType<typeof lireLigneDAttente> =>
      statuts.map(lireLigneDAttente).filter(Boolean).at(-1) ?? null
    for (let essai = 0; essai < 60 && !derniere() && !erreur; essai += 1) {
      enfant.ecrire(ouvre)
      await souffler()
      await vi.advanceTimersByTimeAsync(5_000)
      await souffler(5)
    }
    if (erreur) throw erreur
    expect(derniere()?.etat).toBe('avance')
    expect(derniere()?.phrase).toMatch(
      /^Attend les tests depuis (?:moins d'1|1) min, dernier signe il y a/u
    )
    expect(enfant.kill).not.toHaveBeenCalled()

    for (const evenement of fin) enfant.ecrire(evenement)
    await souffler()
    enfant.finir()
    expect((await tour).text).toBe('ok')
    // Le suivi s'éteint avec l'appel : plus une ligne ensuite.
    const total = statuts.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(statuts).toHaveLength(total)
  }, 20_000)
})
