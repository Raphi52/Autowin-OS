import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { compteCodexDeTest } from '../providers/fixtures/compte-codex'
import type { ProviderAdapter, SendOptions } from '../providers/types'

/**
 * SI LE SURVEILLANT LUI-MÊME TOMBE EN PANNE, le tour rend quand même la main ; tant qu'il répond, les
 * filets se taisent. Vrai registre, quatre vrais adaptateurs, CLI factice qui n'écrit rien.
 */
const monde = vi.hoisted(() => {
  // Lus au chargement des réglages : réduits avant l'import.
  process.env.AUTOWIN_SUBAGENT_INACTIVITY_MS = '600'
  process.env.AUTOWIN_SUBAGENT_CEILING_MS = '3000'
  process.env.AUTOWIN_SUBAGENT_DRAIN_GRACE_MS = '200'
  return { surveillant: 'panne' as 'panne' | 'couvre', arrets: 0, lances: 0, essai: 0 }
})
const TRAVAILLE = 'Attente avance · Attend une commande, elle travaille'

vi.mock('./suivi-des-attentes', () => ({
  suivreLesAttentes: ({ emettre }: { emettre: (ligne: string) => void }) => {
    const minuteur = setInterval(() => {
      if (monde.surveillant === 'couvre') emettre(TRAVAILLE)
    }, 100)
    return {
      lire: () => undefined,
      lireLigne: () => undefined,
      couvre: () => monde.surveillant === 'couvre',
      arreter: () => clearInterval(minuteur)
    }
  }
}))

function lancer(bin: string): EventEmitter {
  const { essai } = monde
  const enfant = Object.assign(new EventEmitter(), {
    pid: 5151,
    exitCode: null as number | null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    unref: () => undefined,
    kill: () => {
      // Un arrêt tardif du tour précédent n'est pas celui de ce tour.
      if (essai === monde.essai) monde.arrets += 1
      setTimeout(() => enfant.emit('close', null), 5)
      return true
    }
  })
  enfant.stdin.resume()
  if (!/taskkill|powershell/iu.test(bin)) monde.lances += 1
  return enfant
}
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (bin: string) => lancer(bin)
}))
vi.mock('../runs/survivable-spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../runs/survivable-spawn')>()),
  spawnSurvivable: (spec: { bin: string }) => {
    const enfant = lancer(spec.bin)
    return {
      child: enfant,
      pid: 5151,
      spawnToken: 'x',
      journalPath: 'x',
      survivable: true,
      release: () => undefined,
      tail: () => new Promise<object>((fini) => enfant.once('close', () => fini({})))
    }
  }
}))
vi.mock('../providers/watchdog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../providers/watchdog')>()),
  killEscalate: (enfant: { kill: () => void }) => enfant.kill()
}))

const ADAPTATEURS: Record<string, () => Promise<ProviderAdapter>> = {
  claude: async () => new (await import('../providers/claude')).ClaudeCliAdapter({ bin: 'claude' }),
  codex: async () => new (await import('../providers/codex')).CodexAdapter(),
  agy: async () =>
    new (await import('../providers/agy')).AgyAdapter({
      bin: () => 'agy.exe',
      acpRelais: () => undefined,
      spawnFn: lancer as never
    }),
  grok: async () =>
    new (await import('../providers/grok')).GrokAdapter({
      bin: () => 'grok.exe',
      spawnFn: lancer as never
    })
}

const ancienCodex = process.env.CODEX_BIN
beforeEach(() => {
  process.env.CODEX_BIN = 'codex-test'
  Object.assign(monde, { arrets: 0, lances: 0, essai: monde.essai + 1 })
})
afterAll(() => {
  if (ancienCodex === undefined) delete process.env.CODEX_BIN
  else process.env.CODEX_BIN = ancienCodex
})
const souffler = (ms: number): Promise<void> => new Promise((fini) => setTimeout(fini, ms))

async function demarrer(id: string): Promise<{ erreur?: Error }> {
  const { ProviderRegistry } = await import('../providers/registry')
  const options: SendOptions =
    id === 'codex'
      ? {
          execution: {
            cwd: process.cwd(),
            sandbox: 'read-only',
            agentEnv: { CODEX_HOME: compteCodexDeTest() }
          }
        }
      : {}
  const tour: { erreur?: Error } = {}
  void new ProviderRegistry()
    .register(await ADAPTATEURS[id]!())
    .send(id, [{ role: 'user', content: 'x' }], options, () => undefined)
    .catch((erreur: Error) => (tour.erreur = erreur))
  await vi.waitFor(() => expect(monde.lances).toBeGreaterThan(0), { timeout: 15_000 })
  return tour
}

describe.each(Object.keys(ADAPTATEURS))('filet ultime : %s', (id) => {
  it('surveillant en panne : le programme est arrêté et le tour rend la main', async () => {
    monde.surveillant = 'panne'
    const tour = await demarrer(id)
    await vi.waitFor(() => expect(tour.erreur).toBeDefined(), { timeout: 10_000 })
    // Claude et Codex ont leur propre filet ; sans lui, celui du registre masquerait sa perte.
    expect(tour.erreur!.message).toMatch(
      id === 'claude' || id === 'codex' ? /figé/u : /watchdog coordination/u
    )
    expect(monde.arrets).toBeGreaterThan(0)
  }, 30_000)

  it('il voit la commande travailler : aucun filet ne coupe ; il tombe : la main est rendue', async () => {
    monde.surveillant = 'couvre'
    const tour = await demarrer(id)
    await souffler(6_000)
    expect(tour.erreur).toBeUndefined()
    expect(monde.arrets).toBe(0)
    monde.surveillant = 'panne'
    await vi.waitFor(() => expect(tour.erreur).toBeDefined(), { timeout: 10_000 })
  }, 30_000)
})
