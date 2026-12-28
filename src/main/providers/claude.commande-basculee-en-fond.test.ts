import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * UNE COMMANDE BASCULÉE EN ARRIÈRE-PLAN PAR LE CLI À SON DÉLAI NE SE PERD PAS EN SILENCE.
 *
 * Suite d'événements relevée sur le CLI 2.1.358 avec un délai court : `task_started` au premier plan,
 * `task_updated` avec `patch.is_backgrounded`, puis le retour de l'appel, alors que rien n'est fini.
 */
const etat = vi.hoisted(() => ({ evenements: [] as Array<Record<string, unknown>> }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>
    const stdout = new EventEmitter()
    child.stdout = stdout
    child.stderr = new EventEmitter()
    child.stdin = { end: (): void => {} }
    child.unref = (): void => {}
    child.exitCode = null
    child.kill = (): boolean => true
    setTimeout(() => {
      for (const event of etat.evenements.splice(0))
        stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`))
      child.exitCode = 0
      child.emit('close', 0)
    }, 0)
    return child
  }
}))

let Adaptateur: typeof import('./claude').ClaudeCliAdapter
let imposerMagasin: (chemin: string | undefined) => void
beforeAll(async () => {
  Adaptateur = (await import('./claude')).ClaudeCliAdapter
  imposerMagasin = (await import('./claude-session-cost')).imposerCheminMagasinCoutsDeSession
  imposerMagasin(join(mkdtempSync(join(tmpdir(), 'cout-session-')), 'couts.json'))
  process.env.AUTOWIN_OS_WORKSPACE = process.cwd()
}, 120_000)
afterAll(() => imposerMagasin(undefined))

const session_id = '3f1c1c56-6f0e-4b52-9d0f-0c6a7c1f2a11'
const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
const COMMANDE = 'node longue-verification.mjs'
const tache = { type: 'system', task_id: 'b1', tool_use_id: 'toolu_1', session_id }
const BASCULE = { ...tache, subtype: 'task_updated', patch: { is_backgrounded: true } }
const FINIE = { ...tache, subtype: 'task_notification', status: 'completed', summary: COMMANDE }

const jouer = async (
  avantRetour: Array<Record<string, unknown>>,
  apresRetour: Array<Record<string, unknown>> = [],
  relancerTachesDeFond = true
): Promise<{ text?: string; tachesDeFondARelancer?: unknown[] }> => {
  const message = (id: string, content: unknown[]): Record<string, unknown> => ({
    type: 'assistant',
    message: { id, model: 'claude-opus-5-5', content, usage },
    session_id
  })
  etat.evenements = [
    { type: 'system', subtype: 'init', session_id },
    message('m1', [
      { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: COMMANDE } }
    ]),
    {
      ...tache,
      subtype: 'task_started',
      task_type: 'local_bash',
      description: COMMANDE,
      is_backgrounded: false
    },
    ...avantRetour,
    {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'retour de l’appel' }]
      },
      session_id
    },
    ...apresRetour,
    message('m2', [{ type: 'text', text: 'Voilà.' }]),
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 2,
      result: 'Voilà.',
      session_id,
      total_cost_usd: 0.1,
      usage
    }
  ]
  const gen = new Adaptateur({ bin: 'claude' }).send([{ role: 'user', content: '?' }], {
    toolProfile: 'watchdog-read-only',
    claude: { relancerTachesDeFond }
  })
  let pas = await gen.next()
  while (!pas.done) pas = await gen.next()
  return pas.value as { text?: string; tachesDeFondARelancer?: unknown[] }
}

describe('claude — commande de premier plan basculée en arrière-plan par le CLI', () => {
  it.each([true, false])(
    'tour fini avant elle : sa perte est dite, elle n’est pas rejouée (chat : %s)',
    async (chat) => {
      const r = await jouer([BASCULE], [], chat)
      expect(r.text).toContain('pas terminée à la fin de ce tour')
      expect(r.text).toContain(COMMANDE)
      expect(r.tachesDeFondARelancer).toBeUndefined()
    },
    60_000
  )

  it('finie avant la fin du tour, ou jamais basculée : aucun avis', async () => {
    expect((await jouer([BASCULE], [FINIE])).text).toBe('Voilà.')
    expect((await jouer([])).text).toBe('Voilà.')
  }, 60_000)
})
